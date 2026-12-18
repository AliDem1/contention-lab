use cardano/script_context.{ScriptContext}
use cardano/transaction.{OutputReference, Transaction}

/// A box that anyone can claim: the spend handler always succeeds.
///
/// This is a contention FIXTURE, not a security-sensitive contract: its whole
/// purpose is to let N independent wallets race to spend the SAME script UTxO
/// so contention-lab can measure who wins and why the others are rejected.
///
/// Compiled to Plutus V3 — like every Cardano validator regardless of source
/// language (Aiken, PluTS, OpShin, Scalus, Marlowe all emit UPLC). That is
/// what makes contention-lab language-agnostic: the ledger only ever sees the
/// compiled script, so any toolchain's output plugs into the same fixture.
validator claim_box {
  spend(_datum: Option<Data>, _redeemer: Data, _input: OutputReference, _self: Transaction) {
    True
  } else (_ctx: ScriptContext) {
    False
  }
}
