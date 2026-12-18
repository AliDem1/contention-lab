/**
 * Experiment engine: setup → build/sign barrier → submit burst → settle tracking.
 *
 * Modes:
 *   race — R racers share the funder's key and contend for M target UTxOs
 *          (reproduces double-submit / concurrent-builder races).
 *   load — R independent funded wallets each spend their own UTxOs
 *          (contention-free throughput baseline).
 */

import {
  TxBuilder,
  customNetwork,
  output,
  type YaciProvider,
  type MeshWallet,
  type UTxO,
} from "@meshsdk/core";
import type { LabConfig } from "./config.js";
import { parseBig } from "./config.js";
import {
  fetchTxDetails,
  lovelaceOf,
  pollUntil,
  sleep,
  topupWithRetry,
  utxoRef,
  type DevnetContext,
} from "./devnet.js";
import { newMarkerAddress, newTestWallet, walletFromMnemonic } from "./wallets.js";

export type Outcome = "accepted" | "rejected" | "build-error";

export interface Inclusion {
  status: "included" | "not-included" | "n/a";
  block?: number;
  /** Detection time after submission (approximate by design). */
  latencyMs?: number;
  /** true when the tx was absent for the whole settle window but landed in a
   *  later grace re-check (queued-but-slow, not dropped). Feature #5. */
  late?: boolean;
}

export interface Attempt {
  racer: number;
  /** Index of the contested UTxO (-1 in load mode). */
  target: number;
  buildMs: number;
  signMs: number;
  submitMs: number;
  outcome: Outcome;
  /** Classified rejection reason (see classifyError). */
  reason?: string;
  rawError?: string;
  txHash?: string;
  /** The contested input this racer targeted, for reporting. */
  txRef?: string;
  inclusion: Inclusion;
}

export interface Experiment {
  mode: "race" | "load" | "script-race" | "batch";
  startedAt: string;
  durationMs: number;
  /** Wall time of the measured phase (submit burst → settle end), excluding setup. */
  submitWindowMs: number;
  config: LabConfig;
  devnet: { systemStart: string; slotLengthMs: number; epochLength: number; protocolMagic: number };
  attempts: Attempt[];
}

/** Opaque view of a Mesh BuiltTransaction (verify §5.4). */
interface MeshBuilt {
  sign: (opts?: unknown) => Promise<unknown>;
  submit: () => Promise<unknown>;
  txHash?: string;
}

interface PreparedRacer {
  racer: number;
  target: number;
  txRef: string;
  built: MeshBuilt;
  buildMs: number;
  signMs: number;
}

/** Safety margin above min-UTxO for ADA-only outputs. */
const MIN_MARKER_LOVELACE = 1_500_000n;

/**
 * Rich error description: message + Mesh code + cause chain + details.
 * Mesh 2.x raises TxError where "the node's reason is in the error's message
 * and cause" (meshjs.dev/apis/txbuilder/errors) — a REJECTED submit error
 * carries the provider's error (with the ledger's reason) as `cause`.
 */
export function errorDetail(e: unknown, depth = 0): string {
  if (e instanceof Error) {
    if (depth > 3) return "...";
    const rec = e as Error & { code?: string; details?: unknown };
    let s = rec.message;
    if (typeof rec.code === "string" && rec.code) s += ` [code: ${rec.code}]`;
    if (rec.cause !== undefined) s += ` | cause: ${errorDetail(rec.cause, depth + 1)}`;
    if (rec.details !== undefined) {
      try {
        s += ` | details: ${JSON.stringify(rec.details).slice(0, 200)}`;
      } catch {
        // circular or non-serializable — skip
      }
    }
    // 800 (not 500): the decisive token in Yaci's conflict rejections —
    // "Mempool admission failed (CONFLICT)" — sits ~char 470 after the Mesh
    // message + cause-chain prefix; a wider cap keeps classification stable
    // across Mesh wording tweaks (verified against a live repro, Dec 2026).
    return s.slice(0, 800);
  }
  if (e === null || e === undefined) return String(e);
  try {
    return JSON.stringify(e).slice(0, 300);
  } catch {
    return String(e).slice(0, 300);
  }
}

