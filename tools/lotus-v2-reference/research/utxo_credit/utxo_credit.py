"""Removal deposit for Lotus V2 coins: numbers for the UTXO-shrink pricing note.

docs/lotus-v2/research/plans/lotus-v2-utxo-shrink-pricing.md cites this script.
It changes no rule. It takes the approved P05 schedule, profile and wallet fee
formula from the reference unchanged, and prices one candidate rule beside it:

    P_tx = C_tx + sum(d(c) for created coins c) - sum(d(c) for consumed coins c)

P_tx replaces C_tx only where cu are priced in atoms: the linear burn terms
L_own and L_tx of C25, and the linear part of P05's wallet fee. C_tx, C_block,
the EMA, Q and the knee are unchanged. d(c) is a removal deposit read from the
existing schedule:

    key      d(c) = state_key(len(c))                         151 cu for a 116-byte coin
    removal  d(c) = coin_read + len(c) + state_key(len(c))    331 cu for a 116-byte coin

A consumed coin earns d(c) only if its creation paid it: legacy coins never do.

Run from the monorepo root:

    PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \\
        tools/lotus-v2-reference/research/utxo_credit/utxo_credit.py

The venv is the reference's own (blake3 is needed to decode the vector
transactions). Every "before" fee is checked against fee_vectors.json.
"""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from math import isqrt
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]  # tools/lotus-v2-reference
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from lotus_v2_reference import calibration as cal  # noqa: E402
from lotus_v2_reference import monetary as m  # noqa: E402
from lotus_v2_reference import resources as r  # noqa: E402
from lotus_v2_reference.signing import TxProfile, _output_bytes, decode_transaction  # noqa: E402

PROFILE = cal.RECOMMENDED.profile()
S = r.APPROVED
E_MIN = PROFILE.ema_min
T_G = PROFILE.genesis_tail
W_G = PROFILE.genesis_work
R_0 = 150_000_000_000 << 20
KNEE = PROFILE.tx_knee_shift
VECTORS = ROOT / "vectors" / "fee_vectors.json"
TX_PROFILE = TxProfile(256, 256, 256, 8192, 64, 8192, 64)

I1 = m.FeeIndex(T_G, W_G)  # calibration point, I = 1
LAUNCH = m.FeeIndex(m.bootstrap_payment(R_0, PROFILE) + T_G, W_G)  # block 1, sqrt(I) = 19.95
QUARTER = m.FeeIndex(4 * T_G, 16 * W_G)  # I = 1/4: hash 16x the calibration


# --------------------------------------------------------------------------
# Deposits
# --------------------------------------------------------------------------

def coin_length(output_len: int) -> int:
    return 32 + 4 + r.cs(output_len) + output_len + 34


def d_none(coin_len: int) -> int:
    return 0


def d_key(coin_len: int) -> int:
    return S.state_key(coin_len)


def d_removal(coin_len: int) -> int:
    return S.coin_read + S.coin_byte * coin_len + S.state_key(coin_len)


RULES = (("today", d_none), ("key", d_key), ("removal", d_removal))


# --------------------------------------------------------------------------
# P05 wallet fee, from its text, with the priced cost P in the linear part
# --------------------------------------------------------------------------

def ceil_isqrt(n: int) -> int:
    root = isqrt(n)
    return root + (root * root < n)


