# Changelog

All notable changes to this project are documented here.
Loosely follows Keep a Changelog; versions follow semver.

## [0.4.1] - 2026-12-19

### Fixed

- Auction validator action-gating now compiles and is verified on-chain: `Data` is an opaque prelude type in this Aiken generation, so the bid action (mConStr1) is checked via the builtin `unconstr_index(redeemer) == 1` instead of pattern-matching Constr variants (which the compiler rejects; earlier silent exit-1 was the known non-TTY stdout issue). Verified: mConStr1 racers win (1/5); mConStr0 racers fail with SCRIPT_FAILURE before submission. The 0.4.0 "known limitation" note is superseded by this release.

## [0.4.0] - 2026-12-18

### Added

- Pattern comparison mode (`patterns`): single shared UTxO vs fan-out shards vs batched outputs, with table + JSON report.
- Mempool visibility: grace re-probe distinguishes rejected-at-admission / queued-but-slow (`late` flag, `lateIncluded`) / silently dropped (`notIncluded`); `--grace-ms`.
- Auction-style business-contract fixture (`contracts/auction-box`) + `--fixture-kind auction` + `loadBlueprintAuctionBox` (mConStr1 bid-redeemer convention), verified on-chain.
- Verdict & gate mode (`--verdict`, `--gate-*`), metrics unit tests, pattern unit tests, late-inclusion unit tests; PR-triggered CI.

### Known limitations

- Mesh 2.x `Data` union has no Int/Bytes variants → value-carrying datums (e.g. auction min-bid) are not expressible through Mesh's typed API.
- Action-gating inside the auction validator (accept only mConStr1) fails silently in the pinned Aiken build on Constr patterns (repro in the fixture comment); its UPLC is currently identical to the claim box. Contention measurement is unaffected.

## [0.3.0] - 2026-12-18

Public release.

### Added

- `script-race` mode: N wallets race to claim ONE Plutus script box (language-agnostic CIP-57 fixtures; Aiken + OpShin proven on-chain in CI).
- Regression test suite (19 cases: rejection classification, inference pass, faucet-failure messaging) wired into CI as a phase.
- Open-source standards: MIT LICENSE, CONTRIBUTING, SECURITY, issue + PR templates, README badges, AGENTS.md operating guide, examples/ recipes.
- `aiken.lock` for deterministic fixture builds; package metadata (repository/bugs/keywords).

### Fixed

- Rejection classification: `MempoolConflict` label for Yaci's explicit CONFLICT rejections (was mislabeled `MempoolCapacity`); error-detail cap 500→800 chars so the node's reason stays visible (CI now labels losers explicitly `BadInputsUTxO` instead of relying on inference).
- `--settle-timeout` no longer double-used as the setup effect-wait (setup gets its own 60s budget).
- `--system-start` contradicting the devnet genesis is refused loudly (was silently accepted → misleading measurements).
- Faucet top-up failures now fail fast with cause + reset command (was raw 500 JSON).
- CI issues page: previous `ci-results` issues auto-closed; only the latest run stays open.

### Verified

- CI live-test 16/16 phases green on the release HEAD (run #30; run #29 was a CI-infra store-sync flake on identical code, re-run green).
- Local macOS arm64 on Node 22 and Node 20.20.2: all four modes, both fixture languages.
- Scale and edges: race 20 racers, load 20 wallets, script-race 10 racers × 3 runs; flag matrix and error paths exercised.

## [0.2.0] - 2026-12-18

- `script-race` mode + Aiken fixture; 15-phase CI harness; SPEC/README docs.

## [0.1.0] - 2026-12-18

- MVP: `race` + `load` modes, faucet top-up handling, rejection taxonomy, JSON/Markdown reports, CI harness.
