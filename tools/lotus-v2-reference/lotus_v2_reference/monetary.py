"""Bounded, pure P05/P06 monetary arithmetic; charges are supplied by a separate verifier.

All amounts are atoms. This module does not parse blocks, resolve UTXOs, compute
primitive costs, select Avalanche winners, or validate a genesis manifest.

Consensus and relay policy are kept apart (owner decision 2026-12-06). On a
profile with an index tail (the launch profiles) the consensus step `advance`
burns half of a block's fees and enforces each transaction's token burn, and
nothing else about fees: no byte-fee floor, no block burn floor, no required
underclaim. The relay fee is policy: a node publishes one rate per chain tip
(`indexed_fee_rate`, atoms per 1,000 cost units) and asks
`relay_fee = token burn + ceil(C_tx * rate / 1000)`. A profile without an
index tail (the development profile) is frozen with its earlier byte charge
and burn floor (`indexed_byte_fee`, `required_block_burn`).
"""

from dataclasses import dataclass
from math import isqrt

U64 = (1 << 64) - 1
U128 = (1 << 128) - 1
U256 = (1 << 256) - 1
U384 = (1 << 384) - 1
ABSOLUTE_TAIL_FORMULA_VERSION = 1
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
    """Explicit illustrative or launch profile; no constants are selected here."""

    boot_shift: int
    # The four constants of the development profile's block burn floor and of
    # the average of block cost it reads. A profile with an index tail has no
    # such floor and no such average: it leaves all four zero.
    ema_shift: int
    ema_min: int
    linear_shift: int
    quad_shift: int
    dust_limit: int
    min_fee_per_kb: int
    genesis_tail: int
    genesis_work: int
    # Formula version 2 (P06): ref_shift = k_ref > 0 pays the tail against a carried average of
    # work over 2^k_ref blocks. 0 is version 1, the fixed reference W_g.
    ref_shift: int = 0
    # Tail anchor of the P05 subsidy index; None means genesis_tail (version 1).
    index_tail: int | None = None

    @property
    def fee_index_tail(self) -> int:
        return self.genesis_tail if self.index_tail is None else self.index_tail

    def __post_init__(self):
        for name in ("boot_shift", "ema_shift",
                     "linear_shift", "quad_shift"):
            shift = getattr(self, name)
            if isinstance(shift, bool) or not isinstance(shift, int) or shift < 0:
                raise ValueError(f"{name} must be a nonnegative integer")
        for name in ("ema_min", "dust_limit", "min_fee_per_kb"):
            uint(getattr(self, name), U64, name)
        uint(self.genesis_tail, U64, "genesis_tail")
        if isinstance(self.ref_shift, bool) or not isinstance(self.ref_shift, int) or not 0 <= self.ref_shift <= 32:
            raise ValueError("ref_shift must be an integer in 0..32")
        if self.index_tail is not None and uint(self.index_tail, U64, "index_tail") == 0:
            raise ValueError("index_tail must be positive")
        # W_g < 2^128 keeps the P05 fee-index radicands inside u384.
        uint(self.genesis_work, U128, "genesis_work")
        if self.genesis_work == 0 or self.genesis_tail == 0:
            raise ValueError("invalid absolute tail anchors")
        if self.ref_shift and self.index_tail is None:
            raise ValueError("a moving-reference profile has an index tail")
        if self.index_tail is None:
            if self.ema_min == 0:
                raise ValueError("E_min must be positive")
        elif self.ref_shift and (self.ema_shift or self.ema_min or self.linear_shift
                                 or self.quad_shift):
            raise ValueError("a launch profile has no burn floor constants")
        if self.min_fee_per_kb != 1000:
            raise ValueError("invalid P05 byte-fee constant")


