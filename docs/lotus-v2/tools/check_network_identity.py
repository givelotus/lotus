#!/usr/bin/env python3
"""Verify Lotus V2 identity via loopback RPC and native Chronik, or run vectors."""

import argparse
import base64
import http.client
import json
from pathlib import Path
import re
import sys


PROFILE_DIR = Path(__file__).resolve().parent.parent / "network-profiles"
MAX_RESPONSE = 256 * 1024


class IdentityError(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise IdentityError(reason)


def hash32(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def reverse_hash(value):
    require(hash32(value), "invalid block hash")
    return bytes.fromhex(value)[::-1].hex()


def rpc_hash(wire, order):
    require(order in ("native", "reverse-native"), "unknown block hash byte order")
    return wire if order == "native" else reverse_hash(wire)


def validate_identity(profile, observed):
    rpc = observed.get("genesis_rpc_hex")
    wire = observed.get("genesis_chronik_hex")
    rpc_chain = observed.get("rpc_signing_chain_id_hex")
    chronik_chain = observed.get("chronik_signing_chain_id_hex")
    require(hash32(rpc) and hash32(wire), "invalid genesis encoding")
    require(rpc_hash(wire, profile["rpc_genesis_byte_order"]) == rpc,
            "genesis byte order or endpoint mismatch")
    require(rpc == profile["genesis_rpc_hex"], "genesis differs from profile")
    require(hash32(rpc_chain) and hash32(chronik_chain), "invalid signing ChainID encoding")
    require(rpc_chain == chronik_chain, "signing ChainID endpoint mismatch")
    require(rpc_chain == profile["signing_chain_id_hex"], "signing ChainID differs from profile")
    caip2 = observed.get("caip2")
    require(caip2 == "bip122:" + rpc[:32] == profile["caip2"], "noncanonical CAIP-2")
    require(observed.get("chronik_ready") is True, "Chronik is not ready")
    return profile["extension_signing_enabled"] is True


def load_json(path):
    return json.loads(path.read_text())


def load_profiles():
    registry = load_json(PROFILE_DIR / "v1.json")
    require(registry["schema"] == "lotus-v2/network-profiles/1", "unknown profile schema")
    profiles = registry["profiles"]
    for profile in profiles.values():
        validate_identity(profile, reference_observation(profile))
    return profiles


def reference_observation(profile):
    return {
        "genesis_rpc_hex": profile["genesis_rpc_hex"],
        "genesis_chronik_hex": profile["genesis_chronik_hex"],
        "rpc_signing_chain_id_hex": profile["signing_chain_id_hex"],
        "chronik_signing_chain_id_hex": profile["signing_chain_id_hex"],
        "caip2": profile["caip2"],
        "chronik_ready": True,
    }


def check_vectors(profiles):
    document = load_json(PROFILE_DIR / "v1-vectors.json")
    require(document["schema"] == "lotus-v2/network-identity-vectors/1", "unknown vector schema")
    for vector in document["vectors"]:
        profile = profiles[vector["profile"]]
        observation = reference_observation(profile) | vector["observation_overrides"]
        try:
            signing_enabled = validate_identity(profile, observation)
        except IdentityError as error:
            require(str(error) == vector.get("reject"), f"{vector['name']}: {error}")
        else:
            require("reject" not in vector, f"{vector['name']}: expected rejection")
            require(signing_enabled is vector["extension_signing_enabled"], vector["name"])
    print(f"{len(document['vectors'])} identity vectors passed")


def request(port, route, payload=None, auth=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    headers = {}
    if auth:
        headers["Authorization"] = "Basic " + base64.b64encode(auth).decode("ascii")
        headers["Content-Type"] = "application/json"
    try:
        conn.request("POST" if payload is not None else "GET", route, payload, headers)
        response = conn.getresponse()
        require(response.status == 200, f"{route}: HTTP {response.status}")
        body = response.read(MAX_RESPONSE + 1)
        require(len(body) <= MAX_RESPONSE, f"{route}: response too large")
        return body
    finally:
        conn.close()


def rpc(port, auth, method, *params):
    body = json.dumps({"jsonrpc": "1.0", "id": method, "method": method, "params": params})
    response = json.loads(request(port, "/", body, auth))
    require(response["id"] == method and response["error"] is None, f"{method} failed")
    return response["result"]


def read_varint(buf, offset):
    value = 0
    for shift in range(0, 70, 7):
        require(offset < len(buf), "truncated Chronik protobuf")
        byte = buf[offset]
        offset += 1
        require(shift < 63 or byte <= 1, "invalid Chronik protobuf varint")
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise IdentityError("invalid Chronik protobuf varint")


def protobuf_fields(buf):
    fields = {}
    offset = 0
    while offset < len(buf):
        tag, offset = read_varint(buf, offset)
        number, wire_type = divmod(tag, 8)
        require(number != 0, "invalid Chronik protobuf field")
        if wire_type == 0:
            value, offset = read_varint(buf, offset)
        else:
            require(wire_type in (1, 2, 5), "unsupported Chronik protobuf wire type")
            if wire_type == 2:
                size, offset = read_varint(buf, offset)
            else:
                size = 8 if wire_type == 1 else 4
            end = offset + size
            require(end <= len(buf), "truncated Chronik protobuf field")
            value = buf[offset:end]
            offset = end
        fields.setdefault(number, []).append(value)
    return fields


def protobuf_field(fields, number, field_type, default=None):
    values = fields.get(number, [] if default is None else [default])
    require(len(values) == 1 and type(values[0]) is field_type,
            f"missing, repeated or invalid Chronik protobuf field {number}")
    return values[0]


def chronik_block_hash(port, height):
    block = protobuf_fields(request(port, f"/block/{height}"))
    info = protobuf_fields(protobuf_field(block, 1, bytes))
    require(protobuf_field(info, 3, int, default=0) == height, "wrong Chronik block height")
    return protobuf_field(info, 1, bytes).hex()


def check_node(args, profile, *, allow_provisional=False):
    status = profile["status"]
    require(status == "implemented-regtest" or (
        allow_provisional and status == "provisional-daemon"
        and profile["owner_approved"] is False
        and profile["release_eligible"] is False
        and profile["extension_signing_enabled"] is False
    ), "profile has no admitted daemon")
    auth = args.cookie.read_bytes().strip()
    require(b":" in auth, "invalid RPC cookie")
    genesis_rpc = rpc(args.rpc_port, auth, "getblockhash", 0)
    config = rpc(args.rpc_port, auth, "getchainconfig")
    chain_info = rpc(args.rpc_port, auth, "getblockchaininfo")
    network = profile["rpc_network"]
    chain = config["chain"]
    require(config["version"] == 1 and chain["kind"] == "lotus-v2", "unexpected RPC chainconfig")
    require(chain["network"] == chain_info["chain"] == network, "wrong RPC network")
    require(chain["genesis"] == genesis_rpc, "RPC genesis methods disagree")
    require(config["address"]["nativehrp"] == profile["native_address_hrp"], "wrong native HRP")

    status = json.loads(request(args.chronik_port, "/v2/explorer/v1/status"))
    require(status["api_version"] == "1", "unsupported Chronik explorer status version")
    binding = status["binding"]
    require(binding["profile_id"] == profile["chronik_index_profile_id"],
            "wrong Chronik index profile ID")
    genesis_wire = chronik_block_hash(args.chronik_port, 0)
    require(genesis_wire == binding["genesis"], "Chronik genesis methods disagree")
    observation = {
        "genesis_rpc_hex": genesis_rpc,
        "genesis_chronik_hex": genesis_wire,
        "rpc_signing_chain_id_hex": chain["chainid"],
        "chronik_signing_chain_id_hex": binding["chain_id"],
        "caip2": args.caip2,
        "chronik_ready": status["ready"],
    }
    signing = validate_identity(profile, observation)

    chronik_tip = protobuf_fields(request(args.chronik_port, "/blockchain-info"))
    height = chain_info["blocks"]
    tip_rpc = chain_info["bestblockhash"]
    tip_wire = protobuf_field(chronik_tip, 1, bytes).hex()
    order = profile["rpc_genesis_byte_order"]
    require(protobuf_field(chronik_tip, 2, int, default=0) == height
            and rpc_hash(tip_wire, order) == tip_rpc, "RPC and Chronik tips disagree")
    anchor = {"height": str(height), "block_id": tip_wire}
    require(status["indexed_anchor"] == status["authoritative_anchor"] == anchor,
            "Chronik explorer anchors disagree with chain tip")
    native_status = json.loads(request(args.chronik_port, "/v2/status"))
    require(native_status["version"] == 2 and native_status["ready"] is True,
            "native Chronik snapshot is unavailable")
    require(native_status["snapshot"] == {
        "chain_id": binding["chain_id"], "profile_id": binding["profile_id"],
        "tip": tip_wire, "height": str(height),
    }, "native Chronik snapshot disagrees with explorer")

    block_one = None
    if height >= 1:
        block_one = rpc(args.rpc_port, auth, "getblockhash", 1)
        require(hash32(block_one) and (
            rpc_hash(chronik_block_hash(args.chronik_port, 1), order) == block_one
        ), "RPC and Chronik block-1 checkpoints disagree")
    if args.checkpoint is not None:
        require(args.checkpoint == block_one, "operator block-1 checkpoint mismatch")
    return {
        "profile": args.profile,
        **observation,
        "native_address_hrp": profile["native_address_hrp"],
        "chronik_index_profile_id": binding["profile_id"],
        "height": height,
        "tip_rpc_hex": tip_rpc,
        "block_1_rpc_hex": block_one,
        "extension_signing_enabled": signing,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vectors", action="store_true")
    parser.add_argument("--profile")
    parser.add_argument("--caip2")
    parser.add_argument("--rpc-port", type=int)
    parser.add_argument("--chronik-port", type=int)
    parser.add_argument("--cookie", type=Path)
    parser.add_argument("--checkpoint", help="operator-pinned RPC display hash of block 1")
    parser.add_argument("--match-receipt", type=Path, help="require exact equality with a prior receipt")
    args = parser.parse_args()
    try:
        profiles = load_profiles()
        if args.vectors:
            check_vectors(profiles)
            return 0
        require(args.profile in profiles and args.caip2 and args.cookie, "profile, CAIP-2 and cookie required")
        require(all(port is not None and 0 < port <= 65535 for port in
                    (args.rpc_port, args.chronik_port)), "valid loopback ports required")
        require(args.checkpoint is None or hash32(args.checkpoint), "invalid block-1 checkpoint")
        receipt = check_node(args, profiles[args.profile])
        if args.match_receipt:
            require(receipt == load_json(args.match_receipt), "identity or persisted tip changed")
        print(json.dumps(receipt, indent=2, sort_keys=True))
        return 0
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException) as error:
        print(f"identity check failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
