#!/usr/bin/env python3
"""Render progression benchmark JSON into a print-to-PDF-ready HTML+SVG infographic."""
import argparse
import html
import json
from pathlib import Path


def fmt_num(val, suffix=""):
    if val is None:
        return "N/A"
    if abs(val) >= 1000:
        return f"{val:,.0f}{suffix}"
    if abs(val) >= 10:
        return f"{val:,.1f}{suffix}"
    return f"{val:,.2f}{suffix}"


def fmt_gain(val, base):
    if val is None or base is None or base <= 0:
        return "—"
    ratio = val / base
    if ratio >= 2.0:
        return f"{ratio:,.1f}×"
    pct = 100.0 * (ratio - 1.0)
    sign = "+" if pct >= 0 else ""
    return f"{sign}{pct:.1f}%"


def svg_bars(title, unit, items, accent="#38bdf8"):
    valid = [(label, val) for label, val in items if val is not None and val > 0]
    if not valid:
        return ""
    vmax = max(v for _, v in valid)
    row_h = 30
    label_w = 240
    bar_w = 420
    val_w = 120
    width = label_w + bar_w + val_w + 24
    height = 36 + len(valid) * row_h + 12
    parts = [
        f'<div class="chart-card"><h3>{html.escape(title)} <span class="unit">({html.escape(unit)})</span></h3>',
        f'<svg viewBox="0 0 {width} {height}" class="bar-svg" role="img" aria-label="{html.escape(title)}">',
    ]
    for idx, (label, val) in enumerate(valid):
        y = 18 + idx * row_h
        w = max(4.0, (val / vmax) * bar_w)
        fill = "#22c55e" if idx == len(valid) - 1 else ("#64748b" if idx == 0 else accent)
        parts.append(
            f'<text x="{label_w - 10}" y="{y + 15}" text-anchor="end" class="svg-label">{html.escape(label[:34])}</text>'
            f'<rect x="{label_w}" y="{y + 3}" width="{w:.1f}" height="16" rx="4" fill="{fill}"/>'
            f'<text x="{label_w + w + 8:.1f}" y="{y + 15}" class="svg-val">{fmt_num(val)}</text>'
        )
    parts.append("</svg></div>")
    return "\n".join(parts)


