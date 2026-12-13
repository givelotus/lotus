"""Shared relay-fee (mempool policy) test vectors for Lotus V2 wallets.

These vectors are NOT consensus. They give the fee a node asks before it
accepts or relays a transaction, and the fee a wallet should therefore pay
(P05 "Relay and wallet fee policy"):

    fee = 2 * dust_limit * token_outputs
          + max(ceil(C_tx * rate / 4000),
                ceil(C_tx * rate / 1000) - dust_limit * coins_removed)

with `rate` the one integer a node publishes per chain tip
(`monetary.indexed_fee_rate`, atoms per 1,000 cost units), `dust_limit` the
dust limit of the block built on that tip (`monetary.indexed_dust_limit`) and
`coins_removed` the coins the transaction spends beyond the coins it creates. No block is invalid for what its
transactions paid: consensus burns half of a block's fees and enforces the
token burn, and nothing else about fees (owner decision 2026-12-06).

Writes fee_vectors.json next to this file. Run from the monorepo root:

    PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \
        tools/lotus-v2-reference/vectors/gen_fee_vectors.py

tests/test_fee_vectors.py regenerates the vectors and requires the committed
file to be unchanged.

Every transaction is built with the reference's own encoder, signed with
BIP340 (fixed keys, zero auxiliary randomness), and every script invocation
is run in the reference VM; a vector is written only if each invocation
succeeds. Each transaction pays exactly the relay fee for its
scenario, so its hex (change value and signatures) differs per scenario.
Each vector's one-transaction block is then run through the consensus step
`monetary.advance`, which burns half of the fee after the token burn and
requires no underclaim.

Rules and values come from the reference unchanged:

- L(tx): `approved_cost.transaction_linear_cost`, 2 cu per encoded byte plus
  the static charge of each script, read from the transaction alone. The
  generator asserts that the static charge equals what the reference VM
  charges when it runs each script against the coin it spends.
- C_tx, the rate and the fee: `monetary` (`transaction_cost`,
  `indexed_fee_rate`, `relay_fee`), with the approved P05/P06 profile
  `calibration.RECOMMENDED.profile()`.
- The block check: `monetary.advance`.
- The subsidy index: `monetary.subsidy_index` of a real tip `MonetaryState`.

Besides the signed transactions the file carries two tables that pin the
integer rule on its own: `rate_vectors` (tip state to rate, dust limit and rent,
on mainnet, testnet and regtest) and `fee_rule_vectors` (cost, rate and
token outputs to fee, including costs where rounding twice, as the rule this
one replaced did, gives a different fee).

Derived here, because the reference has no function for them (each is marked
`"derived": true` in the output):

- The VM schedule binding. `resources` gives the approved opcode charges
  (`recommended_opcodes`, `SIG_BIP340`, ...) and `vm.evaluate` takes a
  `VMProfile`; no `VMProfile` carrying the approved charges exists. It is
  built below, and is checked to give resources.bare_key_invocation() and
  resources.keyhash_invocation() for those two scripts.
- The legacy-bridge P2PKH invocation charge: a spend witness with an empty
  script is charged one signature check (`approved_cost.EMPTY_SCRIPT_CHARGE`).
"""

from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import replace
from fractions import Fraction
from math import isqrt
from pathlib import Path

import blake3
from coincurve import PrivateKey

HERE = Path(__file__).resolve().parent
if str(HERE.parent) not in sys.path:
    sys.path.insert(0, str(HERE.parent))

from lotus_v2_reference import asert  # noqa: E402
from lotus_v2_reference import calibration as cal  # noqa: E402
from lotus_v2_reference import monetary as m  # noqa: E402
from lotus_v2_reference import resources as r  # noqa: E402
from lotus_v2_reference.approved_cost import (  # noqa: E402
    EMPTY_SCRIPT_CHARGE, approved_vm_profile, static_invocation_charges, transaction_linear_cost,
)
from lotus_v2_reference.coin import CoinRecord  # noqa: E402
from lotus_v2_reference.encoding import Output, Profile as OutputProfile, encode_compact_size  # noqa: E402
from lotus_v2_reference.legacy import LegacyOutput, check_bridge_input, encode_coin_output  # noqa: E402
from lotus_v2_reference.signing import (  # noqa: E402
    Input, Transaction, TxProfile, Witness, _branch_leaf, _branch_node, _input_wire,
    encode_transaction, identity_digests, signing_message,
)
from lotus_v2_reference.vm import ASSIGNED, SigningContext, VMProfile, evaluate  # noqa: E402
from lotus_v2_reference.vm_context import InputView, InvocationContext  # noqa: E402

OUTPUT_FILE = HERE / "fee_vectors.json"
SCHEMA = "lotus/fee-vectors/11"

PROFILE = cal.RECOMMENDED.profile()  # the launch values: moving reference, k_ref 19
TX_PROFILE = TxProfile(256, 256, 256, 8192, 64, 8192, 64)
OUTPUT_PROFILE = OutputProfile(4, 6, 227, 8192)
CHAIN_ID = hashlib.sha256(b"lotus-v2-fee-vectors/chain-id").digest()
PARENT_BLOCK_ID = hashlib.sha256(b"lotus-v2-fee-vectors/parent-block").digest()
BLOCK_HEIGHT = 2_000  # coinbase height field; also satisfies the HTLC refund lock
COIN_HEIGHT = 1_000
COIN_MTP = 1_800_000_000
XPI = 10**6
FINAL = 0xFFFFFFFF


VM = approved_vm_profile()

# --------------------------------------------------------------------------
# Keys and scripts
# --------------------------------------------------------------------------


def _secret(k: int) -> PrivateKey:
    return PrivateKey(k.to_bytes(32, "big"))


def xonly(k: int) -> bytes:
    return _secret(k).public_key_xonly.format()


def bare_key(k: int) -> bytes:
    """Bare-key script, PUSH32(key) CHECKSIG (resources.BARE_KEY_SCRIPT); not an address type."""
    script = b"\x20" + xonly(k) + b"\xbb"
    assert len(script) == r.BARE_KEY_SCRIPT
    return script


def keyhash(k: int) -> bytes:
    """Address type 1 (addresses.md): DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG."""
    script = b"\x7a\xba\x20" + blake3.blake3(xonly(k)).digest() + b"\x92\xbb"
    assert len(script) == r.KEYHASH_SCRIPT
    return script


# addresses.md's type-1 reference vector (public scalar 1).
assert keyhash(1)[3:35].hex() == "f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7"
assert _branch_leaf(keyhash(1)).hex() == "ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48"


HTLC_PREIMAGE = b"\x42" * 32
HTLC_REFUND_HEIGHT = 1_000
# Compiled by tools/lotus-compiler (dist/generic.js compileContract) from the
# `Htlc` contract in tools/lotus-compiler/README.md, with recipient = key 1,
# sender = key 2, digest = sha256(HTLC_PREIMAGE) and refundHeight = 1000. The
# reference cannot run the compiler, so the scripts are pinned with the leaves
# and root the compiler reported; the generator recomputes both.
HTLC_CLAIM = bytes.fromhex(
    "7ab820425ed4e4a36b30ea21b90e21c712c649e8214c29b7eaf68089d1039c6e55384c924e7d20"
    "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798bc79794e")
HTLC_REFUND = bytes.fromhex(
    "4e10e8030000000000000000000000000000f37a20c6047f9441ed7d6d3045406e95c07cd85c"
    "778e4b8cef3ca7abac09b95c709ee5bc794e")
