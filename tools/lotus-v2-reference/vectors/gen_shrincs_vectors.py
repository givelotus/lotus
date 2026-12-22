"""Shared vectors for SHRINCS in CHECKDATASIG(VERIFY) (0xbd / 0xc6) and
CHECKDATAMULTISIG(VERIFY) (0xfd / 0xfe) as algorithms 7 (either), 8 (stateful
only), and 9 (stateless only), with empty BIP 363 context.

Every signature is made by the pinned BIP 363 executable specification,
`vectors/_bip363_shrincs.py`, a byte-identical copy of
`bip-0363/impl/shrincs.py` at bitcoin/bips commit
0e04c857ad30c1fd26f7875e1981f64cf35f0c91 (BIP 363 v0.2.0), and every
verdict is that file's `shrincs_verify` with empty context and the algorithm's
mode rule (algorithm 8 refuses indicator 0xff, algorithm 9 any other indicator).

The valid set covers both paths, both tree shapes, leaf indexes of one to
four bytes, the deepest stateful signature (4,615 bytes, depth 255, both
leaves at that depth), and messages of 0 to 8,192 bytes. The invalid set
changes one thing in a valid case.

Writes shrincs_vectors.json next to this file; the node keeps a copy at
src/lotus_v2/vm_test/shrincs_vectors.json. Run from tools/lotus-v2-reference:

    PYTHONPATH=. .venv/bin/python vectors/gen_shrincs_vectors.py
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import _bip363_shrincs as shrincs  # noqa: E402

OUTPUT_FILE = HERE / "shrincs_vectors.json"
BIP_COMMIT = "0e04c857ad30c1fd26f7875e1981f64cf35f0c91"
EXPECTED_SHRINCS_SHA256 = "c52077fb67f1df92efee6bdbacecb6b286caf2c7f777543a455d9efe2d5010f4"


def seed(label: str) -> bytes:
    return hashlib.sha256(b"lotus/shrincs-vectors/" + label.encode()).digest() + \
        hashlib.sha256(b"lotus/shrincs-vectors/2/" + label.encode()).digest()[:16]


def message(label: str, size: int) -> bytes:
    out = b""
    counter = 0
    while len(out) < size:
        out += hashlib.sha256(f"{label}/{counter}".encode()).digest()
        counter += 1
    return out[:size]


def verdict(algorithm: int, msg: bytes, sig: bytes, pk: bytes) -> bool:
    if sig and algorithm == 8 and sig[0] == 0xFF:
        return False
    if sig and algorithm == 9 and sig[0] != 0xFF:
        return False
    return shrincs.shrincs_verify(msg, sig, b"", pk)


def main() -> None:
    digest = hashlib.sha256((HERE / "_bip363_shrincs.py").read_bytes()).hexdigest()
    assert digest == EXPECTED_SHRINCS_SHA256, digest

    keys = {}

    def key(name: str, shape: int, depth: int):
        if name not in keys:
            sk, pk = shrincs.shrincs_keygen(seed(name), bytes([shape, depth]))
            keys[name] = (sk, pk)
        return keys[name]

    valid = []

    def sign(name, keyname, shape, depth, ctr, algorithm, msg_size):
        sk, pk = key(keyname, shape, depth)
        msg = message(name + "/msg", msg_size)
        sig = shrincs.shrincs_sign(msg, b"", sk, ctr, None)
        assert isinstance(sig, bytes)
        assert verdict(algorithm, msg, sig, pk)
        valid.append({
            "name": name,
            "kind": "stateless" if sig[0] == 0xFF else "stateful",
            "algorithm": algorithm, "pubkey": pk.hex(), "msg": msg.hex(),
            "sig": sig.hex(),
        })

    U, B = shrincs.FXMSS_SHAPE_UNBALANCED, shrincs.FXMSS_SHAPE_BALANCED
    sign("uxmss_d4_ctr0", "u4", U, 4, 0, 7, 32)
    sign("uxmss_d4_ctr0_alg8", "u4", U, 4, 0, 8, 32)
    sign("uxmss_d4_ctr4_msg45", "u4", U, 4, 4, 8, 45)
    sign("uxmss_d4_stateless", "u4", U, 4, None, 7, 32)
    sign("uxmss_d4_stateless_alg9_msg45", "u4", U, 4, None, 9, 45)
    sign("uxmss_d4_stateless_empty_msg", "u4", U, 4, None, 9, 0)
    sign("bxmss_d3_ctr5", "b3", B, 3, 5, 8, 32)
    sign("bxmss_d8_ctr200_msg8192", "b8", B, 8, 200, 7, 8192)
    # Leaf indexes of one to four bytes and the deepest leaves: UXMSS of
    # depth 255. Counters 64 and up put the signing leaf below level 64.
    for ctr in (0, 31, 32, 63, 64, 200, 254, 255):
        sign(f"uxmss_d255_ctr{ctr}", "u255", U, 255, ctr, 7 if ctr % 2 else 8, 32)
    sign("uxmss_d255_ctr254_empty_msg", "u255", U, 255, 254, 7, 0)

    by_name = {v["name"]: v for v in valid}
    invalid = []

    def bad(name, base, algorithm=None, pk=None, msg=None, sig=None):
        v = by_name[base]
        case = {
            "name": name,
            "algorithm": v["algorithm"] if algorithm is None else algorithm,
            "pubkey": v["pubkey"] if pk is None else pk.hex(),
            "msg": v["msg"] if msg is None else msg.hex(),
            "sig": v["sig"] if sig is None else sig.hex(),
        }
        assert not verdict(case["algorithm"], bytes.fromhex(case["msg"]),
                           bytes.fromhex(case["sig"]),
                           bytes.fromhex(case["pubkey"])), name
        invalid.append(case)

    def flip(data: bytes, i: int, bit: int = 0) -> bytes:
        out = bytearray(data)
        out[i] ^= 1 << bit
        return bytes(out)

    sf = bytes.fromhex(by_name["uxmss_d4_ctr0"]["sig"])
    sl = bytes.fromhex(by_name["uxmss_d4_stateless"]["sig"])
    deep = bytes.fromhex(by_name["uxmss_d255_ctr254"]["sig"])
    pk4 = bytes.fromhex(by_name["uxmss_d4_ctr0"]["pubkey"])
    bad("stateful_flip_last_byte", "uxmss_d4_ctr0", sig=flip(sf, len(sf) - 1))
    bad("stateful_flip_randomizer", "uxmss_d4_ctr0", sig=flip(sf, 1))
    bad("stateful_flip_counter", "uxmss_d4_ctr0", sig=flip(sf, 19))
    bad("stateful_flip_chain", "uxmss_d4_ctr0", sig=flip(sf, 100, 7))
    bad("stateful_flip_leaf_index", "uxmss_d4_ctr0", sig=flip(sf, 17))
    bad("stateful_wrong_msg", "uxmss_d4_ctr0", msg=flip(bytes.fromhex(by_name["uxmss_d4_ctr0"]["msg"]), 0))
    bad("stateful_truncated", "uxmss_d4_ctr0", sig=sf[:-1])
    bad("stateful_trailing_byte", "uxmss_d4_ctr0", sig=sf + b"\x00")
    bad("stateful_indicator_plus_one", "uxmss_d4_ctr0", sig=bytes([sf[0] + 1]) + sf[1:])
    bad("stateful_indicator_ff", "uxmss_d4_ctr0", sig=b"\xff" + sf[1:])
    bad("stateful_leaf_index_out_of_range", "uxmss_d4_ctr0", sig=sf[:17] + b"\x02" + sf[18:])
    bad("stateful_wrong_sl_root", "uxmss_d4_ctr0", pk=flip(pk4, 16))
    bad("stateful_wrong_sf_root", "uxmss_d4_ctr0", pk=flip(pk4, 32))
    bad("stateful_wrong_pk_seed", "uxmss_d4_ctr0", pk=flip(pk4, 0))
    bad("alg9_refuses_stateful", "uxmss_d4_ctr0", algorithm=9)
    bad("deep_flip_auth_level_200", "uxmss_d255_ctr254", sig=flip(deep, 17 + 4 + 2 + 512 + 16 * 200))
    bad("deep_leaf_index_2", "uxmss_d255_ctr254", sig=deep[:17] + (2).to_bytes(4, "big") + deep[21:])
    bad("deep_truncated_16", "uxmss_d255_ctr254", sig=deep[:-16])
    bad("stateless_flip_last_byte", "uxmss_d4_stateless", sig=flip(sl, len(sl) - 1))
    bad("stateless_flip_randomizer", "uxmss_d4_stateless", sig=flip(sl, 1))
    bad("stateless_flip_fors", "uxmss_d4_stateless", sig=flip(sl, 17 + 1000))
    bad("stateless_flip_hypertree", "uxmss_d4_stateless", sig=flip(sl, 17 + 2240 + 3000))
    bad("stateless_truncated", "uxmss_d4_stateless", sig=sl[:-1])
    bad("stateless_trailing_byte", "uxmss_d4_stateless", sig=sl + b"\x00")
    bad("stateless_indicator_fe", "uxmss_d4_stateless", sig=b"\xfe" + sl[1:])
    bad("stateless_wrong_sf_root", "uxmss_d4_stateless", pk=flip(pk4, 47))
    bad("alg8_refuses_stateless", "uxmss_d4_stateless", algorithm=8)
    bad("empty_signature", "uxmss_d4_ctr0", sig=b"")
    bad("one_byte_signature", "uxmss_d4_ctr0", sig=b"\xff")

    # Sign once per path with a distinct key and a nonempty BIP 363
    # context. The VM always uses the empty context, even for profile 7.
    sk, pk = key("context", U, 2)
    msg = message("context/msg", 32)
    for path, ctr, algorithms in (("stateful", 0, (7, 8)),
                                  ("stateless", None, (7, 9))):
        sig = shrincs.shrincs_sign(msg, b"x", sk, ctr, None)
        assert shrincs.shrincs_verify(msg, sig, b"x", pk)
        for algorithm in algorithms:
            bad(f"nonempty_context_{path}_{algorithm}", "uxmss_d4_ctr0",
                algorithm=algorithm, pk=pk, msg=msg, sig=sig)

    out = {
        "spec": "BIP 363 v0.2.0",
        "bip_commit": BIP_COMMIT,
        "reference_sha256": EXPECTED_SHRINCS_SHA256,
        "valid": valid,
        "invalid": invalid,
    }
    OUTPUT_FILE.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {len(valid)} valid and {len(invalid)} invalid vectors")


if __name__ == "__main__":
    main()
