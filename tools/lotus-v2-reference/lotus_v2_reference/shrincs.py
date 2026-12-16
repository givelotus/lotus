"""BIP 363 (SHRINCS) v0.2.0 signature verifier for Part B soft-fork proposal.

Pinned to bitcoin/bips PR #2407 commit 0e04c857ad30c1fd26f7875e1981f64cf35f0c91.
Supports both stateful (FXMSS + WOTS+C) and embedded stateless (custom-parameter
SLH-DSA) SHRINCS signatures. Standalone FIPS-205 SLH-DSA is out of scope.
"""
from __future__ import annotations

import hashlib

N = 16
FXMSS_HEIGHT = 255
FXMSS_INDEX_BITS = 32
WOTS_C_CHAIN_COUNT = 32
WOTS_C_CHAINS_SIZE = WOTS_C_CHAIN_COUNT * N  # 512
WOTS_C_CONSTANT_SUM = 240

WOTS_TW_CHAIN_COUNT1 = 32
WOTS_TW_CHAIN_COUNT2 = 3
WOTS_TW_CHAIN_COUNT = WOTS_TW_CHAIN_COUNT1 + WOTS_TW_CHAIN_COUNT2  # 35
WOTS_TW_CHAINS_SIZE = WOTS_TW_CHAIN_COUNT * N  # 560
SPHX_LAYER_COUNT = 5
SPHX_XMSS_HEIGHT = 9
SPHX_FORS_HEIGHT = 13
SPHX_FORS_COUNT = 10
SPHX_XMSS_SIG_SIZE = WOTS_TW_CHAINS_SIZE + N * SPHX_XMSS_HEIGHT  # 704
FORS_DIGEST_SIZE = 17
FORS_SIG_SIZE = N * SPHX_FORS_COUNT * (SPHX_FORS_HEIGHT + 1)  # 2240
SPHX_SIG_SIZE = N + FORS_SIG_SIZE + SPHX_LAYER_COUNT * SPHX_XMSS_SIG_SIZE  # 5776

SHRINCS_PUBKEY_SIZE = 48
SHRINCS_CTX_MAX_SIZE = 255
SHRINCS_SF_SIG_MIN_SIZE = 548
SHRINCS_SF_SIG_MAX_SIZE = 4615
SHRINCS_SL_SIG_SIZE = 5777

SL_WOTS_TW_HASH = 0
SL_WOTS_TW_PK = 1
SL_XMSS_TREE = 2
SL_FORS_TREE = 3
SL_FORS_ROOTS = 4
SF_WOTS_C_HASH = 16
SF_WOTS_C_PK = 17
SF_FXMSS_TREE = 18
SF_WOTS_C_GRIND = 22


def _sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def _pack_adrs(height: int, index: int, adrs_type: int,
               w1: int = 0, w2: int = 0, w3: int = 0) -> bytes:
    return (
        height.to_bytes(1, "big")
        + index.to_bytes(8, "big")
        + adrs_type.to_bytes(1, "big")
        + w1.to_bytes(4, "big")
        + w2.to_bytes(4, "big")
        + w3.to_bytes(4, "big")
    )


def _base_2b_4(x: bytes) -> list[int]:
    out: list[int] = []
    for b in x:
        out.append(b >> 4)
        out.append(b & 0x0F)
    return out


def _base_2b_fors(x: bytes) -> list[int]:
    out: list[int] = []
    j = 0
    bits = 0
    total = 0
    for _ in range(SPHX_FORS_COUNT):
        while bits < SPHX_FORS_HEIGHT:
            total = (total << 8) | x[j]
            j += 1
            bits += 8
        bits -= SPHX_FORS_HEIGHT
        out.append(total >> bits)
        total &= (1 << bits) - 1
    return out


