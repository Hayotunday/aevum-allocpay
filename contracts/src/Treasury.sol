// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IInvoiceManager} from "src/interfaces/IInvoiceManager.sol";
import {IMerchantRegistry} from "src/interfaces/IMerchantRegistry.sol";
import {ITreasury} from "src/interfaces/ITreasury.sol";

/// @title Treasury
/// @notice Holds one customer's tUSD8 and enforces internal Vault budgets, spending policies,
///         scoped delegates, merchant connections, and InvoiceManager-coordinated settlements.
contract Treasury is ITreasury, ReentrancyGuard {
  using SafeERC20 for IERC20;

  address public immutable owner;
  IERC20 public immutable token;
  IMerchantRegistry public immutable merchantRegistry;
  address public immutable invoiceManager;

  uint256 public totalAllocated;
  uint256 public vaultCount;

  mapping(uint256 vaultId => Vault) private _vaults;
  mapping(uint256 vaultId => mapping(address recipient => bool)) private _recipientAllowlist;
  mapping(uint256 vaultId => address[]) private _allowlistAddresses;
  mapping(uint256 vaultId => mapping(address recipient => bool)) private _allowlistTracked;

  mapping(uint256 vaultId => mapping(address delegate => DelegatePermission)) private _delegates;
  mapping(uint256 vaultId => address[]) private _vaultDelegateList;
  mapping(uint256 vaultId => mapping(address delegate => bool)) private _delegateTracked;

  event TreasuryDeposit(address indexed from, uint256 amount, bool viaPermit);
  event TreasuryWithdrawal(address indexed to, uint256 amount);
  event VaultCreated(
    uint256 indexed vaultId,
    string name,
    uint256 initialAllocation,
    uint256 maxPerTransaction,
    uint256 periodLimit,
    uint256 periodDuration,
    uint256 expiresAt,
    bool recipientAllowlistEnabled
  );
  event VaultFunded(uint256 indexed vaultId, uint256 amount, uint256 newBalance);
  event VaultDeallocated(uint256 indexed vaultId, uint256 amount, uint256 newBalance);
  event VaultPolicyUpdated(
    uint256 indexed vaultId,
    uint256 maxPerTransaction,
    uint256 periodLimit,
    uint256 periodDuration,
    uint256 expiresAt,
    bool recipientAllowlistEnabled
  );
  event VaultStatusChanged(uint256 indexed vaultId, bool active);
  event RecipientAllowlistUpdated(uint256 indexed vaultId, address indexed recipient, bool allowed);

  event DelegateAuthorized(
    uint256 indexed vaultId, address indexed delegate, uint256 maxTotalSpend, uint256 validUntil
  );
  event DelegateRevoked(uint256 indexed vaultId, address indexed delegate);
  event DelegatePaymentExecuted(
    uint256 indexed vaultId,
    address indexed delegate,
    address indexed recipient,
    uint256 amount,
    bytes32 referenceId
  );
  event PaymentExecuted(
    uint256 indexed vaultId,
    address indexed actor,
    address indexed recipient,
    uint256 amount,
    bytes32 referenceId,
    bool isDelegate
  );

  event MerchantConnected(
    address indexed treasury,
    uint256 indexed vaultId,
    address indexed merchant,
    PaymentMode mode,
    uint256 connectionNonce
  );
  event MerchantDisconnected(
    address indexed treasury, uint256 indexed vaultId, address indexed merchant, uint256 connectionNonce
  );
  event PaymentModeChanged(
    address indexed treasury,
    uint256 indexed vaultId,
    address indexed merchant,
    PaymentMode mode,
    uint256 connectionNonce
  );

  error ZeroAddress();
  error ZeroAmount();
  error EmptyName();
  error Unauthorized(address caller);
  error OnlyInvoiceManager(address caller);
  error VaultNotFound(uint256 vaultId);
  error VaultPaused(uint256 vaultId);
  error VaultExpired(uint256 vaultId, uint256 expiresAt);
  error InvalidExpiration(uint256 expiresAt);
  error InvalidPeriodConfig(uint256 periodLimit, uint256 periodDuration);
  error InsufficientUnallocatedBalance(uint256 requested, uint256 available);
  error InsufficientVaultBalance(uint256 requested, uint256 available);
  error ExceedsMaxPerTransaction(uint256 requested, uint256 maxPerTransaction);
  error ExceedsPeriodLimit(uint256 projectedSpent, uint256 periodLimit);
  error RecipientNotAllowed(uint256 vaultId, address recipient);
  error InvalidDelegate(address delegate);
  error DelegateNotActive(uint256 vaultId, address delegate);
  error DelegateExpired(uint256 vaultId, address delegate, uint256 validUntil);
  error ExceedsDelegateAllowance(uint256 projectedSpent, uint256 maxTotalSpend);
  error MerchantNotActive(address merchant);
  error VaultAlreadyConnected(uint256 vaultId, address currentMerchant);
  error MerchantNotConnected(uint256 vaultId);
  error InvalidInvoiceTreasury(address expected, address actual);
  error InvalidInvoiceStatus(uint256 invoiceId, InvoiceStatus status);
  error InvoiceExpired(uint256 invoiceId, uint256 expiresAt);
  error InvalidConnectionNonce(uint256 expected, uint256 actual);
  error PaymentModeMismatch(PaymentMode expected, PaymentMode actual);
  error MerchantMismatch(address expected, address actual);
  error InvalidMerchantStatusNonce(uint256 expected, uint256 actual);

  modifier onlyOwner() {
    if (msg.sender != owner) revert Unauthorized(msg.sender);
    _;
  }

  modifier onlyInvoiceManager() {
    if (msg.sender != invoiceManager) revert OnlyInvoiceManager(msg.sender);
    _;
  }

  constructor(IERC20 token_, IMerchantRegistry merchantRegistry_, address invoiceManager_, address owner_) {
    if (
      address(token_) == address(0) || address(merchantRegistry_) == address(0)
        || invoiceManager_ == address(0) || owner_ == address(0)
    ) {
      revert ZeroAddress();
    }
    token = token_;
    merchantRegistry = merchantRegistry_;
    invoiceManager = invoiceManager_;
    owner = owner_;
  }

  // ---------- Treasury Custody ----------

  /// @notice Deposit tUSD8 into the Treasury's unallocated balance via prior ERC-20 approval.
  function deposit(uint256 amount) external onlyOwner nonReentrant {
    if (amount == 0) revert ZeroAmount();
    token.safeTransferFrom(msg.sender, address(this), amount);
    emit TreasuryDeposit(msg.sender, amount, false);
  }

  /// @notice Deposit tUSD8 using an EIP-2612 permit signature from the owner.
  function depositWithPermit(uint256 amount, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
    external
    onlyOwner
    nonReentrant
  {
    if (amount == 0) revert ZeroAmount();
    IERC20Permit(address(token)).permit(msg.sender, address(this), amount, deadline, v, r, s);
    token.safeTransferFrom(msg.sender, address(this), amount);
    emit TreasuryDeposit(msg.sender, amount, true);
  }

  /// @notice Withdraw unallocated Treasury funds back to the owner.
  function withdraw(uint256 amount) external onlyOwner nonReentrant {
    if (amount == 0) revert ZeroAmount();
    uint256 available = unallocatedBalance();
    if (amount > available) revert InsufficientUnallocatedBalance(amount, available);
    token.safeTransfer(owner, amount);
    emit TreasuryWithdrawal(owner, amount);
  }

  function totalBalance() public view returns (uint256) {
    return token.balanceOf(address(this));
  }

  function unallocatedBalance() public view returns (uint256) {
    uint256 total = token.balanceOf(address(this));
    return total > totalAllocated ? total - totalAllocated : 0;
  }

  // ---------- Vault Management ----------

  function createVault(string calldata name, uint256 initialAllocation, VaultPolicy calldata policy)
    external
    onlyOwner
    returns (uint256 vaultId)
  {
    if (bytes(name).length == 0) revert EmptyName();
    _validatePolicy(policy);

    uint256 available = unallocatedBalance();
    if (initialAllocation > available) {
      revert InsufficientUnallocatedBalance(initialAllocation, available);
    }

    vaultId = ++vaultCount;
    uint256 periodIdx = policy.periodDuration > 0 ? block.timestamp / policy.periodDuration : 0;

    _vaults[vaultId] = Vault({
      id: vaultId,
      balance: initialAllocation,
      totalSpent: 0,
      maxPerTransaction: policy.maxPerTransaction,
      periodLimit: policy.periodLimit,
      periodDuration: policy.periodDuration,
      periodSpent: 0,
      currentPeriodIndex: periodIdx,
      expiresAt: policy.expiresAt,
      connectedMerchant: address(0),
      merchantConnectionNonce: 0,
      paymentMode: PaymentMode.USER_PAY,
      active: true,
      recipientAllowlistEnabled: policy.recipientAllowlistEnabled,
      name: name
    });

    if (initialAllocation > 0) {
      totalAllocated += initialAllocation;
    }

    emit VaultCreated(
      vaultId,
      name,
      initialAllocation,
      policy.maxPerTransaction,
      policy.periodLimit,
      policy.periodDuration,
      policy.expiresAt,
      policy.recipientAllowlistEnabled
    );

    if (initialAllocation > 0) {
      emit VaultFunded(vaultId, initialAllocation, initialAllocation);
    }
  }

  function allocateToVault(uint256 vaultId, uint256 amount) external onlyOwner {
    if (amount == 0) revert ZeroAmount();
    Vault storage vault = _requireVault(vaultId);
    uint256 available = unallocatedBalance();
    if (amount > available) revert InsufficientUnallocatedBalance(amount, available);

    vault.balance += amount;
    totalAllocated += amount;
    emit VaultFunded(vaultId, amount, vault.balance);
  }

  function deallocateFromVault(uint256 vaultId, uint256 amount) external onlyOwner {
    if (amount == 0) revert ZeroAmount();
    Vault storage vault = _requireVault(vaultId);
    if (amount > vault.balance) revert InsufficientVaultBalance(amount, vault.balance);

    vault.balance -= amount;
    totalAllocated -= amount;
    emit VaultDeallocated(vaultId, amount, vault.balance);
  }

  function updateVaultPolicy(uint256 vaultId, VaultPolicy calldata policy) external onlyOwner {
    Vault storage vault = _requireVault(vaultId);
    _validatePolicy(policy);

    if (policy.periodDuration != vault.periodDuration) {
      vault.periodDuration = policy.periodDuration;
      vault.currentPeriodIndex = policy.periodDuration > 0 ? block.timestamp / policy.periodDuration : 0;
      vault.periodSpent = 0;
    }

    vault.maxPerTransaction = policy.maxPerTransaction;
    vault.periodLimit = policy.periodLimit;
    vault.expiresAt = policy.expiresAt;
    vault.recipientAllowlistEnabled = policy.recipientAllowlistEnabled;

    emit VaultPolicyUpdated(
      vaultId,
      policy.maxPerTransaction,
      policy.periodLimit,
      policy.periodDuration,
      policy.expiresAt,
      policy.recipientAllowlistEnabled
    );
  }

  function setVaultActive(uint256 vaultId, bool active) external onlyOwner {
    Vault storage vault = _requireVault(vaultId);
    vault.active = active;
    emit VaultStatusChanged(vaultId, active);
  }

  function setRecipientAllowed(uint256 vaultId, address recipient, bool allowed) external onlyOwner {
    _requireVault(vaultId);
    if (recipient == address(0)) revert ZeroAddress();
    if (allowed && !_allowlistTracked[vaultId][recipient]) {
      _allowlistTracked[vaultId][recipient] = true;
      _allowlistAddresses[vaultId].push(recipient);
    }
    _recipientAllowlist[vaultId][recipient] = allowed;
    emit RecipientAllowlistUpdated(vaultId, recipient, allowed);
  }

  // ---------- Delegated Spending ----------

  function grantDelegate(uint256 vaultId, address delegate, uint256 maxTotalSpend, uint256 validUntil)
    external
    onlyOwner
  {
    _requireVault(vaultId);
    if (delegate == address(0) || delegate == owner) revert InvalidDelegate(delegate);
    if (maxTotalSpend == 0) revert ZeroAmount();
    if (validUntil != 0 && validUntil <= block.timestamp) revert InvalidExpiration(validUntil);

    if (!_delegateTracked[vaultId][delegate]) {
      _delegateTracked[vaultId][delegate] = true;
      _vaultDelegateList[vaultId].push(delegate);
    }

    _delegates[vaultId][delegate] =
      DelegatePermission({maxTotalSpend: maxTotalSpend, totalSpent: 0, validUntil: validUntil, active: true});

    emit DelegateAuthorized(vaultId, delegate, maxTotalSpend, validUntil);
  }

  function revokeDelegate(uint256 vaultId, address delegate) external onlyOwner {
    _requireVault(vaultId);
    if (delegate == address(0)) revert ZeroAddress();
    _delegates[vaultId][delegate].active = false;
    emit DelegateRevoked(vaultId, delegate);
  }

  // ---------- Merchant Connections ----------

  function connectMerchant(uint256 vaultId, address merchant, PaymentMode mode) external onlyOwner {
    Vault storage vault = _requireVault(vaultId);
    if (merchant == address(0)) revert ZeroAddress();
    if (!merchantRegistry.isActiveMerchant(merchant)) revert MerchantNotActive(merchant);
    if (vault.connectedMerchant != address(0)) {
      revert VaultAlreadyConnected(vaultId, vault.connectedMerchant);
    }

    vault.connectedMerchant = merchant;
    vault.paymentMode = mode;
    vault.merchantConnectionNonce += 1;

    emit MerchantConnected(address(this), vaultId, merchant, mode, vault.merchantConnectionNonce);
  }

  function disconnectMerchant(uint256 vaultId) external onlyOwner {
    Vault storage vault = _requireVault(vaultId);
    address previous = vault.connectedMerchant;
    if (previous == address(0)) revert MerchantNotConnected(vaultId);

    vault.connectedMerchant = address(0);
    vault.merchantConnectionNonce += 1;

    emit MerchantDisconnected(address(this), vaultId, previous, vault.merchantConnectionNonce);
  }

  function updatePaymentMode(uint256 vaultId, PaymentMode mode) external onlyOwner {
    Vault storage vault = _requireVault(vaultId);
    if (vault.connectedMerchant == address(0)) revert MerchantNotConnected(vaultId);

    vault.paymentMode = mode;
    vault.merchantConnectionNonce += 1;

    emit PaymentModeChanged(
      address(this), vaultId, vault.connectedMerchant, mode, vault.merchantConnectionNonce
    );
  }

  // ---------- Payments ----------

  /// @notice Direct payment by owner or vault-scoped delegate.
  function spend(uint256 vaultId, address recipient, uint256 amount, bytes32 referenceId)
    external
    nonReentrant
  {
    if (recipient == address(0)) revert ZeroAddress();
    if (amount == 0) revert ZeroAmount();

    bool isDelegate = msg.sender != owner;
    if (isDelegate) {
      DelegatePermission storage perm = _delegates[vaultId][msg.sender];
      if (!perm.active) revert DelegateNotActive(vaultId, msg.sender);
      if (perm.validUntil != 0 && block.timestamp >= perm.validUntil) {
        revert DelegateExpired(vaultId, msg.sender, perm.validUntil);
      }
      uint256 nextDelegateSpent = perm.totalSpent + amount;
      if (nextDelegateSpent > perm.maxTotalSpend) {
        revert ExceedsDelegateAllowance(nextDelegateSpent, perm.maxTotalSpend);
      }
      perm.totalSpent = nextDelegateSpent;
    }

    _consumeVaultBudget(vaultId, recipient, amount);
    token.safeTransfer(recipient, amount);

    emit PaymentExecuted(vaultId, msg.sender, recipient, amount, referenceId, isDelegate);
    if (isDelegate) {
      emit DelegatePaymentExecuted(vaultId, msg.sender, recipient, amount, referenceId);
    }
  }

  /// @notice Settle an invoice coordinated by InvoiceManager.
  function executeInvoicePayment(uint256 invoiceId) external onlyInvoiceManager nonReentrant {
    Invoice memory inv = IInvoiceManager(invoiceManager).getInvoice(invoiceId);
    if (inv.id != invoiceId || inv.id == 0) revert InvalidInvoiceStatus(invoiceId, inv.status);
    if (inv.treasury != address(this)) revert InvalidInvoiceTreasury(address(this), inv.treasury);
    if (inv.status != InvoiceStatus.PROCESSING) revert InvalidInvoiceStatus(invoiceId, inv.status);
    if (inv.amount == 0) revert ZeroAmount();
    if (inv.payoutAddress == address(0)) revert ZeroAddress();
    if (block.timestamp >= inv.expiresAt) revert InvoiceExpired(invoiceId, inv.expiresAt);
    if (!merchantRegistry.isActiveMerchant(inv.merchant)) revert MerchantNotActive(inv.merchant);
    uint256 currentMerchantStatusNonce = merchantRegistry.merchantStatusNonce(inv.merchant);
    if (currentMerchantStatusNonce != inv.merchantStatusNonce) {
      revert InvalidMerchantStatusNonce(inv.merchantStatusNonce, currentMerchantStatusNonce);
    }

    Vault storage vault = _requireVault(inv.vaultId);
    if (vault.connectedMerchant != inv.merchant) {
      revert MerchantMismatch(vault.connectedMerchant, inv.merchant);
    }
    if (vault.merchantConnectionNonce != inv.connectionNonce) {
      revert InvalidConnectionNonce(vault.merchantConnectionNonce, inv.connectionNonce);
    }
    if (vault.paymentMode != inv.paymentMode) {
      revert PaymentModeMismatch(vault.paymentMode, inv.paymentMode);
    }

    _consumeVaultBudget(inv.vaultId, inv.payoutAddress, inv.amount);
    token.safeTransfer(inv.payoutAddress, inv.amount);

    emit PaymentExecuted(
      inv.vaultId, inv.merchant, inv.payoutAddress, inv.amount, inv.merchantReference, false
    );
  }

  // ---------- Views ----------

  function getVault(uint256 vaultId) external view returns (Vault memory) {
    return _requireVault(vaultId);
  }

  function getVaults() external view returns (Vault[] memory list) {
    list = new Vault[](vaultCount);
    for (uint256 i = 0; i < vaultCount; i++) {
      list[i] = _vaults[i + 1];
    }
  }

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
    )
  {
    if (vaultId == 0 || vaultId > vaultCount) {
      return (false, false, 0, address(0), PaymentMode.USER_PAY, 0);
    }
    Vault storage v = _vaults[vaultId];
    return (true, v.active, v.expiresAt, v.connectedMerchant, v.paymentMode, v.merchantConnectionNonce);
  }

  function getVaultEffectivePeriodSpent(uint256 vaultId) external view returns (uint256) {
    Vault storage v = _requireVault(vaultId);
    if (v.periodLimit == 0 || v.periodDuration == 0) return 0;
    uint256 periodIdx = block.timestamp / v.periodDuration;
    return periodIdx == v.currentPeriodIndex ? v.periodSpent : 0;
  }

  function getDelegatePermission(uint256 vaultId, address delegate)
    external
    view
    returns (DelegatePermission memory)
  {
    return _delegates[vaultId][delegate];
  }

  function getVaultDelegates(uint256 vaultId) external view returns (address[] memory) {
    return _vaultDelegateList[vaultId];
  }

  function isRecipientAllowed(uint256 vaultId, address recipient) external view returns (bool) {
    return _recipientAllowlist[vaultId][recipient];
  }

  function getAllowedRecipients(uint256 vaultId) external view returns (address[] memory) {
    address[] storage tracked = _allowlistAddresses[vaultId];
    uint256 count = 0;
    for (uint256 i = 0; i < tracked.length; i++) {
      if (_recipientAllowlist[vaultId][tracked[i]]) count++;
    }
    address[] memory allowed = new address[](count);
    uint256 idx = 0;
    for (uint256 i = 0; i < tracked.length; i++) {
      if (_recipientAllowlist[vaultId][tracked[i]]) {
        allowed[idx++] = tracked[i];
      }
    }
    return allowed;
  }

  // ---------- Internals ----------

  function _consumeVaultBudget(uint256 vaultId, address recipient, uint256 amount) private {
    Vault storage vault = _requireVault(vaultId);
    if (!vault.active) revert VaultPaused(vaultId);
    if (vault.expiresAt != 0 && block.timestamp >= vault.expiresAt) {
      revert VaultExpired(vaultId, vault.expiresAt);
    }
    if (vault.recipientAllowlistEnabled && !_recipientAllowlist[vaultId][recipient]) {
      revert RecipientNotAllowed(vaultId, recipient);
    }
    if (vault.maxPerTransaction != 0 && amount > vault.maxPerTransaction) {
      revert ExceedsMaxPerTransaction(amount, vault.maxPerTransaction);
    }
    if (vault.periodLimit != 0) {
      uint256 periodIdx = block.timestamp / vault.periodDuration;
      if (periodIdx != vault.currentPeriodIndex) {
        vault.currentPeriodIndex = periodIdx;
        vault.periodSpent = 0;
      }
      uint256 nextPeriodSpent = vault.periodSpent + amount;
      if (nextPeriodSpent > vault.periodLimit) {
        revert ExceedsPeriodLimit(nextPeriodSpent, vault.periodLimit);
      }
      vault.periodSpent = nextPeriodSpent;
    }
    if (amount > vault.balance) revert InsufficientVaultBalance(amount, vault.balance);

    vault.balance -= amount;
    vault.totalSpent += amount;
    totalAllocated -= amount;
  }

  function _validatePolicy(VaultPolicy calldata policy) private view {
    if (policy.expiresAt != 0 && policy.expiresAt <= block.timestamp) {
      revert InvalidExpiration(policy.expiresAt);
    }
    if (policy.periodLimit > 0 && policy.periodDuration == 0) {
      revert InvalidPeriodConfig(policy.periodLimit, policy.periodDuration);
    }
  }

  function _requireVault(uint256 vaultId) private view returns (Vault storage vault) {
    if (vaultId == 0 || vaultId > vaultCount) revert VaultNotFound(vaultId);
    vault = _vaults[vaultId];
  }
}
