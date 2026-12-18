/**
 * Unit tests for the pure contention-lab functions (no devnet needed).
 * Run: npm test  (node:test + tsx; CI runs this on every push)
 *
 * Regression net for the rejection classifier + inference pass — the parts
 * live-bug-fixed in Dec 2026 (MempoolConflict label, 800-char errorDetail
 * cap). Payloads below were captured from real devnet runs, not invented.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyError, errorDetail, inferRaceLosses, type Attempt } from "../src/race.js";

// Real TxError shape captured from a live local-devnet repro (Dec 2026):
// Yaci Store rejects contention losers with an explicit CONFLICT message.
const MESH_MSG =
  "the ledger refused the transaction, and no delivery of it by this object may have gone through; the provider does not find the transaction, and the object does not know what another process sent. Do not build another transaction to retry it: a new build may select other inputs, and both may land.";
const CONFLICT_CAUSE = JSON.stringify({
  data: {
    status_code: 400,
    error: "400 BAD_REQUEST",
    message: JSON.stringify({
      error:
        "Failed to submit transaction: Mempool admission failed (CONFLICT): regular input is already claimed by 2a3046d991810721401d708450f1f8d4327d9b725aec7ec42f07d82b6429adef: af29b7ad3c81a01665827865a79ae4148e2ab81515de81e3dbad8776588081e6#0",
    }),
  },
  status: 400,
});

function txError(message: string, code?: string, cause?: unknown): Error {
  const e = new Error(message) as Error & { code?: string; cause?: unknown };
  if (code) e.code = code;
  if (cause !== undefined) e.cause = cause;
  return e;
}

test("classifyError: real CONFLICT payload -> MempoolConflict", () => {
  assert.equal(classifyError(txError(MESH_MSG, "REJECTED", CONFLICT_CAUSE)), "MempoolConflict");
});

test("classifyError: spent-input phrasing -> BadInputsUTxO", () => {
  assert.equal(
    classifyError(
      txError("submit failed", "REJECTED", "All inputs are spent. Transaction has probably already been included"),
    ),
    "BadInputsUTxO",
  );
});

test("classifyError: opaque REJECTED -> LedgerRejected (inference fodder)", () => {
  assert.equal(classifyError(txError(MESH_MSG, "REJECTED")), "LedgerRejected");
});

test("classifyError: capacity phrasings -> MempoolCapacity", () => {
  assert.equal(classifyError(txError("mempool is full (OutOfMemory)", "REJECTED")), "MempoolCapacity");
  assert.equal(classifyError(txError("too many transactions pending")), "MempoolCapacity");
});

test("classifyError: ledger taxonomy patterns", () => {
  assert.equal(classifyError(txError("BadInputsUTxO: inputs not in current UTxO set", "REJECTED")), "BadInputsUTxO");
  assert.equal(classifyError(txError("FeeTooSmallUTxO: fee 100 < minimum 170000", "REJECTED")), "FeeTooSmallUTxO");
  assert.equal(classifyError(txError("ScriptFailure: exu 42", "REJECTED")), "ScriptFailure");
  assert.equal(classifyError(txError("ValueNotConservedUTxO", "REJECTED")), "ValueNotConservedUTxO");
  assert.equal(classifyError(txError("OutsideValidityIntervalUTxO", "REJECTED")), "OutsideValidityIntervalUTxO");
  assert.equal(classifyError(txError("collateral missing", "REJECTED")), "CollateralIssue");
});

test("classifyError: specific ledger reason wins over mempool pattern by order", () => {
  assert.equal(classifyError(txError("(CONFLICT) and all inputs are spent")), "BadInputsUTxO");
});

test("classifyError: non-Error inputs don't crash", () => {
  assert.equal(classifyError("some plain failure string"), "other");
  assert.equal(classifyError(null), "other");
  assert.equal(classifyError(undefined), "other");
});

test("errorDetail: message + code + cause chain", () => {
  const d = errorDetail(txError("boom", "REJECTED", "inner cause"));
  assert.match(d, /boom/);
  assert.match(d, /\[code: REJECTED\]/);
  // string causes take the non-Error path: JSON.stringify'd (quoted)
  assert.match(d, /cause: "inner cause"/);
});

test("errorDetail: Error path caps at 800 chars (conflict token must survive)", () => {
  assert.equal(errorDetail(txError("x".repeat(2000))).length, 800);
});

test("errorDetail: deep cause chains stop at depth 3", () => {
  let e: unknown = "deep";
  for (let i = 0; i < 6; i++) e = txError(`level${i}`, undefined, e);
  assert.ok(errorDetail(e).includes("..."));
});

test("errorDetail: non-Error values stringify with a cap", () => {
  assert.equal(errorDetail(null), "null");
  assert.equal(errorDetail({ a: 1 }), '{"a":1}');
  assert.equal(errorDetail("y".repeat(500)).length, 300);
});

function attempt(partial: Partial<Attempt>): Attempt {
  return {
    racer: 0,
    target: -1,
    buildMs: 0,
    signMs: 0,
    submitMs: 0,
    outcome: "rejected",
    inclusion: { status: "n/a" },
    ...partial,
  } as Attempt;
}

test("inferRaceLosses: rejected tx whose input a winner consumed -> inferred BadInputsUTxO", () => {
  const REF = "abc#0";
  const attempts = [
    attempt({ racer: 0, outcome: "accepted", txHash: "h0", txRef: REF, inclusion: { status: "included" } }),
    attempt({ racer: 1, reason: "LedgerRejected", txRef: REF }),
    attempt({ racer: 2, reason: "other", txRef: REF }),
  ];
  inferRaceLosses(attempts);
  assert.equal(attempts[1].reason, "BadInputsUTxO (inferred: input consumed by winner)");
  assert.equal(attempts[2].reason, "BadInputsUTxO (inferred: input consumed by winner)");
});

test("inferRaceLosses: explicit node labels are never overwritten", () => {
  const REF = "abc#0";
  const attempts = [
    attempt({ racer: 0, outcome: "accepted", txHash: "h0", txRef: REF, inclusion: { status: "included" } }),
    attempt({ racer: 1, reason: "MempoolConflict", txRef: REF }),
    attempt({ racer: 2, reason: "BadInputsUTxO", txRef: REF }),
  ];
  inferRaceLosses(attempts);
  assert.equal(attempts[1].reason, "MempoolConflict");
  assert.equal(attempts[2].reason, "BadInputsUTxO");
});

test("inferRaceLosses: rejected tx on an uncontested input stays as-is", () => {
  const attempts = [
    attempt({ racer: 0, outcome: "accepted", txHash: "h0", txRef: "won#0", inclusion: { status: "included" } }),
    attempt({ racer: 1, reason: "other", txRef: "other#0" }),
    attempt({ racer: 2, reason: "other", txRef: "-" }),
  ];
  inferRaceLosses(attempts);
  assert.equal(attempts[1].reason, "other");
  assert.equal(attempts[2].reason, "other");
});

test("inferRaceLosses: accepted-but-not-included winner does not count as won", () => {
  const REF = "abc#0";
  const attempts = [
    attempt({ racer: 0, outcome: "accepted", txHash: "h0", txRef: REF, inclusion: { status: "not-included" } }),
    attempt({ racer: 1, reason: "other", txRef: REF }),
  ];
  inferRaceLosses(attempts);
  assert.equal(attempts[1].reason, "other");
});
