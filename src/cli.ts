#!/usr/bin/env node
/**
 * CLI entry point: check | race | load | script-race
 */

import { Command } from "commander";
import { DEFAULT_CONFIG, validateConfig, type LabConfig } from "./config.js";
import { connectDevnet } from "./devnet.js";
import { runExperiment } from "./race.js";
import { runScriptRace } from "./script-race.js";
import { loadBlueprintAuctionBox, loadBlueprintClaimBox } from "./fixtures.js";
import { summarize } from "./metrics.js";
import { renderConsole, writeReports } from "./report.js";
import { verdict, type GateThresholds } from "./verdict.js";
import { comparePatterns, runBatch, writePatternsReport } from "./patterns.js";

const program = new Command();
program
  .name("contention-lab")
  .description("UTxO contention & load testing for Cardano devnets")
  .version("0.2.0");

function addCommonOptions(cmd: Command): Command {
  return cmd
    .option("--store-url <url>", "Yaci Store (Blockfrost-compatible) API URL", DEFAULT_CONFIG.storeUrl)
    .option("--admin-url <url>", "Yaci DevKit admin API URL", DEFAULT_CONFIG.adminUrl)
    .option("--system-start <iso>", "devnet genesis systemStart (ISO 8601); auto-resolved when omitted")
    .option("--slot-length <ms>", "devnet slot length in ms (must match devnet)", String(DEFAULT_CONFIG.slotLengthMs))
    .option("--epoch-length <slots>", "devnet epoch length in slots (must match devnet)", String(DEFAULT_CONFIG.epochLength))
    .option("--racers <n>", "number of concurrent transaction builders", String(DEFAULT_CONFIG.racers))
    .option("--targets <n>", "number of contested target UTxOs", String(DEFAULT_CONFIG.targets))
    .option("--target-value <lovelace>", "lovelace per target UTxO", DEFAULT_CONFIG.targetValue)
    .option("--output-share <frac>", "fraction of target value sent to the marker output", String(DEFAULT_CONFIG.outputShare))
    .option("--fee-extra <lovelace>", "extra lovelace burned as fee overpayment", DEFAULT_CONFIG.feeExtra)
    .option("--jitter-ms <ms>", "max random stagger before each submission (0 = simultaneous burst)", String(DEFAULT_CONFIG.jitterMs))
    .option("--settle-timeout <ms>", "how long to wait for inclusion", String(DEFAULT_CONFIG.settleTimeoutMs))
    .option("--grace-ms <ms>", "grace window to re-probe txs absent at settle end (queued-but-slow vs dropped)", String(DEFAULT_CONFIG.graceMs))
    .option("--runs <n>", "repeat the full experiment N times", String(DEFAULT_CONFIG.runs))
    .option("--out <dir>", "report output directory", DEFAULT_CONFIG.outDir)
    .option(
      "--racer-funding <lovelace>",
      "ADA funding per racer wallet in script-race mode (fees + collateral)",
      DEFAULT_CONFIG.racerFunding,
    )
    .option("--verdict", "print a machine-readable PASS/FAIL verdict; exit 1 when the gate fails")
    .option("--gate-build-errors <n>", "verdict gate: max build errors", "0")
    .option("--gate-not-included <n>", "verdict gate: max accepted-but-not-included", "0")
    .option("--gate-winners-min <n>", "verdict gate: minimum winners", "1")
    .option("--gate-contention-max <frac>", "verdict gate: max contention rate (optional)")
    .option("--gate-latency-p95-max <ms>", "verdict gate: max inclusion latency p95 in ms (optional)");
}

function toConfig(o: Record<string, string | undefined>): LabConfig {
  return {
    storeUrl: o.storeUrl ?? DEFAULT_CONFIG.storeUrl,
    adminUrl: o.adminUrl ?? DEFAULT_CONFIG.adminUrl,
    systemStart: o.systemStart,
    slotLengthMs: Number(o.slotLength),
    epochLength: Number(o.epochLength),
    racers: Number(o.racers),
    targets: Number(o.targets),
    targetValue: o.targetValue ?? DEFAULT_CONFIG.targetValue,
    outputShare: Number(o.outputShare),
    feeExtra: o.feeExtra ?? DEFAULT_CONFIG.feeExtra,
    jitterMs: Number(o.jitterMs),
    settleTimeoutMs: Number(o.settleTimeout),
    graceMs: Number(o.graceMs),
    runs: Number(o.runs),
    outDir: o.out ?? DEFAULT_CONFIG.outDir,
    fixturePath: o.fixture ?? DEFAULT_CONFIG.fixturePath,
    racerFunding: o.racerFunding ?? DEFAULT_CONFIG.racerFunding,
  };
}

function verdictThresholds(o: Record<string, string | undefined>): GateThresholds {
  return {
    buildErrors: Number(o.gateBuildErrors ?? 0),
    notIncluded: Number(o.gateNotIncluded ?? 0),
    winnersMin: Number(o.gateWinnersMin ?? 1),
    contentionMax: o.gateContentionMax !== undefined ? Number(o.gateContentionMax) : undefined,
    latencyP95Max: o.gateLatencyP95Max !== undefined ? Number(o.gateLatencyP95Max) : undefined,
  };
}

