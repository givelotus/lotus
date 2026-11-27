#!/usr/bin/env python3
"""Exercise ordinary V1 wallet payments through both scheduled upgrades on regtest."""
import argparse
import json
from pathlib import Path
import socket
import subprocess
import tempfile


def check_wallet(bin_dir, datadir):
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    common = ["-regtest", f"-datadir={datadir}", f"-rpcport={port}"]

    def rpc(method, *params, wallet=None):
        options = [f"-rpcwallet={wallet}"] if wallet else []
        result = subprocess.check_output(
            [bin_dir / "lotus-cli", *common, *options, method, *map(str, params)],
            text=True,
        ).strip()
        try:
            return json.loads(result)
        except json.JSONDecodeError:
            return result

    node = subprocess.Popen(
        [bin_dir / "lotusd", *common, "-server", "-listen=0", "-networkactive=0",
         "-dnsseed=0", "-discover=0", "-listenonion=0", "-rpcbind=127.0.0.1",
         "-rpcallowip=127.0.0.1", "-printtoconsole=0"],
    )
    second_kings, first_chronicles = 1797886200, 1813587000
    phases = [
        ("before-second-kings", second_kings - 7200, 110, 0, second_kings),
        ("after-second-kings", second_kings + 3600, 12, second_kings, first_chronicles),
        ("after-first-chronicles", first_chronicles + 3600, 12, first_chronicles, None),
    ]
    evidence = []
    try:
        subprocess.run([bin_dir / "lotus-cli", *common, "-rpcwait",
                        "getblockchaininfo"], stdout=subprocess.DEVNULL, timeout=40, check=True)
        for name in ("payer", "recipient"):
            rpc("createwallet", name)
        miner = rpc("getnewaddress", wallet="payer")
        for phase, start, blocks, lower, upper in phases:
            rpc("setmocktime", start)
            rpc("generatetoaddress", blocks, miner)
            tip = rpc("getblockchaininfo")
            mtp = tip["mediantime"]
            if not (lower <= mtp and (upper is None or mtp < upper)):
                raise RuntimeError(f"{phase}: unexpected median time past {mtp}")
            address = rpc("getnewaddress", wallet="recipient")
            txid = rpc("sendtoaddress", address, 1, wallet="payer")
            admitted = txid in rpc("getrawmempool")
            event = dict(phase=phase, height=tip["blocks"], median_time_past=mtp,
                         transaction_id=txid, in_mempool=admitted)
            if upper is None:
                tx = rpc("gettransaction", txid, wallet="payer")
                verdict = rpc("testmempoolaccept", json.dumps([tx["hex"]]))[0]
                received = rpc("getreceivedbyaddress", address, 0, wallet="recipient")
                reason = verdict.get("reject-reason", "")
                if admitted or verdict["allowed"] or "mandatory-script-verify-flag-failed" not in reason or received:
                    raise RuntimeError(f"{phase}: expected the scheduled ordinary-signature rejection")
                event["reject_reason"] = reason
            else:
                if not admitted:
                    raise RuntimeError(f"{phase}: wallet payment missing from mempool")
                rpc("generatetoaddress", 1, miner)
                received = rpc("gettransaction", txid, wallet="recipient")
                if received["amount"] != 1 or received["confirmations"] != 1:
                    raise RuntimeError(f"{phase}: expected recipient confirmation of 1 XPI")
                event.update(amount_xpi=1, confirmations=1)
            evidence.append(event)
    finally:
        node.terminate()
        try:
            node.wait(timeout=30)
        except subprocess.TimeoutExpired:
            node.kill()
            node.wait()
    return evidence


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bin-dir", type=Path, required=True, help="directory containing V1 lotusd and lotus-cli")
    args = parser.parse_args()
    binaries = args.bin_dir.resolve()
    version = subprocess.check_output([binaries / "lotusd", "--version"], text=True).splitlines()[0]
    with tempfile.TemporaryDirectory(prefix="lotus-v1-wallet-epochs-") as datadir:
        print(json.dumps({"version": version, "epochs": check_wallet(binaries, datadir)}, indent=2))
