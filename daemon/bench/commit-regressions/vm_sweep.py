#!/usr/bin/env python3
"""Standalone Linux VM / TeamCity progressive milestone benchmark sweep.

Progressively checks out milestone commits (from vanilla Bitcoin ABC v0.34.6
through ecashd v0.34.6-preview.1 and lotusd v20.0.0), builds with ccache+Ninja,
runs offline IBD replay and/or loopback RPC benchmarks, writes resumable
SWEEP_RESULTS.json + SWEEP_SUMMARY.csv, and renders INFOGRAPHIC.html.
"""
import argparse
import csv
import datetime
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from infographic import render_html

_PARENTS = Path(__file__).resolve().parents
ROOT = _PARENTS[3] if len(_PARENTS) > 3 else _PARENTS[-1]


def tc_escape(text):
    return (str(text).replace("|", "||").replace("'", "|'").replace("\n", "|n")
            .replace("\r", "|r").replace("[", "|[").replace("]", "|]"))


def tc_progress(msg):
    if os.environ.get("TEAMCITY_VERSION"):
        print(f"##teamcity[progressMessage '{tc_escape(msg)}']", flush=True)


def tc_stat(key, val):
    if os.environ.get("TEAMCITY_VERSION"):
        print(f"##teamcity[buildStatisticValue key='{tc_escape(key)}' value='{val}']", flush=True)


def run_cmd(argv, log_path, cwd=None, timeout=7200):
    t0 = time.monotonic()
    with Path(log_path).open("w") as f:
        p = subprocess.run([str(x) for x in argv], stdout=f, stderr=subprocess.STDOUT,
                           cwd=cwd, timeout=timeout)
    return p.returncode, time.monotonic() - t0


def build_milestone(source, build_dir, commit, target, jobs, log_prefix, compat_picks=None):
    subprocess.run(["git", "-C", str(source), "reset", "--hard"], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(source), "checkout", "--detach", commit],
                   check=True, capture_output=True)
    for pick in (compat_picks or []):
        subprocess.run(["git", "-C", str(source), "cherry-pick", "--no-commit", pick],
                       check=True, capture_output=True)
    cmake_flags = [
        "-GNinja", "-S", str(source), "-B", str(build_dir),
        "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_WALLET=OFF", "-DBUILD_QT=OFF",
        "-DBUILD_ZMQ=OFF", "-DBUILD_CLI=ON", "-DBUILD_TX=OFF",
        "-DBUILD_CHRONIK=OFF", "-DBUILD_SEEDER=OFF", "-DENABLE_UPNP=OFF",
        "-DENABLE_NATPMP=OFF", "-DENABLE_MAN=OFF",
        "-DENABLE_SNOWSTORM=OFF", "-DENABLE_HTTP2=OFF", "-DENABLE_WEBTRANSPORT=OFF",
    ]
    if shutil.which("ccache"):
        cmake_flags += ["-DCMAKE_C_COMPILER_LAUNCHER=ccache",
                        "-DCMAKE_CXX_COMPILER_LAUNCHER=ccache"]
    rc, cfg_s = run_cmd(["cmake", *cmake_flags], f"{log_prefix}-cmake.log")
    if rc != 0:
        raise RuntimeError(f"CMake failed for {commit[:10]}; see {log_prefix}-cmake.log")
    rc, bld_s = run_cmd(["ninja", "-C", str(build_dir), "-j", str(jobs), target],
                        f"{log_prefix}-build.log")
    if rc != 0:
        raise RuntimeError(f"Ninja failed for {commit[:10]}; see {log_prefix}-build.log")
    return Path(build_dir) / "src" / target, cfg_s, bld_s


