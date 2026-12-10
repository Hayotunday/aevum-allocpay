"use client";

import {
  invoiceManagerAbi,
  treasuryAbi,
  treasuryFactoryAbi,
} from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { parseEventLogs, parseUnits, stringToHex, type Address, type Hex } from "viem";
import {
  useAccount,
  useConfig,
  useReadContract,
  useReadContracts,
} from "wagmi";
import {
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
} from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { formatTokenAmount } from "@/lib/allocpay-format";
import { explain } from "@/lib/errors";
import {
  decodeBytes32Text,
  explainFailureCode,
  hashInvoiceDetails,
  INVOICE_STATUS_LABELS,
  saveInvoiceDetails,
  shortAddr,
} from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";
import { useTreasury } from "@/lib/useTreasury";

type InvoiceRecord = ReturnType<typeof useTreasury>["invoices"][number];
type VaultRecord = ReturnType<typeof useTreasury>["vaults"][number];
const EMPTY_ADDRESSES: Address[] = [];

interface ConnectedCustomerVault {
  key: string;
  treasury: Address;
  vault: VaultRecord;
  eligible: boolean;
}

export default function MerchantPortalPage() {
  const { net, select } = useNetwork();
  const { address, isConnected, chainId } = useAccount();
  const config = useConfig();
  const directory = useMerchantDirectory();

  const onNetwork = isConnected && chainId === net.chain.id;
  const myMerchant = directory.myMerchant;
  const factoryAddr = net.factory;
  const invoiceManagerAddr = net.invoiceManager;

  const [invFilter, setInvFilter] = useState<"all" | "pending" | "paid">("all");
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [amountInput, setAmountInput] = useState("");
  const [refInput, setRefInput] = useState("");
  const [descInput, setDescInput] = useState("");
  const [expiryDateInput, setExpiryDateInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  const [nowSec] = useState(() => BigInt(Math.floor(Date.now() / 1000)));

  // 1) Merchant invoices from InvoiceManager
  const merchantInvoicesRead = useReadContract({
    address: invoiceManagerAddr,
    abi: invoiceManagerAbi,
    functionName: "getMerchantInvoices",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(invoiceManagerAddr && address && onNetwork) },
  });

  const merchantInvoices = useMemo(
    () =>
      [
        ...((merchantInvoicesRead.data as InvoiceRecord[] | undefined) ?? []),
      ].sort((a, b) => (a.id > b.id ? -1 : 1)),
    [merchantInvoicesRead.data],
  );

  // 2) Connected customer vaults via TreasuryFactory.getTreasuries + Treasury.getVaults
  const treasuryCountRead = useReadContract({
    address: factoryAddr,
    abi: treasuryFactoryAbi,
    functionName: "treasuryCount",
    chainId: net.chain.id,
    query: { enabled: Boolean(factoryAddr && onNetwork) },
  });

  const treasuryAddressesRead = useReadContract({
    address: factoryAddr,
    abi: treasuryFactoryAbi,
    functionName: "getTreasuries",
    args:
      treasuryCountRead.data && treasuryCountRead.data > 0n
        ? [0n, treasuryCountRead.data > 50n ? 50n : treasuryCountRead.data]
        : undefined,
    chainId: net.chain.id,
    query: {
      enabled: Boolean(
        factoryAddr &&
        onNetwork &&
        treasuryCountRead.data &&
        treasuryCountRead.data > 0n,
      ),
    },
  });

  const treasuryAddrs =
    (treasuryAddressesRead.data as Address[] | undefined) ?? EMPTY_ADDRESSES;

  const allVaultBatch = useReadContracts({
    contracts: treasuryAddrs.map((t) => ({
      address: t,
      abi: treasuryAbi,
      functionName: "getVaults" as const,
      chainId: net.chain.id,
    })),
    query: { enabled: treasuryAddrs.length > 0 && onNetwork },
  });

  const connectedVaults = useMemo<ConnectedCustomerVault[]>(() => {
    if (!address) return [];
    const results: ConnectedCustomerVault[] = [];
    treasuryAddrs.forEach((tAddr, idx) => {
      const list = allVaultBatch.data?.[idx]?.result as
        | VaultRecord[]
        | undefined;
      if (!Array.isArray(list)) return;
      for (const v of list) {
        if (v.connectedMerchant.toLowerCase() === address.toLowerCase()) {
          const eligible =
            v.active && (v.expiresAt === 0n || v.expiresAt > nowSec);
          results.push({
            key: `${tAddr}:${v.id.toString()}`,
            treasury: tAddr,
            vault: v,
            eligible,
          });
        }
      }
    });
    return results;
  }, [address, treasuryAddrs, allVaultBatch.data, nowSec]);

  const eligibleVaults = useMemo(
    () => connectedVaults.filter((c) => c.eligible),
    [connectedVaults],
  );

  // Auto-select first eligible connected customer if selection is empty
  useEffect(() => {
    if (connectedVaults.length === 0) {
      setSelectedKeys((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    setSelectedKeys((prev) => {
      const valid = prev.filter((k) =>
        connectedVaults.some((c) => c.key === k),
      );
      if (valid.length > 0 && valid.length === prev.length) return prev;
      if (valid.length > 0) return valid;
      const fallback = eligibleVaults[0] ?? connectedVaults[0];
      return fallback ? [fallback.key] : prev;
    });
  }, [connectedVaults, eligibleVaults]);

  const selectedCustomers = useMemo(
    () => connectedVaults.filter((c) => selectedKeys.includes(c.key)),
    [connectedVaults, selectedKeys],
  );

  // Metrics
  const paidInvoices = merchantInvoices.filter((inv) => inv.status === 3);
  const totalSettled = paidInvoices.reduce((acc, inv) => acc + inv.amount, 0n);
  const pendingInvoices = merchantInvoices.filter(
    (inv) => inv.status === 1 && inv.expiresAt > nowSec,
  );
  const pendingSum = pendingInvoices.reduce((acc, inv) => acc + inv.amount, 0n);
  const uniqueCustomerTreasuries = new Set(
    connectedVaults.map((c) => c.treasury.toLowerCase()),
  ).size;

  const filteredInvoices = merchantInvoices.filter((inv) => {
    if (invFilter === "pending")
      return inv.status === 1 && inv.expiresAt > nowSec;
    if (invFilter === "paid") return inv.status === 3;
    return true;
  });

  function toggleRecipient(key: string) {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  function selectAllEligible() {
    setSelectedKeys(eligibleVaults.slice(0, 35).map((c) => c.key));
  }

  async function handleIssueInvoices() {
    if (
      !invoiceManagerAddr ||
      !address ||
      selectedCustomers.length === 0 ||
      submitting.current
    ) {
      return;
    }
    if (selectedCustomers.length === 1 && !selectedCustomers[0].eligible) {
      toast.error(`Vault "${selectedCustomers[0].vault.name}" is paused or expired.`);
      return;
    }
    if (selectedCustomers.length > 35) {
      toast.error("Maximum 35 recipients per batch transaction.");
      return;
    }

    let amount: bigint;
    try {
      amount = parseUnits(amountInput.trim() || "0", 6);
    } catch {
      toast.error("Enter a valid tUSD8 amount.");
      return;
    }
    if (amount <= 0n) {
      toast.error("Invoice amount must be greater than zero.");
      return;
    }

    const baseRef = refInput.trim();
    if (!baseRef || baseRef.length > 26) {
      toast.error("Reference prefix must be 1–26 ASCII characters.");
      return;
    }
    const expMs = Date.parse(`${expiryDateInput}T23:59:59Z`);
    if (!Number.isFinite(expMs) || expMs <= Date.now()) {
      toast.error("Select a future expiration date.");
      return;
    }
    const expiresAt = BigInt(Math.floor(expMs / 1000));

    const details = {
      reference: baseRef,
      description: descInput.trim() || `Invoice ${baseRef}`,
    };
    const metaHash = hashInvoiceDetails(details);
    saveInvoiceDetails(metaHash, details);

    const isBatch = selectedCustomers.length > 1;
    submitting.current = true;
    setBusy("issue");
    const toastId = toast.loading(
      isBatch
        ? `Issuing ${selectedCustomers.length} subscriber invoices in 1 batch tx…`
        : "Issuing invoice on InvoiceManager…",
    );

    try {
      if (!isBatch) {
        const target = selectedCustomers[0];
        const refBytes: Hex = stringToHex(baseRef, { size: 32 });
        const { request } = await simulateContract(config, {
          account: address,
          address: invoiceManagerAddr,
          abi: invoiceManagerAbi,
          functionName: "createInvoice",
          args: [
            target.treasury,
            target.vault.id,
            amount,
            refBytes,
            metaHash,
            expiresAt,
          ],
          chainId: net.chain.id,
        });
        const hash = await writeContract(config, request);
        toast.loading("Waiting for block confirmation…", { id: toastId });
        const rc = await waitForTransactionReceipt(config, {
          hash,
          chainId: net.chain.id,
        });
        if (rc.status !== "success")
          throw new Error("Invoice creation reverted.");
        toast.success(
          target.vault.paymentMode === 0
            ? `Invoice ${baseRef} created (Auto-pay evaluated on-chain).`
            : `Invoice ${baseRef} issued for customer approval.`,
          { id: toastId },
        );
      } else {
        const targets = selectedCustomers.map((c, idx) => {
          const itemRef = `${baseRef}-${idx + 1}`.slice(0, 32);
          return {
            treasury: c.treasury,
            vaultId: c.vault.id,
            amount,
            merchantReference: stringToHex(itemRef, { size: 32 }),
          };
        });
        const { request } = await simulateContract(config, {
          account: address,
          address: invoiceManagerAddr,
          abi: invoiceManagerAbi,
          functionName: "createInvoicesBatch",
          args: [targets, metaHash, expiresAt],
          chainId: net.chain.id,
        });
        const hash = await writeContract(config, request);
        toast.loading("Confirming batch transaction on-chain…", {
          id: toastId,
        });
        const rc = await waitForTransactionReceipt(config, {
          hash,
          chainId: net.chain.id,
        });
        if (rc.status !== "success")
          throw new Error("Batch invoice creation reverted.");
        const skipped = parseEventLogs({
          abi: invoiceManagerAbi,
          logs: rc.logs.filter(
            (log) => log.address.toLowerCase() === invoiceManagerAddr.toLowerCase(),
          ),
          eventName: "BatchInvoiceSkipped",
        }).length;
        toast.success(
          `Batch confirmed: ${targets.length - skipped} invoice(s) created, ${skipped} invalid recipient(s) skipped.`,
          { id: toastId },
        );
      }

      await Promise.all([
        merchantInvoicesRead.refetch(),
        allVaultBatch.refetch(),
      ]);
      setRefInput("");
      setDescInput("");
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleCancelInvoice(invoiceId: bigint) {
    if (!invoiceManagerAddr || !address || submitting.current) return;
    submitting.current = true;
    setBusy(`cancel-${invoiceId}`);
    const toastId = toast.loading("Cancelling unpaid invoice…");
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: invoiceManagerAddr,
        abi: invoiceManagerAbi,
        functionName: "cancelInvoice",
        args: [invoiceId],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      const rc = await waitForTransactionReceipt(config, {
        hash,
        chainId: net.chain.id,
      });
      if (rc.status !== "success") throw new Error("Cancel invoice reverted.");
      await merchantInvoicesRead.refetch();
      toast.success(`Invoice #${invoiceId} cancelled.`, { id: toastId });
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  const autoPayCount = selectedCustomers.filter(
    (c) => c.vault.paymentMode === 0,
  ).length;
  const userPayCount = selectedCustomers.length - autoPayCount;

  return (
    <main className="shell">
      <div className="page-header-row">
        <div>
          <h1>Merchant portal &amp; invoicing</h1>
          <p
            className="page-sub"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexWrap: "wrap",
            }}
          >
            {myMerchant?.profile?.name ? (
              <>
                <span>{myMerchant.profile.name} · Payout</span>
                <code className="mono">
                  {shortAddr(myMerchant.payoutAddress)}
                </code>
                <CopyButton
                  value={myMerchant.payoutAddress}
                  label="payout address"
                />
              </>
            ) : (
              "Issue single or batch tUSD8 invoices to connected subscribed vaults."
            )}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {myMerchant && (
            <span
              className={`ledger-pill ${
                myMerchant.approvalStatus === 2
                  ? myMerchant.active
                    ? "green"
                    : "amber"
                  : myMerchant.approvalStatus === 3
                    ? "red"
                    : "amber"
              }`}
            >
              <span className="ledger-dot" />
              {myMerchant.approvalStatus === 2
                ? myMerchant.active
                  ? "Approved · Active"
                  : "Approved · Inactive"
                : myMerchant.approvalStatus === 3
                  ? "Rejected"
                  : "Pending Admin Approval"}
            </span>
          )}
          {directory.isAdmin && (
            <Link href="/merchant/admin" className="btn primary small">
              Admin review
              {directory.pendingMerchants.length > 0 && (
                <span
                  className="nav-count-badge"
                  style={{ background: "#fff", color: "#781f00", marginLeft: 4 }}
                >
                  {directory.pendingMerchants.length}
                </span>
              )}
            </Link>
          )}
          <Link href="/merchant/profile" className="btn secondary small">
            {myMerchant ? "Edit profile" : "Register merchant"}
          </Link>
        </div>
      </div>

      {isConnected && !onNetwork && (
        <div className="notice warn" role="alert">
          <strong>Wrong network</strong>
          <span>Switch to {net.label} to access Merchant Portal.</span>
          <button
            type="button"
            className="btn small"
            onClick={() => select(net.key)}
          >
            Switch to {net.label}
          </button>
        </div>
      )}

      {!myMerchant ? (
        <section className="ledger-card">
          <h2>Register your merchant account</h2>
          <p
            style={{
              fontSize: 14,
              color: "var(--text-muted)",
              maxWidth: "58ch",
            }}
          >
            Register your business metadata and payout receiving address in{" "}
            <code className="mono">MerchantRegistry</code>. Once approved by the
            registry admin, customers can connect their vaults and you can issue invoices.
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link href="/merchant/profile" className="btn primary">
              Register Merchant →
            </Link>
            {directory.isAdmin && (
              <Link href="/merchant/admin" className="btn secondary">
                Open Admin Approval Queue →
              </Link>
            )}
          </div>
        </section>
      ) : myMerchant.approvalStatus !== 2 ? (
        <section className="ledger-card">
          <div className="ledger-card-head" style={{ alignItems: "center" }}>
            <div>
              <h2>
                {myMerchant.approvalStatus === 3
                  ? "Merchant application rejected"
                  : "Pending admin approval"}
              </h2>
              <p>
                {myMerchant.approvalStatus === 3
                  ? "Your merchant application was rejected on-chain and cannot issue invoices."
                  : "Your registration is recorded on-chain and awaiting approval from the MerchantRegistry admin wallet."}
              </p>
            </div>
            <span
              className={`ledger-pill ${
                myMerchant.approvalStatus === 3 ? "red" : "amber"
              }`}
            >
              {myMerchant.approvalStatus === 3 ? "Rejected" : "Pending Review"}
            </span>
          </div>
          <p style={{ fontSize: 13, color: "var(--text-muted)", maxWidth: "60ch" }}>
            {myMerchant.approvalStatus === 3
              ? "Update your merchant profile details or payout address to automatically resubmit for review."
              : "Once the admin approves your merchant address on-chain, customers will see your profile in the merchant directory and you will be able to issue single or batch invoices."}
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link href="/merchant/profile" className="btn secondary">
              {myMerchant.approvalStatus === 3
                ? "Update & Resubmit Profile →"
                : "View Profile & Registry Record →"}
            </Link>
            {directory.isAdmin && (
              <Link href="/merchant/admin" className="btn primary">
                Review in Admin Queue →
              </Link>
            )}
          </div>
        </section>
      ) : (
        <>
          <div className="kpi-grid">
            <article className="kpi-card">
              <div className="kpi-top">
                <span>Total settled tUSD8</span>
              </div>
              <div className="kpi-value">
                {formatTokenAmount(totalSettled)} tUSD8
              </div>
              <div className="kpi-foot">
                {paidInvoices.length} paid invoices
              </div>
            </article>
            <article className="kpi-card">
              <div className="kpi-top">
                <span>Subscribed customer vaults</span>
              </div>
              <div className="kpi-value">{connectedVaults.length}</div>
              <div className="kpi-foot">
                {eligibleVaults.length} active across {uniqueCustomerTreasuries}{" "}
                treasuries
              </div>
            </article>
            <article className="kpi-card">
              <div className="kpi-top">
                <span>Pending unpaid invoices</span>
              </div>
              <div className="kpi-value">{pendingInvoices.length}</div>
              <div className="kpi-foot">
                {formatTokenAmount(pendingSum)} tUSD8 awaiting settlement
              </div>
            </article>
          </div>

          <div className="split-7-5">
            {/* Left 7 cols: Subscribed vaults multi-select + Issued invoices */}
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              <section id="connected" className="ledger-card">
                <div
                  className="ledger-card-head"
                  style={{ alignItems: "center", flexWrap: "wrap" }}
                >
                  <div>
                    <h2>Subscribed customer vaults</h2>
                    <p>
                      Select one, several, or all active subscribers to bill
                      together.
                    </p>
                  </div>
                  {connectedVaults.length > 0 && (
                    <div
                      style={{ display: "flex", gap: 8, alignItems: "center" }}
                    >
                      <button
                        type="button"
                        className="btn secondary small"
                        onClick={selectAllEligible}
                        disabled={eligibleVaults.length === 0}
                      >
                        Select up to 35 eligible ({eligibleVaults.length})
                      </button>
                      {selectedKeys.length > 0 && (
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => setSelectedKeys([])}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {connectedVaults.length === 0 ? (
                  <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    No customer vaults are connected to your merchant yet.
                    Customers authorize connections from their Treasury or
                    Merchants directory.
                  </p>
                ) : (
                  <div className="kv-ledger-rows">
                    {connectedVaults.map((item) => {
                      const checked = selectedKeys.includes(item.key);
                      return (
                        <label
                          key={item.key}
                          className="kv-ledger-row"
                          style={{ cursor: "pointer", gap: 12 }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 12,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRecipient(item.key)}
                              style={{
                                width: 16,
                                height: 16,
                                accentColor: "#781f00",
                              }}
                            />
                            <div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                }}
                              >
                                <strong>{item.vault.name}</strong>
                                <span
                                  className={`ledger-pill ${
                                    item.vault.paymentMode === 0
                                      ? "teal"
                                      : "neutral"
                                  }`}
                                >
                                  {item.vault.paymentMode === 0
                                    ? "Auto-pay"
                                    : "User-pay"}
                                </span>
                                {!item.eligible && (
                                  <span className="ledger-pill red">
                                    Paused / Expired
                                  </span>
                                )}
                              </div>
                              <div
                                style={{
                                  fontSize: 12,
                                  color: "var(--text-muted)",
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexWrap: "wrap",
                                }}
                              >
                                <span>Treasury</span>
                                <code className="mono">
                                  {shortAddr(item.treasury)}
                                </code>
                                <CopyButton
                                  value={item.treasury}
                                  label="customer treasury address"
                                />
                                <span>
                                  · Balance{" "}
                                  {formatTokenAmount(item.vault.balance)} tUSD8
                                  · Per-tx cap{" "}
                                  {item.vault.maxPerTransaction > 0n
                                    ? `${formatTokenAmount(item.vault.maxPerTransaction)} tUSD8`
                                    : "∞"}
                                </span>
                              </div>
                            </div>
                          </div>
                          <span className="ledger-pill neutral">
                            #{item.vault.id.toString()}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </section>

              <section
                className="ledger-card"
                style={{ padding: 0, overflow: "hidden" }}
              >
                <div
                  className="ledger-card-head"
                  style={{
                    padding: "18px 20px 0",
                    alignItems: "center",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <h2>Issued invoices</h2>
                    <p>
                      {merchantInvoices.length} total invoices created by your
                      merchant address
                    </p>
                  </div>
                  <div className="segmented-toggle" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={invFilter === "all"}
                      onClick={() => setInvFilter("all")}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={invFilter === "pending"}
                      onClick={() => setInvFilter("pending")}
                    >
                      Pending
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={invFilter === "paid"}
                      onClick={() => setInvFilter("paid")}
                    >
                      Paid
                    </button>
                  </div>
                </div>

                {filteredInvoices.length === 0 ? (
                  <div
                    style={{
                      padding: 20,
                      fontSize: 13,
                      color: "var(--text-muted)",
                    }}
                  >
                    No invoices in this filter yet.
                  </div>
                ) : (
                  <table className="ledger-table">
                    <thead>
                      <tr>
                        <th>Reference</th>
                        <th>Customer Treasury</th>
                        <th>Amount</th>
                        <th>Status</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredInvoices.map((inv) => {
                        const refText =
                          decodeBytes32Text(inv.merchantReference) ||
                          `#${inv.id.toString()}`;
                        const hasFail =
                          !/^0x0+$/.test(inv.lastFailureReason) &&
                          inv.status === 1;
                        const expiredLocal =
                          inv.status === 1 && inv.expiresAt <= nowSec;

                        return (
                          <tr key={inv.id.toString()}>
                            <td>
                              <strong className="mono">{refText}</strong>
                              <div
                                style={{
                                  fontSize: 11,
                                  color: "var(--text-muted)",
                                }}
                              >
                                Vault #{inv.vaultId.toString()} ·{" "}
                                {inv.paymentMode === 0
                                  ? "Auto-pay"
                                  : "User-pay"}
                              </div>
                            </td>
                            <td>
                              <div
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 6,
                                }}
                              >
                                <code className="mono">
                                  {shortAddr(inv.treasury)}
                                </code>
                                <CopyButton
                                  value={inv.treasury}
                                  label="customer treasury address"
                                />
                              </div>
                            </td>
                            <td>
                              <strong>
                                {formatTokenAmount(inv.amount)} tUSD8
                              </strong>
                            </td>
                            <td>
                              {inv.status === 3 ? (
                                <span className="ledger-pill green">Paid</span>
                              ) : inv.status === 5 ? (
                                <span className="ledger-pill red">
                                  Rejected
                                </span>
                              ) : inv.status === 4 ? (
                                <span className="ledger-pill neutral">
                                  Cancelled
                                </span>
                              ) : inv.status === 7 ? (
                                <span className="ledger-pill neutral">
                                  Invalidated
                                </span>
                              ) : inv.status === 6 || expiredLocal ? (
                                <span className="ledger-pill neutral">
                                  Expired
                                </span>
                              ) : hasFail ? (
                                <span
                                  className="ledger-pill red"
                                  title={explainFailureCode(
                                    inv.lastFailureReason,
                                  )}
                                >
                                  Blocked:{" "}
                                  {explainFailureCode(inv.lastFailureReason)}
                                </span>
                              ) : (
                                <span className="ledger-pill amber">
                                  {INVOICE_STATUS_LABELS[inv.status] ??
                                    "Pending"}
                                </span>
                              )}
                            </td>
                            <td style={{ textAlign: "right" }}>
                              {inv.status === 1 && !expiredLocal && (
                                <button
                                  type="button"
                                  className="btn ghost small"
                                  disabled={busy !== null}
                                  onClick={() =>
                                    void handleCancelInvoice(inv.id)
                                  }
                                >
                                  Cancel
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            {/* Right 5 cols: Issue single / batch invoice */}
            <aside className="ledger-card">
              <div
                className="ledger-card-head"
                style={{ alignItems: "center" }}
              >
                <div>
                  <h2>
                    {selectedCustomers.length > 1
                      ? "Issue batch invoices"
                      : "Issue on-chain invoice"}
                  </h2>
                  <p>
                    {selectedCustomers.length > 1
                      ? `Sending ${selectedCustomers.length} invoices in 1 transaction via createInvoicesBatch.`
                      : "Settled into your snapshotted payout address on InvoiceManager."}
                  </p>
                </div>
                <span
                  className={`ledger-pill ${selectedCustomers.length > 1 ? "teal" : "neutral"}`}
                >
                  {selectedCustomers.length} selected
                </span>
              </div>

              {selectedCustomers.length > 0 && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    background: "#f5f3f0",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 6,
                  }}
                >
                  {selectedCustomers.map((c, i) => (
                    <span key={c.key} className="ledger-pill neutral">
                      {selectedCustomers.length > 1 ? `${i + 1}. ` : ""}
                      {c.vault.name} ({shortAddr(c.treasury)})
                    </span>
                  ))}
                </div>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 10,
                }}
              >
                <label className="field-label">
                  <span>Amount per vault (tUSD8)</span>
                  <input
                    className="field"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder="45.00"
                  />
                </label>
                <label className="field-label">
                  <span>
                    {selectedCustomers.length > 1
                      ? "Reference prefix"
                      : "Unique reference"}
                  </span>
                  <input
                    className="field mono"
                    value={refInput}
                    onChange={(e) => setRefInput(e.target.value)}
                    placeholder="INV-2026-019"
                  />
                </label>
              </div>

              {selectedCustomers.length > 1 && refInput.trim() && (
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Auto-assigned unique references:{" "}
                  <code className="mono">{refInput.trim()}-1</code> …{" "}
                  <code className="mono">
                    {refInput.trim()}-{selectedCustomers.length}
                  </code>
                </div>
              )}

              <label className="field-label">
                <span>Description</span>
                <textarea
                  className="field"
                  rows={2}
                  value={descInput}
                  onChange={(e) => setDescInput(e.target.value)}
                  placeholder="Monthly subscription billing"
                />
              </label>

              <label className="field-label">
                <span>Expiration date</span>
                <input
                  type="date"
                  className="field"
                  value={expiryDateInput}
                  onChange={(e) => setExpiryDateInput(e.target.value)}
                />
              </label>

              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: "#f5f3f0",
                  fontSize: 12,
                  color: "var(--text-muted)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                  }}
                >
                  <span>Snapshotted payout:</span>
                  <strong className="mono" style={{ color: "var(--text)" }}>
                    {shortAddr(myMerchant.payoutAddress)}
                  </strong>
                  <CopyButton
                    value={myMerchant.payoutAddress}
                    label="payout address"
                  />
                </div>
                {selectedCustomers.length > 0 && (
                  <div>
                    Settlement mix: <strong>{autoPayCount} Auto-pay</strong> ·{" "}
                    <strong>{userPayCount} User-pay</strong>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="btn primary"
                disabled={
                  busy !== null ||
                  selectedCustomers.length === 0 ||
                  !myMerchant.active
                }
                onClick={() => void handleIssueInvoices()}
              >
                {busy === "issue"
                  ? "Submitting…"
                  : selectedCustomers.length > 1
                    ? `Issue ${selectedCustomers.length} batch invoices on-chain`
                    : "Issue invoice on-chain"}
              </button>
            </aside>
          </div>
        </>
      )}
    </main>
  );
}
