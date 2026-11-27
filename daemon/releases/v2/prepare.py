#!/usr/bin/env python3
"""Validate V2 release pins and assemble artifact-only rehearsals."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[3]
REGISTRY = ROOT / "docs/lotus-v2/network-profiles/v1.json"
DAEMON_BINARIES = ("lotusd", "lotus-cli")
RELEASE_BINARIES = (*DAEMON_BINARIES, "lotus-seeder")
HEX40 = r"[0-9a-f]{40}"
HEX64 = r"[0-9a-f]{64}"
TAG = r"lotus-v2-(?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_text())


def git(path, *args):
    return subprocess.check_output(("git", "-C", str(path), *args), text=True).strip()


def fields(profile_id, profile):
    return {
        "profile": profile_id,
        "caip2": profile["caip2"],
        "genesis_rpc_hex": profile["genesis_rpc_hex"],
        "genesis_chronik_hex": profile["genesis_chronik_hex"],
        "rpc_signing_chain_id_hex": profile["signing_chain_id_hex"],
        "chronik_signing_chain_id_hex": profile["signing_chain_id_hex"],
        "chronik_index_profile_id": profile["chronik_index_profile_id"],
        "native_address_hrp": profile["native_address_hrp"],
        "chronik_ready": True,
        "extension_signing_enabled": False,
    }


def check_receipt(profile_id, profile, before_path, after_path, require_mined):
    before, after = read(before_path), read(after_path)
    require(before == after, "identity or persisted tip changed after restart")
    require(type(before.get("height")) is int and before["height"] >= 0, "invalid restart height")
    for key, value in fields(profile_id, profile).items():
        require(before.get(key) == value, f"wrong restart identity field {key}")
    require(re.fullmatch(HEX64, before["tip_rpc_hex"]), "invalid restart tip")
    if require_mined:
        require(before["height"] >= 1 and re.fullmatch(HEX64, before["block_1_rpc_hex"]),
                "regtest receipt needs a mined block on its preserved volume")
    return before


def check_build(build, binaries, names):
    require(build["platform"] in ("darwin/arm64", "linux/amd64"), "unsupported build platform")
    for key in ("commit", "tree"):
        require(re.fullmatch(HEX40, build["source"][key]), f"invalid source {key}")
    require(set(build["sha256"]) == set(names), "expect executable SHA-256 values for " + ", ".join(names))
    for name in names:
        require(sha256(binaries / name) == build["sha256"][name], f"wrong hash for {name}")


def verify_source(name, source):
    repo = ROOT / source["path"]
    gitlink = git(ROOT, "ls-tree", "HEAD", source["path"]).split()
    require(gitlink[:3] == ["160000", "commit", source["pin"]], f"{name}: wrong committed gitlink")
    require(git(repo, "rev-parse", "HEAD") == source["pin"], f"{name}: wrong checkout commit")
    require(git(repo, "rev-parse", "HEAD^{tree}") == source["tree"], f"{name}: wrong checkout tree")
    require(not git(repo, "status", "--porcelain"), f"{name}: source checkout is dirty")
    return repo


def preflight(manifest, tag):
    require(manifest["schema"] == "lotus-v2/release/2", "wrong release manifest schema")
    require(re.fullmatch(TAG, tag) and manifest["tag"] == tag, "wrong V2 tag")
    require(manifest["platform"] == "linux/amd64", "wrong V2 release platform")
    require(sha256(REGISTRY) == manifest["registry_sha256"], "profile registry digest changed")
    pins = read(ROOT / "daemon/sources.json")["sources"]
    for name, key, branch in (("v2", "source", "main"), ("ecash", "shared", "ecashd")):
        source = pins[name]
        require(source["branch"] == branch and source["state"] == "stacked",
                f"{name}: wrong admitted branch or source state")
        require(manifest[key] == {"commit": source["pin"], "tree": source["tree"]},
                f"{name}: release does not match source ledger")
        repo = verify_source(name, source)
        git(repo, "merge-base", "--is-ancestor", source["pin"], f"refs/remotes/origin/{branch}")
    image = manifest["toolchain"]
    require(re.fullmatch(r"ghcr[.]io/givelotus/lotus-v2-toolchain@sha256:" + HEX64, image),
            "use the approved immutable V2 compiler image")
    require(set(manifest["sha256"]) == set(RELEASE_BINARIES) and
            all(re.fullmatch(HEX64, digest) for digest in manifest["sha256"].values()),
            "pin all three qualified Linux executable hashes")

    registry = read(REGISTRY)
    require(registry["schema"] == "lotus-v2/network-profiles/1", "wrong generated registry schema")
    active = registry["active_profiles"]
    profile_id = manifest["profile"]
    network = manifest["network"]
    require(network in ("public-testnet", "mainnet") and active.get(network) == profile_id,
            "the registry has no active profile for this release network")
    profile = registry["profiles"][profile_id]
    require(profile["status"] == f"qualified-{network}" and
            profile["source_commit"] == manifest["source"]["commit"] and
            profile["source_tree"] == manifest["source"]["tree"],
            "launch profile is draft or qualified against another source")
    require(profile["extension_signing_enabled"] is False, "Browser Connect signing must stay disabled")
    require(profile["rpc_network"] and profile["native_address_hrp"], "incomplete launch profile")
    for key in ("genesis_rpc_hex", "genesis_chronik_hex", "signing_chain_id_hex", "chronik_index_profile_id"):
        require(re.fullmatch(HEX64, profile[key]), f"invalid launch identity field {key}")
    require(profile["signing_chain_id_hex"] != "0" * 64, "use a distinct launch signing domain")
    require(profile["caip2"] == "bip122:" + profile["genesis_rpc_hex"][:32], "wrong launch CAIP-2")
    require(manifest["regtest_profile"] == active["regtest"], "wrong active qualification regtest")

    # This receipt binds launch identity from the daemon restart to the full
    # Linux build, including the seeder executable.
    receipt_path = ROOT / "daemon/releases/v2/launch-restart.json"
    require(sha256(receipt_path) == manifest["launch_receipt_sha256"], "launch receipt digest changed")
    receipt = read(receipt_path)
    require(receipt["schema"] == "lotus-v2/launch-restart/2" and receipt["platform"] == manifest["platform"],
            "launch restart receipt used a different platform or schema")
    require(receipt["source"] == manifest["source"] and receipt["sha256"] == manifest["sha256"],
            "launch restart receipt used a different build")
    require(receipt["peer_network_disabled"] is True and receipt["persistent_volume"] is True,
            "launch receipt needs an isolated same-volume restart")
    for key, value in fields(profile_id, profile).items():
        require(receipt["before"].get(key) == value, f"wrong launch identity field {key}")
    require(receipt["before"] == receipt["after"], "launch profile changed after restart")
    snapshot = receipt["before"]
    require(type(snapshot.get("height")) is int and snapshot["height"] >= 0 and
            re.fullmatch(HEX64, snapshot["tip_rpc_hex"]), "invalid launch restart tip")
    if snapshot["height"] == 0:
        require(snapshot["tip_rpc_hex"] == profile["genesis_rpc_hex"], "wrong launch genesis tip")
    return image


def package_release_binaries(build, binaries, license_file, archive_path, seeder_asset):
    prefix = f'lotusd-{build["source"]["commit"][:12]}-{build["platform"].replace("/", "-")}'
    payloads = {"COPYING": license_file.read_bytes()}
    for name in RELEASE_BINARIES:
        data = (binaries / name).read_bytes()
        require(hashlib.sha256(data).hexdigest() == build["sha256"][name], f"wrong hash for {name}")
        payloads[name] = data
    payloads["SHA256SUMS"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in sorted(payloads.items())
    ).encode("ascii")
    with archive_path.open("xb") as output:
        with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as compressed:
            with tarfile.open(mode="w|", fileobj=compressed, format=tarfile.USTAR_FORMAT) as archive:
                for name, data in sorted(payloads.items()):
                    info = tarfile.TarInfo(f"{prefix}/{name}")
                    info.size = len(data)
                    info.mode = 0o755 if name in RELEASE_BINARIES else 0o644
                    archive.addfile(info, io.BytesIO(data))
    seeder_asset.write_bytes(payloads["lotus-seeder"])
    seeder_asset.chmod(0o755)


def package(build_path, binaries, output, license_file, profile_id, before, after, manifest=None, seeder_help=None):
    build = read(build_path)
    full_build = manifest is not None or build["schema"] == "lotus-v2/private-linux-build/2"
    check_build(build, binaries, RELEASE_BINARIES if full_build else DAEMON_BINARIES)
    if full_build:
        require(build["platform"] == "linux/amd64", "the seeder release requires Linux amd64")
        require(seeder_help is not None, "the seeder CLI smoke receipt is required")
        help_text = seeder_help.read_bytes()
        require(re.search(rb"(?m)^Usage: lotus-seeder(?:[ \t]|$)", help_text)
                and b"-host=<host>" in help_text and b"-ns=<ns>" in help_text,
                "the seeder CLI smoke receipt is missing expected help")
    profile = read(REGISTRY)["profiles"][profile_id]
    require(profile["extension_signing_enabled"] is False, "refusing a signing-enabled profile")
    snapshot = check_receipt(profile_id, profile, before, after, require_mined=True)
    if manifest is None:
        require(build["profile"] == profile_id and profile["source_commit"] == build["source"]["commit"]
                and profile["source_tree"] == build["source"]["tree"],
                "private rehearsal needs the reviewed profile build")
        require(build["instance"] == snapshot and sha256(before) == build["before_after_receipt_sha256"]
                and sha256(after) == build["before_after_receipt_sha256"],
                "private rehearsal needs the reviewed restart receipt")
    output.mkdir()
    archive = output / ("lotus-v2-private-rehearsal.tar.gz" if manifest is None else
                        manifest["tag"] + "-linux-amd64.tar.gz")
    if full_build:
        package_release_binaries(build, binaries, license_file, archive, output / "lotus-seeder")
        (output / "seeder-help.txt").write_bytes(help_text)
    else:
        subprocess.run((sys.executable, ROOT / "daemon/releases/v2-private/package.py",
                        build_path, binaries, license_file, archive), check=True)
    (output / "build.json").write_bytes(build_path.read_bytes())
    (output / "regtest-restart.json").write_bytes(before.read_bytes())
    if manifest is not None:
        launch_profile = read(REGISTRY)["profiles"][manifest["profile"]]
        (output / "launch-profile.json").write_text(
            json.dumps({"id": manifest["profile"], **launch_profile}, indent=2) + "\n")
        (output / "launch-restart.json").write_bytes(
            (ROOT / "daemon/releases/v2/launch-restart.json").read_bytes())
    files = sorted(output.iterdir())
    (output / "SHA256SUMS").write_text("".join(f"{sha256(path)}  {path.name}\n" for path in files))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    pin = sub.add_parser("preflight")
    pin.add_argument("manifest", type=Path)
    pin.add_argument("tag")
    for name in ("rehearse", "package"):
        cmd = sub.add_parser(name)
        cmd.add_argument("manifest", type=Path)
        cmd.add_argument("binaries", type=Path)
        cmd.add_argument("license", type=Path)
        cmd.add_argument("before", type=Path)
        cmd.add_argument("after", type=Path)
        cmd.add_argument("output", type=Path)
        cmd.add_argument("--seeder-help", type=Path, help="help output from the exact offline seeder build")
    args = parser.parse_args()
    try:
        build = read(args.manifest)
        if args.command == "preflight":
            print(preflight(build, args.tag))
        else:
            release = build if args.command == "package" else None
            if release:
                preflight(release, release["tag"])
            profile_id = build["regtest_profile"] if release else build["profile"]
            package(args.manifest, args.binaries, args.output, args.license, profile_id,
                    args.before, args.after, release, args.seeder_help)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
