/**
 * Aggregation of experiment results: rates, breakdowns, latency percentiles.
 * Pure functions — unit-testable without a devnet.
 */

import type { Experiment } from "./race.js";

export interface Summary {
  mode: string;
  racers: number;
  targets: number;
  total: number;
  accepted: number;
  rejected: number;
  buildErrors: number;
  included: number;
  notIncluded: number;
  rejectionBreakdown: Record<string, number>;
  /** rejected / (accepted + rejected) — how often submissions were blocked. */
  contentionRate: number;
  /** accepted AND included. */
  winners: number;
  /** included only after a grace re-check past the settle window (queued-but-slow). */
  lateIncluded: number;
  latencyMs: { p50: number; p95: number; max: number; n: number } | null;
  throughput: { acceptedPerSec: number; includedPerSec: number };
  durationMs: number;
  submitWindowMs: number;
}

export function summarize(exp: Experiment): Summary {
  const attempts = exp.attempts;
  const accepted = attempts.filter((a) => a.outcome === "accepted");
  const rejected = attempts.filter((a) => a.outcome === "rejected");
  const buildErrors = attempts.filter((a) => a.outcome === "build-error");
  const included = accepted.filter((a) => a.inclusion.status === "included");
  const notIncluded = accepted.filter((a) => a.inclusion.status === "not-included");

  const rejectionBreakdown: Record<string, number> = {};
  for (const a of rejected) {
    const key = a.reason ?? "unknown";
    rejectionBreakdown[key] = (rejectionBreakdown[key] ?? 0) + 1;
  }

  const latencies = included
    .map((a) => a.inclusion.latencyMs)
    .filter((x): x is number => typeof x === "number");
  const latencyMs =
    latencies.length > 0
      ? {
          p50: percentile(latencies, 0.5),
          p95: percentile(latencies, 0.95),
          max: Math.max(...latencies),
          n: latencies.length,
        }
      : null;

  // Throughput uses the measured submit+settle window, not total run time
  // (which includes setup: funding, target creation, wallet derivation).
  const seconds = Math.max(exp.submitWindowMs / 1000, 0.001);
  const contested = accepted.length + rejected.length;

  return {
    mode: exp.mode,
    racers: exp.config.racers,
    targets: exp.config.targets,
    total: attempts.length,
    accepted: accepted.length,
    rejected: rejected.length,
    buildErrors: buildErrors.length,
    included: included.length,
    notIncluded: notIncluded.length,
    rejectionBreakdown,
    contentionRate: contested > 0 ? rejected.length / contested : 0,
    winners: included.length,
    lateIncluded: included.filter((a) => a.inclusion.late === true).length,
    latencyMs,
    throughput: {
      acceptedPerSec: accepted.length / seconds,
      includedPerSec: included.length / seconds,
    },
    durationMs: exp.durationMs,
    submitWindowMs: exp.submitWindowMs,
  };
}

/** Linear-interpolation percentile over a copy of the values. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}
