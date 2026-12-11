#!/usr/bin/env python3
"""Re-seal the reorg-recovery block vectors after the size surcharge was removed.

The daemon's reorg-recovery tests (test_reorg_recovery.cpp and the
development-runtime fixtures copied from it) pin complete blocks whose
generator is no longer in either repository. A block's header commits to its
monetary record, and the record's last field, ema_block_cost, moves by

    E' = E - (E >> w) + (block_cost >> w)

Block cost used to include a surcharge (L * L) >> S_tx_knee on every
transaction. It no longer does, so a block whose cost crosses a multiple of
2^w differently has a different record, state root and block id, and every
descendant has a different parent id. A coinbase names its block's parent, so
a re-parented block also has a new coinbase, transaction root, coinbase coins
and UtxoRoot. Ordinary transactions, values, scripts and timestamps stay
byte-identical.

The corpus has no cost field, so the caller states the change in the one
quantity that matters, block_cost >> w, as OLD=NEW pairs (read from the
native code, which computes the cost). For every row this script first proves
it read the row correctly, recomputing the header's state root and the block
id, the transaction root and the UtxoRoot from the pinned values. It then
rewrites the record's ema_block_cost from its parent's new record, names the
re-sealed parent in the coinbase, renames the coinbase's coins, commits the
new roots, points the header at its re-sealed parent and searches nonces
upward from zero.

    reseal_reorg_vectors_cost.py --step 17=16 FILE...

Each FILE is rewritten in place; the old -> new value map is printed.
"""

import argparse
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from lotus_v2_reference.block import PAYMENT_TX_PROFILE, tagged  # noqa: E402
from lotus_v2_reference.block_wire import (  # noqa: E402
    complete_transaction_root, decode_block_wire)
from lotus_v2_reference.encoding import Reader, encode_compact_size  # noqa: E402
from lotus_v2_reference.signing import decode_transaction, identity_digests  # noqa: E402
from lotus_v2_reference.block_seal import (  # noqa: E402
    HEADER_SIZE, Header, block_id, decode_target, meets_target, parse_header,
    serialize_header)

# The corpus's development profile (ReorgProfiles in the test).
CHAIN_ID = bytes.fromhex("63b5ddca6f75cbc64df5ff128cadd35e8658905595afc290b7698b2419b9745c")
POW_LIMIT = bytes.fromhex("0000000000000000000000000000000000000000000000000000000000ffff7f")
EMA_SHIFT = 10
GENESIS_EMA = 65536
ROW = re.compile(r'\{"([a-z0-9-]+)",\s*"([0-9a-f]*)",\s*"([0-9a-f]*)",\s*"([0-9a-f]*)",'
                 r'\s*"([0-9a-f]*)",\s*\{([^}]*)\}\}')

parser = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("--step", action="append", default=[], metavar="OLD=NEW")
parser.add_argument("files", type=pathlib.Path, nargs="+")
args = parser.parse_args()
steps = {int(a): int(b) for a, b in (s.split("=") for s in args.step)}


def state_root(height, root, monetary):
    payload = bytes([0]) + CHAIN_ID + height.to_bytes(8, "little") + root
    payload += bytes([len(monetary)]) + monetary
    assert len(payload) == 130
    return tagged("Lotus/v2/state", payload)


