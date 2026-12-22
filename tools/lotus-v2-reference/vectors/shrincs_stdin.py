"""Verdicts of the reference VM for the node's SHRINCS differential test.

Reads lines `alg pubkey msg sig` (hex, `-` for empty; `alg` the raw stack
element) and prints, per line, the four verdicts of
test_lotus_shrincs --stdin: the verifier (1/0, - for an operand it does not
take), CHECKDATASIG (T/F/E), CHECKDATASIGVERIFY (O/X) twice (the reference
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


def verdicts(alg, pk, msg, sig):
    args = (sig, msg, pk, alg)
    small = 16 <= len(alg) <= 1024 and alg[0] in (7, 8, 9) and not any(alg[1:])
    direct = "-"
    if small and len(pk) == 48:
        direct = "1" if verify(msg, sig, b"", pk, alg[0] - 7) else "0"
    try:
        evaluate(bytes([0xBD, 0x79, 0x4E]), args, PROFILE)
        plain = "T" if ok(bytes([0xBD]), args) else "F"
    except VMError:
        plain = "E"
    v = "O" if ok(bytes([0xC6, 0x4E]), args) else "X"
    return f"{direct} {plain} {v} {v}"


def main():
    out = []
    for line in sys.stdin:
        fields = [b"" if f == "-" else bytes.fromhex(f) for f in line.split()[:4]]
        out.append(verdicts(*fields))
    sys.stdout.write("\n".join(out) + "\n")


if __name__ == "__main__":
    main()
