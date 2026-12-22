"""Shared test vectors for CHECKMULTISIG (c4) and CHECKMULTISIGVERIFY (c5),
consensus.

The rule is P03's (docs/lotus/decisions/vm-semantics.md, "CHECKMULTISIG"):

    bitfield sig_1 ... sig_m key_1 ... key_n N(m) N(n) CHECKMULTISIG -> Boolean
    bitfield sig_1 ... sig_m key_1 ... key_n N(m) N(n) CHECKMULTISIGVERIFY ->

CHECKMULTISIG pushes true when every selected signature verifies and false
when any does not (of any size, the empty one included).
CHECKMULTISIGVERIFY pushes nothing and fails the script unless every one
verifies. A malformed key, count or bitfield is a script error under both.

Every vector is one spend of one coin by one witness. It gives the
transaction and the coin in wire form, the chain ID, the three P01 signing
messages of the invocation, the script and its arguments, whether the
invocation is valid, and its static charge on the approved schedule. The
node's unit tests and the reference model's tests read the same file and
must agree with every row.

This generator does not run the reference VM's evaluator or its cost pass. It builds and signs the
transactions with the reference model's encoding and signing modules, and
works out each expected result with the short rule written out below
(`rule`), and each charge with the closed formula in `charge`. Every case
also states the result it was written to show, and the generator stops if
`rule` disagrees with it.

Writes checkmultisig_vectors.json next to this file. Run from the reference
model's directory (the parent of this one), with blake3 1.0.11 and
coincurve 21.0.0:

    PYTHONPATH=. python3 vectors/gen_checkmultisig_vectors.py

tests/test_checkmultisig.py regenerates the vectors and requires the
committed file to be unchanged.
"""

import json
from pathlib import Path

from coincurve import PrivateKey, PublicKeyXOnly

from lotus_v2_reference.encoding import Output, Profile, encode_output
from lotus_v2_reference.signing import (
    Input, Transaction, TxProfile, Witness, encode_transaction, signing_message)
from lotus_v2_reference.vm import branch_leaf_hash

OUTPUT_FILE = Path(__file__).resolve().parent / "checkmultisig_vectors.json"

OPCODE = 0xC4
VERIFY_OPCODE = 0xC5
MAX_KEYS = 64
SIG_PRICE = 320          # one BIP340 signature check, verified in place
VERIFY_SIG_PRICE = 320   # one BIP340 signature check, deferred (a batch may hold one)
TX_PROFILE = TxProfile(256, 256, 256, 8192, 1024, 8192, 64)
OUTPUT_PROFILE = Profile(4, 6, 227, 8192)
CHAIN_ID = bytes(range(32))

SECRETS = [PrivateKey((i + 1).to_bytes(32, "big")) for i in range(MAX_KEYS)]
KEYS = [s.public_key_xonly.format() for s in SECRETS]
# BIP340 test vector 5: 32 bytes that are not the x coordinate of a point.
OFF_CURVE = bytes.fromhex(
    "eefdea4cdb677750a420fee807eacf21eb9898ae79b9768766e4faa04a2d4a34")


def num(value: int) -> bytes:
    return value.to_bytes(16, "little", signed=True)


def push(data: bytes) -> bytes:
    assert 1 <= len(data) <= 75
    return bytes([len(data)]) + data


def literal(value: int) -> bytes:
    """The shortest constant: ZERO, 1..16 as one byte, else a 16-byte push."""
    if value == 0:
        return b"\x00"
    if 1 <= value <= 16:
        return bytes([0x4D + value])
    return push(num(value))


def multisig_script(keys, m: int, n: int | None = None, suffix: bytes = b"",
                    opcode: int = OPCODE) -> bytes:
    n = len(keys) if n is None else n
    return (b"".join(push(k) for k in keys) + literal(m) + literal(n)
            + bytes([opcode]) + suffix)


