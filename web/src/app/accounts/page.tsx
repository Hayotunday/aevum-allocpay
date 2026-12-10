"use client";

import { treasuryAbi } from "@aevum-kit/aevum";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  formatUnits,
  parseUnits,
  stringToHex,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import {
  useConfig,
  usePublicClient,
  useReadContract,
  useReadContracts,
} from "wagmi";
import {
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
} from "wagmi/actions";
import { CopyButton } from "@/components/CopyButton";
import { CheckIcon, PlusIcon } from "@/components/Icons";
import { formatTokenAmount, parseOptionalAmount } from "@/lib/allocpay-format";
import { explain } from "@/lib/errors";
import { periodLabel, shortAddr } from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";
import { useTreasury } from "@/lib/useTreasury";

type VaultRecord = ReturnType<typeof useTreasury>["vaults"][number];

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

type VaultTab = "active" | "paused" | "all";

function toDateInputValue(epochSec: bigint): string {
  if (epochSec <= 0n) return "";
  const d = new Date(Number(epochSec) * 1000);
  return d.toISOString().slice(0, 10);
}

function fromDateInputValue(val: string): bigint {
  if (!val.trim()) return 0n;
  const ms = Date.parse(`${val.trim()}T23:59:59Z`);
  return Number.isFinite(ms) ? BigInt(Math.floor(ms / 1000)) : 0n;
}

