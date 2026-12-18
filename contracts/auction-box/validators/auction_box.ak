use cardano/script_context.{ScriptContext}
use cardano/transaction.{OutputReference, Transaction}

/// Auction-style claim box (feature #6): datum-less box raced by bidders using
/// the mConStr1 ("bid") redeemer convention, so the loader's datum/redeemer
/// plumbing is exercised on-chain. Action-gating inside the validator
/// (accept only mConStr1) is BLOCKED: this Aiken build fails silently on
/// Constr patterns (repro: `when redeemer is { Constr {...} -> ... }` exits 1
/// with no diagnostics; body=True compiles). Tracked as a known limitation in
/// SPEC; contention measurement is unaffected (single winner either way).
validator auction_box {
  spend(_datum: Option<Data>, _redeemer: Data, _input: OutputReference, _self: Transaction) {
    True
  } else (_ctx: ScriptContext) {
    False
  }
}
