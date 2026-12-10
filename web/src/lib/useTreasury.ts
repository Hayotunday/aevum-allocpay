"use client";

import {
  erc20Abi,
  invoiceManagerAbi,
  treasuryAbi,
  treasuryFactoryAbi,
  TUSD8_ADDRESS,
} from "@aevum-kit/aevum";
import { zeroAddress, type Address } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { useNetwork } from "@/lib/network";

const EMPTY_LIST: never[] = [];

export function useTreasury() {
  const { net } = useNetwork();
  const { address, chainId, isConnected } = useAccount();
  const onNetwork = isConnected && chainId === net.chain.id;

  const factoryToken = useReadContract({
    address: net.factory,
    abi: treasuryFactoryAbi,
    functionName: "token",
    chainId: net.chain.id,
    query: { enabled: Boolean(net.factory) },
  });

  const factoryLocked = useReadContract({
    address: net.factory,
    abi: treasuryFactoryAbi,
    functionName: "invoiceManagerLocked",
    chainId: net.chain.id,
    query: { enabled: Boolean(net.factory) },
  });

  const userTreasury = useReadContract({
    address: net.factory,
    abi: treasuryFactoryAbi,
    functionName: "getTreasury",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(net.factory && address) },
  });

  const treasuryAddress: Address | undefined =
    userTreasury.data && userTreasury.data !== zeroAddress
      ? userTreasury.data
      : undefined;

  const tokenAddress: Address | undefined =
    factoryToken.data ?? (net.key === "local" ? undefined : TUSD8_ADDRESS);

  const walletBalance = useReadContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(tokenAddress && address) },
  });

  const totalBalance = useReadContract({
    address: treasuryAddress,
    abi: treasuryAbi,
    functionName: "totalBalance",
    chainId: net.chain.id,
    query: { enabled: Boolean(treasuryAddress) },
  });

  const totalAllocated = useReadContract({
    address: treasuryAddress,
    abi: treasuryAbi,
    functionName: "totalAllocated",
    chainId: net.chain.id,
    query: { enabled: Boolean(treasuryAddress) },
  });

  const unallocatedBalance = useReadContract({
    address: treasuryAddress,
    abi: treasuryAbi,
    functionName: "unallocatedBalance",
    chainId: net.chain.id,
    query: { enabled: Boolean(treasuryAddress) },
  });

  const vaults = useReadContract({
    address: treasuryAddress,
    abi: treasuryAbi,
    functionName: "getVaults",
    chainId: net.chain.id,
    query: { enabled: Boolean(treasuryAddress) },
  });

  const invoices = useReadContract({
    address: net.invoiceManager,
    abi: invoiceManagerAbi,
    functionName: "getTreasuryInvoices",
    args: treasuryAddress ? [treasuryAddress] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(net.invoiceManager && treasuryAddress) },
  });

  async function refresh() {
    await Promise.all([
      ...(net.factory ? [factoryToken.refetch(), factoryLocked.refetch()] : []),
      ...(net.factory && address ? [userTreasury.refetch()] : []),
      ...(tokenAddress && address ? [walletBalance.refetch()] : []),
      ...(treasuryAddress
        ? [
            totalBalance.refetch(),
            totalAllocated.refetch(),
            unallocatedBalance.refetch(),
            vaults.refetch(),
          ]
        : []),
      ...(net.invoiceManager && treasuryAddress ? [invoices.refetch()] : []),
    ]);
  }

  return {
    net,
    address,
    isConnected,
    onNetwork,
    factoryAddress: net.factory,
    invoiceManagerAddress: net.invoiceManager,
    factoryReady: Boolean(net.factory && factoryLocked.data === true),
    tokenAddress,
    treasuryAddress,
    walletBalance: walletBalance.data,
    totalBalance: totalBalance.data,
    totalAllocated: totalAllocated.data,
    unallocatedBalance: unallocatedBalance.data,
    vaults: vaults.data ?? EMPTY_LIST,
    invoices: invoices.data ?? EMPTY_LIST,
    isLoading:
      factoryToken.isLoading ||
      factoryLocked.isLoading ||
      userTreasury.isLoading ||
      walletBalance.isLoading ||
      totalBalance.isLoading ||
      totalAllocated.isLoading ||
      unallocatedBalance.isLoading ||
      vaults.isLoading,
    hasReadError:
      factoryToken.isError ||
      userTreasury.isError ||
      totalBalance.isError ||
      vaults.isError,
    refresh,
  };
}
