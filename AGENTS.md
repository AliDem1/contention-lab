# AGENTS.md — operating guide for AI agents (and humans)

**contention-lab** measures UTxO contention on Cardano devnets: N concurrent builders racing for the same UTxOs, the ledger's rejection taxonomy, inclusion latency, throughput. Design, measured results, and every verified API fact live in [SPEC.md](SPEC.md) — **read SPEC §4 (verified facts) before touching anything transaction-related.**

## Repo map

```
src/cli.ts          commander entry: check | race | load | script-race
src/config.ts       options, defaults, validation (bigint-safe lovelace)
src/devnet.ts       connect/health, systemStart resolution, faucet topup+retry, tx lookup, pollUntil
src/wallets.ts      mnemonic gen, key cloning, marker addresses
src/fixtures.ts     language-agnostic CIP-57 blueprint loader (loadBlueprintClaimBox)
src/race.ts         key-clone race + load engine; errorDetail/classifyError/inferRaceLosses
src/script-race.ts  script-UTxO claim-race engine (shares race.ts helpers)
src/metrics.ts      pure aggregation functions
src/report.ts       console + JSON + Markdown rendering
contracts/claim-box/         Aiken fixture (aiken.toml + validators/claim_box.ak)
contracts/claim-box-opshin/  OpShin fixture (claim_box.py + build.py → CIP-57 plutus.json)
.github/workflows/live-test.yml  the CI harness (15 phases, ~7 min)
examples/           runnable recipes for humans and agents
SPEC.md             source of truth: design + verified facts + results
```

## Local dev loop (fast iteration)

```bash
npm install
npm run typecheck                       # MUST be green before any push
npm test                                # unit tests (node:test; no devnet needed)

# Devnet (Node >= 20.8):
npm i -g @bloxbean/yaci-devkit
yaci-devkit up --enable-yaci-store --block-time 1 --slot-length 1 --epoch-length 500 &
# wait until :8080 and :10000 are open (~20s local, ~60s CI), then:
npx tsx src/cli.ts check
npx tsx src/cli.ts race   --racers 5 --settle-timeout 15000
npx tsx src/cli.ts load   --racers 5 --settle-timeout 15000
npx tsx src/cli.ts script-race --racers 5 --settle-timeout 15000             # Aiken (default fixture)
npx tsx src/cli.ts script-race --racers 5 --settle-timeout 15000 --fixture contracts/claim-box-opshin/plutus.json
# reports land in reports/ (JSON + Markdown)
```

**macOS-arm64 quirk:** `nodeMode=yano-only` must be set in the *package's* `node.properties`
(`<npm-global>/lib/node_modules/@bloxbean/yaci-devkit/node_modules/@bloxbean/yaci-devkit-macos-arm64/config/node.properties`) —
the user-level `~/.yaci-cli/config/node.properties` is not in the import list on macOS, and companion mode stalls the Store.
CI (ubuntu) writes three candidate paths and works.

Fixture compilers (script-race only):

- **Aiken**: `npm i -g @aiken-lang/aiken@1.1.24` → `cd contracts/claim-box && aiken build`
  (note: npm package 1.1.24 ships binary `v1.1.19` — package version is what CI pins)
- **OpShin**: `python3 -m venv .venv && .venv/bin/pip install opshin==0.28.0` → `cd contracts/claim-box-opshin && ../.venv/bin/python build.py`

## Verification model (important)

- **CI is the source of truth for on-chain behavior.** Push to `main` → `live-test.yml` runs 15 phases → publishes results as a GitHub issue (label `ci-results`; older ones are auto-closed by the workflow) and to the `ci-results` branch. Read results from the issue.
- Local runs iterate fast; CI runs verify. A change is **done** when CI is green and a local run reproduces the behavior.
- Docs-only pushes: put `[skip ci]` in the commit message.
- **Never hand-type file contents into push APIs.** Re-read the file, push, then verify: the pushed blob SHA must equal the local `git hash-object <file>` output. Missing/extra trailing newlines are the usual culprit for silent drift.
- **Prefer `push_files` for overwrites:** `create_or_update_file` intermittently rejects valid overwrite payloads (5 repros, Dec 2026 — same bytes succeed via `push_files`). On any "invalid JSON" push error, retry through the other tool before rewriting content.

## Hard-won invariants (break these = broken runs)

1. `@meshsdk/core` stays `^2.0.1` — the TxBuilder API is 2.x-only.
2. `--enable-yaci-store` is REQUIRED; without it the Store (:8080) never comes up.
3. `nodeMode=yano-only` avoids the companion-mode Store stall (height freezes).
4. The Store serves Blockfrost paths under `/api/v1` directly (dual-base fallback retained for other versions).
5. `systemStart`: `getGenesisByEra("shelley").systemStart` — `getDevnetInfo()` has none.
6. Faucet top-ups are serialized with retries — parallel `addressTopup` calls race on the faucet's own UTxO (HTTP 500).
7. The CLI calls `process.exit(0)` — Mesh keeps a WebSocket open after `onTxConfirmed`.
8. Lovelace math is bigint end-to-end — never `Number` for ADA amounts.
9. CIP-57 `compiledCode` = hex of a CBOR byte string wrapping the flat program; Mesh accepts pycardano's double-wrapped `to_cbor()` output.
10. Rejection classification order: specific ledger patterns → `MempoolConflict` (Yaci's `Mempool admission failed (CONFLICT): regular input is already claimed by <tx>` — an input-claim race loss, NOT a capacity issue) → `MempoolCapacity` → opaque `[code: REJECTED]` → the inference pass relabels race losses `BadInputsUTxO (inferred: input consumed by winner)`.
11. Faucet failures are wrapped with cause + reset command (`faucetFailureMessage`); long-lived devnets deplete the faucet pool — restart (`yaci-devkit up --overwrite`) to reset. Reproduced in a local soak, Dec 2026.

## Roadmap (one feature at a time; verify between each)

- [x] F1 — examples + this guide
- [x] Test suite for pure functions (`classifyError` / `errorDetail` / `inferRaceLosses`) + CI step (16th phase)
- [ ] Extend test suite to metrics aggregation
- [ ] Pattern comparison (single shared UTxO vs fan-out vs batcher)
- [ ] Mempool visibility (Ogmios local-tx-monitor: rejected vs silently-dropped vs queued)
- [ ] CI verdict mode (thresholds + reusable GitHub Action for users' repos)
- [ ] Scalus fixture (3rd language) / CIP-0183 fee-bump preview

## Style

KISS + DRY. Surgical edits only — check for regressions before and after. No new dependencies without strong reason. Comments explain WHY and cite the CI run number that proved the fact.