def _verify_stateful(message: bytes, signature: bytes, ctx: bytes,
                     pk_seed: bytes, sl_root: bytes, sf_root: bytes) -> bool:
    if not (SHRINCS_SF_SIG_MIN_SIZE <= len(signature) <= SHRINCS_SF_SIG_MAX_SIZE):
        return False
    leaf_height = signature[0]
    if leaf_height >= FXMSS_HEIGHT:
        return False
    leaf_depth = FXMSS_HEIGHT - leaf_height
    leaf_index_size = (min(leaf_depth, FXMSS_INDEX_BITS) + 7) // 8
    leaf_index = int.from_bytes(signature[17 : 17 + leaf_index_size], "big")
    if leaf_depth < FXMSS_INDEX_BITS and leaf_index >= (1 << leaf_depth):
        return False
    fxmss_sig = signature[17 + leaf_index_size :]
    if len(fxmss_sig) != 2 + WOTS_C_CHAINS_SIZE + leaf_depth * N:
        return False

    r_bytes = signature[1:17]
    leaf_tag = leaf_height.to_bytes(1, "big") + leaf_index.to_bytes(8, "big")
    bound_msg = bytes((0, len(ctx))) + ctx + sl_root + message
    inner = _sha256(r_bytes + pk_seed + sf_root + leaf_tag + bound_msg)
    msg_digest = _sha256(r_bytes + pk_seed + inner + leaf_tag)

    seed_pad = pk_seed + bytes(48)
    grind_prefix = leaf_height.to_bytes(1, "big") + leaf_index.to_bytes(8, "big") + bytes((SF_WOTS_C_GRIND,))
    hashed = _sha256(seed_pad + grind_prefix + msg_digest + bytes(8) + fxmss_sig[:2])[:N]
    indexes = _base_2b_4(hashed)
    if sum(indexes) != WOTS_C_CONSTANT_SUM:
        return False

    tips = bytearray()
    for i in range(WOTS_C_CHAIN_COUNT):
        cur = fxmss_sig[2 + i * N : 2 + (i + 1) * N]
        for j in range(indexes[i], 15):
            cur = _sha256(seed_pad + _pack_adrs(leaf_height, leaf_index, SF_WOTS_C_HASH, 0, i, j) + cur)[:N]
        tips.extend(cur)

    node = _sha256(seed_pad + _pack_adrs(leaf_height, leaf_index, SF_WOTS_C_PK) + bytes(tips))[:N]
    auth = fxmss_sig[2 + WOTS_C_CHAINS_SIZE :]
    for level in range(leaf_depth):
        anc = leaf_index >> level
        parent = _pack_adrs(leaf_height + level + 1, anc >> 1, SF_FXMSS_TREE)
        sib = auth[level * N : (level + 1) * N]
        pair = (node + sib) if (anc & 1) == 0 else (sib + node)
        node = _sha256(seed_pad + parent + pair)[:N]
    return node == sf_root


def _wots_tw_pk_from_sig(seed_pad: bytes, sig: bytes, msg: bytes,
                         layer: int, tree_addr: int, kp_idx: int) -> bytes:
    indexes = _base_2b_4(msg)
    checksum = WOTS_TW_CHAIN_COUNT1 * 15 - sum(indexes)
    cs_idx = [0] * WOTS_TW_CHAIN_COUNT2
    for i in range(WOTS_TW_CHAIN_COUNT2):
        cs_idx[WOTS_TW_CHAIN_COUNT2 - 1 - i] = (checksum >> (4 * i)) & 0x0F
    indexes.extend(cs_idx)
    tips = bytearray()
    for i in range(WOTS_TW_CHAIN_COUNT):
        cur = sig[i * N : (i + 1) * N]
        for j in range(indexes[i], 15):
            cur = _sha256(seed_pad + _pack_adrs(layer, tree_addr, SL_WOTS_TW_HASH, kp_idx, i, j) + cur)[:N]
        tips.extend(cur)
    return _sha256(seed_pad + _pack_adrs(layer, tree_addr, SL_WOTS_TW_PK, kp_idx) + bytes(tips))[:N]


def _xmss_pk_from_sig(seed_pad: bytes, kp_idx: int, sig: bytes, msg: bytes,
                      layer: int, tree_addr: int) -> bytes:
    node = _wots_tw_pk_from_sig(seed_pad, sig[:WOTS_TW_CHAINS_SIZE], msg, layer, tree_addr, kp_idx)
    auth = sig[WOTS_TW_CHAINS_SIZE:]
    for k in range(SPHX_XMSS_HEIGHT):
        parent = _pack_adrs(layer, tree_addr, SL_XMSS_TREE, 0, k + 1, kp_idx >> (k + 1))
        sib = auth[k * N : (k + 1) * N]
        pair = (sib + node) if ((kp_idx >> k) & 1) == 1 else (node + sib)
        node = _sha256(seed_pad + parent + pair)[:N]
    return node


