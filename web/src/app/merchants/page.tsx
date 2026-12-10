"use client";

import { treasuryAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { parseUnits, stringToHex, zeroHash, type Address, type Hex } from "viem";
import { useConfig, useReadContracts } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { SearchIcon } from "@/components/Icons";
import { formatTokenAmount, parseOptionalAmount } from "@/lib/allocpay-format";
import { explain } from "@/lib/errors";
import { shortAddr } from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory, type DirectoryMerchant } from "@/lib/useMerchantDirectory";
import { useDelegatedVaults } from "@/lib/useDelegatedVaults";
import { useTreasury } from "@/lib/useTreasury";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

function formatPolicyPeriod(seconds: bigint) {
  if (seconds === 0n) return "not configured";
  const days = seconds / 86400n;
  const hours = (seconds % 86400n) / 3600n;
  const minutes = (seconds % 3600n) / 60n;
  if (days > 0n) return `${days} day${days === 1n ? "" : "s"}`;
  if (hours > 0n) return `${hours} hour${hours === 1n ? "" : "s"}`;
  if (minutes === 0n) return `${seconds} seconds`;
  return `${minutes} minute${minutes === 1n ? "" : "s"}`;
}

export default function MerchantsAndDelegatesPage() {
  const { net, select } = useNetwork();
  const config = useConfig();
  const data = useTreasury();
  const directory = useMerchantDirectory();
  const delegatedVaults = useDelegatedVaults();

  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  // Connect / Manage modal
  const [activeMerchant, setActiveMerchant] = useState<DirectoryMerchant | null>(null);
  const [modalVaultId, setModalVaultId] = useState<string>("");
  const [modalMode, setModalMode] = useState<0 | 1>(1);

  // Authorize delegate form
  const [delVaultId, setDelVaultId] = useState<string>("");
  const [delAddress, setDelAddress] = useState("");
  const [delMaxTotal, setDelMaxTotal] = useState("");
  const [delValidDays, setDelValidDays] = useState("");

  // Direct delegate payment form
  const [spendTreasury, setSpendTreasury] = useState("");
  const [spendVaultId, setSpendVaultId] = useState("");
  const [spendRecipient, setSpendRecipient] = useState("");
  const [spendAmount, setSpendAmount] = useState("");
  const [spendRef, setSpendRef] = useState("");
  const [delegateTxOutcome, setDelegateTxOutcome] = useState<{
    status: "wallet" | "confirming" | "confirmed" | "failed" | "cancelled";
    message: string;
    hash?: Hex;
  } | null>(null);

  // 1) Read delegates per vault via treasury.getVaultDelegates(vaultId)
  const vaultDelegateListCalls = useMemo(
    () =>
      data.treasuryAddress
        ? data.vaults.map((v) => ({
            address: data.treasuryAddress!,
            abi: treasuryAbi,
            functionName: "getVaultDelegates" as const,
            args: [v.id] as const,
            chainId: net.chain.id,
          }))
        : [],
    [data.treasuryAddress, data.vaults, net.chain.id],
  );

  const vaultDelegateLists = useReadContracts({
    contracts: vaultDelegateListCalls,
    query: { enabled: vaultDelegateListCalls.length > 0 && data.onNetwork },
  });

  const delegatePairs = useMemo(() => {
    const pairs: Array<{ vaultId: bigint; vaultName: string; delegate: Address }> = [];
    data.vaults.forEach((v, idx) => {
      const res = vaultDelegateLists.data?.[idx]?.result as Address[] | undefined;
      if (!Array.isArray(res)) return;
      for (const addr of res) {
        pairs.push({ vaultId: v.id, vaultName: v.name, delegate: addr });
      }
    });
    return pairs;
  }, [data.vaults, vaultDelegateLists.data]);

  // 2) Read permission details per (vaultId, delegate)
  const permissionCalls = useMemo(
    () =>
      data.treasuryAddress
        ? delegatePairs.map((p) => ({
            address: data.treasuryAddress!,
            abi: treasuryAbi,
            functionName: "getDelegatePermission" as const,
            args: [p.vaultId, p.delegate] as const,
            chainId: net.chain.id,
          }))
        : [],
    [data.treasuryAddress, delegatePairs, net.chain.id],
  );

  const permissionReads = useReadContracts({
    contracts: permissionCalls,
    query: { enabled: permissionCalls.length > 0 && data.onNetwork },
  });

  const activeDelegates = useMemo(() => {
    return delegatePairs
      .map((pair, idx) => {
        const perm = permissionReads.data?.[idx]?.result as
          | { maxTotalSpend: bigint; totalSpent: bigint; validUntil: bigint; active: boolean }
          | undefined;
        return { ...pair, perm };
      })
      .filter((d) => d.perm?.active);
  }, [delegatePairs, permissionReads.data]);

  const effectiveDelVaultId = delVaultId || data.vaults[0]?.id.toString() || "";

  const filteredMerchants = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return directory.approvedMerchants;
    return directory.approvedMerchants.filter((m) => {
      const name = (m.profile?.name ?? "").toLowerCase();
      const desc = (m.profile?.description ?? "").toLowerCase();
      return (
        name.includes(q) ||
        desc.includes(q) ||
        m.owner.toLowerCase().includes(q) ||
        m.payoutAddress.toLowerCase().includes(q)
      );
    });
  }, [directory.approvedMerchants, query]);

  async function runTx(
    key: string,
    loadingMsg: string,
    successMsg: string,
    fn: () => Promise<`0x${string}`>,
    after?: () => void,
    trackDelegatePayment = false,
  ) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(key);
    if (trackDelegatePayment) {
      setDelegateTxOutcome({ status: "wallet", message: "Confirm the transaction in your wallet." });
    }
    const toastId = toast.loading(loadingMsg);
    try {
      const hash = await fn();
      if (trackDelegatePayment) {
        setDelegateTxOutcome({ status: "confirming", message: "Transaction sent. Waiting for on-chain confirmation…", hash });
      }
      toast.loading("Waiting for block confirmation…", { id: toastId });
      const rc = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (rc.status !== "success") throw new Error("Transaction reverted on-chain.");
      await Promise.all([data.refresh(), vaultDelegateLists.refetch(), permissionReads.refetch()]);
      toast.success(successMsg, { id: toastId });
      if (trackDelegatePayment) {
        setDelegateTxOutcome({ status: "confirmed", message: "Payment confirmed on-chain.", hash });
        await delegatedVaults.refresh();
      }
      after?.();
    } catch (err) {
      const message = explain(err);
      toast.error(message, { id: toastId });
      if (trackDelegatePayment) {
        setDelegateTxOutcome({ status: message.startsWith("You cancelled") ? "cancelled" : "failed", message });
      }
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  function openMerchantModal(merchant: DirectoryMerchant) {
    const connectedVault = data.vaults.find(
      (v) => v.connectedMerchant.toLowerCase() === merchant.owner.toLowerCase(),
    );
    setActiveMerchant(merchant);
    setModalVaultId(connectedVault?.id.toString() ?? data.vaults[0]?.id.toString() ?? "");
    setModalMode((connectedVault?.paymentMode as 0 | 1 | undefined) ?? 1);
  }

  const selectedModalVault = data.vaults.find((v) => v.id.toString() === modalVaultId) ?? null;
  const isAlreadyConnectedToSelected =
    Boolean(activeMerchant && selectedModalVault) &&
    selectedModalVault!.connectedMerchant.toLowerCase() === activeMerchant!.owner.toLowerCase();

  async function handleConnectOrMode() {
    if (!data.treasuryAddress || !data.address || !activeMerchant || !selectedModalVault) return;
    if (isAlreadyConnectedToSelected) {
      await runTx(
        "mode",
        "Updating vault payment mode…",
        `Updated payment mode for ${selectedModalVault.name}.`,
        async () => {
          const { request } = await simulateContract(config, {
            account: data.address!,
            address: data.treasuryAddress!,
            abi: treasuryAbi,
            functionName: "updatePaymentMode",
            args: [selectedModalVault.id, modalMode],
            chainId: net.chain.id,
          });
          return writeContract(config, request);
        },
        () => setActiveMerchant(null),
      );
      return;
    }

    await runTx(
      "connect",
      "Connecting merchant to vault…",
      `${activeMerchant.profile?.name || shortAddr(activeMerchant.owner)} connected to ${selectedModalVault.name}.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "connectMerchant",
          args: [selectedModalVault.id, activeMerchant.owner, modalMode],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => setActiveMerchant(null),
    );
  }

  async function handleDisconnectFromModal() {
    if (!data.treasuryAddress || !data.address || !selectedModalVault) return;
    await runTx(
      "disconnect",
      "Disconnecting merchant from vault…",
      `Merchant disconnected from ${selectedModalVault.name}.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "disconnectMerchant",
          args: [selectedModalVault.id],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => setActiveMerchant(null),
    );
  }

  async function handleAuthorizeDelegate() {
    if (!data.treasuryAddress || !data.address || !effectiveDelVaultId) return;
    const targetAddr = delAddress.trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(targetAddr)) {
      toast.error("Enter a valid delegate wallet address.");
      return;
    }
    const vaultId = BigInt(effectiveDelVaultId);
    const maxTotal = parseOptionalAmount(delMaxTotal);
    if (maxTotal <= 0n) {
      toast.error("Max total delegate allowance must be greater than zero.");
      return;
    }
    const days = Number(delValidDays);
    const validUntil =
      Number.isFinite(days) && days > 0
        ? BigInt(Math.floor(Date.now() / 1000) + Math.floor(days * 86400))
        : 0n;

    await runTx(
      "grant-delegate",
      "Authorizing vault delegate on-chain…",
      `Authorized delegate ${shortAddr(targetAddr)}.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "grantDelegate",
          args: [vaultId, targetAddr as Address, maxTotal, validUntil],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => setDelAddress(""),
    );
  }

  async function handleRevokeDelegate(vaultId: bigint, delegate: Address) {
    if (!data.treasuryAddress || !data.address) return;
    await runTx(
      `revoke-${vaultId}-${delegate}`,
      "Revoking delegate authorization…",
      `Revoked delegate ${shortAddr(delegate)}.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "revokeDelegate",
          args: [vaultId, delegate],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
    );
  }

  async function handleExecuteDelegateSpend() {
    if (!data.address || !data.onNetwork) {
      toast.error("Connect the delegate wallet and switch to the selected network.");
      return;
    }
    const tAddr = (spendTreasury.trim() || data.treasuryAddress || "") as Address;
    if (!/^0x[a-fA-F0-9]{40}$/.test(tAddr)) {
      toast.error("Enter a valid Treasury contract address.");
      return;
    }
    if (!/^\d+$/.test(spendVaultId.trim()) || BigInt(spendVaultId.trim()) === 0n) {
      toast.error("Enter a valid vault ID greater than zero.");
      return;
    }
    if (!/^0x[a-fA-F0-9]{40}$/.test(spendRecipient.trim())) {
      toast.error("Enter a valid recipient address.");
      return;
    }
    let amt: bigint;
    try {
      amt = parseUnits(spendAmount.trim() || "0", 6);
    } catch {
      toast.error("Enter a valid tUSD8 amount.");
      return;
    }
    if (amt <= 0n) {
      toast.error("Payment amount must be greater than zero.");
      return;
    }
    const refBytes: Hex = spendRef.trim()
      ? stringToHex(spendRef.trim().slice(0, 32), { size: 32 })
      : zeroHash;

    await runTx(
      "del-spend",
      "Executing delegated vault spend…",
      `Sent ${formatTokenAmount(amt)} tUSD8 as delegate.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: tAddr,
          abi: treasuryAbi,
          functionName: "spend",
          args: [BigInt(spendVaultId.trim()), spendRecipient.trim() as Address, amt, refBytes],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => {
        setSpendAmount("");
        setSpendRef("");
      },
      true,
    );
  }

  function useDelegation(grant: (typeof delegatedVaults.grants)[number]) {
    if (grant.status !== "Ready") return;
    setSpendTreasury(grant.treasury);
    setSpendVaultId(grant.vaultId.toString());
    setSpendAmount("");
    setSpendRecipient("");
    setSpendRef("");
    document.getElementById("delegate-payment")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const effectiveSpendTreasury = spendTreasury.trim() || data.treasuryAddress || "";
  const selectedDelegation = delegatedVaults.grants.find(
    (grant) => grant.treasury.toLowerCase() === effectiveSpendTreasury.toLowerCase()
      && grant.vaultId.toString() === spendVaultId.trim(),
  );
  let previewAmount: bigint | null = null;
  try {
    if (spendAmount.trim()) previewAmount = parseUnits(spendAmount.trim(), 6);
  } catch {
    previewAmount = null;
  }

  return (
    <main className="shell">
      <div>
        <h1>Merchants &amp; delegates</h1>
        <p className="page-sub">
          Connect an approved merchant to a vault for invoice payments, or authorize a separate wallet
          to make capped direct payments from a vault. Merchant connections and delegate permissions
          are different and are controlled by you as the Treasury owner.
        </p>
      </div>

      {data.isConnected && !data.onNetwork && (
        <div className="notice warn" role="alert">
          <strong>Wrong network</strong>
          <span>Switch to {net.label} to inspect merchants or manage delegates.</span>
          <button type="button" className="btn small" onClick={() => select(net.key)}>
            Switch to {net.label}
          </button>
        </div>
      )}

      <div className="split-7-5">
        {/* Left 7 cols: MerchantRegistry directory */}
        <section className="ledger-card">
          <div className="ledger-card-head" style={{ alignItems: "center", flexWrap: "wrap" }}>
            <div>
              <h2>Approved merchants</h2>
              <p>
                Choose a merchant to connect to one vault and set Auto-pay or User-pay. The vault owner
                authorizes every connection.
              </p>
              <p>{directory.approvedMerchants.length} admin-approved merchants</p>
            </div>
            <div className="search-wrap" style={{ minWidth: 230 }}>
              <SearchIcon size={14} />
              <input
                className="field"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search merchants or addresses…"
                style={{ paddingLeft: 34 }}
              />
            </div>
          </div>

          {filteredMerchants.length === 0 ? (
            <div style={{ padding: "18px 0", fontSize: 13, color: "var(--text-muted)" }}>
              No merchants match this filter yet.
            </div>
          ) : (
            <div className="merchant-grid-2">
              {filteredMerchants.map((m) => {
                const connectedVaults = data.vaults.filter(
                  (v) => v.connectedMerchant.toLowerCase() === m.owner.toLowerCase(),
                );
                const isConnectedToMe = connectedVaults.length > 0;

                return (
                  <article key={m.owner} className="merchant-dir-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div>
                        <strong style={{ fontSize: 15 }}>
                          {m.profile?.name || shortAddr(m.owner)}
                        </strong>
                        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2, display: "flex", alignItems: "center", gap: 5 }}>
                          <span>Owner</span>
                          <code className="mono">{shortAddr(m.owner)}</code>
                          <CopyButton value={m.owner} label="merchant address" />
                        </div>
                      </div>
                      <span
                        className={`ledger-pill ${
                          isConnectedToMe ? "teal" : m.active ? "green" : "neutral"
                        }`}
                      >
                        {isConnectedToMe ? "Connected" : m.active ? "Active" : "Inactive"}
                      </span>
                    </div>

                    <p>
                      {m.profile?.description ||
                        "On-chain merchant authorized via MerchantRegistry metadata hash."}
                    </p>

                    <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", alignItems: "center", gap: 6 }}>
                      <span>Payout:</span>
                      <code className="mono">{shortAddr(m.payoutAddress)}</code>
                      <CopyButton value={m.payoutAddress} label="payout address" />
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginTop: "auto",
                        paddingTop: 10,
                        borderTop: "1px solid var(--line)",
                      }}
                    >
                      <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {isConnectedToMe
                          ? `Linked: ${connectedVaults.map((v) => v.name).join(", ")}`
                          : "Not linked"}
                      </span>
                      {data.treasuryAddress && (
                        <button
                          type="button"
                          className={`btn small ${isConnectedToMe ? "secondary" : "primary"}`}
                          disabled={!m.active && !isConnectedToMe}
                          onClick={() => openMerchantModal(m)}
                        >
                          {isConnectedToMe ? "Manage connection" : "Connect to vault"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 5 cols: Vault delegates */}
        <aside id="delegates" className="ledger-card">
          <div className="ledger-card-head" style={{ alignItems: "center" }}>
            <div>
              <h2>Delegate direct spending</h2>
              <p>
                A delegate can submit direct payments only from the vault you authorize. Each payment
                still follows that vault’s limits and recipient rules; this does not connect a merchant
                or approve invoices.
              </p>
            </div>
          </div>

          {!data.treasuryAddress ? (
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Initialize a Treasury to grant delegate permissions. To make a payment from another
              person’s Treasury, use the payment form below with the Treasury and vault they authorized.
            </div>
          ) : (
            <>
              {activeDelegates.length === 0 ? (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: "#f5f3f0",
                    fontSize: 12,
                    color: "var(--text-muted)",
                  }}
                >
                  No active vault delegates configured yet.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {activeDelegates.map((d) => {
                    const max = d.perm?.maxTotalSpend ?? 0n;
                    const spent = d.perm?.totalSpent ?? 0n;
                    const pct = max > 0n ? Math.min(100, Number((spent * 100n) / max)) : 0;
                    const expiryText =
                      d.perm && d.perm.validUntil > 0n
                        ? new Date(Number(d.perm.validUntil) * 1000).toLocaleDateString()
                        : "No expiry";

                    return (
                      <div key={`${d.vaultId}-${d.delegate}`} className="action-invoice-box">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <strong className="mono" style={{ fontSize: 13 }}>
                                {shortAddr(d.delegate)}
                              </strong>
                              <CopyButton value={d.delegate} label="delegate" />
                            </div>
                            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                              {d.vaultName} · Expires {expiryText}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn soft-danger small"
                            disabled={busy !== null}
                            onClick={() => void handleRevokeDelegate(d.vaultId, d.delegate)}
                          >
                            Revoke
                          </button>
                        </div>

                        <div className="vault-progress-track">
                          <span style={{ width: `${pct}%`, background: "#781f00" }} />
                        </div>

                        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          Spent {formatTokenAmount(spent)} / {formatTokenAmount(max)} tUSD8 for this authorization
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  paddingTop: 14,
                  borderTop: "1px solid var(--line)",
                }}
              >
                <strong style={{ fontSize: 13 }}>Grant direct-spend access</strong>
                <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
                  Choose the vault, delegate wallet, total spend cap for this authorization, and
                  optional expiry. You can revoke access at any time.
                </p>

                <label className="field-label">
                  <span>Target vault</span>
                  <select
                    className="field"
                    value={effectiveDelVaultId}
                    onChange={(e) => setDelVaultId(e.target.value)}
                  >
                    {data.vaults.length === 0 ? (
                      <option value="">Create a vault first</option>
                    ) : (
                      data.vaults.map((v) => (
                        <option key={v.id.toString()} value={v.id.toString()}>
                          {v.name} ({formatTokenAmount(v.balance)} tUSD8)
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="field-label">
                  <span>Delegate wallet address</span>
                  <input
                    className="field mono"
                    value={delAddress}
                    onChange={(e) => setDelAddress(e.target.value)}
                    placeholder="0x…"
                  />
                </label>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <label className="field-label">
                    <span>Total authorization cap (tUSD8)</span>
                    <input
                      className="field"
                      value={delMaxTotal}
                      onChange={(e) => setDelMaxTotal(e.target.value)}
                      placeholder="150.00"
                    />
                  </label>
                  <label className="field-label">
                    <span>Expiry (days; 0 = never)</span>
                    <input
                      className="field"
                      value={delValidDays}
                      onChange={(e) => setDelValidDays(e.target.value)}
                      placeholder="30"
                    />
                  </label>
                </div>

                <button
                  type="button"
                  className="btn primary"
                  disabled={busy !== null || data.vaults.length === 0}
                  onClick={() => void handleAuthorizeDelegate()}
                >
                  {busy === "grant-delegate" ? "Authorizing…" : "Grant delegate access"}
                </button>
              </div>
            </>
          )}

        </aside>
      </div>

      <section className="ledger-card" aria-labelledby="my-delegations-title">
        <div className="ledger-card-head" style={{ alignItems: "center", flexWrap: "wrap" }}>
          <div>
            <h2 id="my-delegations-title">Delegations granted to this wallet</h2>
            <p>
              Select an available grant to fill in its Treasury and vault. The connected wallet will
              submit the payment, and the contract will recheck the permission and spending rules.
            </p>
          </div>
          {data.isConnected && data.onNetwork && (
            <button
              type="button"
              className="btn secondary small"
              disabled={delegatedVaults.isLoading}
              onClick={() => void delegatedVaults.refresh()}
            >
              Refresh grants
            </button>
          )}
        </div>

        {!data.isConnected || !data.onNetwork ? (
          <div className="notice warn">
            <strong>Connect to view your grants</strong>
            <span>Connect the delegate wallet and select {net.label} to discover its vault permissions.</span>
          </div>
        ) : delegatedVaults.isLoading ? (
          <p style={{ color: "var(--text-muted)", fontSize: 13 }}>Checking Treasury vault permissions…</p>
        ) : delegatedVaults.isError ? (
          <div className="notice warn">
            <strong>Could not load delegation grants</strong>
            <span>Refresh the list or check the selected network’s RPC connection.</span>
          </div>
        ) : delegatedVaults.grants.length === 0 ? (
          <div className="notice">
            <strong>No delegation grants found</strong>
            <span>A Treasury owner must authorize this wallet for a vault before it can spend.</span>
          </div>
        ) : (
          <div className="merchant-grid-2">
            {delegatedVaults.grants.map((grant) => {
              const remaining = grant.maxTotalSpend - grant.totalSpent;
              const expiry = grant.validUntil === 0n
                ? "No expiry"
                : new Date(Number(grant.validUntil) * 1000).toLocaleDateString();
              const ready = grant.status === "Ready";
              return (
                <article key={`${grant.treasury}-${grant.vaultId}`} className="action-invoice-box">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
                    <div>
                      <strong>{grant.vaultName || `Vault ${grant.vaultId}`}</strong>
                      <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                        Vault #{grant.vaultId.toString()} · Expires {expiry}
                      </div>
                    </div>
                    <span className={`ledger-pill ${ready ? "green" : "neutral"}`}>{grant.status}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                    <span style={{ color: "var(--text-muted)" }}>Treasury</span>
                    <code className="mono">{shortAddr(grant.treasury)}</code>
                    <CopyButton value={grant.treasury} label="delegated Treasury address" />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Remaining authorization: {formatTokenAmount(remaining)} tUSD8 · Vault balance: {formatTokenAmount(grant.vaultBalance)} tUSD8
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Per transaction: {grant.maxPerTransaction === 0n ? "No separate cap" : `${formatTokenAmount(grant.maxPerTransaction)} tUSD8`}
                    <span> · Period limit: {grant.periodLimit === 0n ? "No separate cap" : `${formatTokenAmount(grant.periodLimit)} tUSD8 per ${formatPolicyPeriod(grant.periodDuration)}`}</span>
                  </div>
                  <button
                    type="button"
                    className="btn primary small"
                    disabled={!ready || busy !== null}
                    onClick={() => useDelegation(grant)}
                  >
                    Use this delegation
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section id="delegate-payment" className="ledger-card">
        <div className="ledger-card-head" style={{ alignItems: "center", flexWrap: "wrap" }}>
          <div>
            <h2>Make a delegate payment</h2>
            <p>
              Submit a direct tUSD8 payment from a Treasury where the connected wallet has permission
              for the chosen vault. The Treasury contract checks the delegate allowance and vault rules.
            </p>
          </div>
          <span className={`ledger-pill ${data.address ? "teal" : "neutral"}`}>
            {data.address ? `Signing wallet: ${shortAddr(data.address)}` : "Connect delegate wallet"}
          </span>
        </div>

        <div className="form-grid">
          <label className="field-label wide">
            <span>Treasury contract address</span>
            <input
              className="field mono"
              value={spendTreasury || data.treasuryAddress || ""}
              onChange={(e) => setSpendTreasury(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
            />
            <span>
              Use the Treasury that granted this wallet access. Your own Treasury is filled in when available.
            </span>
          </label>
          <label className="field-label">
            <span>Authorized vault ID</span>
            <input
              className="field"
              inputMode="numeric"
              value={spendVaultId}
              onChange={(e) => setSpendVaultId(e.target.value)}
              placeholder="For example, 1"
            />
          </label>
          <label className="field-label">
            <span>Payment amount (tUSD8)</span>
            <input
              className="field"
              inputMode="decimal"
              value={spendAmount}
              onChange={(e) => setSpendAmount(e.target.value)}
              placeholder="10.00"
            />
          </label>
          <label className="field-label wide">
            <span>Recipient wallet</span>
            <input
              className="field mono"
              value={spendRecipient}
              onChange={(e) => setSpendRecipient(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
            />
          </label>
          <label className="field-label wide">
            <span>Reference memo (optional)</span>
            <input
              className="field"
              value={spendRef}
              onChange={(e) => setSpendRef(e.target.value)}
              placeholder="For example, EXP-001"
            />
          </label>
        </div>

        <div className="notice" aria-live="polite" style={{ display: "block", marginTop: 16 }}>
          <strong>Payment preview</strong>
          <div style={{ marginTop: 8, display: "grid", gap: 4, fontSize: 13 }}>
            <span>Treasury: <code className="mono">{effectiveSpendTreasury || "Not selected"}</code></span>
            <span>Vault: {selectedDelegation?.vaultName || (spendVaultId ? `Vault ${spendVaultId}` : "Not selected")}</span>
            <span>Recipient: <code className="mono">{spendRecipient || "Not entered"}</code></span>
            <span>Amount: {previewAmount !== null ? `${formatTokenAmount(previewAmount)} tUSD8` : "Enter a valid amount"}</span>
            <span>Reference: {spendRef.trim() || "None"}</span>
            {selectedDelegation && (
              <span>
                Limits: {selectedDelegation.maxPerTransaction === 0n ? "no per transaction cap" : `${formatTokenAmount(selectedDelegation.maxPerTransaction)} tUSD8 per transaction`}; {selectedDelegation.periodLimit === 0n ? "no period cap" : `${formatTokenAmount(selectedDelegation.periodLimit)} tUSD8 per ${formatPolicyPeriod(selectedDelegation.periodDuration)}`}; {formatTokenAmount(selectedDelegation.maxTotalSpend - selectedDelegation.totalSpent)} tUSD8 delegate allowance remaining.
              </span>
            )}
          </div>
        </div>

        {delegateTxOutcome && (
          <div className={`notice ${delegateTxOutcome.status === "failed" || delegateTxOutcome.status === "cancelled" ? "warn" : ""}`} role="status" aria-live="polite" style={{ display: "block", marginTop: 12 }}>
            <strong>
              {delegateTxOutcome.status === "wallet" ? "Wallet confirmation required" :
                delegateTxOutcome.status === "confirming" ? "Payment pending" :
                  delegateTxOutcome.status === "confirmed" ? "Payment confirmed" :
                    delegateTxOutcome.status === "cancelled" ? "Payment cancelled" : "Payment failed"}
            </strong>
            <div>{delegateTxOutcome.message}</div>
            {delegateTxOutcome.hash && <div>Transaction: <code className="mono">{shortAddr(delegateTxOutcome.hash)}</code></div>}
          </div>
        )}

        {!data.isConnected && (
          <div className="notice warn">
            <strong>Wallet not connected</strong>
            <span>Connect the wallet that was granted delegate access to submit a payment.</span>
          </div>
        )}
        {data.isConnected && !data.onNetwork && (
          <div className="notice warn">
            <strong>Wrong network</strong>
            <span>Switch to {net.label} before submitting the delegate payment.</span>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn primary"
            disabled={busy !== null || !data.isConnected || !data.onNetwork}
            onClick={() => void handleExecuteDelegateSpend()}
          >
            {busy === "del-spend" ? "Waiting for confirmation…" : "Submit delegate payment"}
          </button>
        </div>
      </section>

      {/* Connect / Manage Modal */}
      {activeMerchant && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="ledger-card modal-card" style={{ maxWidth: 480 }}>
            <div className="ledger-card-head">
              <div>
                <h2>{activeMerchant.profile?.name || shortAddr(activeMerchant.owner)}</h2>
                <p style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span>Payout: {shortAddr(activeMerchant.payoutAddress)}</span>
                  <CopyButton value={activeMerchant.payoutAddress} label="payout address" />
                </p>
              </div>
              <button type="button" className="btn ghost small" onClick={() => setActiveMerchant(null)}>
                Close
              </button>
            </div>

            {data.vaults.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                Create a vault first before connecting this merchant.{" "}
                <Link href="/accounts" style={{ color: "var(--accent)" }}>
                  Go to Vaults →
                </Link>
              </div>
            ) : (
              <>
                <label className="field-label">
                  <span>Target vault</span>
                  <select
                    className="field"
                    value={modalVaultId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setModalVaultId(nextId);
                      const v = data.vaults.find((item) => item.id.toString() === nextId);
                      if (v) setModalMode((v.paymentMode as 0 | 1) ?? 1);
                    }}
                  >
                    {data.vaults.map((v) => (
                      <option key={v.id.toString()} value={v.id.toString()}>
                        {v.name}{" "}
                        {v.connectedMerchant !== ZERO
                          ? v.connectedMerchant.toLowerCase() === activeMerchant.owner.toLowerCase()
                            ? "(Connected)"
                            : "(Linked to another merchant)"
                          : "(Available)"}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="field-label">
                  <span>Invoice payment mode</span>
                  <div className="segmented-toggle">
                    <button
                      type="button"
                      aria-selected={modalMode === 0}
                      onClick={() => setModalMode(0)}
                    >
                      Auto-pay
                    </button>
                    <button
                      type="button"
                      aria-selected={modalMode === 1}
                      onClick={() => setModalMode(1)}
                    >
                      User-pay
                    </button>
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  {isAlreadyConnectedToSelected ? (
                    <button
                      type="button"
                      className="btn soft-danger"
                      disabled={busy !== null}
                      onClick={() => void handleDisconnectFromModal()}
                    >
                      Disconnect
                    </button>
                  ) : (
                    <span />
                  )}
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn secondary"
                      onClick={() => setActiveMerchant(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={
                        busy !== null ||
                        (!isAlreadyConnectedToSelected &&
                          Boolean(selectedModalVault && selectedModalVault.connectedMerchant !== ZERO))
                      }
                      onClick={() => void handleConnectOrMode()}
                    >
                      {isAlreadyConnectedToSelected ? "Save payment mode" : "Authorize & connect"}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