function fail(errors: string[]): never {
  console.error("Invalid configuration:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(2);
}

addCommonOptions(
  program
    .command("check")
    .description("Verify devnet connectivity and resolve the devnet clock"),
).action(async (opts: Record<string, string | undefined>) => {
  const cfg = toConfig(opts);
  const errors = validateConfig(cfg);
  if (errors.length) fail(errors);
  try {
    const dev = await connectDevnet(cfg);
    console.log("✓ devnet reachable");
    console.log(`  store:       ${cfg.storeUrl}`);
    console.log(`  admin:       ${cfg.adminUrl}`);
    console.log(`  systemStart: ${dev.systemStart}`);
    console.log(`  magic:       ${dev.protocolMagic}`);
    console.log(`  slot/epoch:  ${dev.slotLengthMs}ms / ${dev.epochLength}`);
  } catch (e) {
    console.error(`✗ devnet check failed: ${e instanceof Error ? e.message : String(e)}`);
    console.error("  Is Yaci DevKit running? Start it with: yaci-devkit up");
    process.exit(1);
  }
});

for (const mode of ["race", "load"] as const) {
  addCommonOptions(
    program.command(mode).description(
      mode === "race"
        ? "Contend R racers for M shared UTxOs (double-submit / concurrent-builder race)"
        : "Baseline throughput: R independent wallets spend their own UTxOs (no contention)",
    ),
  ).action(async (opts: Record<string, string | undefined>) => {
    const cfg = toConfig(opts);
    const errors = validateConfig(cfg);
    if (errors.length) fail(errors);

    const dev = await connectDevnet(cfg); // throws with a descriptive message
    let verdictFail = false;
    for (let run = 1; run <= cfg.runs; run++) {
      console.log(`\n--- run ${run}/${cfg.runs} ---`);
      const exp = await runExperiment(mode, cfg, dev);
      const s = summarize(exp);
      console.log(renderConsole(exp, s));
      const paths = writeReports(exp, s, cfg.outDir);
      console.log(`\nreports: ${paths.jsonPath}`);
      console.log(`         ${paths.mdPath}`);
      if (opts.verdict) {
        const v = verdict(s, verdictThresholds(opts));
        console.log(`VERDICT: ${v.pass ? "PASS" : "FAIL"}${v.reasons.length ? ` — ${v.reasons.join("; ")}` : ""}`);
        if (!v.pass) verdictFail = true;
      }
    }
    // Mesh's onTxConfirmed keeps a WebSocket open after the reports are
    // written; exit explicitly so the process doesn't hang on the live handle
    // (verified in CI run #10: steps idled until the timeout wall killed them).
    process.exit(verdictFail ? 1 : 0);
  });
}

addCommonOptions(
  program
    .command("script-race")
    .description("Race N independent wallets to claim ONE script UTxO (claim-box fixture)"),
)
  .option("--fixture <path>", "Aiken blueprint (plutus.json) path", DEFAULT_CONFIG.fixturePath)
  .option("--fixture-kind <kind>", "claim-box (mConStr0) or auction (mConStr1 bid action)", "claim-box")
  .action(async (opts: Record<string, string | undefined>) => {
    const cfg = toConfig(opts);
    const errors = validateConfig(cfg);
    if (errors.length) fail(errors);

    const fixture =
      opts.fixtureKind === "auction"
        ? loadBlueprintAuctionBox(cfg.fixturePath)
        : loadBlueprintClaimBox(cfg.fixturePath);
    console.log(`fixture: ${fixture.name} @ ${fixture.address}`);

    const dev = await connectDevnet(cfg);
    let verdictFail = false;
    for (let run = 1; run <= cfg.runs; run++) {
      console.log(`\n--- run ${run}/${cfg.runs} ---`);
      const exp = await runScriptRace(cfg, dev, fixture);
      const s = summarize(exp);
      console.log(renderConsole(exp, s));
      const paths = writeReports(exp, s, cfg.outDir);
      console.log(`\nreports: ${paths.jsonPath}`);
      console.log(`         ${paths.mdPath}`);
      if (opts.verdict) {
        const v = verdict(s, verdictThresholds(opts));
        console.log(`VERDICT: ${v.pass ? "PASS" : "FAIL"}${v.reasons.length ? ` — ${v.reasons.join("; ")}` : ""}`);
        if (!v.pass) verdictFail = true;
      }
    }
    // Same WS-hang guard as race/load.
    process.exit(verdictFail ? 1 : 0);
  });

addCommonOptions(
  program
    .command("patterns")
    .description("Compare contention patterns: single shared UTxO vs fan-out shards vs batched outputs"),
)
  .option("--batch-outputs <k>", "payments carried per batched tx", "3")
  .action(async (opts: Record<string, string | undefined>) => {
    const cfg = toConfig(opts);
    const errors = validateConfig(cfg);
    if (errors.length) fail(errors);
    const racers = Math.max(2, Number(opts.racers));
    const batchOutputs = Math.max(1, Number(opts.batchOutputs));
    const dev = await connectDevnet(cfg);

    const expA = await runExperiment("race", { ...cfg, racers, targets: 1 }, dev);
    const expB = await runExperiment("race", { ...cfg, racers, targets: racers }, dev);
    const expC = await runBatch(cfg, dev, batchOutputs);
    const rows = comparePatterns(summarize(expA), summarize(expB), summarize(expC), batchOutputs);
    console.table(rows);
    const p = writePatternsReport(rows, cfg.outDir);
    console.log(`\npatterns report: ${p}`);
    process.exit(0);
  });

program.parseAsync(process.argv).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
