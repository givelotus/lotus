"""Shared fee test vectors for Lotus V2 wallets.

Writes fee_vectors.json next to this file. Run from the monorepo root:

    PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \
        tools/lotus-v2-reference/vectors/gen_fee_vectors.py

tests/test_fee_vectors.py regenerates the vectors and requires the committed
file to be unchanged.

Every transaction is built with the reference's own encoder, signed with
BIP340 (fixed keys, zero auxiliary randomness), and every script invocation
is run in the reference VM; a vector is written only if each invocation
succeeds. Each transaction pays exactly the recommended fee for its
scenario, so its hex (change value and signatures) differs per scenario.
Each vector's one-transaction block is then checked with
`monetary.advance`.

Rules and values come from the reference unchanged:

- L(tx): `resources.linear_cost(shape, resources.APPROVED)`. The shape is
  read from the actual transaction and resolved coins, and the generator
  asserts its wire, input-core/full and Coin lengths equal the real encodings.
- C_tx, the C14b byte fee, floor(X * sqrt(I)), Q and R: `monetary`
  (`transaction_cost`, `byte_fee`, `indexed_byte_fee`, `indexed_linear`,
  `concentration`, `required_block_burn`, `advance`), with the approved
  P05/P06 profile `calibration.RECOMMENDED.profile()`.
- The subsidy index: `monetary.subsidy_index` of a real parent `MonetaryState`.

Derived here, because the reference has no function for them (each is marked
`"derived": true` in the output):

- The VM schedule binding. `resources` gives the approved opcode charges
  (`recommended_opcodes`, `SIG_BIP340`, ...) and `vm.evaluate` takes a
  `VMProfile`; no `VMProfile` carrying the approved charges exists. It is
  built below, and is checked to give resources.bare_key_invocation() and
  resources.keyhash_invocation() for those two scripts.
- The legacy-bridge P2PKH invocation charge. P05 prices no legacy-bridge
  verification; it is taken as one BIP340 check (`SIG_BIP340`).
- The wallet fee. P05's relay and wallet fee policy states it in integers
  (cuShare with ceiling rounding on the transaction's side, Q_up/Q_floor
  against the already selected block cost `base`, and
  max(IndexedByteFee, T_tok + cuShare)); the reference has no function for
  it, so it is computed here from that text (`wallet_cu_share`).
- Each vector also gives P05's literal form 2 * floor(X * sqrt(I)) with
  X = (C_tx * M) >> S_linear, through monetary.indexed_linear, and R for a
  block holding the transaction alone plus a coinbase.
"""

from __future__ import annotations

import hashlib
import json
import sys
from fractions import Fraction
from math import isqrt
from pathlib import Path

import blake3
from coincurve import PrivateKey

HERE = Path(__file__).resolve().parent
if str(HERE.parent) not in sys.path:
    sys.path.insert(0, str(HERE.parent))

from lotus_v2_reference import calibration as cal  # noqa: E402
from lotus_v2_reference import monetary as m  # noqa: E402
from lotus_v2_reference import resources as r  # noqa: E402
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
SCHEMA = "lotus-v2/fee-vectors/1"

PROFILE = cal.RECOMMENDED.profile()  # approved P05 shifts; tail formula version 2 (k_ref 19)
SCHEDULE = r.APPROVED  # 2 cu per wire byte
TX_PROFILE = TxProfile(256, 256, 256, 8192, 64, 8192, 64)
OUTPUT_PROFILE = OutputProfile(16, 16, 844, 8192)
CHAIN_ID = hashlib.sha256(b"lotus-v2-fee-vectors/chain-id").digest()
PARENT_BLOCK_ID = hashlib.sha256(b"lotus-v2-fee-vectors/parent-block").digest()
BLOCK_HEIGHT = 2_000  # coinbase height field; also satisfies the HTLC refund lock
COIN_HEIGHT = 1_000
COIN_MTP = 1_800_000_000
XPI = 10**6
FINAL = 0xFFFFFFFF


