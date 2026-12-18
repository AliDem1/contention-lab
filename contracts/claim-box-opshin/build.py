"""Compile claim_box.py with OpShin and emit a CIP-57 blueprint (plutus.json).

opshin 0.28's build() returns a pycardano PlutusV3Script — no .blueprint
attribute (confirmed live, CI run #15) and no obvious bytes attribute either
(run #16 introspection: the object exposes CBOR serialization methods such as
to_cbor()/to_cbor_hex()).

CIP-57 mandates compiledCode = hex of a CBOR byte string wrapping the flat
program; that is the format Mesh.js consumes (proven with the Aiken blueprint,
runs #13–#16). This script extracts the compiled bytes via pycardano's
canonical accessors, normalizes them to the CIP-57 shape (unwrap CBOR tags,
wrap flat programs), and logs everything so CI issues stay self-diagnosing.
"""

import json

import cbor2

from opshin.builder import build

script = build("claim_box.py")
print("compiled object:", type(script))
print("mro:", [c.__name__ for c in type(script).__mro__])


def cip57_compiled(raw: bytes) -> bytes:
    """Normalize compiled script bytes to the CIP-57 compiledCode shape.

    Target: a CBOR byte string wrapping the flat UPLC program (e.g.
    '58ad0100003232...'). Accepts raw flat bytes, a CBOR byte string, or a
    CBOR-tagged serialization; returns canonically wrapped bytes.
    """
    try:
        obj = cbor2.loads(raw)
    except Exception:
        obj = None  # not valid CBOR -> raw flat program
    if obj is not None:
        while isinstance(obj, cbor2.CBORTag):
            obj = obj.value
        if isinstance(obj, (bytes, bytearray)):
            return cbor2.dumps(bytes(obj))
    return cbor2.dumps(raw)


raw = None
source = None
# Canonical pycardano accessors first (run #16 proved these exist).
for name in ("to_cbor", "to_cbor_hex"):
    fn = getattr(script, name, None)
    if callable(fn):
        try:
            value = fn()
            raw = bytes.fromhex(value) if isinstance(value, str) else bytes(value)
            source = name
            break
        except Exception as e:
            print(f"{name}() failed: {e}")
# Fallbacks: bytes-like coercion of the object itself.
if raw is None:
    for coerce_name, coerce in (
        ("bytes(script)", lambda: bytes(script)),
        ("bytes.fromhex(str(script))", lambda: bytes.fromhex(str(script).strip())),
    ):
        try:
            raw = coerce()
            source = coerce_name
            break
        except Exception:
            pass
if raw is None:
    raise SystemExit("could not extract compiled script bytes via any known accessor")

print(f"source: {source} -> {len(raw)} bytes, head={raw[:12].hex()}")
compiled = cip57_compiled(raw)
print("CIP-57 compiledCode head:", compiled.hex()[:16], "len:", len(compiled))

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
print("wrote plutus.json")
