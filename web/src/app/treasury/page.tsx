"use client";

import {
  authorizationWindow,
  erc20Abi,
  getAllLogsChunked,
  invoiceManagerAbi,
  MAX_LOG_RANGE,
  permitTypes,
  treasuryAbi,
  treasuryFactoryAbi,
  tusd8Domain,
} from "@aevum-kit/aevum";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  formatUnits,
  parseEventLogs,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import {
  useBalance,
  useConfig,
  usePublicClient,
  useReadContracts,
  useSignTypedData,
} from "wagmi";
import {
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
} from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { PlusIcon, ShieldCheckIcon } from "@/components/Icons";
import { formatTokenAmount, parseOptionalAmount } from "@/lib/allocpay-format";
import { explain } from "@/lib/errors";
import {
  decodeBytes32Text,
  explainFailureCode,
  periodLabel,
  shortAddr,
} from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";
import { useTreasury } from "@/lib/useTreasury";

type RecentActivity = {
  id: string;
  blockNumber: bigint;
  title: string;
  subtitle: string;
  amountLabel: string;
  positive: boolean;
  txHash: Hex;
};

function hexChainId(id: number): string {
  return `0x${id.toString(16).toUpperCase()}`;
}

export default function TreasuryOverviewPage() {
  const { net, select } = useNetwork();
  const { openConnectModal } = useConnectModal();
  const config = useConfig();
  const client = usePublicClient({ chainId: net.chain.id });
  const data = useTreasury();
  const directory = useMerchantDirectory();
  const { signTypedDataAsync } = useSignTypedData();

  const gasBalance = useBalance({
    address: data.address,
    chainId: net.chain.id,
    query: { enabled: Boolean(data.address && data.onNetwork) },
  });

  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  // Modals
  const [showDeposit, setShowDeposit] = useState(false);
  const [depositAmt, setDepositAmt] = useState("");
  const [depositMode, setDepositMode] = useState<"permit" | "approve">(
    "permit",
  );

  const [showWithdraw, setShowWithdraw] = useState(false);
  const [withdrawAmt, setWithdrawAmt] = useState("");

  const [showCreateVault, setShowCreateVault] = useState(false);
  const [newVaultName, setNewVaultName] = useState("");
  const [newVaultAlloc, setNewVaultAlloc] = useState("");
  const [newVaultMaxTx, setNewVaultMaxTx] = useState("");
  const [newVaultPeriodCap, setNewVaultPeriodCap] = useState("");
  const [newVaultPeriodSec, setNewVaultPeriodSec] = useState("86400");

  const [recentEvents, setRecentEvents] = useState<RecentActivity[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);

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

  const effectivePeriodReads = useReadContracts({
    contracts: effectivePeriodCalls,
    query: { enabled: effectivePeriodCalls.length > 0 && data.onNetwork },
  });

  const effectiveSpentByVault = useMemo(() => {
    const map = new Map<string, bigint>();
    data.vaults.forEach((v, idx) => {
      const val = effectivePeriodReads.data?.[idx]?.result;
      map.set(v.id.toString(), typeof val === "bigint" ? val : v.periodSpent);
    });
    return map;
  }, [data.vaults, effectivePeriodReads.data]);

  const merchantMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const item of directory.allMerchants) {
      m.set(
        item.owner.toLowerCase(),
        item.profile?.name || shortAddr(item.owner),
      );
    }
    return m;
  }, [directory.allMerchants]);

  const vaultNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of data.vaults) {
      m.set(v.id.toString(), v.name || `Vault #${v.id.toString()}`);
    }
    return m;
  }, [data.vaults]);

  const vaultNameMapRef = useRef(vaultNameMap);
  vaultNameMapRef.current = vaultNameMap;

  useEffect(() => {
    let cancelled = false;
    async function loadRecent() {
      if (!client || !data.treasuryAddress || !data.onNetwork) {
        setRecentEvents((prev) => (prev.length === 0 ? prev : []));
        return;
      }
      setEventsLoading(true);
      try {
        const latest = await client.getBlockNumber();
        const fallbackFrom = latest > 25_000n ? latest - 25_000n : 0n;
        let fromBlock =
          net.deployBlock !== undefined
            ? latest - net.deployBlock > 50_000n
              ? latest - 50_000n
              : net.deployBlock
            : fallbackFrom;
        if (fromBlock > latest) fromBlock = fallbackFrom;

        const [rawTreasuryLogs, rawInvoiceLogs] = await Promise.all([
          getAllLogsChunked(client, {
            address: data.treasuryAddress,
            fromBlock,
            toBlock: latest,
            step: MAX_LOG_RANGE,
          }),
          data.invoiceManagerAddress
            ? getAllLogsChunked(client, {
                address: data.invoiceManagerAddress,
                fromBlock,
                toBlock: latest,
                step: MAX_LOG_RANGE,
              })
            : Promise.resolve([]),
        ]);

        const decodedTreasury = parseEventLogs({
          abi: treasuryAbi,
          logs: rawTreasuryLogs,
        });
        const decodedInvoices = parseEventLogs({
          abi: invoiceManagerAbi,
          logs: rawInvoiceLogs,
        });
        const items: RecentActivity[] = [];

        for (const l of decodedTreasury) {
          if (l.eventName === "TreasuryDeposit") {
            items.push({
              id: `dep-${l.transactionHash}-${l.logIndex}`,
              blockNumber: l.blockNumber ?? 0n,
              title: "tUSD8 Deposit",
              subtitle: `From wallet (${l.args.viaPermit ? "Permit" : "ERC-20"})`,
              amountLabel: `+${formatTokenAmount(l.args.amount)}`,
              positive: true,
              txHash: l.transactionHash,
            });
          } else if (l.eventName === "TreasuryWithdrawal") {
            items.push({
              id: `wd-${l.transactionHash}-${l.logIndex}`,
              blockNumber: l.blockNumber ?? 0n,
              title: "Unallocated Withdraw",
              subtitle: `To ${shortAddr(l.args.to)}`,
              amountLabel: `-${formatTokenAmount(l.args.amount)}`,
              positive: false,
              txHash: l.transactionHash,
            });
          } else if (l.eventName === "VaultFunded") {
            const vid = l.args.vaultId.toString();
            items.push({
              id: `alloc-${l.transactionHash}-${l.logIndex}`,
              blockNumber: l.blockNumber ?? 0n,
              title: "Vault Allocation",
              subtitle: vaultNameMapRef.current.get(vid) ?? `Vault #${vid}`,
              amountLabel: `${formatTokenAmount(l.args.amount)}`,
              positive: true,
              txHash: l.transactionHash,
            });
          } else if (l.eventName === "PaymentExecuted") {
            const vid = l.args.vaultId.toString();
            items.push({
              id: `pay-${l.transactionHash}-${l.logIndex}`,
              blockNumber: l.blockNumber ?? 0n,
              title: l.args.isDelegate ? "Delegate Spend" : "Direct Spend",
              subtitle: `${vaultNameMapRef.current.get(vid) ?? `Vault #${vid}`} → ${shortAddr(l.args.recipient)}`,
              amountLabel: `-${formatTokenAmount(l.args.amount)}`,
              positive: false,
              txHash: l.transactionHash,
            });
          }
        }

        for (const l of decodedInvoices) {
          if (
            l.eventName === "InvoicePaid" &&
            l.args.treasury.toLowerCase() === data.treasuryAddress.toLowerCase()
          ) {
            const vid = l.args.vaultId.toString();
            items.push({
              id: `paid-${l.transactionHash}-${l.logIndex}`,
              blockNumber: l.blockNumber ?? 0n,
              title: `Invoice #${l.args.invoiceId.toString()} Paid`,
              subtitle: `${vaultNameMapRef.current.get(vid) ?? `Vault #${vid}`} · Payout ${shortAddr(l.args.payoutAddress)}`,
              amountLabel: `-${formatTokenAmount(l.args.amount)}`,
              positive: false,
              txHash: l.transactionHash,
            });
          }
        }

        items.sort((a, b) => (b.blockNumber > a.blockNumber ? 1 : -1));
        if (!cancelled) setRecentEvents(items.slice(0, 4));
      } catch {
        if (!cancelled) setRecentEvents([]);
      } finally {
        if (!cancelled) setEventsLoading(false);
      }
    }
    void loadRecent();
    return () => {
      cancelled = true;
    };
  }, [
    client,
    data.treasuryAddress,
    data.invoiceManagerAddress,
    data.onNetwork,
    data.totalBalance,
    net.deployBlock,
  ]);

  async function handleCreateTreasury() {
    if (!data.factoryAddress || !data.address || submitting.current) return;
    submitting.current = true;
    setBusy("init");
    const toastId = toast.loading(
      "Confirm Treasury deployment in your wallet…",
    );
    try {
      const { request } = await simulateContract(config, {
        account: data.address,
        address: data.factoryAddress,
        abi: treasuryFactoryAbi,
        functionName: "createTreasury",
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      toast.loading("Waiting for block confirmation…", { id: toastId });
      const receipt = await waitForTransactionReceipt(config, {
        hash,
        chainId: net.chain.id,
      });
      if (receipt.status !== "success")
        throw new Error("Treasury initialization reverted.");
      await data.refresh();
      toast.success("Personal Treasury deployed on-chain.", { id: toastId });
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleDeposit() {
    if (!data.treasuryAddress || !data.address || !client || submitting.current)
      return;
    let amount: bigint;
    try {
      amount = parseUnits(depositAmt.trim() || "0", 6);
    } catch {
      toast.error("Enter a valid tUSD8 amount.");
      return;
    }
    if (amount <= 0n) {
      toast.error("Amount must be greater than zero.");
      return;
    }

    const ownerAddr = data.address;
    const treasuryAddr = data.treasuryAddress;
    const tokAddr = data.tokenAddress;
    if (!tokAddr) {
      toast.error("tUSD8 address is unavailable.");
      return;
    }
    submitting.current = true;
    setBusy("deposit");
    const toastId = toast.loading("Preparing tUSD8 deposit…");
    try {
      if (depositMode === "permit") {
        const nonce = (await client.readContract({
          address: tokAddr,
          abi: erc20Abi,
          functionName: "nonces",
          args: [ownerAddr],
        })) as bigint;
        const { validBefore } = authorizationWindow(900);
        const domain = tusd8Domain(net.chain.id, tokAddr);
        toast.loading("Sign EIP-2612 permit in your wallet…", { id: toastId });
        const sig = await signTypedDataAsync({
          domain: {
            name: domain.name,
            version: domain.version,
            chainId: domain.chainId,
            verifyingContract: domain.verifyingContract,
          },
          types: permitTypes,
          primaryType: "Permit",
          message: {
            owner: ownerAddr,
            spender: treasuryAddr,
            value: amount,
            nonce,
            deadline: validBefore,
          },
        });
        const clean = sig.slice(2);
        const r = `0x${clean.slice(0, 64)}` as Hex;
        const s = `0x${clean.slice(64, 128)}` as Hex;
        let v = parseInt(clean.slice(128, 130), 16);
        if (v < 27) v += 27;

        const { request } = await simulateContract(config, {
          account: ownerAddr,
          address: treasuryAddr,
          abi: treasuryAbi,
          functionName: "depositWithPermit",
          args: [amount, validBefore, v, r, s],
          chainId: net.chain.id,
        });
        const hash = await writeContract(config, request);
        toast.loading("Waiting for deposit confirmation…", { id: toastId });
        const rc = await waitForTransactionReceipt(config, {
          hash,
          chainId: net.chain.id,
        });
        if (rc.status !== "success") throw new Error("Deposit reverted.");
      } else {
        const allowance = (await client.readContract({
          address: tokAddr,
          abi: erc20Abi,
          functionName: "allowance",
          args: [ownerAddr, treasuryAddr],
        })) as bigint;
        if (allowance < amount) {
          toast.loading("Approve tUSD8 allowance in wallet…", { id: toastId });
          const { request: appReq } = await simulateContract(config, {
            account: ownerAddr,
            address: tokAddr,
            abi: erc20Abi,
            functionName: "approve",
            args: [treasuryAddr, amount],
            chainId: net.chain.id,
          });
          const appHash = await writeContract(config, appReq);
          await waitForTransactionReceipt(config, {
            hash: appHash,
            chainId: net.chain.id,
          });
        }
        toast.loading("Confirm Treasury deposit…", { id: toastId });
        const { request } = await simulateContract(config, {
          account: ownerAddr,
          address: treasuryAddr,
          abi: treasuryAbi,
          functionName: "deposit",
          args: [amount],
          chainId: net.chain.id,
        });
        const hash = await writeContract(config, request);
        const rc = await waitForTransactionReceipt(config, {
          hash,
          chainId: net.chain.id,
        });
        if (rc.status !== "success") throw new Error("Deposit reverted.");
      }
      await data.refresh();
      toast.success(`Deposited ${formatTokenAmount(amount)} tUSD8.`, {
        id: toastId,
      });
      setShowDeposit(false);
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleWithdraw() {
    if (!data.treasuryAddress || !data.address || submitting.current) return;
    let amount: bigint;
    try {
      amount = parseUnits(withdrawAmt.trim() || "0", 6);
    } catch {
      toast.error("Enter a valid tUSD8 amount.");
      return;
    }
    submitting.current = true;
    setBusy("withdraw");
    const toastId = toast.loading("Confirm withdrawal in wallet…");
    try {
      const { request } = await simulateContract(config, {
        account: data.address,
        address: data.treasuryAddress,
        abi: treasuryAbi,
        functionName: "withdraw",
        args: [amount],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      const rc = await waitForTransactionReceipt(config, {
        hash,
        chainId: net.chain.id,
      });
      if (rc.status !== "success") throw new Error("Withdrawal reverted.");
      await data.refresh();
      toast.success(`Withdrew ${formatTokenAmount(amount)} tUSD8.`, {
        id: toastId,
      });
      setShowWithdraw(false);
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleCreateVault() {
    if (!data.treasuryAddress || !data.address || submitting.current) return;
    if (!newVaultName.trim()) {
      toast.error("Enter a vault name.");
      return;
    }
    submitting.current = true;
    setBusy("create-vault");
    const toastId = toast.loading("Creating Vault on-chain…");
    try {
      const initialAllocation = parseOptionalAmount(newVaultAlloc);
      const maxPerTx = parseOptionalAmount(newVaultMaxTx);
      const periodLimit = parseOptionalAmount(newVaultPeriodCap);
      const periodDuration = periodLimit > 0n ? BigInt(newVaultPeriodSec) : 0n;

      const { request } = await simulateContract(config, {
        account: data.address,
        address: data.treasuryAddress,
        abi: treasuryAbi,
        functionName: "createVault",
        args: [
          newVaultName.trim(),
          initialAllocation,
          {
            maxPerTransaction: maxPerTx,
            periodLimit,
            periodDuration,
            expiresAt: 0n,
            recipientAllowlistEnabled: false,
          },
        ],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      const rc = await waitForTransactionReceipt(config, {
        hash,
        chainId: net.chain.id,
      });
      if (rc.status !== "success") throw new Error("Create vault reverted.");
      await data.refresh();
      toast.success(`Vault "${newVaultName.trim()}" created.`, { id: toastId });
      setNewVaultName("");
      setShowCreateVault(false);
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleInvoiceDecision(
    invoiceId: bigint,
    action: "pay" | "reject",
  ) {
    if (!data.invoiceManagerAddress || !data.address || submitting.current)
      return;
    submitting.current = true;
    setBusy(`inv-${invoiceId}-${action}`);
    const toastId = toast.loading(
      action === "pay"
        ? "Confirm invoice settlement in wallet…"
        : "Confirm invoice rejection in wallet…",
    );
    try {
      const { request } = await simulateContract(config, {
        account: data.address,
        address: data.invoiceManagerAddress,
        abi: invoiceManagerAbi,
        functionName: action === "pay" ? "payInvoice" : "rejectInvoice",
        args: [invoiceId],
        chainId: net.chain.id,
      });
      const hash = await writeContract(config, request);
      const rc = await waitForTransactionReceipt(config, {
        hash,
        chainId: net.chain.id,
      });
      if (rc.status !== "success") throw new Error("Transaction reverted.");
      await data.refresh();
      toast.success(
        action === "pay"
          ? `Invoice #${invoiceId} paid on-chain.`
          : `Invoice #${invoiceId} rejected.`,
        { id: toastId },
      );
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  // Disconnected state
  if (!data.isConnected) {
    return (
      <main className="shell">
        <div className="init-wrap">
          <div
            className="ledger-card"
            style={{ textAlign: "center", alignItems: "center", padding: 36 }}
          >
            <span className="home-eyebrow-pill">Wallet required</span>
            <h1
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 28,
                fontWeight: 700,
              }}
            >
              Connect your wallet to open Treasury
            </h1>
            <p
              style={{
                color: "var(--text-muted)",
                maxWidth: "46ch",
                fontSize: 14,
              }}
            >
              Connect your wallet on {net.label} ({net.chain.id}) to inspect or
              initialize your personal Treasury contract.
            </p>
            <button
              type="button"
              className="btn primary"
              onClick={() => openConnectModal?.()}
            >
              Connect wallet →
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!data.onNetwork) {
    return (
      <main className="shell">
        <div className="notice warn" role="alert">
          <strong>Wrong network connected</strong>
          <span>
            Switch to {net.label} (Chain {net.chain.id}) to manage your
            Treasury.
          </span>
          <button
            type="button"
            className="btn small"
            onClick={() => select(net.key)}
          >
            Switch to {net.label}
          </button>
        </div>
      </main>
    );
  }

  if (!data.factoryReady) {
    return (
      <main className="shell">
        <div className="notice warn" role="alert">
          <strong>Factory address not configured</strong>
          <span>
            Set `NEXT_PUBLIC_FACTORY_AEVUM` in your web environment to continue.
          </span>
        </div>
      </main>
    );
  }

  // Screen 2: Treasury Initialization (when no treasury deployed yet)
  if (!data.treasuryAddress) {
    const gasAmount = gasBalance.data
      ? Number(formatUnits(gasBalance.data.value, 18))
      : null;
    const hasGas = gasBalance.data ? gasBalance.data.value > 0n : false;

    return (
      <main className="shell">
        <div className="init-wrap">
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 10,
            }}
          >
            <span className="home-eyebrow-pill">
              Step 1 of 1 · Treasury setup
            </span>
            <h1
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 32,
                fontWeight: 700,
                letterSpacing: "-0.025em",
              }}
            >
              Initialize your personal Treasury
            </h1>
            <p
              style={{
                color: "var(--text-muted)",
                fontSize: 14,
                lineHeight: 1.55,
                maxWidth: "52ch",
              }}
            >
              Deploy an immutable Treasury contract linked to your wallet. This
              contract holds your tUSD8 and enforces every vault limit and
              merchant authorization on-chain.
            </p>
          </div>

          <section className="ledger-card">
            <div className="ledger-card-head" style={{ alignItems: "center" }}>
              <h2>Pre-deployment verification</h2>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Factory: 1 per wallet
              </span>
            </div>

            <div className="kv-ledger-rows">
              <div className="kv-ledger-row">
                <span>Network</span>
                <strong style={{ fontWeight: 600 }}>
                  {net.chain.name} ({hexChainId(net.chain.id)})
                </strong>
              </div>
              <div className="kv-ledger-row">
                <span>Treasury owner (Immutable)</span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <code className="mono">
                    {data.address ? shortAddr(data.address) : "—"}
                  </code>
                  {data.address && (
                    <CopyButton value={data.address} label="owner address" />
                  )}
                </span>
              </div>
              <div className="kv-ledger-row">
                <span>Existing treasury check</span>
                <span>
                  {data.isLoading
                    ? "Querying TreasuryFactory…"
                    : "None deployed"}
                </span>
              </div>
              <div className="kv-ledger-row">
                <span>Gas balance ({net.chain.nativeCurrency.symbol})</span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <strong className="mono">
                    {gasAmount !== null
                      ? `${gasAmount.toFixed(4)} ${net.chain.nativeCurrency.symbol}`
                      : "—"}
                  </strong>
                  <span className={`ledger-pill ${hasGas ? "green" : "amber"}`}>
                    {hasGas ? "Sufficient" : "Top up tQDAY"}
                  </span>
                </span>
              </div>
            </div>

            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "#f5f3f0",
                fontSize: 12,
                color: "var(--text-muted)",
                lineHeight: 1.5,
              }}
            >
              Once initialized, you will deposit tUSD8 into the treasury and
              create independent vaults for utilities, SaaS, or payroll.
            </div>

            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <Link href="/" className="btn secondary">
                Back
              </Link>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "init" || data.isLoading}
                onClick={() => void handleCreateTreasury()}
              >
                {busy === "init" ? "Deploying…" : "Initialize Treasury →"}
              </button>
            </div>
          </section>
        </div>
      </main>
    );
  }

  // Screen 3: Customer Treasury Overview
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const activeVaults = data.vaults.filter((v) => v.active);
  const displayVaults = (
    activeVaults.length > 0 ? activeVaults : data.vaults
  ).slice(0, 4);
  const actionInvoices = data.invoices.filter(
    (inv) => inv.status === 1 && inv.expiresAt > nowSec,
  );

  return (
    <main className="shell">
      <div className="page-header-row">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 12,
          }}
        >
          <h1>Treasury overview</h1>
          <span
            className="ledger-pill neutral"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              padding: "5px 10px",
            }}
          >
            Treasury {shortAddr(data.treasuryAddress)}
            <CopyButton value={data.treasuryAddress} label="treasury address" />
          </span>
        </div>

        <button
          type="button"
          className="btn primary"
          onClick={() => setShowCreateVault(true)}
        >
          <PlusIcon size={15} /> Create vault
        </button>
      </div>

      <div className="split-7-5">
        {/* Left 7 cols */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <section className="treasury-hero-card">
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 16,
              }}
            >
              <div>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: "var(--text-muted)",
                  }}
                >
                  Total accounted tUSD8
                </div>
                <div
                  style={{
                    fontFamily: "var(--font-display)",
                    fontSize: "clamp(28px, 3vw, 38px)",
                    fontWeight: 700,
                    letterSpacing: "-0.03em",
                    marginTop: 4,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {formatTokenAmount(data.totalBalance)}{" "}
                  <span
                    style={{
                      fontSize: 18,
                      fontWeight: 500,
                      color: "var(--text-muted)",
                    }}
                  >
                    tUSD8
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--text-muted)",
                    marginTop: 4,
                  }}
                >
                  Wallet balance:{" "}
                  <strong style={{ color: "var(--text)", fontWeight: 600 }}>
                    {formatTokenAmount(data.walletBalance)} tUSD8
                  </strong>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => setShowDeposit(true)}
                >
                  Deposit tUSD8
                </button>
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() => setShowWithdraw(true)}
                >
                  Withdraw unallocated
                </button>
              </div>
            </div>

            <div className="treasury-substats">
              <div className="substat-box">
                <span>Unallocated treasury balance</span>
                <strong>
                  {formatTokenAmount(data.unallocatedBalance)} tUSD8
                </strong>
              </div>
              <div className="substat-box">
                <span>Allocated across vaults</span>
                <strong>{formatTokenAmount(data.totalAllocated)} tUSD8</strong>
              </div>
              <div className="substat-box">
                <span>Active vaults</span>
                <strong>
                  {activeVaults.length} of {data.vaults.length}
                </strong>
              </div>
            </div>
          </section>

          <section
            style={{ display: "flex", flexDirection: "column", gap: 12 }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <h2
                style={{
                  fontFamily: "var(--font-display)",
                  fontSize: 18,
                  fontWeight: 600,
                }}
              >
                Spending vaults
              </h2>
              <Link
                href="/accounts"
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "var(--accent)",
                  textDecoration: "none",
                }}
              >
                Manage all vaults →
              </Link>
            </div>

            {displayVaults.length === 0 ? (
              <div className="ledger-card" style={{ gap: 10 }}>
                <strong style={{ fontSize: 15 }}>No spending vaults yet</strong>
                <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
                  Divide your deposited tUSD8 into vaults with per-transaction
                  caps, UTC period limits, and merchant payment modes.
                </p>
                <div>
                  <button
                    type="button"
                    className="btn secondary small"
                    onClick={() => setShowCreateVault(true)}
                  >
                    + Create first vault
                  </button>
                </div>
              </div>
            ) : (
              <div className="vault-mini-grid">
                {displayVaults.map((v, idx) => {
                  const spent =
                    effectiveSpentByVault.get(v.id.toString()) ?? v.periodSpent;
                  const pct =
                    v.periodLimit > 0n
                      ? Math.min(100, Number((spent * 100n) / v.periodLimit))
                      : 0;
                  const isWide = displayVaults.length === 3 && idx === 2;
                  const merchantLabel =
                    v.connectedMerchant !==
                    "0x0000000000000000000000000000000000000000"
                      ? (merchantMap.get(v.connectedMerchant.toLowerCase()) ??
                        shortAddr(v.connectedMerchant))
                      : "No merchant linked";

                  return (
                    <article
                      key={v.id.toString()}
                      className={`vault-mini-card ${isWide ? "wide-span" : ""}`}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            minWidth: 0,
                          }}
                        >
                          <strong style={{ fontSize: 14, fontWeight: 600 }}>
                            {v.name}
                          </strong>
                          <span
                            className={`ledger-pill ${v.paymentMode === 0 ? "teal" : "neutral"}`}
                          >
                            {v.paymentMode === 0 ? "Auto-pay" : "User-pay"}
                          </span>
                        </div>
                        <strong
                          style={{
                            fontFamily: "var(--font-display)",
                            fontSize: 15,
                            fontWeight: 700,
                            whiteSpace: "nowrap",
                          }}
                        >
                          {formatTokenAmount(v.balance)} tUSD8
                        </strong>
                      </div>

                      <div className="vault-progress-track">
                        <span
                          style={{
                            width: `${pct}%`,
                            background:
                              pct >= 90
                                ? "#9A3412"
                                : v.paymentMode === 0
                                  ? "#006A63"
                                  : "#781F00",
                          }}
                        />
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 12,
                          color: "var(--text-muted)",
                        }}
                      >
                        <span>
                          {periodLabel(v.periodDuration)} spend:{" "}
                          {formatTokenAmount(spent)} /{" "}
                          {v.periodLimit > 0n
                            ? `${formatTokenAmount(v.periodLimit)} tUSD8`
                            : "∞"}
                        </span>
                        <span>{merchantLabel}</span>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingTop: 10,
                          borderTop: "1px solid var(--line)",
                          fontSize: 12,
                        }}
                      >
                        <span style={{ color: "var(--text-muted)" }}>
                          Per-tx cap:{" "}
                          {v.maxPerTransaction > 0n
                            ? `${formatTokenAmount(v.maxPerTransaction)} tUSD8`
                            : "Unlimited"}
                        </span>
                        <Link
                          href={`/accounts?vault=${v.id.toString()}`}
                          style={{
                            color: "var(--accent)",
                            fontWeight: 500,
                            textDecoration: "none",
                          }}
                        >
                          Configure policy →
                        </Link>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right 5 cols */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <section className="ledger-card">
            <div className="ledger-card-head" style={{ alignItems: "center" }}>
              <h2>Invoices requiring action</h2>
              <span
                className={`ledger-pill ${actionInvoices.length > 0 ? "amber" : "green"}`}
              >
                {actionInvoices.length} pending
              </span>
            </div>

            {actionInvoices.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
                All caught up — no pending invoices currently require your
                approval or policy adjustment.
              </p>
            ) : (
              <div
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                {actionInvoices.slice(0, 3).map((inv) => {
                  const hasFailure = !/^0x0+$/.test(inv.lastFailureReason);
                  const refText =
                    decodeBytes32Text(inv.merchantReference) ||
                    `#${inv.id.toString()}`;
                  const merchantTitle =
                    merchantMap.get(inv.merchant.toLowerCase()) ??
                    shortAddr(inv.merchant);
                  const vName =
                    vaultNameMap.get(inv.vaultId.toString()) ??
                    `Vault #${inv.vaultId.toString()}`;

                  return (
                    <div key={inv.id.toString()} className="action-invoice-box">
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>
                          {merchantTitle} · {refText}
                        </strong>
                        <strong style={{ fontSize: 13, whiteSpace: "nowrap" }}>
                          {formatTokenAmount(inv.amount)} tUSD8
                        </strong>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 12,
                          color: "var(--text-muted)",
                        }}
                      >
                        <span>
                          {vName} ·{" "}
                          {hasFailure
                            ? `Auto-pay blocked (${explainFailureCode(inv.lastFailureReason)})`
                            : "User-pay authorization required"}
                        </span>
                        <span
                          className={`ledger-pill ${hasFailure ? "red" : "amber"}`}
                        >
                          {hasFailure ? "Auto-pay blocked" : "User approval"}
                        </span>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "flex-end",
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          className="btn secondary small"
                          disabled={busy !== null}
                          onClick={() =>
                            void handleInvoiceDecision(inv.id, "reject")
                          }
                        >
                          Reject
                        </button>
                        {hasFailure ? (
                          <Link
                            href={`/accounts?vault=${inv.vaultId.toString()}`}
                            className="btn secondary small"
                          >
                            Adjust policy
                          </Link>
                        ) : (
                          <button
                            type="button"
                            className="btn primary small"
                            disabled={busy !== null}
                            onClick={() =>
                              void handleInvoiceDecision(inv.id, "pay")
                            }
                          >
                            {busy === `inv-${inv.id}-pay`
                              ? "Settling…"
                              : "Pay invoice"}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ paddingTop: 4 }}>
              <Link
                href="/invoices"
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "var(--accent)",
                  textDecoration: "none",
                }}
              >
                View all invoices →
              </Link>
            </div>
          </section>

          <section className="ledger-card">
            <div className="ledger-card-head" style={{ alignItems: "center" }}>
              <h2>Recent on-chain activity</h2>
              <Link
                href="/activity"
                style={{
                  fontSize: 12,
                  fontWeight: 500,
                  color: "var(--accent)",
                  textDecoration: "none",
                }}
              >
                Full ledger →
              </Link>
            </div>

            {eventsLoading ? (
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
                Indexing recent Treasury events…
              </p>
            ) : recentEvents.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
                No recent transactions recorded in the latest blocks.
              </p>
            ) : (
              <div className="kv-ledger-rows">
                {recentEvents.map((ev) => (
                  <div key={ev.id} className="kv-ledger-row">
                    <div>
                      <div style={{ fontWeight: 600, color: "var(--text)" }}>
                        {ev.title}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {ev.subtitle}
                      </div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontWeight: 600,
                          color: ev.positive ? "#0b461b" : "var(--text)",
                        }}
                      >
                        {ev.amountLabel} tUSD8
                      </div>
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          justifyContent: "flex-end",
                        }}
                      >
                        <a
                          href={`${(net.chain.blockExplorers?.default.url ?? "https://explorer-test.qday.info").replace(/\/$/, "")}/tx/${ev.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="mono"
                          style={{ fontSize: 11, color: "var(--text-muted)" }}
                        >
                          {shortAddr(ev.txHash)} ↗
                        </a>
                        <CopyButton
                          value={ev.txHash}
                          label="transaction hash"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Deposit Modal */}
      {showDeposit && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Deposit tUSD8"
        >
          <div className="ledger-card modal-card" style={{ maxWidth: 500 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Deposit tUSD8 into Treasury</h2>
                <p>
                  Wallet balance: {formatTokenAmount(data.walletBalance)} tUSD8
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowDeposit(false)}
              >
                Close
              </button>
            </div>

            <div className="segmented-toggle" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={depositMode === "permit"}
                onClick={() => setDepositMode("permit")}
              >
                EIP-2612 Permit (1 tx)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={depositMode === "approve"}
                onClick={() => setDepositMode("approve")}
              >
                Standard Approve + Deposit
              </button>
            </div>

            <div
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                background: "#f5f3f0",
                fontSize: 12,
                color: "var(--text-muted)",
                lineHeight: 1.5,
              }}
            >
              {depositMode === "permit" ? (
                <>
                  <strong style={{ color: "var(--text)" }}>
                    Recommended · Faster &amp; less gas:
                  </strong>{" "}
                  Sign a free off-chain approval message (valid 15 min) and
                  confirm 1 transaction to deposit directly via{" "}
                  <code className="mono">depositWithPermit()</code>.
                </>
              ) : (
                <>
                  <strong style={{ color: "var(--text)" }}>
                    2-step fallback:
                  </strong>{" "}
                  First sends an on-chain{" "}
                  <code className="mono">tUSD8.approve()</code> transaction if
                  allowance is low, then sends{" "}
                  <code className="mono">Treasury.deposit()</code>. Use this if
                  your wallet blocks typed-data signatures.
                </>
              )}
            </div>

            <label className="field-label">
              <span>Amount (tUSD8)</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="field"
                  value={depositAmt}
                  onChange={(e) => setDepositAmt(e.target.value)}
                  placeholder="250.00"
                />
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() =>
                    setDepositAmt(formatUnits(data.walletBalance ?? 0n, 6))
                  }
                >
                  Max
                </button>
              </div>
            </label>

            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn secondary"
                onClick={() => setShowDeposit(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "deposit"}
                onClick={() => void handleDeposit()}
              >
                {busy === "deposit" ? "Depositing…" : "Deposit tUSD8"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Withdraw Modal */}
      {showWithdraw && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Withdraw unallocated"
        >
          <div className="ledger-card modal-card" style={{ maxWidth: 500 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Withdraw unallocated tUSD8</h2>
                <p>
                  Available unallocated:{" "}
                  {formatTokenAmount(data.unallocatedBalance)} tUSD8
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowWithdraw(false)}
              >
                Close
              </button>
            </div>

            <label className="field-label">
              <span>Amount (tUSD8)</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="field"
                  value={withdrawAmt}
                  onChange={(e) => setWithdrawAmt(e.target.value)}
                  placeholder="100.00"
                />
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() =>
                    setWithdrawAmt(
                      formatUnits(data.unallocatedBalance ?? 0n, 6),
                    )
                  }
                >
                  Max
                </button>
              </div>
            </label>

            <p
              style={{
                fontSize: 12,
                color: "var(--text-muted)",
                display: "flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <span>
                Withdrawals transfer unallocated tUSD8 to owner wallet
              </span>
              <code className="mono">{shortAddr(data.address ?? "")}</code>
              {data.address && (
                <CopyButton value={data.address} label="owner address" />
              )}
            </p>

            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn secondary"
                onClick={() => setShowWithdraw(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "withdraw"}
                onClick={() => void handleWithdraw()}
              >
                {busy === "withdraw" ? "Withdrawing…" : "Withdraw tUSD8"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Vault Modal */}
      {showCreateVault && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Create vault"
        >
          <div className="ledger-card modal-card" style={{ maxWidth: 560 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Create Spending Vault</h2>
                <p>
                  Allocate unallocated treasury funds into a policy-enforced
                  vault.
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowCreateVault(false)}
              >
                Close
              </button>
            </div>

            <label className="field-label">
              <span>Vault name</span>
              <input
                className="field"
                value={newVaultName}
                onChange={(e) => setNewVaultName(e.target.value)}
                placeholder="Electricity Payments"
              />
            </label>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 12,
              }}
            >
              <label className="field-label">
                <span>Initial allocation (tUSD8)</span>
                <input
                  className="field"
                  value={newVaultAlloc}
                  onChange={(e) => setNewVaultAlloc(e.target.value)}
                  placeholder="100"
                />
              </label>
              <label className="field-label">
                <span>Max per transaction (0 = ∞)</span>
                <input
                  className="field"
                  value={newVaultMaxTx}
                  onChange={(e) => setNewVaultMaxTx(e.target.value)}
                  placeholder="50"
                />
              </label>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 12,
              }}
            >
              <label className="field-label">
                <span>Period limit (0 = ∞)</span>
                <input
                  className="field"
                  value={newVaultPeriodCap}
                  onChange={(e) => setNewVaultPeriodCap(e.target.value)}
                  placeholder="200"
                />
              </label>
              <label className="field-label">
                <span>UTC period window</span>
                <select
                  className="field"
                  value={newVaultPeriodSec}
                  onChange={(e) => setNewVaultPeriodSec(e.target.value)}
                >
                  <option value="86400">Daily (1 day UTC)</option>
                  <option value="604800">Weekly (7 days UTC)</option>
                  <option value="2592000">Monthly (30 days UTC)</option>
                </select>
              </label>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12,
                color: "var(--text-muted)",
              }}
            >
              <ShieldCheckIcon size={14} />
              <span>
                Available unallocated:{" "}
                {formatTokenAmount(data.unallocatedBalance)} tUSD8. Vault rules
                are enforced directly by{" "}
                <code className="mono">Treasury.sol</code>.
              </span>
            </div>

            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn secondary"
                onClick={() => setShowCreateVault(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "create-vault"}
                onClick={() => void handleCreateVault()}
              >
                {busy === "create-vault"
                  ? "Creating…"
                  : "Create vault on-chain"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