HTLC_CLAIM_LEAF = "19f85c5da34dfa3440c856856ca881cd27d86a437e07ec77ff8528dbba8994f9"
HTLC_REFUND_LEAF = "2ac1c0a06b32302afa7583864a5fc874521e29fc7e5ffc5c6b54cbb30f2d9ba7"
HTLC_ROOT = "9aab1b5c4575916dbb724323318d45d75bc5f270bca5f0c0b9fa3cd4d93c8f4e"
# Compiled the same way from
#   token Issued<issuer: PublicKey> {
#       function issue(amount: Amount, signature: Signature) {
#           require(checksig(signature, issuer));
#       }
#   }
# with issuer = key 3. The token ID is its root.
MINT_ISSUE = bytes.fromhex(
    "4e7d20f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9bc79794e")
MINT_ROOT = "71f1fe58b157e5c7000b46b8e3f793615814617fb596d7f803feed0b2e66061d"

assert hashlib.sha256(HTLC_PREIMAGE).digest() in HTLC_CLAIM
assert _branch_leaf(HTLC_CLAIM).hex() == HTLC_CLAIM_LEAF
assert _branch_leaf(HTLC_REFUND).hex() == HTLC_REFUND_LEAF
assert _branch_node(_branch_leaf(HTLC_CLAIM), _branch_leaf(HTLC_REFUND)).hex() == HTLC_ROOT
assert _branch_leaf(MINT_ISSUE).hex() == MINT_ROOT
TOKEN_ID = bytes.fromhex(MINT_ROOT)


def native(value: int, script: bytes) -> Output:
    return Output(0, value, None, (_branch_leaf(script),), ((0,),))


def token(amount: int, script: bytes) -> Output:
    return Output(1, amount, TOKEN_ID, (_branch_leaf(script),), ((0,),))


def htlc_coin(value: int) -> Output:
    return Output(0, value, None, (bytes.fromhex(HTLC_ROOT),), ((0,),))


def p2pkh(k: int) -> LegacyOutput:
    pub = _secret(k).public_key.format(compressed=True)
    digest = hashlib.new("ripemd160", hashlib.sha256(pub).digest()).digest()
    return LegacyOutput(0, b"\x76\xa9\x14" + digest + b"\x88\xac")


def outpoint(label: str) -> bytes:
    return hashlib.sha256(b"lotus-v2-fee-vectors/coin/" + label.encode()).digest()


# --------------------------------------------------------------------------
# Transaction plans
# --------------------------------------------------------------------------
#
# A plan names its spends (coin, signer, kind) and mints, and its outputs. The
# last native output is the change: its value is set so that the transaction
# pays exactly the relay fee.


class Spend:
    def __init__(self, label, coin, key, kind="bare-key", script=None, siblings=(), extra=()):
        self.label, self.coin, self.key, self.kind = label, coin, key, kind
        self.script, self.siblings, self.extra = script, siblings, extra


class Mint:
    def __init__(self, script, key, delta):
        self.script, self.key, self.delta = script, key, delta


class Plan:
    def __init__(self, name, description, spends, outputs, *, mints=(), lock=0, mint_at=None,
                 template="bare-key"):
        self.name, self.description, self.template = name, description, template
        self.spends, self.outputs, self.mints = spends, outputs, mints
        self.lock, self.mint_at = lock, mint_at


def _bare_key_spends(prefix: str, count: int, value: int, key: int) -> list[Spend]:
    return [Spend(f"{prefix}/{i}", native(value, bare_key(key)), key) for i in range(count)]


def _keyhash_spends(prefix: str, count: int, value: int, key: int) -> list[Spend]:
    return [Spend(f"{prefix}/{i}", native(value, keyhash(key)), key, "keyhash") for i in range(count)]


def plans() -> dict[str, Plan]:
    k1, k2, k3 = bare_key(1), bare_key(2), bare_key(3)
    h1, h2 = keyhash(1), keyhash(2)
    result = [
        Plan("keyhash-payment-1in-2out", "Standard payment (address type 1, keyhash): one 10 XPI "
             "coin, 3 XPI paid, change back.", _keyhash_spends("kh12", 1, 10 * XPI, 1),
             [native(3 * XPI, h2), native(0, h1)], template="keyhash"),
        Plan("keyhash-payment-2in-2out", "Keyhash payment from two 10 XPI coins: 15 XPI paid, "
             "change back.", _keyhash_spends("kh22", 2, 10 * XPI, 1),
             [native(15 * XPI, h2), native(0, h1)], template="keyhash"),
        Plan("keyhash-consolidation-10in-1out", "Keyhash consolidation: ten 1 XPI coins into one.",
             _keyhash_spends("khcons10", 10, XPI, 1), [native(0, h1)], template="keyhash"),
        Plan("keyhash-consolidation-100in-1out", "Keyhash consolidation: one hundred 1 XPI coins "
             "into one.", _keyhash_spends("khcons100", 100, XPI, 1), [native(0, h1)],
             template="keyhash"),
        Plan("payment-1in-2out", "Bare-key payment (PUSH32 key CHECKSIG, not an address type): "
             "one 10 XPI coin, 3 XPI paid, change back.",
             _bare_key_spends("pay12", 1, 10 * XPI, 1), [native(3 * XPI, k2), native(0, k1)]),
        Plan("payment-2in-2out", "Bare-key payment from two 10 XPI coins: 15 XPI paid, change back.",
             _bare_key_spends("pay22", 2, 10 * XPI, 1), [native(15 * XPI, k2), native(0, k1)]),
        Plan("consolidation-100in-1out", "Bare-key consolidation: one hundred 1 XPI coins into one.",
             _bare_key_spends("cons", 100, XPI, 1), [native(0, k1)]),
        Plan("token-transfer", "Token transfer: a 1,000-unit token coin and a 100 XPI fee coin in; "
             "600 units paid, 400 units and the native change back (resources.token_transfer "
             "shape, bare-key coins and outputs).",
             [Spend("tok/token", token(1_000, k1), 1), Spend("tok/fee", native(100 * XPI, k1), 1)],
             [token(600, k2), token(400, k1), native(0, k1)]),
        Plan("token-mint", "Token mint: the issuer (key 3) spends a 100 XPI coin and mints "
             "1,000,000 units of the token whose ID is the `Issued` mint root to key 1 "
             "(bare-key coins and outputs).",
             [Spend("mint/fee", native(100 * XPI, k3), 3)], [token(1_000_000, k1), native(0, k3)],
             mints=(Mint(MINT_ISSUE, 3, 1_000_000),), mint_at=1),
        Plan("htlc-claim", "HTLC claim: the recipient (key 1) reveals the preimage and signs; "
             "a 5 XPI HTLC coin paid to key 1's bare-key script.",
             [Spend("htlc", htlc_coin(5 * XPI), 1, "htlc", HTLC_CLAIM,
                    (bytes.fromhex(HTLC_REFUND_LEAF),), (HTLC_PREIMAGE,))], [native(0, k1)],
             template="htlc"),
        Plan("htlc-refund", "HTLC refund: after height 1,000 the sender (key 2) signs; the "
             "transaction lock is (1000 << 8) | 1; the 5 XPI HTLC coin returns to key 2.",
             [Spend("htlc", htlc_coin(5 * XPI), 2, "htlc", HTLC_REFUND,
                    (bytes.fromhex(HTLC_CLAIM_LEAF),))], [native(0, k2)],
             lock=(HTLC_REFUND_HEIGHT << 8) | 1, template="htlc"),
        Plan("legacy-p2pkh-1in-2out", "Legacy-bridge spend of a 10 XPI V1 P2PKH coin (key 4, "
             "compressed): witness script empty, arguments (BIP340 signature, 33-byte key); "
             "3 XPI paid to key 2, change to key 4 (bare-key scripts).",
             [Spend("legacy", None, 4, "legacy")], [native(3 * XPI, k2), native(0, bare_key(4))],
             template="legacy-p2pkh"),
        Plan("batch-256in-256out", "A large batch: 256 bare-key coins of 10 XPI into 255 payments "
             "of 1 XPI and change, the C06 maximum counts (L > 2^18).",
             _bare_key_spends("batch", 256, 10 * XPI, 1),
             [native(XPI, k2)] * 255 + [native(0, k1)]),
    ]
    legacy = p2pkh(4)
    for plan in result:
        for spend in plan.spends:
            if spend.kind == "legacy":
                spend.coin = LegacyOutput(10 * XPI, legacy.script)
    return {plan.name: plan for plan in result}


