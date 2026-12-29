"""Shared test vectors for issuance along a chain (consensus).

Each chain starts at one network's genesis block, or at a given state, and gives
for every block after it the block's `bits`, the subsidy it may claim, and the
bootstrap reserve and carried work average it leaves for the next block. The
rule is the `monetary` module of the reference model. The networks run the same
rule and differ only in their genesis `bits`.

`default_treasury` is the output branch the public networks' default treasury
slate pays: the key-hash program of the fund's key.

Writes issuance_vectors.json next to this file. Run from the reference model's
directory (the parent of this one):

    PYTHONPATH=. .venv/bin/python vectors/gen_issuance_vectors.py

tests/test_issuance_vectors.py regenerates the vectors and requires the
committed file to be unchanged. Amounts are decimal strings: many do not fit a
JSON number.
"""

import importlib.util
import json
from pathlib import Path

from lotus_v2_reference import monetary as m
from lotus_v2_reference.block import branch_leaf
from lotus_v2_reference.header_history import work_of_bits

HERE = Path(__file__).resolve().parent
OUTPUT_FILE = HERE / "issuance_vectors.json"

# docs/lotus/network-parameters.md
GENESIS_BITS = {"mainnet": 0x1A280830, "testnet": 0x1D050000, "regtest": 0x207FFFFF}
FUND_KEY_HASH = bytes.fromhex("df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958")


def _fee_vectors():
    """The generator that holds each network's issuance profile."""
    spec = importlib.util.spec_from_file_location("gen_fee_vectors", HERE / "gen_fee_vectors.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def chain(name, note, profile, state, bits, genesis_bits):
    blocks = []
    start = {"bits": genesis_bits, "bootstrap_reserve": str(state.bootstrap_reserve),
             "ref_work_acc": str(state.ref_work_acc)}
    for value in bits:
        subsidy = m.subsidy_index(state, profile).subsidy
        state = m.advance(profile, state, work=work_of_bits(value), transactions=(),
                          coinbase_native_outputs=subsidy, coinbase_native_burn=0,
                          coinbase_bytes=103, tx_frame_prefix_bytes=1, account_block_cost=389,
                          enforce_block_cost=389).state
        blocks.append({"bits": value, "subsidy": str(subsidy),
                       "bootstrap_reserve": str(state.bootstrap_reserve),
                       "ref_work_acc": str(state.ref_work_acc)})
    return {"name": name, "note": note, "start": start, "blocks": blocks}


def build():
    fees = _fee_vectors()
    profiles = {"mainnet": fees.PROFILES["mainnet"], "testnet": fees.PROFILES["testnet"],
                "regtest": fees.PROFILES["regtest-launch"]}
    chains = []
    for network, genesis_bits in GENESIS_BITS.items():
        profile = profiles[network]
        assert profile.genesis_work == work_of_bits(genesis_bits)
        # Unchanged work, then 16 and 65,536 times more, then back below genesis.
        exponent, mantissa = genesis_bits >> 24, genesis_bits & 0x7FFFFF
        harder = [(exponent - 1) << 24 | 0x400000, (exponent - 2) << 24 | mantissa]
        easier = [genesis_bits] if network == "regtest" else [(exponent + 1) << 24 | 0x012345]
        bits = [genesis_bits] * 3 + [harder[0]] * 4 + [harder[1]] * 4 + easier * 4 + [genesis_bits] * 2
        state = m.initialize_genesis(profile, bootstrap_reserve=fees.R_0,
                                     tail_subsidy=profile.genesis_tail,
                                     genesis_work=profile.genesis_work)
        chains.append(chain(network, "From the genesis block, through harder and easier blocks.",
                            profile, state, bits, genesis_bits))
    profile, genesis_bits = profiles["mainnet"], GENESIS_BITS["mainnet"]
    state = m.MonetaryState(2, profile.genesis_tail, profile.genesis_work,
                            profile.genesis_work << profile.ref_shift)
    chains.append(chain("reserve-runs-out", "The bootstrap reserve pays at least 1 atom until it is empty.",
                        profile, state, [genesis_bits] * 4, genesis_bits))
    return {
        "schema": "lotus/issuance-vectors/1",
        "default_treasury": {
            "key_hash": FUND_KEY_HASH.hex(),
            "branch_root": branch_leaf(b"\x7a\xba\x20" + FUND_KEY_HASH + b"\x92\xbb").hex(),
        },
        "chains": chains,
    }


def render(data):
    return json.dumps(data, indent=1) + "\n"


if __name__ == "__main__":
    OUTPUT_FILE.write_text(render(build()), encoding="utf-8")
