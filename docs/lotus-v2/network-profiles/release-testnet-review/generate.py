#!/usr/bin/env python3
"""Generate the isolated release-testnet review profiles and vectors."""

import argparse
from dataclasses import replace
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import sys

from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.block import empty_utxo_root, state_root, tagged
from lotus_v2_reference.block_seal import block_id, Header, HEADER_SIZE
from lotus_v2_reference.block_wire import (
    complete_transaction_root, decode_block_wire, encode_block_wire,
)
from lotus_v2_reference.encoding import encode_compact_size, Output
from lotus_v2_reference.monetary import initialize_genesis, Profile
from lotus_v2_reference.signing import (
    encode_transaction, identity_digests, Input, Transaction, TxProfile,
)

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "tools"))
from check_network_identity import (
    IdentityError, load_json, reference_observation, require, reverse_hash,
    rpc_hash, validate_identity,
)

SOURCE_COMMIT = "4d3103083789dba8a313f793faeb4af2b120f303"
SOURCE_TREE = "32a01299d1192fd6f7a31ec3e6cbe0bc344bb450"
SOURCE_VARIANTS = {
    "0181586ad43c8c903964aaa08640c81150ec41d5": {
        "source_tree": "afc33eb923a15be792b5d311f0d144933e223935",
        "status": "compile-failed",
        "compile_failure": "obsolete lotus_v2/blocksnap.h include in src/blockencodings.cpp",
    },
    "46f92f16282bbe7010c6a46e34b90010a61299e9": {
        "source_tree": "faa263f756fcec835a4b02eb165ae153799114ed",
        "status": "compile-failed",
        "compile_failure": "Linux dependencies and snapshot, download-manager and clock compatibility",
    },
    "6a05ff0b02eed8d13a7c301d3f92a16e951b8796": {
        "source_tree": "1a0cf85eac8d4c0bc6e04b59a97c85cc38f9250c",
        "status": "link-failed",
        "link_failure": "missing daemon and seeder static archive dependencies",
    },
    "01ee783e801606c1ccc08a23e875bffa56b17096": {
        "source_tree": "ff20ca92cf90e7fdb3c6b25f88c8bf94f65c2c51",
        "status": "provisional-daemon",
    },
    "5e8fa08fa05f3ad3cff102d56ee1bac08319a7af": {
        "source_tree": "732c127a15f67fc29d845ecf7dbeda92cb85e42c",
        "status": "provisional-daemon",
    },
}
PROFILE_OVERRIDES = {
    "lotus-v2-regtest-01ee783e": {
        "runtime_evidence": "Linux artifact rehearsal and wallet smoke passed",
    },
    "lotus-v2-testnet-placeholder-5e8fa08f": {
        # src/consensus/consensus.h and CheckTxInputsFromSpentCoins at this source pin.
        "coinbase_maturity_blocks": 100,
    },
    "lotus-v2-testnet-placeholder-01ee783e": {
        "status": "runtime-failed",
        "runtime_failure": "Chronik attempted to resolve missing undo data for a symbolic genesis spend",
    },
}
ARTIFACT_SOURCE_COMMIT = "5e8fa08fa05f3ad3cff102d56ee1bac08319a7af"
REGTEST = "lotus-v2-regtest-4d310308"
PLACEHOLDER = "lotus-v2-testnet-placeholder-4d310308"
RELEASE = "lotus-v2-public-testnet-1"


def identity(rpc_genesis, chain_id, byte_order):
    native = rpc_hash(rpc_genesis, byte_order)
    return {
        "genesis_rpc_hex": rpc_genesis,
        "genesis_chronik_hex": native,
        "signing_chain_id_hex": chain_id,
        "caip2": "bip122:" + rpc_genesis[:32],
        "rpc_genesis_byte_order": byte_order,
        "extension_signing_enabled": False,
        "chronik_index_profile_id": tagged("Lotus/v2/header/body", bytes.fromhex(native)).hex(),
        "native_transaction_version": 7,
    }