@dataclass(frozen=True)
class MonetaryState:
    """The core monetary record. Two layouts:

    version 1 (56 bytes; the development profile): reserve:u64, tail:u64,
    prev_work:u256, ema:u64. `ref_work_acc` is None.
    version 2 (92 bytes; the launch profiles): reserve:u128, tail:u64,
    prev_work:u256, ref_work_acc:u288. `ref_work_acc` is the carried average
    of per-block work scaled by 2^k_ref, and already includes prev_work. It
    holds no average of block cost, which no launch rule reads:
    `ema_block_cost` is 0 there and is not part of the record."""

    bootstrap_reserve: int
    tail_subsidy: int
    prev_work: int
    ema_block_cost: int
    ref_work_acc: int | None = None

    def __post_init__(self):
        uint(self.bootstrap_reserve, U64 if self.ref_work_acc is None else U128, "bootstrap_reserve")
        for name in ("tail_subsidy", "ema_block_cost"):
            uint(getattr(self, name), U64, name)
        uint(self.prev_work, U256, "prev_work")
        if self.prev_work == 0:
            raise ValueError("prev_work must be positive")
        if self.ref_work_acc is not None and uint(self.ref_work_acc, U288, "ref_work_acc") == 0:
            raise ValueError("ref_work_acc must be positive")
        if self.ref_work_acc is not None and self.ema_block_cost != 0:
            raise ValueError("the 92-byte record holds no average of block cost")

    def to_bytes(self) -> bytes:
        if self.ref_work_acc is None:
            return (self.bootstrap_reserve.to_bytes(8, "little") +
                    self.tail_subsidy.to_bytes(8, "little") +
                    self.prev_work.to_bytes(32, "little") +
                    self.ema_block_cost.to_bytes(8, "little"))
        return (self.bootstrap_reserve.to_bytes(16, "little") +
                self.tail_subsidy.to_bytes(8, "little") +
                self.prev_work.to_bytes(32, "little") +
                self.ref_work_acc.to_bytes(36, "little"))

    @classmethod
    def from_bytes(cls, wire: bytes) -> "MonetaryState":
        if isinstance(wire, bytes) and len(wire) == 92:
            return cls(int.from_bytes(wire[:16], "little"),
                       int.from_bytes(wire[16:24], "little"),
                       int.from_bytes(wire[24:56], "little"),
                       0,
                       int.from_bytes(wire[56:], "little"))
        if not isinstance(wire, bytes) or len(wire) != 56:
            raise ValueError("MonetaryState must be exactly 56 or 92 bytes")
        return cls(int.from_bytes(wire[:8], "little"),
                   int.from_bytes(wire[8:16], "little"),
                   int.from_bytes(wire[16:48], "little"),
                   int.from_bytes(wire[48:], "little"))


def initialize_genesis(profile: Profile, *, bootstrap_reserve: int,
                       tail_subsidy: int, genesis_work: int,
                       ema_block_cost: int, coinbase_native_value: int = 0) -> MonetaryState:
    """Commit selected initial values without recurrence; zero native genesis issuance."""
    if not isinstance(profile, Profile):
        raise ValueError("explicit profile required")
    uint(coinbase_native_value, U64, "genesis coinbase native value")
    if coinbase_native_value != 0:
        raise ValueError("genesis has zero native issuance")
    acc = genesis_work << profile.ref_shift if profile.ref_shift else None
    state = MonetaryState(bootstrap_reserve, tail_subsidy, genesis_work, ema_block_cost, acc)
    if state.tail_subsidy != profile.genesis_tail or state.prev_work != profile.genesis_work:
        raise ValueError("genesis anchor mismatch")
    return state


