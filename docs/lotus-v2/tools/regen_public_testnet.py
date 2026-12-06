"""Regenerate the lotus-v2-public-testnet-1 proposal genesis on the 2026-12-05 issuance rules.

Run: cd tools/lotus-v2-reference && PYTHONPATH=. .venv/bin/python <this file> [--write]
Keeps the proposal's name, ChainID, coinbase commitment, target and network fields.
"""
import hashlib, json, sys
from dataclasses import replace
from pathlib import Path
from blake3 import blake3
from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.block import empty_utxo_root, state_root as fixed_state_root, tagged
from lotus_v2_reference.block_seal import block_id
from lotus_v2_reference.block_wire import complete_transaction_root, encode_block_wire, decode_block_wire
from lotus_v2_reference.signing import TxProfile, identity_digests
from lotus_v2_reference.monetary import Profile, initialize_genesis, state_tail

PATH = Path('../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json')
ID = 'lotus-v2-public-testnet-1'
text = PATH.read_text()
registry = json.loads(text)
p = registry['profiles'][ID]; g = p['genesis']; n = p['network']
chain = bytes.fromhex(p['signing_chain_id_hex'])
txp = TxProfile(256, 256, 256, 8192, 64, 8192, 64)
old = decode_block_wire(bytes.fromhex(g['block_hex']), txp, chain)
assert block_id(chain, old.header).hex() == p['genesis_rpc_hex'], 'existing entry does not reproduce'

XPI = 10**6


def record_only_state_root(chain_id, height, root, monetary):
    """The state root an earlier run of this script wrote: the record alone, without the
    header history root. Kept only to recognise such an entry before replacing it."""
    record = monetary.to_bytes()
    return tagged("Lotus/v2/state", bytes([0]) + chain_id + height.to_bytes(8, "little") + root
                  + bytes([len(record)]) + record)


# P02 StateRoot: the 100-byte record is followed by the 32-byte header history root at
# every height (zero at genesis), 132 committed bytes. The reference's block.state_root
# builds that preimage, and the daemon's StateRoot is the cross-check.
state_root = fixed_state_root

from lotus_v2_reference.monetary import MonetaryState as _MS
_old = _MS.from_bytes(bytes.fromhex(g['initial_monetary_state_hex']))
assert old.header.state_root in (state_root(chain, 0, empty_utxo_root(), _old),
                                 record_only_state_root(chain, 0, empty_utxo_root(), _old)), \
    'existing state root reproduces under neither form'
TIME = 1796428800  # 2026-12-05T00:00:00Z
pow_limit = int(n['pow_limit_be_hex'], 16)
bits = int(g['bits_hex'], 16)
target = compact_decode(bits, pow_limit)
work = (1 << 256) // (target + 1)
profile = Profile(boot_shift=22, tx_knee_shift=18, ema_shift=10, ema_min=1 << 34, linear_shift=32,
                  quad_shift=32, dust_limit=546, min_fee_per_kb=1000, genesis_tail=2_400_000 * XPI,
                  genesis_work=work, ref_shift=19, index_tail=7_000 * XPI)
state = initialize_genesis(profile, bootstrap_reserve=42_000_000_000_000 * XPI,
                           tail_subsidy=profile.genesis_tail, genesis_work=work, ema_block_cost=1 << 34)
assert len(state.to_bytes()) == 100 and state_tail(profile, state) == profile.genesis_tail
txs = old.transactions
header = replace(old.header, time=TIME, nonce=0,
                 tx_root=complete_transaction_root(txs, txp, chain),
                 state_root=state_root(chain, 0, empty_utxo_root(), state))
assert header.tx_root == old.header.tx_root
while int.from_bytes(block_id(chain, header), 'little') > target:
    header = replace(header, nonce=header.nonce + 1)
wire = encode_block_wire(header, txs, txp)
assert decode_block_wire(wire, txp, chain).header == header and len(wire) == 240
gid = block_id(chain, header)
ids = identity_digests(txs[0], txp, chain)
assert ids.txid.hex() == g['coinbase_txid_native_hex']
profile_id = blake3(b'Lotus/v2/header/body\0' + gid).hexdigest()
old_profile_id = blake3(b'Lotus/v2/header/body\0' + bytes.fromhex(p['genesis_rpc_hex'])).hexdigest()
print('chronik profile id derivation reproduces the old value:', old_profile_id == p['chronik_index_profile_id'])

p['genesis_rpc_hex'] = p['genesis_chronik_hex'] = gid.hex()
p['caip2'] = 'bip122:' + gid.hex()[:32]
if old_profile_id == p['chronik_index_profile_id']:
    p['chronik_index_profile_id'] = profile_id
g.update(time_utc='2026-12-05T00:00:00+00:00', unix_time=TIME, nonce=header.nonce,
         block_hex=wire.hex(), block_sha256=hashlib.sha256(wire).hexdigest(),
         state_root_native_hex=header.state_root.hex(),
         initial_monetary_state_hex=state.to_bytes().hex(), work=work)
c = p['proposed_consensus']
updated = {}
for key, value in c.items():
    if key == 'initial_bootstrap_reserve_atoms':
        # Above 2^53: a decimal string, as the fee vectors write large amounts.
        updated[key] = str(state.bootstrap_reserve)
        continue
    updated[key] = {'bootstrap_shift': 22, 'tail_formula_version': 2,
                    'initial_tail_atoms': profile.genesis_tail}.get(key, value)
    if key == 'initial_tail_atoms':
        updated['reference_work_shift'] = 19
        updated['genesis_work'] = work
        updated['subsidy_index_tail_atoms'] = profile.fee_index_tail
p['proposed_consensus'] = updated
print(json.dumps({k: p[k] for k in ('genesis_rpc_hex', 'caip2', 'chronik_index_profile_id')}, indent=1))
print(json.dumps(g, indent=1)); print(json.dumps(updated, indent=1))
if '--write' in sys.argv:
    indent = len(text.split('\n')[1]) - len(text.split('\n')[1].lstrip())
    PATH.write_text(json.dumps(registry, indent=indent) + ('\n' if text.endswith('\n') else ''))
