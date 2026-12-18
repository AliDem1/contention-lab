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

/**
 * Connects to a running Yaci devnet and resolves its clock.
 * Throws descriptive errors when the devnet is unreachable.
 */
export async function connectDevnet(cfg: LabConfig): Promise<DevnetContext> {
  const provider = new YaciProvider(cfg.storeUrl, cfg.adminUrl);

  // Health check — any read endpoint will do.
  try {
    await provider.fetchProtocolParameters();
  } catch (e) {
    throw new Error(
      `Cannot reach the Yaci Store API at ${cfg.storeUrl} — is the devnet running? (yaci-devkit up). ` +
        `If your Yaci Store version uses the Blockfrost prefix, try --store-url ${cfg.storeUrl.replace(/\/$/, "")}/blockfrost. ` +
        `Original error: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  let protocolMagic = 0;
  let systemStart = cfg.systemStart;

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
  if (!systemStart) {
    try {
      const genesis = await (provider as unknown as {
        getGenesisByEra?: (era: string) => Promise<Record<string, unknown>>;
      }).getGenesisByEra?.("shelley");
      systemStart = genesis?.systemStart as string | undefined;
    } catch {
      // Fall through to the descriptive error below.
    }
  }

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
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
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
