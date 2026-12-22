"""Read inputs (input kind 05): wire, identities, signatures, TXREADCOUNT and
READCOIN, the static size pass, and the block rule that resolves every read
against the coin set of the block's parent.

The byte vector is the node's (src/lotus_v2/test_vm.cpp, ReadInputVector);
the introspection cases follow its ReadInputs test, and the block cases the
read rule of src/consensus/tx_verify.cpp (CheckReadCoin) as
src/validation.cpp applies it before a block's spends."""
import unittest
from dataclasses import replace

from lotus_v2_reference.approved_cost import (
    approved_vm_profile, static_invocation_charges, transaction_linear_cost)
from lotus_v2_reference.block import Coin, OP_TRUE, resolve_reads
from lotus_v2_reference.encoding import LAUNCH_PROFILE, Output, encode_output
from lotus_v2_reference.legacy import LegacyOutput
from lotus_v2_reference.signing import (
    READ, READ_INPUT_BYTES, Input, ReadInput, SigningError, Transaction, TxProfile, Witness,
    _branch_leaf, coins_root, decode_transaction, encode_read_input, encode_transaction,
    identity_digests, reads_root, signing_message)
from lotus_v2_reference.vm import (
    ASSIGNED, UnsupportedFeature, VMError, decode, evaluate, number)
from lotus_v2_reference.vm_cost import static_size_cost
from lotus_v2_reference.vm_context import authenticated_context

# DefaultTxProfile of the node: 256 inputs, 256 outputs, 256 mints, 10,000
# script bytes, 65,535 arguments of 8,192 bytes, proofs of depth 64.
DEFAULT_TX = TxProfile(256, 256, 256, 10000, 65535, 8192, 64)
SMALL_TX = TxProfile(32, 32, 8, 8192, 16, 8192, 64)
CHAIN = bytes(range(32))
FINAL = 0xFFFFFFFF
VM = approved_vm_profile()


def _vector_tx(reads=(ReadInput(b"\x22" * 32, 1), ReadInput(b"\x33" * 32, 2))):
    spend = Input(b"\x11" * 32, 0, FINAL, 1, 0, (Witness(OP_TRUE),))
    out = Output(0, 1000, None, (_branch_leaf(OP_TRUE),), ((0,),))
    return Transaction(0, (spend,), (out,), tuple(reads))


class ReadInputVectorTests(unittest.TestCase):
    """The node's ReadInputVector, byte for byte."""

    WIRE = bytes.fromhex(
        "07000000000000000000000003000100111111111111111111111111111111111111111111111111"
        "111111111111111100000000ffffffff010001014e00002222222222222222222222222222222222"
        "22222222222222222222222222222201000000ffffffff0533333333333333333333333333333333"
        "3333333333333333333333333333333302000000ffffffff0500e8030000000000000146"
        "9dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100")
    PLAIN_WIRE = bytes.fromhex(
        "07000000000000000000000001000100111111111111111111111111111111111111111111111111"
        "111111111111111100000000ffffffff010001014e000000e80300000000000001469dd82cc01ad4"
        "caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100")

    def setUp(self):
        self.tx = _vector_tx()
        self.plain = _vector_tx(())
        self.coin = replace(self.tx.outputs[0], value=2000)

    def test_wire_and_decode(self):
        self.assertEqual(encode_transaction(self.tx, DEFAULT_TX), self.WIRE)
        self.assertEqual(decode_transaction(self.WIRE, DEFAULT_TX), self.tx)
        self.assertEqual(encode_transaction(self.plain, DEFAULT_TX), self.PLAIN_WIRE)
        self.assertEqual(decode_transaction(self.PLAIN_WIRE, DEFAULT_TX), self.plain)

    def test_identities_and_reads_root(self):
        ids = identity_digests(self.tx, DEFAULT_TX, CHAIN)
        self.assertEqual(ids.txid.hex(),
                         "73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7")
        self.assertEqual(ids.txhash.hex(),
                         "5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc")
        self.assertEqual(reads_root(self.tx).hex(),
                         "3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d")
        self.assertEqual(identity_digests(self.plain, DEFAULT_TX, CHAIN).txid.hex(),
                         "7fec5dcfaf236d7e0a3d26f6cfdd2c5d441ff59b51a4299d6d0e112be5cfd666")
        with self.assertRaises(SigningError):
            reads_root(self.plain)

    def test_signatures(self):
        expected = ("96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18",
                    "6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028",
                    "9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa")
        plain = ("d9b061fa60971d9ee3b7b42b275d76d01e01ad518116ae31e12e5656c3e178ee",
                 "ceb08021a20f4603065262153c83046888b0b2deefc8fc2f8ccfd59f7f073c94",
                 "3fde237981bd371a9067a5869d7c27329cf065d1295bc5463845e74143af2729")
        for mode in range(3):
            self.assertEqual(signing_message(self.tx, DEFAULT_TX, CHAIN, (self.coin,),
                                             0, 0, mode).hex(), expected[mode])
            self.assertEqual(signing_message(self.plain, DEFAULT_TX, CHAIN, (self.coin,),
                                             0, 0, mode).hex(), plain[mode])
        # Read coins are not in CoinsRoot: it covers the consuming inputs only.
        self.assertEqual(coins_root(self.tx, (self.coin,)), coins_root(self.plain, (self.coin,)))


