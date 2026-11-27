#!/usr/bin/env python3
"""Verify saved Rapture ordinary-regtest evidence. Performs no network calls."""

import argparse
import hashlib
import json
from pathlib import Path
import runpy
import sys

ROOT = Path(__file__).resolve().parents[3]
REGISTRY = ROOT / "docs/lotus-v2/network-profiles/v1.json"
RELEASE = ROOT / "daemon/releases/v2/prepare.py"


def read(path):
    with path.open("rb") as stream:
        return json.load(stream)


def hash_bytes(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_parity(snapshot, direct, routed, profile):
    require(direct.get("version") == 2 and routed.get("version") == 2,
            "expected native Chronik v2 captures")
    require(direct.get("ready") is True and routed.get("ready") is True,
            "Chronik was unready")
    for observed in (direct, routed):
        anchor = observed["snapshot"]
        require(anchor["chain_id"] == profile["signing_chain_id_hex"],
                "Chronik signing domain differs from the generated profile")
        require(anchor["profile_id"] == profile["chronik_index_profile_id"],
                "Chronik index profile differs from the generated profile")
        require(anchor["height"] == str(snapshot["height"]) and
                anchor["tip"] == bytes.fromhex(snapshot["tip_rpc_hex"])[::-1].hex(),
                "Chronik tip differs from the RPC/native restart anchor")
    require(direct["snapshot"] == routed["snapshot"],
            "direct and relay-routed Chronik disagree")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", required=True, type=Path)
    parser.add_argument("--binaries", required=True, type=Path)
    parser.add_argument("--before", required=True, type=Path)
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--direct", type=Path)
    parser.add_argument("--routed", type=Path)
    args = parser.parse_args()
    require(bool(args.direct) == bool(args.routed), "supply both direct and routed captures")

    release = runpy.run_path(str(RELEASE))
    build = read(args.build)
    registry = read(REGISTRY)
    require(registry["schema"] == "lotus-v2/network-profiles/1", "wrong registry schema")
    profile_id = registry["active_profiles"]["regtest"]
    profile = registry["profiles"][profile_id]
    require(profile["status"] == "implemented-regtest" and
            profile["rpc_genesis_byte_order"] == "reverse-native" and
            profile["extension_signing_enabled"] is False,
            "this check is limited to generated ordinary regtest")
    require(build["profile"] == profile_id and build["source"] ==
            {"commit": profile["source_commit"], "tree": profile["source_tree"]},
            "daemon source commit or tree differs from the generated profile")
    release["check_build"](build, args.binaries)
    snapshot = release["check_receipt"](profile_id, profile, args.before, args.after, True)
    receipt_hash = hash_bytes(args.before)
    require(receipt_hash == hash_bytes(args.after), "restart capture bytes changed")
    if build["schema"] == "lotus-v2/private-macos-review/1":
        require(build["instance"] == snapshot and build["before_after_receipt_sha256"] == receipt_hash,
                "restart receipt differs from the reviewed macOS build")
    else:
        require(build["schema"] == "lotus-v2/private-linux-build/1", "unknown reviewed build record")
        require(build.get("registry_sha256") == hash_bytes(REGISTRY), "build record registry digest differs")
        require(build.get("restart_receipt_sha256") == receipt_hash, "build record restart digest differs")

    if args.direct:
        check_parity(snapshot, read(args.direct), read(args.routed), profile)
    print(json.dumps({
        "mode": "saved-runtime-binding" if args.direct else "saved-daemon-binding",
        "profile": profile_id,
        "registry_sha256": hash_bytes(REGISTRY),
        "source": build["source"],
        "sha256": build["sha256"],
        "restart_receipt_sha256": receipt_hash,
        "block_1_rpc_hex": snapshot["block_1_rpc_hex"],
        "tip_rpc_hex": snapshot["tip_rpc_hex"],
        "browser_or_payment_exercised": False,
    }, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (KeyError, TypeError, ValueError, OSError) as error:
        print(f"Rapture evidence rejected: {error}", file=sys.stderr)
        sys.exit(1)
