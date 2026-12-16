"""Verdicts of the reference VM for the node's SHRINCS differential test.

Reads lines `mode pubkey msg ctx sig` (hex, `-` for empty; `mode` the raw
stack element) and prints, per line, the four verdicts of
test_lotus_shrincs --stdin: the verifier (1/0, - for an operand it does not
take), CHECKSHRINCS (T/F/E), CHECKSHRINCSVERIFY (O/X) twice (the reference
has no batch; its single check stands for both). Run from
tools/lotus-v2-reference:

    PYTHONPATH=. .venv/bin/python vectors/shrincs_stdin.py
"""

import sys

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.shrincs import verify
from lotus_v2_reference.vm import VMError, evaluate

PROFILE = approved_vm_profile()


def ok(script, args):
    try:
        return evaluate(script, args, PROFILE).success
    except VMError:
        return False


def verdicts(mode, pk, msg, ctx, sig):
    args = (sig, msg, ctx, pk, mode)
    small = 16 <= len(mode) <= 1024 and mode[0] <= 2 and not any(mode[1:])
    direct = "-"
    if small and len(pk) == 48 and len(ctx) <= 255:
        direct = "1" if verify(msg, sig, ctx, pk, mode[0]) else "0"
    try:
        evaluate(bytes([0xFB, 0x79, 0x4E]), args, PROFILE)
        plain = "T" if ok(bytes([0xFB]), args) else "F"
    except VMError:
        plain = "E"
    v = "O" if ok(bytes([0xFC, 0x4E]), args) else "X"
    return f"{direct} {plain} {v} {v}"


def main():
    out = []
    for line in sys.stdin:
        fields = [b"" if f == "-" else bytes.fromhex(f) for f in line.split()[:5]]
        out.append(verdicts(*fields))
    sys.stdout.write("\n".join(out) + "\n")


if __name__ == "__main__":
    main()
