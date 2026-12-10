// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IMerchantRegistry} from "src/interfaces/IMerchantRegistry.sol";

/// @title MerchantRegistry
/// @notice On-chain merchant registration with admin approval gating before merchants can connect vaults or issue invoices.
contract MerchantRegistry is IMerchantRegistry, Ownable2Step {
  uint256 public constant MAX_PAGE_SIZE = 50;

  mapping(address merchant => Merchant) private _merchants;
  mapping(address merchant => uint256) public override merchantStatusNonce;
  address[] private _merchantAddresses;

  event MerchantRegistered(
    address indexed merchant, address indexed payoutAddress, bytes32 metadataHash, uint256 registeredAt
  );
  event MerchantUpdated(address indexed merchant, address indexed payoutAddress, bytes32 metadataHash);
  event MerchantApproved(address indexed merchant, address indexed admin, uint256 reviewedAt);
  event MerchantRejected(address indexed merchant, address indexed admin, string reason, uint256 reviewedAt);
  event MerchantDeactivated(address indexed merchant);
  event MerchantReactivated(address indexed merchant);

  error ZeroAddress();
  error InvalidMetadataHash();
  error UnauthorizedAdmin(address caller);
  error MerchantAlreadyRegistered(address merchant);
  error MerchantNotRegistered(address merchant);
  error MerchantNotApproved(address merchant);
  error MerchantAlreadyApproved(address merchant);
  error MerchantAlreadyActive(address merchant);
  error MerchantAlreadyInactive(address merchant);
  error InvalidPageSize(uint256 requested, uint256 maximum);

  constructor(address admin_) Ownable(admin_) {
    if (admin_ == address(0)) revert ZeroAddress();
  }

  /// @notice Backwards-compatible admin getter; ownership can be transferred with Ownable2Step.
  function admin() external view override returns (address) {
    return owner();
  }

  /// @notice Register the caller (`msg.sender`) as a merchant awaiting admin approval.
  function registerMerchant(bytes32 metadataHash, address payoutAddress) external {
    if (payoutAddress == address(0)) revert ZeroAddress();
    if (metadataHash == bytes32(0)) revert InvalidMetadataHash();
    if (_merchants[msg.sender].owner != address(0)) revert MerchantAlreadyRegistered(msg.sender);

    _merchants[msg.sender] = Merchant({
      owner: msg.sender,
      payoutAddress: payoutAddress,
      metadataHash: metadataHash,
      registeredAt: block.timestamp,
      reviewedAt: 0,
      approvalStatus: MerchantApprovalStatus.PENDING,
      active: false
    });
    _merchantAddresses.push(msg.sender);

    emit MerchantRegistered(msg.sender, payoutAddress, metadataHash, block.timestamp);
  }

  /// @notice Update the caller's off-chain metadata hash and payout address.
  ///         If previously rejected, moves the merchant back to PENDING for re-review.
  function updateMerchant(bytes32 metadataHash, address payoutAddress) external {
    Merchant storage merchant = _requireRegistered(msg.sender);
    if (payoutAddress == address(0)) revert ZeroAddress();
    if (metadataHash == bytes32(0)) revert InvalidMetadataHash();

    merchant.metadataHash = metadataHash;
    merchant.payoutAddress = payoutAddress;
    if (merchant.approvalStatus == MerchantApprovalStatus.REJECTED) {
      merchant.approvalStatus = MerchantApprovalStatus.PENDING;
      merchant.reviewedAt = 0;
    }

    emit MerchantUpdated(msg.sender, payoutAddress, metadataHash);
  }

  /// @notice Approve a registered merchant so they can connect customer vaults and issue invoices.
  function approveMerchant(address merchantAddr) external onlyOwner {
    Merchant storage merchant = _requireRegistered(merchantAddr);
    if (merchant.approvalStatus == MerchantApprovalStatus.APPROVED) {
      revert MerchantAlreadyApproved(merchantAddr);
    }

    merchant.approvalStatus = MerchantApprovalStatus.APPROVED;
    merchant.reviewedAt = block.timestamp;
    merchant.active = true;
    merchantStatusNonce[merchantAddr] += 1;

    emit MerchantApproved(merchantAddr, msg.sender, block.timestamp);
  }

  /// @notice Reject a pending merchant application or revoke an approved merchant.
  function rejectMerchant(address merchantAddr, string calldata reason) external onlyOwner {
    Merchant storage merchant = _requireRegistered(merchantAddr);

    merchant.approvalStatus = MerchantApprovalStatus.REJECTED;
    merchant.reviewedAt = block.timestamp;
    merchant.active = false;
    merchantStatusNonce[merchantAddr] += 1;

    emit MerchantRejected(merchantAddr, msg.sender, reason, block.timestamp);
  }

  function deactivateMerchant() external {
    Merchant storage merchant = _requireRegistered(msg.sender);
    if (merchant.approvalStatus != MerchantApprovalStatus.APPROVED) {
      revert MerchantNotApproved(msg.sender);
    }
    if (!merchant.active) revert MerchantAlreadyInactive(msg.sender);
    merchant.active = false;
    merchantStatusNonce[msg.sender] += 1;
    emit MerchantDeactivated(msg.sender);
  }

  function reactivateMerchant() external {
    Merchant storage merchant = _requireRegistered(msg.sender);
    if (merchant.approvalStatus != MerchantApprovalStatus.APPROVED) {
      revert MerchantNotApproved(msg.sender);
    }
    if (merchant.active) revert MerchantAlreadyActive(msg.sender);
    merchant.active = true;
    merchantStatusNonce[msg.sender] += 1;
    emit MerchantReactivated(msg.sender);
  }

  function getMerchant(address merchant) external view returns (Merchant memory) {
    return _merchants[merchant];
  }

  function isActiveMerchant(address merchant) external view returns (bool) {
    Merchant storage m = _merchants[merchant];
    return m.owner != address(0) && m.approvalStatus == MerchantApprovalStatus.APPROVED && m.active;
  }

  function isRegisteredMerchant(address merchant) external view returns (bool) {
    return _merchants[merchant].owner != address(0);
  }

  function merchantCount() external view returns (uint256) {
    return _merchantAddresses.length;
  }

  function getMerchants(uint256 offset, uint256 pageSize) external view returns (Merchant[] memory page) {
    if (pageSize == 0 || pageSize > MAX_PAGE_SIZE) {
      revert InvalidPageSize(pageSize, MAX_PAGE_SIZE);
    }
    uint256 length = _merchantAddresses.length;
    if (offset >= length) return new Merchant[](0);

    uint256 end = offset + pageSize;
    if (end > length) end = length;
    page = new Merchant[](end - offset);
    for (uint256 i = offset; i < end; i++) {
      page[i - offset] = _merchants[_merchantAddresses[i]];
    }
  }

  function _requireRegistered(address merchant) private view returns (Merchant storage record) {
    record = _merchants[merchant];
    if (record.owner == address(0)) revert MerchantNotRegistered(merchant);
  }
}
