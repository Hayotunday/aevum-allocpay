// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IInvoiceManager} from "src/interfaces/IInvoiceManager.sol";
import {IMerchantRegistry} from "src/interfaces/IMerchantRegistry.sol";
import {ITreasury} from "src/interfaces/ITreasury.sol";
import {ITreasuryFactory} from "src/interfaces/ITreasuryFactory.sol";
import {Treasury} from "src/Treasury.sol";

/// @title InvoiceManager
/// @notice Coordinates on-chain invoice creation, validation, Auto-pay attempts, User-pay approvals,
///         cancellation, rejection, and expiration.
contract InvoiceManager is IInvoiceManager, ReentrancyGuard {
  IMerchantRegistry public immutable merchantRegistry;
  ITreasuryFactory public immutable treasuryFactory;

  uint256 public constant MAX_BATCH_SIZE = 35;
  uint256 public invoiceCount;

  mapping(uint256 invoiceId => Invoice) private _invoices;
  mapping(address merchant => mapping(bytes32 merchantRef => bool)) public usedMerchantReferences;
  mapping(address merchant => uint256[]) private _merchantInvoiceIds;
  mapping(address treasury => uint256[]) private _treasuryInvoiceIds;

  event InvoiceCreated(
    uint256 indexed invoiceId,
    address indexed merchant,
    address indexed treasury,
    uint256 vaultId,
    uint256 amount,
    address payoutAddress,
    PaymentMode paymentMode,
    uint256 connectionNonce,
    uint256 merchantStatusNonce,
    uint256 expiresAt,
    bytes32 merchantReference,
    bytes32 metadataHash
  );
  event InvoicePaymentAttempted(
    uint256 indexed invoiceId, address indexed treasury, uint256 indexed vaultId, uint256 amount
  );
  event InvoicePaymentFailed(
    uint256 indexed invoiceId, address indexed treasury, uint256 indexed vaultId, bytes32 failureReason
  );
  event InvoicePaid(
    uint256 indexed invoiceId,
    address indexed merchant,
    address indexed treasury,
    uint256 vaultId,
    address payoutAddress,
    uint256 amount
  );
  event InvoiceCancelled(uint256 indexed invoiceId, address indexed merchant);
  event InvoiceRejected(uint256 indexed invoiceId, address indexed customer);
  event InvoiceExpired(uint256 indexed invoiceId);
  event InvoiceInvalidated(uint256 indexed invoiceId, bytes32 reason);
  event BatchInvoicesCreated(address indexed merchant, uint256[] invoiceIds, bytes32 metadataHash);
  event BatchInvoiceSkipped(
    uint256 indexed targetIndex,
    address indexed merchant,
    address indexed treasury,
    uint256 vaultId,
    bytes32 merchantReference,
    bytes32 reason
  );

  error ZeroAddress();
  error ZeroAmount();
  error EmptyBatch();
  error BatchTooLarge(uint256 requested, uint256 maximum);
  error InvalidExpiration(uint256 expiresAt);
  error MerchantNotActive(address merchant);
  error InvalidTreasury(address treasury);
  error VaultNotFound(address treasury, uint256 vaultId);
  error VaultPaused(address treasury, uint256 vaultId);
  error VaultExpired(address treasury, uint256 vaultId, uint256 expiresAt);
  error MerchantNotConnected(address treasury, uint256 vaultId, address merchant);
  error DuplicateMerchantReference(address merchant, bytes32 merchantReference);
  error InvoiceNotFound(uint256 invoiceId);
  error InvalidInvoiceStatus(uint256 invoiceId, InvoiceStatus status);
  error InvoiceHasExpired(uint256 invoiceId, uint256 expiresAt);
  error InvoiceNotYetExpired(uint256 invoiceId, uint256 expiresAt);
  error UnauthorizedMerchant(uint256 invoiceId, address caller);
  error UnauthorizedCustomer(uint256 invoiceId, address caller);
  error UnauthorizedBatchItemCaller(address caller);
  error UnexpectedBatchItemFailure(uint256 targetIndex, bytes32 reasonHash);
  error InvoiceAuthorizationChanged(uint256 invoiceId);
  error InvoiceAuthorizationStillValid(uint256 invoiceId);

  constructor(IMerchantRegistry merchantRegistry_, ITreasuryFactory treasuryFactory_) {
    if (address(merchantRegistry_) == address(0) || address(treasuryFactory_) == address(0)) {
      revert ZeroAddress();
    }
    merchantRegistry = merchantRegistry_;
    treasuryFactory = treasuryFactory_;
  }

  /// @notice Create an invoice for a customer's merchant-connected vault. Attempts immediate
  ///         settlement if the vault's payment mode is AUTO_PAY.
  function createInvoice(
    address treasury,
    uint256 vaultId,
    uint256 amount,
    bytes32 merchantReference,
    bytes32 metadataHash,
    uint256 expiresAt
  ) external nonReentrant returns (uint256 invoiceId) {
    if (!merchantRegistry.isActiveMerchant(msg.sender)) {
      revert MerchantNotActive(msg.sender);
    }
    if (expiresAt <= block.timestamp) revert InvalidExpiration(expiresAt);

    Merchant memory merchantProfile = merchantRegistry.getMerchant(msg.sender);
    if (merchantProfile.payoutAddress == address(0)) revert ZeroAddress();

    invoiceId = _createInvoiceFor(
      msg.sender,
      merchantProfile.payoutAddress,
      treasury,
      vaultId,
      amount,
      merchantReference,
      metadataHash,
      expiresAt
    );
  }

  /// @notice Create invoices for multiple subscribed customer vaults in a single transaction.
  ///         Invalid recipients are skipped independently; Auto-pay policy failures leave valid invoices pending.
  function createInvoicesBatch(
    BatchInvoiceTarget[] calldata targets,
    bytes32 metadataHash,
    uint256 expiresAt
  ) external nonReentrant returns (uint256[] memory invoiceIds) {
    uint256 len = targets.length;
    if (len == 0) revert EmptyBatch();
    if (len > MAX_BATCH_SIZE) revert BatchTooLarge(len, MAX_BATCH_SIZE);
    if (!merchantRegistry.isActiveMerchant(msg.sender)) {
      revert MerchantNotActive(msg.sender);
    }
    if (expiresAt <= block.timestamp) revert InvalidExpiration(expiresAt);

    Merchant memory merchantProfile = merchantRegistry.getMerchant(msg.sender);
    if (merchantProfile.payoutAddress == address(0)) revert ZeroAddress();

    invoiceIds = new uint256[](len);
    for (uint256 i = 0; i < len; i++) {
      BatchInvoiceTarget calldata target = targets[i];
      try this.createBatchInvoiceItem(
        msg.sender, merchantProfile.payoutAddress, target, metadataHash, expiresAt
      ) returns (uint256 invoiceId) {
        invoiceIds[i] = invoiceId;
      } catch (bytes memory reason) {
        bytes32 skipReason = _classifyBatchValidationFailure(reason);
        if (skipReason == bytes32(0)) revert UnexpectedBatchItemFailure(i, keccak256(reason));
        emit BatchInvoiceSkipped(
          i, msg.sender, target.treasury, target.vaultId, target.merchantReference, skipReason
        );
      }
    }

    emit BatchInvoicesCreated(msg.sender, invoiceIds, metadataHash);
  }

  /// @dev Isolated external frame lets a recipient validation revert without reverting other items.
  ///      The function is callable only by this contract through createInvoicesBatch.
  function createBatchInvoiceItem(
    address merchant,
    address payoutAddress,
    BatchInvoiceTarget calldata target,
    bytes32 metadataHash,
    uint256 expiresAt
  ) external returns (uint256 invoiceId) {
    if (msg.sender != address(this)) revert UnauthorizedBatchItemCaller(msg.sender);
    return _createInvoiceFor(
      merchant,
      payoutAddress,
      target.treasury,
      target.vaultId,
      target.amount,
      target.merchantReference,
      metadataHash,
      expiresAt
    );
  }

  function _classifyBatchValidationFailure(bytes memory reason) private pure returns (bytes32) {
    if (reason.length < 4) return bytes32(0);
    bytes4 selector;
    assembly {
      selector := mload(add(reason, 32))
    }
    if (selector == InvalidTreasury.selector) return bytes32("INVALID_TREASURY");
    if (selector == ZeroAmount.selector) return bytes32("ZERO_AMOUNT");
    if (selector == DuplicateMerchantReference.selector) return bytes32("DUPLICATE_REFERENCE");
    if (selector == VaultNotFound.selector) return bytes32("VAULT_NOT_FOUND");
    if (selector == VaultPaused.selector) return bytes32("VAULT_PAUSED");
    if (selector == VaultExpired.selector) return bytes32("VAULT_EXPIRED");
    if (selector == MerchantNotConnected.selector) return bytes32("MERCHANT_NOT_CONNECTED");
    return bytes32(0);
  }

  function _createInvoiceFor(
    address merchant,
    address payoutAddress,
    address treasury,
    uint256 vaultId,
    uint256 amount,
    bytes32 merchantReference,
    bytes32 metadataHash,
    uint256 expiresAt
  ) private returns (uint256 invoiceId) {
    if (!treasuryFactory.isTreasury(treasury)) revert InvalidTreasury(treasury);
    if (amount == 0) revert ZeroAmount();
    if (usedMerchantReferences[merchant][merchantReference]) {
      revert DuplicateMerchantReference(merchant, merchantReference);
    }

    (PaymentMode mode, uint256 connectionNonce) = _validateConnection(treasury, vaultId, merchant);

    invoiceId = ++invoiceCount;
    usedMerchantReferences[merchant][merchantReference] = true;

    _invoices[invoiceId] = Invoice({
      id: invoiceId,
      merchant: merchant,
      treasury: treasury,
      payoutAddress: payoutAddress,
      vaultId: vaultId,
      amount: amount,
      createdAt: block.timestamp,
      expiresAt: expiresAt,
      paidAt: 0,
      connectionNonce: connectionNonce,
      merchantStatusNonce: merchantRegistry.merchantStatusNonce(merchant),
      merchantReference: merchantReference,
      metadataHash: metadataHash,
      paymentMode: mode,
      status: InvoiceStatus.PENDING,
      lastFailureReason: bytes32(0)
    });

    _merchantInvoiceIds[merchant].push(invoiceId);
    _treasuryInvoiceIds[treasury].push(invoiceId);

    _emitInvoiceCreated(invoiceId);

    if (mode == PaymentMode.AUTO_PAY) {
      _attemptAutoPay(invoiceId);
    }
  }

  function _validateConnection(address treasury, uint256 vaultId, address merchant)
    private
    view
    returns (PaymentMode mode, uint256 connectionNonce)
  {
    (
      bool exists,
      bool active,
      uint256 vaultExpiresAt,
      address connectedMerchant,
      PaymentMode vaultMode,
      uint256 nonce
    ) = ITreasury(treasury).getVaultForInvoice(vaultId);

    if (!exists) revert VaultNotFound(treasury, vaultId);
    if (connectedMerchant != merchant) revert MerchantNotConnected(treasury, vaultId, merchant);
    if (!active) revert VaultPaused(treasury, vaultId);
    if (vaultExpiresAt != 0 && block.timestamp >= vaultExpiresAt) {
      revert VaultExpired(treasury, vaultId, vaultExpiresAt);
    }

    return (vaultMode, nonce);
  }

  function _emitInvoiceCreated(uint256 invoiceId) private {
    Invoice storage inv = _invoices[invoiceId];
    emit InvoiceCreated(
      inv.id,
      inv.merchant,
      inv.treasury,
      inv.vaultId,
      inv.amount,
      inv.payoutAddress,
      inv.paymentMode,
      inv.connectionNonce,
      inv.merchantStatusNonce,
      inv.expiresAt,
      inv.merchantReference,
      inv.metadataHash
    );
  }

  function _attemptAutoPay(uint256 invoiceId) private {
    Invoice storage inv = _invoices[invoiceId];
    inv.status = InvoiceStatus.PROCESSING;
    emit InvoicePaymentAttempted(invoiceId, inv.treasury, inv.vaultId, inv.amount);

    try ITreasury(inv.treasury).executeInvoicePayment(invoiceId) {
      inv.status = InvoiceStatus.PAID;
      inv.paidAt = block.timestamp;
      inv.lastFailureReason = bytes32(0);
      emit InvoicePaid(invoiceId, inv.merchant, inv.treasury, inv.vaultId, inv.payoutAddress, inv.amount);
    } catch (bytes memory reason) {
      bytes32 code = _classifyFailure(reason);
      if (code == bytes32(0)) _revertBytes(reason);
      inv.status = InvoiceStatus.PENDING;
      inv.lastFailureReason = code;
      emit InvoicePaymentFailed(invoiceId, inv.treasury, inv.vaultId, code);
    }
  }

  /// @notice Explicitly settle a PENDING invoice (for USER_PAY invoices or retrying failed AUTO_PAY).
  function payInvoice(uint256 invoiceId) external nonReentrant {
    Invoice storage inv = _requireInvoice(invoiceId);
    if (inv.status != InvoiceStatus.PENDING) revert InvalidInvoiceStatus(invoiceId, inv.status);
    if (msg.sender != ITreasury(inv.treasury).owner()) revert UnauthorizedCustomer(invoiceId, msg.sender);
    if (block.timestamp >= inv.expiresAt) revert InvoiceHasExpired(invoiceId, inv.expiresAt);
    if (_isAuthorizationStale(inv)) revert InvoiceAuthorizationChanged(invoiceId);

    inv.status = InvoiceStatus.PROCESSING;
    emit InvoicePaymentAttempted(invoiceId, inv.treasury, inv.vaultId, inv.amount);

    ITreasury(inv.treasury).executeInvoicePayment(invoiceId);

    inv.status = InvoiceStatus.PAID;
    inv.paidAt = block.timestamp;
    inv.lastFailureReason = bytes32(0);
    emit InvoicePaid(invoiceId, inv.merchant, inv.treasury, inv.vaultId, inv.payoutAddress, inv.amount);
  }

  /// @notice Anyone may permanently invalidate a pending invoice after its merchant or vault
  ///         authorization changes. This keeps stale invoices visible without allowing settlement.
  function invalidateInvoice(uint256 invoiceId) external {
    Invoice storage inv = _requireInvoice(invoiceId);
    if (inv.status != InvoiceStatus.PENDING) revert InvalidInvoiceStatus(invoiceId, inv.status);
    if (!_isAuthorizationStale(inv)) revert InvoiceAuthorizationStillValid(invoiceId);

    inv.status = InvoiceStatus.INVALIDATED;
    emit InvoiceInvalidated(invoiceId, _invalidationReason(inv));
  }

  function isInvoiceAuthorizationStale(uint256 invoiceId) external view returns (bool) {
    return _isAuthorizationStale(_requireInvoice(invoiceId));
  }

  function cancelInvoice(uint256 invoiceId) external {
    Invoice storage inv = _requireInvoice(invoiceId);
    if (msg.sender != inv.merchant) revert UnauthorizedMerchant(invoiceId, msg.sender);
    if (inv.status != InvoiceStatus.PENDING) revert InvalidInvoiceStatus(invoiceId, inv.status);

    inv.status = InvoiceStatus.CANCELLED;
    emit InvoiceCancelled(invoiceId, msg.sender);
  }

  function rejectInvoice(uint256 invoiceId) external {
    Invoice storage inv = _requireInvoice(invoiceId);
    if (msg.sender != ITreasury(inv.treasury).owner()) revert UnauthorizedCustomer(invoiceId, msg.sender);
    if (inv.status != InvoiceStatus.PENDING) revert InvalidInvoiceStatus(invoiceId, inv.status);

    inv.status = InvoiceStatus.REJECTED;
    emit InvoiceRejected(invoiceId, msg.sender);
  }

  function expireInvoice(uint256 invoiceId) external {
    Invoice storage inv = _requireInvoice(invoiceId);
    if (inv.status != InvoiceStatus.PENDING) revert InvalidInvoiceStatus(invoiceId, inv.status);
    if (block.timestamp < inv.expiresAt) revert InvoiceNotYetExpired(invoiceId, inv.expiresAt);

    inv.status = InvoiceStatus.EXPIRED;
    emit InvoiceExpired(invoiceId);
  }

  function getInvoice(uint256 invoiceId) external view returns (Invoice memory) {
    return _requireInvoice(invoiceId);
  }

  function getMerchantInvoiceIds(address merchant) external view returns (uint256[] memory) {
    return _merchantInvoiceIds[merchant];
  }

  function getTreasuryInvoiceIds(address treasury) external view returns (uint256[] memory) {
    return _treasuryInvoiceIds[treasury];
  }

  function getMerchantInvoices(address merchant) external view returns (Invoice[] memory list) {
    uint256[] storage ids = _merchantInvoiceIds[merchant];
    list = new Invoice[](ids.length);
    for (uint256 i = 0; i < ids.length; i++) {
      list[i] = _invoices[ids[i]];
    }
  }

  function getTreasuryInvoices(address treasury) external view returns (Invoice[] memory list) {
    uint256[] storage ids = _treasuryInvoiceIds[treasury];
    list = new Invoice[](ids.length);
    for (uint256 i = 0; i < ids.length; i++) {
      list[i] = _invoices[ids[i]];
    }
  }

  function _requireInvoice(uint256 invoiceId) private view returns (Invoice storage inv) {
    if (invoiceId == 0 || invoiceId > invoiceCount) revert InvoiceNotFound(invoiceId);
    inv = _invoices[invoiceId];
  }

  function _classifyFailure(bytes memory reason) private pure returns (bytes32) {
    if (reason.length < 4) return bytes32(0);
    bytes4 selector;
    assembly {
      selector := mload(add(reason, 32))
    }
    if (selector == Treasury.InsufficientVaultBalance.selector) return bytes32("INSUFFICIENT_VAULT_BALANCE");
    if (selector == Treasury.ExceedsMaxPerTransaction.selector) return bytes32("EXCEEDS_MAX_PER_TX");
    if (selector == Treasury.ExceedsPeriodLimit.selector) return bytes32("EXCEEDS_PERIOD_LIMIT");
    if (selector == Treasury.VaultPaused.selector) return bytes32("VAULT_PAUSED");
    if (selector == Treasury.VaultExpired.selector) return bytes32("VAULT_EXPIRED");
    if (selector == Treasury.RecipientNotAllowed.selector) return bytes32("RECIPIENT_NOT_ALLOWED");
    if (selector == Treasury.MerchantNotActive.selector) return bytes32("MERCHANT_NOT_ACTIVE");
    if (selector == Treasury.MerchantMismatch.selector) return bytes32("MERCHANT_DISCONNECTED");
    if (selector == Treasury.InvalidConnectionNonce.selector) return bytes32("STALE_CONNECTION_NONCE");
    if (selector == Treasury.InvalidMerchantStatusNonce.selector) return bytes32("STALE_MERCHANT_STATUS");
    return bytes32(0);
  }

  function _isAuthorizationStale(Invoice memory inv) private view returns (bool) {
    if (merchantRegistry.merchantStatusNonce(inv.merchant) != inv.merchantStatusNonce) return true;

    (
      bool exists,
      ,
      ,
      address connectedMerchant,
      PaymentMode currentMode,
      uint256 currentConnectionNonce
    ) = ITreasury(inv.treasury).getVaultForInvoice(inv.vaultId);
    return !exists || connectedMerchant != inv.merchant || currentMode != inv.paymentMode
      || currentConnectionNonce != inv.connectionNonce;
  }

  function _invalidationReason(Invoice memory inv) private view returns (bytes32) {
    if (merchantRegistry.merchantStatusNonce(inv.merchant) != inv.merchantStatusNonce) {
      return bytes32("MERCHANT_STATUS_CHANGED");
    }
    return bytes32("VAULT_CONNECTION_CHANGED");
  }

  function _revertBytes(bytes memory reason) private pure {
    assembly ("memory-safe") {
      revert(add(reason, 0x20), mload(reason))
    }
  }
}
