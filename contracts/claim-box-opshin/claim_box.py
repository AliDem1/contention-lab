from opshin.prelude import *


# Always-succeeding claim box — a contention fixture (OpShin / Python).
#
# Mirrors contracts/claim-box (Aiken): its whole purpose is to let N
# independent wallets race to spend the SAME script UTxO so
# contention-lab can measure who wins and why the others are rejected.
#
# Compiles to Plutus V3 (opshin 0.28.x). In OpShin a validator that does
# not fail validates the transaction — `pass` is the entire contract.
def validator(_: ScriptContext) -> None:
    pass
