"use client";

import { merchantRegistryAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type Address } from "viem";
import { useAccount, useConfig } from "wagmi";
import {
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
} from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { ArrowLeftIcon } from "@/components/Icons";
import { explain } from "@/lib/errors";
import {
  hashMerchantProfile,
  saveMerchantProfile,
  shortAddr,
} from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";

export default function MerchantProfilePage() {
  const { net, select } = useNetwork();
  const { isConnected, chainId, address } = useAccount();
  const config = useConfig();
  const directory = useMerchantDirectory();

  const onNetwork = isConnected && chainId === net.chain.id;
  const registryReady = Boolean(net.merchantRegistry);
  const myMerchant = directory.myMerchant;

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [payoutAddress, setPayoutAddress] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  useEffect(() => {
    if (myMerchant) {
      setName(myMerchant.profile?.name ?? "");
      setDescription(myMerchant.profile?.description ?? "");
      setLogoUrl(myMerchant.profile?.logoUrl ?? "");
      setPayoutAddress(myMerchant.payoutAddress);
    } else if (address && !payoutAddress) {
      setPayoutAddress(address);
    }
  }, [myMerchant, address, payoutAddress]);

  async function runTx(
    key: string,
    loadingMsg: string,
    successMsg: string,
    fn: () => Promise<`0x${string}`>,
    afterConfirmed?: () => Promise<void>,
  ) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(key);
    const toastId = toast.loading(loadingMsg);
    try {
      const hash = await fn();
      toast.loading("Waiting for block confirmation…", { id: toastId });
      const rc = await waitForTransactionReceipt(config, {
        hash,
        chainId: net.chain.id,
      });
      if (rc.status !== "success")
        throw new Error("Transaction reverted on-chain.");
      await directory.refresh();
      if (afterConfirmed) {
        try {
          await afterConfirmed();
        } catch {
          toast.warning(
            "On-chain save confirmed, but the shared profile could not be published. Configure Supabase and apply the merchant profile migration, then save again.",
            { id: toastId },
          );
          return;
        }
      }
      toast.success(successMsg, { id: toastId });
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleSubmit() {
    if (!net.merchantRegistry || !address) return;
    if (!name.trim()) {
      toast.error("Enter a merchant / business name.");
      return;
    }
    if (name.trim().length > 80 || description.trim().length > 280) {
      toast.error(
        "Merchant name is limited to 80 characters and description to 280.",
      );
      return;
    }
    if (logoUrl.trim().length > 2048) {
      toast.error("Logo URL must be 2,048 characters or fewer.");
      return;
    }
    const payout = payoutAddress.trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(payout)) {
      toast.error("Enter a valid payout address.");
      return;
    }

    const profile = {
      name: name.trim(),
      description: description.trim(),
      logoUrl: logoUrl.trim() || undefined,
    };
    const metaHash = hashMerchantProfile(profile);
    saveMerchantProfile(metaHash, profile);

    const isUpdate = Boolean(myMerchant);
    await runTx(
      "save",
      isUpdate
        ? "Updating merchant profile on-chain…"
        : "Registering merchant in MerchantRegistry…",
      isUpdate
        ? "Merchant profile updated on-chain."
        : "Merchant registered in MerchantRegistry.",
      async () => {
        const { request } = await simulateContract(config, {
          account: address,
          address: net.merchantRegistry!,
          abi: merchantRegistryAbi,
          functionName: isUpdate ? "updateMerchant" : "registerMerchant",
          args: [metaHash, payout as Address],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      async () => {
        const response = await fetch("/api/merchant-profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chainId: net.chain.id,
            merchant: address,
            metadataHash: metaHash,
            profile,
          }),
        });
        if (!response.ok) throw new Error("Shared profile publication failed.");
      },
    );
  }

  async function handleToggleActive() {
    if (!net.merchantRegistry || !address || !myMerchant) return;
    const fnName = myMerchant.active
      ? "deactivateMerchant"
      : "reactivateMerchant";
    await runTx(
      "status",
      myMerchant.active ? "Deactivating merchant…" : "Reactivating merchant…",
      myMerchant.active ? "Merchant deactivated." : "Merchant reactivated.",
      async () => {
        const { request } = await simulateContract(config, {
          account: address,
          address: net.merchantRegistry!,
          abi: merchantRegistryAbi,
          functionName: fnName,
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
    );
  }

  const registeredDate =
    myMerchant && myMerchant.registeredAt > 0n
      ? new Date(Number(myMerchant.registeredAt) * 1000).toLocaleString()
      : "Not registered";

  const reviewedDate =
    myMerchant && myMerchant.reviewedAt > 0n
      ? new Date(Number(myMerchant.reviewedAt) * 1000).toLocaleString()
      : "Pending review";

  const approvalLabel = !myMerchant
    ? "Unregistered"
    : myMerchant.approvalStatus === 2
      ? myMerchant.active
        ? "Approved · Active"
        : "Approved · Paused"
      : myMerchant.approvalStatus === 3
        ? "Rejected"
        : "Pending Admin Approval";

  const approvalTone = !myMerchant
    ? "neutral"
    : myMerchant.approvalStatus === 2
      ? myMerchant.active
        ? "green"
        : "amber"
      : myMerchant.approvalStatus === 3
        ? "red"
        : "amber";

  return (
    <main className="shell">
      <div>
        <Link
          href="/merchant"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 13,
            color: "var(--accent)",
            textDecoration: "none",
            fontWeight: 500,
            marginBottom: 8,
          }}
        >
          <ArrowLeftIcon size={14} /> Back to Merchant portal
        </Link>
        <h1>Merchant registration &amp; profile</h1>
        <p className="page-sub">
          Register or update your merchant identity and settlement receiving
          address on <code className="mono">MerchantRegistry</code>.
        </p>
      </div>

      {isConnected && !onNetwork && (
        <div className="notice warn" role="alert">
          <strong>Wrong network</strong>
          <span>
            Switch to {net.label} to register or manage your merchant profile.
          </span>
          <button
            type="button"
            className="btn small"
            onClick={() => select(net.key)}
          >
            Switch to {net.label}
          </button>
        </div>
      )}

      {!registryReady ? (
        <div className="notice warn">
          <strong>MerchantRegistry address missing</strong>
          <span>Configure `NEXT_PUBLIC_MERCHANT_REGISTRY_AEVUM` first.</span>
        </div>
      ) : (
        <div className="split-7-5">
          {/* Left 7 cols */}
          <section className="ledger-card">
            <div className="ledger-card-head" style={{ alignItems: "center" }}>
              <div>
                <h2>Merchant profile &amp; payout address</h2>
                <p>
                  Profile details are hashed with keccak256 and anchored to
                  MerchantRegistry.
                </p>
              </div>
              {myMerchant && myMerchant.approvalStatus === 2 && (
                <button
                  type="button"
                  className={`btn small ${myMerchant.active ? "soft-danger" : "primary"}`}
                  disabled={busy !== null}
                  onClick={() => void handleToggleActive()}
                >
                  {myMerchant.active
                    ? "Deactivate merchant"
                    : "Reactivate merchant"}
                </button>
              )}
            </div>

            {myMerchant && myMerchant.approvalStatus === 1 && (
              <div className="notice warn">
                <strong>Awaiting Admin Approval</strong>
                <span>
                  Your merchant application is saved on-chain. An admin must
                  approve your address before customers can connect vaults or
                  you can issue invoices.
                </span>
              </div>
            )}

            {myMerchant && myMerchant.approvalStatus === 3 && (
              <div className="notice bad">
                <strong>Application Rejected</strong>
                <span>
                  Update your merchant metadata or payout address and save below
                  to resubmit for admin review.
                </span>
              </div>
            )}

            <label className="field-label">
              <span>Merchant / Business Name</span>
              <input
                className="field"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aevum Cloud Services"
              />
            </label>

            <label className="field-label">
              <span>Short description</span>
              <textarea
                className="field"
                rows={3}
                maxLength={280}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Enterprise cloud compute, billing webhooks, and infrastructure invoicing."
              />
            </label>

            <label className="field-label">
              <span>
                Receiving payout address (tUSD8 settlement destination)
              </span>
              <input
                readOnly
                className="field mono"
                value={payoutAddress}
                onChange={(e) => setPayoutAddress(e.target.value)}
                placeholder="0x…"
              />
            </label>

            <label className="field-label">
              <span>Logo / Brand URL (optional)</span>
              <input
                className="field"
                maxLength={2048}
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                placeholder="https://…"
              />
            </label>

            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn primary"
                disabled={!isConnected || !onNetwork || busy !== null}
                onClick={() => void handleSubmit()}
              >
                {busy === "save"
                  ? "Submitting…"
                  : myMerchant
                    ? "Save profile & payout changes"
                    : "Register merchant on-chain"}
              </button>
            </div>
          </section>

          {/* Right 5 cols */}
          <aside className="ledger-card">
            <div className="ledger-card-head" style={{ alignItems: "center" }}>
              <h2>On-chain registry record</h2>
              <span className={`ledger-pill ${approvalTone}`}>
                {approvalLabel}
              </span>
            </div>

            <div className="kv-ledger-rows">
              <div className="kv-ledger-row">
                <span>Merchant owner</span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <code className="mono">
                    {address ? shortAddr(address) : "Not connected"}
                  </code>
                  {address && (
                    <CopyButton value={address} label="merchant owner" />
                  )}
                </span>
              </div>
              <div className="kv-ledger-row">
                <span>Payout address</span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <code className="mono">
                    {myMerchant ? shortAddr(myMerchant.payoutAddress) : "—"}
                  </code>
                  {myMerchant && (
                    <CopyButton
                      value={myMerchant.payoutAddress}
                      label="payout address"
                    />
                  )}
                </span>
              </div>
              <div className="kv-ledger-row">
                <span>Metadata hash</span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <code className="mono">
                    {myMerchant ? shortAddr(myMerchant.metadataHash) : "—"}
                  </code>
                  {myMerchant && (
                    <CopyButton
                      value={myMerchant.metadataHash}
                      label="metadata hash"
                    />
                  )}
                </span>
              </div>
              <div className="kv-ledger-row">
                <span>Registered at</span>
                <span>{registeredDate}</span>
              </div>
              <div className="kv-ledger-row">
                <span>Reviewed at</span>
                <span>{reviewedDate}</span>
              </div>
              <div className="kv-ledger-row">
                <span>Registry contract</span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <a
                    href={`${(net.chain.blockExplorers?.default.url ?? "https://explorer-test.qday.info").replace(/\/$/, "")}/address/${net.merchantRegistry}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mono"
                    style={{ color: "var(--accent)", textDecoration: "none" }}
                  >
                    {shortAddr(net.merchantRegistry!)} ↗
                  </a>
                  <CopyButton
                    value={net.merchantRegistry!}
                    label="MerchantRegistry address"
                  />
                </span>
              </div>
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}
