import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
} from "viem";

/** Turns wallet / RPC / revert errors into a clear, actionable message. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  const dup =
    /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(
      fullMessage(error),
    );
  if (dup) {
    return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  }
  if (
    /not been authorized|unauthorized provider|code:\s*4100/i.test(
      fullMessage(error),
    )
  ) {
    return "Wallet account or method not authorized for this site (code 4100). Disconnect and reconnect your wallet, or authorize this account in MetaMask → Connected Sites.";
  }
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) {
      return "You cancelled the request in your wallet. Nothing was sent.";
    }
    const revert = error.walk(
      (e) => e instanceof ContractFunctionRevertedError,
    );
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      switch (name) {
        case "TreasuryAlreadyExists":
          return "This wallet already initialized its Treasury.";
        case "Unauthorized":
          return "Only the Treasury owner can perform this operation.";
        case "ZeroAmount":
          return "The amount must be greater than zero.";
        case "ZeroAddress":
          return "A non-zero wallet address is required.";
        case "EmptyBatch":
          return "Select at least one subscribed customer vault.";
        case "BatchTooLarge":
          return "Too many recipients selected for a single batch transaction (max 35).";
        case "VaultPaused":
          return "VaultPaused: this vault is paused. Reactivate it before making payments.";
        case "VaultExpired":
          return "VaultExpired: this vault's expiration date has passed.";
        case "InsufficientUnallocatedBalance":
          return "Insufficient unallocated treasury balance for this operation.";
        case "InsufficientVaultBalance":
          return "InsufficientVaultBalance: this vault does not have enough allocated tUSD8.";
        case "ExceedsMaxPerTransaction":
          return "ExceedsMaxPerTransaction: amount exceeds this vault's per-transaction limit.";
        case "ExceedsPeriodLimit":
          return "ExceedsPeriodLimit: amount exceeds this vault's remaining period spending limit.";
        case "RecipientNotAllowed":
          return "RecipientNotAllowed: recipient is not in this vault's allowlist.";
        case "DelegateNotActive":
          return "DelegateNotActive: delegate permission is inactive or revoked for this vault.";
        case "DelegateExpired":
          return "DelegateExpired: delegate permission has expired.";
        case "ExceedsDelegateAllowance":
          return "ExceedsDelegateAllowance: payment exceeds delegate's cumulative allowance.";
        case "MerchantNotActive":
          return "MerchantNotActive: merchant must be approved by an admin and active on-chain.";
        case "UnauthorizedAdmin":
          return "UnauthorizedAdmin: only the MerchantRegistry admin wallet can perform this review action.";
        case "OwnableUnauthorizedAccount":
          return "Only the current MerchantRegistry admin can perform this action, or only the nominated wallet can accept the transfer.";
        case "MerchantNotApproved":
          return "MerchantNotApproved: merchant registration must be approved by an admin first.";
        case "MerchantAlreadyApproved":
          return "MerchantAlreadyApproved: this merchant is already approved.";
        case "MerchantAlreadyRegistered":
          return "This wallet is already registered as a merchant.";
        case "VaultAlreadyConnected":
          return "Disconnect the currently connected merchant before connecting another.";
        case "MerchantNotConnected":
          return "No merchant is connected to this vault.";
        case "InvalidConnectionNonce":
          return "InvalidConnectionNonce: merchant connection or mode changed since this invoice was issued.";
        case "InvalidMerchantStatusNonce":
          return "The merchant's approval status changed after this invoice was issued.";
        case "InvoiceAuthorizationChanged":
          return "This invoice's merchant or vault authorization changed. Refresh it and invalidate the stale invoice.";
        case "InvoiceAuthorizationStillValid":
          return "This invoice is still authorized and does not need to be invalidated.";
        case "DuplicateMerchantReference":
          return "DuplicateMerchantReference: this invoice reference was already used.";
        case "InvoiceHasExpired":
          return "InvoiceHasExpired: this invoice has passed its expiration timestamp.";
        case "InvalidInvoiceStatus":
          return "This invoice is no longer pending.";
        case "UnauthorizedCustomer":
          return "Only the customer Treasury owner can approve or reject this invoice.";
        case "UnauthorizedMerchant":
          return "Only the issuing merchant can cancel this invoice.";
        case "AlreadyPaid":
          return "This order is already paid.";
      }
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason))
        return "Invalid signature. Sign again.";
      if (/expired/i.test(reason)) return "Authorization or invoice expired.";
      if (/exceeds balance|insufficient/i.test(reason))
        return "Insufficient tUSD8 balance.";
      if (/allowance/i.test(reason)) return "Token allowance is too low.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) {
      return "Not enough tQDAY for gas. Claim test tQDAY from the QDay faucet.";
    }
    return error.shortMessage;
  }
  return error.message;
}

function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as {
    message?: unknown;
    details?: unknown;
    cause?: unknown;
    data?: { cause?: unknown; message?: unknown };
  };
  return [
    e.message,
    e.details,
    e.data?.message,
    fullMessage(e.cause, depth + 1),
    fullMessage(e.data?.cause, depth + 1),
  ]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