# --------------------------------------------------------------------------
# Building, signing and checking a transaction
# --------------------------------------------------------------------------


def _spend_input(spend: Spend, arguments: tuple[bytes, ...]) -> Input:
    if spend.kind == "legacy":
        witness = Witness(b"", (), arguments)
    elif spend.kind == "htlc":
        witness = Witness(spend.script, spend.siblings, arguments)
    elif spend.kind == "keyhash":
        witness = Witness(keyhash(spend.key), (), arguments)
    else:
        witness = Witness(bare_key(spend.key), (), arguments)
    return Input(outpoint(spend.label), 0, FINAL, 1, 0, (witness,))


def _arguments(spend: Spend, signature: bytes) -> tuple[bytes, ...]:
    if spend.kind == "legacy":
        return (signature, _secret(spend.key).public_key.format(compressed=True))
    if spend.kind == "keyhash":
        return (signature, xonly(spend.key))
    return (signature,) + tuple(spend.extra)


def _layout(plan: Plan):
    """Input order: spends in plan order with the mint inserted at mint_at."""
    order = [("spend", s) for s in plan.spends]
    for mint in plan.mints:
        order.insert(plan.mint_at, ("mint", mint))
    return order


def _assemble(plan: Plan, outputs, signatures) -> Transaction:
    inputs = []
    for (kind, item), signature in zip(_layout(plan), signatures):
        if kind == "spend":
            inputs.append(_spend_input(item, _arguments(item, signature)))
        else:
            witness = Witness(item.script, (), (signature,))
            inputs.append(Input(TOKEN_ID, 0, FINAL, 3, 0, (witness,)))
    return Transaction(plan.lock, tuple(inputs), tuple(outputs))


def _resolved(plan: Plan) -> tuple:
    return tuple(item.coin if kind == "spend" else None for kind, item in _layout(plan))


def build_signed(plan: Plan, outputs) -> Transaction:
    layout = _layout(plan)
    unsigned = _assemble(plan, outputs, [bytes(64)] * len(layout))
    resolved = _resolved(plan)
    signatures = []
    for index, (kind, item) in enumerate(layout):
        delta = item.delta.to_bytes(16, "little") if kind == "mint" else None
        message = signing_message(unsigned, TX_PROFILE, CHAIN_ID, resolved, index, 0, 0, delta)
        signatures.append(_secret(item.key).sign_schnorr(message, bytes(32)))
    return _assemble(plan, outputs, signatures)


def run_scripts(plan: Plan, tx: Transaction) -> list[int]:
    """Run every invocation in the reference VM; return each one's charge.

    The legacy P2PKH bridge runs no script: its structural rules and BIP340
    signature are checked instead, and its charge is derived (SIG_BIP340)."""
    resolved = _resolved(plan)
    txid = identity_digests(tx, TX_PROFILE, CHAIN_ID).txid
    views = tuple(InputView(1, coin) if isinstance(coin, Output) else
                  InputView(3, None, TOKEN_ID) for coin in resolved
                  if not isinstance(coin, LegacyOutput))
    charges = []
    for index, (kind, item) in enumerate(_layout(plan)):
        inp = tx.inputs[index]
        witness = inp.witnesses[0]
        delta = item.delta.to_bytes(16, "little") if kind == "mint" else None
        message = signing_message(tx, TX_PROFILE, CHAIN_ID, resolved, index, 0, 0, delta)
        if kind == "spend" and item.kind == "legacy":
            check_bridge_input(tx, index, item.coin)
            key = _secret(item.key).public_key_xonly
            assert key.verify(witness.arguments[0], message)
            charges.append(EMPTY_SCRIPT_CHARGE)
            continue
        if len(views) != len(tx.inputs):
            raise ValueError("a VM invocation beside a legacy input is not modelled")
        if kind == "mint":
            context = InvocationContext(views, tx.outputs, "mint", index, TOKEN_ID, OUTPUT_PROFILE,
                                        mint_delta=item.delta, transaction=tx, chain_id=CHAIN_ID,
                                        txid=txid)
        else:
            context = InvocationContext(views, tx.outputs, "spend", index, item.coin.branches[0],
                                        OUTPUT_PROFILE, 0, 0, transaction=tx, chain_id=CHAIN_ID,
                                        txid=txid)
        signing = SigningContext(_branch_leaf(witness.script), {0: message}, context.invocation_kind,
                                 index, len(tx.outputs))
        result = evaluate(witness.script, witness.arguments, VM, signing=signing, invocation=context)
        if not result.success:
            raise ValueError(f"{plan.name}: input {index} script failed")
        charges.append(result.charged_cost)
    return charges


# --------------------------------------------------------------------------
# L(tx) from the real transaction
# --------------------------------------------------------------------------


def linear_cost(tx: Transaction, charges: list[int]) -> int:
    """L(tx) from the transaction alone; `charges` are what running its
    scripts against their coins charged, which must be the same numbers."""
    assert static_invocation_charges(tx, VM, OUTPUT_PROFILE) == charges
    return transaction_linear_cost(tx, TX_PROFILE, charges)


def coinbase(value: int) -> Transaction:
    return Transaction(0, (Input(PARENT_BLOCK_ID, BLOCK_HEIGHT, FINAL, 2),),
                       (native(value, bare_key(4)),))


def coinbase_linear_cost(cb: Transaction) -> int:
    return linear_cost(cb, [0])


# --------------------------------------------------------------------------
# Scenarios: the tip MonetaryState gives the subsidy index I
# --------------------------------------------------------------------------

# T_G is the profile's index tail (7,000 XPI), which no longer prices relay; P05 keeps it apart
# from the base tail of P06 (PROFILE.genesis_tail, 2,400,000 XPI).
T_G, W_G = PROFILE.fee_index_tail, PROFILE.genesis_work
BASE_TAIL, K_REF = PROFILE.genesis_tail, PROFILE.ref_shift
R_0 = cal.RECOMMENDED.reserve0



def work_of_bits(bits: int) -> int:
    """The work of a compact target: 2^256 / (target + 1)."""
    target = (bits & 0x7FFFFF) << (8 * ((bits >> 24) - 3))
    return (1 << 256) // (target + 1)


# The testnet's genesis block nBits and ASERT parameters (the node's chain parameters):
# its genesis work is the work of this target, and testnet follows ASERT with no
# minimum-difficulty exception.
TESTNET_GENESIS_BITS = 0x1D050000
TESTNET_POW_LIMIT = (1 << 239) - 1
TESTNET_GENESIS_TIME = 1_796_947_200
TESTNET_SPACING = 120
TESTNET_HALF_LIFE = 172_800
TESTNET_SCENARIO_STEP = 1_800  # 30 minutes per block: slow initial mining under ASERT
TESTNET_GENESIS_WORK = work_of_bits(TESTNET_GENESIS_BITS)
# The issuance profile of each network differs only in its genesis work. The
# reference work of each starts at that genesis work.
PROFILES = {
    "mainnet": PROFILE,
    "testnet": replace(PROFILE, genesis_work=TESTNET_GENESIS_WORK),
    "regtest-launch": replace(PROFILE, genesis_work=2),
}


def parent_state(work: int, reserve: int = 0, tail: int | None = None) -> m.MonetaryState:
    """A mainnet tip state with the given work. `tail` None is steady work (the carried
    average equals the work, the tail is the base tail); otherwise the average is the one at
    which the version 2 formula pays exactly `tail`."""
    average = work if tail is None else BASE_TAIL * BASE_TAIL * work // (tail * tail)
    state = m.MonetaryState(reserve, BASE_TAIL if tail is None else tail, work, average << K_REF)
    assert m.state_tail(PROFILE, state) == state.tail_subsidy
    return state


