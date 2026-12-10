// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface ITreasuryTypes {
  enum PaymentMode {
    AUTO_PAY,
    USER_PAY
  }

  enum InvoiceStatus {
    NONE,
    PENDING,
    PROCESSING,
    PAID,
    CANCELLED,
    REJECTED,
    EXPIRED,
    INVALIDATED
  }

  struct VaultPolicy {
    uint256 maxPerTransaction;
    uint256 periodLimit;
    uint256 periodDuration;
    uint256 expiresAt;
    bool recipientAllowlistEnabled;
  }

  struct Vault {
    uint256 id;
    uint256 balance;
    uint256 totalSpent;
    uint256 maxPerTransaction;
    uint256 periodLimit;
    uint256 periodDuration;
    uint256 periodSpent;
    uint256 currentPeriodIndex;
    uint256 expiresAt;
    address connectedMerchant;
    uint256 merchantConnectionNonce;
    PaymentMode paymentMode;
    bool active;
    bool recipientAllowlistEnabled;
    string name;
  }

  struct DelegatePermission {
    uint256 maxTotalSpend;
    uint256 totalSpent;
    uint256 validUntil;
    bool active;
  }

  enum MerchantApprovalStatus {
    NONE,
    PENDING,
    APPROVED,
    REJECTED
  }

  struct Merchant {
    address owner;
    address payoutAddress;
    bytes32 metadataHash;
    uint256 registeredAt;
    uint256 reviewedAt;
    MerchantApprovalStatus approvalStatus;
    bool active;
  }

  struct Invoice {
    uint256 id;
    address merchant;
    address treasury;
    address payoutAddress;
    uint256 vaultId;
    uint256 amount;
    uint256 createdAt;
    uint256 expiresAt;
    uint256 paidAt;
    uint256 connectionNonce;
    uint256 merchantStatusNonce;
    bytes32 merchantReference;
    bytes32 metadataHash;
    PaymentMode paymentMode;
    InvoiceStatus status;
    bytes32 lastFailureReason;
  }

  struct BatchInvoiceTarget {
    address treasury;
    uint256 vaultId;
    uint256 amount;
    bytes32 merchantReference;
  }
}
