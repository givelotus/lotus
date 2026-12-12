"""Bounded, pure P05/P06 monetary arithmetic; charges are supplied by a separate verifier.

All amounts are atoms. This module does not parse blocks, resolve UTXOs, compute
primitive costs, select Avalanche winners, or validate a genesis manifest.

There is one rule set, the one mainnet, testnet and regtest run. A network
differs from another only in the values of its `Profile`; regtest's genesis
work is 2 and its target never changes.

Consensus and relay policy are kept apart (owner decision 2026-12-06). The
consensus step `advance` enforces each transaction's token burn and the fee
floor of its block, burns half of the block's fees, caps the coinbase's size
and requires nothing else. The relay fee is policy: a node publishes one rate
per chain tip (`indexed_fee_rate`, atoms per 1,000 cost units) and asks
`relay_fee`, which is never less than the floor.
"""

from dataclasses import dataclass
from math import isqrt

U64 = (1 << 64) - 1
U128 = (1 << 128) - 1
U256 = (1 << 256) - 1
U384 = (1 << 384) - 1
# The tail is paid against a carried average of work (P06 formula version 2).
MOVING_TAIL_FORMULA_VERSION = 2
U288 = (1 << 288) - 1
# C16a: no single amount, and no transaction's per-asset input total or output
# total, may exceed 2^62 atoms. This bounds amounts and per-transaction sums,
# not block totals or supply: nothing caps or clips issuance.
MAX_MONEY = 1 << 62
INT64_MAX = (1 << 63) - 1


