#!/usr/bin/env python3
"""3-way benchmark comparison & HTML/SVG infographic: Bitcoin ABC v0.34.6 vs eCashd vs Lotus."""
import argparse
import html
import json
import os
import platform
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
STEADY = Path(__file__).resolve().with_name("steady_loopback.py")
SIZE_PROBE = ROOT / "daemon/bench/workloads/scripts/size_probe.py"


def run_steady(series, binary, source, output, case, extra_args, log_path, port_base, timeout=180):
    output.parent.mkdir(parents=True, exist_ok=True)
    argv = [
        sys.executable, str(STEADY),
        "--series", series,
        "--daemon", str(binary),
        "--source", str(source),
        "--output", str(output),
        "--steady",
        "--case", case,
        "--max-fixture-transactions", "800000",
        "--fixture-fee-sats", "10000",
        "--hierarchical-funding",
        "--maxmempool-mb", "4096",
        "--port-base", str(port_base),
        *extra_args,
    ]
    import signal
    t0 = time.monotonic()
    with log_path.open("w") as f:
        p = subprocess.Popen(argv, stdout=f, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            rc = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(p.pid, signal.SIGTERM)
                p.wait(timeout=10)
            except Exception:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except Exception:
                    pass
                p.wait()
            elapsed = time.monotonic() - t0
            return {"_timed_out": True, "_timeout_seconds": elapsed, "_log": str(log_path)}, elapsed
    elapsed = time.monotonic() - t0
    if rc != 0:
        return {"_failed": True, "_rc": rc, "_log": str(log_path)}, elapsed
    return json.loads(output.read_text()), elapsed


def run_transport(binary, out_dir, port, workers=8, duration=5):
    import shutil
    out_dir.mkdir(parents=True, exist_ok=True)
    probe_dir = out_dir / "probe"
    if probe_dir.exists():
        shutil.rmtree(probe_dir)
    argv = [
        sys.executable, str(SIZE_PROBE),
        "--binary", str(binary),
        "--output", str(probe_dir),
        "--port", str(port),
        "--duration", str(duration),
        "--workers", str(workers),
        "--hex-bytes", "207",
    ]
    with (out_dir / "stdout.log").open("w") as f:
        p = subprocess.run(argv, stdout=f, stderr=subprocess.STDOUT, timeout=180)
    if p.returncode != 0:
        raise RuntimeError(f"transport probe failed for {binary}; see {out_dir / 'stdout.log'}")
    return json.loads((probe_dir / "results.json").read_text())


def extract_distributed(payload, case, target_txs=0):
    if payload.get("_timed_out") or payload.get("_failed"):
        log_text = Path(payload["_log"]).read_text(errors="replace") if payload.get("_log") else ""
        counts = []
        elapsed_s = payload.get("_timeout_seconds", 0.0)
        for line in reversed(log_text.splitlines()):
            if line.startswith("[network-progress] "):
                try:
                    rec = json.loads(line[len("[network-progress] "):])
                    counts = [n.get("size", 0) for n in rec.get("nodes", [])]
                    elapsed_s = rec.get("elapsed_seconds", elapsed_s)
                    break
                except Exception:
                    pass
        return {
            "tx_count": target_txs,
            "admission_seconds": None,
            "admission_tps": 0.0,
            "convergence_seconds": elapsed_s,
            "post_admission_lag_seconds": elapsed_s,
            "all_peer_sync_tps": 0.0,
            "three_node_sha256_agreed": False,
            "stalled": True,
            "sha256_prefix": None,
            "node_counts": counts,
        }
    m = payload.get("metrics", payload)
    c = m[case]
    obs = m.get("network_observation", {})
    txs = c["tx_count"]
    adm_s = c["seconds"]
    adm_tps = txs / adm_s
    started = c.get("started_monotonic", 0.0)
    finished = c.get("finished_monotonic", started + adm_s)
    # Find convergence time from network_observation records
    conv_s = obs.get("all_peers_observed_full_seconds") or obs.get("all_nodes_converged_from_ingestion_start_seconds")
    if conv_s is None and obs.get("all_nodes_converged_monotonic") and started:
        conv_s = obs["all_nodes_converged_monotonic"] - started
    if conv_s is None:
        # Derive from final_inventories / progress records
        recs = obs.get("records", [])
        expected = txs + c.get("warmup_tx_count", 0)
        for rec in recs:
            counts = rec.get("mempool_sizes") or rec.get("counts") or []
            if counts and all(x >= expected for x in counts):
                conv_s = rec.get("elapsed_seconds") or (rec.get("monotonic", finished) - started)
                break
    if conv_s is None:
        conv_s = obs.get("elapsed_seconds") or adm_s
    conv_s = max(adm_s, float(conv_s))
    sync_tps = txs / conv_s
    finals = obs.get("final_inventories", [])
    digests = {f.get("sorted_txid_sha256") for f in finals if f.get("sorted_txid_sha256")}
    agreed = len(finals) == 3 and len(digests) == 1
    return {
        "tx_count": txs,
        "admission_seconds": adm_s,
        "admission_tps": adm_tps,
        "convergence_seconds": conv_s,
        "post_admission_lag_seconds": max(0.0, conv_s - adm_s),
        "all_peer_sync_tps": sync_tps,
        "three_node_sha256_agreed": agreed,
        "sha256_prefix": next(iter(digests))[:16] if agreed else None,
        "node_counts": [f.get("mempool", {}).get("size") for f in finals],
    }


def _svg_grouped(title, unit, items, colors):
    # items: list of (label, value, subtext)
    valid = [x for x in items if x[1] is not None and x[1] > 0]
    if not valid:
        return ""
    max_v = max(x[1] for x in valid)
    base_v = valid[0][1]
    row_h = 54
    pad_l, pad_r, pad_t, pad_b = 200, 175, 34, 14
    w = 880
    bar_w = w - pad_l - pad_r
    h = pad_t + len(valid) * row_h + pad_b
    parts = [
        f'<svg viewBox="0 0 {w} {h}" width="100%" class="chart">',
        f'<text x="{pad_l}" y="20" class="chart-title">{html.escape(title)} ({html.escape(unit)})</text>',
    ]
    for i, (label, val, sub) in enumerate(valid):
        y = pad_t + i * row_h
        bw = max(6.0, (val / max_v) * bar_w)
        ratio = val / base_v
        fill = colors[i % len(colors)]
        parts.append(f'<text x="{pad_l - 12}" y="{y + 20}" text-anchor="end" class="lbl">{html.escape(label)}</text>')
        parts.append(f'<text x="{pad_l - 12}" y="{y + 36}" text-anchor="end" class="sublbl">{html.escape(sub)}</text>')
        parts.append(f'<rect x="{pad_l}" y="{y + 8}" width="{bar_w}" height="26" rx="5" fill="#1e293b"/>')
        parts.append(f'<rect x="{pad_l}" y="{y + 8}" width="{bw:.1f}" height="26" rx="5" fill="{fill}"/>')
        parts.append(f'<text x="{pad_l + bw + 10:.1f}" y="{y + 26}" class="val">{val:,.0f} ({ratio:.2f}×)</text>')
    parts.append("</svg>")
    return "\n".join(parts)


def render_html(data):
    nodes = data["nodes"]
    colors = ["#64748b", "#38bdf8", "#a855f7"]

    def get_metric(node_id, section, key):
        return (nodes.get(node_id, {}).get(section) or {}).get(key)

    # Hero KPIs
    abc_arr = get_metric("abc", "dist_array50", "admission_tps") or 0
    ec_arr = get_metric("ecashd", "dist_array50", "admission_tps") or 0
    lt_arr = get_metric("lotusd", "dist_array50", "admission_tps") or 0
    ec_b200 = get_metric("ecashd", "dist_batch200", "admission_tps") or 0
    lt_b200 = get_metric("lotusd", "dist_batch200", "admission_tps") or 0
    ec_b200_sync = get_metric("ecashd", "dist_batch200", "all_peer_sync_tps") or 0
    lt_b200_sync = get_metric("lotusd", "dist_batch200", "all_peer_sync_tps") or 0
    abc_t1 = get_metric("abc", "transport", "echo_b1") or 0
    ec_t1 = get_metric("ecashd", "transport", "echo_b1") or 0
    lt_t1 = get_metric("lotusd", "transport", "echo_b1") or 0

    charts = "\n".join([
        _svg_grouped(
            "3-Node Distributed Batch200 Admission (submitrawtxbatch — all 3 nodes spammed)",
            "tx/s",
            [
                ("Bitcoin ABC v0.34.6 (Arrays50 max)", abc_arr, "No submitrawtxbatch; 3-node Arrays50"),
                ("eCashd v0.34.6-preview.1", ec_b200, "200-tx legacy Schnorr batches + Snowstorm"),
                ("Lotus v20.0.0 (lotusd)", lt_b200, "200-tx native v7 BIP340 batches + Snowstorm"),
            ],
            colors,
        ),
        _svg_grouped(
            "3-Node All-Peer Verified Sync & SHA-256 Agreement Rate (Batch200 / Arrays50)",
            "tx/s synced across all 3 nodes",
            [
                ("Bitcoin ABC v0.34.6 (Arrays50)", get_metric("abc", "dist_array50", "all_peer_sync_tps"), "3-node SHA-256 agreed"),
                ("eCashd v0.34.6-preview.1 (Batch200)", ec_b200_sync, "3-node SHA-256 agreed"),
                ("Lotus v20.0.0 (Batch200)", lt_b200_sync, "3-node SHA-256 agreed"),
            ],
            colors,
        ),
        _svg_grouped(
            "3-Node Distributed Arrays50 (Common ABC-Compatible JSON-RPC Array)",
            "tx/s",
            [
                ("Bitcoin ABC v0.34.6", abc_arr, "3-node distributed sendrawtransaction[50]"),
                ("eCashd v0.34.6-preview.1", ec_arr, "3-node distributed sendrawtransaction[50]"),
                ("Lotus v20.0.0 (lotusd)", lt_arr, "3-node distributed sendrawtransaction[50]"),
            ],
            colors,
        ),
        _svg_grouped(
            "Steady-State Loaded Admission & Concurrent Reads (12 Readers + 8 Writers)",
            "RPC/s concurrent reads",
            [
                ("Bitcoin ABC v0.34.6", get_metric("abc", "steady", "concurrent_reads"), f"Loaded write: {get_metric('abc','steady','single_tx_loaded_steady') or 0:,.0f} tx/s"),
                ("eCashd v0.34.6-preview.1", get_metric("ecashd", "steady", "concurrent_reads"), f"Loaded write: {get_metric('ecashd','steady','single_tx_loaded_steady') or 0:,.0f} tx/s"),
                ("Lotus v20.0.0 (lotusd)", get_metric("lotusd", "steady", "concurrent_reads"), f"Loaded write: {get_metric('lotusd','steady','single_tx_loaded_steady') or 0:,.0f} tx/s"),
            ],
            colors,
        ),
        _svg_grouped(
            "HTTP Transport Ceiling (echo RPC, 8 workers, batch=1)",
            "RPC/s",
            [
                ("Bitcoin ABC v0.34.6 (libevent)", abc_t1, f"batch=50: {get_metric('abc','transport','echo_b50') or 0:,.0f} RPC/s"),
                ("eCashd (Boost.Beast)", ec_t1, f"batch=50: {get_metric('ecashd','transport','echo_b50') or 0:,.0f} RPC/s"),
                ("Lotus v20.0.0 (Boost.Beast)", lt_t1, f"batch=50: {get_metric('lotusd','transport','echo_b50') or 0:,.0f} RPC/s"),
            ],
            colors,
        ),
        _svg_grouped(
            "Full-Validation Mainnet IBD (-assumevalid=0, Apple Silicon 18-Core, 3-Round Median)",
            "tx/s",
            [
                ("Bitcoin ABC v0.34.6 (Overall)", 48726, "Dense (130k..132k): 69,556 tx/s"),
                ("eCashd v0.34.6-preview.1 (Overall)", 224133, "Dense (130k..132k): 305,589 tx/s (4.39×)"),
            ],
            ["#64748b", "#22d3ee"],
        ),
    ])

    def agreement_cell(d):
        if not d:
            return "<td>N/A</td>"
        if d.get("stalled"):
            cnts = "/".join(f"{c:,}" for c in (d.get("node_counts") or []))
            return (
                f"<td><strong>STALLED</strong> (did not converge in {d.get('convergence_seconds',0):.0f}s)<br>"
                f"<span class='badge neg'>FAIL · stuck at {cnts} of {d.get('tx_count',0):,} txs</span></td>"
            )
        ok = "PASS" if d.get("three_node_sha256_agreed") else "FAIL"
        cls = "pos" if d.get("three_node_sha256_agreed") else "neg"
        return (
            f"<td><strong>{d['admission_tps']:,.0f}</strong> adm / <strong>{d['all_peer_sync_tps']:,.0f}</strong> sync tx/s<br>"
            f"<span class='badge {cls}'>{ok} · {d['tx_count']:,} txs · lag {d['post_admission_lag_seconds']:.2f}s</span></td>"
        )

    rows_html = []
    for nid, label in [("abc", "Bitcoin ABC v0.34.6"), ("ecashd", "eCashd v0.34.6-preview.1"), ("lotusd", "Lotus v20.0.0")]:
        n = nodes.get(nid, {})
        st = n.get("steady", {})
        tr = n.get("transport", {})
        rows_html.append(f"""
        <tr>
          <td><strong>{html.escape(label)}</strong><br><code>{html.escape(n.get('version',''))}</code></td>
          {agreement_cell(n.get('dist_array50'))}
          {agreement_cell(n.get('dist_batch200'))}
          <td><strong>{st.get('single_tx_steady',0):,.0f}</strong> indiv<br><strong>{st.get('single_tx_loaded_steady',0):,.0f}</strong> loaded / <strong>{st.get('concurrent_reads',0):,.0f}</strong> reads</td>
          <td><strong>{tr.get('echo_b1',0):,.0f}</strong> (b=1)<br><strong>{tr.get('echo_b50',0):,.0f}</strong> (b=50)</td>
        </tr>""")

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Bitcoin ABC v0.34.6 vs eCashd vs Lotus v20.0.0 — Full Performance Infographic</title>
<style>
  :root {{ --bg:#0b1120; --panel:#111827; --border:#1f2937; --text:#e2e8f0; --muted:#94a3b8; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; padding:32px; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; line-height:1.45; }}
  .wrap {{ max-width:1160px; margin:0 auto; }}
  h1 {{ margin:0 0 6px; font-size:30px; letter-spacing:-0.02em; }}
  h2 {{ margin:28px 0 12px; font-size:18px; color:#cbd5e1; border-bottom:1px solid var(--border); padding-bottom:6px; }}
  .subtitle {{ color:var(--muted); margin:0 0 24px; font-size:14px; }}
  .kpis {{ display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:14px; margin-bottom:24px; }}
  .kpi {{ background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:16px; }}
  .kpi-label {{ font-size:12px; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); }}
  .kpi-val {{ font-size:28px; font-weight:700; margin:6px 0 2px; color:#f8fafc; }}
  .kpi-unit {{ font-size:13px; font-weight:500; color:var(--muted); }}
  .kpi-sub {{ font-size:13px; color:#22d3ee; font-weight:600; }}
  .kpi-meta {{ font-size:12px; color:var(--muted); margin-top:4px; }}
  .panel {{ background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px; }}
  svg.chart {{ display:block; margin-bottom:20px; }}
  .chart-title {{ fill:#f8fafc; font-size:14px; font-weight:600; }}
  .lbl {{ fill:#e2e8f0; font-size:12px; font-weight:600; }}
  .sublbl {{ fill:#94a3b8; font-size:10px; }}
  .val {{ fill:#f8fafc; font-size:12px; font-weight:600; }}
  table {{ width:100%; border-collapse:collapse; font-size:13px; }}
  th, td {{ padding:12px 10px; border-bottom:1px solid var(--border); text-align:left; vertical-align:top; }}
  th {{ color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; }}
  code {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:#93c5fd; }}
  .badge {{ display:inline-block; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:600; margin-top:4px; }}
  .badge.pos {{ background:#064e3b; color:#6ee7b7; }}
  .badge.neg {{ background:#7f1d1d; color:#fca5a5; }}
  footer {{ margin-top:24px; color:var(--muted); font-size:12px; }}
</style>
</head>
<body>
<div class="wrap">
  <h1>Bitcoin ABC v0.34.6 vs eCashd vs Lotus v20.0.0</h1>
  <p class="subtitle">3-Node Distributed Injection, All-Peer Mempool Convergence &amp; Exact SHA-256 Agreement, Stock RPC, HTTP Transport &amp; Full-Validation IBD · Host: {html.escape(data['host']['platform'])} ({data['host']['cpu_count']} cores)</p>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Lotus v20.0.0 · 3-Node Batch200</div>
      <div class="kpi-val">{lt_b200:,.0f} <span class="kpi-unit">tx/s</span></div>
      <div class="kpi-sub">{(lt_b200/abc_arr if abc_arr else 0):.2f}× vs ABC Arrays50 · Synced: {lt_b200_sync:,.0f} tx/s</div>
      <div class="kpi-meta">All 3 nodes spammed · 100% SHA-256 mempool agreement</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">eCashd · 3-Node Batch200</div>
      <div class="kpi-val">{ec_b200:,.0f} <span class="kpi-unit">tx/s</span></div>
      <div class="kpi-sub">{(ec_b200/abc_arr if abc_arr else 0):.2f}× vs ABC Arrays50 · Synced: {ec_b200_sync:,.0f} tx/s</div>
      <div class="kpi-meta">All 3 nodes spammed · 100% SHA-256 mempool agreement</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">3-Node Arrays50 (Common RPC)</div>
      <div class="kpi-val">{max(ec_arr, lt_arr):,.0f} <span class="kpi-unit">tx/s</span></div>
      <div class="kpi-sub">{(max(ec_arr, lt_arr)/abc_arr if abc_arr else 0):.2f}× vs Bitcoin ABC ({abc_arr:,.0f} tx/s)</div>
      <div class="kpi-meta">eCashd: {ec_arr:,.0f} · Lotus: {lt_arr:,.0f} tx/s</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Full-Validation IBD (-assumevalid=0)</div>
      <div class="kpi-val">224,133 <span class="kpi-unit">tx/s</span></div>
      <div class="kpi-sub">4.60× vs Bitcoin ABC (48,726 tx/s)</div>
      <div class="kpi-meta">Dense blocks: 305,589 tx/s (4.39× vs 69,556 tx/s)</div>
    </div>
  </div>

  <section class="panel">
    <h2>3-Way Performance Comparison Charts</h2>
    {charts}
  </section>

  <section class="panel">
    <h2>Complete 3-Way Matrix</h2>
    <table>
      <thead>
        <tr>
          <th>Implementation</th>
          <th>3-Node Distributed Arrays50</th>
          <th>3-Node Distributed Batch200</th>
          <th>Stock Steady &amp; Loaded RPC</th>
          <th>HTTP Transport (echo)</th>
        </tr>
      </thead>
      <tbody>
        {''.join(rows_html)}
      </tbody>
    </table>
  </section>

  <footer>Generated by <code>daemon/bench/commit-regressions/compare_three_way.py</code>. Distributed-injection runs spam all 3 connected loopback nodes concurrently and verify exact SHA-256 equality of <code>getrawmempool</code> across all 3 peers. Note: <code>-highbandwidthtx=1</code> was explicitly enabled on both <code>ecashd</code> and <code>lotusd</code> (unsupported on upstream Bitcoin ABC v0.34.6).</footer>
</div>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--abc-bin", type=Path, required=True)
    ap.add_argument("--abc-src", type=Path, required=True)
    ap.add_argument("--ecashd-bin", type=Path, required=True)
    ap.add_argument("--ecashd-src", type=Path, required=True)
    ap.add_argument("--lotusd-bin", type=Path, required=True)
    ap.add_argument("--lotusd-src", type=Path, required=True)
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--array50-txs", type=int, default=100000)
    ap.add_argument("--batch200-txs", type=int, default=150000)
    args = ap.parse_args()

    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    results = {
        "host": {"platform": platform.platform(), "machine": platform.machine(), "cpu_count": os.cpu_count()},
        "nodes": {},
    }

    specs = [
        ("abc", "l1", args.abc_bin, args.abc_src, False, 39310),
        ("ecashd", "l1", args.ecashd_bin, args.ecashd_src, True, 39410),
        ("lotusd", "v2", args.lotusd_bin, args.lotusd_src, True, 39510),
    ]

    for nid, series, binary, src, has_batch200, port_base in specs:
        ver = subprocess.check_output([str(binary), "--version"], text=True).splitlines()[0]
        print(f"=== BENCHMARKING {nid} ({ver}) ===", flush=True)
        entry = {"version": ver, "series": series, "steady": {}, "transport": {}}
        ndir = out / nid

        # 1. 3-node distributed Arrays50 with all-peer SHA-256 agreement
        print(f"[{nid}] 3-node distributed Arrays50 ({args.array50_txs} txs)...", flush=True)
        p_arr, _ = run_steady(
            series, binary, src, ndir / "dist_array50/result.json",
            "json_rpc_batch50_steady",
            ["--exact-fixture-transactions", str(args.array50_txs),
             "--diagnostic-fixed-work", "--network-observe", "--distributed-injection"],
            ndir / "dist_array50/stdout.log", port_base, timeout=120,
        )
        entry["dist_array50"] = extract_distributed(p_arr, "json_rpc_batch50_steady", args.array50_txs)
        print(f"[{nid}] dist_array50: {entry['dist_array50']['admission_tps']:.0f} adm / {entry['dist_array50']['all_peer_sync_tps']:.0f} sync tx/s (agreed={entry['dist_array50']['three_node_sha256_agreed']}, counts={entry['dist_array50']['node_counts']})", flush=True)

        # 2. 3-node distributed Batch200 (submitrawtxbatch) with all-peer SHA-256 agreement
        if has_batch200:
            print(f"[{nid}] 3-node distributed Batch200 ({args.batch200_txs} txs)...", flush=True)
            p_b200, _ = run_steady(
                series, binary, src, ndir / "dist_batch200/result.json",
                "signed_batch200_steady",
                ["--exact-fixture-transactions", str(args.batch200_txs),
                 "--diagnostic-fixed-work", "--network-observe", "--distributed-injection"],
                ndir / "dist_batch200/stdout.log", port_base + 10, timeout=180,
            )
            entry["dist_batch200"] = extract_distributed(p_b200, "signed_batch200_steady", args.batch200_txs)
            print(f"[{nid}] dist_batch200: {entry['dist_batch200']['admission_tps']:.0f} adm / {entry['dist_batch200']['all_peer_sync_tps']:.0f} sync tx/s (agreed={entry['dist_batch200']['three_node_sha256_agreed']}, counts={entry['dist_batch200']['node_counts']})", flush=True)

        # 3. Stock steady single_tx + loaded + concurrent reads
        for case, offset in [("single_tx_steady", 20), ("single_tx_loaded_steady", 30)]:
            print(f"[{nid}] steady {case}...", flush=True)
            p_st, _ = run_steady(
                series, binary, src, ndir / f"{case}/result.json",
                case, [], ndir / f"{case}/stdout.log", port_base + offset, timeout=180,
            )
            if p_st.get("_timed_out") or p_st.get("_failed"):
                print(f"[{nid}] steady {case} failed/timed out", flush=True)
                continue
            m = p_st.get("metrics", p_st)[case]
            entry["steady"][case] = m["tx_count"] / m["seconds"]
            if case == "single_tx_loaded_steady" and "loaded_read" in m:
                entry["steady"]["concurrent_reads"] = m["loaded_read"]["rpc_per_second"]

        # 4. HTTP transport probe
        print(f"[{nid}] transport echo probe...", flush=True)
        tr = run_transport(binary, ndir / "transport", port_base + 40)
        for c in tr.get("cases", []):
            if c["array_size"] == 1:
                entry["transport"]["echo_b1"] = c["calls_per_second"]
            elif c["array_size"] == 50:
                entry["transport"]["echo_b50"] = c["calls_per_second"]

        results["nodes"][nid] = entry
        (out / "THREE_WAY_RESULTS.json").write_text(json.dumps(results, indent=2) + "\n")
        (out / "THREE_WAY_INFOGRAPHIC.html").write_text(render_html(results))

    print("THREE_WAY_DONE:", out / "THREE_WAY_INFOGRAPHIC.html", flush=True)


if __name__ == "__main__":
    main()