def release_proposal():
    name = "Lotus V2 public testnet 1"
    genesis_time = "2026-11-28T00:00:00+00:00"
    timestamp = int(datetime.fromisoformat(genesis_time).timestamp())
    bits = 0x1E7FFFFF
    pow_limit = (1 << 239) - 1
    target = compact_decode(bits, pow_limit)
    work = (1 << 256) // (target + 1)
    reserve = 157_286_400_000_000_000
    tail = 378_000_000
    ema = 1 << 34
    monetary = Profile(20, 18, 10, ema, 32, 32, 546, 1000, tail, work)
    start = initialize_genesis(
        monetary, bootstrap_reserve=reserve, tail_subsidy=tail, genesis_work=work,
        ema_block_cost=ema,
    )
    chain_id = sha256(name.encode("ascii")).digest()
    note = tagged("Lotus/v2/development-genesis-note", name.encode("ascii"))
    cb = Transaction(
        0, (Input(bytes(32), 0, 0xFFFFFFFF, 2),),
        (Output(2, 0, None, (note,), ()),),
    )
    tx_profile = TxProfile(256, 256, 256, 8192, 64, 8192, 64)
    cb_wire = encode_transaction(cb, tx_profile)
    size = HEADER_SIZE + 4 + len(encode_compact_size(len(cb_wire))) + len(cb_wire)
    tx_root = complete_transaction_root((cb,), tx_profile, chain_id)
    initial_root = state_root(chain_id, 0, empty_utxo_root(), start)
    header = Header(bytes(32), bits, timestamp, 0, 2, size, 0, tx_root, initial_root)
    while True:
        digest = block_id(chain_id, header)
        if int.from_bytes(digest, "little") <= target:
            break
        header = replace(header, nonce=header.nonce + 1)
    wire = encode_block_wire(header, (cb,), tx_profile)
    decoded = decode_block_wire(wire, tx_profile, chain_id)
    require(decoded.header == header and decoded.transactions == (cb,), "genesis round trip failed")
    require(cb.outputs[0].flags == 2 and cb.outputs[0].value == 0, "genesis issues native value")
    tx = identity_digests(cb, tx_profile, chain_id)
    return {
        "status": "proposal-owner-approval-required",
        "source_commit": None,
        "source_tree": None,
        "owner_approved": False,
        "release_eligible": False,
        "rpc_network": "test",
        "native_address_hrp": "txpi",
        **identity(digest.hex(), chain_id.hex(), "native"),
        "genesis": {
            "time_utc": genesis_time,
            "unix_time": timestamp,
            "nonce": header.nonce,
            "header_version": header.version,
            "bits_hex": f"{bits:08x}",
            "block_hex": wire.hex(),
            "block_sha256": sha256(wire).hexdigest(),
            "coinbase_txid_native_hex": tx.txid.hex(),
            "coinbase_txhash_native_hex": tx.txhash.hex(),
            "coinbase_commitment_hex": note.hex(),
            "tx_root_native_hex": tx_root.hex(),
            "state_root_native_hex": initial_root.hex(),
            "empty_utxo_root_hex": empty_utxo_root().hex(),
            "initial_monetary_state_hex": start.to_bytes().hex(),
            "work": work,
        },
        "network": {
            "chain_selector": "-testnet",
            "data_subdirectory": RELEASE,
            "network_magic_wire_hex": sha256(f"{name} p2p".encode("ascii")).hexdigest()[:8],
            "disk_magic_wire_hex": sha256(f"{name} disk".encode("ascii")).hexdigest()[:8],
            "p2p_port": 11605,
            "p2p_transport": "WebSocket",
            "p2p_path": "/p2p/ws",
            "rpc_port": 11604,
            "rpc_bind": "127.0.0.1",
            "chronik_port": 18331,
            "chronik_bind": "127.0.0.1",
            "chronik_public_on_rpc": False,
            "initial_dns_seeds": [],
            "initial_fixed_seeds": [],
            "minimum_chain_work": 0,
            "assume_valid": None,
            "pow_limit_be_hex": f"{pow_limit:064x}",
            "target_spacing_seconds": 120,
            "asert_half_life_seconds": 172800,
            "allow_min_difficulty_exception": False,
            "future_window_seconds": 7200,
            "median_time_past_blocks": 11,
            "coinbase_maturity_blocks": 100,
        },
        "proposed_consensus": {
            "atoms_per_xpi": 1_000_000,
            "bootstrap_shift": 20,
            "initial_bootstrap_reserve_atoms": reserve,
            "tail_formula_version": 1,
            "initial_tail_atoms": tail,
            "initial_ema_cost_units": ema,
            "minimum_ema_cost_units": ema,
            "ema_shift": 10,
            "tx_knee_shift": 18,
            "linear_shift": 32,
            "quad_shift": 32,
            "wire_byte_cost_units": 2,
            "block_envelope_cost_formula": "286 + 2 * F + 7 * N",
            "dust_limit_atoms": 546,
            "minimum_fee_per_kb_atoms": 1000,
            "sweep_reward_per_expired_coin_atoms": 2000,
            "stake_utxo_dust_atoms": 100_000_000_000,
            "minimum_quorum_stake_atoms": 10_000_000_000_000,
            "minimum_quorum_proof_nodes": 8,
            "minimum_connected_quorum_nodes": 8,
            "minimum_staked_supply_permille": 1,
            "mining_payout_policy": "pending owner ratification of the exact Snowstorm host and operators",
            "state_key_cost_status": "pending second-machine calibration and freeze",
        },
    }


