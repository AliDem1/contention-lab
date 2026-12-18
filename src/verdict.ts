/**
 * Verdict & gate mode: turn a run's Summary into a machine-readable pass/fail
 * so other projects can gate their CI on contention regressions.
 * Pure function — unit-testable without a devnet.
 */

import type { Summary } from "./metrics.js";

export interface GateThresholds {
  /** fail when build errors exceed this (default 0) */
  buildErrors: number;
  /** fail when accepted-but-never-included exceeds this (default 0) */
  notIncluded: number;
  /** fail when winners are fewer than this (default 1) */
  winnersMin: number;
  /** fail when contentionRate exceeds this (optional; undefined = unchecked) */
  contentionMax?: number;
  /** fail when inclusion latency p95 exceeds this many ms (optional; undefined = unchecked) */
  latencyP95Max?: number;
}

export interface Verdict {
  pass: boolean;
  /** human-readable failure reasons (empty when pass) */
  reasons: string[];
}

export const DEFAULT_THRESHOLDS: GateThresholds = { buildErrors: 0, notIncluded: 0, winnersMin: 1 };

export function verdict(s: Summary, t: GateThresholds = DEFAULT_THRESHOLDS): Verdict {
  const reasons: string[] = [];
  if (s.buildErrors > t.buildErrors) reasons.push(`buildErrors=${s.buildErrors} > ${t.buildErrors}`);
  if (s.notIncluded > t.notIncluded) reasons.push(`notIncluded=${s.notIncluded} > ${t.notIncluded}`);
  if (s.winners < t.winnersMin) reasons.push(`winners=${s.winners} < ${t.winnersMin}`);
  if (t.contentionMax !== undefined && s.contentionRate > t.contentionMax) {
    reasons.push(`contentionRate=${s.contentionRate.toFixed(3)} > ${t.contentionMax}`);
  }
  if (t.latencyP95Max !== undefined && s.latencyMs !== null && s.latencyMs.p95 > t.latencyP95Max) {
    reasons.push(`latencyP95=${s.latencyMs.p95}ms > ${t.latencyP95Max}ms`);
  }
  return { pass: reasons.length === 0, reasons };
}