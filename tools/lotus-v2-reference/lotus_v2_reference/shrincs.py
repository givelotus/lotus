"""BIP 363 (SHRINCS) v0.2.0 signature verification for CHECKDATASIG(VERIFY)
and CHECKDATAMULTISIG(VERIFY) algorithms 7 (either), 8 (stateful only),
and 9 (stateless only), with empty BIP 363 context.

The rule is ``shrincs_verify`` of BIP 363 at bitcoin/bips commit
0e04c857ad30c1fd26f7875e1981f64cf35f0c91 (bip-0363/impl/shrincs.py, vendored
byte for byte as vectors/_bip363_shrincs.py), with Lotus's mode restriction:
mode 1 accepts only stateful signatures, mode 2 only stateless ones, mode 0
either. This module is written separately from the BIP's code so that the
shared vectors compare two implementations.

Stateful path: an FXMSS tree of height 255 whose leaves are WOTS+C keys
(w = 16, 32 chains, constant digit sum 240). Stateless path: SLH-DSA with
5 layers of 9-level XMSS trees and 10 FORS trees of height 13.
"""
from __future__ import annotations

import hashlib

N = 16
PUBKEY_SIZE = 48
CTX_MAX = 255
SF_SIG_MIN = 548
SF_SIG_MAX = 4615
SL_SIG = 5777

FXMSS_HEIGHT = 255
INDEX_BITS = 32
WOTS_C_CHAINS = 32
WOTS_C_SUM = 240
WOTS_TW_CHAINS = 35  # 32 message digits and 3 checksum digits
SPHX_LAYERS = 5
SPHX_HEIGHT = 9
FORS_HEIGHT = 13
FORS_TREES = 10
FORS_DIGEST = 17
FORS_SIG = N * FORS_TREES * (FORS_HEIGHT + 1)
XMSS_SIG = N * (WOTS_TW_CHAINS + SPHX_HEIGHT)

# Address types.
WOTS_TW_HASH, WOTS_TW_PK, XMSS_TREE, FORS_TREE, FORS_ROOTS = 0, 1, 2, 3, 4
WOTS_C_HASH, WOTS_C_PK, FXMSS_TREE, WOTS_C_GRIND = 16, 17, 18, 22


def _sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def _adrs(height: int, index: int, kind: int, w1: int = 0, w2: int = 0, w3: int = 0) -> bytes:
    return (height.to_bytes(1, "big") + index.to_bytes(8, "big") + bytes((kind,))
            + w1.to_bytes(4, "big") + w2.to_bytes(4, "big") + w3.to_bytes(4, "big"))


def _tweak(seed: bytes, adrs: bytes, data: bytes) -> bytes:
    # pk_seed padded to a 64-byte block, the address, then the input.
    return _sha256(seed + bytes(48) + adrs + data)[:N]


def _nibbles(data: bytes) -> list[int]:
    return [d for b in data for d in (b >> 4, b & 15)]


def _chain(seed: bytes, node: bytes, start: int, adrs: callable) -> bytes:
    for step in range(start, 15):
        node = _tweak(seed, adrs(step), node)
    return node


