#!/usr/bin/env python3
"""Build the Lotus V2 identity registry, genesis artifacts and conformance vectors."""

import argparse
from datetime import datetime, timedelta
import json
from pathlib import Path
import re
import sys

from check_network_identity import (
    PROFILE_DIR, hash32, load_json, reference_observation, require, reverse_hash, rpc_hash,
)
from development_genesis import H, build_absolute_v1


def identity_fields(native, chain_id, order):
    rpc = rpc_hash(native, order)
    return {
        "genesis_rpc_hex": rpc,
        "genesis_chronik_hex": native,
        "signing_chain_id_hex": chain_id,
        "caip2": "bip122:" + rpc[:32],
        "rpc_genesis_byte_order": order,
        "extension_signing_enabled": False,
    }


def qualified_testnet(entry):
    require(entry.get("status") == "qualified-daemon"
            and entry.get("owner_approved") is True and entry.get("release_eligible") is True,
            "public testnet requires an owner-approved, qualified daemon")
    require(entry.get("rpc_network") == "test" and entry.get("native_address_hrp") == "txpi"
            and entry.get("rpc_genesis_byte_order") == "native"
            and entry.get("native_transaction_version") == 7
            and entry.get("extension_signing_enabled") is False,
            "public testnet requires native RPC order, txpi, v7 and disabled extension signing")
    for field in ("source_commit", "source_tree"):
        value = entry.get(field)
        require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value) and value != "0" * 40,
                f"public testnet requires an exact {field}")
    for field in ("genesis_chronik_hex", "signing_chain_id_hex", "chronik_index_profile_id",
                  "block_1_rpc_hex", "daemon_sha256"):
        value = entry.get(field)
        require(hash32(value) and value != "0" * 64, f"public testnet requires an exact {field}")
    native = entry["genesis_chronik_hex"]
    chain = entry["signing_chain_id_hex"]
    checkpoint = entry["block_1_rpc_hex"]
    require(checkpoint != native, "public testnet block 1 must differ from genesis")
    require(entry["chronik_index_profile_id"] == H("Lotus/v2/header/body", bytes.fromhex(native)).hex(),
            "public testnet Chronik profile does not bind the genesis")
    return {
        "status": "implemented-testnet",
        "owner_approved": True,
        "release_eligible": True,
        "rpc_network": entry["rpc_network"],
        "native_address_hrp": entry["native_address_hrp"],
        "native_transaction_version": entry["native_transaction_version"],
        **identity_fields(native, chain, entry["rpc_genesis_byte_order"]),
        **{field: entry[field] for field in ("source_commit", "source_tree", "daemon_sha256",
                                             "chronik_index_profile_id", "block_1_rpc_hex")},
    }


