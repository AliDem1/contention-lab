/**
 * Script-UTxO contention experiment.
 *
 * N independent funded wallets race to spend ONE script UTxO (a "claim box").
 * Unlike the key-clone race mode, no vault key is needed: the witness for a
 * Plutus spend is the redeemer, so every racer's transaction is independently
 * valid — the ledger admits exactly one and rejects the rest. This is the
 * realistic DeFi contention shape (auction claims, first-come-first-served boxes).
 *
 * Language-agnostic by design: the fixture is a compiled Plutus script loaded
 * from a CIP-57 blueprint, so validators from Aiken, PluTS, OpShin, Scalus or
 * Marlowe all work unchanged — the ledger only ever sees UPLC.
 */

import {
  TxBuilder,
  customNetwork,
  output,
  spend,
  type MeshWallet,
} from "@meshsdk/core";
import type { LabConfig } from "./config.js";
import { parseBig } from "./config.js";
import {
  sleep,
  topupWithRetry,
  utxoRef,
  type DevnetContext,
} from "./devnet.js";
import { type ScriptFixture } from "./fixtures.js";
import {
  SETUP_EFFECT_TIMEOUT_MS,
  classifyError,
  errorDetail,
  inferRaceLosses,
  waitInclusion,
  waitForValueUtxos,
  type Attempt,
  type Experiment,
} from "./race.js";
import { newMarkerAddress, newTestWallet } from "./wallets.js";

/** Opaque view of a Mesh BuiltTransaction (same shape as race.ts). */
interface MeshBuilt {
  sign: (opts?: unknown) => Promise<unknown>;
  submit: () => Promise<unknown>;
  txHash?: string;
}

interface PreparedRacer {
  racer: number;
  built: MeshBuilt;
  buildMs: number;
  signMs: number;
}

export async function runScriptRace(
  cfg: LabConfig,
  dev: DevnetContext,
  fixture: ScriptFixture,
): Promise<Experiment> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const provider = dev.provider;
  const boxValue = parseBig(cfg.targetValue) ?? 100_000_000n;
  const racerFunding = parseBig(cfg.racerFunding) ?? 50_000_000n;

  const network = customNetwork({
    systemStart: dev.systemStart,
    slotLengthMs: dev.slotLengthMs,
    epochLength: dev.epochLength,
  });
  const newBuilder = () => new TxBuilder({ network, provider });

  // --- Funder locks one box at the script address (datum-less, Plutus V3).
  const funder = await newTestWallet(provider);
  await topupWithRetry(provider, funder.address, boxValue + 20_000_000n);

  const lockTx = await newBuilder().build(
    output({ address: fixture.address, value: { lovelace: boxValue } }),
    { payer: funder.wallet },
  );
  await lockTx.sign({ signers: funder.wallet });
  await lockTx.submit();

  // --- Wait for the on-chain effect: the box UTxO exists at the script address.
  const [boxUtxo] = await waitForValueUtxos(
    provider,
    fixture.address,
    boxValue,
    1,
    SETUP_EFFECT_TIMEOUT_MS,
  );
  const boxRef = utxoRef(boxUtxo);

  // --- Markers (unique per racer, receive-only).
  const markers: string[] = [];
  for (let i = 0; i < cfg.racers; i++) markers.push(await newMarkerAddress(provider));

  // --- Independent racer wallets (serialized top-ups: the faucet races itself).
  const fresh = await Promise.all(
    Array.from({ length: cfg.racers }, () => newTestWallet(provider)),
  );
  for (const tw of fresh) {
    await topupWithRetry(provider, tw.address, racerFunding);
  }
  const racers: MeshWallet[] = fresh.map((tw) => tw.wallet);

  // --- BUILD + SIGN barrier: every racer targets the SAME box UTxO.
  const attempts: Attempt[] = [];
  const prepared: PreparedRacer[] = [];

  await Promise.all(
    Array.from({ length: cfg.racers }, async (_, i) => {
      const tBuild = performance.now();
      try {
        const builder = newBuilder();
        const built = (await builder.build(
          [
            spend.plutus({
              utxo: boxUtxo,
              script: fixture.script,
              redeemer: { data: fixture.redeemer },
            }),
            output({ address: markers[i], value: { lovelace: boxValue } }),
          ],
          { payer: racers[i] },
        )) as unknown as MeshBuilt;
        const buildMs = performance.now() - tBuild;
        const tSign = performance.now();
        await built.sign({ signers: racers[i] });
        const signMs = performance.now() - tSign;
        prepared.push({ racer: i, built, buildMs, signMs });
      } catch (e) {
        attempts.push({
          racer: i,
          target: -1,
          buildMs: 0,
          signMs: 0,
          submitMs: 0,
          outcome: "build-error",
          rawError: errorDetail(e),
          inclusion: { status: "n/a" },
        });
      }
    }),
  );

  if (prepared.length === 0) {
    throw new Error(`No racer transaction could be built (first error: ${attempts[0]?.rawError ?? "?"})`);
  }

  // --- SUBMIT burst (optional jitter).
  const burstStart = Date.now();
  const submitResults = await Promise.all(
    prepared.map(async (p) => {
      if (cfg.jitterMs > 0) await sleep(Math.random() * cfg.jitterMs);
      const t = performance.now();
      try {
        await p.built.submit();
        return { p, ok: true as const, submitMs: performance.now() - t, hash: p.built.txHash };
      } catch (e) {
        return { p, ok: false as const, submitMs: performance.now() - t, error: e };
      }
    }),
  );

  // --- SETTLE (parallel inclusion tracking) + classify + infer.
  const settled = await Promise.all(
    submitResults.map(async (r): Promise<Attempt> => {
      const base = {
        racer: r.p.racer,
        target: -1,
        buildMs: r.p.buildMs,
        signMs: r.p.signMs,
        submitMs: r.submitMs,
        txRef: boxRef,
      };
      if (!r.ok) {
        return {
          ...base,
          outcome: "rejected",
          reason: classifyError(r.error),
          rawError: errorDetail(r.error),
          inclusion: { status: "n/a" },
        };
      }
      if (!r.hash) {
        return {
          ...base,
          outcome: "accepted",
          inclusion: { status: "n/a" },
          rawError: "txHash unavailable after submit",
        };
      }
      const inclusion = await waitInclusion(provider, cfg.storeUrl, r.hash, cfg.settleTimeoutMs);
      return { ...base, outcome: "accepted", txHash: r.hash, inclusion };
    }),
  );

  attempts.push(...settled);
  inferRaceLosses(attempts);

  return {
    mode: "script-race",
    startedAt,
    durationMs: Date.now() - t0,
    submitWindowMs: Date.now() - burstStart,
    config: cfg,
    devnet: {
      systemStart: dev.systemStart,
      slotLengthMs: dev.slotLengthMs,
      epochLength: dev.epochLength,
      protocolMagic: dev.protocolMagic,
    },
    attempts,
  };
}