def utxo_root(records):
    """The UtxoRoot these tests' node computes over encoded coin records: a
    leaf per coin and a node at every depth where two or more keys remain."""
    def key(record):
        tail = int.from_bytes(record[28:32], "little") ^ int.from_bytes(record[32:36], "little")
        return record[:28] + tail.to_bytes(4, "little")

    def fold(rows, depth):
        if not rows:
            return tagged("Lotus/v2/utxo", bytes([2]))
        if len(rows) == 1:
            raw = rows[0][1]
            return tagged("Lotus/v2/utxo",
                          bytes([0]) + rows[0][0] + encode_compact_size(len(raw)) + raw)
        left = [r for r in rows if not (r[0][depth // 8] >> (depth % 8)) & 1]
        right = [r for r in rows if (r[0][depth // 8] >> (depth % 8)) & 1]
        return tagged("Lotus/v2/utxo", bytes([1]) + depth.to_bytes(2, "little")
                      + fold(left, depth + 1) + fold(right, depth + 1))
    return fold([(key(r), r) for r in records], 0)


def ema_of(record):
    return int.from_bytes(record[-8:], "little")


def remember(mapping, old, new):
    if mapping.setdefault(old, new) != new:
        sys.exit(f"{old[:16]}: two different replacements")


def decode(wire):
    """The block's transaction ids and transaction root, recomputed."""
    block = decode_block_wire(wire, PAYMENT_TX_PROFILE, CHAIN_ID)
    return [identity_digests(tx, PAYMENT_TX_PROFILE, CHAIN_ID).txid
            for tx in block.transactions]


rows = {}
for f in args.files:
    for name, wire, bid, root, money, coins in ROW.findall(f.read_text()):
        row = (wire, bid, root, money, tuple(re.findall(r'"([0-9a-f]+)"', coins)))
        if rows.setdefault(name, row) != row:
            sys.exit(f"{name}: differs between files")

by_id = {r[1]: r for r in rows.values()}
mapping = {}   # old hex -> new hex
new_ids = {}   # old block id -> new block id
new_ema = {}   # old block id -> ema_block_cost of the re-sealed block
new_tx = {}    # old coinbase id -> new coinbase id
target = decode_target(0x207FFFFF, POW_LIMIT)
pending = dict(rows)
while pending:
    progressed = False
    for name, (wire, bid, root, money, coins) in list(pending.items()):
        raw = bytes.fromhex(wire)
        h = parse_header(raw[:HEADER_SIZE])
        prev = h.prev_id.hex()
        if prev in (r[1] for n, r in pending.items() if n != name):
            continue  # parent not re-sealed yet
        progressed = True
        del pending[name]
        if block_id(CHAIN_ID, h).hex() != bid:
            sys.exit(f"{name}: block id does not recompute")
        old_tx = decode(raw)  # also proves the transaction root
        body = raw[HEADER_SIZE:]
        tx_root = h.tx_root
        records = [bytes.fromhex(c) for c in coins]
        if prev in new_ids:
            # The coinbase names the parent: once, by its id.
            if body.count(h.prev_id) != 1:
                sys.exit(f"{name}: the body does not name its parent once")
            body = body.replace(h.prev_id, bytes.fromhex(new_ids[prev]))
            reparented = serialize_header(h) + body
            # decode_block_wire checks the header's root; read the new one from
            # the transactions instead.
            reader = Reader(body)
            txs = []
            for _ in range(reader.integer(4)):
                txs.append(decode_transaction(
                    reader.take(reader.compact_size(max_value=reader.remaining)),
                    PAYMENT_TX_PROFILE))
            reader.finish()
            tx_root = complete_transaction_root(txs, PAYMENT_TX_PROFILE, CHAIN_ID)
            ids = [identity_digests(tx, PAYMENT_TX_PROFILE, CHAIN_ID).txid for tx in txs]
            if ids[1:] != old_tx[1:]:
                sys.exit(f"{name}: an ordinary transaction changed")
            new_tx[old_tx[0]] = ids[0]
            remember(mapping, old_tx[0].hex(), ids[0].hex())
        state = h.state_root
        record = bytes.fromhex(money)
        if root:
            if utxo_root(records).hex() != root:
                sys.exit(f"{name}: pinned root does not recompute")
            if state_root(h.height, bytes.fromhex(root), record) != state:
                sys.exit(f"{name}: header state root does not recompute")
            if prev in by_id:
                if not by_id[prev][3]:
                    sys.exit(f"{name}: parent pins no monetary record")
                old_parent = ema_of(bytes.fromhex(by_id[prev][3]))
                parent = new_ema[prev]
            elif h.height == 1:
                old_parent = parent = GENESIS_EMA
            else:
                sys.exit(f"{name}: parent is not in the corpus")
            step = ema_of(record) - (old_parent - (old_parent >> EMA_SHIFT))
            ema = parent - (parent >> EMA_SHIFT) + steps.get(step, step)
            new_ema[bid] = ema
            new_record = record[:-8] + ema.to_bytes(8, "little")
            # A coin record begins with the id of the transaction that made it.
            new_records = [new_tx.get(r[:32], r[:32]) + r[32:] for r in records]
            for old, new in zip(records, new_records):
                if old != new:
                    remember(mapping, old.hex(), new.hex())
            new_root = utxo_root(new_records)
            if new_record != record:
                remember(mapping, money, new_record.hex())
            if new_root.hex() != root:
                remember(mapping, root, new_root.hex())
            state = state_root(h.height, new_root, new_record)
        if state == h.state_root and prev not in new_ids:
            print(f"{name}: unchanged (cost step {step if root else '-'})")
            continue
        parent_id = bytes.fromhex(new_ids.get(prev, prev))
        for nonce in range(1 << 32):
            nh = Header(parent_id, h.bits, h.time, nonce, h.version, h.size, h.height,
                        tx_root, state)
            nid = block_id(CHAIN_ID, nh)
            if meets_target(nid, target):
                break
        new_ids[bid] = nid.hex()
        remember(mapping, bid, nid.hex())
        remember(mapping, wire, (serialize_header(nh) + body).hex())
        print(f"{name}: id {bid[:16]} -> {nid.hex()[:16]}"
              + (f", cost step {step} -> {steps.get(step, step)}, ema {ema_of(record)} -> {ema}"
                 if root else ""))
    if not progressed:
        sys.exit("rows do not form a tree")

for f in args.files:
    s = f.read_text()
    hits = 0
    for old in sorted(mapping, key=len, reverse=True):
        hits += s.count(old)
        s = s.replace(old, mapping[old])
    f.write_text(s)
    print(f"{f}: {hits} replacements")
