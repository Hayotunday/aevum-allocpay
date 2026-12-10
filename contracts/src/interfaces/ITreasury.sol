// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ITreasuryTypes} from "src/interfaces/ITreasuryTypes.sol";

interface ITreasury is ITreasuryTypes {
  function owner() external view returns (address);
  function executeInvoicePayment(uint256 invoiceId) external;
  function getVaultForInvoice(uint256 vaultId)
    external
    view
    returns (
      bool exists,
      bool active,
      uint256 expiresAt,
      address connectedMerchant,
      PaymentMode paymentMode,
      uint256 connectionNonce
    );
}
