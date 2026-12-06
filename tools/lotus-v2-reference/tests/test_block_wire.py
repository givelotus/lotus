import unittest
from dataclasses import replace
from lotus_v2_reference.block import (Parent, Coin, OP_TRUE, OUTPUT_PROFILE,
    connect_complete_block, encode_native_output, state_root, utxo_root, branch_leaf)
from lotus_v2_reference.block_cost import (BlockCostProfile, authenticated_transaction_costs,
    authenticated_envelope_cost)
from lotus_v2_reference.block_wire import (complete_transaction_root, encode_block_wire,
    decode_block_wire)
from lotus_v2_reference.block_seal import Header, block_id, serialize_header
from lotus_v2_reference.signing import Input, Witness, Transaction, encode_transaction
from lotus_v2_reference.encoding import Output, encode_compact_size
from lotus_v2_reference.block import PAYMENT_TX_PROFILE as TX
from lotus_v2_reference.dev_genesis import make_development_genesis, DEVELOPMENT_GENESIS
from lotus_v2_reference.header_context import HeaderChainProfile
from lotus_v2_reference.monetary import advance, block_cost, subsidy_index

COST = BlockCostProfile(1, 1, 1, 1)  # explicit unit schedule, not launch values
CHAIN = bytes(32)

def cb(parent=bytes(32), height=1, *, burn=True, data=None):
    output = Output(2 if burn else 0, 0, None, (bytes(32),), () if burn else ((0,),))
    return Transaction(0, (Input(parent,height,0xffffffff,2,0,(),data),), (output,))

def ordinary(*, arguments=(), outputs=()):
    return Transaction(0, (Input(bytes([7])*32,0,0xffffffff,1,0,
                       (Witness(OP_TRUE,(),arguments),)),), outputs)

def framed(txs, **kwargs):
    size = 138 + sum(len(encode_transaction(tx, TX)) +
        len(encode_compact_size(len(encode_transaction(tx, TX)))) for tx in txs)
    root = complete_transaction_root(txs, TX, CHAIN)
    header = Header(bytes(32),0x1d00ffff,1,0,2,size,1,root,bytes(32))
    return encode_block_wire(replace(header, **kwargs), txs, TX)

