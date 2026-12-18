# contention-lab

[![CI live-test](https://github.com/AliDem1/contention-lab/actions/workflows/live-test.yml/badge.svg)](https://github.com/AliDem1/contention-lab/actions/workflows/live-test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

UTxO contention & load testing for Cardano devnets.

Measures how Cardano transactions behave when they **collide**: R concurrent builders racing for the same UTxO, rejection taxonomy (`BadInputsUTxO` et al.), silent mempool drops, inclusion latency, and throughput.

- Design, evidence, and verified API facts: [SPEC.md](SPEC.md)
- Why this exists: UTxO contention is a [P0 gap](https://github.com/IntersectMBO/developer-experience/issues/200) in the Cardano DX audit with no existing open-source tooling (verified Dec 2026).
- **For AI agents & new contributors:** [AGENTS.md](AGENTS.md) (operating guide + invariants) · [CONTRIBUTING.md](CONTRIBUTING.md) · runnable recipes in [examples/](examples/)

## Requirements

- Node.js ≥ 20.8
- A running [Yaci DevKit](https://devkit.yaci.xyz) devnet (npm distribution recommended on macOS):

```bash
npm i -g @bloxbean/yaci-devkit
yaci-devkit up --enable-yaci-store   # the store flag is REQUIRED; default 1s blocks, Store :8080, admin :10000
```

- For `script-race` only — one compiler per fixture language, then compile in the fixture dir:
  - **Aiken** (default fixture): `npm i -g @aiken-lang/aiken@1.1.24` → `cd contracts/claim-box && aiken build`
  - **OpShin** (Python): `python3 -m venv .venv && .venv/bin/pip install opshin==0.28.0` → `cd contracts/claim-box-opshin && ../.venv/bin/python build.py`

  CI installs and compiles both automatically on every run.

## Quickstart

```bash
npm install
npm run check                              # devnet health + clock resolution
npx tsx src/cli.ts race --racers 10         # 10 racers contend for 1 UTxO (key-clone race)
npx tsx src/cli.ts load --racers 20         # contention-free baseline
npx tsx src/cli.ts script-race --racers 5   # 5 wallets claim ONE Plutus script box (Aiken fixture)
npx tsx src/cli.ts script-race --racers 5 --fixture contracts/claim-box-opshin/plutus.json   # same race, OpShin-compiled validator
```

Reports are written to `reports/` as JSON + Markdown.

```bash
npx tsx src/cli.ts patterns --racers 5 --batch-outputs 3                  # compare contention patterns
npx tsx src/cli.ts race --racers 5 --verdict --gate-contention-max 0.9    # gate: exit 1 on regression
npx tsx src/cli.ts script-race --racers 5 --fixture contracts/auction-box/plutus.json --fixture-kind auction
```

## Modes

| Mode | What happens | What you measure |
|---|---|---|
| `race` | A funder ("vault") wallet creates M target UTxOs. R racers — clones of the funder's key, each with independent (stale) UTxO reads — build & sign transactions against the shared inputs behind a barrier, then submit in a burst. | Who wins each UTxO, `BadInputsUTxO` rate, accepted-but-dropped rate, inclusion latency, fairness |
| `load` | R independent funded wallets each spend their own UTxOs concurrently. | Throughput baseline, inclusion behavior under parallelism |
| `script-race` | Funder locks one box at a **Plutus script address** (claim-box fixture from any CIP-57 toolchain — Aiken and OpShin ship verified). R independent funded wallets each build a `spend.plutus` claim against the SAME box — no key cloning needed (the redeemer is the witness). | Realistic DeFi contention: who claims the box, rejection taxonomy, latency |

## Key options

| Option | Default | Meaning |
|---|---|---|
| `--racers N` | 10 | Concurrent transaction builders |
| `--targets M` | 1 | Contested target UTxOs |
| `--target-value` | 100000000 | Lovelace per target UTxO (100 ADA) |
| `--output-share` | 0.5 | Fraction of target value paid to the racer's marker output |
| `--fee-extra` | 0 | Extra lovelace burned as fee overpayment (CIP-0183 preview experiments) |
| `--jitter-ms` | 0 | Max random stagger before each submission (0 = simultaneous burst) |
| `--settle-timeout` | 60000 | How long to wait for inclusion |
| `--runs` | 1 | Repeat the full experiment |
| `--slot-length` / `--epoch-length` | 1000 / 500 | Must match the running devnet |
| `--system-start` | auto | Devnet genesis systemStart (ISO 8601) if auto-resolution fails |
| `--racer-funding` | 50000000 | script-race: ADA per racer wallet (fees + collateral) |
| `--fixture` | contracts/claim-box/plutus.json | script-race: Aiken blueprint path |

| `--verdict` / `--gate-*` | off / 0,0,1 | machine-readable PASS/FAIL gate; exit 1 when the gate fails |
| `--grace-ms` | 3000 | re-probe window that splits queued-but-slow from silently dropped |
| `--fixture-kind` | claim-box | claim-box (mConStr0) or auction (mConStr1 bid action) |
| `--batch-outputs` | 3 | payments per tx in the `patterns` batched shape |

## Finding systemStart

`TxBuilder` on a devnet needs the genesis `systemStart`. The tool resolves it automatically via the devnet's `getGenesisByEra("shelley")` (primary) — if that fails, find `systemStart` in the devnet's genesis JSON (Yaci keeps node config under `~/.yaci-cli/` or the installation's `config/`) and pass `--system-start 2026-01-01T00:00:00Z`.

## Environment notes

- **Store URL prefix:** depending on the bundled Yaci Store version, Blockfrost-compatible paths live under `http://localhost:8080/api/v1` (default) or `http://localhost:8080/api/v1/blockfrost`. Tx lookups try both automatically; if `npm run check` fails with the default, retry with `--store-url http://localhost:8080/api/v1/blockfrost`.
- **Fees:** some devnet genesis profiles use zero fees (`minFeeA/B = 0`). Contention mechanics are fee-independent, but `--fee-extra` experiments only mean something with non-zero fees — check your devnet's protocol parameters.
- **Single-node expectation:** on one node, the first submission for a contested UTxO is admitted and the rest are rejected at submission (`BadInputsUTxO`) — "not-included" (silent drops) is mainly a multi-node/mainnet phenomenon. Both outcomes are measured and reported as-is.
- **Faucet state on long-lived devnets:** the devnet faucet has a finite pool; after many experiments it starts refusing top-ups (HTTP 500 "Topup failed"). The tool fails fast with a message naming the cause and the reset command; restart the devnet (`yaci-devkit up --overwrite`) to reset the faucet. CI always starts from a fresh devnet, so this only affects long local sessions.

## Metrics glossary

- **contention rate** = rejected / (accepted + rejected)
- **winner** = accepted **and** included on-chain
- **not-included** = accepted into the mempool but never appeared within the settle timeout (silently dropped, or still pending — indistinguishable without mempool access; phase 2 adds Ogmios local-tx-monitor)
- **inclusion latency** ≈ time from submission to detection (approximate by design)

## Status

**v0.4.0 — all six planned features verified end-to-end (runs #11–#45 lineage; latest main CI green):** PR-gated CI, verdict/gate mode, metrics tests, pattern comparison, mempool visibility (grace re-probe), auction-style fixture. See CHANGELOG.

**v0.3.0 — verified end-to-end against a live Yaci DevKit 0.12.0 devnet in CI (Dec 2026, runs #11–#30; latest run 16/16 phases green).** Measured behavior: race and script-race modes each produce exactly one winner with losers classified by the node's own wording (`BadInputsUTxO` / `MempoolConflict`); inclusion latency ≈ 1 block; load-mode baseline ≈ 4.8 tx/s with zero contention; 19 unit-test regression cases gate every push. Full run ≈ 4–7 minutes. Numbers: [SPEC.md §8](SPEC.md); resolved verification checklist: [SPEC.md §5](SPEC.md); change history: [CHANGELOG.md](CHANGELOG.md).

**Language-agnostic by design:** the ledger only sees compiled UPLC scripts, so `script-race` consumes any toolchain's output via a CIP-57 blueprint fixture. Aiken + OpShin verified live; Scalus is the documented stretch third (JVM/sbt CI cost); PluTS/Marlowe would use committed artifacts (toolchains too heavy for fast iteration).

Phase 2 remaining (one feature at a time): pattern comparison (single vs fan-out vs batcher), mempool visibility (Ogmios local-tx-monitor), CI verdict mode, CIP-0183 fee-bump preview.

## License

MIT
