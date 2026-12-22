#!/usr/bin/env python3
"""Boot two isolated Lotus V2 -testnet nodes and compare RPC, P2P and Chronik."""

import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import urlopen


def wait_for(probe, timeout, label):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = probe()
        if result:
            return result
        time.sleep(0.2)
    raise RuntimeError(f"Timed out waiting for {label}")


class Node:
    def __init__(self, args, root, ports, cleanup):
        self.number = root.name
        self.p2p, rpc, self.chronik = ports
        root.mkdir()
        config = root / "empty.conf"
        config.touch()
        self.settings = [f"-datadir={root}", f"-conf={config}", "-testnet", f"-rpcport={rpc}"]
        self.cli = args.cli
        self.log_path = root / "startup.log"
        self.args = args
        log = cleanup.enter_context(self.log_path.open("wb"))
        self.process = subprocess.Popen([
            args.daemon, *self.settings, "-server=1", "-disablewallet=1",
            "-listen=1", f"-bind=127.0.0.1:{self.p2p}",
            "-rpcbind=127.0.0.1", "-rpcallowip=127.0.0.1",
            "-discover=0", "-dnsseed=0", "-fixedseeds=0", "-listenonion=0",
            "-chronik=1", f"-chronikbind=127.0.0.1:{self.chronik}",
        ], stdout=log, stderr=subprocess.STDOUT)
        cleanup.callback(self.stop)

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()

    def rpc(self, *command, retry=False):
        if self.process.poll() is not None:
            log = self.log_path.read_text(errors="replace")
            raise RuntimeError(f"Node {self.number} exited {self.process.returncode}\n{log[-4500:].strip()}")
        result = subprocess.run(
            [self.cli, *self.settings, *command], capture_output=True, text=True, timeout=5,
        )
        if result.returncode:
            if retry:
                return None
            raise RuntimeError(f"Node {self.number} {' '.join(command)}: {result.stderr.strip()}")
        return result.stdout.strip()

    def fields(self):
        chain = json.loads(self.rpc("getblockchaininfo"))
        network = json.loads(self.rpc("getnetworkinfo"))
        genesis = self.rpc("getblockhash", "0")
        if chain["chain"] != "test" or chain["blocks"] != 0 or not network["networkactive"]:
            raise RuntimeError(f"Node {self.number} did not start at testnet genesis with P2P enabled")
        if genesis != self.args.genesis:
            raise RuntimeError(f"Node {self.number} reported {genesis}, expected {self.args.genesis}")
        discovery = json.loads(self.rpc("getchainconfig"))
        identity = discovery["chain"]
        if (identity["kind"], identity["network"], identity["genesis"], identity["chainid"]) != (
            "lotus-v2", "test", genesis, self.args.signing_chain_id,
        ):
            raise RuntimeError(f"Node {self.number} reported a different Lotus V2 network identity")
        if discovery["address"].get("nativehrp") != self.args.address_prefix:
            raise RuntimeError(f"Node {self.number} reported a different native address prefix")
        return {
            "chain": chain["chain"], "genesis": genesis,
            "signing_chain_id": identity["chainid"],
            "native_address_prefix": self.args.address_prefix,
            "network_active": network["networkactive"],
        }

    def chronik_at_genesis(self):
        try:
            with urlopen(f"http://127.0.0.1:{self.chronik}/blockchain-info", timeout=3) as response:
                payload = response.read(1024)
        except (URLError, TimeoutError):
            return False
        # BlockchainInfo field 1 is a 32-byte little-endian hash. Proto3
        # normally omits the default height of zero but may encode it explicitly.
        expected = b"\x0a\x20" + bytes.fromhex(self.args.chronik_genesis)
        if payload not in (expected, expected + b"\x10\x00"):
            raise RuntimeError(f"Node {self.number} Chronik tip does not match the expected genesis")
        return True

    def peers(self):
        return [p for p in json.loads(self.rpc("getpeerinfo")) if p.get("version", 0) > 0]


def loopback_ports(count):
    with ExitStack() as stack:
        sockets = [stack.enter_context(socket.socket()) for _ in range(count)]
        for sock in sockets:
            sock.bind(("127.0.0.1", 0))
        return [sock.getsockname()[1] for sock in sockets]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("daemon", type=Path)
    parser.add_argument("cli", type=Path)
    parser.add_argument("--genesis", required=True, help="expected testnet genesis in RPC display order")
    parser.add_argument("--chronik-genesis", required=True, help="expected testnet genesis in Chronik wire order")
    parser.add_argument("--signing-chain-id", required=True, help="expected testnet signing ChainID")
    parser.add_argument("--address-prefix", required=True, help="expected native testnet address prefix")
    args = parser.parse_args()
    for name in ("genesis", "chronik_genesis", "signing_chain_id"):
        if not re.fullmatch(r"[a-f0-9]{64}", getattr(args, name)):
            parser.error(f"--{name.replace('_', '-')} must be 64 lowercase hex characters")
    args.daemon, args.cli = args.daemon.resolve(), args.cli.resolve()
    for executable in (args.daemon, args.cli):
        if not executable.is_file() or not os.access(executable, os.X_OK):
            parser.error(f"not an executable file: {executable}")

    with args.daemon.open("rb") as binary:
        digest = hashlib.file_digest(binary, "sha256").hexdigest()
    try:
        with tempfile.TemporaryDirectory(prefix="lotus-testnet-checkpoint-") as root, ExitStack() as cleanup:
            ports = loopback_ports(6)
            nodes = []
            for index in range(2):
                node = Node(args, Path(root) / str(index), ports[index * 3:index * 3 + 3], cleanup)
                wait_for(lambda: node.rpc("getblockhash", "0", retry=True), 30, f"node {index} RPC")
                nodes.append(node)
            reports = [node.fields() for node in nodes]
            for node, report in zip(nodes, reports, strict=True):
                report["chronik_at_genesis"] = wait_for(node.chronik_at_genesis, 15, f"node {node.number} Chronik")
            nodes[1].rpc("addnode", f"127.0.0.1:{nodes[0].p2p}", "onetry")
            for node, report in zip(nodes, reports, strict=True):
                peers = wait_for(node.peers, 20, f"node {node.number} P2P version handshake")
                report["peer_protocol_versions"] = [p["version"] for p in peers]
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"Testnet checkpoint failed for SHA-256 {digest}: {error}\n")
    print(json.dumps({"lotusd_sha256": digest, "nodes": reports}, indent=2))


if __name__ == "__main__":
    main()
