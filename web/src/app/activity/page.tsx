"use client";

import {
  getAllLogsChunked,
  invoiceManagerAbi,
  MAX_LOG_RANGE,
  treasuryAbi,
} from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseEventLogs, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { CopyButton } from "@/components/CopyButton";
import { ArrowLeftIcon } from "@/components/Icons";
import { formatTokenAmount } from "@/lib/allocpay-format";
import { explain } from "@/lib/errors";
import { decodeBytes32Text, explainFailureCode, shortAddr } from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";
import { useTreasury } from "@/lib/useTreasury";

type EventCategory = "treasury" | "invoices" | "failures" | "delegates";

interface LedgerEntry {
  id: string;
  blockNumber: bigint;
  logIndex: number;
  category: EventCategory;
  title: string;
  reference: string;
  account: string;
  amount: string;
  statusLabel: "Blocked" | "Settled" | "Allocated" | "Confirmed" | "Rejected";
  statusTone: "red" | "green" | "teal" | "neutral";
  txHash: Hex;
}

export default function OnChainActivityLedgerPage() {
  const { net, select } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id });
  const data = useTreasury();
  const directory = useMerchantDirectory();

  const [filter, setFilter] = useState<"all" | EventCategory>("all");
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const vaultNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of data.vaults) m.set(v.id.toString(), v.name || `Vault #${v.id.toString()}`);
    return m;
  }, [data.vaults]);

  const merchantNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const item of directory.allMerchants) {
      m.set(item.owner.toLowerCase(), item.profile?.name || shortAddr(item.owner));
    }
    return m;
  }, [directory.allMerchants]);

  const knownInvoiceIds = useMemo(() => {
    const set = new Set<string>();
    for (const inv of data.invoices) set.add(inv.id.toString());
    return set;
  }, [data.invoices]);

  const vaultNamesRef = useRef(vaultNames);
  vaultNamesRef.current = vaultNames;
  const merchantNamesRef = useRef(merchantNames);
  merchantNamesRef.current = merchantNames;
  const knownInvoiceIdsRef = useRef(knownInvoiceIds);
  knownInvoiceIdsRef.current = knownInvoiceIds;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!client || !data.isConnected || !data.onNetwork) {
        setEntries((prev) => (prev.length === 0 ? prev : []));
        setLoadError((prev) => (prev === null ? prev : null));
        return;
      }
      if (!data.treasuryAddress && !data.invoiceManagerAddress) {
        setEntries((prev) => (prev.length === 0 ? prev : []));
        setLoadError((prev) => (prev === null ? prev : null));
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const latest = await client.getBlockNumber();
        const fallbackStart = latest > 25_000n ? latest - 25_000n : 0n;
        let fromBlock =
          net.deployBlock !== undefined
            ? latest - net.deployBlock > 50_000n
              ? latest - 50_000n
              : net.deployBlock
            : fallbackStart;
        if (fromBlock > latest) fromBlock = fallbackStart;

        const tAddr = data.treasuryAddress;
        const imAddr = data.invoiceManagerAddress ?? net.invoiceManager;
        const walletLower = data.address?.toLowerCase();

        const [rawTreasuryLogs, rawInvoiceLogs] = await Promise.all([
          tAddr
            ? getAllLogsChunked(client, {
                address: tAddr,
                fromBlock,
                toBlock: latest,
                step: MAX_LOG_RANGE,
              })
            : Promise.resolve([]),
          imAddr
            ? getAllLogsChunked(client, {
                address: imAddr,
                fromBlock,
                toBlock: latest,
                step: MAX_LOG_RANGE,
              })
            : Promise.resolve([]),
        ]);

        const decodedTreasury = parseEventLogs({ abi: treasuryAbi, logs: rawTreasuryLogs });
        const decodedInvoices = parseEventLogs({ abi: invoiceManagerAbi, logs: rawInvoiceLogs });

        const list: LedgerEntry[] = [];
        const currentVaultNames = vaultNamesRef.current;
        const currentMerchantNames = merchantNamesRef.current;
        const vLabel = (id: unknown) => {
          const s = String(id ?? "0");
          return currentVaultNames.get(s) ?? `Vault #${s}`;
        };

        // Build set of relevant invoice IDs (owned Treasury + Merchant wallet if active)
        const relevantInvoiceIds = new Set<string>(knownInvoiceIdsRef.current);
        for (const l of decodedInvoices) {
          if (l.eventName === "InvoiceCreated") {
            const forTreasury =
              tAddr && l.args.treasury.toLowerCase() === tAddr.toLowerCase();
            const forMerchant =
              walletLower && l.args.merchant.toLowerCase() === walletLower;
            if (forTreasury || forMerchant) {
              relevantInvoiceIds.add(l.args.invoiceId.toString());
            }
          }
        }

        for (const l of decodedTreasury) {
          const base = {
            blockNumber: l.blockNumber ?? 0n,
            logIndex: Number(l.logIndex ?? 0),
            txHash: l.transactionHash,
          };
          switch (l.eventName) {
            case "TreasuryDeposit":
              list.push({
                ...base,
                id: `dep-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: "tUSD8 Deposit",
                reference: l.args.viaPermit ? "EIP-2612 Permit deposit" : "ERC-20 Approve deposit",
                account: "Unallocated Treasury",
                amount: `+${formatTokenAmount(l.args.amount)} tUSD8`,
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "TreasuryWithdrawal":
              list.push({
                ...base,
                id: `wd-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: "Unallocated Withdrawal",
                reference: `To ${shortAddr(l.args.to)}`,
                account: "Unallocated Treasury",
                amount: `-${formatTokenAmount(l.args.amount)} tUSD8`,
                statusLabel: "Settled",
                statusTone: "green",
              });
              break;
            case "VaultCreated":
              list.push({
                ...base,
                id: `vc-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: "Vault Created",
                reference: l.args.name,
                account: vLabel(l.args.vaultId),
                amount: `${formatTokenAmount(l.args.initialAllocation)} tUSD8`,
                statusLabel: "Allocated",
                statusTone: "teal",
              });
              break;
            case "VaultFunded":
              list.push({
                ...base,
                id: `vf-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: "Vault Allocation",
                reference: `New balance ${formatTokenAmount(l.args.newBalance)} tUSD8`,
                account: vLabel(l.args.vaultId),
                amount: `+${formatTokenAmount(l.args.amount)} tUSD8`,
                statusLabel: "Allocated",
                statusTone: "teal",
              });
              break;
            case "VaultDeallocated":
              list.push({
                ...base,
                id: `vd-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: "Vault Deallocation",
                reference: "Returned to unallocated pool",
                account: vLabel(l.args.vaultId),
                amount: `-${formatTokenAmount(l.args.amount)} tUSD8`,
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "VaultPolicyUpdated":
              list.push({
                ...base,
                id: `vp-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: "Spending Policy Updated",
                reference: `Max tx ${formatTokenAmount(l.args.maxPerTransaction)} · Limit ${formatTokenAmount(l.args.periodLimit)}`,
                account: vLabel(l.args.vaultId),
                amount: "Policy change",
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "VaultStatusChanged":
              list.push({
                ...base,
                id: `vs-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: l.args.active ? "Vault Reactivated" : "Vault Paused",
                reference: l.args.active ? "Spending enabled" : "Spending paused",
                account: vLabel(l.args.vaultId),
                amount: "Status change",
                statusLabel: "Confirmed",
                statusTone: l.args.active ? "green" : "neutral",
              });
              break;
            case "RecipientAllowlistUpdated":
              list.push({
                ...base,
                id: `ra-${l.transactionHash}-${l.logIndex}`,
                category: "treasury",
                title: l.args.allowed ? "Recipient Allowlisted" : "Recipient Removed",
                reference: shortAddr(l.args.recipient),
                account: vLabel(l.args.vaultId),
                amount: "Allowlist",
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "PaymentExecuted": {
              const ref = decodeBytes32Text(l.args.referenceId);
              list.push({
                ...base,
                id: `pay-${l.transactionHash}-${l.logIndex}`,
                category: l.args.isDelegate ? "delegates" : "treasury",
                title: l.args.isDelegate ? "Delegate Spend Executed" : "Direct Vault Spend",
                reference: `${ref ? `${ref} · ` : ""}To ${shortAddr(l.args.recipient)}`,
                account: vLabel(l.args.vaultId),
                amount: `-${formatTokenAmount(l.args.amount)} tUSD8`,
                statusLabel: "Settled",
                statusTone: "green",
              });
              break;
            }
            case "DelegateAuthorized":
              list.push({
                ...base,
                id: `dg-${l.transactionHash}-${l.logIndex}`,
                category: "delegates",
                title: "Delegate Authorized",
                reference: shortAddr(l.args.delegate),
                account: vLabel(l.args.vaultId),
                amount: `Cap ${formatTokenAmount(l.args.maxTotalSpend)} tUSD8`,
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "DelegateRevoked":
              list.push({
                ...base,
                id: `dr-${l.transactionHash}-${l.logIndex}`,
                category: "delegates",
                title: "Delegate Revoked",
                reference: shortAddr(l.args.delegate),
                account: vLabel(l.args.vaultId),
                amount: "Revoked",
                statusLabel: "Rejected",
                statusTone: "red",
              });
              break;
            case "MerchantConnected":
              list.push({
                ...base,
                id: `mc-${l.transactionHash}-${l.logIndex}`,
                category: "delegates",
                title: "Merchant Connected",
                reference: `${currentMerchantNames.get(l.args.merchant.toLowerCase()) ?? shortAddr(l.args.merchant)} (${l.args.mode === 0 ? "Auto-pay" : "User-pay"})`,
                account: vLabel(l.args.vaultId),
                amount: `Nonce #${l.args.connectionNonce.toString()}`,
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "MerchantDisconnected":
              list.push({
                ...base,
                id: `md-${l.transactionHash}-${l.logIndex}`,
                category: "delegates",
                title: "Merchant Disconnected",
                reference:
                  currentMerchantNames.get(l.args.merchant.toLowerCase()) ?? shortAddr(l.args.merchant),
                account: vLabel(l.args.vaultId),
                amount: "Unlinked",
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
            case "PaymentModeChanged":
              list.push({
                ...base,
                id: `pm-${l.transactionHash}-${l.logIndex}`,
                category: "delegates",
                title: "Payment Mode Changed",
                reference: `${currentMerchantNames.get(l.args.merchant.toLowerCase()) ?? shortAddr(l.args.merchant)} → ${l.args.mode === 0 ? "Auto-pay" : "User-pay"}`,
                account: vLabel(l.args.vaultId),
                amount: `Nonce #${l.args.connectionNonce.toString()}`,
                statusLabel: "Confirmed",
                statusTone: "neutral",
              });
              break;
          }
        }

        for (const l of decodedInvoices) {
          const base = {
            blockNumber: l.blockNumber ?? 0n,
            logIndex: Number(l.logIndex ?? 0),
            txHash: l.transactionHash,
          };
          if (l.eventName === "InvoiceCreated") {
            const forTreasury =
              tAddr && l.args.treasury.toLowerCase() === tAddr.toLowerCase();
            const forMerchant =
              walletLower && l.args.merchant.toLowerCase() === walletLower;
            if (!forTreasury && !forMerchant) continue;
            const ref = decodeBytes32Text(l.args.merchantReference) || `#${l.args.invoiceId.toString()}`;
            list.push({
              ...base,
              id: `ic-${l.transactionHash}-${l.logIndex}`,
              category: "invoices",
              title: `Invoice ${ref} Created`,
              reference: forMerchant && !forTreasury
                ? `To ${shortAddr(l.args.treasury)}`
                : `From ${currentMerchantNames.get(l.args.merchant.toLowerCase()) ?? shortAddr(l.args.merchant)}`,
              account: forTreasury ? vLabel(l.args.vaultId) : `Vault #${l.args.vaultId.toString()}`,
              amount: `${formatTokenAmount(l.args.amount)} tUSD8`,
              statusLabel: "Confirmed",
              statusTone: "neutral",
            });
          } else if (l.eventName === "InvoicePaid") {
            const forTreasury =
              tAddr && l.args.treasury.toLowerCase() === tAddr.toLowerCase();
            const forMerchant =
              walletLower && l.args.merchant.toLowerCase() === walletLower;
            if (!forTreasury && !forMerchant) continue;
            list.push({
              ...base,
              id: `ip-${l.transactionHash}-${l.logIndex}`,
              category: "invoices",
              title: `Invoice #${l.args.invoiceId.toString()} Settled`,
              reference: forMerchant && !forTreasury
                ? `Customer ${shortAddr(l.args.treasury)}`
                : `Merchant ${currentMerchantNames.get(l.args.merchant.toLowerCase()) ?? shortAddr(l.args.merchant)}`,
              account: forTreasury ? vLabel(l.args.vaultId) : `Vault #${l.args.vaultId.toString()}`,
              amount: `${forMerchant && !forTreasury ? "+" : "-"}${formatTokenAmount(l.args.amount)} tUSD8`,
              statusLabel: "Settled",
              statusTone: "green",
            });
          } else if (l.eventName === "InvoicePaymentFailed") {
            const idStr = l.args.invoiceId.toString();
            const forTreasury =
              tAddr && l.args.treasury.toLowerCase() === tAddr.toLowerCase();
            if (!forTreasury && !relevantInvoiceIds.has(idStr)) continue;
            list.push({
              ...base,
              id: `if-${l.transactionHash}-${l.logIndex}`,
              category: "failures",
              title: `Auto-pay Blocked · Invoice #${idStr}`,
              reference: explainFailureCode(l.args.failureReason),
              account: forTreasury ? vLabel(l.args.vaultId) : `Vault #${l.args.vaultId.toString()}`,
              amount: "Pending action",
              statusLabel: "Blocked",
              statusTone: "red",
            });
          } else if (l.eventName === "InvoiceRejected") {
            const idStr = l.args.invoiceId.toString();
            if (
              !relevantInvoiceIds.has(idStr) &&
              l.args.customer.toLowerCase() !== walletLower
            ) {
              continue;
            }
            list.push({
              ...base,
              id: `ir-${l.transactionHash}-${l.logIndex}`,
              category: "invoices",
              title: `Invoice #${idStr} Rejected`,
              reference: `Customer ${shortAddr(l.args.customer)} declined`,
              account: tAddr ? "Treasury" : `Invoice #${idStr}`,
              amount: "Rejected",
              statusLabel: "Rejected",
              statusTone: "red",
            });
          } else if (l.eventName === "InvoiceCancelled") {
            const idStr = l.args.invoiceId.toString();
            if (
              !relevantInvoiceIds.has(idStr) &&
              l.args.merchant.toLowerCase() !== walletLower
            ) {
              continue;
            }
            list.push({
              ...base,
              id: `ix-${l.transactionHash}-${l.logIndex}`,
              category: "invoices",
              title: `Invoice #${idStr} Cancelled`,
              reference: `Merchant ${shortAddr(l.args.merchant)}`,
              account: `Invoice #${idStr}`,
              amount: "Cancelled",
              statusLabel: "Confirmed",
              statusTone: "neutral",
            });
          }
        }

        list.sort((a, b) => {
          if (a.blockNumber !== b.blockNumber) return b.blockNumber > a.blockNumber ? 1 : -1;
          return b.logIndex - a.logIndex;
        });

        if (!cancelled) setEntries(list);
      } catch (err) {
        if (!cancelled) setLoadError(explain(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [
    client,
    data.isConnected,
    data.onNetwork,
    data.treasuryAddress,
    data.invoiceManagerAddress,
    data.address,
    net.deployBlock,
    net.invoiceManager,
  ]);

  const filtered = filter === "all" ? entries : entries.filter((e) => e.category === filter);
  const explorerBase = net.chain.blockExplorers?.default.url?.replace(/\/$/, "");

  return (
    <main className="shell">
      <div>
        <Link
          href="/treasury"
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
          <ArrowLeftIcon size={14} /> Back to Treasury overview
        </Link>

        <div className="page-header-row">
          <div>
            <h1>On-chain activity ledger</h1>
            <p className="page-sub">
              Verifiable event stream across Treasury deposits, vault allocations, invoice settlements,
              and blocked auto-pay attempts.
            </p>
          </div>

          <select
            className="field"
            aria-label="Filter event types"
            value={filter}
            onChange={(e) => setFilter(e.target.value as "all" | EventCategory)}
            style={{ width: "auto", minWidth: 210 }}
          >
            <option value="all">All event types</option>
            <option value="treasury">Treasury &amp; Vaults</option>
            <option value="invoices">Invoices</option>
            <option value="failures">Auto-pay Failures</option>
            <option value="delegates">Delegates &amp; Merchants</option>
          </select>
        </div>
      </div>

      {data.isConnected && !data.onNetwork && (
        <div className="notice warn" role="alert">
          <strong>Wrong network</strong>
          <span>Switch to {net.label} to inspect on-chain logs.</span>
          <button type="button" className="btn small" onClick={() => select(net.key)}>
            Switch to {net.label}
          </button>
        </div>
      )}

      {loadError && (
        <div className="notice bad" role="alert">
          <strong>Failed to load on-chain events</strong>
          <span>{loadError}</span>
        </div>
      )}

      <div className="ledger-table-card">
        {loading ? (
          <div style={{ padding: 24, fontSize: 13, color: "var(--text-muted)" }}>
            Querying on-chain events from {net.label}…
          </div>
        ) : !data.treasuryAddress && !data.invoiceManagerAddress ? (
          <div style={{ padding: 24, fontSize: 13, color: "var(--text-muted)" }}>
            Connect your wallet and initialize a Treasury or Merchant account to inspect ledger events.
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 24, fontSize: 13, color: "var(--text-muted)" }}>
            No matching on-chain events found since block{" "}
            {net.deployBlock !== undefined ? net.deployBlock.toString() : "recent window"}.
          </div>
        ) : (
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Event &amp; Reference</th>
                <th>Account / Vault</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Transaction Hash</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.id}>
                  <td>
                    <strong style={{ display: "block" }}>{row.title}</strong>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{row.reference}</span>
                  </td>
                  <td>{row.account}</td>
                  <td>
                    <strong style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{row.amount}</strong>
                  </td>
                  <td>
                    <span className={`ledger-pill ${row.statusTone}`}>{row.statusLabel}</span>
                  </td>
                  <td>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      {explorerBase ? (
                        <a
                          href={`${explorerBase}/tx/${row.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="mono"
                          style={{ fontSize: 12, color: "var(--accent)", textDecoration: "none" }}
                        >
                          {shortAddr(row.txHash)} ↗
                        </a>
                      ) : (
                        <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                          {shortAddr(row.txHash)} (blk #{row.blockNumber.toString()})
                        </span>
                      )}
                      <CopyButton value={row.txHash} label="transaction hash" />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  );
}
