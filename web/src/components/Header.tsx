"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAccount } from "wagmi";
import { networkByChainId } from "@/lib/env";
import { useNetwork } from "@/lib/network";
import { useMerchantDirectory } from "@/lib/useMerchantDirectory";
import { useTreasury } from "@/lib/useTreasury";
import { BrandWalletIcon, PlusIcon } from "./Icons";
import { CopyButton } from "./CopyButton";

function shortAddress(value: string) {
  return `${value.slice(0, 5)}...${value.slice(-4)}`;
}

export function Header() {
  const pathname = usePathname();
  const { isConnected, chain, chainId } = useAccount();
  const { net, select, switchingTo, switchError } = useNetwork();
  const treasury = useTreasury();
  const directory = useMerchantDirectory();

  const walletNetwork = isConnected ? networkByChainId(chainId) : undefined;
  const wrongNetwork = isConnected && !walletNetwork && !switchingTo;

  const isHome = pathname === "/";
  const isMerchantMode =
    pathname.startsWith("/merchant") && !pathname.startsWith("/merchants");
  const isCustomerMode = !isHome && !isMerchantMode;

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  const pendingInvoicesCount = treasury.invoices.filter(
    (inv) => inv.status === 1 && inv.expiresAt > nowSec,
  ).length;

  const networkLabel = isConnected
    ? `${walletNetwork?.label ?? chain?.name ?? "Chain"} · ${chainId ?? ""}`
    : `${net.label} · ${net.chain.id}`;

  const networkDotClass = !isConnected
    ? "net-dot"
    : walletNetwork
      ? "net-dot aevum"
      : "net-dot local";

  const isActive = (href: string) =>
    href === "/"
      ? pathname === "/"
      : pathname === href || pathname.startsWith(`${href}/`);

  const merchantLabel =
    isMerchantMode && directory.myMerchant?.profile?.name
      ? `${directory.myMerchant.profile.name.split(" ")[0]} · ${shortAddress(directory.myMerchant.payoutAddress)}`
      : null;

  return (
    <>
      <header className="topbar">
        <div className="shell">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 20,
              minWidth: 0,
              flex: "1 1 auto",
            }}
          >
            <Link href="/" className="brand">
              <Image
                src="/allocpay-mark.svg"
                alt=""
                aria-hidden="true"
                width={32}
                height={32}
                className="brand-logo-mark"
                priority
              />
              <span className="brand-name">AllocPay</span>
            </Link>

            {isHome ? (
              <nav className="nav" aria-label="Main">
                <Link href="/#architecture">Architecture</Link>
                <Link href="/treasury">Customer Treasury</Link>
                <Link href="/merchant">Merchant Portal</Link>
              </nav>
            ) : (
              <>
                <div
                  className="role-switcher"
                  role="group"
                  aria-label="Role switcher"
                >
                  <Link
                    href="/treasury"
                    className={`role-switch-item ${isCustomerMode ? "active" : ""}`}
                  >
                    <BrandWalletIcon size={13} /> Customer
                  </Link>
                  <Link
                    href="/merchant"
                    className={`role-switch-item ${isMerchantMode ? "active" : ""}`}
                  >
                    <PlusIcon size={13} /> Merchant
                  </Link>
                </div>

                {isCustomerMode ? (
                  <nav className="nav" aria-label="Customer navigation">
                    <Link
                      href="/treasury"
                      aria-current={isActive("/treasury") ? "page" : undefined}
                    >
                      Treasury
                    </Link>
                    <Link
                      href="/accounts"
                      aria-current={isActive("/accounts") ? "page" : undefined}
                    >
                      Vaults
                    </Link>
                    <Link
                      href="/invoices"
                      aria-current={isActive("/invoices") ? "page" : undefined}
                    >
                      Invoices
                      {pendingInvoicesCount > 0 && (
                        <span className="nav-count-badge">
                          {pendingInvoicesCount}
                        </span>
                      )}
                    </Link>
                    <span className="nav-divider" />
                    <Link
                      href="/merchants"
                      aria-current={isActive("/merchants") ? "page" : undefined}
                    >
                      Merchants &amp; Delegates
                    </Link>
                  </nav>
                ) : (
                  <nav className="nav" aria-label="Merchant navigation">
                    <Link
                      href="/merchant"
                      aria-current={
                        pathname === "/merchant" ? "page" : undefined
                      }
                    >
                      Merchant Dashboard
                    </Link>
                    <Link
                      href="/merchant/profile"
                      aria-current={
                        isActive("/merchant/profile") ? "page" : undefined
                      }
                    >
                      Profile &amp; Payout
                    </Link>
                    {(directory.isAdmin || directory.isPendingAdmin) && (
                      <Link
                        href={directory.isAdmin ? "/merchant/admin" : "/merchant/admin/transfer"}
                        aria-current={
                          isActive("/merchant/admin") ? "page" : undefined
                        }
                      >
                        {directory.isAdmin ? "Admin Review" : "Accept Admin Role"}
                        {directory.isAdmin && directory.pendingMerchants.length > 0 && (
                          <span className="nav-count-badge">
                            {directory.pendingMerchants.length}
                          </span>
                        )}
                      </Link>
                    )}
                  </nav>
                )}
              </>
            )}
          </div>

          <div className="topbar-end">
            <span
              className="net-teal-pill"
              title={
                isConnected
                  ? `Connected wallet network: ${networkLabel}`
                  : `Target network: ${networkLabel}`
              }
            >
              <span className={networkDotClass} aria-hidden="true" />
              <span>{networkLabel}</span>
            </span>

            <ConnectButton.Custom>
              {({
                account,
                chain: rkChain,
                openAccountModal,
                openChainModal,
                openConnectModal,
                mounted,
              }) => {
                const ready = mounted;
                const connected = ready && account && rkChain;

                return (
                  <div
                    {...(!ready && {
                      "aria-hidden": true,
                      style: {
                        opacity: 0,
                        pointerEvents: "none",
                        userSelect: "none",
                      },
                    })}
                  >
                    {!connected ? (
                      <button
                        type="button"
                        className="btn small"
                        onClick={openConnectModal}
                      >
                        <BrandWalletIcon size={14} /> Connect wallet
                      </button>
                    ) : rkChain.unsupported ? (
                      <button
                        type="button"
                        className="wallet-pill warn"
                        onClick={openChainModal}
                      >
                        Wrong network
                      </button>
                    ) : (
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <button
                          type="button"
                          className="wallet-pill mono"
                          onClick={openAccountModal}
                        >
                          <BrandWalletIcon size={13} />
                          <span>
                            {merchantLabel ?? shortAddress(account.address)}
                          </span>
                        </button>
                        <CopyButton
                          value={account.address}
                          label="wallet address"
                        />
                      </div>
                    )}
                  </div>
                );
              }}
            </ConnectButton.Custom>
          </div>
        </div>
      </header>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <Link
          href="/treasury"
          aria-current={isActive("/treasury") ? "page" : undefined}
        >
          <span className="mobile-nav-icon" aria-hidden="true">
            ◫
          </span>
          Overview
        </Link>
        <Link
          href="/accounts"
          aria-current={isActive("/accounts") ? "page" : undefined}
        >
          <span className="mobile-nav-icon" aria-hidden="true">
            ◷
          </span>
          Vaults
        </Link>
        <Link
          href="/invoices"
          aria-current={isActive("/invoices") ? "page" : undefined}
        >
          <span className="mobile-nav-icon" aria-hidden="true">
            ▤
          </span>
          Invoices
        </Link>
        <Link
          href="/merchants"
          aria-current={isActive("/merchants") ? "page" : undefined}
        >
          <span className="mobile-nav-icon" aria-hidden="true">
            ✦
          </span>
          Merchants
        </Link>
        <Link
          href="/merchant"
          aria-current={isMerchantMode ? "page" : undefined}
        >
          <span className="mobile-nav-icon" aria-hidden="true">
            ▥
          </span>
          Portal
        </Link>
      </nav>

      {switchingTo && (
        <div className="banner info" role="status">
          <div className="shell">
            <span>
              Confirm the switch to <strong>{switchingTo.chain.name}</strong> in
              your wallet.
            </span>
          </div>
        </div>
      )}
      {switchError && !switchingTo && (
        <div className="banner" role="alert">
          <div className="shell">
            <span>{switchError}</span>
          </div>
        </div>
      )}
      {wrongNetwork && (
        <div className="banner" role="alert">
          <div className="shell">
            <span>
              Your wallet is on{" "}
              <strong>{chain?.name ?? `chain ${chainId}`}</strong>. Switch to{" "}
              <strong>
                {net.chain.name} ({net.chain.id})
              </strong>{" "}
              to transact.
            </span>
            <button
              type="button"
              className="btn warn small"
              onClick={() => select(net.key)}
            >
              Switch to {net.label}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
