/**
 * Unit tests for late-inclusion accounting (feature #5, pure; no devnet).
 * Run: npm test  (node:test + tsx; CI runs this on every push)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../src/metrics.js";
import type { Experiment } from "../src/race.js";

function exp(attempts: Record<string, unknown>[]): Experiment {
  return {
    mode: "race",
    config: { racers: 3, targets: 1 },
    durationMs: 5000,
    submitWindowMs: 1000,
    attempts,
  } as unknown as Experiment;
}

test("late-included txs count as winners and as lateIncluded, not notIncluded", () => {
  const s = summarize(
    exp([
      { outcome: "accepted", inclusion: { status: "included", latencyMs: 900 } },
      { outcome: "accepted", inclusion: { status: "included", latencyMs: 4000, late: true } },
      { outcome: "accepted", inclusion: { status: "not-included" } },
    ]),
  );
  assert.equal(s.winners, 2);
  assert.equal(s.lateIncluded, 1);
  assert.equal(s.notIncluded, 1); // only true drops remain here
});

test("no late flags -> lateIncluded 0", () => {
  const s = summarize(
    exp([
      { outcome: "accepted", inclusion: { status: "included", latencyMs: 900 } },
      { outcome: "rejected", inclusion: { status: "n/a" }, reason: "BadInputsUTxO" },
    ]),
  );
  assert.equal(s.lateIncluded, 0);
  assert.equal(s.notIncluded, 0);
});

test("empty run -> lateIncluded 0", () => {
  assert.equal(summarize(exp([])).lateIncluded, 0);
});