/**
 * Classifies a submission error into known ledger/mempool rejection names.
 * Patterns run over the full error detail (message + code + cause chain);
 * verified against live Yaci payloads (runs #9/#10).
 */
export function classifyError(e: unknown): string {
  const s = errorDetail(e);
  const patterns: Array<[RegExp, string]> = [
    [/bad\s*inputs?\s*utxo/i, "BadInputsUTxO"],
    // Yaci/node phrase spent-input rejections as: "All inputs are spent.
    // Transaction has probably already been included" (verified live, run #9).
    [/all\s+inputs\s+are\s+spent/i, "BadInputsUTxO"],
    [/inputs?\s+(are|is)\s+already\s+spent|already\s+been\s+included/i, "BadInputsUTxO"],
    [/outsidevalidityinterval/i, "OutsideValidityIntervalUTxO"],
    [/value\s*not\s*conserved/i, "ValueNotConservedUTxO"],
    [/fee\s*too\s*small/i, "FeeTooSmallUTxO"],
    [/collateral/i, "CollateralIssue"],
    [/script\s*failure|scriptfailure/i, "ScriptFailure"],
    // Yaci Store surfaces input-conflict rejections explicitly:
    // "Mempool admission failed (CONFLICT): regular input ..." (observed on a
    // local devnet, Dec 2026). That is the mempool's Conflict rejection — the
    // contested input was already claimed by a competing tx — not a capacity
    // limit; label it distinctly so reports don't misattribute the cause.
    [/\(conflict\)|mempool\s+conflict/i, "MempoolConflict"],
    [/mempool|congestion|capacity|too\s*many/i, "MempoolCapacity"],
    // Mesh 2.x REJECTED: the ledger refused and the message carries no reason —
    // the inference pass refines these from experiment data.
    [/\[code:\s*rejected\]|ledger refused the transaction/i, "LedgerRejected"],
  ];
  for (const [re, name] of patterns) if (re.test(s)) return name;
  return "other";
}