def genesis_state(network: str) -> m.MonetaryState:
    profile = PROFILES[network]
    return m.initialize_genesis(profile, bootstrap_reserve=R_0, tail_subsidy=profile.genesis_tail,
                                genesis_work=profile.genesis_work)


def mined_state(network: str, blocks: int, work: int) -> m.MonetaryState:
    """The state after `blocks` coinbase-only blocks of the given work on the genesis state,
    each claiming its whole subsidy."""
    profile, state = PROFILES[network], genesis_state(network)
    for _ in range(blocks):
        subsidy = m.subsidy_index(state, profile).subsidy
        state = m.advance(profile, state, work=work, transactions=(),
                          coinbase_native_outputs=subsidy, coinbase_native_burn=0,
                          coinbase_bytes=103, tx_frame_prefix_bytes=1, account_block_cost=389,
                          enforce_block_cost=389).state
    return state


def mined_asert_testnet(blocks: int, block_spacing: int) -> tuple[m.MonetaryState, int]:
    """The testnet state after `blocks` coinbase-only blocks mined `block_spacing` seconds
    apart under genesis-anchored ASERT (no minimum-difficulty exception)."""
    profile = PROFILES["testnet"]
    state = genesis_state("testnet")
    genesis_target = asert.compact_decode(TESTNET_GENESIS_BITS, TESTNET_POW_LIMIT)
    parent = asert.Parent(time=TESTNET_GENESIS_TIME, height=0)
    last_bits = TESTNET_GENESIS_BITS
    for height in range(1, blocks + 1):
        bits = asert.required_bits(
            parent,
            t0=TESTNET_GENESIS_TIME,
            genesis_target=genesis_target,
            spacing=TESTNET_SPACING,
            half_life=TESTNET_HALF_LIFE,
            pow_limit=TESTNET_POW_LIMIT,
        )
        target = asert.compact_decode(bits, TESTNET_POW_LIMIT)
        work = (1 << 256) // (target + 1)
        subsidy = m.subsidy_index(state, profile).subsidy
        state = m.advance(
            profile, state, work=work, transactions=(),
            coinbase_native_outputs=subsidy, coinbase_native_burn=0,
            coinbase_bytes=103, tx_frame_prefix_bytes=1,
            account_block_cost=389, enforce_block_cost=389,
        ).state
        parent = asert.Parent(time=TESTNET_GENESIS_TIME + height * block_spacing, height=height)
        last_bits = bits
    return state, last_bits


LAUNCH = parent_state(W_G, R_0)
assert LAUNCH == genesis_state("mainnet")
# The reference subsidy is what block 1 of every launch network pays.
S_REF = m.index_reference_subsidy(PROFILE)
assert S_REF == (R_0 >> PROFILE.boot_shift) + BASE_TAIL == 12_413_580_322_265
assert R_0 == m.LAUNCH_BOOTSTRAP_RESERVE
for _network in PROFILES:
    assert m.index_reference_subsidy(PROFILES[_network]) == S_REF
    assert m.subsidy_index(genesis_state(_network), PROFILES[_network]).subsidy == S_REF
# The public testnet after 1 and 115 blocks under ASERT (30-minute block spacing).
TESTNET_1, TESTNET_1_BITS = mined_asert_testnet(1, TESTNET_SCENARIO_STEP)
assert TESTNET_1_BITS == TESTNET_GENESIS_BITS
assert TESTNET_1.prev_work == TESTNET_GENESIS_WORK
TESTNET_115, TESTNET_115_BITS = mined_asert_testnet(115, TESTNET_SCENARIO_STEP)
assert TESTNET_115_BITS == 0x1D0AC7EC


def launch_at(work: int) -> m.MonetaryState:
    """A tip whose index is exactly W_g / work: tip work `work` against a reference work of
    W_g (the average has not yet moved), with a bootstrap reserve chosen so the next block's
    subsidy, bootstrap payment plus the tail at that work, is S_ref."""
    if work == W_G:
        return parent_state(W_G, R_0)
    tail = m.moving_tail(PROFILE, work, W_G << K_REF)
    state = m.MonetaryState((S_REF - tail) << PROFILE.boot_shift, tail, work, W_G << K_REF)
    assert m.subsidy_index(state, PROFILE).subsidy == S_REF
    return state


assert launch_at(W_G) == LAUNCH


# The block size limit of every scenario: the least the block size rule gives.
LIMIT = 32_000_000
CAPACITY = 2 * LIMIT
# How full recent blocks were, as a block cost, where a scenario or a rate
# vector is not on a quiet chain (recent cost 0).
RECENT = {
    "I=1,F=1/4": CAPACITY // 4, "I=1,F=1/2": CAPACITY // 2, "I=4,F=1/4": CAPACITY // 4,
    "I=1/2,F=1/4": CAPACITY // 4,
    "mainnet-F=1/4": CAPACITY // 4, "mainnet-F=1/2": CAPACITY // 2,
    "mainnet-F=1/1000": CAPACITY // 1000, "mainnet-F=3/4": 3 * CAPACITY // 4,
    "testnet-h=115-F=1/2": CAPACITY // 2,
}

