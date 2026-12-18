/**
 * Unit tests for faucet-failure messaging (pure function; no devnet needed).
 * Run: npm test  (node:test + tsx; CI runs this on every push)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { faucetFailureMessage } from "../src/devnet.js";

test("mentions attempt count and the reset command", () => {
  const m = faucetFailureMessage(new Error("Topup failed"), 3);
  assert.match(m, /after 3 attempt/);
  assert.match(m, /yaci-devkit up --overwrite/);
  assert.match(m, /Topup failed/);
});

test("truncates long raw provider errors so the fix leads", () => {
  const blob = "X".repeat(500);
  const m = faucetFailureMessage(new Error(blob), 2);
  assert.ok(m.includes("X".repeat(200)), "first 200 chars kept");
  assert.ok(!m.includes("X".repeat(201)), "tail dropped");
});

test("non-Error lastError is stringified safely", () => {
  const m = faucetFailureMessage(null, 1);
  assert.match(m, /after 1 attempt/);
  assert.match(m, /null/);
});

test("plain-object lastError does not crash", () => {
  const m = faucetFailureMessage({ status: 500 } as unknown, 2);
  assert.match(m, /after 2 attempt/);
});