def bitfield(n: int, selected) -> bytes:
    out = bytearray((n + 7) // 8)
    for i in selected:
        out[i // 8] |= 1 << (i % 8)
    return bytes(out)


def verifies(key: bytes, signature: bytes, messages) -> bool | None:
    """CHECKSIG's check of one pair: True, False, or None for a script error.

    The key is checked first: one that is not a curve point is a script
    error. A signature that is not 64 bytes, or 65 with mode 01 or 02, does
    not verify."""
    if len(key) != 32:
        return None
    try:
        parsed = PublicKeyXOnly(key)
    except ValueError:
        return None
    if len(signature) == 64:
        mode = 0
    elif len(signature) == 65 and signature[64] in (1, 2):
        mode = signature[64]
    else:
        return False
    try:
        return parsed.verify(signature[:64], messages[mode])
    except ValueError:
        return False


def rule(m: int, n: int, keys, signatures, field: bytes, messages) -> bool | None:
    """The CHECKMULTISIG rule: the Boolean pushed, or None for a script error.
    CHECKMULTISIGVERIFY succeeds exactly when this is True."""
    if not 1 <= n <= MAX_KEYS or not 1 <= m <= n:
        return None
    if len(keys) != n or len(signatures) != m:
        return None  # stack underflow, or operands the script did not supply
    if any(len(key) != 32 for key in keys):
        return None
    if len(field) != (n + 7) // 8:
        return None
    bits = [i for i in range(8 * len(field)) if field[i // 8] >> (i % 8) & 1]
    if any(i >= n for i in bits) or len(bits) != m:
        return None
    checks = [verifies(keys[i], sig, messages) for i, sig in zip(bits, signatures)]
    if any(check is None for check in checks):
        return None
    return all(checks)


def charge(script: bytes, n_pushes: int, n_literals: int, m: int | None,
           extra: int = 0, price: int = SIG_PRICE) -> int:
    """Static charge on the approved schedule.

    One unit per script byte; two for each push or constant (one to
    dispatch, one for the started KiB of its result); `price` (SIG_PRICE,
    or VERIFY_SIG_PRICE for CHECKMULTISIGVERIFY) for each of the m
    signatures, or for MAX_KEYS when the counts are not constants;
    `extra` for any other instruction of the script.
    """
    signatures = MAX_KEYS if m is None else m
    return len(script) + 2 * (n_pushes + n_literals) + price * signatures + extra


def transaction(script: bytes, arguments=()):
    coin = Output(0, 2000, None, (branch_leaf_hash(script),), ((0,),))
    created = Output(0, 1000, None, (branch_leaf_hash(b"\x4e"),), ((0,),))
    witness = Witness(script, (), tuple(arguments))
    tx = Transaction(0, (Input(b"\x11" * 32, 0, 0xFFFFFFFF, 1, 0, (witness,)),),
                     (created,))
    return tx, coin


def messages_for(script: bytes):
    tx, coin = transaction(script)
    return {mode: signing_message(tx, TX_PROFILE, CHAIN_ID, (coin,), 0, 0, mode)
            for mode in (0, 1, 2)}


def sign(index: int, messages, mode: int = 0) -> bytes:
    signature = SECRETS[index].sign_schnorr(messages[mode], bytes(32))
    return signature + (bytes([mode]) if mode else b"")


def build():
    cases = []

    def add(name, script, arguments, valid, cost, note, pushed=None):
        tx, coin = transaction(script, arguments)
        messages = messages_for(script)
        cases.append({
            "name": name,
            "note": note,
            "script": script.hex(),
            "arguments": [a.hex() for a in arguments],
            "valid": valid,
            "pushed": pushed,
            "static_cost": cost,
            "transaction": encode_transaction(tx, TX_PROFILE).hex(),
            "coin": encode_output(coin, OUTPUT_PROFILE).hex(),
            "messages": [messages[mode].hex() for mode in (0, 1, 2)],
        })

    def plain(name, n, selected, note, *, m=None, keys=None, signers=None,
              modes=None, field=None, signatures=None, suffix=b"", expect=True,
              extra=0, verify=False):
        """`<key>*n <m> <n> c4 [suffix]` spent by `selected` (key indexes);
        with `verify`, `<key>*n <m> <n> c5 TRUE`.

        `expect` is the Boolean the case was written to show CHECKMULTISIG
        push, or None for a script error.
        """
        keys = KEYS[:n] if keys is None else keys
        m = len(selected) if m is None else m
        given, given_field = signatures, field
        if verify:
            assert suffix == b""
            suffix, extra = b"\x4e", extra + 2
        script = multisig_script(keys, m, n, suffix,
                                 VERIFY_OPCODE if verify else OPCODE)
        messages = messages_for(script)
        signers = selected if signers is None else signers
        modes = [0] * len(signers) if modes is None else modes
        if signatures is None:
            signatures = [sign(i, messages, mode) for i, mode in zip(signers, modes)]
        field = bitfield(n, selected) if field is None else field
        outcome = rule(m, n, keys, signatures, field, messages)
        assert outcome == expect, (name, outcome, expect)
        if verify:
            valid = outcome is True
        elif suffix == b"":
            valid = outcome is True
        elif suffix == b"\x9c":            # NOT
            valid = outcome is False
        elif suffix == b"\x65\x4e":        # VERIFY TRUE
            valid = outcome is True
        else:
            raise AssertionError(suffix)
        cost = charge(script, len(keys), 2, m if 1 <= m <= n <= MAX_KEYS else None,
                      extra, VERIFY_SIG_PRICE if verify else SIG_PRICE)
        add(name, script, [field, *signatures], valid, cost, note,
            None if outcome is None or verify else outcome)
        # The VERIFY form of each case with constant counts in range (after
        # counts that are not, the size pass no longer knows the stack, and
        # TRUE is charged as for any unknown stack).
        if not verify and suffix == b"" and 1 <= m <= n <= MAX_KEYS:
            plain(name + ", VERIFY opcode", n, selected, "", m=m, keys=keys,
                  signers=signers, modes=modes, field=given_field,
                  signatures=given, expect=expect, extra=extra, verify=True)

    # --- valid spends, by shape -------------------------------------------
    plain("1-of-1", 1, [0], "the smallest multisig")
    for i in range(2):
        plain(f"1-of-2 key {i + 1}", 2, [i], "either key alone")
    for pair in ([0, 1], [0, 2], [1, 2]):
        plain("2-of-3 keys " + "+".join(str(i + 1) for i in pair), 3, pair,
              "every pair of a 2-of-3")
    plain("3-of-5", 5, [0, 2, 4], "")
    plain("8-of-8", 8, list(range(8)), "a full one-byte bitfield, ff")
    plain("5-of-9", 9, [0, 3, 6, 7, 8], "a two-byte bitfield using bit 8")
    plain("11-of-15", 15, [0, 1, 2, 4, 5, 7, 8, 10, 11, 13, 14], "")
    plain("15-of-15", 15, list(range(15)), "")
    plain("16-of-16", 16, list(range(16)), "the largest counts with one-byte constants")
    plain("17-of-17", 17, list(range(17)), "counts above 16 are 16-byte pushes")
    plain("1-of-64 last key", 64, [63], "the most keys; the highest bit of an 8-byte bitfield")
    plain("33-of-64", 64, list(range(0, 64, 2)) + [63], "")
    plain("64-of-64", 64, list(range(64)), "the most keys and the most signatures")

    # --- signing modes ------------------------------------------------------
    plain("2-of-3 both mode 01", 3, [0, 1], "65-byte signatures, own input and all outputs",
          modes=[1, 1])
    plain("2-of-3 both mode 02", 3, [1, 2], "65-byte signatures, own input and its paired output",
          modes=[2, 2])
    plain("2-of-3 modes 00 and 01", 3, [0, 2], "each signature names its own mode",
          modes=[0, 1])
    plain("3-of-3 modes 00 01 02", 3, [0, 1, 2], "", modes=[0, 1, 2])

    # --- keys ---------------------------------------------------------------
    duplicate = [KEYS[0], KEYS[0], KEYS[1]]
    plain("duplicate key, both positions selected", 3, [0, 1],
          "positions are counted, not keys: the same key in two positions needs "
          "a signature for each, and the same signature serves both",
          keys=duplicate, signers=[0, 0])
    plain("duplicate key, one position selected", 3, [1, 2], "",
          keys=duplicate, signers=[0, 1])
    plain("unselected key is not a curve point", 3, [0, 2],
          "only a selected key is parsed as a point; an unselected key need "
          "only be 32 bytes", keys=[KEYS[0], OFF_CURVE, KEYS[2]])
    plain("selected key is not a curve point", 3, [0, 1],
          "CHECKSIG's rule: a script error", keys=[KEYS[0], OFF_CURVE, KEYS[2]],
          signatures=None, signers=[0, 1], expect=None)
    plain("unselected key is 33 bytes", 3, [0, 2], "every key must be 32 bytes",
          keys=[KEYS[0], b"\x02" + KEYS[1], KEYS[2]], expect=None)
    plain("unselected key is 31 bytes", 3, [0, 2], "every key must be 32 bytes",
          keys=[KEYS[0], KEYS[1][:31], KEYS[2]], expect=None)

    # --- the bitfield ---------------------------------------------------------
    plain("bitfield one byte too long", 3, [0, 1], "length must be exactly ceil(n/8)",
          field=b"\x03\x00", expect=None)
    plain("bitfield one byte too short", 9, [0, 1], "length must be exactly ceil(n/8)",
          m=2, field=b"\x03", expect=None)
    script = multisig_script(KEYS[:3], 2)
    messages = messages_for(script)
    two = [sign(0, messages), sign(1, messages)]
    plain("bitfield empty", 3, [0, 1], "", field=b"", expect=None)
    plain("bitfield is a 16-byte number", 3, [0, 1], "it is bytes, not N", field=num(3),
          expect=None)
    plain("bit at n set", 3, [0, 1], "bits at or above n must be zero; bit 3 with n = 3",
          field=b"\x0b", expect=None)
    plain("bit at n set, right count", 3, [0], "bit 3 set in place of a key, popcount still m",
          m=2, field=b"\x09", signatures=two, expect=None)
    plain("top bit of last byte set", 9, [0, 1], "bit 15 with n = 9",
          field=b"\x03\x80", expect=None)
    plain("fewer bits than m", 3, [0], "popcount must equal m", m=2, field=b"\x01",
          signatures=two, expect=None)
    plain("more bits than m", 3, [0, 1, 2], "popcount must equal m", m=2, field=b"\x07",
          signatures=two, expect=None)
    plain("no bits set", 3, [], "popcount must equal m", m=2, field=b"\x00",
          signatures=two, expect=None)

    # --- signatures against the wrong keys ---------------------------------
    plain("signatures in the wrong order", 3, [0, 2],
          "signatures answer the selected keys in ascending key order",
          signers=[2, 0], expect=False)
    plain("signature for an unselected key", 3, [0, 1],
          "keys 1 and 3 signed, the bitfield names keys 1 and 2", signers=[0, 2],
          expect=False)
    plain("bitfield names the wrong pair", 3, [1, 2],
          "keys 1 and 2 signed, the bitfield names keys 2 and 3", signers=[0, 1],
          expect=False)
    script = multisig_script(KEYS[:3], 2)
    messages = messages_for(script)
    flipped = bytearray(sign(1, messages))
    flipped[10] ^= 1
    plain("one signature altered", 3, [0, 1], "every selected signature must verify: false",
          signatures=[sign(0, messages), bytes(flipped)], expect=False)
    other = messages_for(multisig_script(KEYS[:3], 2, suffix=b"\x9c"))
    plain("signature over another script", 3, [0, 1],
          "the message commits to the script",
          signatures=[sign(0, messages), sign(1, other)], expect=False)
    plain("same signature twice for two keys", 3, [0, 1], "",
          signatures=[sign(0, messages), sign(0, messages)], expect=False)

    # --- signatures that do not verify ----------------------------------------
    plain("all signatures 64 zero bytes", 3, [0, 1], "64 zero bytes is an ordinary "
          "signature that does not verify: false, and the script fails on a false "
          "final stack", signatures=[bytes(64), bytes(64)], expect=False)
    plain("all signatures 64 zero bytes, NOT", 3, [0, 1], "false is pushed cleanly",
          signatures=[bytes(64), bytes(64)], suffix=b"\x9c", expect=False, extra=3)
    plain("all signatures 64 zero bytes, VERIFY opcode", 3, [0, 1], "",
          signatures=[bytes(64), bytes(64)], expect=False, verify=True)
    plain("one signature altered, NOT", 3, [0, 1], "one failing signature is enough "
          "for false", signatures=[sign(0, messages), bytes(flipped)], suffix=b"\x9c",
          expect=False, extra=3)
    plain("one signature altered, VERIFY opcode", 3, [0, 1], "",
          signatures=[sign(0, messages), bytes(flipped)], expect=False, verify=True)
    plain("1-of-1 empty signature, NOT", 1, [0], "", signatures=[b""], suffix=b"\x9c",
          expect=False, extra=3)
    plain("failing signature, selected key is not a curve point", 3, [0, 1],
          "the key is still checked: a script error",
          keys=[KEYS[0], OFF_CURVE, KEYS[2]], signatures=[bytes(64), bytes(64)],
          suffix=b"\x9c", expect=None, extra=3)
    plain("first signature fails, second selected key is not a curve point", 3, [0, 1],
          "every selected key is checked, after a signature that does not verify",
          keys=[KEYS[0], OFF_CURVE, KEYS[2]], signatures=[b"", b""],
          suffix=b"\x9c", expect=None, extra=3)
    plain("65 zero bytes, NOT", 3, [0, 1], "65 bytes ending 00 does not verify",
          signatures=[bytes(65), bytes(65)], suffix=b"\x9c", expect=False, extra=3)

    # --- malformed signatures -------------------------------------------------
    good = sign(0, messages)
    for label, bad in (("empty", b""), ("63 bytes", bytes([0x11]) * 63),
                       ("66 bytes", bytes([0x11]) * 66),
                       ("65 bytes mode 00", bytes([0x11]) * 64 + b"\x00"),
                       ("65 bytes mode 03", bytes([0x11]) * 64 + b"\x03")):
        plain(f"second signature {label}", 3, [0, 1], "CHECKSIG's rule: false",
              signatures=[good, bad], suffix=b"\x9c", expect=False, extra=3)
        plain(f"second signature {label}, VERIFY opcode", 3, [0, 1], "",
              signatures=[good, bad], expect=False, verify=True)
    plain("VERIFY form", 3, [0, 2], "CHECKMULTISIG VERIFY TRUE", suffix=b"\x65\x4e",
          extra=4)

    # --- counts -----------------------------------------------------------------
    plain("m is zero", 3, [], "m must be at least 1", m=0, field=b"\x00",
          signatures=[], expect=None)
    script = b"".join(push(k) for k in KEYS[:3]) + literal(2) + b"\x4d" + bytes([OPCODE])
    add("n is negative", script, [b"\x03", *two], False,
        charge(script, 3, 2, None), "n must be at least 1")
    script = literal(0) + literal(0) + bytes([OPCODE])
    add("n is zero", script, [b""], False, charge(script, 0, 2, None),
        "n must be at least 1")
    plain("m exceeds n", 3, [0, 1, 2], "m must be at most n", m=4, field=b"\x07",
          signatures=[sign(i, messages_for(multisig_script(KEYS[:3], 4))) for i in range(3)]
          + [bytes(64)], expect=None)
    script = b"".join(push(k) for k in KEYS) + push(KEYS[0]) + literal(1) + literal(65) \
        + bytes([OPCODE])
    add("n is 65", script, [bitfield(65, [0]), sign(0, messages_for(script))], False,
        charge(script, 65, 2, None), "n must be at most 64")

    # --- the stack ----------------------------------------------------------------
    script = multisig_script(KEYS[:3], 2)
    messages = messages_for(script)
    add("bitfield missing", script, [sign(0, messages), sign(1, messages)], False,
        charge(script, 3, 2, 2), "stack underflow: m signatures and no bitfield")
    add("one signature missing", script, [b"\x03", sign(0, messages)], False,
        charge(script, 3, 2, 2), "stack underflow")
    script = multisig_script(KEYS[:2], 2, 3)
    messages = messages_for(script)
    add("one key missing", script, [b"\x03", sign(0, messages), sign(1, messages)], False,
        charge(script, 2, 2, 2),
        "n = 3 with two keys in the script: the last signature is read as a key")
    script = multisig_script(KEYS[:3], 2, suffix=b"\x79\x4e")   # DROP TRUE
    messages = messages_for(script)
    add("extra argument beneath", script,
        [b"\x99", bitfield(3, [0, 1]), sign(0, messages), sign(1, messages)], False,
        charge(script, 3, 2, 2, extra=2 + 2),
        "CHECKMULTISIG takes exactly its operands; what is left fails the clean stack")

    # --- counts that are not constants ----------------------------------------------
    # <keys> 1 1 ADD 3 c4: m is computed, so the charge is for 64 signatures.
    script = b"".join(push(k) for k in KEYS[:3]) + b"\x4e\x4e\x9e" + literal(3) + bytes([OPCODE])
    messages = messages_for(script)
    add("computed m", script, [bitfield(3, [0, 2]), sign(0, messages), sign(2, messages)],
        True, charge(script, 3, 3, None, extra=3),
        "m = 1 + 1 is not a constant: valid, and charged for 64 signatures",
        True)
    # <keys> 2 3 NOP c4: the counts are constants but not the two instructions before.
    script = b"".join(push(k) for k in KEYS[:3]) + literal(2) + literal(3) + b"\x60" \
        + bytes([OPCODE])
    messages = messages_for(script)
    add("NOP between the counts and the opcode", script,
        [bitfield(3, [0, 2]), sign(0, messages), sign(2, messages)], True,
        charge(script, 3, 2, None, extra=1),
        "the counts must be the two instructions just before the opcode to be "
        "read as constants: valid, and charged for 64 signatures", True)
    # Counts as 16-byte pushes are constants too.
    script = b"".join(push(k) for k in KEYS[:3]) + push(num(2)) + push(num(3)) + bytes([OPCODE])
    messages = messages_for(script)
    add("counts as 16-byte pushes", script,
        [bitfield(3, [0, 2]), sign(0, messages), sign(2, messages)], True,
        charge(script, 3, 2, 2), "a 16-byte push is a constant", True)

    # --- the script the Lotus compiler emits ------------------------------------------
    # A method `spend(signers, sig_1 .. sig_m)` whose body is
    # `require(checkmultisig(signers, sig_1 .. sig_m, pk_1 .. pk_n));` copies its
    # m + 1 arguments (N(m) PICK each), pushes the keys and the counts, runs
    # CHECKMULTISIGVERIFY, drops the arguments and leaves TRUE. The compiler's
    # tests compile that source with these keys and require these bytes and
    # this charge.
    def compiled(name, n, selected, note, *, signers=None, expect=True):
        m = len(selected)
        copies = (literal(m) + b"\x7d") * (m + 1)
        script = (copies + multisig_script(KEYS[:n], m, opcode=VERIFY_OPCODE)
                  + b"\x79" * (m + 1) + b"\x4e")
        messages = messages_for(script)
        signers = selected if signers is None else signers
        signatures = [sign(i, messages) for i in signers]
        field = bitfield(n, selected)
        outcome = rule(m, n, KEYS[:n], signatures, field, messages)
        assert outcome == expect, (name, outcome, expect)
        # Each PICK and each DROP is charged 2.
        cost = charge(script, n, (m + 1) + 2 + 1, m, extra=2 * 2 * (m + 1),
                      price=VERIFY_SIG_PRICE)
        add(name, script, [field, *signatures], outcome is True, cost, note)

    compiled("compiler 2-of-3 keys 1+3", 3, [0, 2],
             "the compiler's output for a 2-of-3 checkmultisig contract")
    compiled("compiler 2-of-3 wrong pair", 3, [0, 1], "", signers=[0, 2], expect=False)
    compiled("compiler 3-of-5 keys 2+3+5", 5, [1, 2, 4],
             "the compiler's output for a 3-of-5 checkmultisig contract")

    return {
        "generator": "vectors/gen_checkmultisig_vectors.py",
        "rule": "bitfield sig_1 ... sig_m key_1 ... key_n N(m) N(n) CHECKMULTISIG -> Boolean; "
                "1 <= m <= n <= 64; bitfield is ceil(n/8) bytes, bit i (byte i/8, bit i%8) "
                "selects key_(i+1), no bit at or above n, exactly m bits; signatures answer "
                "the selected keys in ascending order through CHECKSIG's check; true when "
                "all verify, false when any does not; a malformed key, count or bitfield "
                "is a script error. CHECKMULTISIGVERIFY takes the same operands, pushes "
                "nothing, and fails the script unless the result is true",
        "consensus": True,
        "opcode": "c4",
        "verify_opcode": "c5",
        "chain_id": CHAIN_ID.hex(),
        "tx_profile": [256, 256, 256, 8192, 1024, 8192, 64],
        "signature_price": SIG_PRICE,
        "verify_signature_price": VERIFY_SIG_PRICE,
        "max_keys": MAX_KEYS,
        "cases": cases,
    }


def render(data) -> str:
    return json.dumps(data, indent=1) + "\n"


def main() -> int:
    OUTPUT_FILE.write_text(render(build()), encoding="utf-8")
    print(f"wrote {OUTPUT_FILE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
