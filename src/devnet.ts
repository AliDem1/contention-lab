/**
 * Devnet connection, health checks, faucet top-ups, and transaction lookup.
 */

import { YaciProvider } from "@meshsdk/core";
import type { LabConfig } from "./config.js";

export interface DevnetContext {
  provider: YaciProvider;
  systemStart: string;
  slotLengthMs: number;
  epochLength: number;
  protocolMagic: number;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when both strings parse to the same instant (ISO 8601 variants tolerated). */
function sameInstant(a: string, b: string): boolean {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return !Number.isNaN(ta) && !Number.isNaN(tb) && ta === tb;
}

/**
 * Connects to a running Yaci devnet and resolves its clock.
 * Throws descriptive errors when the devnet is unreachable.
 */
export async function connectDevnet(cfg: LabConfig): Promise<DevnetContext> {
  const provider = new YaciProvider(cfg.storeUrl, cfg.adminUrl);

  // Suggestion for the Blockfrost-prefix variant, without double-appending
  // the suffix when the caller already passed it (reproduced locally, Dec 2026).
  const strippedStore = cfg.storeUrl.replace(/\/$/, "");
  const prefixHint = /\/blockfrost$/.test(strippedStore)
    ? strippedStore.slice(0, -"/blockfrost".length)
    : `${strippedStore}/blockfrost`;

  // Pre-probe with a plain fetch first: when the store is simply down, Mesh's
  // internal fallback reports a misleading "XMLHttpRequest is not defined"
  // that masks the real connection error (observed locally, Dec 2026).
  // A 404 here still means "reachable" — only a thrown error means down.
  try {
    await fetch(strippedStore, { signal: AbortSignal.timeout(5_000) });
  } catch (e) {
    throw new Error(
      `Cannot reach the Yaci Store API at ${cfg.storeUrl} — is the devnet running? ` +
        `(yaci-devkit up --enable-yaci-store). Connection error: ` +
        `${e instanceof Error ? e.message : String(e)}. ` +
        `If your Yaci Store version uses the Blockfrost prefix, try --store-url ${prefixHint}.`,
    );
  }

  // Health check — any read endpoint will do.
  try {
    await provider.fetchProtocolParameters();
  } catch (e) {
    throw new Error(
      `Cannot reach the Yaci Store API at ${cfg.storeUrl} — is the devnet running? (yaci-devkit up). ` +
        `If your Yaci Store version uses the Blockfrost prefix, try --store-url ${prefixHint}. ` +
        `Original error: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  let protocolMagic = 0;

  // getDevnetInfo: verified shape exposes protocolMagic (but NOT systemStart).
  try {
    const raw = await (provider as unknown as {
      getDevnetInfo?: () => Promise<Record<string, unknown>>;
    }).getDevnetInfo?.();
    if (raw) protocolMagic = Number(raw.protocolMagic ?? 0);
  } catch {
    // Not fatal — only used for reporting.
  }

  // systemStart: the shelley genesis is the authoritative source
  // (verified: getGenesisByEra("shelley").systemStart, ISO 8601).
  let resolved: string | undefined;
  try {
    const genesis = await (provider as unknown as {
      getGenesisByEra?: (era: string) => Promise<Record<string, unknown>>;
    }).getGenesisByEra?.("shelley");
    resolved = genesis?.systemStart as string | undefined;
  } catch {
    // Fall through to the config-provided value / descriptive error below.
  }

  // A user-provided --system-start that disagrees with the devnet genesis is a
  // silent-garbage trap: TXs get a misleading validity window yet can still be
  // accepted by the node (reproduced locally, Dec 2026). Refuse loudly.
  if (cfg.systemStart && resolved && !sameInstant(cfg.systemStart, resolved)) {
    throw new Error(
      `--system-start (${cfg.systemStart}) does not match the devnet genesis (${resolved}). ` +
        "The devnet genesis is authoritative; a wrong systemStart builds TXs with a misleading " +
        "validity window. Omit --system-start to auto-resolve.",
    );
  }

  const systemStart = cfg.systemStart ?? resolved;

  if (!systemStart) {
    throw new Error(
      "Could not resolve the devnet systemStart (tried getGenesisByEra('shelley')). " +
        "Pass --system-start <ISO8601> — see README: 'Finding systemStart'.",
    );
  }

  return {
    provider,
    systemStart,
    slotLengthMs: cfg.slotLengthMs,
    epochLength: cfg.epochLength,
    protocolMagic,
  };
}

/**
 * Polls `probe` every `intervalMs` until it returns a truthy value or the
 * deadline passes (returns null). All polling in this tool goes through here
 * so deadline arithmetic lives in exactly one place.
 */
export async function pollUntil<T>(
  probe: () => Promise<T | null>,
  timeoutMs: number,
  intervalMs = 1000,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(intervalMs);
  }
  return null;
}

/**
 * Funds an address via the devnet faucet and waits until the UTxO is indexed.
 * Assumes the faucet creates a single UTxO of the requested amount (verify §5.5).
 */
export async function topupAndWait(
  provider: YaciProvider,
  address: string,
  lovelace: bigint,
  timeoutMs = 60_000,
): Promise<void> {
  await provider.addressTopup(address, lovelace.toString());
  const funded = await pollUntil(
    async () => {
      const utxos = await provider.fetchAddressUTxOs(address);
      return utxos.some((u) => lovelaceOf(u) >= lovelace) ? true : null;
    },
    timeoutMs,
    500,
  );
  if (!funded) {
    throw new Error(`Timed out waiting for ${lovelace} lovelace top-up at ${address}`);
  }
}

/**
 * topupAndWait with retries: the devnet faucet spends its own UTxO, so
 * concurrent top-ups can fail transiently ("Topup failed", HTTP 500).
 */
export async function topupWithRetry(
  provider: YaciProvider,
  address: string,
  lovelace: bigint,
  attempts = 3,
): Promise<void> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await topupAndWait(provider, address, lovelace);
      return;
    } catch (e) {
      lastError = e;
      await sleep(1500 * (i + 1));
    }
  }
  throw new Error(faucetFailureMessage(lastError, attempts));
}

/**
 * User-facing message when faucet top-ups keep failing. Exported for tests.
 * The raw provider error (often a 400-char JSON blob) is truncated so the
 * actionable part — attempt count, likely cause, reset command — leads.
 */
export function faucetFailureMessage(lastError: unknown, attempts: number): string {
  const base = lastError instanceof Error ? lastError.message : String(lastError);
  return (
    `Faucet top-up failed after ${attempts} attempt(s): ${base.slice(0, 200)}. ` +
    "Usually a depleted faucet pool on a long-lived devnet (or transient contention, retried). " +
    "Restart the devnet to reset the faucet: yaci-devkit up --overwrite."
  );
}

/** Lovelace quantity of a Mesh UTxO (defensive about unit naming). */
export function lovelaceOf(utxo: unknown): bigint {
  const u = utxo as { output?: { amount?: Array<{ unit: string; quantity: string }> } };
  const entry = u?.output?.amount?.find((a) => a.unit === "lovelace" || a.unit === "");
  return entry ? BigInt(entry.quantity) : 0n;
}

/** Human-readable "txHash#index" reference for a UTxO (defensive about field names, verify §5.6). */
export function utxoRef(utxo: unknown): string {
  const u = utxo as { input?: Record<string, unknown> };
  const txHash = (u?.input?.txHash as string) ?? "?";
  const index = (u?.input?.index as number) ?? (u?.input?.outputIndex as number) ?? "?";
  return `${txHash}#${index}`;
}

/**
 * Candidate Blockfrost-style bases for raw tx lookups. Yaci Store versions differ on
 * the BF prefix: v3 docs say `/api/v1/blockfrost`, DevKit tutorials use `/api/v1`.
 */
function bfBases(storeUrl: string): string[] {
  const base = storeUrl.replace(/\/+$/, "");
  const bases = [base];
  if (/\/api\/v\d+$/.test(base)) bases.push(`${base}/blockfrost`);
  return bases;
}

/**
 * Looks up an on-chain transaction via the Blockfrost-compatible API.
 * Returns null when the endpoint is unavailable or the tx is not (yet) indexed —
 * callers must treat null as "unknown", not "failed".
 */
export async function fetchTxDetails(
  storeUrl: string,
  hash: string,
): Promise<{ block?: number; blockIndex?: number } | null> {
  for (const base of bfBases(storeUrl)) {
    try {
      const res = await fetch(`${base}/txs/${hash}`);
      if (!res.ok) continue;
      const tx = (await res.json()) as Record<string, unknown>;
      return {
        block: typeof tx.block === "number" ? tx.block : undefined,
        blockIndex: typeof tx.block_index === "number" ? tx.block_index : undefined,
      };
    } catch {
      // Try the next candidate base.
    }
  }
  return null;
}