def q_up(c: int, idx: m.FeeIndex) -> int:
    e = max(0, c - E_MIN)
    return max(-((-c * c) >> PROFILE.quad_shift), -((-idx.subsidy * e * e) // (E_MIN * E_MIN)))


def q_floor(c: int, idx: m.FeeIndex) -> int:
    e = max(0, c - E_MIN)
    return max((c * c) >> PROFILE.quad_shift, idx.subsidy * e * e // (E_MIN * E_MIN))


def wallet_fee(priced: int, cost: int, size: int, token_burn: int, idx: m.FeeIndex,
               byte_idx: m.FeeIndex | None = None, ema: int = E_MIN, base: int = 0) -> int:
    """fee = max(IndexedByteFee, T_tok + 2*linear(P) + 2*(Q_up(base + C) - Q_floor(base)))."""
    price = max(ema, E_MIN)
    x = -((-priced * price) >> PROFILE.linear_shift)  # ceil(P * M / 2^S_linear)
    linear = ceil_isqrt(m._index_radicand(x, idx, PROFILE))
    share = 2 * linear + 2 * (q_up(base + cost, idx) - q_floor(base, idx))
    byte = m.indexed_byte_fee(size, byte_idx or idx, PROFILE)
    return max(byte, token_burn + share)


def knee(linear: int) -> int:
    return (linear * linear) >> KNEE


# --------------------------------------------------------------------------
# Transactions as (L, size, created coin lengths, consumed coin lengths)
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Tx:
    name: str
    linear: int
    size: int
    created: tuple[int, ...]  # coin lengths of spendable outputs
    consumed: tuple[int, ...]  # coin lengths of consumed coins that carry a deposit
    uncredited: int = 0  # consumed coins that never paid one (legacy)
    token_burn: int = 0

    @property
    def cost(self) -> int:
        return m.transaction_cost(self.linear, PROFILE)

    def storage(self, d) -> int:
        return sum(d(n) for n in self.created) - sum(d(n) for n in self.consumed)

    def priced(self, d) -> int:
        return self.cost + self.storage(d)

    def fee(self, d, idx=I1, ema=E_MIN, base=0, byte_idx=None) -> int:
        return wallet_fee(self.priced(d), self.cost, self.size, self.token_burn, idx,
                          byte_idx, ema, base)


def shape_tx(n_in: int, n_out: int) -> Tx:
    t = r.payment(n_in, n_out)
    return Tx(f"{n_in}-in/{n_out}-out", r.linear_cost(t, S), t.wire,
              (r.NATIVE.coin_length,) * n_out, (r.NATIVE.coin_length,) * n_in)


def vector_txs():
    """(Tx, vector) for every shared fee vector, decoded from its hex."""
    data = json.loads(VECTORS.read_text())
    out = []
    for v in data["vectors"]:
        tx = decode_transaction(bytes.fromhex(v["transaction_hex"]), TX_PROFILE)
        created = tuple(coin_length(len(_output_bytes(o))) for o in tx.outputs
                        if not o.flags & 0x02)
        consumed, legacy = [], 0
        for coin in v["spent_coins"]:
            if coin.get("kind") == "legacy":
                legacy += 1
            elif "coin_record_bytes" in coin:
                consumed.append(coin["coin_record_bytes"])
        t = Tx(v["name"], v["cost"]["linear_cost_cu"], v["size_bytes"], created,
               tuple(consumed), legacy, int(v["token_burn_atoms"]))
        out.append((t, v))
    return out


def index_of(block: dict) -> m.FeeIndex:
    return m.FeeIndex(int(block["subsidy"]), int(block["parent_work"]))


def vector_fee(t: Tx, v: dict, d) -> int:
    inp = v["inputs"]
    return t.fee(d, index_of(inp["cu_index"]), int(inp["ema_block_cost"]),
                 int(v["base_cost_cu"]), index_of(inp["byte_fee_index"]))


# --------------------------------------------------------------------------
# Block floor with priced linear terms
# --------------------------------------------------------------------------

def floor_priced(own_priced: int, txs_priced: int, block_cost: int, idx: m.FeeIndex,
                 ema: int = E_MIN) -> int:
    """C25's R with L_own and L_tx on priced cost and Q on the work cost C_block."""
    price = max(ema, E_MIN)
    own = (own_priced * price) >> PROFILE.linear_shift
    txs = m.indexed_linear((txs_priced * price) >> PROFILE.linear_shift, idx, PROFILE)
    return own + txs + m.concentration(block_cost, idx.subsidy, PROFILE)


def coinbase_own(d, outputs: int = 4) -> tuple[int, int, int]:
    """(C_own, P_own, K) of the G3 coinbase-only block (4 outputs, as in resources)."""
    cb = r.coinbase(outputs)
    cost = r.envelope_cost(1, r.cs(cb.wire), S) + m.transaction_cost(r.linear_cost(cb, S), PROFILE)
    k = m.byte_fee(cb.wire + 134 + 4 + r.cs(cb.wire), PROFILE)
    return cost, cost + outputs * d(r.NATIVE.coin_length), k


def block_of(tx: Tx, n: int, d, idx=I1, ema=E_MIN) -> int:
    own_c, _, _ = coinbase_own(d, 1)
    own_p = own_c  # recommended: coinbase coins carry no deposit
    env = r.envelope_cost(n + 1, n * r.cs(tx.size) + r.cs(103), S) - r.envelope_cost(1, 1, S)
    c_block = own_c + env + n * tx.cost
    return floor_priced(own_p, env + n * tx.priced(d), c_block, idx, ema)


# --------------------------------------------------------------------------
# Report
# --------------------------------------------------------------------------

def pct(new: int, old: int) -> str:
    return f"{100 * (new - old) / old:+.1f}%"


def section(title: str) -> None:
    print(f"\n=== {title} ===")


def decomposition() -> None:
    section("1. Where a payment's cu go (approved schedule, 116-byte coins)")
    l12, l22, l11 = (r.linear_cost(r.payment(i, o), S) for i, o in ((1, 2), (2, 2), (1, 1)))
    per_in, per_out = l22 - l12, l12 - l11
    key = S.state_key(r.NATIVE.coin_length)
    read = S.coin_read + S.coin_byte * r.NATIVE.coin_length
    print(f"per input  {per_in} cu: state key {key} ({key / per_in:.0%}), coin read + bytes {read}, "
          f"the rest ({per_in - key - read}) signature, witness bytes and hashing")
    print(f"per output {per_out} cu: state key {key} ({key / per_out:.0%}), wire bytes "
          f"{2 * r.NATIVE.length}, the rest {per_out - key - 2 * r.NATIVE.length}")
    print(f"d(key) {d_key(r.NATIVE.coin_length)} / {d_key(148)} / {d_key(917)} cu for 116 / 148 "
          f"(token) / 917-byte coins; d(removal) {d_removal(116)} / {d_removal(148)} / {d_removal(917)}")
    print(f"an input's net charge after its credit: key {per_in - key} cu, removal {per_in - key - read} "
          f"cu (both > 0: no input is ever free)")


def vectors() -> None:
    section("2. Shared fee vectors: wallet fee in atoms, today / key / removal")
    print(f"{'vector':44} {'C_tx':>7} {'dP key':>7} {'today':>10} {'key':>10} {'':>7} "
          f"{'removal':>10} {'':>7}")
    for t, v in vector_txs():
        before = vector_fee(t, v, d_none)
        assert before == int(v["recommended_fee_atoms"]), (t.name, before)
        k, rm = vector_fee(t, v, d_key), vector_fee(t, v, d_removal)
        print(f"{t.name:44} {t.cost:7,} {t.storage(d_key):+7,} {before:10,} {k:10,} "
              f"{pct(k, before):>7} {rm:10,} {pct(rm, before):>7}")
    print("every 'today' figure equals recommended_fee_atoms in fee_vectors.json")


def shapes() -> None:
    section("3. Payments and consolidations at I = 1, E = E_min (atoms; per input in brackets)")
    rows = [(1, 1), (1, 2), (2, 1), (2, 2), (5, 1), (10, 1), (20, 1), (50, 1), (100, 1),
            (256, 1), (1, 10)]
    print(f"{'shape':12} {'L':>8} {'knee':>7} {'today':>11} {'key':>11} {'':>7} {'removal':>11} {'':>7}"
          f" {'[today]':>8} {'[key]':>8} {'[removal]':>9}")
    for i, o in rows:
        t = shape_tx(i, o)
        f = [t.fee(d) for _, d in RULES]
        print(f"{t.name:12} {t.linear:8,} {knee(t.linear):7,} {f[0]:11,} {f[1]:11,} {pct(f[1], f[0]):>7} "
              f"{f[2]:11,} {pct(f[2], f[0]):>7} {f[0] // i:8,} {f[1] // i:8,} {f[2] // i:9,}")
    for label, idx in (("launch, sqrt(I) = 19.95", LAUNCH), ("I = 1/4", QUARTER)):
        print(f"at {label}:")
        for i, o in ((1, 2), (10, 1), (100, 1)):
            t = shape_tx(i, o)
            f = [t.fee(d, idx) for _, d in RULES]
            print(f"  {t.name:12} today {f[0]:11,}  key {f[1]:11,} ({pct(f[1], f[0])})  "
                  f"removal {f[2]:11,} ({pct(f[2], f[0])})")
    print("design load (a block of E_min cu already selected ahead, P05's base):")
    for i, o in ((1, 2), (10, 1), (100, 1)):
        t = shape_tx(i, o)
        f = [t.fee(d, base=E_MIN) for _, d in RULES]
        q = f[0] - t.fee(d_none)
        print(f"  {t.name:12} today {f[0]:11,}  key {f[1]:11,} ({pct(f[1], f[0])})  "
              f"removal {f[2]:11,} ({pct(f[2], f[0])})   Q share {q:,}")


def knee_options() -> None:
    section("4. The knee and the 100-input consolidation (I = 1, atoms)")
    t = shape_tx(100, 1)
    for name, d in RULES:
        k0 = t.fee(d)
        # K1: the knee squares only the work the transaction is priced for.
        lw = t.linear - sum(d(n) for n in t.consumed)
        k1 = wallet_fee(t.linear + knee(max(lw, 0)) + t.storage(d), t.cost, t.size, 0, I1)
        flat = wallet_fee(t.linear + t.storage(d), t.cost, t.size, 0, I1)
        print(f"{name:8} knee on L {k0:10,}   knee on L - credits {k1:10,} ({pct(k1, k0)})   "
              f"no knee {flat:10,} ({pct(flat, k0)})")


def tree(n: int, m_: int, d) -> tuple[int, int]:
    """Consolidate n coins into one by levels of m-input transactions: (fee, txs)."""
    total = txs = 0
    while n > 1:
        groups, rest = divmod(n, m_)
        sizes = [m_] * groups + ([rest] if rest > 1 else [])
        carry = 1 if rest == 1 else 0
        for k in sizes:
            total += shape_tx(k, 1).fee(d)
            txs += 1
        n = len(sizes) + carry
    return total, txs


def chunking() -> None:
    section("5. Consolidating N coins into one, in chunks of m inputs (I = 1, atoms)")
    for n in (100, 256):
        print(f"N = {n}:")
        for name, d in RULES:
            best = min(range(2, min(n, 256) + 1), key=lambda m_: tree(n, m_, d)[0])
            one = tree(n, min(n, 256), d)
            b = tree(n, best, d)
            m10 = tree(n, 10, d)
            print(f"  {name:8} one transaction {one[0]:10,} ({one[0] // n:,}/coin)   "
                  f"m = 10: {m10[0]:10,} in {m10[1]} txs ({m10[0] // n:,}/coin)   "
                  f"best m = {best}: {b[0]:10,} in {b[1]} txs ({b[0] // n:,}/coin)")


def attacks() -> None:
    section("6. Attacks")
    fan, back = shape_tx(1, 100), shape_tx(100, 1)
    print("create-then-consolidate (1 -> 100 -> 1), priced cu over the cycle:")
    for name, d in RULES:
        print(f"  {name:8} fan-out {fan.priced(d):7,} + consolidate {back.priced(d):8,} = "
              f"{fan.priced(d) + back.priced(d):8,} (work {fan.cost + back.cost:,})")
    print("  the deposits telescope: over any cycle that ends with the coins it began with, "
          "sum(storage) = 0")
    for name, d in RULES[1:]:
        dd = d(r.NATIVE.coin_length)
        print(f"  {name}: in atoms, a cycle at constant price costs exactly today's fee "
              f"({fan.fee(d) + back.fee(d):,} against {fan.fee(d_none) + back.fee(d_none):,})")
        # price moves between creation and consumption
        for lo, hi, lbl in ((QUARTER, I1, "deposit at I = 1/4, credit at I = 1"),
                            (I1, LAUNCH, "deposit at I = 1, credit at launch index")):
            today = fan.fee(d_none, lo) + back.fee(d_none, hi)
            after = fan.fee(d, lo) + back.fee(d, hi)
            print(f"    {lbl}: cycle {after:,} against {today:,} today ({pct(after, today)})")
        per_in = (r.linear_cost(r.payment(2, 1), S) - r.linear_cost(r.payment(1, 1), S))
        print(f"    adding one more input to harvest its credit costs {per_in - dd} cu net "
              f"(> 0 at every price): credit farming never pays")
    print("dust farming (create one extra coin, later spend it), lifetime priced cu per coin:")
    per_in = r.linear_cost(r.payment(2, 1), S) - r.linear_cost(r.payment(1, 1), S)
    per_out = r.linear_cost(r.payment(1, 2), S) - r.linear_cost(r.payment(1, 1), S)
    for name, d in RULES:
        dd = d(r.NATIVE.coin_length)
        print(f"  {name:8} create {per_out + dd:5,} + spend {per_in - dd:5,} = {per_out + per_in:,}"
              f" (+ DUST_LIMIT 546 atoms locked, returned on spend)")
    print("miner, if coinbase coins carried a deposit (paid through U, unindexed; "
          "credited in an indexed fee):")
    for name, d in RULES[1:]:
        dd = d(r.NATIVE.coin_length)
        paid = (dd * E_MIN) >> 32
        for lbl, idx in (("I = 1", I1), ("launch", LAUNCH)):
            saved = wallet_fee(1_000_000, 1_000_000, 100, 0, idx) - wallet_fee(1_000_000 - dd, 1_000_000, 100, 0, idx)
            spend = wallet_fee(per_in - dd, per_in, 100, 0, idx)
            print(f"  {name:8} {lbl:7} deposit costs {paid:,} atoms; credit saves the spender {saved:,}; "
                  f"the input that earns it still costs about {spend:,}")


def goals() -> None:
    section("7. G1-G3")
    pay = shape_tx(1, 2)
    print("G1 payment fee, quiet and design load (I = 1):")
    for name, d in RULES:
        q, dl = pay.fee(d), pay.fee(d, base=E_MIN)
        print(f"  {name:8} quiet {q:7,}  design load {dl:7,}  ratio {dl / q:.2f}")
    print("G2 2x-design blocks at I = 1, burn R in XPI (Q on C_block is unchanged):")
    for t in (pay, shape_tx(100, 1), shape_tx(1, 10)):
        n = (2 * E_MIN) // t.cost
        vals = [block_of(t, n, d) for _, d in RULES]
        qv = m.concentration(n * t.cost, T_G, PROFILE)
        print(f"  {n:,} x {t.name:11} today {vals[0] / 1e6:10,.0f}  key {vals[1] / 1e6:10,.0f} "
              f"({pct(vals[1], vals[0])})  removal {vals[2] / 1e6:10,.0f} ({pct(vals[2], vals[0])})  "
              f"Q alone {qv / 1e6:10,.0f}")
    print("G3 coinbase-only block (4 outputs) at the POW_LIMIT tail "
          f"{r.POW_LIMIT_TAIL:,} atoms, if coinbase coins carried the deposit "
          "(recommended: they do not, and G3 is exactly today's):")
    w = 10
    for name, d in RULES:
        c, p, k = coinbase_own(d)
        floor = max(k, (p * E_MIN) >> 32)
        spare = r.POW_LIMIT_TAIL - k - ((c * c) >> 32)
        e_star = (spare << 32) // p - E_MIN - (1 << w)
        d_star = (e_star * e_star) >> (32 - w)
        print(f"  {name:8} C_own {c:,} cu, priced {p:,}; floor {floor:,} atoms "
              f"({r.POW_LIMIT_TAIL / floor:.0f}x margin); D* = {d_star / R_0:.2f} R_0")


def lifespan() -> None:
    section("8. Lifespan the fee buys (P02: fee_per_output blocks beyond 131,400)")
    for i, o in ((1, 2), (10, 1), (100, 1)):
        t = shape_tx(i, o)
        f = [t.fee(d) // o for _, d in RULES]
        print(f"  {t.name:12} extension per output: today {f[0]:,}  key {f[1]:,}  removal {f[2]:,} blocks"
              f" ({f[0] / 262_980:.2f} / {f[1] / 262_980:.2f} / {f[2] / 262_980:.2f} years)")


def main() -> None:
    decomposition()
    vectors()
    shapes()
    knee_options()
    chunking()
    attacks()
    goals()
    lifespan()


if __name__ == "__main__":
    main()
