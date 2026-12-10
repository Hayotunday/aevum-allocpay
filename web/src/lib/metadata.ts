import {
  hexToString,
  keccak256,
  stringToHex,
  type Address,
  type Hex,
} from "viem";

export interface MerchantProfileMetadata {
  name: string;
  description: string;
  logoUrl?: string;
}

export interface InvoiceDetailsMetadata {
  reference: string;
  description: string;
  lineItems?: Array<{ label: string; amount: string }>;
}

const MERCHANT_META_PREFIX = "allocpay:merchant-meta:v1:";
const INVOICE_META_PREFIX = "allocpay:invoice-meta:v1:";

export function hashMerchantProfile(profile: MerchantProfileMetadata): Hex {
  const canonical = JSON.stringify({
    name: profile.name.trim(),
    description: profile.description.trim(),
    logoUrl: (profile.logoUrl ?? "").trim(),
  });
  return keccak256(stringToHex(canonical));
}

export function hashInvoiceDetails(details: InvoiceDetailsMetadata): Hex {
  const canonical = JSON.stringify({
    reference: details.reference.trim(),
    description: details.description.trim(),
    lineItems: details.lineItems ?? [],
  });
  return keccak256(stringToHex(canonical));
}

export function saveMerchantProfile(
  hash: Hex,
  profile: MerchantProfileMetadata,
) {
  try {
    localStorage.setItem(
      `${MERCHANT_META_PREFIX}${hash.toLowerCase()}`,
      JSON.stringify(profile),
    );
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function loadVerifiedMerchantProfile(
  hash: Hex,
): MerchantProfileMetadata | null {
  try {
    const raw = localStorage.getItem(
      `${MERCHANT_META_PREFIX}${hash.toLowerCase()}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MerchantProfileMetadata;
    if (hashMerchantProfile(parsed).toLowerCase() !== hash.toLowerCase())
      return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Load public merchant profiles shared through the server-side profile store. */
export async function loadSharedMerchantProfiles(
  chainId: number,
  hashes: Hex[],
): Promise<Map<string, MerchantProfileMetadata>> {
  const uniqueHashes = [...new Set(hashes.map((hash) => hash.toLowerCase()))];
  const profiles = new Map<string, MerchantProfileMetadata>();
  if (uniqueHashes.length === 0) return profiles;

  try {
    for (let offset = 0; offset < uniqueHashes.length; offset += 50) {
      const params = new URLSearchParams({ chainId: String(chainId) });
      for (const hash of uniqueHashes.slice(offset, offset + 50)) {
        params.append("hash", hash);
      }
      const response = await fetch(`/api/merchant-profile?${params}`, {
        cache: "no-store",
      });
      if (!response.ok) continue;
      const body = (await response.json()) as {
        profiles?: Record<string, MerchantProfileMetadata>;
      };
      for (const [hash, profile] of Object.entries(body.profiles ?? {})) {
        if (hashMerchantProfile(profile).toLowerCase() === hash.toLowerCase()) {
          profiles.set(hash.toLowerCase(), profile);
        }
      }
    }
  } catch {
    // A local profile cache remains available if the shared profile API is offline.
  }
  return profiles;
}

export function saveInvoiceDetails(hash: Hex, details: InvoiceDetailsMetadata) {
  try {
    localStorage.setItem(
      `${INVOICE_META_PREFIX}${hash.toLowerCase()}`,
      JSON.stringify(details),
    );
  } catch {
    // Ignore storage errors
  }
}

export function loadVerifiedInvoiceDetails(
  hash: Hex,
): InvoiceDetailsMetadata | null {
  try {
    const raw = localStorage.getItem(
      `${INVOICE_META_PREFIX}${hash.toLowerCase()}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as InvoiceDetailsMetadata;
    if (hashInvoiceDetails(parsed).toLowerCase() !== hash.toLowerCase())
      return null;
    return parsed;
  } catch {
    return null;
  }
}

export const INVOICE_STATUS_LABELS = [
  "None",
  "Pending",
  "Processing",
  "Paid",
  "Cancelled",
  "Rejected",
  "Expired",
  "Invalidated",
] as const;

export type InvoiceStatusLabel = (typeof INVOICE_STATUS_LABELS)[number];

export function decodeBytes32Text(value: Hex): string {
  if (!value || /^0x0+$/.test(value)) return "";
  try {
    return hexToString(value, { size: 32 }).replace(/\0+$/, "").trim();
  } catch {
    return value;
  }
}

export function explainFailureCode(codeHex: Hex): string {
  const code = decodeBytes32Text(codeHex);
  switch (code) {
    case "":
      return "";
    case "INSUFFICIENT_VAULT_BALANCE":
      return "Insufficient vault balance";
    case "EXCEEDS_MAX_PER_TX":
      return "Exceeds per-transaction limit";
    case "EXCEEDS_PERIOD_LIMIT":
      return "Exceeds period spending limit";
    case "VAULT_PAUSED":
      return "Vault is paused";
    case "VAULT_EXPIRED":
      return "Vault has expired";
    case "RECIPIENT_NOT_ALLOWED":
      return "Merchant payout address not on vault allowlist";
    case "MERCHANT_NOT_ACTIVE":
      return "Merchant is inactive";
    case "MERCHANT_DISCONNECTED":
      return "Merchant disconnected from vault";
    case "STALE_CONNECTION_NONCE":
      return "Connection authorization version changed";
    default:
      return code;
  }
}

export function periodLabel(seconds: bigint): string {
  if (seconds === 0n) return "No period cap";
  if (seconds === 86_400n) return "Daily";
  if (seconds === 604_800n) return "Weekly";
  if (seconds === 2_592_000n) return "Monthly (30d)";
  const hours = Number(seconds) / 3600;
  return Number.isInteger(hours)
    ? `Every ${hours}h`
    : `Every ${seconds.toString()}s`;
}

export function shortAddr(value: Address | string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}
