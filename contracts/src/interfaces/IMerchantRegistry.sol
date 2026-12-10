// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ITreasuryTypes} from "src/interfaces/ITreasuryTypes.sol";

interface IMerchantRegistry is ITreasuryTypes {
  function admin() external view returns (address);
  function getMerchant(address merchant) external view returns (Merchant memory);
  function isActiveMerchant(address merchant) external view returns (bool);
  function isRegisteredMerchant(address merchant) external view returns (bool);
  function merchantStatusNonce(address merchant) external view returns (uint256);
}
