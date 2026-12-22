"""Shared test vectors for POPCOUNT (0x97), KECCAK256 (0xb7), and SHA3_256 (0x84).

Each row is a script that runs the opcode on its argument and compares the
result with the expected value (EQUAL), with the static charge the approved
schedule gives it, which the reference model also meters. KECCAK256 digests
are Ethereum's Keccak-256 (padding 0x01): the empty string and "abc" are the
well-known values; patterned inputs (byte i = 7i + 3 mod 256) sit on each
side of the 136-byte rate and reach the 8,192-byte element limit. The
digests were checked against @noble/hashes keccak_256 and the node's C++.

Writes popcount_keccak_vectors.json next to this file. Run from
tools/lotus-v2-reference:

    PYTHONPATH=. python3 vectors/gen_popcount_keccak_vectors.py
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.keccak import keccak256, sha3_256
from lotus_v2_reference.vm import decode, evaluate, number
from lotus_v2_reference.vm_cost import static_size_cost

OUTPUT_FILE = Path(__file__).resolve().parent / "popcount_keccak_vectors.json"
OP_POPCOUNT, OP_KECCAK256, OP_SHA3_256, OP_EQUAL = 0x97, 0xB7, 0x84, 0x91

# Independent FIPS 202 / NIST CAVP SHA3-256 vectors.
SHA3_KNOWN = {
    b"": "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a",
    b"abc": "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532",
    b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq":
        "41c0dba2a9d6240849100376a8235e2c82e1b9998a999e21db32dd97496d3376",
    b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu":
        "916f6061fe879741ca6469b43971dfdb28b1a32dc36cb3254e812be27aad1d18",
}

# Independent of the reference module: digests from @noble/hashes.
KNOWN = {
    b"": "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    b"abc": "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
}
PATTERNED = {
    1: "69c322e3248a5dfc29d73c5b0553b0185a35cd5bb6386747517ef7e53b15e287",
    55: "152cc5298108a3ec3a26e0c5aead9c2770c184a6bdf87eb087716b185c8e2238",
    56: "515efa1a7d43f655443dff20ec3f7e75e2af9ec2415ca813d21d0918a0e70fa2",
    135: "00ef96af9cf4b24c7f269d922294444a197d0a33638c2e56634c57e892103a8f",
    136: "742061bcad767ed4c4f5883b1dcb1aad11afdcc140dc469d953759b127b9f9ed",
    137: "e3371f61e770abf254c34239c3b0099ad90594507415bc81dd0a10b9692bbf2a",
    271: "4401c4afbe16ff911bdbf2d38e556e5b861f3fdf0f9d4306b1c46f6ae4f73584",
    272: "ac141fd7b0a0ffcd2e967254d508da3ec616596493c36fa304425647d90e6de5",
    273: "16192ea86793083e47731cb3c970600f04768414d92bc0540e54ce8607a0fce0",
    1000: "80cdc8dd52cbb3dbaea8f383209893fa2bb52efbd5aedbb4b26dcfe307fcdc9b",
    8192: "b499a8ae22745f96b4c9571c01eafe199d6b9196afb038ebaadd71151ccfc5d7",
}


def patterned(n: int) -> bytes:
    return bytes((7 * i + 3) & 0xFF for i in range(n))


def push_bytes(data: bytes) -> bytes:
    n = len(data)
    if n == 0:
        return b"\x4c\x00"
    if n <= 75:
        return bytes([n]) + data
    if n < 253:
        return b"\x4c" + bytes([n]) + data
    return b"\x4c\xfd" + n.to_bytes(2, "little") + data


def row(name: str, op: int, arg: bytes, expected: bytes) -> dict:
    script = bytes([op]) + push_bytes(expected) + bytes([OP_EQUAL])
    profile = approved_vm_profile()
    charge = static_size_cost(decode(script, profile), profile,
                              initial_sizes=(len(arg),),
                              script_length=len(script), input_count=1,
                              output_count=1)
    static_cost = len(script) * profile.structural_byte_cost + charge.cost
    result = evaluate(script, (arg,), profile)
    assert result.success and not result.automatic, name
    assert tuple(result.stack) == (number(1),), name
    assert result.charged_cost == static_cost, name
    return {"name": name, "opcode": f"{op:02x}", "script_hex": script.hex(),
            "args_hex": [arg.hex()], "result_hex": expected.hex(),
            "static_cost": static_cost}


def build() -> dict:
    keccak = []
    for data, digest in KNOWN.items():
        assert keccak256(data).hex() == digest
        keccak.append(row(f"keccak256 {data!r}", OP_KECCAK256, data,
                          bytes.fromhex(digest)))
    for n, digest in PATTERNED.items():
        data = patterned(n)
        assert keccak256(data).hex() == digest, n
        keccak.append(row(f"keccak256 patterned {n}", OP_KECCAK256, data,
                          bytes.fromhex(digest)))
    sha3 = []
    for data, digest in SHA3_KNOWN.items():
        assert sha3_256(data).hex() == digest
        assert hashlib.sha3_256(data).hexdigest() == digest
        label = data.decode() if len(data) <= 16 else f"len {len(data)}"
        sha3.append(row(f"sha3_256 {label!r}", OP_SHA3_256, data,
                        bytes.fromhex(digest)))
    for n in PATTERNED:
        data = patterned(n)
        digest = hashlib.sha3_256(data).hexdigest()
        assert sha3_256(data).hex() == digest, n
        sha3.append(row(f"sha3_256 patterned {n}", OP_SHA3_256, data,
                        bytes.fromhex(digest)))
    popcount = []
    for name, data in (("empty", b""), ("zero byte", b"\x00"), ("one", b"\x01"),
                       ("ff", b"\xff"), ("8001", b"\x80\x01"),
                       ("N(-1)", b"\xff" * 16), ("patterned 1000", patterned(1000)),
                       ("all ones 8192", b"\xff" * 8192),
                       ("zeros 8192", bytes(8192))):
        bits = sum(bin(b).count("1") for b in data)
        popcount.append(row(f"popcount {name}", OP_POPCOUNT, data, number(bits)))
    # Underflow is a script error in all three opcodes.
    errors = [{"name": "popcount empty stack", "script_hex": "974e", "args_hex": []},
              {"name": "keccak256 empty stack", "script_hex": "b74e", "args_hex": []},
              {"name": "sha3_256 empty stack", "script_hex": "844e", "args_hex": []}]
    return {"schema": "lotus/popcount-keccak-vectors/1",
            "opcodes": {"POPCOUNT": "97", "KECCAK256": "b7", "SHA3_256": "84"},
            "popcount": popcount, "keccak256": keccak, "sha3_256": sha3, "errors": errors}


if __name__ == "__main__":
    OUTPUT_FILE.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"wrote {OUTPUT_FILE}")