class ReadInputWireTests(unittest.TestCase):
    def setUp(self):
        self.tx = _vector_tx()
        self.wire = encode_transaction(self.tx, SMALL_TX)

    def test_a_read_is_41_bytes(self):
        raw = encode_read_input(self.tx.reads[1])
        self.assertEqual(len(raw), READ_INPUT_BYTES)
        self.assertEqual(raw, b"\x33" * 32 + (2).to_bytes(4, "little") + b"\xff" * 4 + bytes([READ]))
        self.assertIn(raw, self.wire)
        self.assertEqual(self.wire[12:14], (3).to_bytes(2, "little"))
        self.assertEqual(len(self.wire), len(encode_transaction(_vector_tx(()), SMALL_TX))
                         + 2 * READ_INPUT_BYTES)

    def test_any_other_sequence_is_refused(self):
        raw = encode_read_input(self.tx.reads[1])
        at = self.wire.index(raw)
        bad = self.wire[:at + 36] + b"\xfe" + self.wire[at + 37:]
        with self.assertRaisesRegex(SigningError, "read input sequence"):
            decode_transaction(bad, SMALL_TX)

    def test_reads_follow_every_other_input(self):
        raw = encode_read_input(self.tx.reads[0])
        rest = self.wire[16:].replace(raw, b"", 1)
        with self.assertRaisesRegex(SigningError, "read input order"):
            decode_transaction(self.wire[:16] + raw + rest, SMALL_TX)

    def test_an_outpoint_is_named_once(self):
        spend = self.tx.inputs[0]
        same = ReadInput(spend.prev_txid, spend.prev_index)
        for reads in ((same,), (self.tx.reads[0], self.tx.reads[0])):
            bad = replace(self.tx, reads=reads)
            with self.assertRaisesRegex(SigningError, "repeated outpoint"):
                encode_transaction(bad, SMALL_TX)
            with self.assertRaisesRegex(SigningError, "repeated outpoint"):
                identity_digests(bad, SMALL_TX, CHAIN)

    def test_reads_count_in_the_input_cap(self):
        tight = replace(SMALL_TX, max_inputs=2, max_mints=1)
        with self.assertRaisesRegex(SigningError, "transaction header"):
            encode_transaction(self.tx, tight)
        with self.assertRaisesRegex(SigningError, "transaction count"):
            decode_transaction(self.wire, tight)
        encode_transaction(replace(self.tx, reads=self.tx.reads[:1]), tight)

    def test_a_read_does_not_consume(self):
        # A transaction of reads alone has no input but its reads.
        frame = (self.wire[:12] + (2).to_bytes(2, "little") + self.wire[14:16]
                 + b"".join(encode_read_input(r) for r in self.tx.reads)
                 + encode_output(self.tx.outputs[0], LAUNCH_PROFILE))
        with self.assertRaisesRegex(SigningError, "transaction header"):
            decode_transaction(frame, SMALL_TX)
        # Reads beside a mint alone: still no consuming input.
        mint = Input(_branch_leaf(OP_TRUE), 0, FINAL, 3, 0, (Witness(OP_TRUE),))
        with self.assertRaisesRegex(SigningError, "ordinary input mix"):
            encode_transaction(replace(self.tx, inputs=(mint,)), SMALL_TX)

    def test_a_coinbase_has_no_reads(self):
        cb = Transaction(0, (Input(b"\x01" * 32, 5, FINAL, 2),), self.tx.outputs,
                         self.tx.reads[:1])
        with self.assertRaisesRegex(SigningError, "coinbase shape"):
            encode_transaction(cb, SMALL_TX)

    def test_kind_five_in_inputs_is_not_an_input(self):
        bad = replace(self.tx, inputs=self.tx.inputs + (Input(b"\x44" * 32, 0, FINAL, READ),))
        with self.assertRaises(SigningError):
            encode_transaction(bad, SMALL_TX)

    def test_identities_and_signatures_commit_to_the_reads(self):
        plain = _vector_tx(())
        other = replace(self.tx, reads=(self.tx.reads[0], ReadInput(b"\x33" * 32, 3)))
        fewer = replace(self.tx, reads=self.tx.reads[:1])
        ids = identity_digests(self.tx, SMALL_TX, CHAIN)
        plain_ids = identity_digests(plain, SMALL_TX, CHAIN)
        self.assertNotEqual(ids.txid, plain_ids.txid)
        self.assertNotEqual(ids.txhash, plain_ids.txhash)
        self.assertNotEqual(identity_digests(other, SMALL_TX, CHAIN).txid, ids.txid)
        coin = replace(self.tx.outputs[0], value=2000)
        for mode in range(3):
            messages = {signing_message(tx, SMALL_TX, CHAIN, (coin,), 0, 0, mode)
                        for tx in (self.tx, plain, fewer)}
            self.assertEqual(len(messages), 3)


