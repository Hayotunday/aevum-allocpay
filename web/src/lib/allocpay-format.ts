import { parseUnits } from "viem";

export function formatTokenAmount(
  amount: bigint | undefined,
  decimals = 6,
): string {
  if (amount === undefined) return "—";
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale)
    .toString()
    .padStart(decimals, "0")
    .slice(0, 2);
  return `${whole.toLocaleString("en-US")}.${fraction}`;
}

export function parseOptionalAmount(value: string, decimals = 6): bigint {
  const trimmed = value.trim();
  return trimmed ? parseUnits(trimmed, decimals) : 0n;
}
