"use client";

import { invoiceManagerAbi, treasuryAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useConfig, useReadContract, useReadContracts } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { formatTokenAmount } from "@/lib/allocpay-format";
import { explain } from "@/lib/errors";
import {
  decodeBytes32Text,
  explainFailureCode,
  loadVerifiedInvoiceDetails,
  periodLabel,
  shortAddr,
} from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";
import { useTreasury } from "@/lib/useTreasury";

type InvoiceRecord = ReturnType<typeof useTreasury>["invoices"][number];

type InvoiceTab = "pending" | "paid" | "rejected" | "cancelled" | "expired" | "invalidated";

function formatDateTime(sec: bigint): string {
  if (sec <= 0n) return "—";
  return new Date(Number(sec) * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function CustomerInvoicesPage() {
  const { net, select } = useNetwork();
  const config = useConfig();
  const data = useTreasury();
  const directory = useMerchantDirectory();

  const [tab, setTab] = useState<InvoiceTab>("pending");
  const [selectedId, setSelectedId] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  const [nowSec] = useState(() => BigInt(Math.floor(Date.now() / 1000)));

  const categorized = useMemo(() => {
    const pending: InvoiceRecord[] = [];
    const paid: InvoiceRecord[] = [];
    const rejected: InvoiceRecord[] = [];
    const cancelled: InvoiceRecord[] = [];
    const expired: InvoiceRecord[] = [];
    const invalidated: InvoiceRecord[] = [];

    for (const inv of data.invoices) {
      if (inv.status === 1 && inv.expiresAt > nowSec) pending.push(inv);
      else if (inv.status === 3) paid.push(inv);
      else if (inv.status === 5) rejected.push(inv);
      else if (inv.status === 4) cancelled.push(inv);
      else if (inv.status === 6 || (inv.status === 1 && inv.expiresAt <= nowSec)) expired.push(inv);
      else if (inv.status === 7) invalidated.push(inv);
    }
    return { pending, paid, rejected, cancelled, expired, invalidated };
  }, [data.invoices, nowSec]);

  const list = categorized[tab];

  useEffect(() => {
    if (list.length === 0) {
      setSelectedId((prev) => (prev === "" ? prev : ""));
      return;
    }
    if (!list.some((inv) => inv.id.toString() === selectedId)) {
      setSelectedId(list[0].id.toString());
    }
  }, [list, selectedId]);

  const selected = useMemo(
    () => list.find((inv) => inv.id.toString() === selectedId) ?? null,
    [list, selectedId],
  );

  const merchantMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const item of directory.allMerchants) {
      m.set(item.owner.toLowerCase(), item.profile?.name || shortAddr(item.owner));
    }
    return m;
  }, [directory.allMerchants]);

  const vaultMap = useMemo(() => {
    const m = new Map<string, (typeof data.vaults)[number]>();
    for (const v of data.vaults) m.set(v.id.toString(), v);
    return m;
  }, [data.vaults]);

  const effectivePeriodCalls = useMemo(
    () =>
      data.treasuryAddress
        ? data.vaults.map((v) => ({
            address: data.treasuryAddress!,
            abi: treasuryAbi,
            functionName: "getVaultEffectivePeriodSpent" as const,
            args: [v.id] as const,
            chainId: net.chain.id,
          }))
        : [],
    [data.treasuryAddress, data.vaults, net.chain.id],
  );

  const effectiveReads = useReadContracts({
    contracts: effectivePeriodCalls,
    query: { enabled: effectivePeriodCalls.length > 0 && data.onNetwork },
  });

  const effectiveSpentByVault = useMemo(() => {
    const m = new Map<string, bigint>();
    data.vaults.forEach((v, i) => {
      const val = effectiveReads.data?.[i]?.result;
      m.set(v.id.toString(), typeof val === "bigint" ? val : v.periodSpent);
    });
    return m;
  }, [data.vaults, effectiveReads.data]);

  const selectedVault = selected ? vaultMap.get(selected.vaultId.toString()) ?? null : null;

  const allowlistRead = useReadContract({
    address: data.treasuryAddress,
    abi: treasuryAbi,
    functionName: "isRecipientAllowed",
    args:
      selected && selectedVault?.recipientAllowlistEnabled
        ? [selectedVault.id, selected.payoutAddress]
        : undefined,
    chainId: net.chain.id,
    query: {
      enabled: Boolean(data.treasuryAddress && selected && selectedVault?.recipientAllowlistEnabled),
    },
  });

  const staleAuthorizationRead = useReadContract({
    address: data.invoiceManagerAddress,
    abi: invoiceManagerAbi,
    functionName: "isInvoiceAuthorizationStale",
    args: selected ? [selected.id] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(data.invoiceManagerAddress && selected?.status === 1) },
  });

  async function runInvoiceAction(
    fn: "payInvoice" | "rejectInvoice" | "expireInvoice" | "invalidateInvoice",
    invoiceId: bigint,
  ) {
    if (!data.invoiceManagerAddress || !data.address || submitting.current) return;
    submitting.current = true;
    setBusy(`${fn}-${invoiceId}`);
    const toastId = toast.loading("Confirm invoice action in your wallet…");
    try {
      const { request } = await simulateContract(config, {
        account: data.address,
        address: data.invoiceManagerAddress,
        abi: invoiceManagerAbi,
        functionName: fn,
        args: [invoiceId],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      toast.loading("Waiting for block confirmation…", { id: toastId });
      const rc = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (rc.status !== "success") throw new Error("Transaction reverted.");
      await data.refresh();
      toast.success(
        fn === "payInvoice"
          ? `Invoice #${invoiceId} settled on-chain.`
          : fn === "rejectInvoice"
            ? `Invoice #${invoiceId} rejected.`
            : fn === "expireInvoice"
              ? `Invoice #${invoiceId} marked expired.`
              : `Invoice #${invoiceId} invalidated because its authorization changed.`,
        { id: toastId },
      );
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  if (!data.isConnected) {
    return (
      <main className="shell">
        <div className="ledger-card">
          <h2>Connect wallet</h2>
          <p style={{ color: "var(--text-muted)", fontSize: 14 }}>
            Connect your wallet on {net.label} to review incoming merchant invoices.
          </p>
        </div>
      </main>
    );
  }

  if (!data.onNetwork) {
    return (
      <main className="shell">
        <div className="notice warn" role="alert">
          <strong>Wrong network</strong>
          <span>Switch to {net.label} to manage invoices.</span>
          <button type="button" className="btn small" onClick={() => select(net.key)}>
            Switch to {net.label}
          </button>
        </div>
      </main>
    );
  }

  if (!data.treasuryAddress) {
    return (
      <main className="shell">
        <div className="ledger-card">
          <h2>Treasury not initialized</h2>
          <p style={{ color: "var(--text-muted)", fontSize: 14 }}>
            Deploy your personal Treasury before receiving or settling merchant invoices.
          </p>
          <div>
            <Link href="/treasury" className="btn primary small">
              Initialize Treasury →
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const verifiedMeta = selected ? loadVerifiedInvoiceDetails(selected.metadataHash) : null;
  const selectedRef =
    selected && (decodeBytes32Text(selected.merchantReference) || `Invoice #${selected.id.toString()}`);

  const checkRows = (() => {
    if (!selected || !selectedVault) return [];
    const spent = effectiveSpentByVault.get(selectedVault.id.toString()) ?? selectedVault.periodSpent;
    const balanceOk = selectedVault.balance >= selected.amount;
    const perTxOk =
      selectedVault.maxPerTransaction === 0n || selected.amount <= selectedVault.maxPerTransaction;
    const periodRemaining =
      selectedVault.periodLimit > spent ? selectedVault.periodLimit - spent : 0n;
    const periodOk =
      selectedVault.periodLimit === 0n || spent + selected.amount <= selectedVault.periodLimit;
    const connOk =
      selectedVault.connectedMerchant.toLowerCase() === selected.merchant.toLowerCase() &&
      selectedVault.merchantConnectionNonce === selected.connectionNonce;
    const allowOk = !selectedVault.recipientAllowlistEnabled || allowlistRead.data === true;

    return [
      {
        label: "Vault active & connected",
        ok: selectedVault.active && connOk,
        detail: !selectedVault.active ? "Paused" : connOk ? "Pass" : "Disconnected",
      },
      {
        label: `Vault balance (${formatTokenAmount(selectedVault.balance)} tUSD8)`,
        ok: balanceOk,
        detail: balanceOk ? "Pass" : "Insufficient",
      },
      {
        label: `Per-tx cap (${
          selectedVault.maxPerTransaction > 0n
            ? `${formatTokenAmount(selectedVault.maxPerTransaction)} tUSD8`
            : "Unlimited"
        })`,
        ok: perTxOk,
        detail: perTxOk ? "Pass" : "Exceeds cap",
      },
      {
        label: `${periodLabel(selectedVault.periodDuration)} limit remaining (${
          selectedVault.periodLimit > 0n
            ? `${formatTokenAmount(periodRemaining)} tUSD8`
            : "Unlimited"
        })`,
        ok: periodOk,
        detail: periodOk ? "Pass" : "Period exhausted",
      },
      ...(selectedVault.recipientAllowlistEnabled
        ? [
            {
              label: `Payout allowlist (${shortAddr(selected.payoutAddress)})`,
              ok: allowOk,
              detail: allowOk ? "Pass" : "Not allowlisted",
            },
          ]
        : []),
    ];
  })();

  const hasAutoFailure = selected ? !/^0x0+$/.test(selected.lastFailureReason) : false;

  return (
    <main className="shell">
      <div>
        <h1>Customer invoices</h1>
        <p className="page-sub">
          Merchant invoices directed to your Treasury vaults with on-chain settlement verification.
        </p>
      </div>

      <div className="underline-tabs" role="tablist" aria-label="Invoice status filter">
        {(
          [
            ["pending", `Pending`, categorized.pending.length],
            ["paid", `Paid`, categorized.paid.length],
            ["rejected", `Rejected`, categorized.rejected.length],
            ["cancelled", `Cancelled`, categorized.cancelled.length],
            ["expired", `Expired`, categorized.expired.length],
            ["invalidated", `Invalidated`, categorized.invalidated.length],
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
          <strong style={{ fontSize: 15 }}>No {tab} invoices</strong>
          <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Invoices issued by connected merchants in this status will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="split-7-5">
          {/* Left 7 cols: table */}
          <div className="ledger-table-card">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Merchant</th>
                  <th>Vault</th>
                  <th>Amount</th>
                  <th>Mode / Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((inv) => {
                  const refText = decodeBytes32Text(inv.merchantReference) || `#${inv.id.toString()}`;
                  const merchantName = merchantMap.get(inv.merchant.toLowerCase()) ?? shortAddr(inv.merchant);
                  const vaultName = vaultMap.get(inv.vaultId.toString())?.name ?? `Vault #${inv.vaultId.toString()}`;
                  const failedAuto = !/^0x0+$/.test(inv.lastFailureReason) && inv.status === 1;

                  return (
                    <tr
                      key={inv.id.toString()}
                      className={`clickable ${selected?.id === inv.id ? "selected-row" : ""}`}
                      onClick={() => setSelectedId(inv.id.toString())}
                    >
                      <td>
                        <strong className="mono">{refText}</strong>
                        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          Expires {formatDateTime(inv.expiresAt)}
                        </div>
                      </td>
                      <td>{merchantName}</td>
                      <td>{vaultName}</td>
                      <td>
                        <strong>{formatTokenAmount(inv.amount)} tUSD8</strong>
                      </td>
                      <td>
                        {inv.status === 3 ? (
                          <span className="ledger-pill green">Paid</span>
                        ) : inv.status === 5 ? (
                          <span className="ledger-pill red">Rejected</span>
                        ) : inv.status === 4 ? (
                          <span className="ledger-pill neutral">Cancelled</span>
                        ) : inv.status === 7 ? (
                          <span className="ledger-pill neutral">Invalidated</span>
                        ) : inv.status === 6 || inv.expiresAt <= nowSec ? (
                          <span className="ledger-pill neutral">Expired</span>
                        ) : failedAuto ? (
                          <span className="ledger-pill red">Auto-pay blocked</span>
                        ) : inv.paymentMode === 0 ? (
                          <span className="ledger-pill teal">Auto-pay</span>
                        ) : (
                          <span className="ledger-pill amber">User-pay · Pending</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Right 5 cols: Inspector */}
          {selected && (
            <aside className="ledger-card" aria-label="Selected Invoice Inspector">
              <div className="ledger-card-head">
                <div>
                  <h2>{selectedRef}</h2>
                  <p>
                    Invoice #{selected.id.toString()} · Created {formatDateTime(selected.createdAt)}
                  </p>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {merchantMap.get(selected.merchant.toLowerCase()) ?? shortAddr(selected.merchant)}
                  </div>
                  <strong
                    style={{
                      fontFamily: "var(--font-display)",
                      fontSize: 20,
                      fontWeight: 700,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {formatTokenAmount(selected.amount)} tUSD8
                  </strong>
                </div>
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
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <strong>{verifiedMeta?.reference || "Invoice details"}</strong>
                  <span className={`ledger-pill ${verifiedMeta ? "green" : "neutral"}`}>
                    {verifiedMeta ? "Metadata hash verified" : "On-chain hash"}
                  </span>
                </div>
                <p style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
                  {verifiedMeta?.description || "Off-chain memo hash stored immutably on InvoiceManager."}
                </p>
                <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <span>Payout snapshot:</span>
                  <code className="mono">{shortAddr(selected.payoutAddress)}</code>
                  <CopyButton value={selected.payoutAddress} label="payout address" />
                  <span>·</span>
                  <span>Merchant:</span>
                  <code className="mono">{shortAddr(selected.merchant)}</code>
                  <CopyButton value={selected.merchant} label="merchant address" />
                  <span>·</span>
                  <span>Metadata hash:</span>
                  <code className="mono">{shortAddr(selected.metadataHash)}</code>
                  <CopyButton value={selected.metadataHash} label="metadata hash" />
                </div>
              </div>

              {hasAutoFailure && selected.status === 1 && (
                <div className="notice bad">
                  <strong>Auto-pay failed during invoice creation</strong>
                  <span>{explainFailureCode(selected.lastFailureReason)}</span>
                </div>
              )}

              {selected.status === 7 && (
                <div className="notice warn">
                  <strong>Invoice authorization changed</strong>
                  <span>This invoice can no longer be paid. Ask the merchant to issue a new invoice.</span>
                </div>
              )}

              {selected.status === 1 && staleAuthorizationRead.data === true && (
                <div className="notice warn">
                  <strong>Merchant or vault authorization changed</strong>
                  <span>This invoice cannot be settled. Invalidate it on-chain, then ask the merchant to issue a replacement.</span>
                </div>
              )}

              {selected.status === 1 && selectedVault && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>Treasury policy checks</strong>
                  <div className="kv-ledger-rows">
                    {checkRows.map((row) => (
                      <div key={row.label} className="kv-ledger-row">
                        <span>{row.label}</span>
                        <span className={`ledger-pill ${row.ok ? "green" : "red"}`}>{row.detail}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, paddingTop: 4 }}>
                {selected.status === 1 && staleAuthorizationRead.data === true && (
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={busy !== null}
                    onClick={() => void runInvoiceAction("invalidateInvoice", selected.id)}
                  >
                    {busy === `invalidateInvoice-${selected.id}` ? "Invalidating…" : "Invalidate stale invoice"}
                  </button>
                )}

                {selected.status === 1 && staleAuthorizationRead.data !== true && selected.expiresAt > nowSec && (
                  <>
                    <button
                      type="button"
                      className="btn soft-danger"
                      disabled={busy !== null}
                      onClick={() => void runInvoiceAction("rejectInvoice", selected.id)}
                    >
                      Reject invoice
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy !== null}
                      onClick={() => void runInvoiceAction("payInvoice", selected.id)}
                    >
                      {busy === `payInvoice-${selected.id}`
                        ? "Settling…"
                        : hasAutoFailure
                          ? "Retry payment"
                          : "Pay invoice"}
                    </button>
                  </>
                )}

                {selected.status === 1 && staleAuthorizationRead.data !== true && selected.expiresAt <= nowSec && (
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={busy !== null}
                    onClick={() => void runInvoiceAction("expireInvoice", selected.id)}
                  >
                    Mark expired on-chain
                  </button>
                )}

                {selected.status === 3 && (
                  <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Settled {formatDateTime(selected.paidAt)}
                  </span>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </main>
  );
}
