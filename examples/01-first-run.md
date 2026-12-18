# 01 — First contention run

End-to-end: start a devnet, verify it, run a race, read the reports. Outputs below are real (local devnet + CI run #18).

## 1. Start a devnet

```bash
npm i -g @bloxbean/yaci-devkit
yaci-devkit up --enable-yaci-store --block-time 1 --slot-length 1 --epoch-length 500 &
```

Wait until ports `:8080` (Yaci Store) and `:10000` (admin) are open (~20s on a local machine, ~60s in CI).
`--enable-yaci-store` is **required** — without it the Store never starts. On macOS, also make sure the devkit runs in `yano-only` mode (see [AGENTS.md](../AGENTS.md) — companion mode stalls the Store).

## 2. Health check

```bash
npm install
npx tsx src/cli.ts check
```

```
✓ devnet reachable
  store:       http://localhost:8080/api/v1
  admin:       http://localhost:10000
  systemStart: 2026-12-18T11:44:36Z
  magic:       42
  slot/epoch:  1000ms / 500
```

If `check` fails with a store error, your Yaci Store version may use the Blockfrost prefix — retry with `--store-url http://localhost:8080/api/v1/blockfrost`.

## 3. Race: 5 builders contend for 1 UTxO

```bash
npx tsx src/cli.ts race --racers 5 --settle-timeout 15000
```

Real output (local devnet, 1s blocks):

```
--- run 1/1 ---
=== contention-lab :: race experiment ===
started 2026-12-18T12:14:30.935Z   duration 4.1s
devnet: magic=42 slot=1000ms epoch=500

racer  target  outcome     reason                   tx        inclusion     latency
0      0       rejected    MempoolConflict          —         —             —
1      0       accepted    included                 bbc41245  included      1009ms
2      0       rejected    MempoolConflict          —         —             —
3      0       rejected    MempoolConflict          —         —             —
4      0       rejected    MempoolConflict          —         —             —

accepted=1  rejected=4  buildErrors=0  included=1  notIncluded=0
winners=1/5   contentionRate=80.0%
rejections: MempoolConflict×4
inclusion latency: p50=1009ms  p95=1009ms  max=1009ms  (n=1)
throughput: accepted=1.0/s  included=1.0/s

reports: reports/race-2026-12-18T12-14-30-935Z.json
         reports/race-2026-12-18T12-14-30-935Z.md
```

**Reading it:** exactly one racer wins the contested UTxO; the four losers are rejected because the node's mempool reports the input as already claimed (`MempoolConflict`). Depending on node timing you may instead see `BadInputsUTxO (inferred: input consumed by winner)` — same story, different phrasing by the node (see [SPEC §3.2](../SPEC.md)). Latency ≈ 1 block (1009ms at 1s blocks).

## 4. Script race: 5 wallets claim ONE Plutus box (Aiken fixture)

```bash
npm i -g @aiken-lang/aiken@1.1.24
(cd contracts/claim-box && aiken build)
npx tsx src/cli.ts script-race --racers 5 --settle-timeout 15000
```

Real output (CI run #18):

```
fixture: claim_box.claim_box.spend @ addr_test1wz3yjfyxa4jku0ac2j3vysx0zcz4y9kr3my569n22v79sgq5wyjn5

--- run 1/2 ---
=== contention-lab :: script-race experiment ===
started 2026-12-18T11:50:47.322Z   duration 9.4s
devnet: magic=42 slot=1000ms epoch=500

racer  target  outcome     reason                   tx        inclusion     latency
2      -1      accepted    included                 8863ebfa  included      1018ms
0      -1      rejected    BadInputsUTxO (inferred: input consumed by winner) — — —
1      -1      rejected    BadInputsUTxO (inferred: input consumed by winner) — — —
3      -1      rejected    BadInputsUTxO (inferred: input consumed by winner) — — —
4      -1      rejected    BadInputsUTxO (inferred: input consumed by winner) — — —

accepted=1  rejected=4  buildErrors=0  included=1  notIncluded=0
winners=1/5   contentionRate=80.0%
```

No key cloning here: every racer's transaction is independently valid (the redeemer is the witness) — this mirrors real DeFi "N users claim the same state box" contention. `buildErrors=0` means Mesh evaluated the Plutus script locally and assembled collateral correctly.

Swap the fixture for the OpShin-compiled validator with `--fixture contracts/claim-box-opshin/plutus.json` (compile it first — see [03-add-a-language](03-add-a-language.md)).

## 5. Read the reports

Each run writes `reports/<mode>-<timestamp>.json` and `.md`:

- **JSON**: `summary` (aggregate metrics) + `experiment.attempts[]` (per-tx: timings, `outcome`, `reason`, `rawError` — the full node message, `txHash`, `inclusion`, `txRef`). Use the JSON for programmatic analysis; the `rawError` field is what you debug classification from.
- **Markdown**: the same data as tables — paste into PRs/issues.

## Next

- More scenarios (jitter, multi-target, repeats, fee experiments): [02-recipes](02-recipes.md)
- Your own contract language: [03-add-a-language](03-add-a-language.md)