def candidate_settings(network, address_hrp, genesis, chain_id, details):
    return {
        "status": "source-derived",
        "source_commit": SOURCE_COMMIT,
        "source_tree": SOURCE_TREE,
        "owner_approved": False,
        "release_eligible": False,
        "rpc_network": network,
        "native_address_hrp": address_hrp,
        **identity(genesis, chain_id, "reverse-native"),
        "network": details,
    }


def make_vectors(profiles):
    cases = []

    def add(name, profile, overrides=None, reject=None):
        vector = {"name": name, "profile": profile, "observation_overrides": overrides or {}}
        if reject:
            vector["reject"] = reject
        else:
            vector["extension_signing_enabled"] = False
        cases.append(vector)

    for profile in profiles:
        add("matching " + profile, profile)

    release = profiles[RELEASE]
    add("Chronik genesis in reversed display order", RELEASE, {
        "genesis_chronik_hex": reverse_hash(release["genesis_chronik_hex"]),
    }, "genesis byte order or endpoint mismatch")
    add("provisional testnet genesis paired with release RPC", RELEASE, {
        "genesis_chronik_hex": profiles[PLACEHOLDER]["genesis_chronik_hex"],
    }, "genesis byte order or endpoint mismatch")
    for previous in (PLACEHOLDER, REGTEST, "lotus-v2-devnet-20261015-absolute1"):
        other = profiles[previous]
        chain_id = other["signing_chain_id_hex"]
        add(f"{previous} signing domain paired with release genesis", RELEASE, {
            "rpc_signing_chain_id_hex": chain_id, "chronik_signing_chain_id_hex": chain_id,
        }, "signing ChainID differs from profile")
        add(f"{previous} CAIP-2 paired with release genesis", RELEASE, {
            "caip2": other["caip2"],
        }, "noncanonical CAIP-2")
    other_genesis = release["genesis_rpc_hex"][:-1] + ("0" if release["genesis_rpc_hex"][-1] != "0" else "1")
    add("release CAIP-2 prefix with different full genesis", RELEASE, {
        "genesis_rpc_hex": other_genesis, "genesis_chronik_hex": other_genesis,
    }, "genesis differs from profile")
    add("signing ChainID reversed on both APIs", RELEASE, {
        field: reverse_hash(release["signing_chain_id_hex"])
        for field in ("rpc_signing_chain_id_hex", "chronik_signing_chain_id_hex")
    }, "signing ChainID differs from profile")
    add("RPC and Chronik disagree on signing ChainID", RELEASE, {
        "chronik_signing_chain_id_hex": profiles[PLACEHOLDER]["signing_chain_id_hex"],
    }, "signing ChainID endpoint mismatch")
    add("release ChainID absent on Chronik", RELEASE, {
        "chronik_signing_chain_id_hex": None,
    }, "invalid signing ChainID encoding")
    add("release Chronik index catching up", RELEASE, {"chronik_ready": False}, "Chronik is not ready")

    for case in cases:
        profile = profiles[case["profile"]]
        observation = reference_observation(profile) | case["observation_overrides"]
        try:
            signing = validate_identity(profile, observation)
        except IdentityError as error:
            require(str(error) == case.get("reject"), f"{case['name']}: {error}")
        else:
            require("reject" not in case, f"{case['name']}: expected rejection")
            require(signing is case["extension_signing_enabled"], case["name"])
    return {"schema": "lotus-v2/network-identity-vectors/1", "vectors": cases}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    registry = load_json(HERE.parent / "v1.json")
    profiles = {
        **registry["profiles"],
        REGTEST: candidate_settings(
            "regtest", "rxpi", "5297d8c90656af6365bd4c2280f100b13b6fee2e9d909cd29eb509fa3feb7605", "0" * 64,
            {"chain_selector": "-regtest", "data_subdirectory": "regtest",
             "p2p_port": 12605, "rpc_port": 12604, "chronik_port": 18442,
             "p2p_transport": "WebSocket", "p2p_path": "/p2p/ws"},
        ),
        PLACEHOLDER: candidate_settings(
            "test", "txpi", "00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873",
            "5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b",
            {"chain_selector": "-testnet", "data_subdirectory": "testnet3",
             "p2p_port": 11605, "rpc_port": 11604, "chronik_port": 18331,
             "p2p_transport": "WebSocket", "p2p_path": "/p2p/ws",
             "network_magic_wire_hex": "c2b6f0cf", "disk_magic_wire_hex": "f39ff496",
             "genesis_time_utc": "2026-10-19T00:00:00+00:00", "genesis_nonce": 259010196,
             "genesis_bits_hex": "1d00ffff", "initial_dns_seeds": [], "initial_fixed_seeds": []},
        ),
        RELEASE: release_proposal(),
    }
    for field in ("caip2", "genesis_rpc_hex", "genesis_chronik_hex"):
        require(len({profile[field] for profile in profiles.values()}) == len(profiles), f"duplicate {field}")
    for draft in (PLACEHOLDER, RELEASE):
        domain = profiles[draft]["signing_chain_id_hex"]
        require(sum(profile["signing_chain_id_hex"] == domain for profile in profiles.values()) == 1,
                f"non-unique signing domain for {draft}")
    for commit, source in SOURCE_VARIANTS.items():
        for base in (REGTEST, PLACEHOLDER):
            name = base.removesuffix(SOURCE_COMMIT[:8]) + commit[:8]
            profiles[name] = {
                **profiles[base],
                **source,
                **PROFILE_OVERRIDES.get(name, {}),
                "source_commit": commit,
                "identity_variant_of": base,
            }
    vectors = make_vectors(profiles)
    artifact_regtest = "lotus-v2-regtest-" + ARTIFACT_SOURCE_COMMIT[:8]
    require(profiles[artifact_regtest]["status"] == "provisional-daemon",
            "artifact rehearsal must select the current provisional build")
    devnet = registry["active_profiles"]["devnet"]
    outputs = {
        "profiles-v1.json": {
            "schema": "lotus-v2/release-testnet-review/1",
            "status": "private review only",
            "caip2_derivation": registry["caip2_derivation"],
            "profiles": profiles,
        },
        "vectors-v1.json": vectors,
        "artifact-rehearsal-registry-v1.json": {
            "schema": registry["schema"],
            "status": "private artifact rehearsal only",
            "caip2_derivation": registry["caip2_derivation"],
            "active_profiles": {"regtest": artifact_regtest, "devnet": devnet},
            "profiles": {
                artifact_regtest: {**profiles[artifact_regtest], "status": "implemented-regtest"},
                devnet: profiles[devnet],
            },
        },
    }
    for name, document in outputs.items():
        path = HERE / name
        encoded = json.dumps(document, indent=2) + "\n"
        if args.check:
            require(path.read_text() == encoded, f"stale generated file {name}")
        else:
            path.write_text(encoded)
    print(f"{len(vectors['vectors'])} release review identity vectors passed")


if __name__ == "__main__":
    main()
