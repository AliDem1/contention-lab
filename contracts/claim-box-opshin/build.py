"""Compile claim_box.py with OpShin and emit a CIP-57 blueprint (plutus.json).

opshin 0.28's build() returns a pycardano PlutusV3Script (the older
PlutusContract.blueprint API is gone — confirmed live in CI run #15), so this
script constructs the blueprint directly. CIP-57 mandates compiledCode = hex
of the CBOR-encoded flat script; that is the format Mesh.js consumes (proven
with the Aiken blueprint, runs #13–#15). We introspect the compiled object,
normalize the encoding, and log everything so CI issues stay self-diagnosing.

Run inside the fixture directory with the opshin venv active (CI does this):
    python build.py
"""

import json

import cbor2

from opshin.builder import build

script = build("claim_box.py")
print("compiled object:", type(script))
print("attributes:", [a for a in dir(script) if not a.startswith("_")])

# Locate the compiled program bytes under whichever attribute pycardano/opshin exposes.
raw = None
for attr in ("cbor", "program", "flat", "content", "script"):
    value = getattr(script, attr, None)
    if isinstance(value, (bytes, bytearray)):
        raw = bytes(value)
        print(f"using attribute .{attr}: {len(raw)} bytes, head={raw[:8].hex()}")
        break
if raw is None:
    raise SystemExit("could not locate compiled script bytes on the opshin build result")

# CIP-57 compiledCode = hex of a CBOR byte string wrapping the flat program.
# Flat UPLC starts with a version byte (0x01-0x03); CBOR byte-string headers
# are 0x40-0x5F — an unambiguous discriminator.
first = raw[0]
if 0x40 <= first <= 0x5F:
    compiled = raw
    print("input already CBOR-wrapped; using as-is")
else:
    compiled = cbor2.dumps(raw)
    print("wrapped flat program in a CBOR byte string for CIP-57 compiledCode")

# Note: the optional CIP-57 "hash" field is intentionally omitted — the
# contention-lab loader derives the script address via Mesh from compiledCode
# (same path as the verified Aiken fixture), and a wrong hash convention would
# be misleading. compiledCode is the load-bearing field.
blueprint = {
    "$schema": "https://cips.cardano.org/cips/cip57/schemas/plutus-blueprint.json",
    "preamble": {
        "title": "contention-lab/claim-box-opshin",
        "description": "Always-succeeding claim box (OpShin / Python) — contention fixture",
        "version": "0.1.0",
        "plutusVersion": "v3",
    },
    "validators": [
        {
            "title": "claim_box",
            "compiledCode": compiled.hex(),
        }
    ],
}
with open("plutus.json", "w") as f:
    json.dump(blueprint, f, indent=2)
print("wrote plutus.json — compiledCode head:", compiled.hex()[:16], "len:", len(compiled))
