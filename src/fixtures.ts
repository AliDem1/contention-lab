/**
 * Script fixtures: compiled Plutus validators from ANY toolchain.
 *
 * The Cardano ledger only sees compiled UPLC scripts, so contention testing is
 * inherently language-agnostic: Aiken, PluTS, OpShin, Scalus and Marlowe all
 * emit Plutus scripts. A fixture = compiled script (CIP-57 blueprint or flat
 * hex) + the datum/redeemer conventions off-chain racers need.
 *
 * Phase 2 ships blueprint loaders: Aiken (verified live, run #13) and OpShin;
 * further toolchains (Scalus, PluTS, raw flat-script hex) drop in beside them
 * without touching the engine, as long as they emit CIP-57 blueprints.
 */

import { readFileSync } from "node:fs";
import {
  applyParamsToScript,
  resolvePlutusScriptAddress,
  type Data,
  type PlutusScript,
} from "@meshsdk/core";

export interface ScriptFixture {
  name: string;
  script: PlutusScript;
  /** Script address on the target network (0 = testnet/devnet). */
  address: string;
  /** Data shape boxes are locked with; undefined = datum-less box (V3). */
  datum?: Data;
  /** Redeemer every racer uses to spend the box. */
  redeemer: Data;
}

interface BlueprintValidator {
  title?: string;
  compiledCode?: string;
}

/**
 * Loads a CIP-57 blueprint (plutus.json) as a claim-box fixture — works for
 * any toolchain emitting CIP-57 (Aiken verified live; OpShin; Scalus planned):
 * parameterless script, datum-less boxes, empty-constructor redeemer.
 * The always-succeeding validator ignores datum and redeemer, so any
 * well-formed Data pair is accepted by the ledger.
 */
export function loadBlueprintClaimBox(blueprintPath: string, networkId = 0): ScriptFixture {
  let raw: { validators?: BlueprintValidator[] };
  try {
    raw = JSON.parse(readFileSync(blueprintPath, "utf8")) as { validators?: BlueprintValidator[] };
  } catch (e) {
    throw new Error(
      `Failed to read blueprint ${blueprintPath}: ${e instanceof Error ? e.message : String(e)}` +
        " — compile the fixture first (see contracts/*/build or aiken build).",
    );
  }
  const v = raw.validators?.[0];
  if (!v?.compiledCode) {
    throw new Error(`No compiled validator found in blueprint: ${blueprintPath}`);
  }
  const script: PlutusScript = {
    code: applyParamsToScript(v.compiledCode, []),
    version: "V3",
  };
  return {
    name: v.title ?? "claim-box",
    script,
    address: resolvePlutusScriptAddress(script, networkId),
    datum: undefined,
    redeemer: { alternative: 0, fields: [] }, // mConStr0([])
  };
}

/**
 * Auction-style fixture (feature #6): datum-less box raced with the mConStr1
 * ("bid") redeemer convention, exercising the loader's datum/redeemer
 * plumbing on-chain. Value-carrying datums are blocked by Mesh 2.x's Data
 * union (no Int/Bytes variants) — see SPEC limitations.
 */
export function loadBlueprintAuctionBox(blueprintPath: string, networkId = 0): ScriptFixture {
  const base = loadBlueprintClaimBox(blueprintPath, networkId);
  return {
    ...base,
    name: `${base.name}-auction`,
    datum: undefined,
    redeemer: { alternative: 1, fields: [] }, // mConStr1([]) = "bid"
  };
}