def _derived_vm_profile() -> VMProfile:
    """Derived: the approved opcode charges of `resources` as a VMProfile."""
    ops = r.recommended_opcodes()

    def price(op: int):
        if op in (0xbb, 0xbc):  # CHECKSIG, CHECKSIGVERIFY
            return r.SIG_BIP340
        charge = ops.get(op, r.DEFAULT_OP)
        return lambda operands, results: charge.charge(operands, results)

    return VMProfile(
        max_script_bytes=8192, max_arguments=64, max_element_bytes=8192,
        max_stack_items=1000, max_altstack_items=1000, max_vm_bytes=1 << 20,
        max_ast_depth=64, max_invocation_cost=r.INVOCATION_CAP,
        structural_byte_cost=r.STRUCTURAL_BYTE,
        opcode_costs={op: price(op) for op in ASSIGNED},
        per_tx_output_cost=r.ENFORCE_PER_OUTPUT,
        approved_dynamic_pricing=True)


VM = _derived_vm_profile()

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
assert _branch_leaf(keyhash(1)).hex() == "84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb"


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
HTLC_CLAIM_LEAF = "71a311ec4c601657f7a19f53c039064baffdad69e04d181d67bf9521d052699a"
HTLC_REFUND_LEAF = "90f672960ffd58b1f09b71fc399949afd7c9d2eb80900ccb9d6fbdc0aca964fa"
HTLC_ROOT = "5165955413e8bd05c7fd11a722627dd88c20954017f84cccd6cec43fe45bbb5c"
# Compiled the same way from
#   token Issued<issuer: PublicKey> {
#       function issue(amount: Amount, signature: Signature) {
#           require(checksig(signature, issuer));
#       }
#   }
# with issuer = key 3. The token ID is its root.
MINT_ISSUE = bytes.fromhex(
    "4e7d20f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9bc79794e")
