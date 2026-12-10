// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ITreasuryFactory {
  function isTreasury(address treasury) external view returns (bool);
  function getTreasury(address user) external view returns (address);
  function invoiceManager() external view returns (address);
}
