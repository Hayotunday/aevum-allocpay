"use client";

import { merchantRegistryAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { getAddress, type Address, type Hex } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import {
  loadSharedMerchantProfiles,
  loadVerifiedMerchantProfile,
  type MerchantProfileMetadata,
} from "@/lib/metadata";
import { useNetwork } from "@/lib/network";

export interface DirectoryMerchant {
  owner: Address;
  payoutAddress: Address;
  metadataHash: Hex;
  registeredAt: bigint;
  reviewedAt: bigint;
  /** 0 = NONE, 1 = PENDING, 2 = APPROVED, 3 = REJECTED */
  approvalStatus: number;
  active: boolean;
  profile: MerchantProfileMetadata | null;
}

const PAGE_SIZE = 50n;
const EMPTY_MERCHANTS: DirectoryMerchant[] = [];

export function useMerchantDirectory() {
  const { net } = useNetwork();
  const { address: walletAddress, isConnected, chainId } = useAccount();
  const client = usePublicClient({ chainId: net.chain.id });

  const adminQuery = useReadContract({
    address: net.merchantRegistry,
    abi: merchantRegistryAbi,
    functionName: "admin",
    chainId: net.chain.id,
    query: { enabled: Boolean(net.merchantRegistry) },
  });
  const pendingOwnerQuery = useReadContract({
    address: net.merchantRegistry,
    abi: merchantRegistryAbi,
    functionName: "pendingOwner",
    chainId: net.chain.id,
    query: { enabled: Boolean(net.merchantRegistry) },
  });

  const query = useQuery({
    queryKey: ["treasury-merchants", net.chain.id, net.merchantRegistry],
    enabled: Boolean(client && net.merchantRegistry),
    queryFn: async (): Promise<DirectoryMerchant[]> => {
      if (!client || !net.merchantRegistry) return [];
      const count = await client.readContract({
        address: net.merchantRegistry,
        abi: merchantRegistryAbi,
        functionName: "merchantCount",
      });
      const result: DirectoryMerchant[] = [];
      for (let offset = 0n; offset < count; offset += PAGE_SIZE) {
        const page = await client.readContract({
          address: net.merchantRegistry,
          abi: merchantRegistryAbi,
          functionName: "getMerchants",
          args: [offset, PAGE_SIZE],
        });
        for (const m of page) {
          result.push({
            owner: getAddress(m.owner),
            payoutAddress: getAddress(m.payoutAddress),
            metadataHash: m.metadataHash,
            registeredAt: m.registeredAt,
            reviewedAt: m.reviewedAt,
            approvalStatus: Number(m.approvalStatus),
            active: m.active,
            profile: loadVerifiedMerchantProfile(m.metadataHash),
          });
        }
      }
      const sharedProfiles = await loadSharedMerchantProfiles(
        net.chain.id,
        result.map((merchant) => merchant.metadataHash),
      );
      return result.map((merchant) => ({
        ...merchant,
        profile:
          sharedProfiles.get(merchant.metadataHash.toLowerCase()) ??
          loadVerifiedMerchantProfile(merchant.metadataHash),
      }));
    },
  });

  const adminAddress = adminQuery.data ? getAddress(adminQuery.data) : undefined;
  const pendingOwnerAddress = pendingOwnerQuery.data &&
      pendingOwnerQuery.data.toLowerCase() !== "0x0000000000000000000000000000000000000000"
    ? getAddress(pendingOwnerQuery.data)
    : undefined;
  const isAdmin = Boolean(
    isConnected &&
      chainId === net.chain.id &&
      walletAddress &&
      adminAddress &&
      walletAddress.toLowerCase() === adminAddress.toLowerCase(),
  );

  const allMerchants = query.data ?? EMPTY_MERCHANTS;
  const approvedMerchants = useMemo(
    () => allMerchants.filter((m) => m.approvalStatus === 2),
    [allMerchants],
  );
  const pendingMerchants = useMemo(
    () => allMerchants.filter((m) => m.approvalStatus === 1),
    [allMerchants],
  );
  const rejectedMerchants = useMemo(
    () => allMerchants.filter((m) => m.approvalStatus === 3),
    [allMerchants],
  );
  const activeMerchants = useMemo(
    () => allMerchants.filter((m) => m.approvalStatus === 2 && m.active),
    [allMerchants],
  );
  const myMerchant = useMemo(
    () =>
      walletAddress
        ? allMerchants.find(
            (m) => m.owner.toLowerCase() === walletAddress.toLowerCase(),
          )
        : undefined,
    [allMerchants, walletAddress],
  );

  return {
    address: net.merchantRegistry,
    net,
    walletAddress,
    adminAddress,
    pendingOwnerAddress,
    isPendingAdmin: Boolean(
      isConnected && chainId === net.chain.id && walletAddress && pendingOwnerAddress &&
      walletAddress.toLowerCase() === pendingOwnerAddress.toLowerCase()
    ),
    isAdmin,
    isAdminLoading: adminQuery.isLoading,
    allMerchants,
    approvedMerchants,
    pendingMerchants,
    rejectedMerchants,
    activeMerchants,
    myMerchant,
    count: activeMerchants.length,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refresh: async () => {
      await Promise.all([query.refetch(), adminQuery.refetch(), pendingOwnerQuery.refetch()]);
    },
  };
}
