/**
 * Result rendering: console summary + JSON/Markdown report files.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Experiment } from "./race.js";
import type { Summary } from "./metrics.js";

export function renderConsole(exp: Experiment, s: Summary): string {
  const lines: string[] = [];
  lines.push(`=== contention-lab :: ${exp.mode} experiment ===`);
  lines.push(`started ${exp.startedAt}   duration ${(exp.durationMs / 1000).toFixed(1)}s`);
  lines.push(
    `devnet: magic=${exp.devnet.protocolMagic} slot=${exp.devnet.slotLengthMs}ms epoch=${exp.devnet.epochLength}`,
  );
  lines.push("");
  lines.push("racer  target  outcome     reason                   tx        inclusion     latency");
  for (const a of exp.attempts) {
    const hash = a.txHash ? a.txHash.slice(0, 8) : "—";
    const status = a.inclusion.status === "n/a" ? "—" : a.inclusion.status;
    const lat = a.inclusion.latencyMs !== undefined ? `${a.inclusion.latencyMs}ms` : "—";
    const why = a.reason ?? (a.rawError ? a.rawError.replace(/\s+/g, " ").slice(0, 24) : status);
    lines.push(
      `${String(a.racer).padEnd(6)} ${String(a.target).padEnd(7)} ${a.outcome.padEnd(11)} ${why.padEnd(24)} ${hash.padEnd(9)} ${status.padEnd(13)} ${lat}`,
    );
  }
  lines.push("");
  lines.push(
    `accepted=${s.accepted}  rejected=${s.rejected}  buildErrors=${s.buildErrors}  included=${s.included}  notIncluded=${s.notIncluded}`,
  );
  lines.push(`winners=${s.winners}/${s.racers}   contentionRate=${(s.contentionRate * 100).toFixed(1)}%`);
  if (Object.keys(s.rejectionBreakdown).length > 0) {
    lines.push(
      `rejections: ${Object.entries(s.rejectionBreakdown)
        .map(([k, v]) => `${k}×${v}`)
        .join(", ")}`,
    );
  }
  if (s.latencyMs) {
    lines.push(
      `inclusion latency: p50=${Math.round(s.latencyMs.p50)}ms  p95=${Math.round(s.latencyMs.p95)}ms  max=${s.latencyMs.max}ms  (n=${s.latencyMs.n})`,
    );
  }
  lines.push(
    `throughput: accepted=${s.throughput.acceptedPerSec.toFixed(1)}/s  included=${s.throughput.includedPerSec.toFixed(1)}/s`,
  );
  return lines.join("\n");
}

export function writeReports(
  exp: Experiment,
  s: Summary,
  outDir: string,
): { jsonPath: string; mdPath: string } {
  mkdirSync(outDir, { recursive: true });
  const stamp = exp.startedAt.replace(/[:.]/g, "-");
  const base = join(outDir, `${exp.mode}-${stamp}`);
  const jsonPath = `${base}.json`;
  const mdPath = `${base}.md`;
  writeFileSync(jsonPath, JSON.stringify({ summary: s, experiment: exp }, null, 2));
  writeFileSync(mdPath, toMarkdown(exp, s));
  return { jsonPath, mdPath };
}

function toMarkdown(exp: Experiment, s: Summary): string {
  const lines: string[] = [];
  lines.push(`# contention-lab report — ${exp.mode}`);
  lines.push("");
  lines.push(`- started: ${exp.startedAt}`);
  lines.push(`- duration: ${(exp.durationMs / 1000).toFixed(1)}s`);
  lines.push(
    `- devnet: systemStart=${exp.devnet.systemStart} slot=${exp.devnet.slotLengthMs}ms epoch=${exp.devnet.epochLength} magic=${exp.devnet.protocolMagic}`,
  );
  lines.push(`- racers: ${s.racers}, targets: ${s.targets}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| metric | value |");
  lines.push("|---|---|");
  lines.push(`| accepted | ${s.accepted} |`);
  lines.push(`| rejected | ${s.rejected} |`);
  lines.push(`| build errors | ${s.buildErrors} |`);
  lines.push(`| included | ${s.included} |`);
  lines.push(`| not included (timeout) | ${s.notIncluded} |`);
  lines.push(`| winners | ${s.winners} |`);
  lines.push(`| contention rate | ${(s.contentionRate * 100).toFixed(1)}% |`);
  if (s.latencyMs) {
    lines.push(
      `| inclusion latency | p50=${Math.round(s.latencyMs.p50)}ms p95=${Math.round(s.latencyMs.p95)}ms max=${Math.round(s.latencyMs.max)}ms (n=${s.latencyMs.n}) |`,
    );
  }
  lines.push(
    `| throughput | accepted=${s.throughput.acceptedPerSec.toFixed(1)}/s included=${s.throughput.includedPerSec.toFixed(1)}/s |`,
  );
  if (Object.keys(s.rejectionBreakdown).length > 0) {
    lines.push(
      `| rejections | ${Object.entries(s.rejectionBreakdown)
        .map(([k, v]) => `${k}×${v}`)
        .join(", ")} |`,
    );
  }
  lines.push("");
  lines.push("## Attempts");
  lines.push("");
  lines.push("| racer | target | outcome | reason | raw error | txHash | inclusion | latency ms | block | input ref |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const a of exp.attempts) {
    const raw = (a.rawError ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 250);
    lines.push(
      `| ${a.racer} | ${a.target} | ${a.outcome} | ${a.reason ?? ""} | ${raw} | ${a.txHash ?? ""} | ${a.inclusion.status} | ${a.inclusion.latencyMs ?? ""} | ${a.inclusion.block ?? ""} | ${a.txRef ?? ""} |`,
    );
  }
  lines.push("");
  lines.push("_Note: single-node devnet; measures ledger-level contention mechanics, not gossip-level network effects._");
  return lines.join("\n");
}
