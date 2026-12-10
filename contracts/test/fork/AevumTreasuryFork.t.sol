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

  function test_realTusd8_autoPayAndUserPayWithPermit() public {
    assertEq(block.chainid, 44005, "run with --fork-url aevum");

    address admin = makeAddr("admin");
    (address customer, uint256 customerKey) = makeAddrAndKey("customer");
    address merchant = makeAddr("merchant");
    address payout = makeAddr("merchant-payout");
    deal(address(TUSD8), customer, 500e6);

    MerchantRegistry registry = new MerchantRegistry(admin);
    TreasuryFactory factory = new TreasuryFactory(TUSD8, registry);
    InvoiceManager invoiceManager = new InvoiceManager(registry, factory);
    factory.setInvoiceManager(address(invoiceManager));

    vm.prank(customer);
    Treasury treasury = Treasury(factory.createTreasury());

    // Deposit 300 tUSD8 via EIP-2612 permit on real tUSD8
    uint256 deadline = block.timestamp + 1 hours;
    Signing.Permit memory p = Signing.Permit({
      owner: customer,
      spender: address(treasury),
      value: 300e6,
      nonce: TUSD8.nonces(customer),
      deadline: deadline
    });
    (uint8 v, bytes32 r, bytes32 s) = Signing.signPermit(vm, customerKey, TUSD8.DOMAIN_SEPARATOR(), p);

    vm.startPrank(customer);
    treasury.depositWithPermit(300e6, deadline, v, r, s);
    uint256 vId = treasury.createVault(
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

    vm.prank(merchant);
    registry.registerMerchant(keccak256("elec-meta"), payout);
    vm.prank(admin);
    registry.approveMerchant(merchant);

    vm.prank(customer);
    treasury.connectMerchant(vId, merchant, PaymentMode.AUTO_PAY);

    // Auto-pay invoice of 75 tUSD8 settles immediately
    vm.prank(merchant);
    uint256 inv1 = invoiceManager.createInvoice(
      address(treasury), vId, 75e6, keccak256("AEVUM-INV-1"), keccak256("meta"), block.timestamp + 1 days
    );
    assertEq(uint8(invoiceManager.getInvoice(inv1).status), uint8(InvoiceStatus.PAID));
    assertEq(TUSD8.balanceOf(payout), 75e6);

    // Second invoice of 90 exceeds 150 daily limit -> stays PENDING
    vm.prank(merchant);
    uint256 inv2 = invoiceManager.createInvoice(
      address(treasury), vId, 90e6, keccak256("AEVUM-INV-2"), keccak256("meta"), block.timestamp + 2 days
    );
    assertEq(uint8(invoiceManager.getInvoice(inv2).status), uint8(InvoiceStatus.PENDING));
    assertEq(invoiceManager.getInvoice(inv2).lastFailureReason, bytes32("EXCEEDS_PERIOD_LIMIT"));
  }
}
