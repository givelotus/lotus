#!/usr/bin/env python3
"""Check a provisional Lotus V2 daemon on loopback without granting admission."""

import argparse
import http.client
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "tools"))
from check_network_identity import check_node, hash32, load_json, require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True)
    parser.add_argument("--caip2", required=True)
    parser.add_argument("--rpc-port", type=int, required=True)
    parser.add_argument("--chronik-port", type=int, required=True)
    parser.add_argument("--cookie", type=Path, required=True)
    parser.add_argument("--checkpoint", help="trusted RPC display hash for block 1")
    parser.add_argument("--match-receipt", type=Path, help="require an identical prior receipt")
    args = parser.parse_args()
    try:
        review = load_json(HERE / "profiles-v1.json")
        require(review["schema"] == "lotus-v2/release-testnet-review/1", "unknown review schema")
        profile = review["profiles"].get(args.profile)
        require(profile is not None and profile["status"] == "provisional-daemon",
                "select a provisional daemon profile")
        require(all(0 < port <= 65535 for port in (args.rpc_port, args.chronik_port)),
                "valid loopback ports required")
        require(args.checkpoint is None or hash32(args.checkpoint), "invalid block-1 checkpoint")
        receipt = {
            **check_node(args, profile, allow_provisional=True),
            "owner_approved": False,
            "release_eligible": False,
            "profile_status": profile["status"],
        }
        if args.match_receipt:
            require(receipt == load_json(args.match_receipt), "identity or persisted tip changed")
        print(json.dumps(receipt, indent=2, sort_keys=True))
        return 0
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException) as error:
        print(f"private identity check failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
