# 03 — Add a contract language (language-agnostic fixtures)

**The Cardano ledger only sees compiled UPLC scripts.** Aiken, OpShin, Scalus, PluTS, Marlowe — all emit Plutus scripts. `script-race` therefore doesn't care what language your contract is written in; it consumes any toolchain's output through one interchange format: a **[CIP-57 blueprint](https://cips.cardano.org/cip/CIP-57)** (`plutus.json`).

Verified live: **Aiken v1.1.24** (npm package; binary reports v1.1.19) and **OpShin v0.28.0** both race correctly in CI (run #18, all 15 phases green).

## What the loader needs

`src/fixtures.ts` → `loadBlueprintClaimBox(path)` reads:

| Field | Requirement |
|---|---|
| `validators[0].compiledCode` | hex of a **CBOR byte string wrapping the flat UPLC program** (the CIP-57 shape Mesh.js consumes). This is the only load-bearing field. |
| `validators[0].title` | optional label (falls back to `claim-box`) |
| script parameters | none expected (parameterless claim box) |
| datum / redeemer | the shipped fixtures are **datum-less** boxes claimed with an **empty-constructor redeemer** (`mConStr0 []`); the always-succeeding validator accepts any well-formed pair |

The script **address** is derived from `compiledCode` via Mesh (`resolvePlutusScriptAddress`) — you don't compute it yourself, and an incorrect blueprint `hash` field is ignored.

## Recipe A — Aiken (shipped, verified)

```bash
npm i -g @aiken-lang/aiken@1.1.24
cd contracts/claim-box && aiken build     # writes plutus.json (validators[0] = claim_box.spend)
cd ../.. && npx tsx src/cli.ts script-race --racers 5
```

The fixture validator is deliberately always-succeeding (a *contention* fixture, not a security test): `validators/claim_box.ak` accepts any datum/redeemer.

## Recipe B — OpShin / Python (shipped, verified)

```bash
python3 -m venv .venv && .venv/bin/pip install opshin==0.28.0
cd contracts/claim-box-opshin && ../.venv/bin/python build.py   # writes plutus.json
cd ../.. && npx tsx src/cli.ts script-race --racers 5 --fixture contracts/claim-box-opshin/plutus.json
```

`build.py` shows the canonical pattern for toolchains that don't emit CIP-57 directly: extract the compiled bytes (pycardano `to_cbor()`), normalize to the CIP-57 shape (unwrap CBOR tags, wrap the flat program), write `plutus.json`.

## Recipe C — Scalus / Scala (third language; recipe from scalus.org, not yet CI-verified)

Scalus emits CIP-57 blueprints natively ([docs](https://scalus.org/docs/smart-contracts/deploy)):

```bash
sbt new scalus3/validator.g8        # scaffold (or hello.g8 for minimal)
# define an always-succeeding PlutusV3 validator + a Contract object with its blueprint
sbt blueprint                        # aggregate plutus.json at the resource root
# (per-contract JSONs land under target/scala-*/resource_managed/main/META-INF/scalus/blueprints/;
#  sbt prints exact paths — point --fixture at the aggregate or a per-contract file)
npx tsx src/cli.ts script-race --racers 5 --fixture <project>/target/scala-*/resource_managed/main/plutus.json
```

CI cost note: Scalus needs a JVM + sbt (~2–4 min install/compile in CI) — that's why it's the documented *stretch* third language rather than a shipped fixture ([SPEC §6](../SPEC.md)). PRs welcome.

## Recipe D — any other toolchain (PluTS, Plinth, hand-rolled)

1. Produce the **flat program bytes** with your toolchain.
2. Wrap them in a CBOR byte string → hex → `compiledCode` (copy `cip57_compiled()` from `contracts/claim-box-opshin/build.py`).
3. Write a minimal `plutus.json`:

```json
{
  "preamble": { "title": "your-fixture", "version": "0.1.0", "plutusVersion": "v3" },
  "validators": [ { "title": "claim_box", "compiledCode": "<hex>" } ]
}
```

4. Run `script-race --fixture your/plutus.json`. That's it — no engine changes.

## Racing a REAL contract (datum + redeemer)

The shipped fixtures race *claim boxes* (datum-less, empty redeemer) because that isolates contention from contract logic. To race a real contract with datums/redeemers:

- `ScriptFixture` (in `src/fixtures.ts`) already carries `datum?: Data` and `redeemer: Data` — write a small loader beside `loadBlueprintClaimBox` that fills them from your contract's conventions (e.g. read datum/redeemer schemas from the CIP-57 blueprint), and point the engine at it.
- Keep the validator's failure modes out of the contention signal: if your contract *rejects* the race losers for business reasons, the taxonomy will show that (e.g. `ScriptFailure`) — which is itself useful, just label your runs accordingly.

## Honesty notes

- Devnet ≠ mainnet: single-node, no gossip. The tool measures *ledger-level* contention mechanics, which are topology-independent; reports state this.
- Only compiled-script contention is measured here. Mempool *policy* differences across node implementations (Yano vs Haskell cardano-node) can change rejection phrasing — the classifier maps known phrasings and labels anything else honestly (`other` + inference).
