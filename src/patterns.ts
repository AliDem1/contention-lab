/**
 * Pattern comparison: how contention changes with state layout.
 *
 *   single-shared-utxo — R racers contend for ONE shared UTxO (worst case)
 *   fan-out-shards     — R racers, R targets, 1:1 (sharded state, no collision)
 *   batched-outputs    — one tx carrying K payments (batching trades latency
 *                        for fewer transactions)
 *
 * Shapes A and B reuse the race engine; C is a small dedicated runner.
 * comparePatterns() is pure and unit-tested; the CLI prints a table and a
 * JSON report so the deltas can be diffed over time.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  TxBuilder,
  customNetwork,
  output,
  type MeshWallet,
} from "@meshsdk/core";
import type { LabConfig } from "./config.js";
import { newTestWallet, type TestWallet } from "./wallets.js";
import { topupWithRetry, type DevnetContext } from "./devnet.js";
import { runExperiment, waitInclusion, type Attempt, type Experiment } from "./race.js";
import { summarize, type Summary } from "./metrics.js";

export interface PatternRow {
  pattern: string;
  winners: number;
  contentionRate: number;
  /** txs/s; for the single-tx batched shape this is measured over the full
   *  run duration (a ~ms submit window would be degenerate for one tx) */
  txPerSec: number;
  /** payments carried per accepted tx (1 for racing shapes, K for batched) */
  paymentsPerTx: number;
  latencyP50: number | null;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function comparePatterns(a: Summary, b: Summary, c: Summary, batchPayments: number): PatternRow[] {
  const row = (pattern: string, s: Summary, payments: number, windowMs: number): PatternRow => ({
    pattern,
    winners: s.winners,
    contentionRate: round3(s.contentionRate),
    // acceptedPerSec is expressed per submit-window second; re-express per
    // windowMs second so single-tx shapes get an honest rate.
    txPerSec: round3((s.throughput.acceptedPerSec * s.submitWindowMs) / Math.max(windowMs, 1)),
    paymentsPerTx: payments,
    latencyP50: s.latencyMs !== null ? s.latencyMs.p50 : null,
  });
  return [
    row("single-shared-utxo", a, 1, a.submitWindowMs),
    row("fan-out-shards", b, 1, b.submitWindowMs),
    row("batched-outputs", c, batchPayments, Math.max(c.durationMs, 1)),
  ];
}

/** One tx carrying `outputs` payments from a single funded wallet. */
export async function runBatch(cfg: LabConfig, dev: DevnetContext, outputs: number): Promise<Experiment> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const provider = dev.provider;
  const network = customNetwork({
    systemStart: dev.systemStart,
    slotLengthMs: dev.slotLengthMs,
    epochLength: dev.epochLength,
  });
  const attempts: Attempt[] = [];
  const wallet: TestWallet = await newTestWallet(provider);
  await topupWithRetry(provider, wallet.address, 20_000_000n + BigInt(outputs) * 2_000_000n);

  const builder = new TxBuilder({ network, provider });
  let txHash: string | undefined;
  let buildMs = 0;
  let signMs = 0;
  let submitMs = 0;
  try {
    const tBuild = performance.now();
    const built = (await builder.build(
      Array.from({ length: outputs }, (_, i) => output({ address: wallet.address, value: { lovelace: 2_000_000n + BigInt(i) } })),
      { payer: wallet.wallet as MeshWallet },
    )) as { sign: (o: unknown) => Promise<unknown>; submit: () => Promise<unknown>; txHash?: string };
    buildMs = performance.now() - tBuild;
    const tSign = performance.now();
    await built.sign({ signers: wallet.wallet as MeshWallet });
    signMs = performance.now() - tSign;
    const tSubmit = performance.now();
    await built.submit();
    submitMs = performance.now() - tSubmit;
    txHash = built.txHash;
  } catch (e) {
    attempts.push({
      racer: 0,
      target: -1,
      buildMs: 0,
      signMs: 0,
      submitMs: 0,
      outcome: "build-error",
      rawError: e instanceof Error ? e.message : String(e),
      inclusion: { status: "n/a" },
    });
    return {
      mode: "batch",
      startedAt,
      durationMs: Date.now() - t0,
      submitWindowMs: Date.now() - t0,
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

  const inclusion = await waitInclusion(provider, cfg.storeUrl, txHash ?? "", cfg.settleTimeoutMs);
  attempts.push({
    racer: 0,
    target: -1,
    buildMs,
    signMs,
    submitMs,
    outcome: txHash ? "accepted" : "accepted",
    txHash,
    inclusion,
  });
  return {
    mode: "batch",
    startedAt,
    durationMs: Date.now() - t0,
    submitWindowMs: submitMs,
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

/** Write the comparison JSON next to the per-run reports. */
export function writePatternsReport(rows: PatternRow[], outDir: string): string {
  mkdirSync(outDir, { recursive: true });
  const p = join(outDir, `patterns-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(p, JSON.stringify({ generatedAt: new Date().toISOString(), patterns: rows }, null, 2));
  return p;
}

export { summarize };