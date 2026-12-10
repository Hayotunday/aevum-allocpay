"use client";

import {
  checkoutAbi,
  erc20Abi,
  treasuryFactoryAbi,
  TUSD8_ADDRESS,
} from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { useNetwork } from "@/lib/network";

/** Prefer the TreasuryFactory's token, then legacy Checkout token, then testnet tUSD8. */
export function useToken() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const checkoutAddress = net.checkout;
  const factoryAddress = net.factory;
  const fromFactory = useReadContract({
    address: factoryAddress,
    abi: treasuryFactoryAbi,
    functionName: "token",
    chainId: appChain.id,
    query: { enabled: Boolean(factoryAddress) },
  });
  const fromCheckout = useReadContract({
    address: checkoutAddress,
    abi: checkoutAbi,
    functionName: "token",
    chainId: appChain.id,
    query: { enabled: Boolean(checkoutAddress) },
  });
  const address: Address | undefined =
    fromFactory.data ??
    fromCheckout.data ??
    (net.key === "local" ? undefined : TUSD8_ADDRESS);
  const meta = useReadContracts({
    contracts: address
      ? [
          {
            address,
            abi: erc20Abi,
            functionName: "decimals",
            chainId: appChain.id,
          },
          {
            address,
            abi: erc20Abi,
            functionName: "symbol",
            chainId: appChain.id,
          },
        ]
      : [],
    query: { enabled: Boolean(address) },
  });
  const decimals = (meta.data?.[0]?.result as number | undefined) ?? 6;
  const symbol = (meta.data?.[1]?.result as string | undefined) ?? "tUSD8";
  return {
    address,
    decimals,
    symbol,
    isLoading:
      fromFactory.isLoading || fromCheckout.isLoading || meta.isLoading,
  };
}
