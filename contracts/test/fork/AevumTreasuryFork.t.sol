// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {InvoiceManager} from "src/InvoiceManager.sol";
import {MerchantRegistry} from "src/MerchantRegistry.sol";
import {Treasury} from "src/Treasury.sol";
import {TreasuryFactory} from "src/TreasuryFactory.sol";
import {ITreasuryTypes} from "src/interfaces/ITreasuryTypes.sol";
import {Signing} from "test/Signing.sol";

interface ITUSD8Fork is IERC20 {
  function DOMAIN_SEPARATOR() external view returns (bytes32);
  function nonces(address owner) external view returns (uint256);
}

/// @notice End-to-end tests against the REAL tUSD8 on a local Aevum Testnet fork.
contract AevumTreasuryForkTest is Test, ITreasuryTypes {
  ITUSD8Fork constant TUSD8 = ITUSD8Fork(0x456569838f1d43009A91ebA4263147Afd7233483);

  address private admin;
  address private customer;
  uint256 private customerKey;
  address private merchant;
  address private payout;
  MerchantRegistry private registry;
  TreasuryFactory private factory;
  InvoiceManager private invoiceManager;
  Treasury private treasury;

  function setUp() public {
    assertEq(block.chainid, 44005, "run with --fork-url aevum");
    admin = makeAddr("admin");
    (customer, customerKey) = makeAddrAndKey("customer");
    merchant = makeAddr("merchant");
    payout = makeAddr("merchant-payout");

    registry = new MerchantRegistry(admin);
    factory = new TreasuryFactory(TUSD8, registry);
    invoiceManager = new InvoiceManager(registry, factory);
    factory.setInvoiceManager(address(invoiceManager));

    vm.prank(customer);
    treasury = Treasury(factory.createTreasury());
    deal(address(TUSD8), customer, 500e6);
  }

  function test_realTusd8_autoPayWithPermit() public {
    uint256 vaultId = _depositAndCreateVault();
    _registerAndConnect(vaultId);

    vm.prank(merchant);
    uint256 invoiceId = invoiceManager.createInvoice(
      address(treasury), vaultId, 75e6, keccak256("AEVUM-INV-1"), keccak256("meta"), block.timestamp + 1 days
    );
    assertEq(uint8(invoiceManager.getInvoice(invoiceId).status), uint8(InvoiceStatus.PAID));
    assertEq(TUSD8.balanceOf(payout), 75e6);
  }

  function test_realTusd8_policyFailureLeavesInvoicePending() public {
    uint256 vaultId = _depositAndCreateVault();
    _registerAndConnect(vaultId);

    vm.prank(merchant);
    invoiceManager.createInvoice(
      address(treasury), vaultId, 75e6, keccak256("AEVUM-INV-1"), keccak256("meta"), block.timestamp + 1 days
    );
    vm.prank(merchant);
    uint256 invoiceId = invoiceManager.createInvoice(
      address(treasury), vaultId, 90e6, keccak256("AEVUM-INV-2"), keccak256("meta"), block.timestamp + 2 days
    );
    assertEq(uint8(invoiceManager.getInvoice(invoiceId).status), uint8(InvoiceStatus.PENDING));
    assertEq(invoiceManager.getInvoice(invoiceId).lastFailureReason, bytes32("EXCEEDS_PERIOD_LIMIT"));
  }

  function test_realTusd8_35AutoPayBatchGasBenchmark() public {
    uint256 vaultId = _depositAndCreateVault();
    _registerAndConnect(vaultId);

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
    vm.prank(merchant);
    uint256[] memory ids = invoiceManager.createInvoicesBatch(
      targets, keccak256("aevum-max-batch"), block.timestamp + 1 days
    );
    emit log_named_uint("Aevum fork 35-recipient Auto-pay batch gas", gasBefore - gasleft());

    assertEq(ids.length, 35);
    for (uint256 i; i < ids.length; ++i) {
      assertTrue(ids[i] != 0);
      assertEq(uint8(invoiceManager.getInvoice(ids[i]).status), uint8(InvoiceStatus.PAID));
    }
    assertEq(TUSD8.balanceOf(payout), 35e6);
  }

  function _depositAndCreateVault() private returns (uint256 vaultId) {
    uint256 deadline = block.timestamp + 1 hours;
    Signing.Permit memory permitData = Signing.Permit({
      owner: customer,
      spender: address(treasury),
      value: 300e6,
      nonce: TUSD8.nonces(customer),
      deadline: deadline
    });
    (uint8 v, bytes32 r, bytes32 s) = Signing.signPermit(
      vm, customerKey, TUSD8.DOMAIN_SEPARATOR(), permitData
    );

    vm.startPrank(customer);
    treasury.depositWithPermit(300e6, deadline, v, r, s);
    vaultId = treasury.createVault(
      "Electricity",
      200e6,
      VaultPolicy({
        maxPerTransaction: 100e6,
        periodLimit: 150e6,
        periodDuration: 1 days,
        expiresAt: 0,
        recipientAllowlistEnabled: false
      })
    );
    vm.stopPrank();
  }

  function _registerAndConnect(uint256 vaultId) private {
    vm.prank(merchant);
    registry.registerMerchant(keccak256("elec-meta"), payout);
    vm.prank(admin);
    registry.approveMerchant(merchant);
    vm.prank(customer);
    treasury.connectMerchant(vaultId, merchant, PaymentMode.AUTO_PAY);
  }
}