def _merkle(seed: bytes, node: bytes, index: int, auth: bytes, adrs: callable) -> bytes:
    for level in range(len(auth) // N):
        sibling = auth[level * N:(level + 1) * N]
        pair = sibling + node if (index >> level) & 1 else node + sibling
        node = _tweak(seed, adrs(level, index >> (level + 1)), pair)
    return node


def _stateful(message: bytes, sig: bytes, ctx: bytes, seed: bytes,
              sl_root: bytes, sf_root: bytes) -> bool:
    if not SF_SIG_MIN <= len(sig) <= SF_SIG_MAX:
        return False
    height = sig[0]
    depth = FXMSS_HEIGHT - height
    width = (min(depth, INDEX_BITS) + 7) // 8
    index = int.from_bytes(sig[17:17 + width], "big")
    if depth < INDEX_BITS and index >= 1 << depth:
        return False
    body = sig[17 + width:]
    if len(body) != 2 + N * (WOTS_C_CHAINS + depth):
        return False
    r = sig[1:17]
    leaf = bytes((height,)) + index.to_bytes(8, "big")
    bound = bytes((0, len(ctx))) + ctx + sl_root + message
    digest = _sha256(r + seed + _sha256(r + seed + sf_root + leaf + bound) + leaf)
    # H_grind hashes the first 10 address bytes, the digest, 8 zero bytes
    # and the 2-byte counter.
    grind = _sha256(seed + bytes(48) + leaf + bytes((WOTS_C_GRIND,)) + digest + bytes(8) + body[:2])[:N]
    digits = _nibbles(grind)
    if sum(digits) != WOTS_C_SUM:
        return False
    tips = b"".join(
        _chain(seed, body[2 + i * N:2 + (i + 1) * N], digits[i],
               lambda step, i=i: _adrs(height, index, WOTS_C_HASH, 0, i, step))
        for i in range(WOTS_C_CHAINS))
    node = _tweak(seed, _adrs(height, index, WOTS_C_PK), tips)
    # index >> level is 0 from level 32 up: index < 2**32.
    node = _merkle(seed, node, index, body[2 + N * WOTS_C_CHAINS:],
                   lambda level, parent: _adrs(height + level + 1, parent, FXMSS_TREE))
    return node == sf_root


def _wots_tw(seed: bytes, sig: bytes, message: bytes, layer: int, tree: int, leaf: int) -> bytes:
    digits = _nibbles(message)
    checksum = 15 * 32 - sum(digits)
    digits += [(checksum >> 8) & 15, (checksum >> 4) & 15, checksum & 15]
    tips = b"".join(
        _chain(seed, sig[i * N:(i + 1) * N], digits[i],
               lambda step, i=i: _adrs(layer, tree, WOTS_TW_HASH, leaf, i, step))
        for i in range(WOTS_TW_CHAINS))
    return _tweak(seed, _adrs(layer, tree, WOTS_TW_PK, leaf), tips)


def _fors(seed: bytes, sig: bytes, digest: bytes, tree: int, leaf: int) -> bytes:
    bits = int.from_bytes(digest, "big")
    total = 8 * len(digest)
    roots = b""
    for i in range(FORS_TREES):
        value = (bits >> (total - FORS_HEIGHT * (i + 1))) & ((1 << FORS_HEIGHT) - 1)
        index = (i << FORS_HEIGHT) + value
        part = sig[i * N * (FORS_HEIGHT + 1):(i + 1) * N * (FORS_HEIGHT + 1)]
        node = _tweak(seed, _adrs(0, tree, FORS_TREE, leaf, 0, index), part[:N])
        node = _merkle(seed, node, index, part[N:],
                       lambda level, parent: _adrs(0, tree, FORS_TREE, leaf, level + 1, parent))
        roots += node
    return _tweak(seed, _adrs(0, tree, FORS_ROOTS, leaf), roots)


def _stateless(message: bytes, sig: bytes, ctx: bytes, seed: bytes,
               sl_root: bytes, sf_root: bytes) -> bool:
    if len(sig) != SL_SIG:
        return False
    r = sig[1:17]
    contextualized = bytes((0, len(ctx))) + ctx + sf_root + message
    digest = _sha256(r + seed + _sha256(r + seed + sl_root + contextualized) + bytes(4))
    tree = int.from_bytes(digest[FORS_DIGEST:FORS_DIGEST + 5], "big") & ((1 << 36) - 1)
    leaf = int.from_bytes(digest[FORS_DIGEST + 5:FORS_DIGEST + 7], "big") & ((1 << SPHX_HEIGHT) - 1)
    node = _fors(seed, sig[17:17 + FORS_SIG], digest[:FORS_DIGEST], tree, leaf)
    layers = sig[17 + FORS_SIG:]
    for layer in range(SPHX_LAYERS):
        part = layers[layer * XMSS_SIG:(layer + 1) * XMSS_SIG]
        node = _wots_tw(seed, part[:N * WOTS_TW_CHAINS], node, layer, tree, leaf)
        node = _merkle(seed, node, leaf, part[N * WOTS_TW_CHAINS:],
                       lambda level, parent, layer=layer, tree=tree:
                       _adrs(layer, tree, XMSS_TREE, 0, level + 1, parent))
        leaf = tree & ((1 << SPHX_HEIGHT) - 1)
        tree >>= SPHX_HEIGHT
    return node == sl_root


def verify(message: bytes, signature: bytes, ctx: bytes, pubkey: bytes, mode: int = 0) -> bool:
    """True when `signature` is a valid BIP 363 signature on `message` under
    `pubkey` and `ctx` that `mode` admits (0 either path, 1 stateful only,
    2 stateless only). Every malformed signature is False; the VM checks the
    mode, key and context before calling this."""
    if mode not in (0, 1, 2) or len(pubkey) != PUBKEY_SIZE or len(ctx) > CTX_MAX or not signature:
        return False
    seed, sl_root, sf_root = pubkey[:16], pubkey[16:32], pubkey[32:]
    if signature[0] == FXMSS_HEIGHT:
        return mode != 1 and _stateless(message, signature, ctx, seed, sl_root, sf_root)
    return mode != 2 and _stateful(message, signature, ctx, seed, sl_root, sf_root)
