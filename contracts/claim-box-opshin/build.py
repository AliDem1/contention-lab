"""Compile claim_box.py with OpShin and emit a CIP-57 blueprint (plutus.json).

CI runs this inside the fixture directory with the opshin venv:
    python build.py

The emitted blueprint is consumed by src/fixtures.ts (loadBlueprintClaimBox)
exactly like the Aiken blueprint — same CIP-57 shape, same loader.
"""

import json

from opshin.builder import build

contract = build("claim_box.py")
with open("plutus.json", "w") as f:
    json.dump(contract.blueprint, f, indent=2)
print("wrote plutus.json (CIP-57 blueprint, PlutusV3)")
