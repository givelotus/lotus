"""Check a planned wire against the reference: signing messages and script runs.

stdin: {"wire": hex, "chain": hex, "coins": [coin | null per input],
        "messages": [[input, witness, mode, delta_hex | null], ...],
        "run": [[input, witness], ...]}
stdout: {"messages": [hex | "error: ..."], "run": [{"status": ..., "error": ...}]}
"""
import json
import sys

from lotus_v2_reference.encoding import Output
from lotus_v2_reference.signing import SigningError, TxProfile, decode_transaction, signing_message
from lotus_v2_reference.vm import ASSIGNED, VMError, VMProfile, UnsupportedFeature, evaluate
from lotus_v2_reference.vm_context import authenticated_context

case = json.load(sys.stdin)
profile = TxProfile(16, 16, 16, 8192, 16, 8192, 64)
vm_profile = VMProfile(8192, 16, 8192, 128, 64, 65536, 32, 1000000, 1, {op: 1 for op in ASSIGNED})


def coin(item):
    if item is None:
        return None
    token = item.get("tokenId")
    return Output(item["flags"], int(item["value"]), None if token is None else bytes.fromhex(token),
                  tuple(bytes.fromhex(r) for r in item["branches"]), tuple(tuple(p) for p in item["paths"]))


tx = decode_transaction(bytes.fromhex(case["wire"]), profile)
chain = bytes.fromhex(case["chain"])
resolved = tuple(coin(c) for c in case["coins"])
messages = []
for i, j, mode, delta in case.get("messages", []):
    try:
        messages.append(signing_message(tx, profile, chain, resolved, i, j, mode,
                                        None if delta is None else bytes.fromhex(delta)).hex())
    except SigningError as exc:
        messages.append(f"error: {exc}")
runs = []
for i, j in case.get("run", []):
    witness = tx.inputs[i].witnesses[j]
    try:
        invocation, signing = authenticated_context(tx, profile, chain, resolved, i, j)
        result = evaluate(witness.script, witness.arguments, vm_profile, invocation=invocation, signing=signing,
                          input_count=len(tx.inputs), output_count=len(tx.outputs))
        runs.append({"status": "accepted", "stack": [x.hex() for x in result.stack]})
    except UnsupportedFeature as exc:
        runs.append({"status": "unsupported", "error": str(exc)})
    except (VMError, ValueError) as exc:
        runs.append({"status": "rejected", "error": str(exc)})
print(json.dumps({"messages": messages, "run": runs}))
