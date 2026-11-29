"""Verify the provisional single-GPU inputs with the P04 and P06 references."""

from dataclasses import replace
from fractions import Fraction
import json
from math import isqrt
from pathlib import Path

from lotus_v2_reference.asert import Parent, compact_decode, compact_encode, required_bits
from lotus_v2_reference.calibration import POW_LIMIT, RECOMMENDED
from lotus_v2_reference.monetary import absolute_tail, advance, bootstrap_payment, initialize_genesis, subsidy_index


def main():
    data = json.loads(Path(__file__).with_name("profile-v1.json").read_text())
    genesis = data["genesis"]
    amounts = data["monetary"]
    economic = data["economic_reference"]
    rate = int(genesis["measured_nonce_trials_per_second"])
    spacing = genesis["target_spacing_seconds"]
    bits = int(genesis["bits"], 16)
    assert compact_encode((1 << 256) // (rate * spacing) - 1) == bits
    target = compact_decode(bits, POW_LIMIT)
    work = (1 << 256) // (target + 1)
    assert work == int(genesis["work"])
    assert Fraction(work, rate) >= spacing
    assert required_bits(
        Parent(time=10, height=0), t0=10, genesis_target=target, spacing=spacing,
        half_life=genesis["asert_half_life_seconds"], pow_limit=POW_LIMIT,
    ) == bits

    economic_work = int(economic["work"])
    economic_tail = int(economic["tail_atoms"])
    tail = isqrt(economic_tail**2 * work // economic_work)
    assert amounts["tail_formula_version"] == 1
    assert tail == int(amounts["genesis_tail_atoms"])
    reserve = int(amounts["initial_bootstrap_reserve_atoms"])
    shift = amounts["bootstrap_shift"]
    assert reserve == int(amounts["initial_bootstrap_atoms"]) << shift
    profile = replace(RECOMMENDED.profile(), boot_shift=shift, genesis_work=work, genesis_tail=tail)
    initial = initialize_genesis(
        profile, bootstrap_reserve=reserve, tail_subsidy=tail, genesis_work=work,
        ema_block_cost=profile.ema_min, coinbase_native_value=int(genesis["native_issuance_atoms"]),
    )
    assert absolute_tail(profile, work) == tail
    assert abs(absolute_tail(profile, economic_work) - economic_tail) < 100
    assert bootstrap_payment(reserve, profile) + tail == int(amounts["first_gross_subsidy_atoms"])

    def account(parent, block_work, payout):
        return advance(
            profile, parent, work=block_work, transactions=(), coinbase_native_outputs=payout,
            coinbase_native_burn=0, coinbase_bytes=101, tx_frame_prefix_bytes=1,
            account_block_cost=240, enforce_block_cost=240, enforce_own_cost=240,
            fee_index=subsidy_index(parent, profile),
        )

    first = account(initial, work * 16, 0)
    assert first.subsidy == int(amounts["first_gross_subsidy_atoms"])
    assert first.state.tail_subsidy == 4 * tail
    assert first.state.bootstrap_reserve == reserve - int(amounts["initial_bootstrap_atoms"])
    cap = first.subsidy - first.required_underclaim
    assert account(initial, work * 16, cap).state == first.state
    try:
        account(initial, work * 16, cap + 1)
    except ValueError as error:
        assert str(error) == "coinbase overclaims"
    else:
        raise AssertionError("coinbase overclaim was accepted")

    print(json.dumps({
        "profile_id": data["profile_id"], "work": str(work), "genesis_tail_atoms": str(tail),
        "first_gross_subsidy_atoms": str(first.subsidy), "first_synthetic_cap_atoms": str(cap),
        "initial_monetary_hex": initial.to_bytes().hex(),
        "first_alternate_work_monetary_hex": first.state.to_bytes().hex(),
        "scope": "offline P04/P06 arithmetic, synthetic block accounting",
    }, indent=2))


if __name__ == "__main__":
    main()
