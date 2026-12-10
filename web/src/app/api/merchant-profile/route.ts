import { createClient } from "@supabase/supabase-js";
import { merchantRegistryAbi } from "@aevum-kit/aevum";
import { NextResponse } from "next/server";
import {
  createPublicClient,
  http,
  isAddress,
  isHex,
  type Address,
  type Hex,
} from "viem";
import { networkByChainId } from "@/lib/env";
import { hashMerchantProfile, type MerchantProfileMetadata } from "@/lib/metadata";

export const runtime = "nodejs";

type ProfileBody = {
  chainId: unknown;
  merchant: unknown;
  metadataHash: unknown;
  profile: unknown;
};

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const isProfile = (value: unknown): value is MerchantProfileMetadata => {
  if (!value || typeof value !== "object") return false;
  const profile = value as Record<string, unknown>;
  return (
    typeof profile.name === "string" &&
    typeof profile.description === "string" &&
    (profile.logoUrl === undefined || typeof profile.logoUrl === "string")
  );
};

function profileStore() {
  const url = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return undefined;
  return createClient(url, key, { auth: { persistSession: false } });
}

function validChainId(value: string | null): number | undefined {
  if (!value || !/^\d{1,12}$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function validHashes(values: string[]): Hex[] | undefined {
  if (values.length === 0 || values.length > 50) return undefined;
  if (values.some((value) => !isHex(value, { strict: true }) || value.length !== 66)) {
    return undefined;
  }
  return [...new Set(values.map((value) => value.toLowerCase() as Hex))];
}

/** Public profile lookup. Returned content is checked against its on-chain commitment. */
export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const chainId = validChainId(search.get("chainId"));
  const hashes = validHashes(search.getAll("hash"));
  if (!chainId || !hashes) return fail("Invalid chain ID or metadata hashes.", 400);

  const store = profileStore();
  if (!store) return fail("Shared merchant profile storage is not configured.", 503);

  const { data, error } = await store
    .from("merchant_profiles")
    .select("metadata_hash, profile")
    .eq("chain_id", chainId)
    .in("metadata_hash", hashes);
  if (error) return fail("Could not load shared merchant profiles.", 503);

  const profiles: Record<string, MerchantProfileMetadata> = {};
  for (const row of data ?? []) {
    if (typeof row.metadata_hash !== "string" || !isProfile(row.profile)) continue;
    const hash = row.metadata_hash.toLowerCase();
    if (hashMerchantProfile(row.profile).toLowerCase() === hash) {
      profiles[hash] = row.profile;
    }
  }
  return NextResponse.json(
    { profiles },
    { headers: { "Cache-Control": "public, max-age=30, stale-while-revalidate=120" } },
  );
}

/** Publish profile content only after verifying the submitting wallet's live registry record. */
export async function POST(request: Request) {
  let body: ProfileBody;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object") return fail("Invalid JSON body.", 400);
    body = parsed as ProfileBody;
  } catch {
    return fail("Invalid JSON body.", 400);
  }

  const chainId =
    typeof body.chainId === "number" && Number.isSafeInteger(body.chainId) && body.chainId > 0
      ? body.chainId
      : undefined;
  if (
    !chainId ||
    typeof body.merchant !== "string" ||
    !isAddress(body.merchant) ||
    typeof body.metadataHash !== "string" ||
    !isHex(body.metadataHash, { strict: true }) ||
    body.metadataHash.length !== 66 ||
    !isProfile(body.profile)
  ) {
    return fail("Malformed merchant profile request.", 400);
  }

  const merchant = body.merchant as Address;
  const metadataHash = body.metadataHash as Hex;
  const profile: MerchantProfileMetadata = {
    name: body.profile.name.trim(),
    description: body.profile.description.trim(),
    logoUrl: body.profile.logoUrl?.trim() || undefined,
  };
  if (!profile.name || profile.name.length > 80 || profile.description.length > 280) {
    return fail("Merchant name or description is outside the allowed length.", 400);
  }
  if (profile.logoUrl) {
    if (profile.logoUrl.length > 2048) return fail("Logo URL is too long.", 400);
    try {
      const logo = new URL(profile.logoUrl);
      if (logo.protocol !== "https:" && logo.protocol !== "http:") {
        return fail("Logo URL must use HTTP or HTTPS.", 400);
      }
    } catch {
      return fail("Logo URL must be a valid HTTP or HTTPS URL.", 400);
    }
  }
  if (hashMerchantProfile(profile).toLowerCase() !== metadataHash.toLowerCase()) {
    return fail("Profile content does not match its metadata hash.", 400);
  }

  const network = networkByChainId(chainId);
  if (!network?.merchantRegistry) return fail("Merchant registry is not configured for this network.", 400);
  const client = createPublicClient({
    chain: network.chain,
    transport: http(network.chain.rpcUrls.default.http[0]),
  });
  try {
    const record = await client.readContract({
      address: network.merchantRegistry,
      abi: merchantRegistryAbi,
      functionName: "getMerchant",
      args: [merchant],
    });
    if (
      record.owner.toLowerCase() !== merchant.toLowerCase() ||
      record.metadataHash.toLowerCase() !== metadataHash.toLowerCase()
    ) {
      return fail("Wallet's current on-chain merchant profile does not match this content.", 409);
    }
  } catch {
    return fail("Could not verify the merchant profile against the configured chain.", 503);
  }

  const store = profileStore();
  if (!store) return fail("Shared merchant profile storage is not configured.", 503);
  const { error } = await store.from("merchant_profiles").upsert(
    {
      chain_id: chainId,
      merchant_wallet: merchant.toLowerCase(),
      metadata_hash: metadataHash.toLowerCase(),
      profile,
    },
    { onConflict: "chain_id,metadata_hash" },
  );
  if (error) return fail("Could not save the shared merchant profile.", 503);
  return NextResponse.json({ saved: true });
}