def parse_ibd_debug_log(debug_log, dense_start=130070, stop_height=132000):
    ts_re = re.compile(
        r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)Z .*UpdateTip: .*height=(\d+) .*tx=(\d+)"
    )
    points = {}
    for line in Path(debug_log).read_text(errors="replace").splitlines():
        m = ts_re.match(line)
        if not m:
            continue
        h = int(m.group(2))
        if h in (1, 100000, dense_start, stop_height):
            dt = datetime.datetime.fromisoformat(m.group(1)).replace(tzinfo=datetime.timezone.utc)
            points[h] = (dt.timestamp(), int(m.group(3)))
    out = {}
    if 1 in points and stop_height in points:
        dt = max(1e-6, points[stop_height][0] - points[1][0])
        txs = points[stop_height][1] - points[1][1]
        out["ibd_tps"] = txs / dt
        out["ibd_seconds"] = dt
        out["ibd_txs"] = txs
    if dense_start in points and stop_height in points:
        dt = max(1e-6, points[stop_height][0] - points[dense_start][0])
        txs = points[stop_height][1] - points[dense_start][1]
        out["ibd_dense_tps"] = txs / dt
        out["ibd_dense_seconds"] = dt
    return out


def run_offline_ibd(binary, blocks_dir, work_dir, stop_height, par, dbcache, log_path):
    dd = Path(work_dir)
    if dd.exists():
        shutil.rmtree(dd)
    (dd / "blocks").mkdir(parents=True)
    for blk in sorted(Path(blocks_dir).glob("blk*.dat")):
        os.symlink(blk.resolve(), dd / "blocks" / blk.name)
    extra_flags = []
    help_out = subprocess.run([str(binary), "--help-debug"], capture_output=True, text=True).stdout
    if "-defersnapsynctree" in help_out:
        extra_flags.append("-defersnapsynctree=1")
    if "-snowstorm" in help_out:
        extra_flags.append("-snowstorm=0")
    argv = [
        str(binary), f"-datadir={dd}", "-reindex", "-stopafterblockimport",
        f"-stopatheight={stop_height}", "-assumevalid=0", "-logtimemicros=1",
        "-prune=2048", "-maxmempool=5", f"-par={par}", f"-dbcache={dbcache}",
        "-connect=0", "-listen=0", "-server=0", "-avalanche=0", *extra_flags,
    ]
    rc, wall = run_cmd(argv, log_path, timeout=3600)
    if rc != 0:
        raise RuntimeError(f"Offline IBD failed (rc={rc}); see {log_path}")
    stats = parse_ibd_debug_log(dd / "debug.log", stop_height=stop_height)
    stats["ibd_wall_seconds"] = wall
    shutil.rmtree(dd, ignore_errors=True)
    return stats


def default_milestones(plan_path):
    plan = json.loads(Path(plan_path).read_text())["stages"]
    ec = plan["ecash"]["commits"]
    v2 = plan["v2"]["commits"]
    return [
        {
            "id": "abc-base",
            "label": "Bitcoin ABC v0.34.6 (Baseline)",
            "commit": plan["ecash"]["input_commit"],
            "target": "bitcoind",
            "what_changed": "Unmodified upstream Bitcoin ABC v0.34.6",
            "why_it_matters": "Reference baseline for all IBD, RPC, and mempool speedups",
        },
        {
            "id": "ecashd-final",
            "label": "eCashd v0.34.6-preview.1",
            "commit": ec[-1]["commit"],
            "target": "bitcoind",
            "what_changed": "Pipelined IBD, direct CoinsTip, MDBX, Snowstorm, native Chronik, HTTP/2, metrics",
            "why_it_matters": "Full consensus-compatible eCash node with all engine optimizations enabled",
        },
        {
            "id": "lotusd-final",
            "label": "Lotus v20.0.0",
            "commit": v2[-1]["commit"],
            "target": "lotusd",
            "what_changed": "134B headers, BLAKE3, committed UTXO & history trees, Capability VM, native tokens",
            "why_it_matters": "Complete Lotus protocol node stacked on the shared ecashd v0.34.6 engine",
        },
    ]