export async function runExperiment(
  mode: "race" | "load",
  cfg: LabConfig,
  dev: DevnetContext,
): Promise<Experiment> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const provider = dev.provider;
  const targetValue = parseBig(cfg.targetValue) ?? 100_000_000n;
  const feeExtra = parseBig(cfg.feeExtra) ?? 0n;
  const sharePart = (targetValue * BigInt(Math.round(cfg.outputShare * 1000))) / 1000n;
  const markerValue = sharePart - feeExtra;
  if (markerValue < MIN_MARKER_LOVELACE) {
    throw new Error(`Marker output (${markerValue} lovelace) is below the safe minimum`);
  }

  const network = customNetwork({
    systemStart: dev.systemStart,
    slotLengthMs: dev.slotLengthMs,
    epochLength: dev.epochLength,
  });
  const newBuilder = () => new TxBuilder({ network, provider });

  // --- Funder ("vault") wallet: owns the target UTxOs.
  const funder = await newTestWallet(provider);
  await topupWithRetry(provider, funder.address, targetValue * BigInt(cfg.targets) + 20_000_000n);

  // --- Create the target UTxOs at the vault address.
  const setupTx = await newBuilder().build(
    Array.from({ length: cfg.targets }, () =>
      output({ address: funder.address, value: { lovelace: targetValue } }),
    ),
    { payer: funder.wallet },
  );
  await setupTx.sign({ signers: funder.wallet });
  await setupTx.submit();

  // --- Wait for the on-chain effect: `targets` UTxOs of exactly `targetValue`
  // at the vault address. Verifying the effect (not the tx hash) keeps setup
  // independent of /txs/{hash} availability.
  const targetsUtxos = await waitForValueUtxos(
    provider,
    funder.address,
    targetValue,
    cfg.targets,
    SETUP_EFFECT_TIMEOUT_MS,
  );

  // --- Marker addresses (unique per racer, receive-only).
  const markers: string[] = [];
  for (let i = 0; i < cfg.racers; i++) markers.push(await newMarkerAddress(provider));

  // --- Racer wallets.
  const racers: MeshWallet[] = [];
  if (mode === "race") {
    // Clone the funder key: every racer can validly sign spends of vault
    // inputs, while each keeps its own instance and (stale) UTxO reads.
    for (let i = 0; i < cfg.racers; i++) {
      const tw = await walletFromMnemonic(provider, funder.mnemonic);
      racers.push(tw.wallet);
    }
  } else {
    // Load mode: independent wallets, each funded and spending its own UTxOs.
    // Top-ups are serialized: parallel faucet calls race on the faucet's own
    // UTxO and fail transiently with "Topup failed" (verified live, run #9).
    const fresh = await Promise.all(Array.from({ length: cfg.racers }, () => newTestWallet(provider)));
    for (const tw of fresh) {
      await topupWithRetry(provider, tw.address, targetValue);
    }
    racers.push(...fresh.map((tw) => tw.wallet));
  }

  // --- BUILD + SIGN phase (parallel; barrier — nothing is submitted yet).
  const attempts: Attempt[] = [];
  const prepared: PreparedRacer[] = [];

  await Promise.all(
    Array.from({ length: cfg.racers }, async (_, i) => {
      const targetIdx = mode === "race" ? i % cfg.targets : -1;
      const tBuild = performance.now();
      try {
        const builder = newBuilder();
        let built: MeshBuilt;
        let txRef = "-";
        if (mode === "race") {
          // Force the contested input: the payer only sees the target UTxO.
          const targetUtxo = targetsUtxos[targetIdx];
          txRef = utxoRef(targetUtxo);
          built = (await builder.build(
            [output({ address: markers[i], value: { lovelace: markerValue } })],
            { payer: { changeAddress: funder.address, utxos: [targetUtxo] } },
          )) as unknown as MeshBuilt;
        } else {
          built = (await builder.build(
            [output({ address: markers[i], value: { lovelace: 2_000_000n } })],
            { payer: racers[i] },
          )) as unknown as MeshBuilt;
        }
        const buildMs = performance.now() - tBuild;
        const tSign = performance.now();
        await built.sign({ signers: racers[i] });
        const signMs = performance.now() - tSign;
        prepared.push({ racer: i, target: targetIdx, txRef, built, buildMs, signMs });
      } catch (e) {
        attempts.push({
          racer: i,
          target: targetIdx,
          buildMs: 0,
          signMs: 0,
          submitMs: 0,
          outcome: "build-error",
          rawError: errorDetail(e),
          inclusion: { status: "n/a" },
        });
      }
    }),
  );

  if (prepared.length === 0) {
    throw new Error(`No racer transaction could be built (first error: ${attempts[0]?.rawError ?? "?"})`);
  }

  // --- SUBMIT phase: barrier released; simultaneous burst (optional jitter).
  const burstStart = Date.now();
  const submitResults = await Promise.all(
    prepared.map(async (p) => {
      if (cfg.jitterMs > 0) await sleep(Math.random() * cfg.jitterMs);
      const t = performance.now();
      try {
        await p.built.submit();
        return { p, ok: true as const, submitMs: performance.now() - t, hash: p.built.txHash };
      } catch (e) {
        return { p, ok: false as const, submitMs: performance.now() - t, error: e };
      }
    }),
  );

  // --- SETTLE phase: track inclusion of accepted txs (parallel).
  const settled = await Promise.all(
    submitResults.map(async (r): Promise<Attempt> => {
      const base = {
        racer: r.p.racer,
        target: r.p.target,
        buildMs: r.p.buildMs,
        signMs: r.p.signMs,
        submitMs: r.submitMs,
        txRef: r.p.txRef,
      };
      if (!r.ok) {
        return {
          ...base,
          outcome: "rejected",
          reason: classifyError(r.error),
          rawError: errorDetail(r.error),
          inclusion: { status: "n/a" },
        };
      }
      if (!r.hash) {
        // submit() resolved but no hash surfaced — treat as accepted, untracked.
        return { ...base, outcome: "accepted", inclusion: { status: "n/a" }, rawError: "txHash unavailable after submit" };
      }
      const inclusion = await waitInclusion(provider, cfg.storeUrl, r.hash, cfg.settleTimeoutMs);
      // Grace re-check (feature #5): a tx accepted but absent for the whole
      // settle window may still land in the next block. Without this probe,
      // late inclusions and silent drops are indistinguishable.
      let finalInclusion = inclusion;
      if (inclusion.status === "not-included") {
        const landed = await pollUntil(
          async () => (await fetchTxDetails(cfg.storeUrl, r.hash as string)) !== null,
          cfg.graceMs,
          500,
        );
        if (landed) {
          const details = await fetchTxDetails(cfg.storeUrl, r.hash as string);
          finalInclusion = { status: "included", block: details?.block, latencyMs: inclusion.latencyMs, late: true };
        }
      }
      return { ...base, outcome: "accepted", txHash: r.hash, inclusion: finalInclusion };
    }),
  );

  attempts.push(...settled);
  inferRaceLosses(attempts);

  const submitWindowMs = Date.now() - burstStart;

  return {
    mode,
    startedAt,
    durationMs: Date.now() - t0,
    submitWindowMs,
    config: cfg,
    devnet: {
      systemStart: dev.systemStart,
      slotLengthMs: dev.slotLengthMs,
      epochLength: dev.epochLength,
      protocolMagic: dev.protocolMagic,
    },
    attempts,
  };
}

