"""Shared test vectors for Part A hash-based PQ primitives: WOTS_PK (0xb5) and
TWEAK_MERKLE (0xb6).

Vectors for BIP 363 (SHRINCS) stateful (UXMSS/BXMSS, 1..4 B leaf_index) and
stateless (d=5, h'=9, a=13, k=10) paths are generated directly from the pinned
BIP 363 v0.2.0 executable specification (`vectors/_bip363_shrincs.py`):
  - bitcoin/bips PR #2407: 0e04c857ad30c1fd26f7875e1981f64cf35f0c91
  - SHRINCS/shrincs-bip:   c0cccc61c02ab0973f7e33aa88db2a12091b5439
  - SHA-256:               c52077fb67f1df92efee6bdbacecb6b286caf2c7f777543a455d9efe2d5010f4

Writes pq_part_a_vectors.json next to this file. Run from tools/lotus-v2-reference:

    PYTHONPATH=. .venv/bin/python vectors/gen_pq_part_a_vectors.py
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from blake3 import blake3

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import _bip363_shrincs as shrincs  # noqa: E402

from lotus_v2_reference.approved_cost import approved_vm_profile  # noqa: E402
from lotus_v2_reference.vm import VMError, decode, evaluate, number  # noqa: E402
from lotus_v2_reference.vm_cost import static_size_cost  # noqa: E402

OUTPUT_FILE = HERE / "pq_part_a_vectors.json"
EXPECTED_SHRINCS_SHA256 = "c52077fb67f1df92efee6bdbacecb6b286caf2c7f777543a455d9efe2d5010f4"

OP_WOTS_PK = 0xB5
OP_TWEAK_MERKLE = 0xB6


def pack_wots_params(*, hash_alg: int, n: int, b: int, mode: int,
                     adrs_mode: int, target_sum: int = 0) -> int:
    n_code = 0 if n == 16 else 1
    w_code = {2: 0, 4: 1, 8: 2}[b]
    return (hash_alg | (n_code << 2) | (w_code << 3) | (mode << 5)
            | (adrs_mode << 7) | (target_sum << 9))


def pack_tm_params(*, hash_alg: int, n: int, adrs_mode: int, hash_leaf: int) -> int:
    n_code = 0 if n == 16 else 1
    return hash_alg | (n_code << 2) | (adrs_mode << 3) | (hash_leaf << 4)


def push_bytes(data: bytes) -> bytes:
    n = len(data)
    if n == 0:
        return b"\x4c\x00"
    if n <= 75:
        return bytes([n]) + data
    if n <= 255:
        return b"\x4c" + bytes([n]) + data
    raise ValueError(f"push_bytes only supports <= 255 bytes, got {n}")


def push_literal(value: int) -> bytes:
    if value == 0:
        return b"\x00"
    if value == -1:
        return b"\x4d"
    if 1 <= value <= 16:
        return bytes([0x4D + value])
    return b"\x10" + number(value)


def hash_n(hash_alg: int, n: int, data: bytes) -> bytes:
    if hash_alg == 0:
        return hashlib.sha256(data).digest()[:n]
    return blake3(data).digest()[:n]


def base_2b(data: bytes, b: int, out_len: int) -> list[int]:
    if b == 8:
        out = list(data)
    elif b == 4:
        out = [nib for byte in data for nib in (byte >> 4, byte & 0xF)]
    elif b == 2:
        out = [(byte >> s) & 3 for byte in data for s in (6, 4, 2, 0)]
    else:
        raise ValueError(b)
    assert len(out) == out_len
    return out


def independent_wots_keygen_and_sign(*, hash_alg: int, n: int, b: int, mode: int,
                                     adrs_mode: int, target_sum: int,
                                     sk_seed: bytes, pk_seed: bytes,
                                     adrs_base: bytes, msg: bytes) -> tuple[bytes, bytes]:
    """Independent signer + pubkey generator for general WOTS_PK parameter sets."""
    w = 1 << b
    len1 = (8 * n) // b
    if mode == 1:
        chains = len1
    else:
        max_cs = len1 * (w - 1)
        len2 = (max_cs.bit_length() + b - 1) // b
        chains = len1 + len2

    seed_pad = pk_seed + bytes(64 - n) if mode != 2 else b""

    def chain(node: bytes, i: int, start: int, stop: int) -> bytes:
        for j in range(start, stop):
            if mode == 2:
                node = hash_n(hash_alg, n, node)
            else:
                adrs = bytearray(adrs_base)
                adrs[14:18] = i.to_bytes(4, "big")
                adrs[18:22] = j.to_bytes(4, "big")
                node = hash_n(hash_alg, n, seed_pad + bytes(adrs) + node)
        return node

    sks = [hashlib.sha256(sk_seed + i.to_bytes(4, "big")).digest()[:n] for i in range(chains)]
    tips = b"".join(chain(sks[i], i, 0, w - 1) for i in range(chains))
    if mode == 2:
        pk = hash_n(hash_alg, n, tips)
    else:
        pk_adrs = bytearray(adrs_base)
        pk_adrs[9] = adrs_base[9] + 1
        pk_adrs[14:22] = bytes(8)
        pk = hash_n(hash_alg, n, seed_pad + bytes(pk_adrs) + tips)

    if mode in (0, 2):
        msg_idx = base_2b(msg, b, len1)
        cs = len1 * (w - 1) - sum(msg_idx)
        cs_idx = [(cs >> (b * (len2 - 1 - i))) & (w - 1) for i in range(len2)]
        indexes = msg_idx + cs_idx
        sig = b"".join(chain(sks[i], i, 0, indexes[i]) for i in range(chains))
    else:
        grind_prefix = adrs_base[:9] + bytes([adrs_base[9] + 6])
        found = None
        for ctr in range(1 << 16):
            ctr_b = ctr.to_bytes(2, "big")
            h = hash_n(hash_alg, n, seed_pad + grind_prefix + msg + bytes(8) + ctr_b)
            idx = base_2b(h, b, chains)
            if sum(idx) == target_sum:
                found = (ctr_b, idx)
                break
        assert found is not None, "grinding failed"
        ctr_b, indexes = found
        sig = ctr_b + b"".join(chain(sks[i], i, 0, indexes[i]) for i in range(chains))
    return sig, pk


def independent_tweak_merkle(*, hash_alg: int, n: int, adrs_mode: int, hash_leaf: int,
                             leaf: bytes, auth_path: bytes, pk_seed: bytes,
                             adrs_base: bytes) -> bytes:
    seed_pad = pk_seed + bytes(64 - n)
    adrs = bytearray(adrs_base)
    node = hash_n(hash_alg, n, seed_pad + bytes(adrs) + leaf) if hash_leaf else leaf
    k = len(auth_path) // n
    if adrs_mode == 0:
        start_h = adrs_base[0]
        start_i = int.from_bytes(adrs_base[1:9], "big")
    else:
        start_h = int.from_bytes(adrs_base[14:18], "big")
        start_i = int.from_bytes(adrs_base[18:22], "big")
    for j in range(k):
        sib = auth_path[j * n : (j + 1) * n]
        right = ((start_i >> j) & 1) == 1
        if adrs_mode == 0:
            adrs[0] = start_h + j + 1
            adrs[1:9] = (start_i >> (j + 1)).to_bytes(8, "big")
        else:
            adrs[14:18] = (start_h + j + 1).to_bytes(4, "big")
            adrs[18:22] = (start_i >> (j + 1)).to_bytes(4, "big")
        pair = (sib + node) if right else (node + sib)
        node = hash_n(hash_alg, n, seed_pad + bytes(adrs) + pair)
    return node


def build_wots_case(vm, *, name: str, category: str, sig: bytes, msg: bytes,
                    pk_seed: bytes, adrs_base: bytes, params_int: int | None,
                    expected_valid: bool, expected_pk: bytes | None,
                    note: str, params_bytes: bytes | None = None,
                    constant_params: bool = True) -> dict:
    if constant_params and params_int is not None and params_bytes is None:
        args = (sig, msg, pk_seed, adrs_base)
        if expected_valid and expected_pk is not None:
            script = push_literal(params_int) + bytes([OP_WOTS_PK]) + push_bytes(expected_pk) + b"\x91"
        else:
            script = push_literal(params_int) + bytes([OP_WOTS_PK]) + b"\x79\x4e"
    else:
        pbytes = params_bytes if params_bytes is not None else number(params_int)
        args = (sig, msg, pk_seed, adrs_base, pbytes)
        if expected_valid and expected_pk is not None:
            script = bytes([OP_WOTS_PK]) + push_bytes(expected_pk) + b"\x91"
        else:
            script = bytes([OP_WOTS_PK]) + b"\x79\x4e"

    ast = decode(script, vm)
    sc = static_size_cost(ast, vm, initial_sizes=tuple(map(len, args)),
                          script_length=len(script), input_count=0, output_count=0)
    total_cost = len(script) * vm.structural_byte_cost + sc.cost

    if expected_valid:
        res = evaluate(script, args, vm)
        assert res.success and res.charged_cost == total_cost, f"{name}: unexpected failure"
    else:
        try:
            evaluate(script, args, vm)
        except VMError:
            pass
        else:
            raise AssertionError(f"{name}: expected VMError but succeeded")

    return {
        "name": name,
        "category": category,
        "sig": sig.hex(),
        "msg": msg.hex(),
        "pk_seed": pk_seed.hex(),
        "adrs_base": adrs_base.hex(),
        "params_int": params_int,
        "params_hex": (params_bytes if params_bytes is not None else number(params_int)).hex(),
        "constant_params": constant_params,
        "script": script.hex(),
        "args": [a.hex() for a in args],
        "expected_valid": expected_valid,
        "expected_pk": expected_pk.hex() if expected_pk is not None else None,
        "expected_approved_cost": total_cost,
        "note": note,
    }


def build_tm_case(vm, *, name: str, category: str, leaf: bytes, auth_path: bytes,
                  pk_seed: bytes, adrs_base: bytes, params_int: int | None,
                  expected_valid: bool, expected_root: bytes | None,
                  note: str, params_bytes: bytes | None = None,
                  constant_params: bool = True) -> dict:
    if constant_params and params_int is not None and params_bytes is None:
        args = (leaf, auth_path, pk_seed, adrs_base)
        if expected_valid and expected_root is not None:
            script = push_literal(params_int) + bytes([OP_TWEAK_MERKLE]) + push_bytes(expected_root) + b"\x91"
        else:
            script = push_literal(params_int) + bytes([OP_TWEAK_MERKLE]) + b"\x79\x4e"
    else:
        pbytes = params_bytes if params_bytes is not None else number(params_int)
        args = (leaf, auth_path, pk_seed, adrs_base, pbytes)
        if expected_valid and expected_root is not None:
            script = bytes([OP_TWEAK_MERKLE]) + push_bytes(expected_root) + b"\x91"
        else:
            script = bytes([OP_TWEAK_MERKLE]) + b"\x79\x4e"

    ast = decode(script, vm)
    sc = static_size_cost(ast, vm, initial_sizes=tuple(map(len, args)),
                          script_length=len(script), input_count=0, output_count=0)
    total_cost = len(script) * vm.structural_byte_cost + sc.cost

    if expected_valid:
        res = evaluate(script, args, vm)
        assert res.success and res.charged_cost == total_cost, f"{name}: unexpected failure"
    else:
        try:
            evaluate(script, args, vm)
        except VMError:
            pass
        else:
            raise AssertionError(f"{name}: expected VMError but succeeded")

    return {
        "name": name,
        "category": category,
        "leaf": leaf.hex(),
        "auth_path": auth_path.hex(),
        "pk_seed": pk_seed.hex(),
        "adrs_base": adrs_base.hex(),
        "params_int": params_int,
        "params_hex": (params_bytes if params_bytes is not None else number(params_int)).hex(),
        "constant_params": constant_params,
        "script": script.hex(),
        "args": [a.hex() for a in args],
        "expected_valid": expected_valid,
        "expected_root": expected_root.hex() if expected_root is not None else None,
        "expected_approved_cost": total_cost,
        "note": note,
    }


def generate() -> dict:
    shrincs_sha256 = hashlib.sha256((HERE / "_bip363_shrincs.py").read_bytes()).hexdigest()
    assert shrincs_sha256 == EXPECTED_SHRINCS_SHA256, f"shrincs.py sha256 mismatch: {shrincs_sha256}"

    vm = approved_vm_profile()
    wots_vectors: list[dict] = []
    tm_vectors: list[dict] = []
    shrincs_e2e: list[dict] = []
    cost_vectors: list[dict] = []

    p_wots_c = pack_wots_params(hash_alg=0, n=16, b=4, mode=1, adrs_mode=1, target_sum=240)
    p_wots_tw = pack_wots_params(hash_alg=0, n=16, b=4, mode=0, adrs_mode=1, target_sum=0)
    p_tm_fxmss = pack_tm_params(hash_alg=0, n=16, adrs_mode=0, hash_leaf=0)
    p_tm_xmss = pack_tm_params(hash_alg=0, n=16, adrs_mode=1, hash_leaf=0)
    p_tm_fors = pack_tm_params(hash_alg=0, n=16, adrs_mode=1, hash_leaf=1)

    assert p_wots_c == 123048
    assert p_wots_tw == 136
    assert p_tm_fxmss == 0
    assert p_tm_xmss == 8
    assert p_tm_fors == 24

    # ------------------------------------------------------------------
    # 1. Official BIP 363 Stateful (UXMSS & BXMSS, 1..4 B leaf_index)
    # ------------------------------------------------------------------
    seed = bytes(range(48))
    msg32 = bytes.fromhex("42" * 32)
    sf_specs = [
        ("uxmss_d4_ctr0_idx1b", 0, 4, 0, b""),
        ("uxmss_d4_ctr3_idx1b", 0, 4, 3, b""),
        ("uxmss_d4_ctr4_leftmost_idx1b", 0, 4, 4, b"lotus-stateful"),
        ("uxmss_d10_ctr9_idx2b", 0, 10, 9, b""),
        ("uxmss_d18_ctr17_idx3b", 0, 18, 17, b""),
        ("uxmss_d26_ctr25_idx4b", 0, 26, 25, b""),
        ("bxmss_d3_ctr0", 1, 3, 0, b""),
        ("bxmss_d3_ctr5", 1, 3, 5, b"lotus-bxmss"),
        ("bxmss_d3_ctr7", 1, 3, 7, b""),
    ]
    key_cache: dict[tuple[int, int], tuple[bytes, bytes]] = {}
    for label, shape, depth, ctr, ctx in sf_specs:
        if (shape, depth) not in key_cache:
            res = shrincs.shrincs_keygen(seed, bytes([shape, depth]))
            assert not isinstance(res, shrincs.Err)
            key_cache[(shape, depth)] = res
        sk, pk = key_cache[(shape, depth)]
        sig = shrincs.shrincs_sign(msg32, ctx, sk, ctr, None)
        assert isinstance(sig, bytes)
        assert shrincs.shrincs_verify(msg32, sig, ctx, pk)

        pk_seed, sl_root, sf_root = pk[:16], pk[16:32], pk[32:48]
        leaf_height = sig[0]
        leaf_depth = shrincs.FXMSS_HEIGHT - leaf_height
        r_bytes = sig[1:17]
        idx_len = shrincs.ceildiv(min(leaf_depth, shrincs.FXMSS_INDEX_BITS), 8)
        leaf_index = shrincs.from_bytes(sig[17 : 17 + idx_len])
        wots_sig = sig[17 + idx_len : 17 + idx_len + 514]
        auth_path = sig[17 + idx_len + 514 :]
        assert len(auth_path) == 16 * leaf_depth

        bound_msg = b"\x00" + bytes([len(ctx)]) + ctx + sl_root + msg32
        digest = shrincs.H_msg_sf(r_bytes, pk_seed, sf_root, leaf_height, leaf_index, bound_msg)
        wots_pk = shrincs.wots_c_pubkey_from_sig(wots_sig, digest, pk_seed, leaf_height, leaf_index)
        assert wots_pk is not None

        wots_adrs = shrincs.WotsCHash(leaf_height, leaf_index, 0, 0).serialize()
        fxmss_adrs = shrincs.FxmssTree(leaf_height, leaf_index).serialize()

        wots_vectors.append(build_wots_case(
            vm, name=f"bip363_sf_{label}", category="bip363_stateful",
            sig=wots_sig, msg=digest, pk_seed=pk_seed, adrs_base=wots_adrs,
            params_int=p_wots_c, expected_valid=True, expected_pk=wots_pk,
            note=f"BIP 363 stateful WOTS+C ({label}, depth={leaf_depth}, idx_len={idx_len})",
        ))
        tm_vectors.append(build_tm_case(
            vm, name=f"bip363_fxmss_{label}", category="bip363_stateful",
            leaf=wots_pk, auth_path=auth_path, pk_seed=pk_seed, adrs_base=fxmss_adrs,
            params_int=p_tm_fxmss, expected_valid=True, expected_root=sf_root,
            note=f"BIP 363 FXMSS Merkle root ({label}, depth={leaf_depth}, idx_len={idx_len})",
        ))
        shrincs_e2e.append({
            "name": f"shrincs_sf_{label}",
            "path": "stateful",
            "tree_shape": shape,
            "tree_depth": depth,
            "state_ctr": ctr,
            "leaf_height": leaf_height,
            "leaf_index": leaf_index,
            "leaf_index_bytes": idx_len,
            "pk": pk.hex(),
            "msg": msg32.hex(),
            "ctx": ctx.hex(),
            "sig": sig.hex(),
            "wots_pk": wots_pk.hex(),
            "sf_root": sf_root.hex(),
        })

    # ------------------------------------------------------------------
    # 2. Official BIP 363 Stateless (d=5, h'=9, a=13, k=10)
    # ------------------------------------------------------------------
    sk_sl, pk_sl = key_cache[(0, 4)]
    pk_seed, sl_root, sf_root = pk_sl[:16], pk_sl[16:32], pk_sl[32:48]
    for sl_label, ctx in (("empty_ctx", b""), ("with_ctx", b"lotus-pq-test")):
        sig_sl = shrincs.shrincs_sign(msg32, ctx, sk_sl, None, None)
        assert isinstance(sig_sl, bytes) and len(sig_sl) == 5777 and sig_sl[0] == 0xFF
        assert shrincs.shrincs_verify(msg32, sig_sl, ctx, pk_sl)

        r_bytes = sig_sl[1:17]
        fors_sig = sig_sl[17 : 17 + shrincs.FORS_SIGNATURE_SIZE]
        ht_sig = sig_sl[17 + shrincs.FORS_SIGNATURE_SIZE :]
        cmsg = b"\x00" + bytes([len(ctx)]) + ctx + sf_root + msg32
        fors_digest, tree_idx, leaf_idx = shrincs.slh_dsa_digest_message(r_bytes, pk_seed, sl_root, cmsg)

        # FORS trees (test tree 0 and tree 9 via TWEAK_MERKLE hash_leaf=1)
        fors_indices = shrincs.base_2b(fors_digest, shrincs.SPHX_FORS_HEIGHT, shrincs.SPHX_FORS_COUNT)
        fors_roots: list[bytes] = []
        for t in range(shrincs.SPHX_FORS_COUNT):
            off = t * 16 * (shrincs.SPHX_FORS_HEIGHT + 1)
            preimage = fors_sig[off : off + 16]
            auth = fors_sig[off + 16 : off + 16 * (shrincs.SPHX_FORS_HEIGHT + 1)]
            t_idx = t * (1 << shrincs.SPHX_FORS_HEIGHT) + fors_indices[t]
            f_adrs = shrincs.ForsTree(0, tree_idx, leaf_idx, 0, t_idx).serialize()
            f_root = independent_tweak_merkle(
                hash_alg=0, n=16, adrs_mode=1, hash_leaf=1,
                leaf=preimage, auth_path=auth, pk_seed=pk_seed, adrs_base=f_adrs,
            )
            fors_roots.append(f_root)
            if t in (0, 9):
                tm_vectors.append(build_tm_case(
                    vm, name=f"bip363_fors_{sl_label}_tree{t}", category="bip363_stateless",
                    leaf=preimage, auth_path=auth, pk_seed=pk_seed, adrs_base=f_adrs,
                    params_int=p_tm_fors, expected_valid=True, expected_root=f_root,
                    note=f"BIP 363 FORS tree {t} (a=13, hash_leaf=1, {sl_label})",
                ))
        fors_pk = shrincs.T_k(pk_seed, shrincs.ForsRoots(0, tree_idx, leaf_idx), b"".join(fors_roots))
        assert fors_pk == shrincs.fors_pubkey_from_sig(fors_sig, fors_digest, pk_seed, 0, tree_idx, leaf_idx)

        # Hypertree 5 layers (WOTS-TW + XMSS Merkle)
        cur_msg = fors_pk
        cur_tree = tree_idx
        cur_leaf = leaf_idx
        layer_roots: list[str] = []
        for layer in range(shrincs.SPHX_LAYER_COUNT):
            lsig = ht_sig[layer * shrincs.SPHX_XMSS_SIGNATURE_SIZE : (layer + 1) * shrincs.SPHX_XMSS_SIGNATURE_SIZE]
            wsig = lsig[: shrincs.WOTS_TW_CHAINS_SIZE]
            xauth = lsig[shrincs.WOTS_TW_CHAINS_SIZE :]
            wpk = shrincs.wots_tw_pubkey_from_sig(wsig, cur_msg, pk_seed, layer, cur_tree, cur_leaf)
            xroot = shrincs.xmss_pubkey_from_sig(cur_leaf, lsig, cur_msg, pk_seed, layer, cur_tree)
            w_adrs = shrincs.WotsTwHash(layer, cur_tree, cur_leaf, 0, 0).serialize()
            x_adrs = shrincs.XmssTree(layer, cur_tree, 0, cur_leaf).serialize()
            if sl_label == "empty_ctx" or layer in (0, 4):
                wots_vectors.append(build_wots_case(
                    vm, name=f"bip363_sl_{sl_label}_layer{layer}_wots", category="bip363_stateless",
                    sig=wsig, msg=cur_msg, pk_seed=pk_seed, adrs_base=w_adrs,
                    params_int=p_wots_tw, expected_valid=True, expected_pk=wpk,
                    note=f"BIP 363 stateless WOTS-TW layer {layer} ({sl_label})",
                ))
                tm_vectors.append(build_tm_case(
                    vm, name=f"bip363_sl_{sl_label}_layer{layer}_xmss", category="bip363_stateless",
                    leaf=wpk, auth_path=xauth, pk_seed=pk_seed, adrs_base=x_adrs,
                    params_int=p_tm_xmss, expected_valid=True, expected_root=xroot,
                    note=f"BIP 363 stateless XMSS layer {layer} (h'=9, {sl_label})",
                ))
            layer_roots.append(xroot.hex())
            cur_msg = xroot
            cur_leaf = cur_tree % (1 << shrincs.SPHX_XMSS_HEIGHT)
            cur_tree >>= shrincs.SPHX_XMSS_HEIGHT
        assert cur_msg == sl_root
        shrincs_e2e.append({
            "name": f"shrincs_sl_{sl_label}",
            "path": "stateless",
            "pk": pk_sl.hex(),
            "msg": msg32.hex(),
            "ctx": ctx.hex(),
            "sig": sig_sl.hex(),
            "fors_pk": fors_pk.hex(),
            "layer_roots": layer_roots,
            "sl_root": sl_root.hex(),
        })

    # ------------------------------------------------------------------
    # 3. General WOTS_PK variants (plain WOTS n=32, BLAKE3, b=2/4/8, word1)
    # ------------------------------------------------------------------
    sk_s = bytes.fromhex("11" * 16)
    pks16 = bytes.fromhex("22" * 16)
    pks32 = bytes.fromhex("33" * 32)
    msg16 = bytes.fromhex("ab" * 16)
    adrs_word1 = bytes([3]) + (0x0102030405060708).to_bytes(8, "big") + bytes([0]) + (0xDEADBEEF).to_bytes(4, "big") + bytes(8)

    general_wots = [
        ("plain_wots_sha256_n32_b4", "plain_wots", 0, 32, 4, 2, 0, 0, b"", b"", msg32),
        ("plain_wots_blake3_n32_b4", "blake3", 1, 32, 4, 2, 0, 0, b"", b"", msg32),
        ("plain_wots_sha256_n32_b2", "plain_wots", 0, 32, 2, 2, 0, 0, b"", b"", msg32),
        ("plain_wots_sha256_n32_b8", "plain_wots", 0, 32, 8, 2, 0, 0, b"", b"", msg32),
        ("wots_tw_blake3_n16_b4_word1", "blake3", 1, 16, 4, 0, 1, 0, pks16, adrs_word1, msg16),
        ("wots_tw_sha256_n32_b4_type254", "wots_tw", 0, 32, 4, 0, 1, 0, pks32,
         adrs_word1[:9] + bytes([254]) + adrs_word1[10:], msg32),
        ("wots_tw_sha256_n16_b2", "wots_tw", 0, 16, 2, 0, 1, 0, pks16, adrs_word1, msg16),
        ("wots_tw_sha256_n16_b8", "wots_tw", 0, 16, 8, 0, 1, 0, pks16, adrs_word1, msg16),
        ("wots_c_blake3_n16_b4", "blake3", 1, 16, 4, 1, 1, 240, pks16,
         adrs_word1[:9] + bytes([16]) + adrs_word1[10:], msg32),
        ("wots_c_sha256_n32_b4_type249", "wots_c", 0, 32, 4, 1, 1, 480, pks32,
         adrs_word1[:9] + bytes([249]) + adrs_word1[10:], msg32),
    ]
    for name, cat, halg, n, b, mode, amode, tsum, pks, adrs, m in general_wots:
        sig, pk = independent_wots_keygen_and_sign(
            hash_alg=halg, n=n, b=b, mode=mode, adrs_mode=amode, target_sum=tsum,
            sk_seed=sk_s, pk_seed=pks, adrs_base=adrs, msg=m,
        )
        p_int = pack_wots_params(hash_alg=halg, n=n, b=b, mode=mode, adrs_mode=amode, target_sum=tsum)
        wots_vectors.append(build_wots_case(
            vm, name=name, category=cat, sig=sig, msg=m, pk_seed=pks,
            adrs_base=adrs, params_int=p_int, expected_valid=True, expected_pk=pk,
            note=f"hash_alg={halg}, n={n}, b={b}, mode={mode}, adrs_mode={amode}, target_sum={tsum}",
        ))

    # ------------------------------------------------------------------
    # 4. General TWEAK_MERKLE variants (k=0, k=1, k=255, n=32, BLAKE3, boundaries)
    # ------------------------------------------------------------------
    leaf16 = bytes.fromhex("aa" * 16)
    leaf32 = bytes.fromhex("bb" * 32)
    sib16 = bytes.fromhex("cc" * 16)
    sib32 = bytes.fromhex("dd" * 32)
    adrs_m0_max = bytes([254]) + (1).to_bytes(8, "big") + bytes([18]) + bytes(12)
    adrs_m0_zero = bytes([0]) + (0x12345678).to_bytes(8, "big") + bytes([18]) + bytes(12)
    adrs_m1_max = bytes([0]) + bytes(8) + bytes([2]) + bytes(4) + (0xFFFFFFFE).to_bytes(4, "big") + (7).to_bytes(4, "big")
    adrs_m1_zero = bytes([0]) + bytes(8) + bytes([3]) + (0xCAFEBABE).to_bytes(4, "big") + (0).to_bytes(4, "big") + (5).to_bytes(4, "big")

    general_tm = [
        ("tm_m0_k0_nohash_n16", "edge", 0, 16, 0, 0, leaf16, b"", pks16, adrs_m0_max),
        ("tm_m0_k0_hashleaf_n16", "edge", 0, 16, 0, 1, leaf16, b"", pks16, adrs_m0_max),
        ("tm_m1_k0_hashleaf_blake3_n32", "blake3", 1, 32, 1, 1, leaf32, b"", pks32, adrs_m1_zero),
        ("tm_m0_k1_max_height255", "boundary", 0, 16, 0, 0, leaf16, sib16, pks16, adrs_m0_max),
        ("tm_m1_k1_max_height_u32max", "boundary", 0, 16, 1, 0, leaf16, sib16, pks16, adrs_m1_max),
        ("tm_m0_k1_blake3_n32_hashleaf", "blake3", 1, 32, 0, 1, leaf32, sib32, pks32, adrs_m0_zero),
        ("tm_m0_k255_n16", "boundary", 0, 16, 0, 0, leaf16, bytes([0x5A]) * (255 * 16), pks16, adrs_m0_zero),
        ("tm_m1_k255_n32_max_elem_boundary", "boundary", 0, 32, 1, 0, leaf32, bytes([0x3C]) * (255 * 32), pks32, adrs_m1_zero),
    ]
    for name, cat, halg, n, amode, hleaf, lf, ap, pks, adrs in general_tm:
        root = independent_tweak_merkle(
            hash_alg=halg, n=n, adrs_mode=amode, hash_leaf=hleaf,
            leaf=lf, auth_path=ap, pk_seed=pks, adrs_base=adrs,
        )
        p_int = pack_tm_params(hash_alg=halg, n=n, adrs_mode=amode, hash_leaf=hleaf)
        tm_vectors.append(build_tm_case(
            vm, name=name, category=cat, leaf=lf, auth_path=ap, pk_seed=pks,
            adrs_base=adrs, params_int=p_int, expected_valid=True, expected_root=root,
            note=f"hash_alg={halg}, n={n}, adrs_mode={amode}, hash_leaf={hleaf}, k={len(ap)//n}",
        ))

    # ------------------------------------------------------------------
    # 5. Adversarial WOTS_PK vectors (must fail)
    # ------------------------------------------------------------------
    valid_wc = wots_vectors[0]
    wc_sig = bytes.fromhex(valid_wc["sig"])
    wc_msg = bytes.fromhex(valid_wc["msg"])
    wc_pks = bytes.fromhex(valid_wc["pk_seed"])
    wc_adrs = bytes.fromhex(valid_wc["adrs_base"])

    # Find a counter whose sum != 240 for wc_msg
    bad_ctr = None
    for c in range(256):
        if c == int.from_bytes(wc_sig[:2], "big"):
            continue
        if shrincs.wots_c_map_digest(wc_pks, wc_msg, wc_adrs[0], int.from_bytes(wc_adrs[1:9], "big"), c) is None:
            bad_ctr = c.to_bytes(2, "big")
            break
    assert bad_ctr is not None

    adv_wots = [
        ("adv_wots_plain_n16_forbidden", bytes(35 * 16), msg16, b"", b"",
         (0 | (0 << 2) | (1 << 3) | (2 << 5) | (0 << 7)), None, True, "mode==2 && n_code==0 forbidden"),
        ("adv_wots_wcode3_reserved", wc_sig, wc_msg, wc_pks, wc_adrs,
         (0 | (0 << 2) | (3 << 3) | (0 << 5) | (1 << 7)), None, True, "w_code==3 reserved"),
        ("adv_wots_hash_alg2_reserved", wc_sig, wc_msg, wc_pks, wc_adrs,
         (2 | (0 << 2) | (1 << 3) | (0 << 5) | (1 << 7)), None, True, "hash_alg==2 reserved"),
        ("adv_wots_mode3_reserved", wc_sig, wc_msg, wc_pks, wc_adrs,
         (0 | (0 << 2) | (1 << 3) | (3 << 5) | (1 << 7)), None, True, "mode==3 reserved"),
        ("adv_wots_adrs_mode2_reserved", wc_sig, wc_msg, wc_pks, wc_adrs,
         (0 | (0 << 2) | (1 << 3) | (0 << 5) | (2 << 7)), None, True, "adrs_mode==2 reserved"),
        ("adv_wots_adrs_mode_mismatch_tw", bytes(35 * 16), msg16, wc_pks, wc_adrs,
         (0 | (0 << 2) | (1 << 3) | (0 << 5) | (0 << 7)), None, True, "adrs_mode==0 with mode==0"),
        ("adv_wots_adrs_mode_mismatch_plain", bytes(67 * 32), msg32, b"", b"",
         (0 | (1 << 2) | (1 << 3) | (2 << 5) | (1 << 7)), None, True, "adrs_mode==1 with mode==2"),
        ("adv_wots_nonzero_target_sum_tw", bytes(35 * 16), msg16, wc_pks, wc_adrs,
         p_wots_tw | (1 << 9), None, True, "target_sum != 0 for mode==0"),
        ("adv_wots_zero_target_sum_c", wc_sig, wc_msg, wc_pks, wc_adrs,
         pack_wots_params(hash_alg=0, n=16, b=4, mode=1, adrs_mode=1, target_sum=0), None, True, "target_sum==0 for mode==1"),
        ("adv_wots_max_target_sum_c", wc_sig, wc_msg, wc_pks, wc_adrs,
         pack_wots_params(hash_alg=0, n=16, b=4, mode=1, adrs_mode=1, target_sum=32 * 15), None, True, "target_sum==L*(w-1) for mode==1"),
        ("adv_wots_high_bit25_set", wc_sig, wc_msg, wc_pks, wc_adrs,
         p_wots_c | (1 << 25), None, True, "bit 25 set in params"),
        ("adv_wots_negative_params", wc_sig, wc_msg, wc_pks, wc_adrs,
         -1, None, True, "negative params"),
        ("adv_wots_noncanonical_params_15b", wc_sig, wc_msg, wc_pks, wc_adrs,
         None, p_wots_c.to_bytes(15, "little"), False, "15-byte non-canonical Numeric(params)"),
        ("adv_wots_noncanonical_params_0b", wc_sig, wc_msg, wc_pks, wc_adrs,
         None, b"", False, "0-byte non-canonical Numeric(params)"),
        ("adv_wots_bad_counter_sum", bad_ctr + wc_sig[2:], wc_msg, wc_pks, wc_adrs,
         p_wots_c, None, True, "WOTS+C counter yields wrong sum"),
        ("adv_wots_sig_truncated", wc_sig[:-1], wc_msg, wc_pks, wc_adrs,
         p_wots_c, None, True, "WOTS+C sig 1 byte short"),
        ("adv_wots_sig_trailing", wc_sig + b"\x00", wc_msg, wc_pks, wc_adrs,
         p_wots_c, None, True, "WOTS+C sig 1 trailing byte"),
        ("adv_wots_wrong_msg_len", wc_sig, wc_msg[:-1], wc_pks, wc_adrs,
         p_wots_c, None, True, "WOTS+C msg 31 bytes"),
        ("adv_wots_wrong_pk_seed_len", wc_sig, wc_msg, wc_pks[:-1], wc_adrs,
         p_wots_c, None, True, "WOTS+C pk_seed 15 bytes"),
        ("adv_wots_wrong_adrs_len", wc_sig, wc_msg, wc_pks, wc_adrs[:-1],
         p_wots_c, None, True, "WOTS+C adrs_base 21 bytes"),
        ("adv_wots_nonzero_adrs_tail", wc_sig, wc_msg, wc_pks, wc_adrs[:21] + b"\x01",
         p_wots_c, None, True, "adrs_base[14..21] non-zero"),
        ("adv_wots_c_type_250_overflow", wc_sig, wc_msg, wc_pks,
         wc_adrs[:9] + bytes([250]) + wc_adrs[10:],
         p_wots_c, None, True, "WOTS+C adrs_base[9] == 250 (> 249)"),
        ("adv_wots_tw_type_255_overflow", bytes(35 * 16), msg16, pks16,
         adrs_word1[:9] + bytes([255]) + adrs_word1[10:],
         p_wots_tw, None, True, "WOTS-TW adrs_base[9] == 255 (> 254)"),
        ("adv_wots_plain_nonempty_pk_seed", bytes(67 * 32), msg32, b"\x00", b"",
         pack_wots_params(hash_alg=0, n=32, b=4, mode=2, adrs_mode=0), None, True, "untweaked with non-empty pk_seed"),
        ("adv_wots_plain_nonempty_adrs", bytes(67 * 32), msg32, b"", b"\x00",
         pack_wots_params(hash_alg=0, n=32, b=4, mode=2, adrs_mode=0), None, True, "untweaked with non-empty adrs_base"),
    ]
    for name, sig, m, pks, adrs, pint, pbytes, const_p, note in adv_wots:
        wots_vectors.append(build_wots_case(
            vm, name=name, category="adversarial", sig=sig, msg=m, pk_seed=pks,
            adrs_base=adrs, params_int=pint, params_bytes=pbytes,
            constant_params=const_p, expected_valid=False, expected_pk=None, note=note,
        ))

    # ------------------------------------------------------------------
    # 6. Adversarial TWEAK_MERKLE vectors (must fail)
    # ------------------------------------------------------------------
    adrs_m0_255 = bytes([255]) + bytes(8) + bytes([18]) + bytes(12)
    adrs_m1_u32max = bytes([0]) + bytes(8) + bytes([2]) + bytes(4) + (0xFFFFFFFF).to_bytes(4, "big") + bytes(4)
    adv_tm = [
        ("adv_tm_params_32", leaf16, b"", pks16, adrs_m0_zero, 32, None, True, "params > 31"),
        ("adv_tm_params_neg1", leaf16, b"", pks16, adrs_m0_zero, -1, None, True, "negative params"),
        ("adv_tm_hash_alg2", leaf16, b"", pks16, adrs_m0_zero, 2, None, True, "hash_alg==2 reserved"),
        ("adv_tm_hash_alg3", leaf16, b"", pks16, adrs_m0_zero, 3, None, True, "hash_alg==3 reserved"),
        ("adv_tm_noncanonical_params_15b", leaf16, b"", pks16, adrs_m0_zero, None, bytes(15), False, "15-byte non-canonical Numeric(params)"),
        ("adv_tm_wrong_leaf_len", leaf16[:-1], b"", pks16, adrs_m0_zero, 0, None, True, "leaf 15 bytes for n=16"),
        ("adv_tm_wrong_pk_seed_len", leaf16, b"", pks16 + b"\x00", adrs_m0_zero, 0, None, True, "pk_seed 17 bytes for n=16"),
        ("adv_tm_wrong_adrs_len", leaf16, b"", pks16, adrs_m0_zero[:-1], 0, None, True, "adrs_base 21 bytes"),
        ("adv_tm_auth_not_multiple", leaf16, sib16[:-1], pks16, adrs_m0_zero, 0, None, True, "auth_path 15 bytes (not multiple of 16)"),
        ("adv_tm_auth_trailing_byte", leaf16, sib16 + b"\x01", pks16, adrs_m0_zero, 0, None, True, "auth_path 17 bytes"),
        ("adv_tm_k256_n16_overflow", leaf16, bytes(256 * 16), pks16, adrs_m0_zero, 0, None, True, "k==256 (> 255)"),
        ("adv_tm_k256_n32_8192b_overflow", leaf32, bytes(256 * 32), pks32, adrs_m1_zero,
         pack_tm_params(hash_alg=0, n=32, adrs_mode=1, hash_leaf=0), None, True, "k==256 at MAX_ELEMENT_BYTES=8192"),
        ("adv_tm_m0_height_overflow_255_plus_1", leaf16, sib16, pks16, adrs_m0_255, 0, None, True, "adrs_mode=0: start_height=255 + k=1 > 255"),
        ("adv_tm_m1_height_overflow_u32max_plus_1", leaf16, sib16, pks16, adrs_m1_u32max, 8, None, True, "adrs_mode=1: start_height=2^32-1 + k=1 > 2^32-1"),
    ]
    for name, lf, ap, pks, adrs, pint, pbytes, const_p, note in adv_tm:
        tm_vectors.append(build_tm_case(
            vm, name=name, category="adversarial", leaf=lf, auth_path=ap,
            pk_seed=pks, adrs_base=adrs, params_int=pint, params_bytes=pbytes,
            constant_params=const_p, expected_valid=False, expected_root=None, note=note,
        ))

    # ------------------------------------------------------------------
    # 7. Dedicated Cost & SizePass Edge Vectors (unexecuted IF, Unknown state)
    # ------------------------------------------------------------------
    def add_cost_case(name: str, script: bytes, args: tuple[bytes, ...],
                      expected_op_cost_only: int | None, note: str) -> None:
        ast = decode(script, vm)
        sc = static_size_cost(ast, vm, initial_sizes=tuple(map(len, args)),
                              script_length=len(script), input_count=0, output_count=0)
        total = len(script) * vm.structural_byte_cost + sc.cost
        res = evaluate(script, args, vm)
        assert res.success and res.charged_cost == total
        cost_vectors.append({
            "name": name,
            "script": script.hex(),
            "args": [a.hex() for a in args],
            "expected_static_cost": sc.cost,
            "expected_total_cost": total,
            "expected_op_cost_only": expected_op_cost_only,
            "note": note,
        })

    # Invalid constant in unexecuted IF arm (target_sum=65535 would underflow if unchecked!)
    bad_tsum_params = (0 | (0 << 2) | (1 << 3) | (1 << 5) | (1 << 7) | (0xFFFF << 9))
    add_cost_case(
        "sizepass_wots_invalid_const_in_skipped_if_underflow_guard",
        b"\x00\x61" + push_literal(bad_tsum_params) + bytes([OP_WOTS_PK]) + b"\x79\x63\x72\x72\x64\x4e",
        (b"", b"", b"", b""),
        17380,
        "Invalid WOTS_PK constant (target_sum=65535) in unexecuted IF arm must fall back to 17,380 cu without underflow",
    )
    add_cost_case(
        "sizepass_wots_valid_const_in_unknown_state",
        b"\x00\x61\x4e\x64" + push_literal(p_wots_c) + bytes([OP_WOTS_PK]) + b"\x79\x4e",
        (wc_sig, wc_msg, wc_pks, wc_adrs),
        504,
        "Valid WOTS_PK constant (WOTS+C) in Unknown stack state (height mismatch after IF) still charges 504 cu",
    )
    add_cost_case(
        "sizepass_wots_nonconst_params_fallback",
        bytes([OP_WOTS_PK]) + b"\x79\x4e",
        (wc_sig, wc_msg, wc_pks, wc_adrs, number(p_wots_c)),
        17380,
        "Non-constant WOTS_PK params from witness falls back to 17,380 cu",
    )
    add_cost_case(
        "sizepass_tm_invalid_const_in_skipped_if",
        b"\x00\x61" + push_literal(32) + bytes([OP_TWEAK_MERKLE]) + b"\x79\x63\x72\x72\x64\x4e",
        (leaf16, sib16, pks16, adrs_m0_zero),
        3 + 4 * (1 + 1),
        "Invalid TWEAK_MERKLE constant (32) in skipped IF arm with 16B proof falls back to 3 + 4*(1+1) = 11 cu",
    )
    add_cost_case(
        "sizepass_tm_invalid_const_in_unknown_state",
        b"\x00\x61\x4e\x64\x00\x61" + push_literal(32) + bytes([OP_TWEAK_MERKLE]) + b"\x64\x79\x4e",
        (b"",),
        1027,
        "Invalid TWEAK_MERKLE constant in Unknown state falls back to 3 + 4*(255+1) = 1,027 cu",
    )
    add_cost_case(
        "sizepass_tm_valid_const_in_unknown_state",
        b"\x00\x61\x4e\x64" + push_literal(p_tm_fxmss) + bytes([OP_TWEAK_MERKLE]) + b"\x79\x4e",
        (leaf16, sib16, pks16, adrs_m0_max),
        513,
        "Valid TWEAK_MERKLE constant (n=16, hash_leaf=0) in Unknown state charges 3 + 2*255 = 513 cu",
    )

    return {
        "metadata": {
            "bip363_bips_commit": "0e04c857ad30c1fd26f7875e1981f64cf35f0c91",
            "bip363_staging_commit": "c0cccc61c02ab0973f7e33aa88db2a12091b5439",
            "shrincs_py_sha256": shrincs_sha256,
            "opcodes": {"WOTS_PK": "b5", "TWEAK_MERKLE": "b6"},
        },
        "wots_pk_vectors": wots_vectors,
        "tweak_merkle_vectors": tm_vectors,
        "shrincs_e2e_vectors": shrincs_e2e,
        "cost_size_pass_vectors": cost_vectors,
    }


def main() -> int:
    data = generate()
    OUTPUT_FILE.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUTPUT_FILE}: "
          f"{len(data['wots_pk_vectors'])} WOTS_PK, "
          f"{len(data['tweak_merkle_vectors'])} TWEAK_MERKLE, "
          f"{len(data['shrincs_e2e_vectors'])} SHRINCS E2E, "
          f"{len(data['cost_size_pass_vectors'])} cost/SizePass vectors")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