def build_registry(inputs):
    require(inputs["schema"] == "lotus-v2/network-profile-inputs/1", "unknown inputs schema")
    regtest = dict(inputs["regtest"])
    regtest_id = regtest.pop("id")
    native = regtest.pop("genesis_chronik_hex")
    order = regtest.pop("rpc_genesis_byte_order")
    require(regtest["status"] == "implemented-regtest", "regtest must be implemented")
    require(regtest["signing_chain_id_hex"] == "0" * 64, "expected ordinary regtest ChainID")
    regtest.update(identity_fields(native, regtest["signing_chain_id_hex"], order))
    regtest["chronik_index_profile_id"] = H("Lotus/v2/header/body", bytes.fromhex(native)).hex()
    profiles = {regtest_id: regtest}
    artifacts = {}
    for entry in inputs["devnets"]:
        name = entry["id"]
        require(re.fullmatch(r"lotus-v2-devnet-[a-z0-9]+(?:-[a-z0-9]+)+", name) is not None,
                "invalid versioned devnet name")
        require(name not in profiles, "duplicate profile name")
        require(entry["recipe"] == "absolute/1", "unknown genesis recipe")
        time = datetime.fromisoformat(entry["genesis_time"])
        require(time.utcoffset() == timedelta(0) and time.microsecond == 0,
                "genesis time must use whole UTC seconds")
        artifact = build_absolute_v1(name, entry["genesis_time"])
        artifacts[name] = artifact
        profiles[name] = {
            "status": "retired-devnet",
            "source_commit": None,
            "rpc_network": entry["rpc_network"],
            **identity_fields(artifact["genesis_id"], artifact["chain_id"],
                              entry["rpc_genesis_byte_order"]),
            "native_address_hrp": entry["native_address_hrp"],
            "development_profile_digest_hex": artifact["profile_digest"],
            "native_transaction_version": 7,
        }
    require(artifacts, "a devnet revision is required")
    active = {"regtest": regtest_id, "devnet": next(reversed(artifacts))}
    profiles[active["devnet"]]["status"] = "draft-owner-ratification-required"
    for entry in inputs.get("testnets", []):
        name = entry["id"]
        require(re.fullmatch(r"lotus-v2-public-testnet-[1-9][0-9]*", name) is not None,
                "invalid versioned public testnet name")
        require(name not in profiles, "duplicate profile name")
        profile = qualified_testnet(entry)
        if "testnet" in active:
            profiles[active["testnet"]].update(status="retired-testnet", release_eligible=False)
        active["testnet"] = name
        profiles[name] = profile
    for field in ("caip2", "genesis_chronik_hex", "signing_chain_id_hex",
                  "chronik_index_profile_id", "block_1_rpc_hex"):
        values = [profile[field] for profile in profiles.values() if field in profile]
        require(len(set(values)) == len(values),
                f"duplicate {field} across network revisions")
    return {
        "schema": "lotus-v2/network-profiles/1",
        "caip2_derivation": "bip122:first-32-lowercase-hex-of-rpc-getblockhash-0",
        "active_profiles": active,
        "profiles": profiles,
    }, {"schema": "lotus-v2/devnet-genesis/1", "revisions": artifacts}


