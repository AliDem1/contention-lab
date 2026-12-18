# 02 — Scenario recipes

Copy-paste scenarios. All run against a local devnet (see [01-first-run](01-first-run.md)); swap `npx tsx src/cli.ts` for the npm script equivalents (`npm run race`, …) if you prefer.

## Simultaneous burst (default)

```bash
npx tsx src/cli.ts race --racers 10
```

10 builders, no stagger — the harshest race. Expect ~1 winner per target and a `BadInputsUTxO`/`MempoolConflict` wave for the rest.

## Staggered submissions (jitter)

```bash
npx tsx src/cli.ts race --racers 6 --jitter-ms 100
```

Each submission is delayed by a random 0–100ms. Models "users click at slightly different times" — losers may now be rejected *at admission* instead of racing a pending tx. Real run (CI #18, 6 racers / 2 targets / 100ms jitter): 2 accepted (one winner per target), 4 rejected, 66.7% contention.

## Multiple contested targets

```bash
npx tsx src/cli.ts race --racers 6 --targets 3
```

Racers are split round-robin across 3 vault UTxOs. Winners should be exactly 3 (one per target) — if you see more, something is off (report it).

## Repeat for stability

```bash
npx tsx src/cli.ts script-race --racers 5 --runs 5
```

Five full experiments back-to-back. Winners should differ run-to-run (fairness check); every run must show exactly 1 winner / `buildErrors=0`.

## OpShin (Python) fixture

```bash
python3 -m venv .venv && .venv/bin/pip install opshin==0.28.0
(cd contracts/claim-box-opshin && ../.venv/bin/python build.py)
npx tsx src/cli.ts script-race --racers 5 --fixture contracts/claim-box-opshin/plutus.json
```

Same race, validator compiled from Python instead of Aiken. The ledger sees identical Plutus UPLC — this is the language-agnostic proof.

## Fee-overpayment experiment (CIP-0183 preview)

```bash
npx tsx src/cli.ts race --racers 5 --fee-extra 500000
```

Buries extra lovelace as fee on every racer's tx. **Caveat:** conflict-based fee priority (CIP-0183) is *proposed, not adopted* — on current nodes conflicts resolve FIFO, so `--fee-extra` changes the economics but not the outcomes. It's an experiment scaffold for when the policy lands, and it only means something on devnets with non-zero fees (check `minFeeA/B` in protocol params).

## Contention-free baseline

```bash
npx tsx src/cli.ts load --racers 20
```

20 independent wallets spending their *own* UTxOs. Zero contention expected (`contentionRate=0%`); measures raw inclusion throughput (CI baseline: ~4.8 tx/s at 1s blocks with 5 wallets).

## Bigger targets / smaller payouts

```bash
npx tsx src/cli.ts race --racers 5 --target-value 500000000 --output-share 0.2
```

`--target-value` in lovelace (500 ADA here); `--output-share` is the fraction of the target paid to the racer's marker output (rest = fee headroom + change). Keep `output-share × target-value` above the min-UTxO (~1 ADA) or the build fails with a clear error.

## Custom devnet clocks

```bash
npx tsx src/cli.ts race --racers 5 --slot-length 500 --epoch-length 300
```

Only needed if your devnet uses non-default slot/epoch lengths (must match the running devnet or TX validity intervals break).

## Where results go

Every run prints `reports/<mode>-<timestamp>.json|.md`. The JSON `summary` block is the machine-readable verdict: `accepted`, `rejected`, `buildErrors`, `included`, `notIncluded`, `winners`, `contentionRate`, `latencyMs` (p50/p95/max), `throughput`, `rejectionBreakdown`.
