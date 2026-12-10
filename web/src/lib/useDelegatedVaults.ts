"use client";

import { treasuryAbi, treasuryFactoryAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useAccount, usePublicClient } from "wagmi";
import { useNetwork } from "@/lib/network";

export interface DelegatedVault {
  treasury: `0x${string}`;
  vaultId: bigint;
  vaultName: string;
  vaultBalance: bigint;
  vaultActive: boolean;
  vaultExpiresAt: bigint;
  maxPerTransaction: bigint;
  periodLimit: bigint;
  periodDuration: bigint;
  maxTotalSpend: bigint;
  totalSpent: bigint;
  validUntil: bigint;
  status: "Ready" | "Revoked" | "Expired" | "Allowance used" | "Vault paused" | "Vault expired" | "Vault empty";
}

const TREASURIES_PER_BATCH = 10n;
const FACTORY_PAGE_SIZE = 50n;

export function useDelegatedVaults() {
  const { net } = useNetwork();
  const { address, isConnected, chainId } = useAccount();
  const client = usePublicClient({ chainId: net.chain.id });
  const onNetwork = isConnected && chainId === net.chain.id;

  const query = useQuery({
    queryKey: ["wallet-delegated-vaults", net.chain.id, net.factory, address?.toLowerCase()],
    enabled: Boolean(client && net.factory && address && onNetwork),
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async (): Promise<DelegatedVault[]> => {
      if (!client || !net.factory || !address) return [];

      const treasuryCount = await client.readContract({
        address: net.factory,
        abi: treasuryFactoryAbi,
        functionName: "treasuryCount",
      });
      const treasuryAddresses: `0x${string}`[] = [];
      for (let offset = 0n; offset < treasuryCount; offset += FACTORY_PAGE_SIZE) {
        const page = await client.readContract({
          address: net.factory,
          abi: treasuryFactoryAbi,
          functionName: "getTreasuries",
          args: [offset, FACTORY_PAGE_SIZE],
        });
        treasuryAddresses.push(...page);
      }

      const now = BigInt(Math.floor(Date.now() / 1000));
      const grants: DelegatedVault[] = [];
      for (let offset = 0; offset < treasuryAddresses.length; offset += Number(TREASURIES_PER_BATCH)) {
        const treasuryBatch = treasuryAddresses.slice(offset, offset + Number(TREASURIES_PER_BATCH));
        const batchResults = await Promise.all(
          treasuryBatch.map(async (treasury) => {
            const vaults = await client.readContract({
              address: treasury,
              abi: treasuryAbi,
              functionName: "getVaults",
            });
            return Promise.all(
              vaults.map(async (vault) => {
                const permission = await client.readContract({
                  address: treasury,
                  abi: treasuryAbi,
                  functionName: "getDelegatePermission",
                  args: [vault.id, address],
                });
                if (permission.maxTotalSpend === 0n) return null;

                const remaining = permission.maxTotalSpend - permission.totalSpent;
                let status: DelegatedVault["status"] = "Ready";
                if (!permission.active) status = "Revoked";
                else if (permission.validUntil !== 0n && now >= permission.validUntil) status = "Expired";
                else if (!vault.active) status = "Vault paused";
                else if (vault.expiresAt !== 0n && now >= vault.expiresAt) status = "Vault expired";
                else if (remaining <= 0n) status = "Allowance used";
                else if (vault.balance === 0n) status = "Vault empty";

                return {
                  treasury,
                  vaultId: vault.id,
                  vaultName: vault.name,
                  vaultBalance: vault.balance,
                  vaultActive: vault.active,
                  vaultExpiresAt: vault.expiresAt,
                  maxPerTransaction: vault.maxPerTransaction,
                  periodLimit: vault.periodLimit,
                  periodDuration: vault.periodDuration,
                  maxTotalSpend: permission.maxTotalSpend,
                  totalSpent: permission.totalSpent,
                  validUntil: permission.validUntil,
                  status,
                } satisfies DelegatedVault;
              }),
            );
          }),
        );
        for (const result of batchResults) {
          for (const grant of result) if (grant) grants.push(grant);
        }
      }
      return grants;
    },
  });

  return {
    grants: query.data ?? [],
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refresh: query.refetch,
  };
}
