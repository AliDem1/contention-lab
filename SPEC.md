# contention-lab — SPEC

UTxO contention & load testing for Cardano devnets.

**Status: MVP + Phase 2 feature 1 (script-UTxO contention) verified end-to-end against a live Yaci DevKit 0.12.0 devnet in CI (runs #9–#20, 2026-12-18). Runs #19–#20: all 15 phases green with the improved rejection classifier (explicit `BadInputsUTxO` labels in CI; `MempoolConflict` for Yaci's CONFLICT rejections); dev docs shipped (AGENTS.md + examples/); local macOS dev loop proven.** See §8 for measured results and §5 for the resolved verification checklist.

## 1. Problem

UTxO contention is the most-cited Cardano-specific pain point for dApp builders:

- [Intersect DX audit (Mar 2026)](https://github.com/IntersectMBO/developer-experience/issues/200), P0 gap #3: *"The most notorious Cardano-specific problem for first-time DeFi or multi-user app builders… Zero scaffolding exists for batching architectures, beacon patterns, or indexed UTxO patterns."*
- [2025 State of the Developer Ecosystem survey](https://cardano-foundation.github.io/state-of-the-developer-ecosystem/2025): developers explicitly request *"dry-running transactions"*, contention diagnostics, and load-related tooling; smart-contract *"debugging, testing, and verification tools are underdeveloped."*
- Verified Dec 2026: **no open-source tool measures UTxO contention**. Closest prior art:
  - [Fund 15 proposal](https://projectcatalyst.io/funds/15/cardano-use-cases-prototype-and-launch/cardano-smart-contract-benchmarking-and-testing-tool) (₳87K, 5-person team): status **Pending vote** — not funded, not started, no repo. Their plan: Python/FastAPI/PostgreSQL/Next.js dashboard, 12 months, auction+escrow+minting contracts, suggestion engine.
  - [Fund 12 open-source batcher](https://projectcatalyst.io/funds/12/cardano-open-developers/streamlining-cardano-dapp-development-with-open-source-batcher): **Complete** (₳115K, delivered ~Jan 2026) — reference batcher implementations exist; we consume patterns, don't rebuild.
  - [utxray](https://utxray.paopao.studio/) / [cardano-debug-mcp](https://glama.ai/mcp/servers/cardananium/cardano-debug-mcp): single-transaction failure *diagnosis*. Different layer: they explain one failed tx; we measure population-level contention dynamics.

## 2. Goals / Non-goals

**Goals**
1. Reproduce and measure contention: N concurrent builders racing for shared UTxOs on a local devnet.
2. Classify outcomes with the ledger's own rejection taxonomy (BadInputsUTxO, FeeTooSmallUTxO, …) plus "accepted-but-never-included" (silent drops).
3. Measure inclusion latency, throughput, and fairness (who wins each contested UTxO).
4. Baseline mode without contention (load) for comparison.
5. CLI-first, zero infrastructure (no DB, no dashboard), JSON/Markdown reports, agent-friendly.

**Non-goals (MVP)**
- No dashboard/UI, no database, no suggestion engine (that's Fund 15's angle).
- No mainnet/testnet runs — devnet only (deterministic, fast, free, controllable block time).
- No multi-node/rollback scenarios (Yaci has those; out of scope).
- No smart contracts in phase 1 (plain ADA UTxOs; script contention shipped as phase 2 feature 1).

## 3. Design

### 3.1 Modes

| Mode | Setup | What it measures |
|---|---|---|
| `race` | Funder ("vault") wallet creates M target UTxOs. R racers are **clones of the funder's key** (separate MeshWallet instances, independent stale UTxO reads). All build+sign against the shared inputs behind a barrier, then submit in a burst (optional jitter). | Win rate per racer/target, BadInputsUTxO rate, silent-drop rate, latency, fairness |
| `load` | R independent funded wallets, each spending **its own** UTxOs concurrently. | Contention-free throughput baseline, inclusion behavior under parallelism |
| `script-race` | Funder locks one box at a **Plutus script address** (claim-box fixture — Aiken by default, OpShin via `--fixture`; datum-less V3). R independent funded wallets each build `spend.plutus` claims against the SAME box — no key cloning (the redeemer is the witness); Mesh handles collateral + local Scalus evaluation. | Realistic DeFi contention: claim races, rejection taxonomy, latency, fairness |

**Why key clones for `race`:** spending a vault UTxO requires the vault's witness. Cloning the funder mnemonic into R wallet instances keeps every racer's transaction *valid* while injecting the real-world race condition: independent builders reading stale chain state (the "double-clicked submit / concurrent backend build" race documented in the [Developer Portal](https://developers.cardano.org/docs/developers/curriculum/start-building/transaction-failures)). Each racer's payout goes to a unique receive-only **marker address**, so the winner of each contested UTxO is identifiable.

**Why no key clones for `script-race`:** a Plutus spend's witness is the redeemer, so every racer's transaction is independently valid without any shared key — closer to real DeFi (N users racing to claim the same state box).

### 3.2 Experiment lifecycle

```
setup        funder topup → create M target UTxOs (or lock the script box) → wait for on-chain effect
build+sign   R racers build (forced input via payer={changeAddress, utxos:[target]}; script-race:
             spend.plutus + auto-collateral) and sign in parallel — BARRIER: nothing submitted yet
submit       burst (Promise.all with per-tx error capture), optional jitter,
             record outcome + rejection reason per tx
settle       parallel inclusion tracking (Mesh onTxConfirmed event + store
             /txs/{hash} polling) until included or settleTimeout
classify     text patterns over rich error detail (message + code + cause chain,
             800-char cap keeps the node's reason visible): ledger patterns
             (BadInputsUTxO et al.) → MempoolConflict (Yaci's "Mempool admission
             failed (CONFLICT)" input-claim rejection) → MempoolCapacity →
             opaque REJECTED → inference pass: rejected tx whose target was
             consumed by an accepted+included winner → "BadInputsUTxO (inferred)"
report       console table + JSON + Markdown; explicit process.exit (Mesh keeps
             a WS open after onTxConfirmed — verified CI run #10)
```

Forcing the contested input: Mesh coin selection only sees the single target UTxO (passed explicitly in `payer.utxos`), marker output ≈ 50% of target value leaves room for fee + change, so the builder cannot pull in extra inputs. Fee overpayment experiments (`--fee-extra`) reduce the marker output instead of setting an explicit fee (avoids FeeTooSmall noise).

Faucet top-ups are **serialized with retries**: parallel `addressTopup` calls race on the faucet's own UTxO and fail transiently with HTTP 500 "Topup failed" (verified live, run #9; fixed and verified run #10+).

### 3.3 Metrics

- `contentionRate` = rejected / (accepted + rejected)
- `winners` = accepted **and** included; `not-included` = accepted but absent at settleTimeout (silently dropped from mempool or still pending — indistinguishable without mempool access; phase 2 adds Ogmios local-tx-monitor)
- inclusion latency ≈ detection time after submission (approximate by design; documented). Sub-block latencies (10–13ms) occur when a submission lands just before a block boundary — real measurement, not a bug (run #11).
- throughput = accepted/s and included/s over the measured submit+settle window (`submitWindowMs`; excludes setup time)
- rejection breakdown by classified reason (see §3.2 classify)

### 3.4 Files

```
src/config.ts       options, defaults, validation (bigint-safe)
src/devnet.ts       connect/health-check, systemStart resolution, topup+wait+retry, tx lookup, pollUntil
src/wallets.ts      mnemonic gen, wallet clone, marker addresses
src/fixtures.ts     language-agnostic script fixtures (generic CIP-57 blueprint loader; Aiken + OpShin verified)
src/race.ts         key-clone race + load engine (setup → barrier → burst → settle → classify/infer)
src/script-race.ts  script-UTxO claim-race engine (shares race.ts helpers)
src/metrics.ts      pure aggregation functions
src/report.ts       console + JSON + Markdown rendering
src/cli.ts          commander entry: check | race | load | script-race
contracts/claim-box/  Aiken fixture project (aiken.toml + validators/claim_box.ak)
contracts/claim-box-opshin/  OpShin fixture (claim_box.py + build.py → CIP-57 plutus.json)
AGENTS.md            operating guide for agents + humans (invariants, verification model)
examples/            runnable recipes: first run, scenarios, add-a-language
tests/               unit tests (node:test + tsx; npm test; CI 16th phase)
```

## 4. Verified facts (sources + live CI evidence)

| Fact | Source |
|---|---|
| Yaci DevKit v0.12.0: npm distribution needs Node ≥ 20.8; ports 8080 (Store), 10000 (admin/MCP), 1337 (Ogmios), 1442 (Kupo); `up` flags include `--enable-yaci-store`, `--overwrite`, `--component node,ogmios,kupo,yaci-store`, `--block-time`, `--slot-length`, `--epoch-length` | devkit.yaci.xyz (npm, services, CI guide) + **`up --help` captured in CI runs #9–#11** |
| **`--enable-yaci-store` is REQUIRED** — plain `up` starts only the node; the Store (and thus :8080) never comes up without the flag | official CI example (devkit.yaci.xyz/ci-integration) + CI runs #2/#3 failures |
| **yano-only mode** (`nodeMode=yano-only` in node.properties): Yano runs as the only node, Store syncs directly from it, no Haskell handover — recommended for SDK/API testing; avoids the companion-mode Store stall (height frozen while chain advances, observed in runs #2–#3) | devkit.yaci.xyz/yano-node-modes + CI evidence |
| DevKit's Yaci Store serves Blockfrost paths **directly under `/api/v1`** (`/api/v1/blockfrost/...` → 404 on v0.12); `GET /api/v1/blocks/latest` returns `{time, height, number, hash, slot, epoch, era, tx_count, fees, ...}` | **live probes, CI runs #9–#13** |
| Admin API exposes `GET /local-cluster/api/admin/devnet/chain-lag` → `{tipSlot, wallClockSlot, lagSlots, stalled, idleTime, epochsBehind}` — useful future health signal | **live probe, CI runs #9–#13** |
| Mesh API: `YaciProvider(storeUrl, adminUrl?)`, `addressTopup(addr, lovelaceStr)`, `getDevnetInfo()`, `getGenesisByEra(era)`, `onTxConfirmed(hash, cb)`, `fetchAddressUTxOs`, `fetchProtocolParameters`; `TxBuilder({network: customNetwork({systemStart, slotLengthMs, epochLength}), provider})`; `builder.build(parts, {payer, fee?})`; `built.sign({signers})`; `built.submit()`; `built.txHash` | meshjs.dev + devkit.yaci.xyz tutorials + **live CI runs #9–#13** |
| Mesh script API: `spend.plutus({utxo, script:{code,version}, datum?, redeemer:{data}})`, `applyParamsToScript(compiledCode, [])`, `resolvePlutusScriptAddress(script, 0)`, `builder.scriptAddress(script)`; Mesh 2.x evaluates Plutus locally (Scalus) and picks collateral automatically | meshjs.dev/apis/txbuilder/smart-contracts + /aiken/transactions + **live proof: script-race buildErrors=0, run #13** |
| `getDevnetInfo()` shape has **no systemStart**; `getGenesisByEra("shelley").systemStart` (ISO 8601) is the authoritative source | devkit admin-functions tutorial + **live resolution in every CI run** |
| Mesh 2.x errors are `TxError` with `code` ("check the code, not the message"); `REJECTED` = ledger refused + provider does not find it; **the node's reason lives in `error.message`/`error.cause`** — but in practice the client-side REJECTED message carries no ledger reason within 250 chars, so classification uses cause-chain patterns + inference from experiment data | meshjs.dev/apis/txbuilder/errors + **live errors, runs #10–#13** |
| Node/Yaci phrase spent-input rejections as *"All inputs are spent. Transaction has probably already been included"* (server-side log); classification maps it (and variants) to BadInputsUTxO | **yaci logs, run #9** |
| Aiken v1.1.24 installs via npm (`@aiken-lang/aiken`); `aiken build` on the claim-box fixture compiles first-try (0 errors/warnings) with stdlib v3.0.0; blueprint at `plutus.json` | **live CI, run #13** |
| OpShin v0.28.0 (PyPI, Sep 2026): `pip install opshin` in a venv; V3 validator = `def validator(_: ScriptContext) -> None` with `from opshin.prelude import *` (no-fail = validates); `build()` returns `pycardano.PlutusV3Script` (MRO: PlutusV3Script → PlutusScript → CBORSerializable → **bytes**) — no `.blueprint` attribute; bytes via `to_cbor()`; CIP-57 `compiledCode` = CBOR byte string wrapping the flat program, and Mesh accepts the double-wrapped `to_cbor()` output (verified on-chain: box locked at the OpShin script address, spend evaluated, race completed) | opshin.opshin.dev/opshin/builder.html + cips.cardano.org/cip/CIP-57 + **live runs #15–#18** |
| Ogmios submission: JSON-RPC `submitTransaction`; local-tx-monitor mini-protocol shows locally submitted txs (phase 2 candidate) | ogmios.dev |
| Rejection taxonomy: `BadInputsUTxO`, `OutsideValidityIntervalUTxO`, `ValueNotConservedUTxO`, `FeeTooSmallUTxO`; mempool capacity capped on 4 axes; nodes silently drop state-invalid txs on tip change | developers.cardano.org + cardano-blueprint |
| CIP-0183 (conflict-based fee priority): **Proposed**, not adopted (Sep 2026) → devnet resolves conflicts FIFO; `--fee-extra` is an experiment, not expected to change outcomes today | cips.cardano.org |
| `@meshsdk/core` **2.0.1** current (TxBuilder introduced in 2.0 — 1.x lacks the verified API); pinned `^2.0.1` | npm registry |
| Faucet `addressTopup` succeeds at the node but answers before block inclusion; **parallel top-ups race on the faucet's own UTxO** → HTTP 500 "Topup failed" → serialize + retry | **live failure run #9; fix verified runs #10–#13** |
| Mesh's `onTxConfirmed` keeps a WebSocket (event-loop handle) alive after the CLI finishes — explicit `process.exit(0)` required or the process idles until killed (180s/step in CI) | **live timing evidence run #10; fix verified runs #11–#13 (steps ~5s apart)** |
| Yaci Store rejects contention losers with an explicit HTTP 400: "Failed to submit transaction: Mempool admission failed (CONFLICT): regular input is already claimed by <winner-tx>: <txin>#0" (local devnet). In CI the node's reason ("All inputs are spent…") sits ~char 500–800 into the error detail — an 800-char `errorDetail` cap keeps it visible, so CI labels losers explicitly `BadInputsUTxO` instead of relying on inference. Both labels are the node's own words; phrasing varies by environment/timing | **live repro Dec 2026 (local, macOS) + runs #19–#20 (CI: `rejections: BadInputsUTxO×4`)** |

## 5. Verification checklist

1. ~~systemStart resolution~~ **RESOLVED (live)**: `getGenesisByEra("shelley").systemStart` — resolved and printed in every CI run (`check` phase green since run #9).
2. ~~Rejection text~~ **RESOLVED (live, runs #9–#13)**: server-side reason is "All inputs are spent…"; client-side Mesh REJECTED message lacks it → cause-chain patterns + inference pass. All rejections labeled correctly.
3. ~~BF prefix~~ **RESOLVED (live)**: `/api/v1` direct (`/api/v1/blockfrost` → 404 on devkit's Store). Dual-base fallback retained (harmless, helps other Yaci Store versions).
4. ~~BuiltTransaction~~ **RESOLVED (live)**: `txHash` populated after `submit()`; inclusion + latency tracked; concurrent submits safe.
5. ~~addressTopup~~ **RESOLVED (live)**: faucet works but parallel calls race → serialized + retried (load 5/5 green since run #10).
6. ~~UTxO field names~~ **RESOLVED (live)**: `input.txHash`/`input.index` correct — `txRef` renders properly in reports.
7. ~~onTxConfirmed~~ **RESOLVED (live)**: fires and drives inclusion detection; sub-block latencies at block boundaries are real.
8. ~~node/npm on the user's host~~ **RESOLVED (Dec 18)**: node v22.19.0 + npm 11.6.2 installed on macOS; `npm install` (187 pkgs) + `tsc --noEmit` pass locally — local typecheck now matches CI.
9. ~~Mesh 2.x typings~~ **RESOLVED (live)**: `tsc --noEmit` green on runs #9–#13 (incl. script-race.ts + fixtures.ts).
10. **Devnet fees**: open — fee profile unverified; `--fee-extra` experiments need non-zero fees (check protocol params before running them).

## 6. Phase 2 (one feature at a time)

1. ~~**Script-UTxO contention**~~ **DONE (runs #13–#18, all phases green)**: `script-race` measured 5 independent wallets racing one script box → exactly 1 winner, 4 losers classified `BadInputsUTxO (inferred)`, 0 build errors. **Two latest languages proven live: Aiken v1.1.24 (run #13) and OpShin v0.28.0 (run #18 — Python → Plutus V3, box locked at the OpShin script address, node-validated on-chain).** Language-agnostic fixture architecture confirmed: the ledger only sees compiled Plutus scripts, so any CIP-57-emitting toolchain plugs in via blueprint + JSON datum/redeemer. PluTS/Plinth (Haskell) and Marlowe toolchains are too heavy for the fast CI loop — Scalus (JVM/sbt, ~9% survey usage) is the documented stretch third.
2. **Pattern comparison**: single shared UTxO vs fan-out (sharded state) vs batcher — quantitative before/after, referencing aiken-design-patterns + Fund 12 deliverables.
3. **Mempool visibility**: Ogmios local-tx-monitor snapshots to distinguish "rejected at admission" vs "silently dropped" vs "queued".
4. **CI verdict mode**: JSON verdicts + thresholds + GitHub Action for users' own repos (contention regression gate on every contract change).
5. **CIP-0183 preview**: fee-bumping matrix once conflict-based mempool policy lands in a node release.
6. ~~More language fixtures~~ **OpShin DONE (run #18)**; Scalus = stretch third (sbt/JVM CI cost); PluTS/Marlowe = future (committed-artifact pattern, toolchains too heavy for fast iteration).

## 7. Ecosystem positioning

- **Complements, doesn't duplicate**: Yaci DevKit (we consume it), utxray/cardano-debug-mcp (diagnosis vs measurement), Fund 12 batcher (patterns vs testing), Fund 15 proposal (if funded, contribute rather than compete; our differentiators: TypeScript, zero-infra CLI, devnet-native burst racing).
- Honest scope: single-node devnet ≠ mainnet topology (no gossip/peer divergence). The tool measures *ledger-level* contention mechanics, which are topology-independent; reports state this.

## 8. Verified results (CI runs #11–#18, 2026-12-18, Yaci DevKit 0.12.0, yano-only, 1s blocks)

| Experiment | Result |
|---|---|
| race 5 racers / 1 target | accepted=1, rejected=4 (all `BadInputsUTxO (inferred)`), winners=1, contentionRate=80.0%, inclusion latency ~1017ms, 1.0 tx/s |
| load 5 wallets | accepted=5/5, contentionRate=0%, latency p50≈1022ms, 4.8 tx/s |
| race 6 racers / 2 targets + 100ms jitter | accepted=2 (exactly one winner per target), rejected=4 (inferred BadInputsUTxO), latency ~1017ms, 1.8 tx/s |
| **script-race 5 racers / 1 claim box — Aiken** (runs #13–#18) | Aiken fixture compiled in CI (0 errors); accepted=1, rejected=4 all `BadInputsUTxO (inferred)`, contentionRate=80.0%, **buildErrors=0** (spend.plutus + auto-collateral + local Scalus evaluation worked first try); repeated across 5+ runs with different winners each time |
| **script-race 5 racers / 1 claim box — OpShin** (run #18) | OpShin v0.28.0 fixture compiled in CI; box locked at the OpShin script address (`addr_test1wqj6…`); accepted=1 (racer 4, tx `5da6dc59…`, included, 1015ms), rejected=4 all `BadInputsUTxO (inferred)`, contentionRate=80.0%, buildErrors=0 — **second language proven end-to-end on-chain** |

Runs #19–#20: **all fifteen CI phases green** with the improved classifier — CI losers labeled explicitly `BadInputsUTxO` (node reason visible within the 800-char cap); the local macOS devnet shows `MempoolConflict` for the same phenomenon (node phrasing differs by environment; both labels are honest). Issue hygiene live: the workflow closes previous `ci-results` issues, so exactly one stays open. Full run ≈ 4–7 minutes. From run #21 the harness has a **16th phase**: the unit-test gate (`npm test`; regression cases on the classifier/inference paths, real captured payloads).

## 9. Known limitations

- **Value-carrying datums/redeemers are not expressible through Mesh 2.x.** `Data` is list/map/constr-only at the type level and — verified by a runtime probe of `serializeData` (2026-12-19) — at the serializer level too (`{int:…}`/`{bytes:…}` shapes throw; `{alternative:0,fields:[]}` serializes). Auction-style fixtures therefore use constructor-index conventions (mConStr1 = bid) instead of value-carrying datums; Int/Bytes value logic would need a non-Mesh submission path (out of scope).
- **Aiken constructor checks use builtins.** `Data` is an opaque prelude type in the pinned Aiken line; pattern-matching Constr variants is not available, so the auction validator checks `unconstr_index(redeemer) == 1`. (An earlier "silent exit 1" from `aiken build` was the compiler's non-TTY stdout behavior combined with invalid patterns; repro and resolution in the fixture comment and CHANGELOG 0.4.1.)
- **Single-node devnet.** Contention measurement is ledger-level; gossip/peer-divergence effects are out of scope by design and stated in every report.
