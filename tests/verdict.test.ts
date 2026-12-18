/**
 * Unit tests for the verdict/gate module (pure; no devnet).
 * Run: npm test  (node:test + tsx; CI runs this on every push)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { verdict, DEFAULT_THRESHOLDS, type GateThresholds } from "../src/verdict.js";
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
    rejectionBreakdown: { BadInputsUTxO: 4 },
    contentionRate: 0.8,
    winners: 1,
    latencyMs: { p50: 1000, p95: 1020, max: 1020, n: 1 },
    throughput: { acceptedPerSec: 1, includedPerSec: 1 },
    durationMs: 5000,
    submitWindowMs: 1000,
    ...over,
  } as unknown as Summary;
}

test("clean run passes default gate", () => {
  const v = verdict(sum());
  assert.equal(v.pass, true);
  assert.deepEqual(v.reasons, []);
});

test("build errors fail the gate", () => {
  const v = verdict(sum({ buildErrors: 1 }));
  assert.equal(v.pass, false);
  assert.ok(v.reasons.some((r) => r.startsWith("buildErrors=1")));
});

test("not-included fails the gate by default", () => {
  const v = verdict(sum({ notIncluded: 1 }));
  assert.equal(v.pass, false);
  assert.ok(v.reasons.some((r) => r.startsWith("notIncluded=1")));
});

test("zero winners fails the default gate; winnersMin=0 allows it", () => {
  assert.equal(verdict(sum({ winners: 0, accepted: 0, included: 0 })).pass, false);
  assert.equal(verdict(sum({ winners: 0, accepted: 0, included: 0 }), { ...DEFAULT_THRESHOLDS, winnersMin: 0 }).pass, true);
});

test("contentionMax boundary: equal passes, above fails", () => {
  const t: GateThresholds = { ...DEFAULT_THRESHOLDS, contentionMax: 0.8 };
  assert.equal(verdict(sum(), t).pass, true);
  assert.equal(verdict(sum({ contentionRate: 0.81 }), t).pass, false);
});

test("latencyP95Max fails above threshold; null latency never fails", () => {
  const t: GateThresholds = { ...DEFAULT_THRESHOLDS, latencyP95Max: 1010 };
  assert.equal(verdict(sum(), t).pass, false);
  assert.equal(verdict(sum({ latencyMs: { p50: 10, p95: 20, max: 20, n: 1 } }), t).pass, true);
  assert.equal(verdict(sum({ latencyMs: null }), t).pass, true);
});

test("multiple reasons accumulate", () => {
  const v = verdict(sum({ buildErrors: 2, notIncluded: 1, winners: 0 }));
  assert.equal(v.pass, false);
  assert.equal(v.reasons.length, 3);
});