"""Bounded, pure P05/P06 monetary arithmetic; charges are supplied by a separate verifier.

All amounts are atoms. This module does not parse blocks, resolve UTXOs, compute
primitive costs, select Avalanche winners, or validate a genesis manifest.
"""

from dataclasses import dataclass
from math import isqrt

U64 = (1 << 64) - 1
U128 = (1 << 128) - 1
U256 = (1 << 256) - 1
U384 = (1 << 384) - 1
ABSOLUTE_TAIL_FORMULA_VERSION = 1
# C16a (recommended, awaiting owner sign-off): no single native amount (an
# output value, a fee, a stake) may exceed 2^62 atoms. This bounds amounts, not
# total supply: nothing caps or clips issuance. 2^62 + 2^62 is one past the
# signed 64-bit range, so sums of amounts still need checked additions.
MAX_MONEY = 1 << 62
INT64_MAX = (1 << 63) - 1
MAX_EXPIRY_SWEEPS_PER_BLOCK = 1_024
CLEANING_CREW_REWARD_ATOMS = 2_000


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
    tx_knee_shift: int
    ema_shift: int
    ema_min: int
    linear_shift: int
    quad_shift: int
    dust_limit: int
    min_fee_per_kb: int
    genesis_tail: int
    genesis_work: int

    def __post_init__(self):
        for name in ("boot_shift", "tx_knee_shift", "ema_shift",
                     "linear_shift", "quad_shift"):
            shift = getattr(self, name)
            if isinstance(shift, bool) or not isinstance(shift, int) or shift < 0:
                raise ValueError(f"{name} must be a nonnegative integer")
        for name in ("ema_min", "dust_limit", "min_fee_per_kb"):
            uint(getattr(self, name), U64, name)
        uint(self.genesis_tail, U64, "genesis_tail")
        # W_g < 2^128 keeps the P05 fee-index radicands inside u384.
        uint(self.genesis_work, U128, "genesis_work")
        if self.genesis_work == 0 or self.genesis_tail == 0:
            raise ValueError("invalid absolute tail anchors")
        if self.ema_min == 0:
            raise ValueError("E_min must be positive")
        if self.min_fee_per_kb != 1000:
            raise ValueError("invalid P05 byte-fee constant")


@dataclass(frozen=True)
class MonetaryState:
    bootstrap_reserve: int
    tail_subsidy: int
    prev_work: int
    ema_block_cost: int

    def __post_init__(self):
        for name in ("bootstrap_reserve", "tail_subsidy", "ema_block_cost"):
            uint(getattr(self, name), U64, name)
        uint(self.prev_work, U256, "prev_work")
        if self.prev_work == 0:
            raise ValueError("prev_work must be positive")

    def to_bytes(self) -> bytes:
        return (self.bootstrap_reserve.to_bytes(8, "little") +
                self.tail_subsidy.to_bytes(8, "little") +
                self.prev_work.to_bytes(32, "little") +
                self.ema_block_cost.to_bytes(8, "little"))

    @classmethod
    def from_bytes(cls, wire: bytes) -> "MonetaryState":
        if not isinstance(wire, bytes) or len(wire) != 56:
            raise ValueError("MonetaryState must be exactly 56 bytes")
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
    state = MonetaryState(bootstrap_reserve, tail_subsidy, genesis_work, ema_block_cost)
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


@dataclass(frozen=True)
class FeeIndex:
    """P05 subsidy index of one block: I_sub = subsidy * W_g / (T_g * work).

    `subsidy` is the block's S = B + T and `work` its parent's per-block work.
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
    if parent.tail_subsidy != absolute_tail(profile, parent.prev_work):
        raise ValueError("parent cached tail mismatch")
    return FeeIndex(uint(bootstrap_payment(parent.bootstrap_reserve, profile)
                         + parent.tail_subsidy, U64, "subsidy"), parent.prev_work)


def fee_index_ancestor_height(height: int, coinbase_maturity: int) -> int:
    """Height of the MonetaryState that prices block `height`'s byte fees.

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
    return numerator // index.work // profile.genesis_tail


def indexed_linear(value: int, index: FeeIndex, profile: Profile) -> int:
    """floor(value * sqrt(I_sub)), exactly."""
    return isqrt(_index_radicand(value, index, profile))


