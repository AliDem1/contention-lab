use aiken/builtin.{unconstr_index}
use cardano/script_context.{ScriptContext}
use cardano/transaction.{OutputReference, Transaction}

/// Auction-style claim box (feature #6): only the "bid" action constructor
/// (mConStr1) is accepted — action-dispatch validation as a real contract
/// would do. Data is an opaque prelude type in this Aiken generation, so the
/// constructor index is checked via the builtin unconstr_index (pattern
/// matching on Constr variants is not available; see SPEC limitations).
/// Datum-less box; contention among bidders decides the single winner.
validator auction_box {
  spend(_datum: Option<Data>, redeemer: Data, _input: OutputReference, _self: Transaction) {
    unconstr_index(redeemer) == 1
  } else (_ctx: ScriptContext) {
    False
  }
}
