/**
 * Unit tests for the pure aggregation functions in src/metrics.ts.
 * Run: npm test  (node:test + tsx; CI runs this on every push)
 *
 * Hand-computed expectations; no devnet involved. Covers the edges that
 * matter for reporting honesty: empty runs, divide-by-zero guards,
 * percentile interpolation, and throughput window semantics.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, percentile } from "../src/metrics.js";
import type { Experiment } from "../src/race.js";

type Att = Record<string, unknown>;

function att(outcome: string, inclusion: Record<string, unknown> = { status: "n/a" }, reason?: string): Att {
  return { outcome, inclusion, reason };
}

function mk(attempts: Att[], over: Record<string, unknown> = {}): Experiment {
  return {
    mode: "race",
    config: { racers: 0, targets: 0 },
    durationMs: 0,
    submitWindowMs: 0,
    attempts,
    ...over,
  } as unknown as Experiment;
}

test("percentile: empty -> 0; single -> that value", () => {
  assert.equal(percentile([], 0.5), 0);
  assert.equal(percentile([5], 0.5), 5);
  assert.equal(percentile([5], 0.95), 5);
});

test("percentile: linear interpolation at p50/p95", () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  // idx = 3 * 0.95 = 2.85 -> sorted[2] + (sorted[3]-sorted[2]) * 0.85
  // float compare: 3 + 1*0.85 lands on 3.8499999999999996 in binary
  assert.ok(Math.abs(percentile([1, 2, 3, 4], 0.95) - 3.85) < 1e-9);
});

test("percentile: sorts without mutating the input", () => {
  const input = [3, 1, 2];
  assert.equal(percentile(input, 0.5), 2);
  assert.deepEqual(input, [3, 1, 2]);
});

test("summarize: empty run -> zero rates, null latency, finite throughput", () => {
  const s = summarize(mk([]));
  assert.equal(s.total, 0);
  assert.equal(s.accepted, 0);
  assert.equal(s.rejected, 0);
  assert.equal(s.contentionRate, 0); // contested == 0 guard
  assert.equal(s.latencyMs, null);
  assert.equal(s.winners, 0);
  assert.equal(s.notIncluded, 0);
  assert.ok(Number.isFinite(s.throughput.acceptedPerSec));
});

test("summarize: counts, breakdown, contention rate over mixed outcomes", () => {
  const s = summarize(
    mk(
      [
        att("accepted", { status: "included", latencyMs: 100 }),
        att("accepted", { status: "included", latencyMs: 200 }),
        att("accepted", { status: "not-included" }),
        att("rejected", { status: "n/a" }, "A"),
        att("rejected", { status: "n/a" }, "A"),
        att("rejected", { status: "n/a" }, "B"),
        att("build-error"),
      ],
      { submitWindowMs: 1000 },
    ),
  );
  assert.equal(s.total, 7);
  assert.equal(s.accepted, 3);
  assert.equal(s.rejected, 3);
  assert.equal(s.buildErrors, 1);
  assert.equal(s.included, 2);
  assert.equal(s.notIncluded, 1);
  assert.equal(s.winners, 2);
  assert.equal(s.contentionRate, 0.5); // rejected/(accepted+rejected) = 3/6
  assert.deepEqual(s.rejectionBreakdown, { A: 2, B: 1 });
  assert.equal(s.latencyMs?.n, 2);
  assert.equal(s.latencyMs?.max, 200);
  assert.equal(s.latencyMs?.p50, 150); // interpolation of [100,200]
});

test("summarize: missing reason falls back to 'unknown' bucket", () => {
  const s = summarize(mk([att("rejected", { status: "n/a" })]));
  assert.deepEqual(s.rejectionBreakdown, { unknown: 1 });
});

test("summarize: throughput uses submitWindowMs, not durationMs", () => {
  const s = summarize(
    mk([att("accepted", { status: "included", latencyMs: 1 }), att("accepted", { status: "included", latencyMs: 2 }), att("accepted", { status: "included", latencyMs: 3 }), att("accepted", { status: "included", latencyMs: 4 })], {
      submitWindowMs: 2000,
      durationMs: 999999,
    }),
  );
  assert.equal(s.throughput.acceptedPerSec, 2); // 4 / 2s
  assert.equal(s.throughput.includedPerSec, 2);
});

test("summarize: zero-length window is guarded (no Infinity)", () => {
  const s = summarize(mk([att("accepted", { status: "included", latencyMs: 1 })], { submitWindowMs: 0 }));
  assert.ok(Number.isFinite(s.throughput.acceptedPerSec));
  assert.equal(s.throughput.acceptedPerSec, 1000); // 1 / 0.001s floor
});

test("summarize: latency percentiles over included attempts only", () => {
  const s = summarize(
    mk(
      [
        att("accepted", { status: "included", latencyMs: 100 }),
        att("accepted", { status: "included", latencyMs: 200 }),
        att("accepted", { status: "included", latencyMs: 300 }),
        att("accepted", { status: "not-included" }),
      ],
      { submitWindowMs: 1000 },
    ),
  );
  assert.equal(s.latencyMs?.n, 3);
  assert.equal(s.latencyMs?.p50, 200);
  assert.equal(s.latencyMs?.max, 300);
});
