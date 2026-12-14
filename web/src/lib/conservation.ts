export const STROOPS_PER_XLM = 10_000_000n;

export interface VaultAccountingTotals {
  totalDeposited: bigint;
  totalTenantBalance: bigint;
  totalEscrowed: bigint;
  totalSettled: bigint;
  totalWithdrawn: bigint;
}

export type ConservationStatus = "PASS" | "SURPLUS_OK" | "DRIFT_ALERT" | "UNVERIFIED";

export interface ConservationResult {
  status: ConservationStatus;
  accountingDrift: bigint;
  solvencySurplus: bigint;
  liabilities: bigint;
  accountedTotal: bigint;
  badgeText: string;
  detailText: string;
}

export function evaluateConservation(
  totals: VaultAccountingTotals | null,
  sacBalanceStroops: bigint | null
): ConservationResult {
  if (!totals || sacBalanceStroops === null) {
    return {
      status: "UNVERIFIED",
      accountingDrift: 0n,
      solvencySurplus: 0n,
      liabilities: 0n,
      accountedTotal: 0n,
      badgeText: "Conservation UNVERIFIED",
      detailText: "Awaiting live vault config and XLM SAC balance readback from Testnet RPC.",
    };
  }

  const accountedTotal =
    totals.totalTenantBalance +
    totals.totalEscrowed +
    totals.totalSettled +
    totals.totalWithdrawn;

  const accountingDrift = totals.totalDeposited - accountedTotal;
  const liabilities = totals.totalTenantBalance + totals.totalEscrowed;
  const solvencySurplus = sacBalanceStroops - liabilities;

  if (accountingDrift === 0n && solvencySurplus === 0n) {
    return {
      status: "PASS",
      accountingDrift,
      solvencySurplus,
      liabilities,
      accountedTotal,
      badgeText: "Conservation PASS: 0 stroop drift",
      detailText: `SAC balance (${formatXlm(sacBalanceStroops)} XLM) matches tenant + escrow liabilities exactly.`,
    };
  }

  if (accountingDrift === 0n && solvencySurplus > 0n) {
    return {
      status: "SURPLUS_OK",
      accountingDrift,
      solvencySurplus,
      liabilities,
      accountedTotal,
      badgeText: "Conservation PASS: 0 accounting drift",
      detailText: `Solvent with +${formatXlm(solvencySurplus, 7)} XLM unattributed direct SAC surplus.`,
    };
  }

  return {
    status: "DRIFT_ALERT",
    accountingDrift,
    solvencySurplus,
    liabilities,
    accountedTotal,
    badgeText: "Conservation ALERT: invariant mismatch",
    detailText: `Accounting drift: ${accountingDrift.toString()} stroops; solvency delta: ${solvencySurplus.toString()} stroops.`,
  };
}

export function formatXlm(stroops: bigint, fractionDigits = 2): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const frac = abs % STROOPS_PER_XLM;
  const fracStr = frac.toString().padStart(7, "0").slice(0, Math.min(7, Math.max(0, fractionDigits)));
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = negative ? "-" : "";
  return fractionDigits > 0 ? `${sign}${wholeFormatted}.${fracStr}` : `${sign}${wholeFormatted}`;
}

export function parseXlmToStroops(input: string): bigint | null {
  const trimmed = input.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(trimmed)) {
    return null;
  }
  const [wholePart, fracPart = ""] = trimmed.split(".");
  const paddedFrac = fracPart.padEnd(7, "0");
  const stroops = BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac);
  return stroops > 0n ? stroops : null;
}