/**
 * Infer race losses from experiment data: a rejected tx whose contested input
 * was consumed by an accepted+included winner lost the race. Used when the
 * provider hides the ledger's reason (Mesh REJECTED carries no node reason in
 * its message — verified live, runs #10–#11).
 */
export function inferRaceLosses(attempts: Attempt[]): void {
  const wonRefs = new Set(
    attempts
      .filter((a) => a.outcome === "accepted" && a.inclusion.status === "included")
      .map((a) => a.txRef)
      .filter((r): r is string => Boolean(r) && r !== "-"),
  );
  for (const a of attempts) {
    if (
      a.outcome === "rejected" &&
      (a.reason === "other" || a.reason === "LedgerRejected") &&
      a.txRef !== undefined &&
      a.txRef !== "-" &&
      wonRefs.has(a.txRef)
    ) {
      a.reason = "BadInputsUTxO (inferred: input consumed by winner)";
    }
  }
}

/**
 * Waits for a submitted tx to appear on-chain, using both Mesh's onTxConfirmed
 * event and store /txs/{hash} polling. "not-included" means it never appeared
 * within the timeout (silently dropped from the mempool, or still pending) —
 * it does NOT mean the submission failed.
 */
export async function waitInclusion(
  provider: YaciProvider,
  storeUrl: string,
  hash: string,
  timeoutMs: number,
): Promise<Inclusion> {
  const start = performance.now();
  let confirmed = false;
  try {
    provider.onTxConfirmed(hash, () => {
      confirmed = true;
    });
  } catch {
    // Event unavailable — polling fallback only.
  }
  const found = await pollUntil(
    async () => (confirmed ? (true as const) : await fetchTxDetails(storeUrl, hash)),
    timeoutMs,
  );
  const latencyMs = Math.round(performance.now() - start);
  if (!found) return { status: "not-included" };
  const details = found === true ? await fetchTxDetails(storeUrl, hash) : found;
  return { status: "included", block: details?.block, latencyMs };
}

/**
 * Budget for waiting on setup effects (target UTxOs / script box existing).
 * Deliberately decoupled from --settle-timeout: settle governs inclusion
 * tracking during SETTLE, while setup needs a few blocks on any devnet —
 * conflating the two made small settle values time out setup before the
 * experiment started (reproduced locally, Dec 2026).
 */
export const SETUP_EFFECT_TIMEOUT_MS = 60_000;

/**
 * Waits for the on-chain effect of the setup tx: `count` UTxOs with exactly
 * `value` lovelace at `address`.
 */
export async function waitForValueUtxos(
  provider: YaciProvider,
  address: string,
  value: bigint,
  count: number,
  timeoutMs: number,
): Promise<UTxO[]> {
  const found = await pollUntil(async () => {
    const utxos = await provider.fetchAddressUTxOs(address);
    const exact = utxos.filter((u) => lovelaceOf(u) === value);
    return exact.length >= count ? exact.slice(0, count) : null;
  }, timeoutMs);
  if (!found) {
    throw new Error(`Timed out waiting for ${count} UTxOs of ${value} lovelace at ${address}`);
  }
  return found;
}
