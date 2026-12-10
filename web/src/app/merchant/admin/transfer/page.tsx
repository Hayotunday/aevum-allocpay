"use client";

import { merchantRegistryAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { getAddress, isAddress, zeroAddress, type Address, type Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { ArrowLeftIcon, ShieldCheckIcon } from "@/components/Icons";
import { explain } from "@/lib/errors";
import { shortAddr } from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";

export default function MerchantAdminTransferPage() {
  const { net, select } = useNetwork();
  const { address, isConnected, chainId } = useAccount();
  const config = useConfig();
  const directory = useMerchantDirectory();
  const [newAdmin, setNewAdmin] = useState("");
  const [busy, setBusy] = useState(false);
  const onNetwork = isConnected && chainId === net.chain.id;
  const canManage = directory.isAdmin && onNetwork;
  const canAccept = directory.isPendingAdmin && onNetwork;

  async function runAdminAction(
    action: "nominate" | "cancel" | "accept",
    newAdmin: Address | undefined,
    successMessage: string,
  ) {
    if (!net.merchantRegistry || !address || busy) return;
    setBusy(true);
    const toastId = toast.loading("Confirm the admin transaction in your wallet…");
    try {
      let hash: Hex;
      if (action === "accept") {
        const { request } = await simulateContract(config, {
          account: address,
          address: net.merchantRegistry,
          abi: merchantRegistryAbi,
          functionName: "acceptOwnership",
          chainId: net.chain.id,
        });
        hash = await writeContract(config, request);
      } else {
        const nominated = action === "cancel" ? zeroAddress : newAdmin;
        if (!nominated) throw new Error("Enter the wallet to nominate.");
        const { request } = await simulateContract(config, {
          account: address,
          address: net.merchantRegistry,
          abi: merchantRegistryAbi,
          functionName: "transferOwnership",
          args: [nominated],
          chainId: net.chain.id,
        });
        hash = await writeContract(config, request);
      }
      toast.loading("Waiting for on-chain confirmation…", { id: toastId });
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (receipt.status !== "success") throw new Error("Admin transaction reverted.");
      await directory.refresh();
      setNewAdmin("");
      toast.success(successMessage, { id: toastId });
    } catch (error) {
      toast.error(explain(error), { id: toastId });
    } finally {
      setBusy(false);
    }
  }

  function proposeTransfer() {
    const value = newAdmin.trim();
    if (!isAddress(value)) {
      toast.error("Enter a valid EVM wallet address.");
      return;
    }
    const normalized = getAddress(value);
    if (normalized.toLowerCase() === directory.adminAddress?.toLowerCase()) {
      toast.error("That wallet is already the merchant admin.");
      return;
    }
    void runAdminAction(
      "nominate",
      normalized,
      `Admin transfer proposed to ${shortAddr(normalized)}. The new wallet must accept it.`,
    );
  }

  if (!isConnected || !onNetwork) {
    return (
      <main className="shell">
        <section className="ledger-card" style={{ maxWidth: 600, margin: "24px auto" }}>
          <h1>Merchant admin transfer</h1>
          <p className="page-sub">Connect an admin or nominated wallet on {net.label}.</p>
          {isConnected && <button className="btn primary" onClick={() => select(net.key)}>Switch network</button>}
        </section>
      </main>
    );
  }

  if (directory.isAdminLoading) {
    return <main className="shell"><section className="ledger-card">Checking MerchantRegistry permissions…</section></main>;
  }

  if (!canManage && !canAccept) {
    return (
      <main className="shell">
        <section className="ledger-card" style={{ maxWidth: 600, margin: "24px auto" }}>
          <span className="ledger-pill red">Admin access required</span>
          <h1>Merchant admin transfer</h1>
          <p className="page-sub">Only the current admin can nominate a new admin. Only the nominated wallet can accept.</p>
          <p>Current admin: <code className="mono">{directory.adminAddress ? shortAddr(directory.adminAddress) : "—"}</code></p>
        </section>
      </main>
    );
  }

  return (
    <main className="shell">
      <Link href="/merchant/admin" className="btn secondary small" style={{ marginBottom: 14 }}>
        <ArrowLeftIcon size={14} /> Merchant approvals
      </Link>
      <div className="page-header-row">
        <div>
          <h1>Transfer merchant admin</h1>
          <p className="page-sub">Ownership uses a two-step handoff. The nominated wallet must accept before admin rights move.</p>
        </div>
        <span className="ledger-pill teal"><ShieldCheckIcon size={14} /> Two-step ownership</span>
      </div>

      <section className="ledger-card" style={{ maxWidth: 760, marginTop: 18 }}>
        <div className="kv-ledger-rows">
          <div className="kv-ledger-row">
            <span>Current admin</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <code className="mono">{directory.adminAddress ?? "—"}</code>
              {directory.adminAddress && <CopyButton value={directory.adminAddress} label="current admin address" />}
            </span>
          </div>
          <div className="kv-ledger-row">
            <span>Nominated admin</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <code className="mono">{directory.pendingOwnerAddress ?? "None"}</code>
              {directory.pendingOwnerAddress && <CopyButton value={directory.pendingOwnerAddress} label="nominated admin address" />}
            </span>
          </div>
        </div>

        {canManage && (
          <div style={{ display: "grid", gap: 12, marginTop: 22 }}>
            <label className="field-label">
              <span>New admin wallet address</span>
              <input className="field mono" value={newAdmin} onChange={(event) => setNewAdmin(event.target.value)} placeholder="0x…" autoComplete="off" />
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              {directory.pendingOwnerAddress && (
                <button className="btn secondary" disabled={busy} onClick={() => void runAdminAction("cancel", undefined, "Pending admin transfer cancelled.")}>
                  Cancel nomination
                </button>
              )}
              <button className="btn primary" disabled={busy || !newAdmin.trim()} onClick={proposeTransfer}>
                {busy ? "Submitting…" : "Nominate new admin"}
              </button>
            </div>
          </div>
        )}

        {canAccept && (
          <div style={{ marginTop: 22, display: "flex", justifyContent: "flex-end" }}>
            <button className="btn primary" disabled={busy} onClick={() => void runAdminAction("accept", undefined, "Merchant admin role accepted.")}>
              {busy ? "Submitting…" : "Accept admin role"}
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