MINT_ROOT = "3568863655f7286b1a8d22f3a1a249de21344198d34411f576a5209baac42c11"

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
# pays exactly the recommended fee.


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
        Plan("token-transfer", "Token transfer: a 1,000-unit token coin and a 10 XPI fee coin in; "
             "600 units paid, 400 units and the native change back (resources.token_transfer "
             "shape, bare-key coins and outputs).",
             [Spend("tok/token", token(1_000, k1), 1), Spend("tok/fee", native(10 * XPI, k1), 1)],
             [token(600, k2), token(400, k1), native(0, k1)]),
        Plan("token-mint", "Token mint: the issuer (key 3) spends a 10 XPI coin and mints "
             "1,000,000 units of the token whose ID is the `Issued` mint root to key 1 "
             "(bare-key coins and outputs).",
             [Spend("mint/fee", native(10 * XPI, k3), 3)], [token(1_000_000, k1), native(0, k3)],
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
        Plan("batch-256in-256out", "Past the knee: 256 bare-key coins of 10 XPI into 255 payments "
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
            charges.append(r.SIG_BIP340)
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


class _Sized:
    """An output or coin as resources.linear_cost reads it, from real bytes."""

    def __init__(self, length: int, coin_length: int, burn: bool = False):
        self.length, self.coin_length, self.burn = length, coin_length, burn


def _coin_length(output) -> int:
    return len(CoinRecord(bytes(32), 0, output, COIN_HEIGHT, COIN_MTP, False, 0).encode())


def _sized(output) -> _Sized:
    burn = isinstance(output, Output) and bool(output.flags & 2)
    return _Sized(len(encode_coin_output(output)), 0 if burn else _coin_length(output), burn)


def shape(tx: Transaction, resolved: tuple, charges: list[int]) -> r.TxShape:
    inputs = []
    for inp, coin, charge in zip(tx.inputs, resolved, charges):
        w = inp.witnesses[0]
        witness = r.WitnessShape(len(w.script), len(w.siblings), tuple(map(len, w.arguments)), charge)
        if inp.flags == 1:
            item = r.InputShape(1, (witness,), _sized(coin))
        else:
            item = r.InputShape(3, (witness,))
        assert (item.core, item.full) == (len(_input_wire(inp, TX_PROFILE, True)),
                                          len(_input_wire(inp, TX_PROFILE, False)))
        inputs.append(item)
    result = r.TxShape("vector", tuple(inputs), tuple(_sized(o) for o in tx.outputs))
    assert result.wire == len(encode_transaction(tx, TX_PROFILE))
    return result


def coinbase(value: int) -> Transaction:
    return Transaction(0, (Input(PARENT_BLOCK_ID, BLOCK_HEIGHT, FINAL, 2),),
                       (native(value, bare_key(4)),))


def coinbase_linear_cost(cb: Transaction) -> int:
    s = r.TxShape("coinbase", (r.InputShape(2),), tuple(_sized(o) for o in cb.outputs))
    assert s.wire == len(encode_transaction(cb, TX_PROFILE))
    return r.linear_cost(s, SCHEDULE)


# --------------------------------------------------------------------------
# Scenarios: the parent MonetaryState gives E and the subsidy index I
# --------------------------------------------------------------------------

# T_G is the tail anchor of the subsidy index (7,000 XPI at W_g), which P05 keeps apart
# from the base tail of P06 (PROFILE.genesis_tail, 2,400,000 XPI).
T_G, W_G, E_MIN = PROFILE.fee_index_tail, PROFILE.genesis_work, PROFILE.ema_min
BASE_TAIL, K_REF = PROFILE.genesis_tail, PROFILE.ref_shift
R_0 = cal.RECOMMENDED.reserve0


def parent_state(work: int, ema: int, reserve: int = 0, tail: int | None = None) -> m.MonetaryState:
    """A parent state with the given work. `tail` None is steady work (the carried average
    equals the work, the tail is the base tail); otherwise the average is the one at which
    the version 2 formula pays exactly `tail`."""
    average = work if tail is None else BASE_TAIL * BASE_TAIL * work // (tail * tail)
    state = m.MonetaryState(reserve, BASE_TAIL if tail is None else tail, work, ema, average << K_REF)
    assert m.state_tail(PROFILE, state) == state.tail_subsidy
    return state


LAUNCH = parent_state(W_G, E_MIN, R_0)
ONE = parent_state(W_G, E_MIN, tail=T_G)


SCENARIOS = {
    # name: (description, parent state)
    "I=1,E=E_min": ("Index calibration point: bootstrap spent, parent work W_g, work far enough "
                    "below its average that the tail is the index anchor of 7,000 XPI, so I = 1; "
                    "E = E_min.", ONE),
    "I=1/4,E=E_min": ("Parent work 16 W_g, tail 28,000 XPI: I = 1/4, sqrt(I) = 1/2.",
                      parent_state(16 * W_G, E_MIN, tail=4 * T_G)),
    "I=1/2,E=E_min": ("Parent work 4 W_g, tail 14,000 XPI: I = 1/2, sqrt(I) irrational.",
                      parent_state(4 * W_G, E_MIN, tail=2 * T_G)),
    "I=2,E=E_min": ("Parent work W_g / 4, tail 3,500 XPI: I = 2, sqrt(I) irrational.",
                    parent_state(W_G // 4, E_MIN, tail=T_G // 2)),
    "I=launch,E=E_min": ("Block 1: full bootstrap reserve R_0 = 42 trillion XPI, parent work W_g, "
                         "steady average, S = 10,013,580.322265 + 2,400,000 XPI, "
                         "I = S / 7,000 XPI.", LAUNCH),
    "I=steady,E=E_min": ("Maturity: bootstrap spent, steady work W_g, so S is the base tail of "
                         "2,400,000 XPI and I = 2400000/7000.", parent_state(W_G, E_MIN)),
    "I=1,E=E_min/2": ("I = 1, E = E_min / 2 (a quiet chain's EMA decays below E_min): "
                      "the price uses max(E, E_min) = E_min.", parent_state(W_G, E_MIN // 2, tail=T_G)),
    "I=1,E=4E_min": ("I = 1, E = 4 E_min (sustained load).", parent_state(W_G, 4 * E_MIN, tail=T_G)),
    "I=launch,E=4E_min": ("Block-1 index with E = 4 E_min.", parent_state(W_G, 4 * E_MIN, R_0)),
    "I=1/2,E=4E_min": ("I = 1/2 with E = 4 E_min.", parent_state(4 * W_G, 4 * E_MIN, tail=2 * T_G)),
    "byte I=launch,cu I=1/2": ("Two indices: the byte fee reads the block-1 index "
                               "(COINBASE_MATURITY blocks back), the cu share the block's own "
                               "index at parent work 4 W_g (I = 1/2).",
                               parent_state(4 * W_G, E_MIN, tail=2 * T_G), LAUNCH),
    "byte I=1,cu I=2": ("Two indices: byte-fee index 1, the block's own index 2 "
                        "(parent work W_g / 4).", parent_state(W_G // 4, E_MIN, tail=T_G // 2), ONE),
}
assert W_G % 4 == 0

DESIGN_BASE = E_MIN  # a block of E_min cu already selected
VECTORS = (
    # (transaction, scenario[, base]); base is the block cost already selected, default 0.
    ("keyhash-payment-1in-2out", "I=1,E=E_min"),
    ("keyhash-payment-2in-2out", "I=1,E=E_min"),
    ("keyhash-consolidation-10in-1out", "I=1,E=E_min"),
    ("keyhash-consolidation-100in-1out", "I=1,E=E_min"),
    ("keyhash-payment-1in-2out", "I=1/4,E=E_min"),
    ("keyhash-payment-1in-2out", "I=1/2,E=E_min"),
    ("keyhash-payment-1in-2out", "I=2,E=E_min"),
    ("keyhash-payment-1in-2out", "I=launch,E=E_min"),
    ("keyhash-payment-1in-2out", "I=1,E=E_min/2"),
    ("keyhash-payment-1in-2out", "I=1,E=4E_min"),
    ("payment-1in-2out", "I=1,E=E_min"),
    ("payment-2in-2out", "I=1,E=E_min"),
    ("consolidation-100in-1out", "I=1,E=E_min"),
    ("token-transfer", "I=1,E=E_min"),
    ("token-mint", "I=1,E=E_min"),
    ("htlc-claim", "I=1,E=E_min"),
    ("htlc-refund", "I=1,E=E_min"),
    ("legacy-p2pkh-1in-2out", "I=1,E=E_min"),
    ("batch-256in-256out", "I=1,E=E_min"),
    ("payment-1in-2out", "I=1/4,E=E_min"),
    ("payment-1in-2out", "I=1/2,E=E_min"),
    ("payment-1in-2out", "I=2,E=E_min"),
    ("payment-1in-2out", "I=launch,E=E_min"),
    ("payment-1in-2out", "I=1,E=E_min/2"),
    ("payment-1in-2out", "I=1,E=4E_min"),
    ("keyhash-payment-1in-2out", "I=steady,E=E_min"),
    ("payment-1in-2out", "I=steady,E=E_min"),
    ("token-transfer", "I=launch,E=4E_min"),
    ("token-mint", "I=launch,E=E_min"),
    ("consolidation-100in-1out", "I=1/2,E=4E_min"),
    ("htlc-claim", "I=2,E=E_min"),
    ("payment-1in-2out", "byte I=launch,cu I=1/2"),
    ("token-transfer", "byte I=1,cu I=2"),
    ("payment-1in-2out", "I=1,E=E_min", DESIGN_BASE),
    ("token-mint", "I=1,E=4E_min", DESIGN_BASE),
)


def _s(value: int) -> str:
    return str(value)


def _ceil_v_sqrt(v: int, index: Fraction) -> int:
    """ceil(v * sqrt(I)) exactly, for comparison with the floored radicand."""
    target = v * v * index.numerator
    k = isqrt(target // index.denominator)
    while k * k * index.denominator < target:
        k += 1
    return k


def _ceil_div(a: int, b: int) -> int:
    return -(-a // b)


def q_up(cost: int, subsidy: int) -> int:
    e = max(0, cost - E_MIN)
    return max(_ceil_div(cost * cost, 1 << PROFILE.quad_shift),
               _ceil_div(subsidy * e * e, E_MIN * E_MIN))


def q_floor(cost: int, subsidy: int) -> int:
    """Q with floors: monetary.concentration, the consensus Q of C25."""
    return m.concentration(cost, subsidy, PROFILE)


def wallet_cu_share(cost: int, ema: int, index: m.FeeIndex, base: int) -> dict:
    """P05 relay and wallet fee policy, exact integers (derived: no reference function)."""
    price_cu = max(ema, E_MIN)
    x = _ceil_div(cost * price_cu, 1 << PROFILE.linear_shift)
    radicand = x * x * index.subsidy * W_G // index.work // T_G
    root = isqrt(radicand)
    linear = root + (root * root < radicand)
    up, down = q_up(base + cost, index.subsidy), q_floor(base, index.subsidy)
    return {"x_up_cu": x, "radicand": radicand, "linear": linear, "q_up": up,
            "q_floor_base": down, "cu_share": 2 * linear + 2 * (up - down)}


def _native_sum(items) -> int:
    return sum(o.value for o in items if isinstance(o, LegacyOutput) or not o.flags & 1)


def _token_outputs(tx: Transaction) -> int:
    return sum(1 for o in tx.outputs if o.flags & 1)


def _index_json(state: m.MonetaryState, index: m.FeeIndex) -> dict:
    ratio = Fraction(index.subsidy * W_G, T_G * index.work)
    return {
        "monetary_state_hex": state.to_bytes().hex(),
        "subsidy": _s(index.subsidy),
        "parent_work": _s(index.work),
        "numerator": _s(index.subsidy * W_G),
        "denominator": _s(T_G * index.work),
        "reduced": f"{ratio.numerator}/{ratio.denominator}",
        "approx": f"{float(ratio):.9f}",
        "sqrt_approx": f"{float(ratio) ** 0.5:.9f}",
    }


def price(plan: Plan, scenario: str, base: int = 0) -> dict:
    description, parent, *rest = SCENARIOS[scenario]
    ancestor = rest[0] if rest else parent
    index = m.subsidy_index(parent, PROFILE)  # cu index: the block's own (C25)
    byte_index = m.subsidy_index(ancestor, PROFILE)  # byte-fee index (C14b)
    byte_ratio = Fraction(byte_index.subsidy * W_G, T_G * byte_index.work)
    ema = parent.ema_block_cost
    price_cu = max(ema, E_MIN)

    # Costs do not depend on amounts (fixed-width fields), so price a draft
    # first, then set the change so the transaction pays the recommended fee.
    draft = build_signed(plan, plan.outputs)
    resolved = _resolved(plan)
    charges = run_scripts(plan, draft)
    expected = {"bare-key": r.bare_key_invocation(), "keyhash": r.keyhash_invocation()}
    for (kind, item), charge in zip(_layout(plan), charges):
        if kind == "spend" and item.kind in expected:
            assert charge == expected[item.kind], (plan.name, charge)
    tx_shape = shape(draft, resolved, charges)
    size = tx_shape.wire
    linear = r.linear_cost(tx_shape, SCHEDULE)
    cost = m.transaction_cost(linear, PROFILE)
    surcharge = (linear * linear) >> PROFILE.tx_knee_shift

    v = m.byte_fee(size, PROFILE)
    radicand = v * v * byte_index.subsidy * W_G // byte_index.work // T_G
    byte_fee = m.indexed_byte_fee(size, byte_index, PROFILE)
    tokens = _token_outputs(draft)
    token_burn = 2 * PROFILE.dust_limit * tokens

    x_tx = (cost * price_cu) >> PROFILE.linear_shift
    indexed = m.indexed_linear(x_tx, index, PROFILE)
    wallet = wallet_cu_share(cost, ema, index, base)
    cu_share = wallet["cu_share"]

    # The one-transaction block: coinbase plus this transaction.
    cb_draft = coinbase(0)
    cb_size = len(encode_transaction(cb_draft, TX_PROFILE))
    cb_linear = coinbase_linear_cost(cb_draft)
    cb_cost = m.transaction_cost(cb_linear, PROFILE)
    frames_own = len(encode_compact_size(cb_size))
    frames = frames_own + len(encode_compact_size(size))
    env_own = r.envelope_cost(1, frames_own, SCHEDULE)
    env = r.envelope_cost(2, frames, SCHEDULE)
    own = env_own + cb_cost
    block = env + cb_cost + cost
    assert block == m.block_cost(env, (cb_linear, linear), PROFILE)
    l_own = (own * price_cu) >> PROFILE.linear_shift
    x_txs = ((block - own) * price_cu) >> PROFILE.linear_shift
    l_txs = m.indexed_linear(x_txs, index, PROFILE)
    q = m.concentration(block, index.subsidy, PROFILE)
    floor = m.required_block_burn(own, block, ema, index, PROFILE)
    assert floor == l_own + l_txs + q
    q_own = m.concentration(own, index.subsidy, PROFILE)

    recommended = max(byte_fee, token_burn + cu_share)
    assert recommended >= token_burn

    # Final transaction: change = native in - other native out - fee.
    outputs = list(plan.outputs)
    native_in = _native_sum(c for c in resolved if c is not None)
    change = native_in - _native_sum(outputs[:-1]) - recommended
    if change < PROFILE.dust_limit:
        raise ValueError(f"{plan.name}: change below DUST_LIMIT")
    last = outputs[-1]
    outputs[-1] = Output(last.flags, change, last.token_id, last.branches, last.paths)
    tx = build_signed(plan, outputs)
    wire = encode_transaction(tx, TX_PROFILE)
    assert run_scripts(plan, tx) == charges
    assert r.linear_cost(shape(tx, resolved, charges), SCHEDULE) == linear
    fee = native_in - _native_sum(tx.outputs)
    assert fee == recommended

    # The block check: the reference monetary transition accepts it.
    remaining = fee - token_burn
    burned = remaining - remaining // 2
    k = m.byte_fee(cb_size + 134 + 4 + frames, PROFILE)
    required = max(k, max(0, floor - burned))
    entitlement = index.subsidy + remaining // 2
    payout = entitlement - required
    cb = coinbase(payout)
    assert len(encode_transaction(cb, TX_PROFILE)) == cb_size
    transition = m.advance(
        PROFILE, parent, work=parent.prev_work,
        transactions=(m.OrdinaryTx(native_in, _native_sum(tx.outputs), size, tokens, 0),),
        coinbase_native_outputs=payout, coinbase_native_burn=0, coinbase_bytes=cb_size,
        tx_frame_prefix_bytes=frames, account_block_cost=block, enforce_block_cost=block,
        enforce_own_cost=own, fee_index=byte_index)
    assert transition.required_underclaim == required
    assert transition.burned_fees == burned and transition.token_burn == token_burn
    k_own = m.byte_fee(cb_size + 134 + 4 + frames_own, PROFILE)
    floor_own = m.required_block_burn(own, own, ema, index, PROFILE)
    required_own = max(k_own, floor_own)

    def coin_entry(position, coin):
        if coin is None:
            return {"input": position, "kind": "mint", "token_id": TOKEN_ID.hex()}
        kind = "legacy" if isinstance(coin, LegacyOutput) else "v2"
        return {"input": position, "kind": kind, "outpoint_txid": tx.inputs[position].prev_txid.hex(),
                "outpoint_index": tx.inputs[position].prev_index,
                "coin_output_hex": encode_coin_output(coin).hex(),
                "coin_record_bytes": _coin_length(coin), "value": _s(coin.value),
                "is_token": isinstance(coin, Output) and bool(coin.flags & 1)}

    return {
        "name": plan.name + ("" if scenario == "I=1,E=E_min" else f"@{scenario}")
                + (f"+base={base}" if base else ""),
        "transaction_kind": plan.name,
        "template": plan.template,
        "scenario": scenario,
        "base_cost_cu": _s(base),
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
            "knee_shift": PROFILE.tx_knee_shift,
            "quadratic_surcharge_cu": surcharge,
            "transaction_cost_cu": cost,
            "past_knee": linear > 1 << PROFILE.tx_knee_shift,
        },
        "inputs": {
            "ema_block_cost": _s(ema),
            "ema_min": _s(E_MIN),
            "price_cu_m": _s(price_cu),
            "base_cost_cu": _s(base),
            "cu_index": _index_json(parent, index),
            "byte_fee_index": _index_json(ancestor, byte_index),
        },
        "byte_fee": {
            "v": _s(v),
            "radicand": _s(radicand),
            "byte_fee_atoms": _s(byte_fee),
            "ceil_v_sqrt_i": _s(_ceil_v_sqrt(v, byte_ratio)),
        },
        "cu_share": {
            "derived": True,
            "x_up_cu": _s(wallet["x_up_cu"]),
            "radicand": _s(wallet["radicand"]),
            "linear_atoms": _s(wallet["linear"]),
            "q_up_atoms": _s(wallet["q_up"]),
            "q_floor_base_atoms": _s(wallet["q_floor_base"]),
            "cu_share_atoms": _s(cu_share),
        },
        "spec_floor_form": {
            "x_cu": _s(x_tx),
            "floor_x_sqrt_i": _s(indexed),
            "two_floor_x_sqrt_i_atoms": _s(2 * indexed),
        },
        "token_outputs": tokens,
        "token_burn_atoms": _s(token_burn),
        "recommended_fee_atoms": _s(recommended),
        "recommended_fee_derived": True,
        "fee_paid_atoms": _s(fee),
        "block_alone": {
            "coinbase_hex": encode_transaction(cb, TX_PROFILE).hex(),
            "coinbase_size_bytes": cb_size,
            "coinbase_linear_cost_cu": cb_linear,
            "coinbase_transaction_cost_cu": cb_cost,
            "frame_prefix_bytes": frames,
            "envelope_cost_cu": env,
            "own_cost_cu": own,
            "block_cost_cu": block,
            "l_own_atoms": _s(l_own),
            "x_txs_cu": _s(x_txs),
            "l_tx_atoms": _s(l_txs),
            "q_atoms": _s(q),
            "coinbase_only_q_atoms": _s(q_own),
            "r_atoms": _s(floor),
            "k_atoms": _s(k),
            "burned_fees_atoms": _s(burned),
            "required_underclaim_atoms": _s(required),
            "coinbase_payout_atoms": _s(payout),
            "coinbase_only_required_underclaim_atoms": _s(required_own),
            "extra_underclaim_atoms": _s(required - required_own),
        },
    }


def build() -> dict:
    all_plans = plans()
    vectors = [price(all_plans[name], *rest) for name, *rest in VECTORS]
    names = [v["name"] for v in vectors]
    assert len(set(names)) == len(names)
    return {
        "schema": SCHEMA,
        "generator": "tools/lotus-v2-reference/vectors/gen_fee_vectors.py",
        "rules": "docs/lotus-v2 consensus.md C14a, C14b, C16, C24, C25; "
                 "decisions/resources-and-parameters.md (P05)",
        "conventions": [
            "Amounts, costs above 2^53, E, work and index terms are decimal strings; "
            "sizes, counts and per-transaction cu are JSON numbers.",
            "Every transaction pays exactly recommended_fee_atoms, so its change value and "
            "signatures differ per scenario. Signatures are BIP340 with zero auxiliary "
            "randomness by secret keys 1, 2, 3 and 4 (big-endian scalars).",
            "Two indices: inputs.byte_fee_index prices the C14b byte fee (the state "
            "COINBASE_MATURITY blocks back) and inputs.cu_index the cu share (the block's own "
            "index, from its parent state, as in C25's L_tx). They differ only in the "
            "scenarios named 'byte I=..., cu I=...'.",
            "base_cost_cu is the cost of the block already selected ahead of the transaction "
            "(P05 wallet policy); 0 unless the name ends in +base=N. block_alone ignores it.",
            "Vectors with no `@` in their name use the scenario I=1,E=E_min.",
        ],
        "profile": {
            "wire_byte_cu": SCHEDULE.wire_byte,
            "tx_knee_shift": PROFILE.tx_knee_shift,
            "ema_shift": PROFILE.ema_shift,
            "ema_min": _s(E_MIN),
            "linear_shift": PROFILE.linear_shift,
            "quad_shift": PROFILE.quad_shift,
            "min_fee_per_kb": PROFILE.min_fee_per_kb,
            "dust_limit": PROFILE.dust_limit,
            "genesis_tail": _s(BASE_TAIL),
            "index_tail": _s(T_G),
            "ref_shift": K_REF,
            "tail_formula_version": m.MOVING_TAIL_FORMULA_VERSION,
            "genesis_work": _s(W_G),
            "boot_shift": PROFILE.boot_shift,
            "chain_id": CHAIN_ID.hex(),
        },
        "formulas": {
            "transaction_cost_cu": "C_tx = L + ((L * L) >> tx_knee_shift)",
            "fee_index": "I = subsidy * genesis_work / (index_tail * parent_work); "
                         "cu_index uses the block's own state, byte_fee_index the state "
                         "COINBASE_MATURITY blocks back",
            "byte_fee_atoms": "v = ceil(min_fee_per_kb * size / 1000); "
                              "N = floor(floor(v^2 * subsidy * genesis_work / parent_work) / index_tail); "
                              "r = isqrt(N); byte_fee = r + (r^2 < N)",
            "cu_share_atoms": "P05 wallet policy: X = ceil(C_tx * max(E, E_min) / 2^linear_shift); "
                              "N = floor(floor(X^2 * subsidy * genesis_work / parent_work) / index_tail); "
                              "linear = r + (r^2 < N), r = isqrt(N); "
                              "cuShare = 2 * linear + 2 * (Q_up(base + C_tx) - Q_floor(base)), cu_index",
            "q_up_floor": "e = max(0, C - E_min); Q_up(C) = max(ceil(C^2 / 2^quad_shift), "
                          "ceil(subsidy * e^2 / E_min^2)); Q_floor the same with floors",
            "two_floor_x_sqrt_i_atoms": "P05's literal form 2 * floor(X * sqrt(I)), "
                                        "X = (C_tx * M) >> linear_shift (monetary.indexed_linear)",
            "token_burn_atoms": "2 * dust_limit * token_outputs (C14a)",
            "recommended_fee_atoms": "max(byte_fee, token_burn + cuShare) (P05 wallet policy)",
            "r_atoms": "R = L_own + L_tx + Q (C25, monetary.required_block_burn)",
            "extra_underclaim_atoms": "U_required(block_alone) - U_required(coinbase only): the "
                                      "subsidy the miner still burns to include this transaction",
        },
        "derived": [
            "invocation_charges_cu: the approved opcode charges of resources bound into a VMProfile "
            "here; the legacy-bridge P2PKH spend is charged one BIP340 check (SIG_BIP340), since "
            "P05 prices no bridge verification.",
            "cu_share and recommended_fee_atoms: P05's wallet fee policy, computed here; the "
            "reference has no wallet-fee function.",
        ],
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