SCENARIOS = {
    # name: (description, tip state[, network])
    "I=1": ("Mainnet block 1, the calibration point: full bootstrap reserve "
                    "R_0 = 42 trillion XPI, tip work W_g equal to the reference work, so "
                    "S = 10,013,580.322265 + 2,400,000 XPI = S_ref and I = 1; recent blocks empty. "
                    "The rate is 14,800.", LAUNCH),
    "I=1/4": ("Subsidy S_ref at tip work 4 times the reference work: I = 1/4, sqrt(I) = 1/2.",
                      launch_at(4 * W_G)),
    "I=1/2": ("Subsidy S_ref at tip work twice the reference work: I = 1/2, sqrt(I) irrational.",
                      launch_at(2 * W_G)),
    "I=2": ("Subsidy S_ref at tip work half the reference work: I = 2, sqrt(I) irrational.",
                    launch_at(W_G // 2)),
    "I=4": ("Subsidy S_ref at tip work a quarter of the reference work: I = 4, sqrt(I) = 2.",
                    launch_at(W_G // 4)),
    "I=steady": ("Maturity: bootstrap spent, steady work W_g, so S is the base tail of "
                         "2,400,000 XPI and I = 2,400,000 / 12,413,580.322265.",
                         parent_state(W_G)),
    "I=1,F=1/4": ("I = 1, recent blocks a quarter full: the fullness term adds about "
                  "a third to the base rate.", launch_at(W_G)),
    "I=1,F=1/2": ("I = 1, recent blocks half full: the fullness term is about 200 times "
                  "the base rate.", launch_at(W_G)),
    "I=4,F=1/4": ("I = 4 with recent blocks a quarter full.", launch_at(W_G // 4)),
    "I=1/2,F=1/4": ("I = 1/2 with recent blocks a quarter full.", launch_at(2 * W_G)),
    "testnet,h=115": ("The public testnet 115 blocks after genesis, mined at one block every "
                      "30 minutes under genesis-anchored ASERT (spacing 120 s, half-life 2 days, "
                      "no minimum-difficulty exception). Block 1 keeps the genesis target "
                      "0x1d050000 (work 858,993,459); by block 115 (~2.2 days behind schedule) "
                      "ASERT eases the target to 0x1d0ac7ec (work 398,385,054) while the moving "
                      "reference stays near 858,936,600, so I is about 2.02 and every indexed "
                      "amount about 1.42 times its launch value.",
                      TESTNET_115, "testnet"),
}
assert W_G % 4 == 0

VECTORS = (
    # (transaction, scenario)
    ("keyhash-payment-1in-2out", "I=1"),
    ("keyhash-payment-2in-2out", "I=1"),
    ("keyhash-consolidation-10in-1out", "I=1"),
    ("keyhash-consolidation-100in-1out", "I=1"),
    ("keyhash-payment-1in-2out", "I=1/4"),
    ("keyhash-payment-1in-2out", "I=1/2"),
    ("keyhash-payment-1in-2out", "I=2"),
    ("keyhash-payment-1in-2out", "I=4"),
    ("keyhash-payment-1in-2out", "I=1,F=1/4"),
    ("keyhash-payment-1in-2out", "I=1,F=1/2"),
    ("payment-1in-2out", "I=1"),
    ("payment-2in-2out", "I=1"),
    ("consolidation-100in-1out", "I=1"),
    ("token-transfer", "I=1"),
    ("token-mint", "I=1"),
    ("htlc-claim", "I=1"),
    ("htlc-refund", "I=1"),
    ("legacy-p2pkh-1in-2out", "I=1"),
    ("batch-256in-256out", "I=1"),
    ("payment-1in-2out", "I=1/4"),
    ("payment-1in-2out", "I=1/2"),
    ("payment-1in-2out", "I=2"),
    ("payment-1in-2out", "I=4"),
    ("payment-1in-2out", "I=1,F=1/4"),
    ("payment-1in-2out", "I=1,F=1/2"),
    ("keyhash-payment-1in-2out", "I=steady"),
    ("payment-1in-2out", "I=steady"),
    ("token-transfer", "I=4,F=1/4"),
    ("token-mint", "I=4"),
    ("consolidation-100in-1out", "I=1/2,F=1/4"),
    ("htlc-claim", "I=2"),
    ("token-mint", "I=1,F=1/2"),
    ("keyhash-payment-1in-2out", "testnet,h=115"),
    ("token-transfer", "testnet,h=115"),
)


def _s(value: int) -> str:
    return str(value)


def _native_sum(items) -> int:
    return sum(o.value for o in items if isinstance(o, LegacyOutput) or not o.flags & 1)


def _token_outputs(tx: Transaction) -> int:
    return sum(1 for o in tx.outputs if o.flags & 1)


def _coins_spent(tx: Transaction) -> int:
    return sum(1 for i in tx.inputs if i.flags in (1, 4))


def _coins_created(tx: Transaction) -> int:
    """Outputs that become coins: every output but a burn output."""
    return sum(1 for o in tx.outputs if isinstance(o, LegacyOutput) or not o.flags & 2)


def _ceil_isqrt(value: int) -> int:
    root = isqrt(value)
    return root + (root * root < value)


def _rate_terms(profile: m.Profile, state: m.MonetaryState, recent: int = 0) -> dict:
    """The integer terms of `monetary.indexed_fee_rate` and `monetary.relay_floor_rate`,
    recomputed step by step, and the dust limit and rent read from the same state."""
    index = m.subsidy_index(state, profile)
    reference = state.ref_work_acc >> profile.ref_shift
    base_scale = m.FEE_FLOOR_BASE_PER_KCU
    radicand = base_scale * base_scale * index.subsidy * reference // index.work // S_REF
    base = max(1, _ceil_isqrt(radicand))
    assert base == m.fee_floor_base_rate(profile, state)
    numerator = base * CAPACITY ** 10 + 2000 * index.subsidy * recent ** 9
    denominator = 1000 * CAPACITY ** 10
    floor = m.fee_floor(profile, state, LIMIT, recent)
    assert (floor.numerator, floor.denominator) == (numerator, denominator)
    floor_rate = -(-1000 * numerator // denominator)
    rate = max(1, m.RELAY_FLOOR_MULTIPLE * 1000 * numerator // denominator)
    assert rate == m.indexed_fee_rate(profile, state, LIMIT, recent)
    assert floor_rate == m.relay_floor_rate(profile, state, LIMIT, recent)
    ratio = Fraction(index.subsidy * reference, S_REF * index.work)
    return {
        "monetary_state_hex": state.to_bytes().hex(),
        "subsidy": _s(index.subsidy),
        "tip_work": _s(index.work),
        "reference_work": _s(reference),
        "reference_subsidy": _s(S_REF),
        "index_reduced": f"{ratio.numerator}/{ratio.denominator}",
        "index_approx": f"{float(ratio):.9f}",
        "floor_base_per_kcu": _s(base),
        "block_size_limit": _s(LIMIT),
        "recent_block_cost": _s(recent),
        "floor_rate_per_kcu": _s(floor_rate),
        "rate_per_kcu": _s(rate),
        "dust_limit_atoms": _s(m.indexed_dust_limit(profile, state)),
        "rent_per_block_q32": _s(m.indexed_rent_per_block(profile, state)),
    }


def price(plan: Plan, scenario: str) -> dict:
    description, parent, *rest = SCENARIOS[scenario]
    network = rest[0] if rest else "mainnet"
    profile = PROFILES[network]
    index = m.subsidy_index(parent, profile)
    rate_terms = _rate_terms(profile, parent, RECENT.get(scenario, 0))
    rate = int(rate_terms["rate_per_kcu"])
    floor_rate = int(rate_terms["floor_rate_per_kcu"])

    # Costs do not depend on amounts (fixed-width fields), so price a draft
    # first, then set the change so the transaction pays the recommended fee.
    draft = build_signed(plan, plan.outputs)
    resolved = _resolved(plan)
    charges = run_scripts(plan, draft)
    expected = {"bare-key": r.bare_key_invocation(), "keyhash": r.keyhash_invocation()}
    for (kind, item), charge in zip(_layout(plan), charges):
        if kind == "spend" and item.kind in expected:
            assert charge == expected[item.kind], (plan.name, charge)
    size = len(encode_transaction(draft, TX_PROFILE))
    linear = linear_cost(draft, charges)
    cost = linear  # a transaction's cost is its linear cost

    # The relay fee (policy): the reference's own function, the one the node's
    # mempool admission is checked against. The token burn inside it is the
    # consensus burn of the block built on this tip.
    tokens = _token_outputs(draft)
    dust = int(rate_terms["dust_limit_atoms"])
    token_burn = m.token_output_burn(dust, tokens)
    coins = _coins_spent(draft)
    created = _coins_created(draft)
    removed = m.coins_removed(coins, created)
    recommended = m.relay_fee(cost, rate, floor_rate, token_burn, removed, dust)
    cost_fee = -(-cost * rate // 1000)
    floor_fee = m.relay_floor_fee(cost, floor_rate)
    discount = min(cost_fee - floor_fee, dust * removed)
    assert recommended == token_burn + cost_fee - discount

    # The one-transaction block: coinbase plus this transaction.
    cb_draft = coinbase(0)
    cb_size = len(encode_transaction(cb_draft, TX_PROFILE))
    cb_linear = coinbase_linear_cost(cb_draft)
    cb_cost = cb_linear
    frames = len(encode_compact_size(cb_size)) + len(encode_compact_size(size))
    # Block cost is the sum of the transactions' costs, coinbase included; no
    # header, count, frame or tree work is charged. It feeds the EMA only.
    block = m.block_cost(0, (cb_linear, linear), PROFILE)

    # Final transaction: change = native in - other native out - fee.
    outputs = list(plan.outputs)
    native_in = _native_sum(c for c in resolved if c is not None)
    change = native_in - _native_sum(outputs[:-1]) - recommended
    if change < dust:
        raise ValueError(f"{plan.name}@{scenario}: change {change} below the dust limit {dust}")
    last = outputs[-1]
    outputs[-1] = Output(last.flags, change, last.token_id, last.branches, last.paths)
    tx = build_signed(plan, outputs)
    wire = encode_transaction(tx, TX_PROFILE)
    assert run_scripts(plan, tx) == charges
    assert linear_cost(tx, charges) == linear
    fee = native_in - _native_sum(tx.outputs)
    assert fee == recommended

    # The consensus step: half of the fee after the token burn is burned and
    # the coinbase may claim the subsidy plus the other half. Nothing else is
    # required of the block.
    remaining = fee - token_burn
    burned = remaining - remaining // 2
    payout = index.subsidy + remaining // 2
    cb = coinbase(payout)
    assert len(encode_transaction(cb, TX_PROFILE)) == cb_size
    transition = m.advance(
        profile, parent, work=parent.prev_work,
        transactions=(m.OrdinaryTx(native_in, _native_sum(tx.outputs), size, tokens, 0, cost),),
        coinbase_native_outputs=payout, coinbase_native_burn=0, coinbase_bytes=cb_size,
        tx_frame_prefix_bytes=frames, account_block_cost=block, enforce_block_cost=block,
        block_size_limit=LIMIT)
    # What the block alone requires of the transaction beyond its token burn:
    # the fee floor at the block's cost, which is this transaction's cost.
    consensus_floor = m.fee_floor(profile, parent, LIMIT, cost).fee(cost)
    assert fee - token_burn >= consensus_floor
    assert transition.required_underclaim == 0 and transition.actual_underclaim == 0
    assert transition.burned_fees == burned and transition.token_burn == token_burn

    def coin_entry(position, coin):
        if coin is None:
            return {"input": position, "kind": "mint", "token_id": TOKEN_ID.hex()}
        kind = "legacy" if isinstance(coin, LegacyOutput) else "v2"
        return {"input": position, "kind": kind, "outpoint_txid": tx.inputs[position].prev_txid.hex(),
                "outpoint_index": tx.inputs[position].prev_index,
                "coin_output_hex": encode_coin_output(coin).hex(),
                "value": _s(coin.value),
                "is_token": isinstance(coin, Output) and bool(coin.flags & 1)}

    return {
        "name": plan.name + ("" if scenario == "I=1" else f"@{scenario}"),
        "transaction_kind": plan.name,
        "template": plan.template,
        "scenario": scenario,
        "description": plan.description,
        "scenario_description": description,
        "size_bytes": size,
        "transaction_hex": wire.hex(),
        "txid": identity_digests(tx, TX_PROFILE, CHAIN_ID).txid.hex(),
        "spent_coins": [coin_entry(i, c) for i, c in enumerate(resolved)],
        "cost": {
            "invocation_charges_cu": charges,
            "invocation_charges_derived": True,
            "linear_cost_cu": linear,
            "transaction_cost_cu": cost,
        },
        "network": network,
        "inputs": rate_terms,
        "rate_per_kcu": _s(rate),
        "floor_rate_per_kcu": _s(floor_rate),
        "cost_fee_atoms": _s(cost_fee),
        "token_outputs": tokens,
        "token_burn_atoms": _s(token_burn),
        "coins_spent": coins,
        "coins_created": created,
        "coins_removed": removed,
        "floor_fee_atoms": _s(floor_fee),
        "removal_discount_atoms": _s(discount),
        "relay_fee_atoms": _s(recommended),
        "fee_paid_atoms": _s(fee),
        "consensus_block_alone": {
            "coinbase_hex": encode_transaction(cb, TX_PROFILE).hex(),
            "coinbase_size_bytes": cb_size,
            "coinbase_linear_cost_cu": cb_linear,
            "coinbase_transaction_cost_cu": cb_cost,
            "frame_prefix_bytes": frames,
            "block_cost_cu": block,
            "block_size_limit": _s(LIMIT),
            "fee_floor_atoms": _s(consensus_floor),
            "burned_fees_atoms": _s(burned),
            "required_underclaim_atoms": _s(transition.required_underclaim),
            "coinbase_payout_atoms": _s(payout),
        },
    }


def rate_vectors() -> list[dict]:
    """Tip state to rate, dust limit and rent, on every network."""
    regtest = PROFILES["regtest-launch"]
    rows = [
        ("mainnet-block-1", "mainnet", LAUNCH,
         "Mainnet genesis state: the rate for a transaction entering block 1. The "
         "calibration point: S = S_ref and the tip work is the reference work, rate 14,800."),
        ("mainnet-I=1/2", "mainnet", launch_at(2 * W_G),
         "sqrt(I) irrational: the ceiling square root and the ceiling division both round."),
        ("mainnet-I=2", "mainnet", launch_at(W_G // 2), "I = 2."),
        ("mainnet-I=4", "mainnet", launch_at(W_G // 4), "I = 4: the rate doubles."),
        ("mainnet-steady", "mainnet", parent_state(W_G),
         "Bootstrap spent, steady work W_g: S is the base tail."),
        ("mainnet-F=1/4", "mainnet", LAUNCH,
         "Block-1 index, recent blocks a quarter full."),
        ("mainnet-F=1/2", "mainnet", LAUNCH,
         "Block-1 index, recent blocks half full."),
        ("mainnet-F=1/1000", "mainnet", LAUNCH,
         "Block-1 index, recent blocks a thousandth full: the fullness term is far below "
         "an atom, so the rate, rounded down, stays 14,800 and the floor rate, rounded "
         "up, is 3,701."),
        ("mainnet-F=3/4", "mainnet", LAUNCH,
         "Block-1 index, recent blocks three quarters full."),
        ("mainnet-work-x100", "mainnet", parent_state(100 * W_G, tail=10 * BASE_TAIL),
         "Bootstrap spent, tip work a hundred times the reference work: the tail is ten "
         "times the base tail and every indexed amount about a seventh of its steady value."),
        ("mainnet-work-max", "mainnet",
         m.MonetaryState(0, m.moving_tail(PROFILE, 10**9 * W_G, 10**9 * W_G), 10**9 * W_G,
                         10**9 * W_G),
         "Bootstrap spent, and the carried average holds nothing but the tip's own work: "
         "the reference is the tip work / 2^k_ref, the least it can be. The lowest factor "
         "a mainnet state can read."),
        ("testnet-genesis", "testnet", genesis_state("testnet"),
         "Testnet genesis state: the tip work is the reference work, so the factor is 1."),
        ("testnet-h=1", "testnet", TESTNET_1,
         "Testnet after one block: genesis-anchored ASERT keeps the genesis target 0x1d050000 "
         "on block 1 (no minimum-difficulty exception)."),
        ("testnet-h=115", "testnet", TESTNET_115,
         "Testnet after 115 blocks mined every 30 minutes under ASERT (target eases from "
         "0x1d050000 to 0x1d0ac7ec)."),
        ("testnet-h=115-F=1/2", "testnet",
         TESTNET_115, "The same tip with recent blocks half full."),
        ("regtest-launch-genesis", "regtest-launch", genesis_state("regtest-launch"),
         "Launch rules on regtest, genesis state."),
        ("regtest-launch-h=101", "regtest-launch", mined_state("regtest-launch", 101, 2),
         "Launch rules on regtest after 101 blocks at the regtest target."),
    ]
    assert m.state_tail(regtest, rows[-1][2]) == rows[-1][2].tail_subsidy
    out = []
    for name, network, state, description in rows:
        terms = _rate_terms(PROFILES[network], state, RECENT.get(name, 0))
        out.append({"name": name, "network": network, "description": description,
                    "genesis_work": _s(PROFILES[network].genesis_work), **terms})
    names = [row["name"] for row in out]
    assert len(set(names)) == len(names)
    by_name = {row["name"]: row for row in out}
    assert by_name["mainnet-block-1"]["rate_per_kcu"] == "14800"
    assert by_name["mainnet-I=4"]["rate_per_kcu"] == "29600"
    assert by_name["regtest-launch-genesis"]["rate_per_kcu"] == "14800"
    assert by_name["mainnet-F=1/4"]["rate_per_kcu"] == "20719"
    assert by_name["mainnet-F=1/2"]["rate_per_kcu"] == "3045459"
    assert (by_name["mainnet-F=1/1000"]["rate_per_kcu"],
            by_name["mainnet-F=1/1000"]["floor_rate_per_kcu"]) == ("14800", "3701")
    for name in ("mainnet-block-1", "testnet-genesis", "regtest-launch-genesis"):
        assert (by_name[name]["rate_per_kcu"], by_name[name]["floor_rate_per_kcu"],
                by_name[name]["dust_limit_atoms"],
                by_name[name]["rent_per_block_q32"]) == ("14800", "3700", "10000", str(1 << 32)), name
    return out


def fee_rule_vectors(rates: list[dict]) -> list[dict]:
    """Cost, rates, token outputs and coins removed to fee (monetary.relay_fee)."""
    by_name = {row["name"]: row for row in rates}
    fixed = (
        # (C_tx, token outputs, coins spent, coins created)
        (0, 0, 0, 0), (1, 0, 0, 1), (1, 1, 0, 1), (101, 0, 0, 1), (389, 0, 0, 1),
        (999, 0, 0, 1), (1_000, 0, 0, 1), (1_001, 0, 0, 1), (1_454, 0, 0, 2),
        (1_537, 0, 0, 2), (1_537, 1, 0, 2), (2_377, 0, 0, 2), (2_441, 2, 0, 3),
        (2_441, 3, 0, 3), (122_908, 0, 0, 1), (122_908, 255, 0, 256),
        ((1 << 18) + (1 << 18), 0, 0, 1), (544_871, 256, 0, 256),
        ((1 << 32) - 1, 0, 0, 1), ((1 << 64) - 1, 65_535, 0, 65_535),
        # Transactions that remove no coin pay in full: the standard payment
        # (one in, two out), two in and two out, a large batch.
        (830, 0, 1, 2), (830, 2, 1, 2), (1_448, 0, 2, 2), (160_288, 0, 256, 256),
        (1, 0, 1, 1), (1, 0, 1, 65_535),
        # The discount for coins removed: one coin, a consolidation of ten
        # and of a hundred, a sweep with no output, the removal count at
        # which the quarter floor takes over and the count before it, a
        # count far past it, and a token burn beside a discount.
        (0, 0, 1, 0), (1, 0, 1, 0), (37, 0, 1, 0), (38, 0, 1, 0), (472, 0, 2, 1),
        (1_294, 0, 2, 1), (1_356, 1, 3, 2), (6_302, 0, 10, 1), (61_922, 0, 100, 1),
        (61_922, 0, 68, 0), (61_922, 0, 69, 0), (61_922, 3, 65_535, 3),
        (53_722, 0, 100, 1), ((1 << 64) - 1, 65_535, 65_535, 0),
    )
    out = []
    for name in ("mainnet-block-1", "mainnet-I=1/2", "mainnet-I=2", "mainnet-steady",
                 "mainnet-F=1/1000", "mainnet-F=3/4", "mainnet-work-max",
                 "testnet-genesis", "testnet-h=115", "testnet-h=115-F=1/2",
                 "regtest-launch-h=101"):
        row = by_name[name]
        rate, floor_rate = int(row["rate_per_kcu"]), int(row["floor_rate_per_kcu"])
        dust = int(row["dust_limit_atoms"])
        for cost, tokens, coins, created in sorted(set(fixed)):
            token_burn = m.token_output_burn(dust, tokens)
            removed = m.coins_removed(coins, created)
            fee = m.relay_fee(cost, rate, floor_rate, token_burn, removed, dust)
            cost_fee = (cost * rate + 999) // 1000
            floor_fee = (cost * floor_rate + 999) // 1000
            discount = max(0, min(cost_fee - floor_fee, dust * removed))
            assert fee == token_burn + max(floor_fee, cost_fee - discount)
            out.append({
                "rate_vector": name,
                "rate_per_kcu": _s(rate),
                "floor_rate_per_kcu": _s(floor_rate),
                "transaction_cost_cu": _s(cost),
                "token_outputs": tokens,
                "token_burn_atoms": _s(token_burn),
                "coins_spent": coins,
                "coins_created": created,
                "coins_removed": removed,
                "dust_limit_atoms": _s(dust),
                "floor_fee_atoms": _s(floor_fee),
                "removal_discount_atoms": _s(discount),
                "fee_atoms": _s(fee),
            })
    return out


def fee_floor_vectors(rates: list[dict]) -> list[dict]:
    """Consensus. Parent state, block size limit and block cost to the fee
    floor (monetary.fee_floor), and what transactions of several costs owe."""
    by_name = {row["name"]: row for row in rates}
    limits = (32_000_000, 1_000_000_000, 3_400_000_000)
    costs = (0, 1, 204, 830, 1_000, 61_922, 160_288, (1 << 32) - 1, (1 << 64) - 1)
    out = []
    for name in ("mainnet-block-1", "mainnet-I=1/2", "mainnet-steady", "mainnet-work-max",
                 "testnet-h=115", "regtest-launch-h=101"):
        row = by_name[name]
        profile = PROFILES[row["network"]]
        state = m.MonetaryState.from_bytes(bytes.fromhex(row["monetary_state_hex"]))
        subsidy = m.subsidy_index(state, profile).subsidy
        base = m.fee_floor_base_rate(profile, state)
        for limit in limits:
            capacity = 2 * limit
            fills = (0, 830, capacity // 100, capacity // 10, capacity // 4, capacity // 2,
                     3 * capacity // 4, 9 * capacity // 10, capacity - 1, capacity,
                     capacity + 1, 2 * capacity)
            previous = None
            for block_cost in fills:
                floor = m.fee_floor(profile, state, limit, block_cost)
                numerator = base * capacity ** 10 + 2000 * subsidy * block_cost ** 9
                denominator = 1000 * capacity ** 10
                assert (floor.numerator, floor.denominator) == (numerator, denominator)
                fees = [floor.fee(cost) for cost in costs]
                for cost, fee in zip(costs, fees):
                    assert floor.meets(cost, fee) and (fee == 0 or not floor.meets(cost, fee - 1))
                # Monotone in the block's cost.
                assert previous is None or all(a <= b for a, b in zip(previous, fees))
                previous = fees
                out.append({
                    "rate_vector": name,
                    "network": row["network"],
                    "monetary_state_hex": row["monetary_state_hex"],
                    "subsidy": _s(subsidy),
                    "floor_base_per_kcu": _s(base),
                    "block_size_limit": _s(limit),
                    "block_cost_cu": _s(block_cost),
                    "numerator": _s(numerator),
                    "denominator": _s(denominator),
                    "floor_rate_per_kcu": _s(floor.rate_per_kcu),
                    "transactions": [{"transaction_cost_cu": _s(cost), "floor_fee_atoms": _s(fee)}
                                     for cost, fee in zip(costs, fees)],
                })
    launch = [row for row in out if row["rate_vector"] == "mainnet-block-1"
              and row["block_size_limit"] == "32000000"]
    by_cost = {row["block_cost_cu"]: row for row in launch}
    assert by_cost["0"]["floor_rate_per_kcu"] == "3700"
    assert by_cost["830"]["transactions"][3]["floor_fee_atoms"] == "3072"
    assert by_cost["32000000"]["transactions"][3]["floor_fee_atoms"] == "631933"
    return out


def build() -> dict:
    all_plans = plans()
    vectors = [price(all_plans[name], scenario) for name, scenario in VECTORS]
    names = [v["name"] for v in vectors]
    assert len(set(names)) == len(names)
    rates = rate_vectors()
    return {
        "schema": SCHEMA,
        "generator": "tools/lotus-v2-reference/vectors/gen_fee_vectors.py",
        "status": "Consensus: token_burn_atoms (C14a), the fee floor (fee_floor_vectors, and "
                  "fee_floor_atoms in consensus_block_alone) and consensus_block_alone (C16). "
                  "Relay and wallet fee policy (mempool admission): everything else.",
        "rules": "docs/lotus decisions/resources-and-parameters.md (P05, the fee floor and "
                 "the relay and wallet fee); consensus.md C14a, C14b, C16, C24",
        "rule": "block rule: fee - token_burn >= ceil(C_tx * M / D), M = base * K^10 + "
                "2000 * S * C^9, D = 1000 * K^10, K = 2 * block size limit, C the block's cost "
                "(its transactions other than the coinbase), S the block's subsidy, base the "
                "indexed base rate per 1,000 cost units. Relay: fee = token_burn + "
                "max(ceil(C_tx * floor_rate / 1000), ceil(C_tx * rate / 1000) "
                "- dust_limit * coins_removed); rate and floor_rate are integers per chain "
                "tip, atoms per 1,000 cost units, and dust_limit the dust limit of the next "
                "block, all published by the node (RPC getfeerateinfo "
                "indexed_feerate_per_kcu, floor_feerate_per_kcu and dust_limit)",
        "conventions": [
            "Amounts, costs above 2^53, E, work and index terms are decimal strings; "
            "sizes, counts and per-transaction cu are JSON numbers.",
            "Every transaction pays exactly relay_fee_atoms, so its change value and "
            "signatures differ per scenario. Signatures are BIP340 with zero auxiliary "
            "randomness by secret keys 1, 2, 3 and 4 (big-endian scalars).",
            "inputs holds the tip state the rate is computed on (monetary_state_hex) and "
            "every integer term of the rate. The fee needs "
            "only rate_per_kcu, dust_limit_atoms, cost.transaction_cost_cu, token_outputs "
            "and the counts of coins spent and created.",
            "rate_vectors pins the rate on its own (network names: mainnet, testnet, "
            "regtest-launch; genesis_work is that network's issuance anchor), with the dust "
            "limit (dust_limit_atoms) and the rent per output per block in atoms times 2^32 "
            "(rent_per_block_q32) read from the same state. fee_rule_vectors pins the relay fee on its own. "
            "fee_floor_vectors pins the consensus fee floor: for a parent state, a block size "
            "limit and a block cost, the exact ratio numerator / denominator in atoms per "
            "cost unit and what transactions of several costs owe.",
            "consensus_block_alone is the block holding the transaction and a coinbase that "
            "claims its whole entitlement: the subsidy plus the unburned half of the fee. "
            "required_underclaim_atoms is 0 in every vector, because consensus requires no "
            "burn beyond half of the fees and the token burn.",
            "Vectors with no `@` in their name use the scenario I=1.",
        ],
        "profile": {
            "wire_byte_cu": r.WIRE_BYTE,
            # Kept so that the file's layout does not change. No rule reads a
            # fee per kilobyte: a transaction owes the fee floor on its cost.
            "min_fee_per_kb": 1000,
            "dust_limit": PROFILE.dust_limit,
            "fee_floor_exponent": m.FEE_FLOOR_EXPONENT,
            "fee_floor_base_per_kcu": m.FEE_FLOOR_BASE_PER_KCU,
            "relay_floor_multiple": m.RELAY_FLOOR_MULTIPLE,
            "max_coinbase_bytes": m.MAX_COINBASE_BYTES,
            "genesis_tail": _s(BASE_TAIL),
            "index_tail": _s(T_G),
            "ref_shift": K_REF,
            "tail_formula_version": m.MOVING_TAIL_FORMULA_VERSION,
            "genesis_work": _s(W_G),
            "boot_shift": PROFILE.boot_shift,
            "chain_id": CHAIN_ID.hex(),
        },
        "reference_subsidy": _s(S_REF),
        "rent_atoms_per_block": m.RENT_ATOMS_PER_BLOCK,
        "rent_shift": m.INDEXED_RENT_SHIFT,
        "broadcast_fee_cap_multiple": m.BROADCAST_FEE_CAP_MULTIPLE,
        "formulas": {
            "linear_cost_cu": "L = wire_byte_cu * size_bytes + sum(invocation_charges_cu), read from "
                              "the transaction alone (approved_cost.transaction_linear_cost)",
            "transaction_cost_cu": "C_tx = L: a transaction's cost is its linear cost",
            "fee_index": "I = subsidy * reference_work / (reference_subsidy * tip_work), of the "
                         "chain tip's state: the subsidy of the next block, the tip's work and "
                         "reference_work = ref_work_acc >> ref_shift, the average the tail is paid against",
            "floor_base_per_kcu": f"N = floor(floor({m.FEE_FLOOR_BASE_PER_KCU}^2 * subsidy * "
                                  "reference_work / tip_work) / reference_subsidy); "
                                  "r = isqrt(N); base = max(1, r + (r^2 < N)) "
                                  "(monetary.fee_floor_base_rate)",
            "fee_floor": "K = 2 * block_size_limit; M = base * K^10 + 2000 * subsidy * C^9; "
                         "D = 1000 * K^10; a transaction of cost c owes ceil(c * M / D) beyond "
                         "its token burn (monetary.fee_floor; consensus). C is the block's "
                         "cost, the sum of its transactions' costs without the coinbase",
            "floor_rate_per_kcu": "ceil(1000 * M / D) with C = recent_block_cost "
                                  "(monetary.relay_floor_rate)",
            "rate_per_kcu": f"max(1, floor({m.RELAY_FLOOR_MULTIPLE} * 1000 * M / D)) with "
                            "C = recent_block_cost (monetary.indexed_fee_rate)",
            "dust_limit_atoms": "max(1, ceil_isqrt(floor(floor(dust_limit^2 * subsidy * reference_work "
                                "/ tip_work) / reference_subsidy))) (monetary.indexed_dust_limit)",
            "rent_per_block_q32": "max(1, the same with (rent_atoms_per_block << rent_shift) in place "
                                  "of dust_limit) (monetary.indexed_rent_per_block)",
            "token_burn_atoms": "2 * dust_limit_atoms * token_outputs (C14a, consensus; "
                                "monetary.token_output_burn)",
            "coins_removed": "max(0, coins_spent - coins_created); coins_spent counts the inputs "
                             "that spend a coin (not a coinbase or mint input) and coins_created "
                             "the outputs that become coins (every output but a burn output)",
            "floor_fee_atoms": "ceil(C_tx * floor_rate / 1000) (monetary.relay_floor_fee)",
            "removal_discount_atoms": "min(ceil(C_tx * rate / 1000) - floor_fee, "
                                      "dust_limit_atoms * coins_removed); dust_limit_atoms is "
                                      "the indexed dust limit of the same tip",
            "relay_fee_atoms": "token_burn + ceil(C_tx * rate / 1000) - removal_discount "
                               "(relay policy; monetary.relay_fee)",
            "burned_fees_atoms": "ceil((fee - token_burn) / 2) (C16, consensus)",
            "coinbase_payout_atoms": "subsidy + floor((fee - token_burn) / 2) (C16, consensus)",
        },
        "derived": [
            "invocation_charges_cu: the approved opcode charges of resources bound into a VMProfile "
            "here; a spend witness with an empty script (the legacy-bridge P2PKH spend) is "
            "charged one signature check.",
        ],
        "rate_vectors": rates,
        "fee_rule_vectors": fee_rule_vectors(rates),
        "fee_floor_vectors": fee_floor_vectors(rates),
        "vectors": vectors,
    }


def render(data: dict) -> str:
    return json.dumps(data, indent=2) + "\n"


def main() -> int:
    OUTPUT_FILE.write_text(render(build()), encoding="utf-8")
    print(f"wrote {OUTPUT_FILE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