function VaultsContent() {
  const searchParams = useSearchParams();
  const requestedVaultId = searchParams.get("vault");

  const { net, select } = useNetwork();
  const config = useConfig();
  const client = usePublicClient({ chainId: net.chain.id });
  const data = useTreasury();
  const directory = useMerchantDirectory();

  const [tab, setTab] = useState<VaultTab>("active");
  const [selectedId, setSelectedId] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const submitting = useRef(false);

  // Policy edit state
  const [maxPerTxInput, setMaxPerTxInput] = useState("0");
  const [periodLimitInput, setPeriodLimitInput] = useState("0");
  const [periodSecInput, setPeriodSecInput] = useState("86400");
  const [expiresInput, setExpiresInput] = useState("");
  const [allowlistEnabled, setAllowlistEnabled] = useState(false);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState("");
  const [newAlloc, setNewAlloc] = useState("");
  const [newMaxTx, setNewMaxTx] = useState("");
  const [newPeriodLim, setNewPeriodLim] = useState("");
  const [newPeriodSec, setNewPeriodSec] = useState("86400");

  const [fundModal, setFundModal] = useState<"allocate" | "deallocate" | null>(
    null,
  );
  const [fundAmount, setFundAmount] = useState("");

  const [showSpendModal, setShowSpendModal] = useState(false);
  const [spendTo, setSpendTo] = useState("");
  const [spendAmt, setSpendAmt] = useState("");
  const [spendRef, setSpendRef] = useState("");

  const [showAllowlistModal, setShowAllowlistModal] = useState(false);
  const [allowAddrInput, setAllowAddrInput] = useState("");
  const [allowStatusChecked, setAllowStatusChecked] = useState<boolean | null>(
    null,
  );

  const [showConnectModal, setShowConnectModal] = useState(false);
  const [connectMerchantAddr, setConnectMerchantAddr] = useState<string>("");
  const [connectPayMode, setConnectPayMode] = useState<0 | 1>(1);

  const [nowSec] = useState(() => BigInt(Math.floor(Date.now() / 1000)));
  const isVaultExpired = (v: VaultRecord) =>
    v.expiresAt > 0n && v.expiresAt <= nowSec;

  const activeList = useMemo(
    () =>
      data.vaults.filter(
        (v) => v.active && !(v.expiresAt > 0n && v.expiresAt <= nowSec),
      ),
    [data.vaults, nowSec],
  );
  const pausedList = useMemo(
    () =>
      data.vaults.filter(
        (v) => !v.active || (v.expiresAt > 0n && v.expiresAt <= nowSec),
      ),
    [data.vaults, nowSec],
  );
  const filteredVaults =
    tab === "active" ? activeList : tab === "paused" ? pausedList : data.vaults;

  // Apply URL ?vault= selection
  useEffect(() => {
    if (!requestedVaultId || data.vaults.length === 0) return;
    const match = data.vaults.find((v) => v.id.toString() === requestedVaultId);
    if (match) {
      setSelectedId(match.id.toString());
      if (!match.active || isVaultExpired(match)) setTab("paused");
      else setTab("active");
    }
  }, [requestedVaultId, data.vaults]);

  // Keep selectedId valid within current tab
  useEffect(() => {
    if (filteredVaults.length === 0) {
      setSelectedId((prev) => (prev === "" ? prev : ""));
      return;
    }
    if (!filteredVaults.some((v) => v.id.toString() === selectedId)) {
      setSelectedId(filteredVaults[0].id.toString());
    }
  }, [filteredVaults, selectedId]);

  const selectedVault = useMemo(
    () => filteredVaults.find((v) => v.id.toString() === selectedId) ?? null,
    [filteredVaults, selectedId],
  );

  // Sync policy editor when selected vault changes
  useEffect(() => {
    if (!selectedVault) return;
    setMaxPerTxInput(
      selectedVault.maxPerTransaction > 0n
        ? formatUnits(selectedVault.maxPerTransaction, 6)
        : "0",
    );
    setPeriodLimitInput(
      selectedVault.periodLimit > 0n
        ? formatUnits(selectedVault.periodLimit, 6)
        : "0",
    );
    setPeriodSecInput(
      selectedVault.periodDuration > 0n
        ? selectedVault.periodDuration.toString()
        : "86400",
    );
    setExpiresInput(toDateInputValue(selectedVault.expiresAt));
    setAllowlistEnabled(selectedVault.recipientAllowlistEnabled);
  }, [selectedVault]);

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
    const map = new Map<string, bigint>();
    data.vaults.forEach((v, idx) => {
      const val = effectiveReads.data?.[idx]?.result;
      map.set(v.id.toString(), typeof val === "bigint" ? val : v.periodSpent);
    });
    return map;
  }, [data.vaults, effectiveReads.data]);

  const merchantMap = useMemo(() => {
    const map = new Map<
      string,
      { name: string; payoutAddress: Address; active: boolean }
    >();
    for (const m of directory.allMerchants) {
      map.set(m.owner.toLowerCase(), {
        name: m.profile?.name || shortAddr(m.owner),
        payoutAddress: m.payoutAddress,
        active: m.active,
      });
    }
    return map;
  }, [directory.allMerchants]);

  const selectedMerchantInfo =
    selectedVault && selectedVault.connectedMerchant !== ZERO
      ? (merchantMap.get(selectedVault.connectedMerchant.toLowerCase()) ?? {
          name: shortAddr(selectedVault.connectedMerchant),
          payoutAddress: selectedVault.connectedMerchant,
          active: true,
        })
      : null;

  const isSelectedAllowlisted = useReadContract({
    address: data.treasuryAddress,
    abi: treasuryAbi,
    functionName: "isRecipientAllowed",
    args:
      selectedVault && /^0x[a-fA-F0-9]{40}$/.test(allowAddrInput.trim())
        ? [selectedVault.id, allowAddrInput.trim() as Address]
        : undefined,
    chainId: net.chain.id,
    query: {
      enabled: Boolean(
        showAllowlistModal &&
        data.treasuryAddress &&
        selectedVault &&
        /^0x[a-fA-F0-9]{40}$/.test(allowAddrInput.trim()),
      ),
    },
  });

  useEffect(() => {
    if (typeof isSelectedAllowlisted.data === "boolean") {
      setAllowStatusChecked(isSelectedAllowlisted.data);
    } else {
      setAllowStatusChecked(null);
    }
  }, [isSelectedAllowlisted.data]);

  async function runTx(
    key: string,
    loadingMsg: string,
    successMsg: string,
    fn: () => Promise<`0x${string}`>,
    after?: () => void,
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
      await data.refresh();
      toast.success(successMsg, { id: toastId });
      after?.();
    } catch (err) {
      toast.error(explain(err), { id: toastId });
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function handleCreateVault() {
    if (!data.treasuryAddress || !data.address) return;
    if (!newName.trim()) {
      toast.error("Enter a vault name.");
      return;
    }
    const alloc = parseOptionalAmount(newAlloc);
    const maxTx = parseOptionalAmount(newMaxTx);
    const pLim = parseOptionalAmount(newPeriodLim);
    const pSec = pLim > 0n ? BigInt(newPeriodSec) : 0n;

    await runTx(
      "create",
      "Creating vault on-chain…",
      `Vault "${newName.trim()}" created.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "createVault",
          args: [
            newName.trim(),
            alloc,
            {
              maxPerTransaction: maxTx,
              periodLimit: pLim,
              periodDuration: pSec,
              expiresAt: 0n,
              recipientAllowlistEnabled: false,
            },
          ],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => {
        setNewName("");
        setShowCreateModal(false);
        setTab("active");
      },
    );
  }

  async function handleSavePolicy() {
    if (!selectedVault || !data.treasuryAddress || !data.address) return;
    const maxTx = parseOptionalAmount(maxPerTxInput);
    const pLim = parseOptionalAmount(periodLimitInput);
    const pSec = pLim > 0n ? BigInt(periodSecInput || "86400") : 0n;
    const exp = fromDateInputValue(expiresInput);

    await runTx(
      "policy",
      "Updating on-chain spending policy…",
      `Updated policies for ${selectedVault.name}.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "updateVaultPolicy",
          args: [
            selectedVault.id,
            {
              maxPerTransaction: maxTx,
              periodLimit: pLim,
              periodDuration: pSec,
              expiresAt: exp,
              recipientAllowlistEnabled: allowlistEnabled,
            },
          ],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
    );
  }

  async function handleToggleActive() {
    if (!selectedVault || !data.treasuryAddress || !data.address) return;
    const nextState = !selectedVault.active;
    await runTx(
      "toggle-active",
      nextState ? "Reactivating vault…" : "Pausing vault…",
      nextState
        ? `${selectedVault.name} reactivated.`
        : `${selectedVault.name} paused.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "setVaultActive",
          args: [selectedVault.id, nextState],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
    );
  }

  async function handleFundMove() {
    if (!selectedVault || !data.treasuryAddress || !data.address || !fundModal)
      return;
    let amt: bigint;
    try {
      amt = parseUnits(fundAmount.trim() || "0", 6);
    } catch {
      toast.error("Enter a valid tUSD8 amount.");
      return;
    }
    if (amt <= 0n) {
      toast.error("Amount must be greater than zero.");
      return;
    }
    const fnName =
      fundModal === "allocate" ? "allocateToVault" : "deallocateFromVault";
    await runTx(
      "fund",
      fundModal === "allocate"
        ? "Allocating funds to vault…"
        : "Deallocating to unallocated treasury…",
      fundModal === "allocate"
        ? `Allocated ${formatTokenAmount(amt)} tUSD8 to ${selectedVault.name}.`
        : `Returned ${formatTokenAmount(amt)} tUSD8 to Treasury.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: fnName,
          args: [selectedVault.id, amt],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => setFundModal(null),
    );
  }

  async function handleDirectSpend() {
    if (!selectedVault || !data.treasuryAddress || !data.address) return;
    if (!/^0x[a-fA-F0-9]{40}$/.test(spendTo.trim())) {
      toast.error("Enter a valid recipient address.");
      return;
    }
    let amt: bigint;
    try {
      amt = parseUnits(spendAmt.trim() || "0", 6);
    } catch {
      toast.error("Enter a valid tUSD8 amount.");
      return;
    }
    await runTx(
      "spend",
      "Executing direct vault spend…",
      `Sent ${formatTokenAmount(amt)} tUSD8 from ${selectedVault.name}.`,
      async () => {
        const refBytes: Hex = spendRef.trim()
          ? stringToHex(spendRef.trim().slice(0, 32), { size: 32 })
          : zeroHash;
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "spend",
          args: [selectedVault.id, spendTo.trim() as Address, amt, refBytes],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => setShowSpendModal(false),
    );
  }

  async function handleAllowlistUpdate(allowed: boolean) {
    if (!selectedVault || !data.treasuryAddress || !data.address) return;
    const addr = allowAddrInput.trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) {
      toast.error("Enter a valid recipient address.");
      return;
    }
    await runTx(
      "allowlist",
      allowed
        ? "Adding address to vault allowlist…"
        : "Removing address from vault allowlist…",
      allowed
        ? `${shortAddr(addr)} allowlisted.`
        : `${shortAddr(addr)} removed from allowlist.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "setRecipientAllowed",
          args: [selectedVault.id, addr as Address, allowed],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      async () => {
        if (client) {
          const updated = await client.readContract({
            address: data.treasuryAddress!,
            abi: treasuryAbi,
            functionName: "isRecipientAllowed",
            args: [selectedVault.id, addr as Address],
          });
          setAllowStatusChecked(Boolean(updated));
        }
      },
    );
  }

  async function handlePaymentModeChange(mode: 0 | 1) {
    if (
      !selectedVault ||
      !data.treasuryAddress ||
      !data.address ||
      selectedVault.paymentMode === mode
    )
      return;
    await runTx(
      "mode",
      "Updating vault payment mode…",
      `${selectedVault.name} set to ${mode === 0 ? "Auto-pay" : "User-pay"}.`,
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "updatePaymentMode",
          args: [selectedVault.id, mode],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
    );
  }

  async function handleDisconnectMerchant() {
    if (!selectedVault || !data.treasuryAddress || !data.address) return;
    await runTx(
      "disconnect",
      "Disconnecting merchant from vault…",
      "Merchant disconnected on-chain.",
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "disconnectMerchant",
          args: [selectedVault.id],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
    );
  }

  async function handleConnectMerchant() {
    if (!selectedVault || !data.treasuryAddress || !data.address) return;
    if (!/^0x[a-fA-F0-9]{40}$/.test(connectMerchantAddr)) {
      toast.error("Select a registered merchant.");
      return;
    }
    await runTx(
      "connect",
      "Connecting merchant on-chain…",
      "Merchant connected to vault.",
      async () => {
        const { request } = await simulateContract(config, {
          account: data.address!,
          address: data.treasuryAddress!,
          abi: treasuryAbi,
          functionName: "connectMerchant",
          args: [
            selectedVault.id,
            connectMerchantAddr as Address,
            connectPayMode,
          ],
          chainId: net.chain.id,
        });
        return writeContract(config, request);
      },
      () => setShowConnectModal(false),
    );
  }

  if (!data.isConnected) {
    return (
      <main className="shell">
        <div className="ledger-card">
          <h2>Connect wallet</h2>
          <p style={{ color: "var(--text-muted)", fontSize: 14 }}>
            Connect your wallet on {net.label} to view and configure your
            Treasury vaults.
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
          <span>Switch to {net.label} to inspect vaults.</span>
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

  if (!data.treasuryAddress) {
    return (
      <main className="shell">
        <div className="ledger-card">
          <h2>Treasury not initialized</h2>
          <p style={{ color: "var(--text-muted)", fontSize: 14 }}>
            Initialize your personal Treasury first before creating spending
            vaults.
          </p>
          <div>
            <Link href="/treasury" className="btn primary small">
              Go to Treasury setup →
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="shell">
      <div className="page-header-row">
        <div>
          <h1>Vaults &amp; spending policies</h1>
          <p className="page-sub">
            Unallocated treasury balance:{" "}
            <strong style={{ color: "var(--text)" }}>
              {formatTokenAmount(data.unallocatedBalance)} tUSD8
            </strong>
          </p>
        </div>
        <button
          type="button"
          className="btn primary"
          onClick={() => setShowCreateModal(true)}
        >
          <PlusIcon size={15} /> Create vault
        </button>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div
          className="segmented-toggle"
          role="tablist"
          aria-label="Vault status filter"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "active"}
            onClick={() => setTab("active")}
          >
            Active ({activeList.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "paused"}
            onClick={() => setTab("paused")}
          >
            Paused &amp; Expired ({pausedList.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "all"}
            onClick={() => setTab("all")}
          >
            All ({data.vaults.length})
          </button>
        </div>
      </div>

      {filteredVaults.length === 0 ? (
        <div className="ledger-card" style={{ gap: 10 }}>
          <strong style={{ fontSize: 15 }}>No vaults in this view</strong>
          <p style={{ fontSize: 13, color: "var(--text-muted)" }}>
            {tab === "paused"
              ? "No paused or expired vaults found."
              : "Create your first spending vault from your Treasury balance."}
          </p>
          {tab === "active" && (
            <div>
              <button
                type="button"
                className="btn primary small"
                onClick={() => setShowCreateModal(true)}
              >
                + Create vault
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="split-7-5">
          {/* Left 7 cols: clickable vault list */}
          <div className="vault-list-stack">
            {filteredVaults.map((v) => {
              const expired = isVaultExpired(v);
              const spent =
                effectiveSpentByVault.get(v.id.toString()) ?? v.periodSpent;
              const mInfo =
                v.connectedMerchant !== ZERO
                  ? merchantMap.get(v.connectedMerchant.toLowerCase())
                  : null;

              return (
                <button
                  key={v.id.toString()}
                  type="button"
                  onClick={() => setSelectedId(v.id.toString())}
                  className={`vault-list-card ${selectedVault?.id === v.id ? "selected" : ""}`}
                >
                  <div className="vault-list-top">
                    <div className="vault-list-name">
                      <strong>{v.name}</strong>
                      <span
                        className={`ledger-pill ${v.paymentMode === 0 ? "teal" : "neutral"}`}
                      >
                        {v.paymentMode === 0 ? "Auto-pay" : "User-pay"}
                      </span>
                      {!v.active && (
                        <span className="ledger-pill amber">Paused</span>
                      )}
                      {expired && (
                        <span className="ledger-pill red">Expired</span>
                      )}
                    </div>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {mInfo
                        ? mInfo.name
                        : v.connectedMerchant !== ZERO
                          ? shortAddr(v.connectedMerchant)
                          : "No merchant"}
                    </span>
                  </div>

                  <div className="vault-card-3col" style={{ width: "100%" }}>
                    <div>
                      <span>Allocated balance</span>
                      <strong>{formatTokenAmount(v.balance)} tUSD8</strong>
                    </div>
                    <div>
                      <span>Max per tx</span>
                      <strong>
                        {v.maxPerTransaction > 0n
                          ? `${formatTokenAmount(v.maxPerTransaction)} tUSD8`
                          : "∞"}
                      </strong>
                    </div>
                    <div>
                      <span>{periodLabel(v.periodDuration)} UTC spent</span>
                      <strong>
                        {formatTokenAmount(spent)} /{" "}
                        {v.periodLimit > 0n
                          ? formatTokenAmount(v.periodLimit)
                          : "∞"}
                      </strong>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right 5 cols: Selected vault inspector */}
          {selectedVault && (
            <aside
              className="ledger-card"
              aria-label="Selected vault inspector"
            >
              <div
                className="ledger-card-head"
                style={{ alignItems: "center" }}
              >
                <div>
                  <h2>{selectedVault.name}</h2>
                  <p>
                    Vault ID #{selectedVault.id.toString()} ·{" "}
                    {isVaultExpired(selectedVault)
                      ? "Expired"
                      : selectedVault.active
                        ? "Active"
                        : "Paused"}
                  </p>
                </div>
                <button
                  type="button"
                  className={`btn small ${selectedVault.active ? "secondary" : "primary"}`}
                  disabled={busy !== null}
                  onClick={() => void handleToggleActive()}
                >
                  {selectedVault.active ? "Pause vault" : "Reactivate vault"}
                </button>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 8,
                }}
              >
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => {
                    setFundAmount("");
                    setFundModal("allocate");
                  }}
                >
                  Allocate funds
                </button>
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() => {
                    setFundAmount("");
                    setFundModal("deallocate");
                  }}
                >
                  Deallocate to treasury
                </button>
              </div>

              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Total lifetime spent:{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {formatTokenAmount(selectedVault.totalSpent)} tUSD8
                  </strong>
                </span>
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => {
                    setSpendTo("");
                    setSpendAmt("");
                    setSpendRef("");
                    setShowSpendModal(true);
                  }}
                >
                  Direct spend →
                </button>
              </div>

              {/* Policy settings */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                  paddingTop: 14,
                  borderTop: "1px solid var(--line)",
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  On-chain spending policies
                </strong>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 10,
                  }}
                >
                  <label className="field-label">
                    <span>Max per tx (tUSD8)</span>
                    <input
                      className="field"
                      value={maxPerTxInput}
                      onChange={(e) => setMaxPerTxInput(e.target.value)}
                      placeholder="0 = unlimited"
                    />
                  </label>
                  <label className="field-label">
                    <span>Period limit (tUSD8)</span>
                    <input
                      className="field"
                      value={periodLimitInput}
                      onChange={(e) => setPeriodLimitInput(e.target.value)}
                      placeholder="0 = unlimited"
                    />
                  </label>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 10,
                  }}
                >
                  <label className="field-label">
                    <span>UTC window</span>
                    <select
                      className="field"
                      value={periodSecInput}
                      onChange={(e) => setPeriodSecInput(e.target.value)}
                    >
                      <option value="86400">Daily (1 day UTC)</option>
                      <option value="604800">Weekly (7 days UTC)</option>
                      <option value="2592000">Monthly (30 days UTC)</option>
                    </select>
                  </label>
                  <label className="field-label">
                    <span>Expiration date</span>
                    <input
                      type="date"
                      className="field"
                      value={expiresInput}
                      onChange={(e) => setExpiresInput(e.target.value)}
                    />
                  </label>
                </div>

                <div
                  className="allowlist-toggle-box"
                  onClick={() => setAllowlistEnabled((v) => !v)}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      Recipient allowlist
                    </div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      Enforce allowed destination addresses only
                    </div>
                  </div>
                  <span
                    className={`allowlist-check ${allowlistEnabled ? "" : "off"}`}
                    aria-hidden="true"
                  >
                    <CheckIcon />
                  </span>
                </div>

                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => {
                      setAllowAddrInput("");
                      setAllowStatusChecked(null);
                      setShowAllowlistModal(true);
                    }}
                  >
                    Manage allowlist addresses
                  </button>
                  <button
                    type="button"
                    className="btn primary small"
                    disabled={busy !== null}
                    onClick={() => void handleSavePolicy()}
                  >
                    {busy === "policy" ? "Saving…" : "Save policy changes"}
                  </button>
                </div>
              </div>

              {/* Connected merchant */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  paddingTop: 14,
                  borderTop: "1px solid var(--line)",
                }}
              >
                <strong style={{ fontSize: 13 }}>Connected merchant</strong>
                {selectedVault.connectedMerchant !== ZERO &&
                selectedMerchantInfo ? (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: "#f5f3f0",
                      display: "flex",
                      flexDirection: "column",
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>
                          {selectedMerchantInfo.name}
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
                          <span>
                            Auth nonce #
                            {selectedVault.merchantConnectionNonce.toString()} ·
                            Payout
                          </span>
                          <code className="mono">
                            {shortAddr(selectedMerchantInfo.payoutAddress)}
                          </code>
                          <CopyButton
                            value={selectedMerchantInfo.payoutAddress}
                            label="merchant payout address"
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn soft-danger small"
                        disabled={busy !== null}
                        onClick={() => void handleDisconnectMerchant()}
                      >
                        Disconnect
                      </button>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingTop: 10,
                        borderTop: "1px solid var(--line)",
                      }}
                    >
                      <span
                        style={{ fontSize: 12, color: "var(--text-muted)" }}
                      >
                        Payment mode
                      </span>
                      <div className="segmented-toggle" role="radiogroup">
                        <button
                          type="button"
                          aria-selected={selectedVault.paymentMode === 0}
                          disabled={busy !== null}
                          onClick={() => void handlePaymentModeChange(0)}
                        >
                          Auto-pay
                        </button>
                        <button
                          type="button"
                          aria-selected={selectedVault.paymentMode === 1}
                          disabled={busy !== null}
                          onClick={() => void handlePaymentModeChange(1)}
                        >
                          User-pay
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: "#f5f3f0",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      No merchant authorized for invoices yet.
                    </span>
                    <button
                      type="button"
                      className="btn secondary small"
                      onClick={() => {
                        setConnectMerchantAddr(
                          directory.activeMerchants[0]?.owner ?? "",
                        );
                        setConnectPayMode(selectedVault.paymentMode as 0 | 1);
                        setShowConnectModal(true);
                      }}
                    >
                      Connect merchant
                    </button>
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      )}

      {/* Allocate / Deallocate Modal */}
      {fundModal && selectedVault && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="ledger-card modal-card" style={{ maxWidth: 460 }}>
            <div className="ledger-card-head">
              <div>
                <h2>
                  {fundModal === "allocate"
                    ? `Allocate to ${selectedVault.name}`
                    : `Deallocate from ${selectedVault.name}`}
                </h2>
                <p>
                  {fundModal === "allocate"
                    ? `Treasury unallocated: ${formatTokenAmount(data.unallocatedBalance)} tUSD8`
                    : `Vault balance: ${formatTokenAmount(selectedVault.balance)} tUSD8`}
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setFundModal(null)}
              >
                Close
              </button>
            </div>
            <label className="field-label">
              <span>Amount (tUSD8)</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="field"
                  value={fundAmount}
                  onChange={(e) => setFundAmount(e.target.value)}
                  placeholder="0.00"
                />
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() =>
                    setFundAmount(
                      formatUnits(
                        fundModal === "allocate"
                          ? (data.unallocatedBalance ?? 0n)
                          : selectedVault.balance,
                        6,
                      ),
                    )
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
                onClick={() => setFundModal(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "fund"}
                onClick={() => void handleFundMove()}
              >
                {busy === "fund"
                  ? "Submitting…"
                  : fundModal === "allocate"
                    ? "Allocate funds"
                    : "Deallocate to treasury"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Direct Spend Modal */}
      {showSpendModal && selectedVault && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="ledger-card modal-card" style={{ maxWidth: 480 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Direct spend from {selectedVault.name}</h2>
                <p>
                  Available: {formatTokenAmount(selectedVault.balance)} tUSD8
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowSpendModal(false)}
              >
                Close
              </button>
            </div>
            <label className="field-label">
              <span>Recipient address</span>
              <input
                className="field mono"
                value={spendTo}
                onChange={(e) => setSpendTo(e.target.value)}
                placeholder="0x…"
              />
            </label>
            <label className="field-label">
              <span>Amount (tUSD8)</span>
              <input
                className="field"
                value={spendAmt}
                onChange={(e) => setSpendAmt(e.target.value)}
                placeholder="0.00"
              />
            </label>
            <label className="field-label">
              <span>Reference memo (optional)</span>
              <input
                className="field"
                value={spendRef}
                onChange={(e) => setSpendRef(e.target.value)}
                placeholder="PAY-2026-01"
              />
            </label>
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn secondary"
                onClick={() => setShowSpendModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "spend"}
                onClick={() => void handleDirectSpend()}
              >
                {busy === "spend" ? "Sending…" : "Execute spend"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Allowlist Manager Modal */}
      {showAllowlistModal && selectedVault && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="ledger-card modal-card" style={{ maxWidth: 500 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Manage allowlist · {selectedVault.name}</h2>
                <p>
                  Check or update permitted recipient / payout addresses
                  on-chain.
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowAllowlistModal(false)}
              >
                Close
              </button>
            </div>
            <label className="field-label">
              <span>Recipient / Merchant payout address</span>
              <input
                className="field mono"
                value={allowAddrInput}
                onChange={(e) => setAllowAddrInput(e.target.value)}
                placeholder="0x…"
              />
            </label>
            {allowStatusChecked !== null && (
              <div style={{ fontSize: 12 }}>
                Current status:{" "}
                <span
                  className={`ledger-pill ${allowStatusChecked ? "green" : "neutral"}`}
                >
                  {allowStatusChecked ? "Allowed" : "Not allowlisted"}
                </span>
              </div>
            )}
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn soft-danger"
                disabled={busy === "allowlist"}
                onClick={() => void handleAllowlistUpdate(false)}
              >
                Remove
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "allowlist"}
                onClick={() => void handleAllowlistUpdate(true)}
              >
                Add to allowlist
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Connect Merchant Modal */}
      {showConnectModal && selectedVault && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="ledger-card modal-card" style={{ maxWidth: 540 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Connect merchant · {selectedVault.name}</h2>
                <p>
                  Authorize an approved active merchant to issue invoices to
                  this vault.
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowConnectModal(false)}
              >
                Close
              </button>
            </div>
            <label className="field-label">
              <span>Approved merchant (Address · Name)</span>
              <select
                className="field mono"
                value={connectMerchantAddr}
                onChange={(e) => setConnectMerchantAddr(e.target.value)}
              >
                {directory.activeMerchants.length === 0 ? (
                  <option value="">
                    No approved active merchants available
                  </option>
                ) : (
                  directory.activeMerchants.map((m) => (
                    <option key={m.owner} value={m.owner}>
                      {`${m.profile?.name || "Registered Merchant"} (${shortAddr(m.owner)})`}
                    </option>
                  ))
                )}
              </select>
            </label>
            {(() => {
              const chosen = directory.activeMerchants.find(
                (m) =>
                  m.owner.toLowerCase() === connectMerchantAddr.toLowerCase(),
              );
              if (!chosen) return null;
              return (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "#f5f3f0",
                    fontSize: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <strong>
                    {chosen.profile?.name || "Registered Merchant"}
                  </strong>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      color: "var(--text-muted)",
                      flexWrap: "wrap",
                    }}
                  >
                    <span>Merchant:</span>
                    <code className="mono">{shortAddr(chosen.owner)}</code>
                    <CopyButton value={chosen.owner} label="merchant address" />
                    <span>· Payout:</span>
                    <code className="mono">
                      {shortAddr(chosen.payoutAddress)}
                    </code>
                    <CopyButton
                      value={chosen.payoutAddress}
                      label="payout address"
                    />
                  </div>
                </div>
              );
            })()}
            <div className="field-label">
              <span>Payment mode</span>
              <div className="segmented-toggle">
                <button
                  type="button"
                  aria-selected={connectPayMode === 0}
                  onClick={() => setConnectPayMode(0)}
                >
                  Auto-pay
                </button>
                <button
                  type="button"
                  aria-selected={connectPayMode === 1}
                  onClick={() => setConnectPayMode(1)}
                >
                  User-pay
                </button>
              </div>
            </div>
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn secondary"
                onClick={() => setShowConnectModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={
                  busy === "connect" || directory.activeMerchants.length === 0
                }
                onClick={() => void handleConnectMerchant()}
              >
                {busy === "connect" ? "Connecting…" : "Connect merchant"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Vault Modal */}
      {showCreateModal && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="ledger-card modal-card" style={{ maxWidth: 540 }}>
            <div className="ledger-card-head">
              <div>
                <h2>Create a purpose-built vault</h2>
                <p>
                  Set aside tUSD8 for one spending purpose. These limits apply to direct
                  payments, delegate spending, and invoices from a merchant connected to
                  this vault.
                </p>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setShowCreateModal(false)}
              >
                Close
              </button>
            </div>
            <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Treasury funds available to allocate: {formatTokenAmount(data.unallocatedBalance)} tUSD8.
            </p>
            <label className="field-label">
              <span>Vault name</span>
              <input
                className="field"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Cloud Infrastructure"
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
                  value={newAlloc}
                  onChange={(e) => setNewAlloc(e.target.value)}
                  placeholder="100"
                />
              </label>
              <label className="field-label">
                <span>Maximum per payment (tUSD8; 0 = no cap)</span>
                <input
                  className="field"
                  value={newMaxTx}
                  onChange={(e) => setNewMaxTx(e.target.value)}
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
                <span>Spend limit per window (tUSD8; 0 = no cap)</span>
                <input
                  className="field"
                  value={newPeriodLim}
                  onChange={(e) => setNewPeriodLim(e.target.value)}
                  placeholder="200"
                />
              </label>
              <label className="field-label">
                <span>Spending window</span>
                <select
                  className="field"
                  value={newPeriodSec}
                  onChange={(e) => setNewPeriodSec(e.target.value)}
                >
                  <option value="86400">1 day (UTC)</option>
                  <option value="604800">7 days (UTC)</option>
                  <option value="2592000">30 days (UTC)</option>
                </select>
              </label>
            </div>
            <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Spending resets at fixed UTC window boundaries, not on a rolling timer. The 30-day
              option is not a calendar month.
            </p>
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}
            >
              <button
                type="button"
                className="btn secondary"
                onClick={() => setShowCreateModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === "create"}
                onClick={() => void handleCreateVault()}
              >
                {busy === "create" ? "Creating…" : "Create vault on-chain"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

export default function AccountsPage() {
  return (
    <Suspense
      fallback={
        <main className="shell">
          <p style={{ color: "var(--text-muted)" }}>Loading vaults…</p>
        </main>
      }
    >
      <VaultsContent />
    </Suspense>
  );
}