def render_html(payload, title):
    milestones = payload.get("milestones", [])
    host = payload.get("host", {})
    base = milestones[0] if milestones else {}
    final = milestones[-1] if milestones else {}

    def metric_of(m, key):
        return (m.get("metrics") or {}).get(key)

    kpis = [
        ("IBD Full-Validation TPS", metric_of(final, "ibd_tps"), metric_of(base, "ibd_tps"), " tx/s"),
        ("IBD Dense Window TPS", metric_of(final, "ibd_dense_tps"), metric_of(base, "ibd_dense_tps"), " tx/s"),
        ("RPC Batch-50 TPS", metric_of(final, "json_rpc_batch50_steady"), metric_of(base, "json_rpc_batch50_steady"), " tx/s"),
        ("Loaded Concurrent Reads", metric_of(final, "concurrent_reads"), metric_of(base, "concurrent_reads"), " req/s"),
    ]
    kpi_html = []
    for label, val, bval, suf in kpis:
        kpi_html.append(
            f'<div class="kpi">'
            f'<div class="kpi-label">{html.escape(label)}</div>'
            f'<div class="kpi-val">{fmt_num(val, suf)}</div>'
            f'<div class="kpi-sub">vs ABC baseline: <strong>{fmt_gain(val, bval)}</strong></div>'
            f'</div>'
        )

    rows_html = []
    for m in milestones:
        ibd = metric_of(m, "ibd_tps")
        dense = metric_of(m, "ibd_dense_tps")
        s1 = metric_of(m, "single_tx_steady")
        b50 = metric_of(m, "json_rpc_batch50_steady")
        rd = metric_of(m, "concurrent_reads")
        rows_html.append(
            "<tr>"
            f'<td><strong>{html.escape(m.get("label", ""))}</strong><div class="sha">{html.escape((m.get("commit") or "")[:10])}</div></td>'
            f'<td>{html.escape(m.get("what_changed", ""))}</td>'
            f'<td>{html.escape(m.get("why_it_matters", ""))}</td>'
            f'<td class="num">{fmt_num(ibd)}</td>'
            f'<td class="num">{fmt_num(dense)}</td>'
            f'<td class="num">{fmt_num(s1)}</td>'
            f'<td class="num">{fmt_num(b50)}</td>'
            f'<td class="num">{fmt_num(rd)}</td>'
            f'<td class="num gain">{fmt_gain(ibd or b50, metric_of(base, "ibd_tps") if ibd else metric_of(base, "json_rpc_batch50_steady"))}</td>'
            "</tr>"
        )

    charts = "\n".join(filter(None, [
        svg_bars("Full-Validation IBD Throughput", "tx/s", [(m.get("label", ""), metric_of(m, "ibd_tps")) for m in milestones], "#38bdf8"),
        svg_bars("IBD Dense Window Throughput", "tx/s", [(m.get("label", ""), metric_of(m, "ibd_dense_tps")) for m in milestones], "#818cf8"),
        svg_bars("RPC Batch-50 Admission Throughput", "tx/s", [(m.get("label", ""), metric_of(m, "json_rpc_batch50_steady")) for m in milestones], "#f59e0b"),
        svg_bars("Concurrent Read RPCs Under Write Load", "req/s", [(m.get("label", ""), metric_of(m, "concurrent_reads")) for m in milestones], "#34d399"),
    ]))

    meta = f'{host.get("platform", "")} • {host.get("cpu_count", "?")} CPUs • Generated {payload.get("generated_utc", "")}'
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{html.escape(title)}</title>
<style>
  :root {{ --bg:#0b1120; --panel:#111827; --border:#1f2937; --text:#e5e7eb; --muted:#9ca3af; --accent:#38bdf8; --green:#22c55e; }}
  * {{ box-sizing: border-box; }}
  body {{ margin:0; padding:28px; background:var(--bg); color:var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }}
  .wrap {{ max-width: 1360px; margin: 0 auto; }}
  h1 {{ margin:0 0 6px; font-size: 28px; letter-spacing: -0.02em; }}
  .meta {{ color: var(--muted); font-size: 13px; margin-bottom: 20px; }}
  .kpis {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 22px; }}
  .kpi {{ background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }}
  .kpi-label {{ color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; }}
  .kpi-val {{ font-size: 24px; font-weight: 700; color: var(--accent); margin: 4px 0; }}
  .kpi-sub {{ font-size: 12px; color: var(--muted); }}
  .kpi-sub strong {{ color: var(--green); }}
  table {{ width: 100%; border-collapse: collapse; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; margin-bottom: 22px; font-size: 13px; }}
  th, td {{ padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }}
  th {{ text-align: left; background: #0f172a; color: #cbd5e1; font-weight: 600; font-size: 12px; }}
  td.num, th.num {{ text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }}
  td.gain {{ color: var(--green); font-weight: 700; }}
  .sha {{ color: var(--muted); font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11px; margin-top: 2px; }}
  .charts {{ display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }}
  .chart-card {{ background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }}
  .chart-card h3 {{ margin: 0 0 8px; font-size: 14px; }}
  .unit {{ color: var(--muted); font-weight: 400; font-size: 12px; }}
  .bar-svg {{ width: 100%; height: auto; }}
  .svg-label {{ fill: #cbd5e1; font-size: 11px; }}
  .svg-val {{ fill: #f8fafc; font-size: 11px; font-weight: 600; }}
  @media print {{ body {{ background:#fff; color:#111; padding:12px; }} .kpi, table, .chart-card {{ background:#fff; border-color:#cbd5e1; }} th {{ background:#f1f5f9; color:#0f172a; }} .svg-label, .svg-val {{ fill:#0f172a; }} }}
</style>
</head>
<body>
<div class="wrap">
  <h1>{html.escape(title)}</h1>
  <div class="meta">{html.escape(meta)}</div>
  <div class="kpis">{''.join(kpi_html)}</div>
  <table>
    <thead>
      <tr>
        <th>Milestone</th>
        <th>What Changed</th>
        <th>Why It Matters</th>
        <th class="num">IBD TPS</th>
        <th class="num">Dense IBD TPS</th>
        <th class="num">1-Tx RPC TPS</th>
        <th class="num">Batch-50 TPS</th>
        <th class="num">Loaded Reads/s</th>
        <th class="num">Gain vs Base</th>
      </tr>
    </thead>
    <tbody>{''.join(rows_html)}</tbody>
  </table>
  <div class="charts">{charts}</div>
</div>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", type=Path, help="SWEEP_RESULTS.json or SUMMARY.json")
    ap.add_argument("--output", type=Path, required=True, help="Output HTML file")
    ap.add_argument("--title", default="eCashd & Lotus — Engineering Progression Benchmarks")
    args = ap.parse_args()
    payload = json.loads(args.input.read_text())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(render_html(payload, args.title))
    print(f"Wrote infographic: {args.output}")


if __name__ == "__main__":
    main()