def _fors_pk_from_sig(seed_pad: bytes, sig: bytes, fors_digest: bytes,
                      layer: int, tree_addr: int, kp_idx: int) -> bytes:
    index_set = _base_2b_fors(fors_digest)
    roots = bytearray()
    stride = N * (SPHX_FORS_HEIGHT + 1)
    for i in range(SPHX_FORS_COUNT):
        off = i * stride
        tree_idx = (i << SPHX_FORS_HEIGHT) + index_set[i]
        node = _sha256(seed_pad + _pack_adrs(layer, tree_addr, SL_FORS_TREE, kp_idx, 0, tree_idx) + sig[off : off + N])[:N]
        for j in range(SPHX_FORS_HEIGHT):
            parent = _pack_adrs(layer, tree_addr, SL_FORS_TREE, kp_idx, j + 1, tree_idx >> (j + 1))
            sib = sig[off + (j + 1) * N : off + (j + 2) * N]
            pair = (sib + node) if ((tree_idx >> j) & 1) == 1 else (node + sib)
            node = _sha256(seed_pad + parent + pair)[:N]
        roots.extend(node)
    return _sha256(seed_pad + _pack_adrs(layer, tree_addr, SL_FORS_ROOTS, kp_idx) + bytes(roots))[:N]


def _verify_stateless(message: bytes, signature: bytes, ctx: bytes,
                      pk_seed: bytes, sl_root: bytes, sf_root: bytes) -> bool:
    if len(signature) != SHRINCS_SL_SIG_SIZE:
        return False
    r_bytes = signature[1:17]
    fors_sig = signature[17 : 17 + FORS_SIG_SIZE]
    ht_sig = signature[17 + FORS_SIG_SIZE :]

    cmsg = bytes((0, len(ctx))) + ctx + sf_root + message
    inner = _sha256(r_bytes + pk_seed + sl_root + cmsg)
    digest = _sha256(r_bytes + pk_seed + inner + bytes(4))
    fors_digest = digest[:FORS_DIGEST_SIZE]
    tree_idx = int.from_bytes(digest[FORS_DIGEST_SIZE : FORS_DIGEST_SIZE + 5], "big") & ((1 << 36) - 1)
    leaf_idx = int.from_bytes(digest[FORS_DIGEST_SIZE + 5 : FORS_DIGEST_SIZE + 7], "big") & ((1 << 9) - 1)

    seed_pad = pk_seed + bytes(48)
    cur = _fors_pk_from_sig(seed_pad, fors_sig, fors_digest, 0, tree_idx, leaf_idx)
    for j in range(SPHX_LAYER_COUNT):
        layer_sig = ht_sig[j * SPHX_XMSS_SIG_SIZE : (j + 1) * SPHX_XMSS_SIG_SIZE]
        cur = _xmss_pk_from_sig(seed_pad, leaf_idx, layer_sig, cur, j, tree_idx)
        leaf_idx = tree_idx & ((1 << SPHX_XMSS_HEIGHT) - 1)
        tree_idx >>= SPHX_XMSS_HEIGHT
    return cur == sl_root


def verify_shrincs_signature(message: bytes, signature: bytes, ctx: bytes,
                             pubkey: bytes, mode: int = 0) -> bool:
    """Verify a BIP 363 v0.2.0 SHRINCS signature under `mode` (0=any, 1=sf, 2=sl)."""
    if mode not in (0, 1, 2) or len(pubkey) != SHRINCS_PUBKEY_SIZE or len(ctx) > SHRINCS_CTX_MAX_SIZE or not signature:
        return False
    pk_seed, sl_root, sf_root = pubkey[:16], pubkey[16:32], pubkey[32:48]
    indicator = signature[0]
    if indicator == FXMSS_HEIGHT:
        if mode == 1:
            return False
        return _verify_stateless(message, signature, ctx, pk_seed, sl_root, sf_root)
    if mode == 2:
        return False
    return _verify_stateful(message, signature, ctx, pk_seed, sl_root, sf_root)


def checkshrincs_static_cost(mode: int | None, sig_bound: int,
                             msg_bound: int, ctx_bound: int) -> int:
    """Exact Part B static cost formula (design §6.2) for 0xfb / 0xfc."""
    h_msg_cu = (5 * (msg_bound + ctx_bound) + 1023) // 1024
    valid_mode = mode if mode in (0, 1, 2) else None
    if valid_mode == 1 or (valid_mode == 0 and sig_bound < SHRINCS_SL_SIG_SIZE):
        depth_bound = min(255, (sig_bound - 532) // 16 if sig_bound > 532 else 0)
        v_cu = 10 + 2 * (254 + depth_bound)
    else:
        v_cu = 10 + 2 * 2792  # 5594
    return v_cu + h_msg_cu
