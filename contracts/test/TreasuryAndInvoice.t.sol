// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {InvoiceManager} from "src/InvoiceManager.sol";
import {MerchantRegistry} from "src/MerchantRegistry.sol";
import {Treasury} from "src/Treasury.sol";
import {TreasuryFactory} from "src/TreasuryFactory.sol";
import {ITreasuryTypes} from "src/interfaces/ITreasuryTypes.sol";
import {MockUSD8} from "src/mocks/MockUSD8.sol";
import {Signing} from "test/Signing.sol";

contract TreasuryAndInvoiceTest is Test, ITreasuryTypes {
  MockUSD8 token;
  MerchantRegistry registry;
  TreasuryFactory factory;
  InvoiceManager invoiceManager;

  address customer;
  uint256 customerKey;
  address customer2 = makeAddr("customer2");
  address electricMerchant = makeAddr("electric-co");
  address electricPayout = makeAddr("electric-payout");
  address shopMerchant = makeAddr("online-store");
  address shopPayout = makeAddr("shop-payout");
  address delegate = makeAddr("employee");
  address stranger = makeAddr("stranger");
  address merchantAdmin = makeAddr("merchant-admin");

  Treasury treasury;

  function setUp() public {
    (customer, customerKey) = makeAddrAndKey("customer");
    token = new MockUSD8();
    registry = new MerchantRegistry(merchantAdmin);
    factory = new TreasuryFactory(IERC20(address(token)), registry);
    invoiceManager = new InvoiceManager(registry, factory);
    factory.setInvoiceManager(address(invoiceManager));

    token.mint(customer, 2_000e6);
    token.mint(customer2, 500e6);

    vm.prank(customer);
    treasury = Treasury(factory.createTreasury());

    vm.prank(electricMerchant);
    registry.registerMerchant(keccak256("electric-meta"), electricPayout);

    vm.prank(shopMerchant);
    registry.registerMerchant(keccak256("shop-meta"), shopPayout);

    vm.startPrank(merchantAdmin);
    registry.approveMerchant(electricMerchant);
    registry.approveMerchant(shopMerchant);
    vm.stopPrank();
  }

  function _deposit(uint256 amount) internal {
    vm.startPrank(customer);
    token.approve(address(treasury), amount);
    treasury.deposit(amount);
    vm.stopPrank();
  }

  function _defaultPolicy(uint256 maxPerTx, uint256 periodLimit, uint256 periodDuration)
    internal
    pure
    returns (VaultPolicy memory)
  {
    return VaultPolicy({
      maxPerTransaction: maxPerTx,
      periodLimit: periodLimit,
      periodDuration: periodDuration,
      expiresAt: 0,
      recipientAllowlistEnabled: false
    });
  }

  // ---------- 21.1 Treasury & Factory Tests ----------

  function test_factory_oneTreasuryPerWalletAndLockedSetup() public {
    assertTrue(factory.isTreasury(address(treasury)));
    assertEq(factory.getTreasury(customer), address(treasury));
    assertTrue(factory.invoiceManagerLocked());

    vm.prank(stranger);
    vm.expectRevert(abi.encodeWithSelector(TreasuryFactory.UnauthorizedSetup.selector, stranger));
    factory.setInvoiceManager(stranger);

    vm.expectRevert(TreasuryFactory.InvoiceManagerAlreadyLocked.selector);
    factory.setInvoiceManager(address(invoiceManager));

    vm.prank(customer);
    vm.expectRevert(
      abi.encodeWithSelector(TreasuryFactory.TreasuryAlreadyExists.selector, customer, address(treasury))
    );
    factory.createTreasury();

    vm.prank(customer2);
    address t2 = factory.createTreasury();
    assertTrue(factory.isTreasury(t2));
    assertEq(factory.treasuryCount(), 2);
  }

  function test_treasury_depositWithPermitAndWithdrawUnallocated() public {
    uint256 amount = 400e6;
    uint256 deadline = block.timestamp + 1 hours;
    Signing.Permit memory p = Signing.Permit({
      owner: customer,
      spender: address(treasury),
      value: amount,
      nonce: token.nonces(customer),
      deadline: deadline
    });
    (uint8 v, bytes32 r, bytes32 s) = Signing.signPermit(vm, customerKey, token.DOMAIN_SEPARATOR(), p);

    vm.prank(customer);
    treasury.depositWithPermit(amount, deadline, v, r, s);
    assertEq(treasury.totalBalance(), amount);
    assertEq(treasury.unallocatedBalance(), amount);

    vm.prank(customer);
    uint256 vId = treasury.createVault("Electricity", 250e6, _defaultPolicy(0, 0, 0));
    assertEq(treasury.unallocatedBalance(), 150e6);

    // Unauthorized withdrawal blocked
    vm.prank(stranger);
    vm.expectRevert(abi.encodeWithSelector(Treasury.Unauthorized.selector, stranger));
    treasury.withdraw(50e6);

    // Cannot withdraw allocated funds
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(Treasury.InsufficientUnallocatedBalance.selector, 200e6, 150e6));
    treasury.withdraw(200e6);

    // Withdraw unallocated succeeds
    vm.prank(customer);
    treasury.withdraw(150e6);
    assertEq(treasury.unallocatedBalance(), 0);
    assertEq(treasury.getVault(vId).balance, 250e6);
  }

  // ---------- 21.2 Vaults, Policies & UTC Period Reset ----------

  function test_vault_periodResetAndPauseAndExpiry() public {
    vm.warp(1_700_000_000); // clean UTC base timestamp
    _deposit(1_000e6);

    vm.startPrank(customer);
    uint256 vId = treasury.createVault("Daily Ops", 500e6, _defaultPolicy(150e6, 200e6, 1 days));

    // Spend 120 + 80 = 200 in period 1
    treasury.spend(vId, shopPayout, 120e6, keccak256("ref-1"));
    treasury.spend(vId, shopPayout, 80e6, keccak256("ref-2"));

    // 10 more in same period exceeds 200 daily limit
    vm.expectRevert(abi.encodeWithSelector(Treasury.ExceedsPeriodLimit.selector, 210e6, 200e6));
    treasury.spend(vId, shopPayout, 10e6, keccak256("ref-3"));

    // Warp to next UTC day boundary -> logical reset!
    vm.warp(block.timestamp + 1 days);
    assertEq(treasury.getVaultEffectivePeriodSpent(vId), 0);
    treasury.spend(vId, shopPayout, 100e6, keccak256("ref-4"));
    assertEq(treasury.getVault(vId).balance, 200e6);

    // Pause blocks spend, deallocate still allowed
    treasury.setVaultActive(vId, false);
    vm.expectRevert(abi.encodeWithSelector(Treasury.VaultPaused.selector, vId));
    treasury.spend(vId, shopPayout, 10e6, keccak256("ref-5"));

    treasury.deallocateFromVault(vId, 50e6);
    assertEq(treasury.getVault(vId).balance, 150e6);
    assertEq(treasury.unallocatedBalance(), 550e6);

    // Expiry blocks spend
    treasury.setVaultActive(vId, true);
    uint256 exp = block.timestamp + 2 hours;
    treasury.updateVaultPolicy(
      vId,
      VaultPolicy({
        maxPerTransaction: 150e6,
        periodLimit: 200e6,
        periodDuration: 1 days,
        expiresAt: exp,
        recipientAllowlistEnabled: false
      })
    );
    vm.warp(exp);
    vm.expectRevert(abi.encodeWithSelector(Treasury.VaultExpired.selector, vId, exp));
    treasury.spend(vId, shopPayout, 10e6, keccak256("ref-6"));
    vm.stopPrank();
  }

  // ---------- Scenario F: 21.3 Delegate Spending ----------

  function test_scenarioF_delegateSpendingAndRevocation() public {
    _deposit(500e6);
    vm.startPrank(customer);
    uint256 bizId = treasury.createVault("Business Expenses", 300e6, _defaultPolicy(100e6, 0, 0));
    uint256 otherId = treasury.createVault("Personal", 100e6, _defaultPolicy(100e6, 0, 0));
    treasury.grantDelegate(bizId, delegate, 100e6, block.timestamp + 7 days);
    vm.stopPrank();

    // Delegate spends 30 tUSD8
    vm.prank(delegate);
    treasury.spend(bizId, shopPayout, 30e6, keccak256("travel-1"));
    assertEq(token.balanceOf(shopPayout), 30e6);
    assertEq(treasury.getDelegatePermission(bizId, delegate).totalSpent, 30e6);

    // Delegate cannot exceed allowance (30 + 80 = 110 > 100)
    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSelector(Treasury.ExceedsDelegateAllowance.selector, 110e6, 100e6));
    treasury.spend(bizId, shopPayout, 80e6, keccak256("travel-2"));

    // Delegate cannot spend from unrelated vault
    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSelector(Treasury.DelegateNotActive.selector, otherId, delegate));
    treasury.spend(otherId, shopPayout, 10e6, keccak256("other-vault"));

    // Delegate cannot modify vault or withdraw
    vm.startPrank(delegate);
    vm.expectRevert(abi.encodeWithSelector(Treasury.Unauthorized.selector, delegate));
    treasury.withdraw(10e6);
    vm.expectRevert(abi.encodeWithSelector(Treasury.Unauthorized.selector, delegate));
    treasury.setVaultActive(bizId, false);
    vm.stopPrank();

    // Owner revokes delegate -> immediate block
    vm.prank(customer);
    treasury.revokeDelegate(bizId, delegate);

    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSelector(Treasury.DelegateNotActive.selector, bizId, delegate));
    treasury.spend(bizId, shopPayout, 10e6, keccak256("after-revoke"));
  }

  // ---------- Scenario A & B: Auto-Pay Success & Policy Failure + Retry ----------

  function test_scenarioA_and_B_autoPaySuccessFailureAndRetry() public {
    vm.warp(1_700_000_000);
    _deposit(500e6);

    vm.startPrank(customer);
    uint256 elecId = treasury.createVault("Electricity", 300e6, _defaultPolicy(100e6, 250e6, 1 days));
    treasury.connectMerchant(elecId, electricMerchant, PaymentMode.AUTO_PAY);
    vm.stopPrank();

    uint256 exp = block.timestamp + 7 days;

    // Invoice A: 75 tUSD8 -> Auto-paid immediately
    vm.prank(electricMerchant);
    uint256 invA = invoiceManager.createInvoice(
      address(treasury), elecId, 75e6, keccak256("ELEC-001"), keccak256("meta-1"), exp
    );
    assertEq(uint8(invoiceManager.getInvoice(invA).status), uint8(InvoiceStatus.PAID));
    assertEq(token.balanceOf(electricPayout), 75e6);

    // Invoice B: 90 tUSD8 -> Auto-paid immediately (daily spent = 165)
    vm.prank(electricMerchant);
    uint256 invB = invoiceManager.createInvoice(
      address(treasury), elecId, 90e6, keccak256("ELEC-002"), keccak256("meta-2"), exp
    );
    assertEq(uint8(invoiceManager.getInvoice(invB).status), uint8(InvoiceStatus.PAID));
    assertEq(token.balanceOf(electricPayout), 165e6);

    // Invoice C: 100 tUSD8 -> Pending because 165 + 100 = 265 > 250 daily limit
    vm.prank(electricMerchant);
    uint256 invC = invoiceManager.createInvoice(
      address(treasury), elecId, 100e6, keccak256("ELEC-003"), keccak256("meta-3"), exp
    );
    Invoice memory c = invoiceManager.getInvoice(invC);
    assertEq(uint8(c.status), uint8(InvoiceStatus.PENDING));
    assertEq(c.lastFailureReason, bytes32("EXCEEDS_PERIOD_LIMIT"));

    // Invoice D: 220 tUSD8 -> Pending because 220 > 100 maxPerTransaction
    vm.prank(electricMerchant);
    uint256 invD = invoiceManager.createInvoice(
      address(treasury), elecId, 220e6, keccak256("ELEC-004"), keccak256("meta-4"), exp
    );
    Invoice memory d = invoiceManager.getInvoice(invD);
    assertEq(uint8(d.status), uint8(InvoiceStatus.PENDING));
    assertEq(d.lastFailureReason, bytes32("EXCEEDS_MAX_PER_TX"));

    // Retry invC after next UTC day -> succeeds!
    vm.warp(block.timestamp + 1 days);
    vm.prank(customer);
    invoiceManager.payInvoice(invC);
    assertEq(uint8(invoiceManager.getInvoice(invC).status), uint8(InvoiceStatus.PAID));
    assertEq(token.balanceOf(electricPayout), 265e6);
  }

  // ---------- Scenario C: User-Pay Shopping Invoice ----------

  function test_scenarioC_userPayAndDelegateBlocked() public {
    _deposit(300e6);
    vm.startPrank(customer);
    uint256 shopId = treasury.createVault("Shopping", 200e6, _defaultPolicy(100e6, 0, 0));
    treasury.grantDelegate(shopId, delegate, 100e6, 0);
    treasury.connectMerchant(shopId, shopMerchant, PaymentMode.USER_PAY);
    vm.stopPrank();

    vm.prank(shopMerchant);
    uint256 invId = invoiceManager.createInvoice(
      address(treasury),
      shopId,
      45e6,
      keccak256("SHOP-001"),
      keccak256("order-meta"),
      block.timestamp + 3 days
    );
    assertEq(uint8(invoiceManager.getInvoice(invId).status), uint8(InvoiceStatus.PENDING));
    assertEq(token.balanceOf(shopPayout), 0);

    // Delegate cannot approve User-pay invoice
    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSelector(InvoiceManager.UnauthorizedCustomer.selector, invId, delegate));
    invoiceManager.payInvoice(invId);

    // Customer approves -> PAID
    vm.prank(customer);
    invoiceManager.payInvoice(invId);
    assertEq(uint8(invoiceManager.getInvoice(invId).status), uint8(InvoiceStatus.PAID));
    assertEq(token.balanceOf(shopPayout), 45e6);
    assertEq(treasury.getVault(shopId).balance, 155e6);

    // Cannot pay twice
    vm.prank(customer);
    vm.expectRevert(
      abi.encodeWithSelector(InvoiceManager.InvalidInvoiceStatus.selector, invId, InvoiceStatus.PAID)
    );
    invoiceManager.payInvoice(invId);
  }

  // ---------- Scenario D & E: Unauthorized Merchant & Revoked Connection Version ----------

  function test_scenarioD_and_E_merchantAuthAndConnectionNonce() public {
    _deposit(300e6);
    vm.startPrank(customer);
    uint256 vId = treasury.createVault("Vendor", 200e6, _defaultPolicy(100e6, 0, 0));
    treasury.connectMerchant(vId, electricMerchant, PaymentMode.USER_PAY);
    vm.stopPrank();

    // Scenario D: shopMerchant tries to invoice a vault connected to electricMerchant
    vm.prank(shopMerchant);
    vm.expectRevert(
      abi.encodeWithSelector(
        InvoiceManager.MerchantNotConnected.selector, address(treasury), vId, shopMerchant
      )
    );
    invoiceManager.createInvoice(
      address(treasury), vId, 25e6, keccak256("BAD-M"), keccak256("m"), block.timestamp + 1 days
    );

    // Scenario E: electricMerchant creates invoice, customer disconnects, reconnects -> old invoice permanently unpayable
    vm.prank(electricMerchant);
    uint256 staleInv = invoiceManager.createInvoice(
      address(treasury), vId, 25e6, keccak256("STALE-1"), keccak256("m"), block.timestamp + 2 days
    );

    vm.startPrank(customer);
    treasury.disconnectMerchant(vId);
    // Reconnecting does not restore old invoice nonce
    treasury.connectMerchant(vId, electricMerchant, PaymentMode.USER_PAY);

    vm.expectRevert(abi.encodeWithSelector(InvoiceManager.InvoiceAuthorizationChanged.selector, staleInv));
    invoiceManager.payInvoice(staleInv);

    // Changing payment mode also invalidates invoices from previous nonce
    vm.stopPrank();
    vm.prank(electricMerchant);
    uint256 modeInv = invoiceManager.createInvoice(
      address(treasury), vId, 25e6, keccak256("MODE-1"), keccak256("m"), block.timestamp + 2 days
    );

    vm.startPrank(customer);
    treasury.updatePaymentMode(vId, PaymentMode.AUTO_PAY);
    vm.expectRevert(abi.encodeWithSelector(InvoiceManager.InvoiceAuthorizationChanged.selector, modeInv));
    invoiceManager.payInvoice(modeInv);
    vm.stopPrank();
  }

  // ---------- 21.4 & 21.6: Payout Snapshot, Deactivation, Cancel, Reject, Expire, Security ----------

  function test_merchantPayoutSnapshotDeactivationAndLifecycle() public {
    _deposit(300e6);
    vm.startPrank(customer);
    uint256 vId = treasury.createVault("Shop", 200e6, _defaultPolicy(100e6, 0, 0));
    treasury.connectMerchant(vId, shopMerchant, PaymentMode.USER_PAY);
    vm.stopPrank();

    // Issue invoice capturing shopPayout snapshot
    uint256 exp = block.timestamp + 1 days;
    vm.prank(shopMerchant);
    uint256 inv1 =
      invoiceManager.createInvoice(address(treasury), vId, 40e6, keccak256("SNAP-1"), keccak256("m"), exp);

    vm.expectRevert(
      abi.encodeWithSelector(InvoiceManager.InvoiceAuthorizationStillValid.selector, inv1)
    );
    invoiceManager.invalidateInvoice(inv1);

    // Merchant updates payout address -> inv1 still pays snapshotted shopPayout!
    address newPayout = makeAddr("new-shop-payout");
    vm.prank(shopMerchant);
    registry.updateMerchant(keccak256("shop-meta-2"), newPayout);

    // Deactivation permanently invalidates outstanding invoices, even after reactivation.
    vm.prank(shopMerchant);
    registry.deactivateMerchant();
    assertTrue(invoiceManager.isInvoiceAuthorizationStale(inv1));

    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(InvoiceManager.InvoiceAuthorizationChanged.selector, inv1));
    invoiceManager.payInvoice(inv1);

    // Reactivation permits new invoices, but does not revive the old authorization snapshot.
    vm.prank(shopMerchant);
    registry.reactivateMerchant();

    assertTrue(invoiceManager.isInvoiceAuthorizationStale(inv1));
    invoiceManager.invalidateInvoice(inv1);
    assertEq(uint8(invoiceManager.getInvoice(inv1).status), uint8(InvoiceStatus.INVALIDATED));

    vm.prank(shopMerchant);
    uint256 inv2 = invoiceManager.createInvoice(
      address(treasury), vId, 40e6, keccak256("SNAP-2"), keccak256("m"), exp
    );
    vm.prank(customer);
    invoiceManager.payInvoice(inv2);
    assertEq(token.balanceOf(shopPayout), 0);
    assertEq(token.balanceOf(newPayout), 40e6);

    // Duplicate reference blocked
    vm.prank(shopMerchant);
    vm.expectRevert(
      abi.encodeWithSelector(
        InvoiceManager.DuplicateMerchantReference.selector, shopMerchant, keccak256("SNAP-1")
      )
    );
    invoiceManager.createInvoice(address(treasury), vId, 10e6, keccak256("SNAP-1"), keccak256("m"), exp);

    // Cancel & Reject & Expire
    vm.startPrank(shopMerchant);
    uint256 invCancel =
      invoiceManager.createInvoice(address(treasury), vId, 10e6, keccak256("CANCEL-1"), keccak256("m"), exp);
    invoiceManager.cancelInvoice(invCancel);
    uint256 invReject =
      invoiceManager.createInvoice(address(treasury), vId, 10e6, keccak256("REJECT-1"), keccak256("m"), exp);
    uint256 invExpire =
      invoiceManager.createInvoice(address(treasury), vId, 10e6, keccak256("EXPIRE-1"), keccak256("m"), exp);
    vm.stopPrank();

    vm.prank(customer);
    invoiceManager.rejectInvoice(invReject);

    vm.warp(exp);
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(InvoiceManager.InvoiceHasExpired.selector, invExpire, exp));
    invoiceManager.payInvoice(invExpire);

    invoiceManager.expireInvoice(invExpire);
    assertEq(uint8(invoiceManager.getInvoice(invExpire).status), uint8(InvoiceStatus.EXPIRED));

    // Direct call to Treasury.executeInvoicePayment blocked
    vm.prank(stranger);
    vm.expectRevert(abi.encodeWithSelector(Treasury.OnlyInvoiceManager.selector, stranger));
    treasury.executeInvoicePayment(inv1);
  }

  function test_unknownAutoPayFailureBubblesAndRollsBackInvoiceCreation() public {
    _deposit(100e6);
    vm.startPrank(customer);
    uint256 vaultId = treasury.createVault("Failure", 100e6, _defaultPolicy(0, 0, 0));
    treasury.connectMerchant(vaultId, electricMerchant, PaymentMode.AUTO_PAY);
    vm.stopPrank();

    bytes memory unexpectedFailure = bytes("unclassified token failure");
    vm.mockCallRevert(
      address(token),
      abi.encodeWithSelector(IERC20.transfer.selector, electricPayout, 10e6),
      unexpectedFailure
    );

    vm.prank(electricMerchant);
    vm.expectRevert(unexpectedFailure);
    invoiceManager.createInvoice(
      address(treasury), vaultId, 10e6, keccak256("UNEXPECTED-FAILURE"), keccak256("m"), block.timestamp + 1 days
    );

    assertEq(invoiceManager.invoiceCount(), 0);
    assertFalse(invoiceManager.usedMerchantReferences(electricMerchant, keccak256("UNEXPECTED-FAILURE")));
    assertEq(treasury.getVault(vaultId).balance, 100e6);
    assertEq(treasury.getVault(vaultId).totalSpent, 0);
  }

  function test_recipientAllowlistAppliesToDirectAndInvoicePayments() public {
    _deposit(300e6);
    vm.startPrank(customer);
    uint256 vId = treasury.createVault(
      "Allowlisted",
      200e6,
      VaultPolicy({
        maxPerTransaction: 100e6,
        periodLimit: 0,
        periodDuration: 0,
        expiresAt: 0,
        recipientAllowlistEnabled: true
      })
    );
    treasury.connectMerchant(vId, electricMerchant, PaymentMode.AUTO_PAY);
    vm.stopPrank();

    // Auto-pay fails while electricPayout is not in recipient allowlist
    vm.prank(electricMerchant);
    uint256 invId = invoiceManager.createInvoice(
      address(treasury), vId, 50e6, keccak256("WL-1"), keccak256("m"), block.timestamp + 1 days
    );
    assertEq(uint8(invoiceManager.getInvoice(invId).status), uint8(InvoiceStatus.PENDING));
    assertEq(invoiceManager.getInvoice(invId).lastFailureReason, bytes32("RECIPIENT_NOT_ALLOWED"));

    // Allow electricPayout and retry -> succeeds
    vm.startPrank(customer);
    treasury.setRecipientAllowed(vId, electricPayout, true);
    invoiceManager.payInvoice(invId);
    vm.stopPrank();

    assertEq(uint8(invoiceManager.getInvoice(invId).status), uint8(InvoiceStatus.PAID));
    assertEq(token.balanceOf(electricPayout), 50e6);
  }

  function testFuzz_treasuryAccountingInvariant(uint256 dep, uint256 a1, uint256 a2, uint256 spend1) public {
    dep = bound(dep, 10e6, 2_000e6);
    a1 = bound(a1, 1e6, dep);
    a2 = bound(a2, 0, dep - a1);
    spend1 = bound(spend1, 1, a1);

    _deposit(dep);
    vm.startPrank(customer);
    uint256 v1 = treasury.createVault("V1", a1, _defaultPolicy(0, 0, 0));
    treasury.createVault("V2", a2, _defaultPolicy(0, 0, 0));
    treasury.spend(v1, shopPayout, spend1, bytes32(0));
    vm.stopPrank();

    assertEq(treasury.totalBalance(), treasury.totalAllocated() + treasury.unallocatedBalance());
    assertGe(treasury.totalBalance(), treasury.totalAllocated());
  }

  function test_createInvoicesBatch_handlesMixedAutoPayUserPayAndPolicyBlock() public {
    _deposit(400e6);
    vm.startPrank(customer);
    uint256 vAutoOk = treasury.createVault("Sub Auto", 200e6, _defaultPolicy(100e6, 200e6, 1 days));
    uint256 vAutoBlocked = treasury.createVault("Sub Capped", 200e6, _defaultPolicy(20e6, 200e6, 1 days));
    treasury.connectMerchant(vAutoOk, electricMerchant, PaymentMode.AUTO_PAY);
    treasury.connectMerchant(vAutoBlocked, electricMerchant, PaymentMode.AUTO_PAY);
    vm.stopPrank();

    // Second subscriber creates independent treasury with USER_PAY
    vm.startPrank(customer2);
    Treasury treasury2 = Treasury(factory.createTreasury());
    token.approve(address(treasury2), 300e6);
    treasury2.deposit(300e6);
    uint256 vUserPay = treasury2.createVault("Sub Manual", 150e6, _defaultPolicy(100e6, 0, 0));
    treasury2.connectMerchant(vUserPay, electricMerchant, PaymentMode.USER_PAY);
    vm.stopPrank();

    BatchInvoiceTarget[] memory targets = new BatchInvoiceTarget[](3);
    targets[0] = BatchInvoiceTarget({
      treasury: address(treasury),
      vaultId: vAutoOk,
      amount: 50e6,
      merchantReference: bytes32("BATCH-1")
    });
    targets[1] = BatchInvoiceTarget({
      treasury: address(treasury),
      vaultId: vAutoBlocked,
      amount: 50e6,
      merchantReference: bytes32("BATCH-2")
    });
    targets[2] = BatchInvoiceTarget({
      treasury: address(treasury2),
      vaultId: vUserPay,
      amount: 50e6,
      merchantReference: bytes32("BATCH-3")
    });

    vm.prank(electricMerchant);
    uint256[] memory ids = invoiceManager.createInvoicesBatch(targets, keccak256("batch-meta"), block.timestamp + 7 days);

    assertEq(ids.length, 3);
    // Target 0 settled automatically
    assertEq(uint8(invoiceManager.getInvoice(ids[0]).status), uint8(InvoiceStatus.PAID));
    // Target 1 remained PENDING due to maxPerTx cap without reverting batch
    Invoice memory blockedInv = invoiceManager.getInvoice(ids[1]);
    assertEq(uint8(blockedInv.status), uint8(InvoiceStatus.PENDING));
    assertEq(blockedInv.lastFailureReason, bytes32("EXCEEDS_MAX_PER_TX"));
    // Target 2 remained PENDING awaiting customer2 approval
    assertEq(uint8(invoiceManager.getInvoice(ids[2]).status), uint8(InvoiceStatus.PENDING));
    assertEq(token.balanceOf(electricPayout), 50e6);
  }

  function test_createInvoicesBatch_revertsOnEmptyAndSkipsDuplicateRef() public {
    _deposit(100e6);
    vm.startPrank(customer);
    uint256 v1 = treasury.createVault("Sub", 100e6, _defaultPolicy(0, 0, 0));
    treasury.connectMerchant(v1, electricMerchant, PaymentMode.USER_PAY);
    vm.stopPrank();

    BatchInvoiceTarget[] memory emptyTargets = new BatchInvoiceTarget[](0);
    vm.prank(electricMerchant);
    vm.expectRevert(InvoiceManager.EmptyBatch.selector);
    invoiceManager.createInvoicesBatch(emptyTargets, keccak256("meta"), block.timestamp + 1 days);

    BatchInvoiceTarget[] memory dupTargets = new BatchInvoiceTarget[](2);
    dupTargets[0] = BatchInvoiceTarget({
      treasury: address(treasury),
      vaultId: v1,
      amount: 10e6,
      merchantReference: bytes32("DUP-REF")
    });
    dupTargets[1] = BatchInvoiceTarget({
      treasury: address(treasury),
      vaultId: v1,
      amount: 10e6,
      merchantReference: bytes32("DUP-REF")
    });
    vm.prank(electricMerchant);
    uint256[] memory ids = invoiceManager.createInvoicesBatch(
      dupTargets, keccak256("meta"), block.timestamp + 1 days
    );
    assertEq(ids[0], 1);
    assertEq(ids[1], 0);
    assertEq(invoiceManager.invoiceCount(), 1);
  }

  function test_createInvoicesBatch_skipsInvalidRecipientsAndUsesMvpLimit() public {
    assertEq(invoiceManager.MAX_BATCH_SIZE(), 35);
    BatchInvoiceTarget[] memory oversized = new BatchInvoiceTarget[](36);
    vm.prank(electricMerchant);
    vm.expectRevert(abi.encodeWithSelector(InvoiceManager.BatchTooLarge.selector, 36, 35));
    invoiceManager.createInvoicesBatch(oversized, keccak256("meta"), block.timestamp + 1 days);

    _deposit(100e6);
    vm.startPrank(customer);
    uint256 v1 = treasury.createVault("Sub", 100e6, _defaultPolicy(0, 0, 0));
    treasury.connectMerchant(v1, electricMerchant, PaymentMode.USER_PAY);
    vm.stopPrank();

    BatchInvoiceTarget[] memory targets = new BatchInvoiceTarget[](4);
    targets[0] = BatchInvoiceTarget(address(treasury), v1, 10e6, bytes32("VALID-1"));
    targets[1] = BatchInvoiceTarget(address(0xdead), v1, 10e6, bytes32("BAD-TREASURY"));
    targets[2] = BatchInvoiceTarget(address(treasury), v1, 0, bytes32("ZERO-AMOUNT"));
    targets[3] = BatchInvoiceTarget(address(treasury), 999, 10e6, bytes32("BAD-VAULT"));

    vm.prank(electricMerchant);
    uint256[] memory ids = invoiceManager.createInvoicesBatch(
      targets, keccak256("meta"), block.timestamp + 1 days
    );

    assertEq(ids[0], 1);
    assertEq(ids[1], 0);
    assertEq(ids[2], 0);
    assertEq(ids[3], 0);
    assertEq(invoiceManager.invoiceCount(), 1);
    assertTrue(invoiceManager.usedMerchantReferences(electricMerchant, bytes32("VALID-1")));
    assertFalse(invoiceManager.usedMerchantReferences(electricMerchant, bytes32("BAD-TREASURY")));

    vm.prank(stranger);
    vm.expectRevert(
      abi.encodeWithSelector(InvoiceManager.UnauthorizedBatchItemCaller.selector, stranger)
    );
    invoiceManager.createBatchInvoiceItem(
      electricMerchant,
      electricPayout,
      targets[0],
      keccak256("meta"),
      block.timestamp + 1 days
    );
  }

  function test_createInvoicesBatch_35AutoPayRecipientsGasBenchmark() public {
    _deposit(100e6);
    vm.startPrank(customer);
    uint256 vaultId = treasury.createVault("Batch benchmark", 100e6, _defaultPolicy(0, 0, 0));
    treasury.connectMerchant(vaultId, electricMerchant, PaymentMode.AUTO_PAY);
    vm.stopPrank();

    BatchInvoiceTarget[] memory targets = new BatchInvoiceTarget[](35);
    for (uint256 i; i < targets.length; ++i) {
      targets[i] = BatchInvoiceTarget({
        treasury: address(treasury),
        vaultId: vaultId,
        amount: 1e6,
        merchantReference: bytes32(i + 1)
      });
    }

    uint256 gasBefore = gasleft();
    vm.prank(electricMerchant);
    uint256[] memory ids = invoiceManager.createInvoicesBatch(
      targets, keccak256("max-batch-benchmark"), block.timestamp + 1 days
    );
    uint256 batchGas = gasBefore - gasleft();
    emit log_named_uint("35-recipient Auto-pay batch gas", batchGas);

    assertEq(ids.length, 35);
    for (uint256 i; i < ids.length; ++i) {
      assertTrue(ids[i] != 0);
      assertEq(uint8(invoiceManager.getInvoice(ids[i]).status), uint8(InvoiceStatus.PAID));
    }
    assertEq(token.balanceOf(electricPayout), 35e6);
  }

  function test_merchantAdminTwoStepOwnershipTransfer() public {
    address nextAdmin = makeAddr("next-merchant-admin");
    vm.prank(merchantAdmin);
    registry.transferOwnership(nextAdmin);
    assertEq(registry.admin(), merchantAdmin);
    assertEq(registry.pendingOwner(), nextAdmin);

    vm.prank(stranger);
    vm.expectRevert();
    registry.acceptOwnership();

    vm.prank(nextAdmin);
    registry.acceptOwnership();
    assertEq(registry.admin(), nextAdmin);
    assertEq(registry.pendingOwner(), address(0));

    address pendingMerchant = makeAddr("merchant-awaiting-next-admin");
    vm.prank(pendingMerchant);
    registry.registerMerchant(keccak256("awaiting-review"), makeAddr("awaiting-payout"));

    vm.prank(merchantAdmin);
    vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, merchantAdmin));
    registry.approveMerchant(pendingMerchant);
    vm.prank(nextAdmin);
    registry.approveMerchant(pendingMerchant);
    assertTrue(registry.isActiveMerchant(pendingMerchant));
  }

  function test_merchantApprovalGatingWorkflow() public {
    address pendingMerchant = makeAddr("pending-merchant");
    address pendingPayout = makeAddr("pending-payout");
    _deposit(200e6);
    vm.prank(customer);
    uint256 vId = treasury.createVault("Gated", 100e6, _defaultPolicy(100e6, 0, 0));

    // Merchant registers -> starts PENDING and NOT active
    vm.prank(pendingMerchant);
    registry.registerMerchant(keccak256("pending-meta"), pendingPayout);

    Merchant memory m = registry.getMerchant(pendingMerchant);
    assertEq(uint8(m.approvalStatus), uint8(MerchantApprovalStatus.PENDING));
    assertFalse(m.active);
    assertFalse(registry.isActiveMerchant(pendingMerchant));

    // Pending merchant cannot self-activate or connect to vaults
    vm.prank(pendingMerchant);
    vm.expectRevert(abi.encodeWithSelector(MerchantRegistry.MerchantNotApproved.selector, pendingMerchant));
    registry.reactivateMerchant();

    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(Treasury.MerchantNotActive.selector, pendingMerchant));
    treasury.connectMerchant(vId, pendingMerchant, PaymentMode.USER_PAY);

    // Non-admin cannot approve or reject
    vm.prank(stranger);
    vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
    registry.approveMerchant(pendingMerchant);

    // Admin rejects first -> REJECTED
    vm.prank(merchantAdmin);
    registry.rejectMerchant(pendingMerchant, "Missing verification details");
    assertEq(uint8(registry.getMerchant(pendingMerchant).approvalStatus), uint8(MerchantApprovalStatus.REJECTED));

    // Merchant updates profile -> resets back to PENDING for re-review
    vm.prank(pendingMerchant);
    registry.updateMerchant(keccak256("updated-meta"), pendingPayout);
    assertEq(uint8(registry.getMerchant(pendingMerchant).approvalStatus), uint8(MerchantApprovalStatus.PENDING));

    // Admin approves -> becomes APPROVED & active -> customer can connect & merchant can issue invoices!
    vm.prank(merchantAdmin);
    registry.approveMerchant(pendingMerchant);
    assertEq(uint8(registry.getMerchant(pendingMerchant).approvalStatus), uint8(MerchantApprovalStatus.APPROVED));
    assertTrue(registry.isActiveMerchant(pendingMerchant));

    vm.prank(customer);
    treasury.connectMerchant(vId, pendingMerchant, PaymentMode.AUTO_PAY);

    vm.prank(pendingMerchant);
    uint256 invId = invoiceManager.createInvoice(
      address(treasury), vId, 25e6, bytes32("APP-1"), keccak256("m"), block.timestamp + 1 days
    );
    assertEq(uint8(invoiceManager.getInvoice(invId).status), uint8(InvoiceStatus.PAID));
  }
}
