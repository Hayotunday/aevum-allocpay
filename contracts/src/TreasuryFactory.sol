// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMerchantRegistry} from "src/interfaces/IMerchantRegistry.sol";
import {ITreasuryFactory} from "src/interfaces/ITreasuryFactory.sol";
import {Treasury} from "src/Treasury.sol";

/// @title TreasuryFactory
/// @notice Deploys personal Treasury contracts (one per wallet) and locks the InvoiceManager reference.
contract TreasuryFactory is ITreasuryFactory {
  uint256 public constant MAX_PAGE_SIZE = 50;

  IERC20 public immutable token;
  IMerchantRegistry public immutable merchantRegistry;
  address public immutable setupAdmin;

  address public invoiceManager;
  bool public invoiceManagerLocked;

  mapping(address user => address treasury) private _treasuryOf;
  mapping(address treasury => bool) public isTreasury;
  address[] private _allTreasuries;

  event InvoiceManagerConfigured(address indexed invoiceManager);
  event TreasuryCreated(address indexed owner, address indexed treasury, uint256 treasuryIndex);

  error ZeroAddress();
  error UnauthorizedSetup(address caller);
  error InvoiceManagerAlreadyLocked();
  error InvoiceManagerNotConfigured();
  error TreasuryAlreadyExists(address owner, address existingTreasury);
  error InvalidPageSize(uint256 requested, uint256 maximum);

  constructor(IERC20 token_, IMerchantRegistry merchantRegistry_) {
    if (address(token_) == address(0) || address(merchantRegistry_) == address(0)) {
      revert ZeroAddress();
    }
    token = token_;
    merchantRegistry = merchantRegistry_;
    setupAdmin = msg.sender;
  }

  /// @notice One-time setup locking the InvoiceManager address before treasury creation begins.
  function setInvoiceManager(address invoiceManager_) external {
    if (msg.sender != setupAdmin) revert UnauthorizedSetup(msg.sender);
    if (invoiceManagerLocked) revert InvoiceManagerAlreadyLocked();
    if (invoiceManager_ == address(0)) revert ZeroAddress();

    invoiceManager = invoiceManager_;
    invoiceManagerLocked = true;
    emit InvoiceManagerConfigured(invoiceManager_);
  }

  /// @notice Deploy the caller's single personal Treasury contract.
  function createTreasury() external returns (address treasury) {
    if (!invoiceManagerLocked) revert InvoiceManagerNotConfigured();
    address existing = _treasuryOf[msg.sender];
    if (existing != address(0)) revert TreasuryAlreadyExists(msg.sender, existing);

    Treasury deployed = new Treasury(token, merchantRegistry, invoiceManager, msg.sender);
    treasury = address(deployed);

    _treasuryOf[msg.sender] = treasury;
    isTreasury[treasury] = true;
    _allTreasuries.push(treasury);

    emit TreasuryCreated(msg.sender, treasury, _allTreasuries.length - 1);
  }

  function getTreasury(address user) external view returns (address) {
    return _treasuryOf[user];
  }

  function treasuryCount() external view returns (uint256) {
    return _allTreasuries.length;
  }

  function getTreasuries(uint256 offset, uint256 pageSize) external view returns (address[] memory page) {
    if (pageSize == 0 || pageSize > MAX_PAGE_SIZE) {
      revert InvalidPageSize(pageSize, MAX_PAGE_SIZE);
    }
    uint256 length = _allTreasuries.length;
    if (offset >= length) return new address[](0);

    uint256 end = offset + pageSize;
    if (end > length) end = length;
    page = new address[](end - offset);
    for (uint256 i = offset; i < end; i++) {
      page[i - offset] = _allTreasuries[i];
    }
  }
}