TOKEN = b"\xab" * 32
STATE = b"\xcd" * 32
NATIVE_COIN = Output(0, 5, None, (bytes(32),), ((0,),))
TOKEN_COIN = Output(5, 77, TOKEN, (b"\x01" * 32, b"\x02" * 32), ((0,), (1,)), STATE)
READS = (ReadInput(b"\x55" * 32, 0), ReadInput(b"\x66" * 32, 7))


def _push(data: bytes) -> bytes:
    assert len(data) <= 75
    return bytes([len(data)]) + data


def run(script, arguments=(), read_coins=(NATIVE_COIN, TOKEN_COIN)):
    """Evaluate `script` as the one witness of a spend that reads READS."""
    leaf = _branch_leaf(script)
    coin = Output(0, 2000, None, (leaf,), ((0,),))
    spend = Input(b"\x33" * 32, 1, FINAL, 1, 0, (Witness(script, (), tuple(arguments)),))
    tx = Transaction(0, (spend,), (replace(coin, value=1000),), READS)
    context, signing = authenticated_context(tx, SMALL_TX, CHAIN, (coin,) + tuple(read_coins), 0, 0)
    return evaluate(script, tuple(arguments), VM, invocation=context, signing=signing)


class ReadCoinTests(unittest.TestCase):
    def assertField(self, j, field, expected):
        result = run(b"\x86" + _push(expected) + b"\x92\x4e", (number(j), number(field)))
        self.assertTrue(result.success, (j, field))

    def test_opcode_allocation(self):
        self.assertIn(0x85, ASSIGNED)
        self.assertIn(0x86, ASSIGNED)

    def test_txreadcount(self):
        self.assertTrue(run(b"\x85" + _push(number(2)) + b"\x92\x4e").success)
        with self.assertRaises(VMError):
            run(b"\x85" + _push(number(1)) + b"\x92\x4e")
        # TXINPUTCOUNT counts the one spend only.
        self.assertTrue(run(b"\xc9" + _push(number(1)) + b"\x92\x4e").success)

    def test_fields(self):
        self.assertField(0, 0, number(0))
        self.assertField(0, 1, number(5))
        self.assertField(0, 2, bytes(32))
        self.assertField(0, 3, bytes(32))
        self.assertField(0, 4, number(1))
        self.assertField(0, 9, number(1))
        self.assertField(0, 10, encode_output(NATIVE_COIN, LAUNCH_PROFILE))
        self.assertField(0, 11, b"\x55" * 32)
        self.assertField(0, 12, number(0))
        self.assertField(1, 0, number(5))
        self.assertField(1, 1, number(77))
        self.assertField(1, 2, TOKEN)
        self.assertField(1, 3, STATE)
        self.assertField(1, 4, number(2))
        self.assertField(1, 5, b"\x01" * 32)
        self.assertField(1, 6, b"\x02" * 32)
        self.assertField(1, 9, number(2))
        self.assertField(1, 11, b"\x66" * 32)
        self.assertField(1, 12, number(7))

    def test_out_of_range_fails(self):
        # The read, the branch, the field.
        for j, field in ((2, 0), (-1, 0), (1, 7), (0, 6), (0, 13), (0, -1)):
            with self.assertRaises(VMError, msg=(j, field)):
                run(b"\x86\x79\x4e", (number(j), number(field)))
        # The spent-input opcodes do not reach a read coin: INPUTVALUE (d6)
        # of index 1 is out of range with one spent input.
        with self.assertRaises(VMError):
            run(b"\xd6\x79\x4e", (number(1),))

    def test_unresolved_read_coins_are_an_operational_error(self):
        # Given only the inputs' coins, the reads have none.
        with self.assertRaises(UnsupportedFeature):
            run(b"\x86\x79\x4e", (number(0), number(0)), read_coins=())
        # TXREADCOUNT still counts the reads.
        self.assertTrue(run(b"\x85" + _push(number(2)) + b"\x92\x4e", read_coins=()).success)

    def test_a_read_adds_no_script_charge(self):
        tx = _vector_tx()
        plain = _vector_tx(())
        out = LAUNCH_PROFILE
        self.assertEqual(static_invocation_charges(tx, VM, out),
                         static_invocation_charges(plain, VM, out))
        # L(tx) grows by its 41 wire bytes at 2 cu each, nothing else.
        self.assertEqual(
            transaction_linear_cost(tx, DEFAULT_TX, static_invocation_charges(tx, VM, out))
            - transaction_linear_cost(plain, DEFAULT_TX, static_invocation_charges(plain, VM, out)),
            2 * 2 * READ_INPUT_BYTES)


