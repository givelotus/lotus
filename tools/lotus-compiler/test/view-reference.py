"""Runs view scripts in the reference VM with no transaction context.

The reference VM accepts only a final stack of one true, so each case appends
a check: with "expect", `<expect> EQUALVERIFY N(1)` (accepted exactly when the
view's result is `expect`); without it, `DROP N(1)` (accepted exactly when the
view runs to one result). Reads [{"script", "args", "expect"?}] and prints one
{"status": "accepted" | "rejected" | "unsupported", "error"?} per case.
"""
import json
import sys

from lotus_v2_reference.encoding import encode_compact_size
from lotus_v2_reference.vm import ASSIGNED, UnsupportedFeature, VMError, VMProfile, evaluate

profile = VMProfile(8192 + 8200, 64, 8192, 1000, 1000, 1 << 20, 64, 1 << 40, 1, {op: 1 for op in ASSIGNED})


def push(data):
    if 1 <= len(data) <= 75:
        return bytes([len(data)]) + data
    return b"\x4c" + encode_compact_size(len(data)) + data


out = []
for case in json.load(sys.stdin):
    script = bytes.fromhex(case["script"])
    if "expect" in case:
        script += push(bytes.fromhex(case["expect"])) + b"\x92\x4e"
    else:
        script += b"\x79\x4e"
    try:
        evaluate(script, tuple(bytes.fromhex(a) for a in case["args"]), profile)
        out.append({"status": "accepted"})
    except UnsupportedFeature as exc:
        out.append({"status": "unsupported", "error": str(exc)})
    except (VMError, ValueError) as exc:
        out.append({"status": "rejected", "error": str(exc)})
print(json.dumps(out))