class BlockWireTests(unittest.TestCase):
    def test_canonical_roundtrip_and_exact_charge(self):
        tx = cb()
        wire = framed((tx,))
        block = decode_block_wire(wire, TX, CHAIN)
        self.assertEqual(block.transactions, (tx,))
        self.assertEqual(block.frame_prefix_bytes, (1,))
        self.assertEqual(len(wire), 240)
        charges = authenticated_transaction_costs(tx, TX, {}, 1, 0, 0, COST)
        envelope = authenticated_envelope_cost(1, 1, COST)
        self.assertEqual(charges.account_linear, charges.enforce_linear)
        self.assertEqual(charges.account_linear, 1570)
        self.assertEqual(envelope, 993)
        self.assertEqual(block_cost(envelope, (1570,), DEVELOPMENT_GENESIS),310675)

    def test_empty_missing_misplaced_and_duplicate_ids(self):
        for txs in ((), (ordinary(),), (ordinary(), cb()), (cb(), cb())):
            with self.assertRaises(ValueError):
                complete_transaction_root(txs, TX, CHAIN)
        # Same TxID despite different arguments, no output insertion to catch it.
        burned = Output(2, 0, None, (bytes(32),), ())
        with self.assertRaisesRegex(ValueError, 'duplicate transaction id'):
            complete_transaction_root((cb(), ordinary(outputs=(burned,)),
                ordinary(arguments=(b'x',), outputs=(burned,))), TX, CHAIN)

    def test_every_transaction_has_an_output(self):
        # C06: a transaction with no outputs is invalid, ordinary or coinbase.
        # One that should carry nothing forward uses a burn output.
        from lotus_v2_reference.signing import SigningError, _output_bytes, decode_transaction
        burned = Output(2, 0, None, (bytes(32),), ())
        empty = ordinary()
        with self.assertRaisesRegex(SigningError, 'transaction header'):
            encode_transaction(empty, TX)
        with self.assertRaisesRegex(SigningError, 'transaction header'):
            encode_transaction(replace(cb(), outputs=()), TX)
        with self.assertRaisesRegex(ValueError, 'transaction header'):
            complete_transaction_root((cb(), empty), TX, CHAIN)
        wire = encode_transaction(ordinary(outputs=(burned,)), TX)
        self.assertEqual(decode_transaction(wire, TX).outputs, (burned,))
        # The same bytes with the output count set to zero and the output cut.
        self.assertEqual(wire[14:16], b"\x01\x00")
        stripped = wire[:14] + b"\x00\x00" + wire[16:len(wire) - len(_output_bytes(burned))]
        with self.assertRaisesRegex(ValueError, 'transaction count'):
            decode_transaction(stripped, TX)

    def test_frame_mutations(self):
        wire = framed((cb(),))
        block = decode_block_wire(wire, TX, CHAIN)
        candidates = [wire[:-1], wire+b'x']
        # Keep supplied size consistent to exercise exact consumption separately.
        candidates.append(serialize_header(replace(block.header,size=len(wire)+1))+wire[134:]+b'x')
        candidates.append(serialize_header(replace(block.header,size=len(wire)+2))+wire[134:138]+b'\xfd\x65\x00'+wire[139:])
        for count in (0, 2, 0xffffffff):
            candidates.append(wire[:134]+count.to_bytes(4,'little')+wire[138:])
        candidates.append(wire[:139]+b'\x08'+wire[140:])  # tx version
        candidates.append(framed((cb(),), tx_root=bytes(32)))
        for bad in candidates:
            with self.assertRaises(ValueError):
                decode_block_wire(bad, TX, CHAIN)
        for cut in range(len(wire)):
            with self.assertRaises(ValueError):
                decode_block_wire(wire[:cut], TX, CHAIN)

    def test_cost_includes_coinbase_data_state_and_proof(self):
        bare, data, created = cb(), cb(data=b'x'*253), cb(burn=False)
        charge = lambda tx: authenticated_transaction_costs(tx, TX, {}, 1, 0, 0, COST).account_linear
        self.assertGreater(charge(data), charge(bare)+253)
        self.assertGreater(charge(created), charge(bare)+256)
        huge = BlockCostProfile((1<<64)-1, 1, 1, 1)
        with self.assertRaisesRegex(ValueError, 'linear cost'):
            authenticated_transaction_costs(bare, TX, {}, 1, 0, 0, huge)

    def test_existing_genesis_cannot_fund_first_complete_block(self):
        # Minimum burn coinbase is 101 bytes; K = 101+134+4+1 =240 >202.
        from lotus_v2_reference.dev_genesis import initial_test_state, HEADER_BITS
        state = initial_test_state()
        tx = cb()
        self.assertEqual(len(encode_transaction(tx,TX)),101)
        self.assertEqual((state.bootstrap_reserve>>DEVELOPMENT_GENESIS.boot_shift)+state.tail_subsidy,202)
        with self.assertRaisesRegex(ValueError, 'insufficient .*entitlement'):
            advance(DEVELOPMENT_GENESIS,state,work=state.prev_work,transactions=(),
                coinbase_native_outputs=0,coinbase_native_burn=0,coinbase_bytes=101,
                tx_frame_prefix_bytes=1,account_block_cost=0,enforce_block_cost=0,
                enforce_own_cost=0,fee_index=subsidy_index(state,DEVELOPMENT_GENESIS))
        # Existing genesis also uses toy prev_work9, not target-derived work.
        from lotus_v2_reference.asert import compact_decode
        self.assertEqual((1<<256)//(compact_decode(HEADER_BITS,(1<<256)-1)+1),4295032833)
        self.assertEqual(state.prev_work,9)

    def test_ordinary_completion_applies_the_deferred_checks(self):
        # Module fixture only: a funded coin whose single branch is `script`.
        from lotus_v2_reference.block import _complete_ordinary, PAYMENT_VM
        from lotus_v2_reference.monetary import MonetaryState
        from lotus_v2_reference.vm import number
        money = MonetaryState(9, 94, 2, 4)
        genesis = Header(bytes(32),0x207fffff,1000,0,2,134,0,bytes(32),bytes(32))
        state = bytes([0x5e]) * 32
        # ENFORCEOUTPUT template: every mode off except state_mode 1 with `state`.
        template = bytes([0, 0, 0, 0, 0, 0, 1, 0]) + state

        def complete(script, outputs):
            funding = Coin(bytes([7])+bytes(31),0,10**18,branch_leaf(script),0,1000)
            coins = {funding.key(): funding}
            parent_header = replace(genesis, height=1, time=1120, prev_id=block_id(CHAIN,genesis),
                state_root=state_root(CHAIN,1,utxo_root(coins),money))
            parent = Parent(CHAIN,1,1120,parent_header.state_root,money,parent_header)
            spend = Transaction(0,(Input(funding.tx_id,0,0xffffffff,1,0,
                (Witness(script,(),()),)),),outputs)
            return _complete_ordinary(spend,parent,coins,DEVELOPMENT_GENESIS,height=2,
                mtp=1120,maturity=2,vm_profile=PAYMENT_VM,tx_profile=TX,block_cap=10**6)

        stateful = Output(4,1000,None,(bytes([9])*32,),((0,),),state)
        # OP_TRUE authorizes nothing, so the state output is rejected.
        with self.assertRaisesRegex(ValueError, "state-output-unauthorized"):
            complete(OP_TRUE, (stateful,))
        # <template> N(0) ENFORCEOUTPUT ONE authorizes it.
        def enforce(claim):
            return (bytes([len(template)]) + template + bytes([16]) + number(claim)
                    + b"\xeb" + OP_TRUE)
        complete(enforce(0), (stateful,))
        complete(enforce(1000), (stateful,))
        # Claiming more than the output's value fails the feasibility check.
        with self.assertRaisesRegex(ValueError, "output-overclaimed"):
            complete(enforce(1001), (stateful,))

    def test_native_outputs_hold_at_least_the_dust_limit(self):
        # C14c with the module profile's DUST_LIMIT = 3.
        from lotus_v2_reference.block import _complete_ordinary, PAYMENT_VM
        from lotus_v2_reference.monetary import MonetaryState
        money = MonetaryState(9, 94, 2, 4)
        genesis = Header(bytes(32),0x207fffff,1000,0,2,134,0,bytes(32),bytes(32))
        funding = Coin(bytes([7])+bytes(31),0,10**18,branch_leaf(OP_TRUE),0,1000)
        coins = {funding.key(): funding}
        parent_header = replace(genesis, height=1, time=1120, prev_id=block_id(CHAIN,genesis),
            state_root=state_root(CHAIN,1,utxo_root(coins),money))
        parent = Parent(CHAIN,1,1120,parent_header.state_root,money,parent_header)

        def complete(*outputs):
            spend = Transaction(0,(Input(funding.tx_id,0,0xffffffff,1,0,
                (Witness(OP_TRUE,(),()),)),),outputs)
            return _complete_ordinary(spend,parent,coins,DEVELOPMENT_GENESIS,height=2,
                mtp=1120,maturity=2,vm_profile=PAYMENT_VM,tx_profile=TX,block_cap=10**6)

        branch, path = (funding.branch,), ((0,),)
        complete(Output(0,3,None,branch,path))
        with self.assertRaisesRegex(ValueError, "native output below dust limit"):
            complete(Output(0,2,None,branch,path))
        # A HAS_STATE native output is spendable too, so the minimum applies.
        with self.assertRaisesRegex(ValueError, "native output below dust limit"):
            complete(Output(4,2,None,branch,path,bytes([1])*32))
        # A burn output is exempt and may be zero.
        complete(Output(0,3,None,branch,path), Output(2,0,None,(bytes(32),),()))

    def test_synthetic_funded_parent_complete_acceptance_and_atomic_mutations(self):
        # Module fixture only: this funding is not attributed to genesis issuance.
        from lotus_v2_reference.block import _complete_ordinary, PAYMENT_VM
        from lotus_v2_reference.monetary import MonetaryState
        from lotus_v2_reference.signing import identity_digests
        money = MonetaryState(9, 94, 2, 4)
        funding = Coin(bytes([7])+bytes(31),0,10**18,branch_leaf(OP_TRUE),0,1000)
        coins = {funding.key():funding}
        genesis = Header(bytes(32),0x207fffff,1000,0,2,134,0,bytes(32),bytes(32))
        parent_header = replace(genesis, height=1,time=1120,prev_id=block_id(CHAIN,genesis),
            state_root=state_root(CHAIN,1,utxo_root(coins),money))
        parent = Parent(CHAIN,1,1120,parent_header.state_root,money,parent_header)
        hp = HeaderChainProfile(CHAIN,2,1000,0x207fffff,(1<<256)-1,172800,120)
        coinbase = cb(block_id(CHAIN,parent_header),2)
        output = Output(0,1000,None,(funding.branch,),((0,),))
        spend = Transaction(0,(Input(funding.tx_id,0,0xffffffff,1,0,(Witness(OP_TRUE,(),()),)),),(output,))
        record, vm, spent = _complete_ordinary(spend,parent,coins,DEVELOPMENT_GENESIS,
            height=2,mtp=1120,maturity=2,vm_profile=PAYMENT_VM,tx_profile=TX,block_cap=1000000)
        self.assertEqual(vm,18)
        c = authenticated_transaction_costs(coinbase,TX,coins,2,1120,0,COST)
        s = authenticated_transaction_costs(spend,TX,coins,2,1120,vm,COST)
        # The spend resolves one 116-byte canonical Coin (version and lifespan provenance included).
        self.assertEqual((c.account_linear,s.account_linear),(1570,10337))
        cost = block_cost(authenticated_envelope_cost(2,2,COST),(1570,10337),DEVELOPMENT_GENESIS)
        self.assertEqual(cost,13677973)
        trans = advance(DEVELOPMENT_GENESIS,money,work=2,transactions=(record,),
            coinbase_native_outputs=0,coinbase_native_burn=0,coinbase_bytes=101,
            tx_frame_prefix_bytes=2,account_block_cost=cost,enforce_block_cost=cost,
            enforce_own_cost=block_cost(authenticated_envelope_cost(1,1,COST),(1570,),DEVELOPMENT_GENESIS),
            fee_index=subsidy_index(money,DEVELOPMENT_GENESIS))
        txid = identity_digests(spend,TX,CHAIN).txid
        # The spend's whole fee is its one output's lifespan provenance.
        created = Coin(txid,0,1000,funding.branch,2,1120,False,output,10**18-1000)
        root = utxo_root({created.key():created})
        header = Header(block_id(CHAIN,parent_header),0x207fffff,1121,0,2,0,2,
            complete_transaction_root((coinbase,spend),TX,CHAIN),state_root(CHAIN,2,root,trans.state))
        size = 138 + sum(len(encode_transaction(t,TX))+1 for t in (coinbase,spend))
        header = replace(header,size=size)
        while int.from_bytes(block_id(CHAIN,header),'little') > 0x7fffff << (8*29):
            header = replace(header,nonce=header.nonce+1)
        wire = encode_block_wire(header,(coinbase,spend),TX)
        before = dict(coins)
        bad_pow = header
        while int.from_bytes(block_id(CHAIN,bad_pow),'little') <= 0x7fffff << (8*29):
            bad_pow=replace(bad_pow,nonce=bad_pow.nonce+1)
        bad_wire=bytearray(encode_block_wire(bad_pow,(coinbase,spend),TX))
        bad_wire[139]=8
        with self.assertRaisesRegex(ValueError,'proof of work'):
            connect_complete_block(bytes(bad_wire),parent,[parent_header,genesis],hp,
                coins,money,DEVELOPMENT_GENESIS,COST,block_cap=1000000,fee_index_state=money)
        self.assertEqual(coins,before)
        def reject(h,txs=(coinbase,spend)):
            h = replace(h,tx_root=complete_transaction_root(txs,TX,CHAIN))
            while int.from_bytes(block_id(CHAIN,h),'little') > (h.bits & 0x7fffff) << (8*((h.bits>>24)-3)):
                h=replace(h,nonce=h.nonce+1)
            mutated = encode_block_wire(h,txs,TX)
            with self.assertRaises(ValueError):
                connect_complete_block(mutated,parent,[parent_header,genesis],hp,
                    coins,money,DEVELOPMENT_GENESIS,COST,block_cap=1000000,fee_index_state=money)
            self.assertEqual(coins,before)
        reject(replace(header,state_root=bytes(32)))
        reject(replace(header,prev_id=bytes(32)))
        reject(replace(header,bits=0x207ffffe))
        reject(replace(header,version=3))
        bad_cb=replace(coinbase,inputs=(replace(coinbase.inputs[0],prev_index=3),))
        reject(header,(bad_cb,spend))
        # C14c: a spendable native coinbase output below DUST_LIMIT (3) rejects.
        dust_cb = replace(coinbase, outputs=(Output(0,2,None,(bytes(32),),((0,),)),))
        h = replace(header,tx_root=complete_transaction_root((dust_cb,spend),TX,CHAIN),
            size=138 + sum(len(encode_transaction(t,TX))+1 for t in (dust_cb,spend)))
        while int.from_bytes(block_id(CHAIN,h),'little') > 0x7fffff << (8*29):
            h=replace(h,nonce=h.nonce+1)
        with self.assertRaisesRegex(ValueError,'native output below dust limit'):
            connect_complete_block(encode_block_wire(h,(dust_cb,spend),TX),parent,
                [parent_header,genesis],hp,coins,money,DEVELOPMENT_GENESIS,COST,block_cap=1000000,fee_index_state=money)
        self.assertEqual(coins,before)
        result = connect_complete_block(wire,parent,[parent_header,genesis],hp,
            coins,money,DEVELOPMENT_GENESIS,COST,block_cap=1000000,fee_index_state=money)
        self.assertEqual(result.state_root,header.state_root)
        self.assertEqual(result.monetary_bytes,trans.state.to_bytes())
        from lotus_v2_reference.block import disconnect
        self.assertEqual(disconnect(result.undo,coins),money)
        self.assertEqual(coins,before)