class ReadCoinSizePassTests(unittest.TestCase):
    """The result size READCOIN gets in the static size pass: exact with a
    literal field before it (16 for numbers, 32 for hashes), the element
    limit otherwise."""

    def top_size(self, script: bytes) -> int:
        state = static_size_cost(decode(script, VM), VM, initial_sizes=(), script_length=len(script),
                                 input_count=1, output_count=1).state
        return state.main[-1]

    def test_sizes(self):
        for field in (0, 1, 4, 9, 12):
            self.assertEqual(self.top_size(b"\x00" + _push(number(field)) + b"\x86"), 16, field)
        for field in (2, 3, 5, 6, 7, 8, 11):
            self.assertEqual(self.top_size(b"\x00" + _push(number(field)) + b"\x86"), 32, field)
        for field in (10, 13):
            self.assertEqual(self.top_size(b"\x00" + _push(number(field)) + b"\x86"), 8192, field)
        # Small-number literals are literals too; anything computed is not.
        self.assertEqual(self.top_size(b"\x00\x4e\x86"), 16)        # 1
        self.assertEqual(self.top_size(b"\x00\x52\x86"), 32)        # 5
        self.assertEqual(self.top_size(b"\x00\xc9\x86"), 8192)      # TXINPUTCOUNT
        # Two operands in, one result out.
        state = static_size_cost(decode(b"\x4e\x00\x4e\x86", VM), VM, initial_sizes=(),
                                 script_length=4, input_count=1, output_count=1).state
        self.assertEqual(state.main, (16, 16))

    def test_txreadcount_pushes_16(self):
        self.assertEqual(self.top_size(b"\x85"), 16)


def _coin(tag, height, *, coinbase=False, output=None, expiration=0):
    return Coin(bytes([tag]) * 32, 0, 5000, bytes(32), height, 1000, coinbase,
                output, 0, expiration)


class ResolveReadsTests(unittest.TestCase):
    """CheckReadCoin: the read coin stands in the parent's coin set."""

    def reader(self, *coins):
        return replace(_vector_tx(), reads=tuple(ReadInput(c.tx_id, c.index) for c in coins))

    def test_eligible_coins(self):
        plain = _coin(1, 9)
        mature = _coin(2, 8, coinbase=True)
        # An expired coin may be read: validity does not depend on expiry.
        expired = _coin(3, 1, expiration=5)
        self.assertLess(expired.expiration_height, 10)
        state = _coin(4, 9, output=TOKEN_COIN)
        table = {c.key(): c for c in (plain, mature, expired, state)}
        coins = resolve_reads(self.reader(plain, mature, expired, state), table,
                              height=10, maturity=2)
        self.assertEqual(coins, (Output(0, 5000, None, (bytes(32),), ((0,),)),
                                 Output(0, 5000, None, (bytes(32),), ((0,),)),
                                 Output(0, 5000, None, (bytes(32),), ((0,),)), TOKEN_COIN))

    def test_refusals(self):
        here = _coin(1, 10)
        young = _coin(2, 9, coinbase=True)
        legacy = _coin(3, 5, output=LegacyOutput(5000, b"\x51"))
        table = {c.key(): c for c in (here, young, legacy)}
        for coin, reason in ((_coin(9, 1), "bad-txns-read-missing"),
                             (here, "bad-txns-read-missing"),
                             (young, "bad-txns-premature-read-of-coinbase"),
                             (legacy, "bad-txns-read-legacy-coin")):
            with self.assertRaisesRegex(ValueError, reason):
                resolve_reads(self.reader(coin), table, height=10, maturity=2)