def indexed_byte_fee(size: int, index: FeeIndex, profile: Profile) -> int:
    """C14b: the ceiling square root of the integer radicand floor(v^2 * I_sub)."""
    radicand = _index_radicand(byte_fee(size, profile), index, profile)
    root = isqrt(radicand)
    return uint(root + (root * root < radicand), U64, "byte fee")


def concentration(cost: int, subsidy: int, profile: Profile) -> int:
    """Q = max(C^2 >> S_quad, floor(S * (C - E_min)_+^2 / E_min^2))."""
    excess = max(0, cost - profile.ema_min)
    return max((cost * cost) >> profile.quad_shift,
               subsidy * excess * excess // (profile.ema_min * profile.ema_min))


def money_range(value: int) -> bool:
    """C16a per-amount check, the V2 `MoneyRange`: 0 <= value <= 2^62 atoms."""
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_MONEY


def transaction_cost(linear_cost: int, profile: Profile) -> int:
    linear_cost = uint(linear_cost, U64, "linear_cost")
    product = uint(linear_cost * linear_cost, U128, "transaction square")
    return uint(linear_cost + (product >> profile.tx_knee_shift), U64, "transaction cost")


def block_cost(envelope_cost: int, tx_linear_costs: tuple[int, ...], profile: Profile) -> int:
    return checked_sum((uint(envelope_cost, U128, "envelope_cost"),
                        *(transaction_cost(v, profile) for v in tx_linear_costs)),
                       U128, "block_cost")


def required_block_burn(own_cost: int, cost: int, ema: int, index: FeeIndex,
                        profile: Profile) -> int:
    """P05 floor R = L_own + L_tx + Q for the block priced by its own `index`.

    `own_cost` is the coinbase-only envelope plus the coinbase's C_tx; it is
    never indexed. A block of 2^64 cu or more is invalid: Q alone is at least
    2^96, above anything a block can burn (P05 precheck), so it is rejected
    before the u384 square root."""
    cost = uint(cost, U128, "block_cost")
    own_cost = uint(own_cost, U128, "own_cost")
    ema = uint(ema, U64, "ema_block_cost")
    if own_cost > cost:
        raise ValueError("own cost exceeds block cost")
    if cost > U64:
        raise ValueError("block cost of 2^64 cu or more cannot be paid")
    price = max(ema, profile.ema_min)
    own = (own_cost * price) >> profile.linear_shift
    txs = indexed_linear(((cost - own_cost) * price) >> profile.linear_shift, index, profile)
    return own + txs + concentration(cost, index.subsidy, profile)


def byte_fee(size: int, profile: Profile) -> int:
    size = uint(size, U64, "serialized size")
    return uint((size * profile.min_fee_per_kb + 999) // 1000, U64, "byte fee")


@dataclass(frozen=True)
class OrdinaryTx:
    native_inputs: int
    native_outputs: int  # includes native IS_BURN outputs
    serialized_bytes: int
    token_outputs: int  # includes token IS_BURN outputs
    explicit_native_burn: int  # subset of native_outputs

    def accounting(self, profile: Profile, fee_index: FeeIndex) -> tuple[int, int]:
        incoming = uint(self.native_inputs, U128, "native_inputs")
        outgoing = uint(self.native_outputs, U128, "native_outputs")
        burned = uint(self.explicit_native_burn, U128, "explicit_native_burn")
        if outgoing > incoming or burned > outgoing:
            raise ValueError("native conservation or explicit burn invalid")
        fee = incoming - outgoing
        tokens = uint(self.token_outputs, 65535, "token_outputs")
        token_burn = uint(2 * profile.dust_limit * tokens, U128, "token burn")
        if fee < indexed_byte_fee(self.serialized_bytes, fee_index, profile) or fee < token_burn:
            raise ValueError("ordinary fee below independent floor")
        return fee, token_burn


@dataclass(frozen=True)
class Transition:
    state: MonetaryState
    bootstrap_issued: int
    subsidy: int
    total_fees: int
    token_burn: int
    burned_fees: int
    required_underclaim: int
    actual_underclaim: int
    spendable_supply_delta: int
    cleaning_crew_bounty: int = 0


def advance(profile: Profile, parent: MonetaryState, *, work: int,
            transactions: tuple[OrdinaryTx, ...], coinbase_native_outputs: int,
            coinbase_native_burn: int, coinbase_bytes: int, tx_frame_prefix_bytes: int,
            account_block_cost: int, enforce_block_cost: int, enforce_own_cost: int,
            fee_index: FeeIndex, expired_swept_count: int = 0,
            expired_burned_atoms: int = 0) -> Transition:
    """One non-genesis issuance step. Caller supplies independently checked costs/bytes.

    `enforce_own_cost` is the enforcement cost of the coinbase-only envelope
    plus the coinbase. `fee_index` prices C14b byte fees: the index of the
    ancestor COINBASE_MATURITY blocks back (`fee_index_ancestor_height`).
    The sweep supplies its count and the native value removed from the UTXO tree.
    """
    if (not isinstance(profile, Profile) or not isinstance(parent, MonetaryState)
            or not isinstance(fee_index, FeeIndex)):
        raise ValueError("explicit profile, parent state and fee index required")
    work = uint(work, U256, "work")
    if work == 0:
        raise ValueError("work must be positive")
    account = uint(account_block_cost, U128, "account_block_cost")
    enforce = uint(enforce_block_cost, U128, "enforce_block_cost")
    swept = uint(expired_swept_count, MAX_EXPIRY_SWEEPS_PER_BLOCK, "expired sweep count")
    expired_burn = uint(expired_burned_atoms, U128, "expired native burn")
    paid_tail = absolute_tail(profile, parent.prev_work)
    if parent.tail_subsidy != paid_tail:
        raise ValueError("parent cached tail mismatch")
    if enforce < account:
        raise ValueError("enforcement charge below frozen accounting charge")
    fees_and_tokens = tuple(tx.accounting(profile, fee_index) for tx in transactions)
    fees = checked_sum((pair[0] for pair in fees_and_tokens), U128, "total fees")
    token_burn = checked_sum((pair[1] for pair in fees_and_tokens), U128, "token burn")
    remaining = fees - token_burn
    burned_half = remaining - remaining // 2
    bounty = min(swept * CLEANING_CREW_REWARD_ATOMS, fees // 2, burned_half)
    burned_fees = burned_half - bounty
    bootstrap = bootstrap_payment(parent.bootstrap_reserve, profile)
    reserve = parent.bootstrap_reserve - bootstrap
    subsidy = uint(bootstrap + paid_tail, U64, "subsidy")
    entitlement = uint(subsidy + remaining // 2 + bounty, U128, "coinbase entitlement")
    # 134-byte header, 4-byte tx count, all CompactSize frame prefixes.
    overhead = checked_sum((134, 4, uint(tx_frame_prefix_bytes, U64, "frame prefixes")),
                           U64, "overhead bytes")
    charged_bytes = checked_sum((uint(coinbase_bytes, U64, "coinbase bytes"), overhead),
                                U64, "coinbase charged bytes")
    k = byte_fee(charged_bytes, profile)
    floor = required_block_burn(enforce_own_cost, enforce, parent.ema_block_cost,
                                FeeIndex(subsidy, parent.prev_work), profile)
    required = max(k, max(0, floor - burned_fees))
    if required > entitlement:
        raise ValueError("insufficient coinbase entitlement for mandatory deduction")
    payout = uint(coinbase_native_outputs, U128, "coinbase outputs")
    coinbase_burn = uint(coinbase_native_burn, U128, "coinbase native burn")
    if coinbase_burn > payout:
        raise ValueError("coinbase native burn exceeds its output sum")
    if payout > entitlement - required:
        raise ValueError("coinbase overclaims")
    underclaim = entitlement - payout
    tail = absolute_tail(profile, work)
    if tail > U64:
        raise ValueError("next tail exceeds u64: unspecified (open item X16)")
    ema = uint(parent.ema_block_cost - (parent.ema_block_cost >> profile.ema_shift)
               + (account >> profile.ema_shift), U64, "next EMA")
    explicit = checked_sum((coinbase_burn, *(tx.explicit_native_burn for tx in transactions)),
                           U128, "explicit burn")
    # Signed mathematical supply delta, not serialized state.
    delta = subsidy - token_burn - burned_fees - underclaim - explicit - expired_burn
    return Transition(MonetaryState(reserve, tail, work, ema), bootstrap, subsidy,
                      fees, token_burn, burned_fees, required, underclaim, delta, bounty)
