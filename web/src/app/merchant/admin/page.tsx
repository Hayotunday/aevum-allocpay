"use client";

import { merchantRegistryAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAccount, useConfig } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { ArrowLeftIcon, CheckIcon, CrossIcon, ShieldCheckIcon } from "@/components/Icons";
import { explain } from "@/lib/errors";
import { shortAddr } from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory, type DirectoryMerchant } from "@/lib/useMerchantDirectory";

type ReviewTab = "pending" | "approved" | "rejected" | "all";

function formatTimestamp(sec: bigint): string {
  if (sec <= 0n) return "—";
  return new Date(Number(sec) * 1000).toLocaleString();
}

export default function MerchantAdminApprovalPage() {
  const { net, select } = useNetwork();
  const { isConnected, chainId, address } = useAccount();
  const config = useConfig();
  const directory = useMerchantDirectory();

  const onNetwork = isConnected && chainId === net.chain.id;
  const [tab, setTab] = useState<ReviewTab>("pending");
  const [selectedOwner, setSelectedOwner] = useState<string>("");
  const [rejectReason, setRejectReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  const list = useMemo<DirectoryMerchant[]>(() => {
    if (tab === "pending") return directory.pendingMerchants;
    if (tab === "approved") return directory.approvedMerchants;
    if (tab === "rejected") return directory.rejectedMerchants;
    return directory.allMerchants;
  }, [
    tab,
    directory.pendingMerchants,
    directory.approvedMerchants,
    directory.rejectedMerchants,
    directory.allMerchants,
  ]);

  useEffect(() => {
    if (list.length === 0) {
      setSelectedOwner((prev) => (prev === "" ? prev : ""));
      return;
    }
    if (!list.some((m) => m.owner.toLowerCase() === selectedOwner.toLowerCase())) {
      setSelectedOwner(list[0].owner);
    }
  }, [list, selectedOwner]);

  const selected = useMemo(
    () => list.find((m) => m.owner.toLowerCase() === selectedOwner.toLowerCase()) ?? null,
    [list, selectedOwner],
  );

  async function handleApprove(merchant: DirectoryMerchant) {
    if (!net.merchantRegistry || !address || !directory.isAdmin || submitting.current) return;
    submitting.current = true;
    setBusy(`approve-${merchant.owner}`);
    const toastId = toast.loading("Confirm merchant approval in admin wallet…");
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: net.merchantRegistry,
        abi: merchantRegistryAbi,
        functionName: "approveMerchant",
        args: [merchant.owner],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      toast.loading("Waiting for on-chain approval confirmation…", { id: toastId });
      const rc = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (rc.status !== "success") throw new Error("Approval transaction reverted.");
      await directory.refresh();
      toast.success(
        `Approved ${merchant.profile?.name || shortAddr(merchant.owner)} on MerchantRegistry.`,
        { id: toastId },
      );
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleReject(merchant: DirectoryMerchant) {
    if (!net.merchantRegistry || !address || !directory.isAdmin || submitting.current) return;
    const reason = rejectReason.trim() || "Did not meet merchant registry requirements";
    submitting.current = true;
    setBusy(`reject-${merchant.owner}`);
    const toastId = toast.loading("Confirm merchant rejection in admin wallet…");
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: net.merchantRegistry,
        abi: merchantRegistryAbi,
        functionName: "rejectMerchant",
        args: [merchant.owner, reason],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      toast.loading("Waiting for block confirmation…", { id: toastId });
      const rc = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (rc.status !== "success") throw new Error("Rejection transaction reverted.");
      await directory.refresh();
      setRejectReason("");
      toast.success(
        `Rejected ${merchant.profile?.name || shortAddr(merchant.owner)}.`,
        { id: toastId },
      );
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  // Strictly inaccessible to non-admin wallets
  if (!isConnected || !onNetwork) {
    return (
      <main className="shell">
        <div className="ledger-card" style={{ maxWidth: 560, margin: "20px auto 0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldCheckIcon size={18} />
            <h2>Admin wallet required</h2>
          </div>
          <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Connect the <code className="mono">MerchantRegistry</code> admin wallet on {net.label} to
            access merchant approvals.
          </p>
          <div style={{ display: "flex", gap: 10 }}>
            {isConnected && !onNetwork && (
              <button type="button" className="btn primary small" onClick={() => select(net.key)}>
                Switch to {net.label}
              </button>
            )}
            <Link href="/merchant" className="btn secondary small">
              Back to Merchant portal
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (directory.isAdminLoading) {
    return (
      <main className="shell">
        <div className="ledger-card">
          <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Verifying registry admin permissions…
          </p>
        </div>
      </main>
    );
  }

  if (!directory.isAdmin) {
    return (
      <main className="shell">
        <div className="ledger-card" style={{ maxWidth: 560, margin: "20px auto 0" }}>
          <span className="ledger-pill red">Access Denied · Registry Admin Only</span>
          <h1 style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 700 }}>
            Merchant approval page restricted
          </h1>
          <p style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.55 }}>
            Your connected wallet (<code className="mono">{address ? shortAddr(address) : "—"}</code>) is
            not the configured <code className="mono">MerchantRegistry</code> admin. Only the admin
            wallet can approve or reject merchant registrations.
          </p>
          <div>
            <Link href="/merchant" className="btn secondary">
              <ArrowLeftIcon size={14} /> Return to Merchant portal
            </Link>
          </div>
        </div>
      </main>
    );
  }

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

        <div className="page-header-row">
          <div>
            <h1>Merchant approval review</h1>
            <p className="page-sub">
              Approve or reject registered merchants on <code className="mono">MerchantRegistry</code>{" "}
              before they can connect customer vaults or issue invoices.
            </p>
          </div>

          <span className="ledger-pill teal" style={{ fontFamily: "var(--font-mono)" }}>
            Admin: {directory.adminAddress ? shortAddr(directory.adminAddress) : "—"}
            {directory.adminAddress && (
              <CopyButton value={directory.adminAddress} label="admin address" />
            )}
          </span>
        </div>
        <Link href="/merchant/admin/transfer" className="btn secondary small" style={{ marginTop: 12 }}>
          Transfer merchant admin
        </Link>
      </div>

      <div className="kpi-grid">
        <article className="kpi-card">
          <div className="kpi-top">
            <span>Pending approval</span>
          </div>
          <div className="kpi-value">{directory.pendingMerchants.length}</div>
          <div className="kpi-foot">Awaiting admin review</div>
        </article>
        <article className="kpi-card">
          <div className="kpi-top">
            <span>Approved merchants</span>
          </div>
          <div className="kpi-value">{directory.approvedMerchants.length}</div>
          <div className="kpi-foot">{directory.activeMerchants.length} currently active</div>
        </article>
        <article className="kpi-card">
          <div className="kpi-top">
            <span>Rejected / Revoked</span>
          </div>
          <div className="kpi-value">{directory.rejectedMerchants.length}</div>
          <div className="kpi-foot">Blocked from invoicing</div>
        </article>
      </div>

      <div className="underline-tabs" role="tablist" aria-label="Approval status tabs">
        {(
          [
            ["pending", "Pending Review", directory.pendingMerchants.length],
            ["approved", "Approved", directory.approvedMerchants.length],
            ["rejected", "Rejected", directory.rejectedMerchants.length],
            ["all", "All Registrations", directory.allMerchants.length],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            className="underline-tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
            {key === "pending" && count > 0 ? (
              <span className="nav-count-badge" style={{ marginLeft: 7 }}>
                {count}
              </span>
            ) : (
              <span style={{ marginLeft: 6, opacity: 0.65 }}>({count})</span>
            )}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <div className="ledger-card">
          <strong style={{ fontSize: 15 }}>No merchants in this queue</strong>
          <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
            New merchant registrations will appear under Pending Review automatically.
          </p>
        </div>
      ) : (
        <div className="split-7-5">
          {/* Left 7 cols */}
          <div className="ledger-table-card">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Merchant</th>
                  <th>Owner</th>
                  <th>Payout</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((m) => {
                  const statusTone =
                    m.approvalStatus === 2
                      ? m.active
                        ? "green"
                        : "neutral"
                      : m.approvalStatus === 3
                        ? "red"
                        : "amber";
                  const statusLabel =
                    m.approvalStatus === 2
                      ? m.active
                        ? "Approved"
                        : "Approved (Paused)"
                      : m.approvalStatus === 3
                        ? "Rejected"
                        : "Pending";

                  return (
                    <tr
                      key={m.owner}
                      className={`clickable ${
                        selected?.owner.toLowerCase() === m.owner.toLowerCase() ? "selected-row" : ""
                      }`}
                      onClick={() => setSelectedOwner(m.owner)}
                    >
                      <td>
                        <strong>{m.profile?.name || shortAddr(m.owner)}</strong>
                        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          Registered {formatTimestamp(m.registeredAt)}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <code className="mono">{shortAddr(m.owner)}</code>
                          <CopyButton value={m.owner} label="merchant owner address" />
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <code className="mono">{shortAddr(m.payoutAddress)}</code>
                          <CopyButton value={m.payoutAddress} label="payout address" />
                        </div>
                      </td>
                      <td>
                        <span className={`ledger-pill ${statusTone}`}>{statusLabel}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Right 5 cols */}
          {selected && (
            <aside className="ledger-card" aria-label="Merchant application inspector">
              <div className="ledger-card-head">
                <div>
                  <h2>{selected.profile?.name || shortAddr(selected.owner)}</h2>
                  <p>Registered {formatTimestamp(selected.registeredAt)}</p>
                </div>
                <span
                  className={`ledger-pill ${
                    selected.approvalStatus === 2
                      ? "green"
                      : selected.approvalStatus === 3
                        ? "red"
                        : "amber"
                  }`}
                >
                  {selected.approvalStatus === 2
                    ? "Approved"
                    : selected.approvalStatus === 3
                      ? "Rejected"
                      : "Pending Review"}
                </span>
              </div>

              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  background: "#f5f3f0",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  fontSize: 13,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>Submitted profile metadata</strong>
                  <span className={`ledger-pill ${selected.profile ? "green" : "neutral"}`}>
                    {selected.profile ? "Hash verified" : "On-chain hash only"}
                  </span>
                </div>
                <p style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
                  {selected.profile?.description ||
                    "No shared merchant description is available for this metadataHash."}
                </p>
                {selected.profile?.logoUrl && (
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Brand URL: <span className="mono">{selected.profile.logoUrl}</span>
                  </div>
                )}
              </div>

              <div className="kv-ledger-rows">
                <div className="kv-ledger-row">
                  <span>Owner address</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <code className="mono">{shortAddr(selected.owner)}</code>
                    <CopyButton value={selected.owner} label="merchant owner address" />
                  </span>
                </div>
                <div className="kv-ledger-row">
                  <span>Payout address</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <code className="mono">{shortAddr(selected.payoutAddress)}</code>
                    <CopyButton value={selected.payoutAddress} label="payout address" />
                  </span>
                </div>
                <div className="kv-ledger-row">
                  <span>Metadata hash</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <code className="mono">{shortAddr(selected.metadataHash)}</code>
                    <CopyButton value={selected.metadataHash} label="metadata hash" />
                  </span>
                </div>
                <div className="kv-ledger-row">
                  <span>Last reviewed</span>
                  <span>{formatTimestamp(selected.reviewedAt)}</span>
                </div>
              </div>

              <label className="field-label">
                <span>Rejection / revocation reason (used only when rejecting)</span>
                <input
                  className="field"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Missing business verification details"
                />
              </label>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button
                  type="button"
                  className="btn soft-danger"
                  disabled={busy !== null}
                  onClick={() => void handleReject(selected)}
                >
                  <CrossIcon />
                  {selected.approvalStatus === 2 ? "Revoke merchant" : "Reject"}
                </button>
                {selected.approvalStatus !== 2 && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy !== null}
                    onClick={() => void handleApprove(selected)}
                  >
                    <CheckIcon />
                    {busy === `approve-${selected.owner}` ? "Approving…" : "Approve merchant"}
                  </button>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </main>
  );
}