class BlockReadTests(unittest.TestCase):
    """A block resolves every read against its parent's coin set before any
    of its spends, on a regtest chain with coinbase maturity 2 (the helpers
    of test_block_rules)."""

    @classmethod
    def setUpClass(cls):
        import test_block_rules as rules
        cls.rules = rules
        tip, (cb1, cb2) = rules.funded(2)
        cls.value = (rules.CLAIM - rules.FEE) // 3
        # The first coin is spent by a script that reads its read coin's value.
        cls.read_script = b"\x00\x4e\x86" + _push(number(cls.value)) + b"\x92\x4e"
        split = rules.spend(rules.txid(cb1), 0,
                            rules.native(cls.value, _branch_leaf(cls.read_script)),
                            rules.native(cls.value), rules.native(cls.value))
        cb3 = rules.coinbase(tip, rules.native(rules.CLAIM))
        cls.tip, _ = rules.mine(tip, (cb3, split))
        cls.a = [(rules.txid(split), i) for i in range(3)]
        cls.cb2 = (rules.txid(cb2), 0)
        cls.cb3 = (rules.txid(cb3), 0)
        assert cls.tip.height == 3 and cls.cb2 in cls.tip.coins and cls.a[1] in cls.tip.coins

    def reader(self, *reads, script=OP_TRUE, spent=None):
        """Spend A0 (or `spent`), reading `reads`."""
        txid, index = spent or self.a[0]
        if spent is None:
            script = self.read_script
        tx = Transaction(0, (Input(txid, index, FINAL, 1, 0, (Witness(script),)),),
                         (self.rules.native(self.value - self.rules.FEE),),
                         tuple(ReadInput(*key) for key in reads))
        return tx

    def block(self, *txs):
        return (self.rules.coinbase(self.tip),) + txs

    def test_a_read_changes_nothing_in_the_coin_set(self):
        tx = self.reader(self.a[1])
        after, result = self.rules.mine(self.tip, self.block(tx))
        # The read coin stays, with its record (and so its expiry) unchanged.
        self.assertEqual(after.coins[self.a[1]], self.tip.coins[self.a[1]])
        self.assertEqual(set(after.coins), (set(self.tip.coins) - {self.a[0]})
                         | {self.cb3, (self.rules.txid(tx), 0)})
        # The coin tree is the tree of those coins: the read added nothing.
        from lotus_v2_reference.block import utxo_root
        self.assertEqual(result.utxo_root, utxo_root(after.coins))

    def test_the_script_reads_the_read_coin(self):
        # A0's script pins READCOIN of read 0, field 1 (its value). A2 holds
        # that value; block 2's coinbase coin does not, and the script fails.
        self.rules.preview(self.tip, self.block(self.reader(self.a[2])))
        with self.assertRaisesRegex(VMError, "EQUALVERIFY|equal"):
            self.rules.preview(self.tip, self.block(self.reader(self.cb2)))

    def test_a_coin_spent_in_the_same_block_may_be_read(self):
        tx = self.reader(self.a[1])
        other = self.rules.spend(self.a[1][0], 1, self.rules.native(self.value - self.rules.FEE))
        after, _ = self.rules.mine(self.tip, self.block(tx, other))
        self.assertNotIn(self.a[1], after.coins)

    def test_a_coin_created_in_the_same_block_may_not_be_read(self):
        other = self.rules.spend(self.a[1][0], 1, self.rules.native(self.value - self.rules.FEE))
        tx = self.reader((self.rules.txid(other), 0))
        with self.assertRaisesRegex(ValueError, "bad-txns-read-missing"):
            self.rules.preview(self.tip, self.block(tx, other))

    def test_a_missing_coin_may_not_be_read(self):
        with self.assertRaisesRegex(ValueError, "bad-txns-read-missing"):
            self.rules.preview(self.tip, self.block(self.reader((b"\x77" * 32, 0))))

    def test_coinbase_maturity(self):
        # Block 2's coinbase coin is two blocks old at height 4: mature.
        tx = self.reader(self.cb2, script=OP_TRUE, spent=self.a[1])
        self.rules.preview(self.tip, self.block(tx))
        # Block 3's entered the coin set in this block and is one block old.
        tx = self.reader(self.cb3, script=OP_TRUE, spent=self.a[1])
        with self.assertRaisesRegex(ValueError, "bad-txns-premature-read-of-coinbase"):
            self.rules.preview(self.tip, self.block(tx))
        self.rules.preview(self.tip, self.block(tx), maturity=1)


if __name__ == "__main__":
    unittest.main()
