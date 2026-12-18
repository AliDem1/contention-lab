/**
 * Experiment configuration: defaults, parsing, validation.
 * All monetary values are decimal strings (lovelace) to avoid Number precision loss.
 */

export interface LabConfig {
  /** Yaci Store (Blockfrost-compatible) API base URL */
  storeUrl: string;
  /** Yaci DevKit admin API URL (needed for faucet top-ups) */
  adminUrl: string;
  /** Devnet genesis systemStart (ISO 8601). Resolved from the devnet when omitted. */
  systemStart?: string;
  /** Devnet slot length in ms — must match the running devnet */
  slotLengthMs: number;
  /** Devnet epoch length in slots — must match the running devnet */
  epochLength: number;
  /** Number of concurrent transaction builders ("racing users") */
  racers: number;
  /** Number of contested target UTxOs */
  targets: number;
  /** Lovelace per target UTxO */
  targetValue: string;
  /** Fraction (0..1) of target value paid to each racer's marker output */
  outputShare: number;
  /** Extra lovelace burned as fee overpayment (CIP-0183 preview experiments) */
  feeExtra: string;
  /** Max random stagger (ms) applied before each submission; 0 = simultaneous burst */
  jitterMs: number;
  /** How long (ms) to wait for accepted transactions to be included or dropped */
  settleTimeoutMs: number;
  /** Extra grace window (ms) to re-probe txs absent at settle end:
   *  distinguishes queued-but-slow from silently dropped (feature #5) */
  graceMs: number;
  /** Repeat the whole experiment N times */
  runs: number;
  /** Output directory for JSON/Markdown reports */
  outDir: string;
  /** Aiken blueprint (plutus.json) path for script-race mode */
  fixturePath: string;
  /** Lovelace per racer wallet in script-race mode (fees + collateral) */
  racerFunding: string;
}

export const DEFAULT_CONFIG: LabConfig = {
  storeUrl: "http://localhost:8080/api/v1",
  adminUrl: "http://localhost:10000",
  slotLengthMs: 1000,
  epochLength: 500,
  racers: 10,
  targets: 1,
  targetValue: "100000000", // 100 ADA
  outputShare: 0.5,
  feeExtra: "0",
  jitterMs: 0,
  settleTimeoutMs: 60_000,
  graceMs: 3_000,
  runs: 1,
  outDir: "reports",
  fixturePath: "contracts/claim-box/plutus.json",
  racerFunding: "50000000", // 50 ADA per racer (fees + collateral)
};

/** Parse a decimal string to bigint; null when invalid. */
export function parseBig(s: string): bigint | null {
  return /^\d+$/.test(s.trim()) ? BigInt(s.trim()) : null;
}

/** Returns human-readable errors; empty array means the config is valid. */
export function validateConfig(cfg: LabConfig): string[] {
  const errors: string[] = [];
  if (!/^https?:\/\//.test(cfg.storeUrl)) errors.push("--store-url must be an http(s) URL");
  if (!/^https?:\/\//.test(cfg.adminUrl)) errors.push("--admin-url must be an http(s) URL");
  if (!Number.isInteger(cfg.racers) || cfg.racers < 2) errors.push("--racers must be an integer >= 2");
  if (!Number.isInteger(cfg.targets) || cfg.targets < 1) errors.push("--targets must be an integer >= 1");
  if (!Number.isInteger(cfg.slotLengthMs) || cfg.slotLengthMs <= 0) errors.push("--slot-length must be a positive integer (ms)");
  if (!Number.isInteger(cfg.epochLength) || cfg.epochLength <= 0) errors.push("--epoch-length must be a positive integer");
  if (!Number.isInteger(cfg.runs) || cfg.runs < 1) errors.push("--runs must be an integer >= 1");
  if (!Number.isFinite(cfg.jitterMs) || cfg.jitterMs < 0) errors.push("--jitter-ms must be >= 0");
  if (!Number.isFinite(cfg.settleTimeoutMs) || cfg.settleTimeoutMs < 1000) errors.push("--settle-timeout must be >= 1000 ms");
  if (!(cfg.outputShare > 0 && cfg.outputShare < 1)) errors.push("--output-share must be in (0, 1)");

  const targetValue = parseBig(cfg.targetValue);
  if (targetValue === null) errors.push("--target-value must be a decimal integer (lovelace)");
  const feeExtra = parseBig(cfg.feeExtra);
  if (feeExtra === null) errors.push("--fee-extra must be a decimal integer (lovelace)");

  const racerFunding = parseBig(cfg.racerFunding);
  if (racerFunding === null) errors.push("--racer-funding must be a decimal integer (lovelace)");
  else if (racerFunding < 10_000_000n) errors.push("--racer-funding must be >= 10 ADA");

  if (targetValue !== null && targetValue < 5_000_000n) {
    errors.push("--target-value must be >= 5 ADA (5000000 lovelace) to leave room for fee + change");
  }
  if (targetValue !== null && feeExtra !== null) {
    const sharePart = (targetValue * BigInt(Math.round(cfg.outputShare * 1000))) / 1000n;
    if (sharePart - feeExtra < 1_500_000n) {
      errors.push("--fee-extra leaves too little for the marker output (need > ~1.5 ADA remaining)");
    }
  }
  return errors;
}
