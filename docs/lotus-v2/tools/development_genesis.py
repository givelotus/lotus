"""Reference builder for the absolute/1 development genesis recipe."""

from dataclasses import replace
from datetime import datetime
from hashlib import sha256
from blake3 import blake3
from lotus_v2_reference.block import (Coin, Parent, branch_leaf, empty_utxo_root,
    state_root, utxo_root, connect_complete_block, disconnect)
from lotus_v2_reference.block_cost import (BlockCostProfile,
    authenticated_transaction_costs, authenticated_envelope_cost)
from lotus_v2_reference.block_wire import (complete_transaction_root,
    encode_block_wire, decode_block_wire)
from lotus_v2_reference.block_seal import Header, block_id
from lotus_v2_reference.header_context import HeaderChainProfile
from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.encoding import Output
from lotus_v2_reference.signing import TxProfile, Input, Transaction, encode_transaction, identity_digests
from lotus_v2_reference.monetary import (Profile, initialize_genesis, block_cost,
    required_block_burn, advance, subsidy_index)
from lotus_v2_reference.vm import ASSIGNED, VMProfile

def H(tag, payload):
    return blake3(tag.encode('ascii') + b'\0' + payload).digest()


def build_absolute_v1(name, genesis_time):
    chain = H('Lotus/v2/development-chain', name.encode('ascii'))
    t0 = int(datetime.fromisoformat(genesis_time).timestamp())
    limit = 0x7fffff << 232
    p = dict(name=name, chain_id=chain.hex(), header_version=2, transaction_version=7,
        genesis_time=t0, genesis_bits=0x207fffff, pow_limit=limit,
        spacing_seconds=120, half_life_seconds=172800, mtp_window=11,
        coinbase_maturity=2, boot_shift=20, bootstrap_reserve=1048576000000,
        tail_formula_version=1, genesis_tail=1000000, genesis_work=2,
        initial_tail=1000000,
        initial_work=2, initial_ema=65536, ema_min=65536, ema_shift=10,
        tx_knee_shift=18, linear_shift=64, quad_shift=32,
        dust_limit=546, min_fee_per_kb=1000,
        max_inputs=256, max_outputs=256, max_mints=256,
        max_output_branches=16, max_output_paths=16, max_output_bytes=844,
        max_coin_bytes=917, max_script_bytes=8192, max_arguments=64,
        max_element_bytes=8192, max_branch_proof_depth=64,
        max_stack_items=256, max_altstack_items=256, max_vm_bytes=1048576,
        max_ast_depth=64, max_loop_depth=2, max_generic_iterations=256,
        max_invocation_cost=100000000, structural_byte_cost=1,
        max_block_transactions=4294967295, max_block_invocation_sum=(1<<128)-1,
        outer_schedule='conservative-block-cost-1',
        future_rule='local-utc-plus-window-retry', future_window_seconds=7200,
        hash_base=1, hash_byte=1,
        resolve_byte=1, asset_comparison=1,
        accounting_extensions='none', avalanche_payout_policy='disabled',
        max_amount=(1<<64)-1, max_aggregate=(1<<128)-1,
        max_tail_numerator=(1<<384)-1)
    base = {op:1 for op in ASSIGNED}
    for op in range(0x98, 0xb5): base[op] = 1000
    base[0xb3] = 10000  # LOG: fixed 64-round path
    base[0xb9] = 64     # HASH256: double-hash schedule
    base[0xbe] = base[0xbf] = 64  # application hash prefix allowance
    base[0xc2] = 256    # fixed-size signing preimage allowance
    for op in (0xbb, 0xbc, 0xbd): base[op] = 50000
    for op in sorted(ASSIGNED):
        p[f'opcode_{op:02x}'] = f'{base[op]},1,1'
    params = ('Lotus/v2/development-profile/1\n' + ''.join(
        f'{key}={p[key]}\n' for key in sorted(p))).encode('ascii')
    profile_digest = H('Lotus/v2/p2p/profile', params)
    TX = TxProfile(256,256,256,8192,64,8192,64)
    M = Profile(20,18,10,65536,64,32,546,1000,1000000,2)
    COST = BlockCostProfile(1,1,1,1)
    VM = VMProfile(8192,64,8192,256,256,1048576,64,100000000,1,
        {op:(lambda operands, results, b=b: b+sum(operands)+sum(results)) for op,b in base.items()})
    initial = initialize_genesis(M, bootstrap_reserve=1048576000000,
        tail_subsidy=1000000, genesis_work=2, ema_block_cost=65536)
    assert compact_decode(0x207fffff,limit)==limit
    assert (1<<256)//(limit+1)==initial.prev_work
    note = H('Lotus/v2/development-genesis-note', name.encode('ascii'))
    gtx = Transaction(0,(Input(bytes(32),0,0xffffffff,2),),
        (Output(2,0,None,(note,),()),))
    assert len(encode_transaction(gtx,TX))==101

    def mine(header):
        for nonce in range(1<<64):
            h=replace(header,nonce=nonce)
            if int.from_bytes(block_id(chain,h),'little')<=limit:return h
        raise RuntimeError('nonce exhaustion')
    genesis = mine(Header(bytes(32),0x207fffff,t0,0,2,240,0,
        complete_transaction_root((gtx,),TX,chain), state_root(chain,0,empty_utxo_root(),initial)))
    gwire = encode_block_wire(genesis,(gtx,),TX)
    assert decode_block_wire(gwire,TX,chain).transactions==(gtx,)
    # All genesis native outputs total zero; its sole IS_BURN output is pruned.
    assert sum(o.value for o in gtx.outputs)==0 and gtx.outputs[0].flags==2
    pubkey=bytes.fromhex('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')
    script=b'\x20'+pubkey+b'\xbb'
    policy=branch_leaf(script)
    cb=Transaction(0,(Input(block_id(chain,genesis),1,0xffffffff,2),),
        (Output(0,0,None,(policy,),((0,),)),))
    linear=authenticated_transaction_costs(cb,TX,{},1,t0,0,COST).account_linear
    envelope=authenticated_envelope_cost(1,1,COST)
    cost=block_cost(envelope,(linear,),M)
    # A coinbase-only block: its whole cost is own cost, never indexed (P05).
    index=subsidy_index(initial,M)
    floor=required_block_burn(cost,cost,initial.ema_block_cost,index,M)
    # Work never falls below 2 = W_g (pow_limit is the genesis target), so the
    # tail never falls below T_g; the floor stays below it at every u64 EMA.
    assert (1<<256)//(limit+1)==M.genesis_work
    assert max(242,required_block_burn(cost,cost,(1<<64)-1,index,M))<M.genesis_tail
    payout=2000000-max(242,floor)
    cb=replace(cb,outputs=(replace(cb.outputs[0],value=payout),))
    tr=advance(M,initial,work=2,transactions=(),coinbase_native_outputs=payout,
        coinbase_native_burn=0,coinbase_bytes=103,tx_frame_prefix_bytes=1,
        account_block_cost=cost,enforce_block_cost=cost,enforce_own_cost=cost,fee_index=index)
    id1=identity_digests(cb,TX,chain)
    coin=Coin(id1.txid,0,payout,policy,1,t0,True,cb.outputs[0])
    root=utxo_root({coin.key():coin})
    first=mine(Header(block_id(chain,genesis),0x207fffff,t0+120,0,2,242,1,
        complete_transaction_root((cb,),TX,chain),state_root(chain,1,root,tr.state)))
    fwire=encode_block_wire(first,(cb,),TX)
    parent=Parent(chain,0,t0,genesis.state_root,initial,genesis)
    hp=HeaderChainProfile(chain,2,t0,0x207fffff,limit,172800,120)
    coins={}
    bad_cb=replace(cb,outputs=(replace(cb.outputs[0],value=payout+1),))
    bad_header=mine(replace(first,tx_root=complete_transaction_root((bad_cb,),TX,chain)))
    bad_wire=encode_block_wire(bad_header,(bad_cb,),TX)
    try:
        connect_complete_block(bad_wire,parent,[genesis],hp,coins,initial,M,COST,
            tx_profile=TX,vm_profile=VM,block_cap=(1<<128)-1,coinbase_maturity=2)
        raise AssertionError('overclaim accepted')
    except ValueError as error:
        assert 'coinbase overclaims' in str(error) and coins=={}
    accepted=connect_complete_block(fwire,parent,[genesis],hp,coins,initial,M,COST,
        tx_profile=TX,vm_profile=VM,block_cap=(1<<128)-1,coinbase_maturity=2)
    assert accepted.state_root==first.state_root and accepted.monetary_bytes==tr.state.to_bytes()
    assert disconnect(accepted.undo,coins)==initial and coins=={}
    # External future eligibility rule, with explicitly injected test UTC time.
    assert first.time <= (t0+120)+7200
    manifest=dict(name=name,chain_id=chain.hex(),profile_digest=profile_digest.hex(),
        genesis_id=block_id(chain,genesis).hex(),genesis_hex=gwire.hex(),
        first_id=block_id(chain,first).hex(),first_hex=fwire.hex(),genesis_nonce=genesis.nonce,
        first_nonce=first.nonce,genesis_time=t0,pow_limit_le=limit.to_bytes(32,'little').hex(),
        initial_state=initial.to_bytes().hex(),first_state=tr.state.to_bytes().hex(),
        linear_cost=linear,envelope_cost=envelope,block_cost=cost,burn_floor=floor,payout=payout,
        genesis_txid=identity_digests(gtx,TX,chain).txid.hex(),
        genesis_txhash=identity_digests(gtx,TX,chain).txhash.hex(),first_txid=id1.txid.hex(),
        genesis_txroot=genesis.tx_root.hex(),genesis_stateroot=genesis.state_root.hex(),
        first_txroot=first.tx_root.hex(),first_stateroot=first.state_root.hex(),
        parameter_bytes=len(params),parameter_sha256=sha256(params).hexdigest(),
        parameter_hex=params.hex(),
        netmagic='d76c32a9',tcp_port=10605,rpc_port=10604,
        future_eligibility_seconds=7200, receive_limit=2097152)
    return manifest