def write_outputs(out_dir, results, title):
    payload = {
        "generated_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "host": {
            "platform": platform.platform(),
            "machine": platform.machine(),
            "cpu_count": os.cpu_count(),
        },
        "milestones": results,
    }
    (out_dir / "SWEEP_RESULTS.json").write_text(json.dumps(payload, indent=2) + "\n")
    fields = ["id", "label", "commit", "ibd_tps", "ibd_dense_tps", "ibd_wall_seconds",
              "single_tx_steady", "json_rpc_batch50_steady", "concurrent_reads"]
    with (out_dir / "SWEEP_SUMMARY.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        for r in results:
            m = r.get("metrics") or {}
            w.writerow({k: r.get(k, m.get(k, "")) for k in fields})
    (out_dir / "INFOGRAPHIC.html").write_text(render_html(payload, title))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", type=Path, required=True, help="Isolated git clone containing ecashd/lotusd commits")
    ap.add_argument("--build", type=Path, required=True, help="Persistent build directory")
    ap.add_argument("--out", type=Path, required=True, help="Output directory for JSON, CSV, logs, INFOGRAPHIC.html")
    ap.add_argument("--plan", type=Path, default=ROOT / "daemon/stack-review.json")
    ap.add_argument("--milestones", type=Path, help="Optional JSON file overriding the milestone list")
    ap.add_argument("--ibd-blocks", type=Path, help="Directory with mainnet blk*.dat files for offline IBD replay")
    ap.add_argument("--ibd-height", type=int, default=132000)
    ap.add_argument("--par", type=int, default=min(os.cpu_count() or 8, 16))
    ap.add_argument("--dbcache", type=int, default=4096)
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 8)
    ap.add_argument("--title", default="eCashd v0.34.6-preview.1 & Lotus v20.0.0 — Benchmark Progression")
    args = ap.parse_args()

    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    milestones = json.loads(args.milestones.read_text()) if args.milestones else default_milestones(args.plan)
    results_file = out_dir / "SWEEP_RESULTS.json"
    done = {}
    if results_file.exists():
        for entry in json.loads(results_file.read_text()).get("milestones", []):
            done[entry["id"]] = entry

    results = []
    for m in milestones:
        if m["id"] in done and done[m["id"]].get("commit") == m["commit"]:
            print(f"SKIP (cached) {m['id']} @ {m['commit'][:10]}", flush=True)
            results.append(done[m["id"]])
            continue
        tc_progress(f"Benchmarking {m['label']} ({m['commit'][:10]})")
        print(f"=== {m['label']} ({m['commit'][:10]}) ===", flush=True)
        try:
            binary, cfg_s, bld_s = build_milestone(
                args.source, args.build, m["commit"], m.get("target", "bitcoind"),
                args.jobs, out_dir / f"{m['id']}", m.get("compat_cherry_pick")
            )
            metrics = {}
            if args.ibd_blocks:
                ibd_stats = run_offline_ibd(
                    binary, args.ibd_blocks, out_dir / f"{m['id']}-ibd-work",
                    args.ibd_height, args.par, args.dbcache, out_dir / f"{m['id']}-ibd.log"
                )
                metrics.update(ibd_stats)
                if "ibd_tps" in ibd_stats:
                    tc_stat(f"{m['id']}_ibd_tps", f"{ibd_stats['ibd_tps']:.1f}")
                if "ibd_dense_tps" in ibd_stats:
                    tc_stat(f"{m['id']}_ibd_dense_tps", f"{ibd_stats['ibd_dense_tps']:.1f}")
                print(f"  IBD: {ibd_stats}", flush=True)
            entry = {**m, "status": "ok", "build_seconds": round(bld_s, 1), "configure_seconds": round(cfg_s, 1), "metrics": metrics}
        except Exception as exc:
            print(f"  FAILED {m['id']}: {exc}", flush=True)
            entry = {**m, "status": "failed", "error": str(exc), "metrics": {}}
        results.append(entry)
        write_outputs(out_dir, results, args.title)

    print(f"Complete! Results & infographic written to {out_dir}", flush=True)


if __name__ == "__main__":
    main()
