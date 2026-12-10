"use client";

import { useConnectModal } from "@rainbow-me/rainbowkit";
import Link from "next/link";
import { useAccount } from "wagmi";
import {
  BankIcon,
  BotIcon,
  CheckIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "@/components/Icons";
import { CopyButton } from "@/components/CopyButton";
import { shortAddr } from "@/lib/metadata";
import { useNetwork } from "@/lib/network";
import { useTreasury } from "@/lib/useTreasury";

export default function HomePage() {
  const { net, select } = useNetwork();
  const { openConnectModal } = useConnectModal();
  const { isConnected } = useAccount();
  const data = useTreasury();

  const hasTreasury = Boolean(data.treasuryAddress);
  const explorerUrl =
    net.chain.blockExplorers?.default.url ?? "https://explorer-test.qday.info";
  const explorerHref = `${explorerUrl.replace(/\/$/, "")}/address/${data.tokenAddress ?? "0x456569838f1d43009A91ebA4263147Afd7233483"}`;

  return (
    <main className="shell">
      {data.isConnected && !data.onNetwork && (
        <div className="notice warn" role="alert">
          <strong>Wrong wallet network</strong>
          <span>
            Switch your wallet to {net.chain.name} ({net.chain.id}) to
            initialize a Treasury or settle invoices.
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

      <section className="home-hero-grid">
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 18,
            alignItems: "flex-start",
          }}
        >
          <span className="home-eyebrow-pill">
            On-chain tUSD8 Settlement · {net.label}
          </span>
          <h1
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "clamp(34px, 4.4vw, 48px)",
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
              margin: 0,
            }}
          >
            Programmable treasury &amp; invoice settlement on-chain
          </h1>
          <p
            style={{
              fontSize: 16,
              lineHeight: 1.55,
              color: "var(--text-muted)",
              maxWidth: "56ch",
              margin: 0,
            }}
          >
            Deposit tUSD8 into one personal Treasury contract, organize funds
            into spending Vaults with enforceable caps, and authorize merchants
            for automatic or user-approved invoice settlement.
          </p>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 12,
              paddingTop: 4,
            }}
          >
            {!isConnected ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => openConnectModal?.()}
              >
                Connect wallet &amp; launch →
              </button>
            ) : hasTreasury ? (
              <Link href="/treasury" className="btn primary">
                Open Treasury →
              </Link>
            ) : (
              <Link href="/treasury" className="btn primary">
                Initialize Treasury →
              </Link>
            )}
            <Link href="/merchant/profile" className="btn secondary">
              Register as merchant
            </Link>
          </div>
        </div>

        <aside className="protocol-card" aria-label="Protocol verification">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <span
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: "var(--text-muted)",
              }}
            >
              Protocol verification
            </span>
            <span className="ledger-pill green">
              <span className="ledger-dot" />
              On-chain enforcement
            </span>
          </div>

          <div className="protocol-row">
            <div>
              <div className="protocol-row-title">Single Treasury Contract</div>
              <div className="protocol-row-sub">Holds actual ERC-20 tUSD8</div>
            </div>
            <strong
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              tUSD8
            </strong>
          </div>

          <div className="protocol-row">
            <div>
              <div className="protocol-row-title">
                Vault Accounting Invariant
              </div>
              <div className="protocol-row-sub">
                Internal allocation without token hops
              </div>
            </div>
            <strong
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Unallocated + Vaults
            </strong>
          </div>

          <div className="protocol-row">
            <div>
              <div className="protocol-row-title">
                Merchant Invoice Settlement
              </div>
              <div className="protocol-row-sub">
                Auto-pay or User-pay authorization
              </div>
            </div>
            <strong
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              InvoiceManager
            </strong>
          </div>
        </aside>
      </section>

      <section
        id="architecture"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 18,
          paddingTop: 12,
        }}
      >
        <div>
          <h2
            style={{
              fontFamily: "var(--font-display)",
              fontSize: 22,
              fontWeight: 600,
            }}
          >
            Three roles, one verifiable ledger
          </h2>
          <p style={{ marginTop: 4, fontSize: 14, color: "var(--text-muted)" }}>
            Contracts act as the sole source of truth for balances, permissions,
            and settlement.
          </p>
        </div>

        <div className="roles-grid">
          <article className="role-card">
            <span
              className="home-icon-box"
              style={{
                background: "#d3f2d8",
                color: "#0b461b",
                width: 38,
                height: 38,
                borderRadius: 10,
              }}
              aria-hidden="true"
            >
              <BankIcon size={18} />
            </span>
            <div>
              <h3>Customers</h3>
              <p style={{ marginTop: 6 }}>
                Initialize a personal Treasury, divide tUSD8 across vaults,
                configure per-tx and period limits, and manage merchant payment
                modes.
              </p>
            </div>
            <Link href="/treasury" className="role-card-link">
              Launch Treasury →
            </Link>
          </article>

          <article className="role-card">
            <span
              className="home-icon-box"
              style={{
                background: "#99efe5",
                color: "#003733",
                width: 38,
                height: 38,
                borderRadius: 10,
              }}
              aria-hidden="true"
            >
              <PlusIcon size={18} />
            </span>
            <div>
              <h3>Merchants</h3>
              <p style={{ marginTop: 6 }}>
                Register your payout profile, view connected customer vaults,
                and issue on-chain invoices with automatic or manual settlement.
              </p>
            </div>
            <Link href="/merchant" className="role-card-link">
              Open Merchant Portal →
            </Link>
          </article>

          <article className="role-card">
            <span
              className="home-icon-box"
              style={{
                background: "#ffdfc0",
                color: "#5c2e00",
                width: 38,
                height: 38,
                borderRadius: 10,
              }}
              aria-hidden="true"
            >
              <BotIcon size={18} />
            </span>
            <div>
              <h3>Vault delegates</h3>
              <p style={{ marginTop: 6 }}>
                Wallet addresses authorized by a treasury owner to initiate
                ordinary vault spends within strict per-tx and UTC period
                boundaries.
              </p>
            </div>
            <Link href="/merchants#delegates" className="role-card-link">
              Manage Delegates →
            </Link>
          </article>
        </div>
      </section>

      <footer className="home-footer">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            flexWrap: "wrap",
          }}
        >
          <span>
            {net.label} Testnet (Chain {net.chain.id})
          </span>
          <a
            href={explorerUrl}
            target="_blank"
            rel="noreferrer"
            style={{
              color: "var(--accent)",
              textDecoration: "none",
              fontWeight: 500,
            }}
          >
            Block Explorer ↗
          </a>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <ShieldCheckIcon size={13} />
          <a
            href={explorerHref}
            target="_blank"
            rel="noreferrer"
            style={{ color: "var(--text-muted)", textDecoration: "none" }}
          >
            tUSD8:{" "}
            <code className="mono">
              {shortAddr(
                data.tokenAddress ??
                  "0x456569838f1d43009A91ebA4263147Afd7233483",
              )}
            </code>
          </a>
          <CopyButton
            value={
              data.tokenAddress ?? "0x456569838f1d43009A91ebA4263147Afd7233483"
            }
            label="tUSD8 token address"
          />
          <span>·</span>
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            <CheckIcon /> Contracts verified
          </span>
        </div>
      </footer>
    </main>
  );
}
