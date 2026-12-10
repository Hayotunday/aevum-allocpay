// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ITreasuryTypes} from "src/interfaces/ITreasuryTypes.sol";

interface IInvoiceManager is ITreasuryTypes {
  function getInvoice(uint256 invoiceId) external view returns (Invoice memory);
  function createInvoicesBatch(
    BatchInvoiceTarget[] calldata targets,
    bytes32 metadataHash,
    uint256 expiresAt
  ) external returns (uint256[] memory invoiceIds);
  function invalidateInvoice(uint256 invoiceId) external;
  function isInvoiceAuthorizationStale(uint256 invoiceId) external view returns (bool);
}
