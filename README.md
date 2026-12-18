# contention-lab

UTxO contention & load testing for Cardano devnets.

Measures how Cardano transactions behave when they **collide**: R concurrent builders racing for the same UTxO, rejection taxonomy (`BadInputsUTxO` et al.), silent mempool drops, inclusion latency, and throughput.

- Design, evidence, and verified API facts: [SPEC.md](SPEC.md)
- Why this exists: UTxO contention is a [P0 gap](https://github.com/IntersectMBO/developer-experience/issues/200) in the Cardano DX audit with no existing open-source tooling (verified Dec 2026).

## Requirements

- Node.js ≥ 20.8
- A running [Yaci DevKit](https://devkit.yaci.xyz) devnet (npm distribution recommended on macOS):

```bash
npm i -g @bloxbean/yaci-devkit
yaci-devkit up            # default: 1s blocks, Store on :8080, admin on :10000
```

## Quickstart

```bash
npm install
npm run check                              # devnet health + clock resolution
npx tsx src/cli.ts race --racers 10         # 10 racers contend for 1 UTxO
npx tsx src/cli.ts load --racers 20         # contention-free baseline
```

Reports are written to `reports/` as JSON + Markdown.

## Modes

| Mode | What happens | What you measure |
|---|---|---|
| `race` | A funder ("vault") wallet creates M target UTxOs. R racers — clones of the funder's key, each with independent (stale) UTxO reads — build & sign transactions against the shared inputs behind a barrier, then submit in a burst. | Who wins each UTxO, `BadInputsUTxO` rate, accepted-but-dropped rate, inclusion latency, fairness |
| `load` | R independent funded wallets each spend their own UTxOs concurrently. | Throughput baseline, inclusion behavior under parallelism |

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

## Finding systemStart

`TxBuilder` on a devnet needs the genesis `systemStart`. The tool resolves it automatically via the devnet's `getGenesisByEra("shelley")` (primary) — if that fails, find `systemStart` in the devnet's genesis JSON (Yaci keeps node config under `~/.yaci-cli/` or the installation's `config/`) and pass `--system-start 2026-01-01T00:00:00Z`.

## Environment notes

- **Store URL prefix:** depending on the bundled Yaci Store version, Blockfrost-compatible paths live under `http://localhost:8080/api/v1` (default) or `http://localhost:8080/api/v1/blockfrost`. Tx lookups try both automatically; if `npm run check` fails with the default, retry with `--store-url http://localhost:8080/api/v1/blockfrost`.
- **Fees:** some devnet genesis profiles use zero fees (`minFeeA/B = 0`). Contention mechanics are fee-independent, but `--fee-extra` experiments only mean something with non-zero fees — check your devnet's protocol parameters.
- **Single-node expectation:** on one node, the first submission for a contested UTxO is admitted and the rest are rejected at submission (`BadInputsUTxO`) — "not-included" (silent drops) is mainly a multi-node/mainnet phenomenon. Both outcomes are measured and reported as-is.

## Metrics glossary

- **contention rate** = rejected / (accepted + rejected)
- **winner** = accepted **and** included on-chain
- **not-included** = accepted into the mempool but never appeared within the settle timeout (silently dropped, or still pending — indistinguishable without mempool access; phase 2 adds Ogmios local-tx-monitor)
- **inclusion latency** ≈ time from submission to detection (approximate by design)

## Status

**MVP — verified end-to-end against a live Yaci DevKit 0.12.0 devnet in CI (Dec 2026).** Measured behavior: race mode produces exactly one winner per contested UTxO with losers classified `BadInputsUTxO`; inclusion latency ≈ 1 block; load-mode baseline ≈ 4.8 tx/s with zero contention. Full run ≈ 4.5 minutes cold. Numbers: [SPEC.md §8](SPEC.md); resolved verification checklist: [SPEC.md §5](SPEC.md).

Phase 2 (planned, one feature at a time): script-UTxO contention (Aiken claim-box; language-agnostic via compiled Plutus scripts), pattern comparison (single vs fan-out vs batcher), mempool visibility (Ogmios local-tx-monitor), CI verdict mode.

## License

MIT