def absolute_tail(profile: Profile, work: int) -> int:
    """Version 1: exact genesis-anchored square root, isqrt(T_g^2 * work // W_g).

    There is no floor and no ceiling (P06; T_min and T_max were removed on
    2026-11-18). The exact value is returned even when it exceeds u64: what
    happens to a tail that does not fit `tail_subsidy:u64` is an open item in
    the spec (constants audit X16), so `MonetaryState` and `advance` refuse
    it rather than choose an encoding."""
    work = uint(work, U256, "work")
    if work == 0:
        raise ValueError("work must be positive")
    numerator = uint(profile.genesis_tail**2 * work, U384, "tail numerator")
    return isqrt(numerator // profile.genesis_work)


def next_reference(profile: Profile, acc: int, work: int) -> int:
    """Version 2: advance the carried average by one block, acc + W - (acc >> k_ref).

    acc is the average scaled by 2^k_ref. With positive work it never falls
    below 2^k_ref, so the reference acc >> k_ref is at least 1."""
    work = uint(work, U256, "work")
    if work == 0 or profile.ref_shift == 0:
        raise ValueError("moving reference needs positive work and ref_shift")
    return uint(acc + work - (acc >> profile.ref_shift), U288, "ref_work_acc")


def moving_tail(profile: Profile, work: int, acc: int) -> int:
    """Version 2: isqrt(T_g^2 * W_n // A_n), A_n = acc_n >> k_ref, acc_n including W_n.

    A_n >= W_n >> k_ref, so the tail never exceeds about T_g * 2^(k_ref / 2):
    no clip is needed and the result fits u64 for every profile this module accepts
    with T_g * 2^(k_ref / 2 + 1) <= u64."""
    work = uint(work, U256, "work")
    reference = uint(acc, U288, "ref_work_acc") >> profile.ref_shift
    if work == 0 or reference == 0 or profile.ref_shift == 0:
        raise ValueError("moving tail needs positive work, reference and ref_shift")
    return isqrt(uint(profile.genesis_tail**2 * work, U384, "tail numerator") // reference)


def state_tail(profile: Profile, state: "MonetaryState") -> int:
    """The tail the block built on `state` pays, under the profile's formula version."""
    if profile.ref_shift:
        if state.ref_work_acc is None:
            raise ValueError("moving-reference profile needs ref_work_acc")
        return moving_tail(profile, state.prev_work, state.ref_work_acc)
    if state.ref_work_acc is not None:
        raise ValueError("fixed-reference profile has no ref_work_acc")
    return absolute_tail(profile, state.prev_work)


@dataclass(frozen=True)
class FeeIndex:
    """P05 subsidy index of one block: I_sub = subsidy * A / (T_idx * work).

    `subsidy` is the block's S = B + T and `work` its parent's per-block work.
    That form belongs to the frozen development rule below, where A is the
    profile's genesis work. The launch networks use `indexed_amount`.
    """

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


def fee_index_ancestor_height(height: int, coinbase_maturity: int) -> int:
    """Height of the MonetaryState that prices block `height`'s byte fees
    (frozen development rule; the relay fee rate reads the tip alone).

    Block h reads the index of block max(1, h - COINBASE_MATURITY), which is
    computed from the state committed one block earlier. Any reorg shallower
    than the maturity sees the same index on both branches."""
    uint(height, U64, "height")
    uint(coinbase_maturity, U64, "coinbase maturity")
    if height == 0:
        raise ValueError("genesis has no ordinary transactions")
    return max(0, height - coinbase_maturity - 1)


def _index_radicand(value: int, index: FeeIndex, profile: Profile) -> int:
    # floor(floor(value^2 * S * W_g / W) / T_g) = floor(value^2 * I_sub), u384.
    numerator = uint(value * value * index.subsidy * profile.genesis_work, U384,
                     "index numerator")
    return numerator // index.work // profile.fee_index_tail


def indexed_linear(value: int, index: FeeIndex, profile: Profile) -> int:
    """floor(value * sqrt(I_sub)), exactly."""
    return isqrt(_index_radicand(value, index, profile))


def indexed_byte_fee(size: int, index: FeeIndex, profile: Profile) -> int:
    """The indexed byte fee: the ceiling square root of floor(v^2 * I_sub).

    A rule of the frozen development profile only, which enforces it in a
    block. No launch profile asks it, in a block or at relay: the relay fee
    there is `relay_fee` at `indexed_fee_rate`."""
    radicand = _index_radicand(byte_fee(size, profile), index, profile)
    root = isqrt(radicand)
    return uint(root + (root * root < radicand), U64, "byte fee")


def concentration(cost: int, subsidy: int, profile: Profile) -> int:
    """Q = max(C^2 >> S_quad, floor(S * (C - E_min)_+^2 / E_min^2)).

    Not a rule of any profile with an index tail: the block burn floor was
    dropped there on 2026-12-06. Kept for the frozen development profile's
    floor (`required_block_burn`) and for the studies of the retired rule."""
    excess = max(0, cost - profile.ema_min)
    return max((cost * cost) >> profile.quad_shift,
               subsidy * excess * excess // (profile.ema_min * profile.ema_min))


def money_range(value: int) -> bool:
    """C16a per-amount check, the V2 `MoneyRange`: 0 <= value <= 2^62 atoms."""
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


def required_block_burn(own_cost: int, cost: int, ema: int, index: FeeIndex,
                        profile: Profile) -> int:
    """The retired block burn floor R = L_tx + Q; development profile only.

    `advance` applies it only on a profile without an index tail (the frozen
    development profile). On the launch profiles no block owes a burn that
    follows its cost (owner decision 2026-12-06): the floor could exceed what
    a block's coinbase was entitled to, so a set of transactions that had each
    paid the relay fee could leave no valid block. The function still
    evaluates the retired formula for an indexed profile, for the studies
    that model it; nothing in consensus calls it there.

    `own_cost` is the coinbase's C_tx, which carried no linear charge under
    the retired launch rule. A cost of 2^64 cu or more is refused before the
    u384 square root."""
    cost = uint(cost, U128, "block_cost")
    own_cost = uint(own_cost, U128, "own_cost")
    ema = uint(ema, U64, "ema_block_cost")
    if own_cost > cost:
        raise ValueError("own cost exceeds block cost")
    if cost > U64:
        raise ValueError("block cost of 2^64 cu or more cannot be paid")
    price = max(ema, profile.ema_min)
    txs = indexed_linear(((cost - own_cost) * price) >> profile.linear_shift, index, profile)
    # A profile that names no index_tail (the development profile) is frozen
    # with its original rule, which also bills the coinbase and envelope
    # linearly.
    own = 0 if profile.index_tail else (own_cost * price) >> profile.linear_shift
    return own + txs + concentration(cost, index.subsidy, profile)


def byte_fee(size: int, profile: Profile) -> int:
    size = uint(size, U64, "serialized size")
    return uint((size * profile.min_fee_per_kb + 999) // 1000, U64, "byte fee")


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

    def accounting(self, profile: Profile, fee_index: FeeIndex | None = None,
                   dust_limit: int | None = None) -> tuple[int, int]:
        """Return (fee, token burn) of the transaction in a block.

        `dust_limit` is the block's dust limit (`indexed_dust_limit` of its
        parent's state); left out, it is the profile's constant, which is
        what a profile without an index tail always uses. The token burn is
        twice it for each token output.

        On a profile with an index tail this checks the C14a token burn; the
        fee floor on the transaction's cost depends on the whole block and is
        checked by `advance`. `fee_index` is ignored there. The development
        profile also requires its byte fee, priced
        by `fee_index`."""
        incoming = uint(self.native_inputs, U128, "native_inputs")
        outgoing = uint(self.native_outputs, U128, "native_outputs")
        burned = uint(self.explicit_native_burn, U128, "explicit_native_burn")
        if outgoing > incoming or burned > outgoing:
            raise ValueError("native conservation or explicit burn invalid")
        fee = incoming - outgoing
        uint(self.serialized_bytes, U64, "serialized size")
        tokens = uint(self.token_outputs, 65535, "token_outputs")
        if dust_limit is None:
            dust_limit = profile.dust_limit
        token_burn = token_output_burn(dust_limit, tokens)
        if profile.index_tail:
            byte_floor = 0
        else:
            if not isinstance(fee_index, FeeIndex):
                raise ValueError("the development profile needs a fee index")
            byte_floor = indexed_byte_fee(self.serialized_bytes, fee_index, profile)
        if fee < byte_floor or fee < token_burn:
            raise ValueError("ordinary fee below independent floor")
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
    if not isinstance(profile, Profile) or not profile.index_tail:
        raise ValueError("the index needs a profile with an index tail")
    return uint(bootstrap_payment(LAUNCH_BOOTSTRAP_RESERVE, profile) + profile.genesis_tail,
                U64, "reference subsidy")


def indexed_amount(profile: Profile, parent: MonetaryState, amount: int, *, up: bool) -> int:
    """`amount` times the factor, as one exact integer expression:

        N      = floor(floor(amount^2 * S * R / W) / S_ref)
        result = isqrt(N), or with `up` the least integer whose square is >= N

    `amount` carries whatever fixed-point scale the caller wants in the
    result, and is at most 2^128. The only place the index is computed."""
    reference_subsidy = index_reference_subsidy(profile)
    if not profile.ref_shift:
        raise ValueError("the index needs a moving reference")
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
    max(1, indexed_amount(DUST_LIMIT, up)); 10,000 at launch. A profile with
    no index (no index tail, or no moving reference) has the one constant."""
    if not isinstance(profile, Profile):
        raise ValueError("explicit profile required")
    if not profile.index_tail or not profile.ref_shift:
        return profile.dust_limit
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
    per 1,000 cost units. A profile without a moving reference to measure the
    index against has the constant."""
    if not isinstance(profile, Profile) or not profile.index_tail:
        raise ValueError("the fee floor needs a profile with an index tail")
    if not profile.ref_shift:
        return FEE_FLOOR_BASE_PER_KCU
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
    required_underclaim: int  # 0 on a profile with an index tail
    actual_underclaim: int
    spendable_supply_delta: int


def advance(profile: Profile, parent: MonetaryState, *, work: int,
            transactions: tuple[OrdinaryTx, ...], coinbase_native_outputs: int,
            coinbase_native_burn: int, coinbase_bytes: int, tx_frame_prefix_bytes: int,
            account_block_cost: int, enforce_block_cost: int, enforce_own_cost: int = 0,
            fee_index: FeeIndex | None = None, block_size_limit: int = 0) -> Transition:
    """One non-genesis issuance step. Caller supplies independently checked costs/bytes.

    On a profile with an index tail (the launch profiles) every transaction
    pays, beyond its token burn, at least the block's fee floor for its cost
    (`fee_floor` at `block_size_limit` and the sum of the transactions'
    `cost`); half of the fees after the token burns burn
    (`coinbase_entitlement`); the coinbase is at most MAX_COINBASE_BYTES; and
    `required_underclaim` is 0. A block with no transaction but its coinbase
    owes nothing. `block_size_limit` has no usable default: a block with
    transactions is refused without it. `account_block_cost` still updates
    the EMA and `enforce_block_cost` is only range-checked.
    `enforce_own_cost` and `fee_index` are accepted for older callers and
    ignored.

    A profile without an index tail (the development profile) is frozen with
    its earlier rule and needs both: `enforce_own_cost` is the enforcement
    cost of the coinbase-only envelope plus the coinbase, and `fee_index`
    prices its byte fees, the index of the ancestor COINBASE_MATURITY blocks
    back (`fee_index_ancestor_height`).

    Nothing happens to a coin at its expiry height, so nothing about expiry
    enters this step: an expired coin stays in the set until a transaction
    spends it (an expired-spend input, `block.EXPIRED_SPEND`), and its value
    enters that transaction like any input's.
    """
    if not isinstance(profile, Profile) or not isinstance(parent, MonetaryState):
        raise ValueError("explicit profile and parent state required")
    indexed = bool(profile.index_tail)
    if not indexed and not isinstance(fee_index, FeeIndex):
        raise ValueError("the development profile needs a fee index")
    work = uint(work, U256, "work")
    if work == 0:
        raise ValueError("work must be positive")
    account = uint(account_block_cost, U128, "account_block_cost")
    enforce = uint(enforce_block_cost, U128, "enforce_block_cost")
    paid_tail = state_tail(profile, parent)
    if parent.tail_subsidy != paid_tail:
        raise ValueError("parent cached tail mismatch")
    if enforce < account:
        raise ValueError("enforcement charge below frozen accounting charge")
    # The block's dust limit, the unit of its token burns.
    dust_limit = indexed_dust_limit(profile, parent)
    fees_and_tokens = tuple(tx.accounting(profile, fee_index, dust_limit) for tx in transactions)
    if indexed and transactions:
        floor = fee_floor(profile, parent, block_size_limit,
                          sum(uint(tx.cost, U64, "transaction cost") for tx in transactions))
        for tx, (fee, burn) in zip(transactions, fees_and_tokens):
            if not floor.meets(tx.cost, fee - burn):
                raise ValueError("transaction fee below the floor")
    if indexed and coinbase_bytes > MAX_COINBASE_BYTES:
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
    # The byte counts are range-checked on every profile, so callers keep
    # supplying real values.
    charged_bytes = checked_sum((coinbase_bytes, 138, tx_frame_prefix_bytes),
                                U64, "coinbase charged bytes")
    if indexed:
        # No charge on the coinbase, header or framing: the fee floor above
        # is on the transactions.
        required = 0
    else:
        # Frozen development rule: the burn floor on the enforcement cost,
        # and a byte fee K on the coinbase and the 134-byte header, 4-byte
        # count and frame prefixes.
        floor = required_block_burn(enforce_own_cost, enforce, parent.ema_block_cost,
                                    FeeIndex(subsidy, parent.prev_work), profile)
        required = max(byte_fee(charged_bytes, profile), max(0, floor - burned_fees))
    if required > entitlement:
        raise ValueError("insufficient coinbase entitlement for mandatory deduction")
    payout = uint(coinbase_native_outputs, U128, "coinbase outputs")
    coinbase_burn = uint(coinbase_native_burn, U128, "coinbase native burn")
    if coinbase_burn > payout:
        raise ValueError("coinbase native burn exceeds its output sum")
    if payout > entitlement - required:
        raise ValueError("coinbase overclaims")
    underclaim = entitlement - payout
    acc = next_reference(profile, parent.ref_work_acc, work) if profile.ref_shift else None
    tail = moving_tail(profile, work, acc) if profile.ref_shift else absolute_tail(profile, work)
    if tail > U64:
        raise ValueError("next tail exceeds u64: unspecified for formula version 1 (open item X16)")
    # The average of block cost, which only the development profile's burn
    # floor reads, is kept only in its 56-byte record.
    ema = 0 if profile.ref_shift else uint(
        parent.ema_block_cost - (parent.ema_block_cost >> profile.ema_shift)
        + (account >> profile.ema_shift), U64, "next EMA")
    explicit = checked_sum((coinbase_burn, *(tx.explicit_native_burn for tx in transactions)),
                           U128, "explicit burn")
    # Signed mathematical supply delta, not serialized state.
    delta = subsidy - token_burn - burned_fees - underclaim - explicit
    return Transition(MonetaryState(reserve, tail, work, ema, acc), bootstrap, subsidy,
                      fees, token_burn, burned_fees, required, underclaim, delta)