def make_vectors(registry):
    active = registry["active_profiles"]
    rid, did = active["regtest"], active["devnet"]
    profiles = registry["profiles"]
    reg, dev = profiles[rid], profiles[did]
    rpc = reg["genesis_rpc_hex"]
    other_genesis = rpc[:-1] + ("0" if rpc[-1] != "0" else "1")
    reversed_dev_genesis = reverse_hash(dev["genesis_rpc_hex"])
    zero = reg["signing_chain_id_hex"]
    dev_chain = dev["signing_chain_id_hex"]
    vectors = []

    def add(name, profile, overrides, rejection=None):
        vector = {"name": name, "profile": profile, "observation_overrides": overrides}
        if rejection:
            vector["reject"] = rejection
        else:
            vector["extension_signing_enabled"] = False
        vectors.append(vector)

    add("pinned regtest", rid, {})
    add("proposed devnet, signing disabled", did, {})
    add("devnet CAIP-2 paired with regtest signing domain", did, {
        "rpc_signing_chain_id_hex": zero, "chronik_signing_chain_id_hex": zero,
    }, "signing ChainID differs from profile")
    add("wrong-order devnet CAIP-2", did, {
        "caip2": "bip122:" + reversed_dev_genesis[:32],
    }, "noncanonical CAIP-2")
    add("unbound regtest alias", rid, {"caip2": "bip122:xpi-regtest"}, "noncanonical CAIP-2")
    add("same CAIP-2 reference with different full genesis", rid, {
        "genesis_rpc_hex": other_genesis,
        "genesis_chronik_hex": rpc_hash(other_genesis, reg["rpc_genesis_byte_order"]),
    }, "genesis differs from profile")
    add("Chronik bytes in RPC display order", rid,
        {"genesis_chronik_hex": rpc}, "genesis byte order or endpoint mismatch")
    add("RPC and Chronik come from different networks", rid, {
        "genesis_chronik_hex": dev["genesis_chronik_hex"],
    }, "genesis byte order or endpoint mismatch")
    add("two signing ChainIDs from independent endpoints", rid, {
        "chronik_signing_chain_id_hex": dev_chain,
    }, "signing ChainID endpoint mismatch")
    add("both endpoints reverse the signing ChainID", did, {
        "rpc_signing_chain_id_hex": reverse_hash(dev_chain),
        "chronik_signing_chain_id_hex": reverse_hash(dev_chain),
    }, "signing ChainID differs from profile")
    add("genesis matches but Chronik is still catching up", rid,
        {"chronik_ready": False}, "Chronik is not ready")
    add("absent signing ChainID", rid,
        {"chronik_signing_chain_id_hex": None}, "invalid signing ChainID encoding")
    add("wrong-order devnet RPC genesis", did,
        {"genesis_rpc_hex": reversed_dev_genesis}, "genesis byte order or endpoint mismatch")
    for name, retired in profiles.items():
        if retired["status"] == "retired-devnet":
            add(f"retired network {name} presented as active devnet", did, {
                "genesis_rpc_hex": retired["genesis_rpc_hex"],
                "genesis_chronik_hex": rpc_hash(retired["genesis_rpc_hex"],
                                               dev["rpc_genesis_byte_order"]),
                "rpc_signing_chain_id_hex": retired["signing_chain_id_hex"],
                "chronik_signing_chain_id_hex": retired["signing_chain_id_hex"],
                "caip2": retired["caip2"],
            }, "genesis differs from profile")
    if "testnet" in active:
        tid = active["testnet"]
        add("qualified public testnet, extension signing disabled", tid, {})
        for name, retired in profiles.items():
            if retired["status"] == "retired-testnet":
                add(f"retired network {name} presented as active testnet", tid,
                    reference_observation(retired), "genesis differs from profile")
    return {"schema": "lotus-v2/network-identity-vectors/1", "vectors": vectors}


def guard_revision_history(previous, registry):
    fields = ("genesis_rpc_hex", "genesis_chronik_hex", "signing_chain_id_hex", "caip2",
              "development_profile_digest_hex", "rpc_genesis_byte_order",
              "native_transaction_version", "block_1_rpc_hex", "chronik_index_profile_id",
              "native_address_hrp", "rpc_network")
    for prefix in ("lotus-v2-devnet-", "lotus-v2-public-testnet-"):
        historical = [name for name in previous["profiles"] if name.startswith(prefix)]
        current_ids = [name for name in registry["profiles"] if name.startswith(prefix)]
        require(current_ids[:len(historical)] == historical,
                f"keep {prefix} history in order and append new revisions")
    for name, old in previous["profiles"].items():
        current = registry["profiles"].get(name)
        require(current is not None, f"retain historical profile {name}")
        require(all(old.get(field) == current.get(field) for field in fields),
                f"identity or consensus parameters changed under {name}; append a new revision")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, default=PROFILE_DIR / "inputs.json")
    parser.add_argument("--out", type=Path, default=PROFILE_DIR)
    parser.add_argument("--previous", type=Path, help="trusted base registry for revision checks")
    parser.add_argument("--check", action="store_true", help="reject stale or missing generated files")
    args = parser.parse_args()
    try:
        registry, genesis = build_registry(load_json(args.inputs))
        previous = args.previous or (args.out / "v1.json")
        if args.previous is not None or previous.is_file():
            guard_revision_history(load_json(previous), registry)
        for filename, data in {
            "v1.json": registry,
            "v1-vectors.json": make_vectors(registry),
            "devnet-genesis-v1.json": genesis,
        }.items():
            output = args.out / filename
            rendered = json.dumps(data, indent=2) + "\n"
            if args.check:
                require(output.read_text() == rendered, f"stale generated file {output}")
            else:
                output.write_text(rendered)
        return 0
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"profile generation failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
