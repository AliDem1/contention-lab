/**
 * Unit tests for the pattern-comparison aggregation (pure; no devnet).
 * Run: npm test  (node:test + tsx; CI runs this on every push)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { comparePatterns } from "../src/patterns.js";
import type { Summary } from "../src/metrics.js";

function sum(over: Record<string, unknown> = {}): Summary {
  return {
    mode: "race",
    racers: 5,
    targets: 1,
    total: 5,
    accepted: 1,
    rejected: 4,
    buildErrors: 0,
    included: 1,
    notIncluded: 0,
    rejectionBreakdown: {},
    contentionRate: 0.8,
    winners: 1,
    latencyMs: { p50: 1000, p95: 1020, max: 1020, n: 1 },
    throughput: { acceptedPerSec: 1, includedPerSec: 1 },
    durationMs: 5000,
    submitWindowMs: 1000,
    ...over,
  } as unknown as Summary;
}

test("comparePatterns maps each shape to its row with per-payment math", () => {
  const a = sum();
  const b = sum({ racers: 5, targets: 5, accepted: 5, rejected: 0, included: 5, winners: 5, contentionRate: 0, throughput: { acceptedPerSec: 5, includedPerSec: 5 }, latencyMs: { p50: 900, p95: 950, max: 950, n: 5 } });
  const c = sum({ accepted: 1, rejected: 0, included: 1, winners: 1, contentionRate: 0, throughput: { acceptedPerSec: 2, includedPerSec: 2 }, latencyMs: { p50: 800, p95: 800, max: 800, n: 1 } });
  const rows = comparePatterns(a, b, c, 3);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.pattern), ["single-shared-utxo", "fan-out-shards", "batched-outputs"]);
  assert.equal(rows[0].winners, 1);
  assert.equal(rows[0].contentionRate, 0.8);
  assert.equal(rows[0].txPerSec, 1); // 1 accepted/s over its 1s submit window
  assert.equal(rows[0].paymentsPerTx, 1);
  assert.equal(rows[1].winners, 5);
  assert.equal(rows[1].contentionRate, 0);
  assert.equal(rows[1].txPerSec, 5);
  // batched: 2 accepted tx/s per 1s submit window, re-expressed over the
  // 5s run duration -> 0.4 tx/s, carrying 3 payments each
  assert.equal(rows[2].txPerSec, 0.4);
  assert.equal(rows[2].paymentsPerTx, 3);
  assert.equal(rows[2].latencyP50, 800);
});

test("comparePatterns: null latency stays null", () => {
  const rows = comparePatterns(sum({ latencyMs: null }), sum({ latencyMs: null }), sum({ latencyMs: null }), 1);
  for (const r of rows) assert.equal(r.latencyP50, null);
});

test("comparePatterns rounds to 3 decimals", () => {
  const rows = comparePatterns(
    sum({ contentionRate: 0.123456 }),
    sum(),
    sum({ throughput: { acceptedPerSec: 1.234567, includedPerSec: 1 }, submitWindowMs: 1000, durationMs: 3000 }),
    2,
  );
  assert.equal(rows[0].contentionRate, 0.123);
  // batched row: 1.234567 tx/s per submit-window second, re-expressed over
  // the 3s duration -> 0.411522... -> 0.412
  assert.equal(rows[2].txPerSec, 0.412);
});