def uint(value: int, maximum: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= maximum:
        raise ValueError(f"{name} out of range")
    return value


def checked_sum(values, maximum: int, name: str) -> int:
    result = 0
    for value in values:
        result += uint(value, maximum, name)
        uint(result, maximum, name)
    return result


@dataclass(frozen=True)
class Profile:
    """The values a network gives the one rule set; none is selected here.

    `boot_shift`: each block pays `reserve >> boot_shift` from the bootstrap
    reserve. `dust_limit`: the dust limit at the launch index, in atoms.
    `genesis_tail` and `genesis_work`: the tail subsidy T_g and the per-block
    work W_g of the genesis target. `ref_shift`: k_ref, the tail is paid
    against an average of work carried over 2^k_ref blocks. `index_tail`: the
    tail anchor of the subsidy index.

    Every profile has a moving reference (1 <= ref_shift <= 32) and a positive
    index tail."""

    boot_shift: int
    dust_limit: int
    genesis_tail: int
    genesis_work: int
    ref_shift: int
    index_tail: int

    @property
    def fee_index_tail(self) -> int:
        return self.index_tail

    def __post_init__(self):
        if (isinstance(self.boot_shift, bool) or not isinstance(self.boot_shift, int)
                or self.boot_shift < 0):
            raise ValueError("boot_shift must be a nonnegative integer")
        uint(self.dust_limit, U64, "dust_limit")
        uint(self.genesis_tail, U64, "genesis_tail")
        # W_g < 2^128 keeps the index radicands inside u384.
        uint(self.genesis_work, U128, "genesis_work")
        if self.genesis_work == 0 or self.genesis_tail == 0:
            raise ValueError("invalid tail anchors")
        if (isinstance(self.ref_shift, bool) or not isinstance(self.ref_shift, int)
                or not 1 <= self.ref_shift <= 32):
            raise ValueError("ref_shift must be an integer in 1..32: a profile has a moving reference")
        if uint(self.index_tail, U64, "index_tail") == 0:
            raise ValueError("index_tail must be positive: a profile has an index tail")


@dataclass(frozen=True)
class MonetaryState:
    """The monetary record a block commits, 92 bytes little-endian:
    bootstrap_reserve:u128 | tail_subsidy:u64 | prev_work:u256 |
    ref_work_acc:u288.

    `ref_work_acc` is the carried average of per-block work scaled by
    2^k_ref, and already includes prev_work. The record holds nothing a rule
    does not read."""

    bootstrap_reserve: int
    tail_subsidy: int
    prev_work: int
    ref_work_acc: int

    def __post_init__(self):
        uint(self.bootstrap_reserve, U128, "bootstrap_reserve")
        uint(self.tail_subsidy, U64, "tail_subsidy")
        uint(self.prev_work, U256, "prev_work")
        if self.prev_work == 0:
            raise ValueError("prev_work must be positive")
        if uint(self.ref_work_acc, U288, "ref_work_acc") == 0:
            raise ValueError("ref_work_acc must be positive")

    def to_bytes(self) -> bytes:
        return (self.bootstrap_reserve.to_bytes(16, "little") +
                self.tail_subsidy.to_bytes(8, "little") +
                self.prev_work.to_bytes(32, "little") +
                self.ref_work_acc.to_bytes(36, "little"))

    @classmethod
    def from_bytes(cls, wire: bytes) -> "MonetaryState":
        if not isinstance(wire, bytes) or len(wire) != 92:
            raise ValueError("MonetaryState must be exactly 92 bytes")
        return cls(int.from_bytes(wire[:16], "little"),
                   int.from_bytes(wire[16:24], "little"),
                   int.from_bytes(wire[24:56], "little"),
                   int.from_bytes(wire[56:], "little"))


def initialize_genesis(profile: Profile, *, bootstrap_reserve: int,
                       tail_subsidy: int, genesis_work: int,
                       coinbase_native_value: int = 0) -> MonetaryState:
    """Commit selected initial values without recurrence; zero native genesis
    issuance. The carried average starts at the genesis work."""
    if not isinstance(profile, Profile):
        raise ValueError("explicit profile required")
    uint(coinbase_native_value, U64, "genesis coinbase native value")
    if coinbase_native_value != 0:
        raise ValueError("genesis has zero native issuance")
    state = MonetaryState(bootstrap_reserve, tail_subsidy, genesis_work,
                          genesis_work << profile.ref_shift)
    if state.tail_subsidy != profile.genesis_tail or state.prev_work != profile.genesis_work:
        raise ValueError("genesis anchor mismatch")
    return state


def next_reference(profile: Profile, acc: int, work: int) -> int:
    """Advance the carried average by one block, acc + W - (acc >> k_ref).

    acc is the average scaled by 2^k_ref. With positive work it never falls
    below 2^k_ref, so the reference acc >> k_ref is at least 1."""
    work = uint(work, U256, "work")
    if work == 0:
        raise ValueError("moving reference needs positive work")
    return uint(acc + work - (acc >> profile.ref_shift), U288, "ref_work_acc")


def moving_tail(profile: Profile, work: int, acc: int) -> int:
    """The tail: isqrt(T_g^2 * W_n // A_n), A_n = acc_n >> k_ref, acc_n including W_n.

    A_n >= W_n >> k_ref, so the tail never exceeds about T_g * 2^(k_ref / 2):
    no clip is needed and the result fits u64 for every profile with
    T_g * 2^(k_ref / 2 + 1) <= u64. While the work does not change the
    reference equals it and the tail is T_g."""
    work = uint(work, U256, "work")
    reference = uint(acc, U288, "ref_work_acc") >> profile.ref_shift
    if work == 0 or reference == 0:
        raise ValueError("moving tail needs positive work and reference")
    return isqrt(uint(profile.genesis_tail**2 * work, U384, "tail numerator") // reference)


def state_tail(profile: Profile, state: "MonetaryState") -> int:
    """The tail the block built on `state` pays."""
    return moving_tail(profile, state.prev_work, state.ref_work_acc)


@dataclass(frozen=True)
class FeeIndex:
    """What the index reads from one block's parent state: `subsidy`, the
    block's S = B + T, and `work`, the parent's per-block work."""

    subsidy: int
    work: int

    def __post_init__(self):
        uint(self.subsidy, U64, "index subsidy")
        uint(self.work, U256, "index work")
        if self.work == 0:
            raise ValueError("index work must be positive")


def bootstrap_payment(reserve: int, profile: Profile) -> int:
    return max(1, reserve >> profile.boot_shift) if reserve else 0


def subsidy_index(parent: MonetaryState, profile: Profile) -> FeeIndex:
    """Index of the block built on `parent`: the subsidy it pays and the parent's work."""
    if parent.tail_subsidy != state_tail(profile, parent):
        raise ValueError("parent cached tail mismatch")
    return FeeIndex(uint(bootstrap_payment(parent.bootstrap_reserve, profile)
                         + parent.tail_subsidy, U64, "subsidy"), parent.prev_work)


def money_range(value: int) -> bool:
    """C16a per-amount check, the node's `MoneyRange`: 0 <= value <= 2^62 atoms."""
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_MONEY


def asset_total(total: int, amount: int, what: str) -> int:
    """C16a: add one amount to a transaction's running total for one asset.

    A transaction's input values and its output values, taken separately, each
    total at most `MAX_MONEY` for native XPI and for each token ID. Conservation
    is checked asset by asset by summing, so with each total at most 2^62 every
    sum and every difference in that check fits a signed 64-bit integer and
    cannot overflow or wrap. The output total counts every output of the asset:
    burn outputs and any amount a mint creates are included.

    Totals over more than one transaction (a block's fees, a token's or the
    chain's supply) are not limited; they are held in wider integers."""
    if not money_range(amount):
        raise ValueError(f"{what}: amount above MAX_MONEY")
    total += amount
    if total > MAX_MONEY:
        raise ValueError(f"{what}: transaction total above MAX_MONEY")
    return total


def block_cost(envelope_cost: int, tx_linear_costs: tuple[int, ...], profile: Profile) -> int:
    """The envelope cost plus the cost L(tx) of each transaction. A transaction's
    cost is L(tx) and nothing more: there is no surcharge that grows with its
    size."""
    return checked_sum((uint(envelope_cost, U128, "envelope_cost"),
                        *(uint(v, U64, "linear_cost") for v in tx_linear_costs)),
                       U128, "block_cost")


def token_output_burn(dust_limit: int, token_outputs: int) -> int:
    """C14a: what a transaction burns for the token outputs it creates in a
    block whose dust limit is `dust_limit`: twice the dust limit for each."""
    return uint(2 * uint(dust_limit, U64, "dust limit")
                * uint(token_outputs, U64, "token_outputs"), U128, "token burn")


@dataclass(frozen=True)
class OrdinaryTx:
    native_inputs: int
    native_outputs: int  # includes native IS_BURN outputs
    serialized_bytes: int
    token_outputs: int  # includes token IS_BURN outputs
    explicit_native_burn: int  # subset of native_outputs
    # L(tx) in cost units: 2 for each byte plus the static script charge.
    # What the fee floor is charged on.
    cost: int = 0

    def accounting(self, dust_limit: int) -> tuple[int, int]:
        """Return (fee, token burn) of the transaction in a block whose dust
        limit is `dust_limit` (`indexed_dust_limit` of its parent's state).

        The token burn is twice the dust limit for each token output (C14a),
        and the fee must cover it. The fee floor on the transaction's cost
        depends on the whole block and is checked by `advance`."""
        incoming = uint(self.native_inputs, U128, "native_inputs")
        outgoing = uint(self.native_outputs, U128, "native_outputs")
        burned = uint(self.explicit_native_burn, U128, "explicit_native_burn")
        if outgoing > incoming or burned > outgoing:
            raise ValueError("native conservation or explicit burn invalid")
        fee = incoming - outgoing
        uint(self.serialized_bytes, U64, "serialized size")
        tokens = uint(self.token_outputs, 65535, "token_outputs")
        token_burn = token_output_burn(dust_limit, tokens)
        if fee < token_burn:
            raise ValueError("ordinary fee below the token burn")
        return fee, token_burn


# The index. Three amounts follow it: the relay fee rate, the rent a coin pays
# for each block it stays in the set, and the dust limit. Each is a constant,
# set at launch, times one factor read from the parent block's committed
# monetary state:
#
#     factor = sqrt( (S / S_ref) * (R / W) )
#
# S is the subsidy the next block pays and W the parent's own work
# (`subsidy_index`). R is the reference work, the average of per-block work
# carried over 2^k_ref blocks (`ref_work_acc >> k_ref`): the same reference the
# tail subsidy is paid against, T = T_g * sqrt(W / R). S_ref is
# `index_reference_subsidy`. S / W is XPI issued per unit of work. The chain
# cannot know the energy of a unit of work, so it measures against its own
# recent past: S_ref / R is what the same ratio would be at the launch subsidy
# and the average work. At genesis S = S_ref and R = W, so the factor is 1 and
# every indexed amount is its launch constant. Because R follows W, a lasting
# change in work per block moves the factor only until the average catches up.
# Every input is the profile or the parent's state, so rent and the dust limit
# can be consensus rules.

# The bootstrap reserve every launch network starts with: 42 trillion XPI.
LAUNCH_BOOTSTRAP_RESERVE = 42_000_000_000_000 * 10**6
# Rent at factor 1: atoms one output pays for each block of lifetime.
RENT_ATOMS_PER_BLOCK = 1
# Rent is carried in atoms times 2^INDEXED_RENT_SHIFT, so it keeps 32 bits
# below one atom and does not round to zero as the index falls.
INDEXED_RENT_SHIFT = 32


def index_reference_subsidy(profile: Profile) -> int:
    """S_ref: the subsidy of a launch network's first block, the first
    bootstrap payment plus the genesis tail. 12,413,580.322265 XPI on the
    launch profiles."""
    if not isinstance(profile, Profile):
        raise ValueError("explicit profile required")
    return uint(bootstrap_payment(LAUNCH_BOOTSTRAP_RESERVE, profile) + profile.genesis_tail,
                U64, "reference subsidy")


def indexed_amount(profile: Profile, parent: MonetaryState, amount: int, *, up: bool) -> int:
    """`amount` times the factor, as one exact integer expression:

        N      = floor(floor(amount^2 * S * R / W) / S_ref)
        result = isqrt(N), or with `up` the least integer whose square is >= N

    `amount` carries whatever fixed-point scale the caller wants in the
    result, and is at most 2^128. The only place the index is computed."""
    reference_subsidy = index_reference_subsidy(profile)
    if not isinstance(parent, MonetaryState):
        raise ValueError("parent monetary state required")
    amount = uint(amount, U128, "indexed amount")
    index = subsidy_index(parent, profile)
    reference = parent.ref_work_acc >> profile.ref_shift
    if reference == 0:
        raise ValueError("zero reference work")
    radicand = amount * amount * index.subsidy * reference // index.work // reference_subsidy
    root = isqrt(radicand)
    return root + (up and root * root < radicand)


def indexed_dust_limit(profile: Profile, parent: MonetaryState) -> int:
    """The dust limit, in atoms, of the block built on `parent`: the least a
    spendable native output of that block may hold, and half of what a
    transaction in it burns for each token output.
    max(1, indexed_amount(DUST_LIMIT, up)); 10,000 at launch."""
    return max(1, uint(indexed_amount(profile, parent, profile.dust_limit, up=True),
                       U64, "indexed dust limit"))


def indexed_rent_per_block(profile: Profile, parent: MonetaryState) -> int:
    """What one output created in the block built on `parent` pays for each
    block of lifetime, in atoms times 2^INDEXED_RENT_SHIFT, rounded up and
    never zero. 2^32 (1 atom per block) at launch."""
    return max(1, indexed_amount(profile, parent,
                                 RENT_ATOMS_PER_BLOCK << INDEXED_RENT_SHIFT, up=True))


def indexed_rent_lifetime(atoms: int, rent_per_block: int) -> int:
    """Blocks of lifetime `atoms` buy one output at that rent, rounded down."""
    if atoms < 0 or rent_per_block <= 0:
        raise ValueError("rent lifetime range")
    return (atoms << INDEXED_RENT_SHIFT) // rent_per_block


# A node that submits a transaction for a caller who names no maximum accepts
# a fee up to this many times `relay_fee` and refuses a larger one.
BROADCAST_FEE_CAP_MULTIPLE = 100


# ---- The fee floor (consensus) and the relay fee built on it ----------------

FEE_FLOOR_EXPONENT = 10
# The base rate of the floor at the launch index, in atoms per 1,000 cost
# units: 0.0037 XPI. It follows the index like the dust limit and rent.
FEE_FLOOR_BASE_PER_KCU = 3_700
# What a node asks before it relays, as a multiple of the floor.
RELAY_FLOOR_MULTIPLE = 4
# Consensus. The largest coinbase transaction, in serialized bytes. A coinbase
# pays no fee and its bytes are not part of the block's cost.
MAX_COINBASE_BYTES = 10_000


def fee_floor_base_rate(profile: Profile, parent: MonetaryState) -> int:
    """max(1, indexed_amount(parent, FEE_FLOOR_BASE_PER_KCU, up)), in atoms
    per 1,000 cost units."""
    return max(1, uint(indexed_amount(profile, parent, FEE_FLOOR_BASE_PER_KCU, up=True),
                       U64, "fee floor base rate"))


# The block transitions of this package run without a chain of headers, so
# they have no window of declared sizes: they use the least limit the block
# size rule gives (block_size.BlockSizeParams.floor).
STANDALONE_BLOCK_SIZE_LIMIT = 32_000_000


@dataclass(frozen=True)
class FeeFloor:
    """The fee floor of one block as the exact ratio M / D, in atoms per cost
    unit. A transaction of cost c owes ceil(c * M / D) beyond its token burn."""
    numerator: int
    denominator: int

    def fee(self, cost: int) -> int:
        return -(-uint(cost, U64, "transaction cost") * self.numerator // self.denominator)

    def meets(self, cost: int, fee: int) -> bool:
        return fee * self.denominator >= uint(cost, U64, "transaction cost") * self.numerator

    @property
    def rate_per_kcu(self) -> int:
        """ceil(1000 * M / D): atoms per 1,000 cost units, rounded up."""
        return -(-1000 * self.numerator // self.denominator)


def fee_floor(profile: Profile, parent: MonetaryState, block_size_limit: int,
              block_cost: int) -> FeeFloor:
    """Consensus. The fee floor of the block built on `parent` whose size
    limit is `block_size_limit` bytes and whose cost is `block_cost`:

        K       = 2 * block_size_limit         capacity, in cost units
        C       = block_cost: the sum of L(tx) over the block's transactions
                  other than the coinbase (header, coinbase and framing are
                  not counted)
        rate    = base + (2 * S / K) * (C / K)^9       atoms per cost unit

    with S the subsidy the block pays and base `fee_floor_base_rate`. As
    integers, with base in atoms per 1,000 cost units:

        M = base * K^10 + 2000 * S * C^9
        D = 1000 * K^10

    The rate is M / D exactly; nothing is rounded until a transaction's fee
    is, upward. M does not decrease as C grows and D does not depend on C, so
    adding a transaction never lowers what any transaction of the block owes.
    Summed over the block the floor is base * C + 2 * S * (C / K)^10. C may
    exceed K when scripts are costly; the same expression holds."""
    limit = uint(block_size_limit, U64, "block size limit")
    if limit == 0:
        raise ValueError("zero block size limit")
    cost = uint(block_cost, U128, "block cost")
    base = fee_floor_base_rate(profile, parent)
    subsidy = subsidy_index(parent, profile).subsidy
    capacity = 2 * limit
    return FeeFloor(base * capacity ** FEE_FLOOR_EXPONENT
                    + 2000 * subsidy * cost ** (FEE_FLOOR_EXPONENT - 1),
                    1000 * capacity ** FEE_FLOOR_EXPONENT)


def indexed_fee_rate(profile: Profile, tip: MonetaryState, block_size_limit: int,
                     recent_block_cost: int) -> int:
    """Relay fee rate, in atoms per 1,000 cost units, for a transaction
    entering the block built on `tip`: RELAY_FLOOR_MULTIPLE times the fee
    floor's rate at the size limit of that block and at `recent_block_cost`,

        rate = max(1, floor(RELAY_FLOOR_MULTIPLE * 1000 * M / D))

    with M / D the floor of `fee_floor`. `recent_block_cost` is the node's
    measure of how full recent blocks were, as a block cost: twice the mean
    declared size of the last 8 blocks ending at the tip, blocks before the
    genesis block counting as empty. On a quiet chain at the launch index the
    rate is 14,800. Relay policy, so it is rounded down; the floor it is a
    multiple of is `relay_floor_rate`, rounded up."""
    floor = fee_floor(profile, tip, block_size_limit, recent_block_cost)
    return max(1, uint(RELAY_FLOOR_MULTIPLE * 1000 * floor.numerator // floor.denominator,
                       U64, "indexed fee rate"))


def relay_floor_rate(profile: Profile, tip: MonetaryState, block_size_limit: int,
                     recent_block_cost: int) -> int:
    """The fee floor's rate at the same block size limit and recent block
    cost as `indexed_fee_rate`, in atoms per 1,000 cost units, rounded up:
    `fee_floor(...).rate_per_kcu`. 3,700 at the launch index when recent
    blocks were empty, 3,701 when they held anything."""
    return uint(fee_floor(profile, tip, block_size_limit, recent_block_cost).rate_per_kcu,
                U64, "relay floor rate")


def relay_floor_fee(transaction_cost: int, floor_rate: int) -> int:
    """ceil(C_tx * floor_rate / 1000): the least a transaction owes for its
    cost before a node relays it, whatever discount it earns. `floor_rate` is
    `relay_floor_rate`, so this is at least what the fee floor asks of the
    transaction in a block as full as recent blocks were."""
    cost = uint(transaction_cost, U64, "transaction cost")
    floor_rate = uint(floor_rate, U64, "relay floor rate")
    if floor_rate == 0:
        raise ValueError("the relay floor rate is at least 1")
    return -(-cost * floor_rate // 1000)


def coins_removed(coins_spent: int, coins_created: int) -> int:
    """How many more coins a transaction takes out of the coin set than it
    puts in, zero if it puts in as many or more. `coins_spent` counts the
    inputs that spend a coin (a coinbase input and a mint input spend none);
    `coins_created` counts the outputs that become coins, native and token:
    every output but a burn output."""
    return max(0, uint(coins_spent, U64, "coins_spent") - uint(coins_created, U64, "coins_created"))


def relay_fee(transaction_cost: int, rate: int, floor_rate: int, token_burn: int,
              coins_removed: int, dust_limit: int) -> int:
    """The fee a node asks before it accepts or relays a transaction:

        fee = token_burn
              + max(relay_floor_fee(C_tx, floor_rate),
                    ceil(C_tx * rate / 1000) - dust_limit * coins_removed)

    `transaction_cost` is C_tx, `rate` the node's published `indexed_fee_rate`
    and `floor_rate` its published `relay_floor_rate`. `token_burn` is
    `token_output_burn` for the block the transaction is to enter, a consensus
    amount that is not discounted. `coins_removed` is the count
    `coins_removed()` gives: each coin the transaction removes from the set
    takes `dust_limit` off what it owes for its cost, down to the floor and no
    further. `dust_limit` is `indexed_dust_limit` of the tip the rate was read
    from. This is relay policy. What a block requires of the transaction is
    its token burn and the fee floor of that block (`advance`)."""
    floor = relay_floor_fee(transaction_cost, floor_rate)
    cost = uint(transaction_cost, U64, "transaction cost")
    rate = uint(rate, U64, "indexed fee rate")
    if rate == 0:
        raise ValueError("the indexed fee rate is at least 1")
    discount = uint(dust_limit, U64, "dust limit") * uint(coins_removed, U64, "coins_removed")
    return uint(token_burn, U128, "token burn") + max(floor, -(-cost * rate // 1000) - discount)


def coinbase_entitlement(subsidy: int, fees: int, token_burn: int) -> int:
    """What a block's coinbase may claim: subsidy + floor((fees - token burn) / 2).

    `fees` is the sum over the block's transactions of native inputs less
    native outputs, burn outputs counted among the outputs, so burned value is
    not a fee. `token_burn` is the sum of their C14a token burns. The half of
    the remainder that the coinbase does not get is burned, the odd atom with
    it. Nothing else enters the claim: not the coins the block spends, expired
    or not, and not the coinbase's size. The one definition (the node's
    `CoinbaseEntitlement`): the block rule, a template's claim and the
    coinbase split all start from it."""
    subsidy = uint(subsidy, U64, "subsidy")
    fees = uint(fees, U128, "total fees")
    token_burn = uint(token_burn, U128, "token burn")
    if fees < token_burn:
        raise ValueError("fees below the token burn")
    return subsidy + (fees - token_burn) // 2


@dataclass(frozen=True)
class Transition:
    state: MonetaryState
    bootstrap_issued: int
    subsidy: int
    total_fees: int
    token_burn: int
    burned_fees: int
    required_underclaim: int  # always 0: no burn follows a block's cost
    actual_underclaim: int
    spendable_supply_delta: int


def advance(profile: Profile, parent: MonetaryState, *, work: int,
            transactions: tuple[OrdinaryTx, ...], coinbase_native_outputs: int,
            coinbase_native_burn: int, coinbase_bytes: int, tx_frame_prefix_bytes: int,
            account_block_cost: int, enforce_block_cost: int,
            block_size_limit: int = 0) -> Transition:
    """One non-genesis issuance step. Caller supplies independently checked costs/bytes.

    Every transaction pays, beyond its token burn, at least the block's fee
    floor for its cost (`fee_floor` at `block_size_limit` and the sum of the
    transactions' `cost`); half of the fees after the token burns burn
    (`coinbase_entitlement`); the coinbase is at most MAX_COINBASE_BYTES; and
    the coinbase claims at most its entitlement. Nothing else is owed:
    `required_underclaim` is always 0. A block with no transaction but its
    coinbase owes nothing. `block_size_limit` has no usable default: a block
    with transactions is refused without it.

    `account_block_cost`, `enforce_block_cost` and `tx_frame_prefix_bytes`
    are range-checked and enter no rule: the state keeps no average of block
    cost and no charge follows a block's cost or its framing.

    Nothing happens to a coin at its expiry height, so nothing about expiry
    enters this step: an expired coin stays in the set until a transaction
    spends it (an expired-spend input, `block.EXPIRED_SPEND`), and its value
    enters that transaction like any input's.
    """
    if not isinstance(profile, Profile) or not isinstance(parent, MonetaryState):
        raise ValueError("explicit profile and parent state required")
    work = uint(work, U256, "work")
    if work == 0:
        raise ValueError("work must be positive")
    account = uint(account_block_cost, U128, "account_block_cost")
    enforce = uint(enforce_block_cost, U128, "enforce_block_cost")
    paid_tail = state_tail(profile, parent)
    if parent.tail_subsidy != paid_tail:
        raise ValueError("parent cached tail mismatch")
    if enforce < account:
        raise ValueError("enforcement charge below accounting charge")
    # The block's dust limit, the unit of its token burns.
    dust_limit = indexed_dust_limit(profile, parent)
    fees_and_tokens = tuple(tx.accounting(dust_limit) for tx in transactions)
    if transactions:
        floor = fee_floor(profile, parent, block_size_limit,
                          sum(uint(tx.cost, U64, "transaction cost") for tx in transactions))
        for tx, (fee, burn) in zip(transactions, fees_and_tokens):
            if not floor.meets(tx.cost, fee - burn):
                raise ValueError("transaction fee below the floor")
    if coinbase_bytes > MAX_COINBASE_BYTES:
        raise ValueError("coinbase size")
    fees = checked_sum((pair[0] for pair in fees_and_tokens), U128, "total fees")
    token_burn = checked_sum((pair[1] for pair in fees_and_tokens), U128, "token burn")
    remaining = fees - token_burn
    burned_fees = remaining - remaining // 2
    bootstrap = bootstrap_payment(parent.bootstrap_reserve, profile)
    reserve = parent.bootstrap_reserve - bootstrap
    subsidy = uint(bootstrap + paid_tail, U64, "subsidy")
    entitlement = uint(coinbase_entitlement(subsidy, fees, token_burn), U128,
                       "coinbase entitlement")
    checked_sum((coinbase_bytes, 138, tx_frame_prefix_bytes), U64, "block bytes")
    payout = uint(coinbase_native_outputs, U128, "coinbase outputs")
    coinbase_burn = uint(coinbase_native_burn, U128, "coinbase native burn")
    if coinbase_burn > payout:
        raise ValueError("coinbase native burn exceeds its output sum")
    if payout > entitlement:
        raise ValueError("coinbase overclaims")
    underclaim = entitlement - payout
    acc = next_reference(profile, parent.ref_work_acc, work)
    tail_subsidy = moving_tail(profile, work, acc)
    if tail_subsidy > U64:
        raise ValueError("next tail exceeds u64")
    explicit = checked_sum((coinbase_burn, *(tx.explicit_native_burn for tx in transactions)),
                           U128, "explicit burn")
    # Signed mathematical supply delta, not serialized state.
    delta = subsidy - token_burn - burned_fees - underclaim - explicit
    return Transition(MonetaryState(reserve, tail_subsidy, work, acc), bootstrap, subsidy,
                      fees, token_burn, burned_fees, 0, underclaim, delta)
