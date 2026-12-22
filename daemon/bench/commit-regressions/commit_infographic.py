#!/usr/bin/env python3
"""Generate a standalone HTML/SVG infographic for commit-regressions + transport sweeps."""
import argparse
import html
import json
from pathlib import Path


def _fmt(val, suffix=""):
    if val is None:
        return "N/A"
    return f"{val:,.0f}{suffix}"


def _delta_badge(pct):
    if pct is None:
        return '<span class="badge neutral">baseline</span>'
    cls = "pos" if pct >= 1.0 else ("neg" if pct <= -5.0 else "neutral")
    sign = "+" if pct > 0 else ""
    return f'<span class="badge {cls}">{sign}{pct:.1f}%</span>'


def _svg_bars(rows, value_key, title, unit, color, accent_max=True):
    valid = [r for r in rows if r.get(value_key) is not None]
    if not valid:
        return ""
    max_v = max(r[value_key]["median"] for r in valid) or 1.0
    base_v = valid[0][value_key]["median"] or 1.0
    row_h = 44
    pad_l, pad_r, pad_t, pad_b = 190, 155, 34, 16
    w = 880
    bar_w = w - pad_l - pad_r
    h = pad_t + len(valid) * row_h + pad_b

    parts = [
        f'<svg viewBox="0 0 {w} {h}" width="100%" class="chart" role="img" aria-label="{html.escape(title)}">',
        f'<text x="{pad_l}" y="20" class="chart-title">{html.escape(title)} ({html.escape(unit)})</text>',
    ]
    for i, r in enumerate(valid):
        y = pad_t + i * row_h
        m = r[value_key]
        med = m["median"]
        bw = max(4.0, (med / max_v) * bar_w)
        ratio = med / base_v
        is_best = accent_max and med == max_v
        fill = "#22d3ee" if is_best else color
        lbl = f"Pt {r['point']} ({r['commit'][:8]})"
        parts.append(f'<text x="{pad_l - 12}" y="{y + 18}" text-anchor="end" class="lbl">{html.escape(lbl)}</text>')
        parts.append(f'<text x="{pad_l - 12}" y="{y + 32}" text-anchor="end" class="sublbl">{html.escape(r["short_label"][:28])}</text>')
        parts.append(f'<rect x="{pad_l}" y="{y + 7}" width="{bar_w}" height="22" rx="4" fill="#1e293b"/>')
        parts.append(f'<rect x="{pad_l}" y="{y + 7}" width="{bw:.1f}" height="22" rx="4" fill="{fill}"/>')
        # Min-max whisker if available
        if m.get("minimum") is not None and m.get("maximum") is not None and m["maximum"] > m["minimum"]:
            x1 = pad_l + (m["minimum"] / max_v) * bar_w
            x2 = pad_l + (m["maximum"] / max_v) * bar_w
            parts.append(f'<line x1="{x1:.1f}" y1="{y + 18}" x2="{x2:.1f}" y2="{y + 18}" stroke="#f8fafc" stroke-width="2" opacity="0.7"/>')
        val_txt = f"{med:,.0f} ({ratio:.2f}×)"
        parts.append(f'<text x="{pad_l + bw + 8:.1f}" y="{y + 22}" class="val">{html.escape(val_txt)}</text>')
    parts.append("</svg>")
    return "\n".join(parts)


def render_commit_infographic(summary_data, notes_data=None, transport_data=None, title="eCashd Commit-Regression Benchmark Progression"):
    footnotes = {}
    if notes_data:
        for entry in notes_data.get("points", []):
            footnotes[entry["point"]] = entry["footnote"]

    by_point = {}
    for s in summary_data.get("summaries", []):
        pt = s["point"]
        if pt not in by_point:
            fn = footnotes.get(pt, "")
            short = fn.split(":", 1)[1].strip() if ":" in fn else (fn or f"Point {pt}")
            by_point[pt] = {
                "point": pt,
                "commit": s["commit"],
                "footnote": fn,
                "short_label": short.rstrip("."),
            }
        by_point[pt][s["workload"]] = s

    rows = [by_point[k] for k in sorted(by_point)]
    first = rows[0] if rows else {}
    last = rows[-1] if rows else {}

    def kpi(workload, label, unit):
        a = first.get(workload, {}).get("median")
        b = last.get(workload, {}).get("median")
        best = max((r.get(workload, {}).get("median") or 0 for r in rows), default=0)
        ratio = (b / a) if (a and b) else None
        pct = ((b / a - 1) * 100) if (a and b) else None
        ratio_s = f"{ratio:.2f}×" if ratio else "N/A"
        pct_s = f"{pct:+.1f}% vs ABC v0.34.6" if pct is not None else ""
        return f"""
        <div class="kpi">
          <div class="kpi-label">{html.escape(label)}</div>
          <div class="kpi-val">{_fmt(b)} <span class="kpi-unit">{html.escape(unit)}</span></div>
          <div class="kpi-sub">{html.escape(ratio_s)} · {html.escape(pct_s)}</div>
          <div class="kpi-meta">ABC baseline: {_fmt(a)} · Peak: {_fmt(best)}</div>
        </div>"""

    transport_html = ""
    if transport_data and transport_data.get("summary"):
        tcards = []
        for item in transport_data["summary"]:
            g0, g1 = item["groups"][0], item["groups"][1]
            ratio = g1["median"] / g0["median"] if g0["median"] else 0
            tcards.append(f"""
            <div class="kpi">
              <div class="kpi-label">HTTP Transport echo (batch={item['array_size']})</div>
              <div class="kpi-val">{g1['median']:,.0f} <span class="kpi-unit">RPC/s</span></div>
              <div class="kpi-sub">{ratio:.2f}× ({item['change_percent']:+.1f}% vs libevent)</div>
              <div class="kpi-meta">ABC libevent: {g0['median']:,.0f} RPC/s · n={g1['n']} rounds</div>
            </div>""")
        transport_html = f"""
        <section>
          <h2>HTTP Transport Layer (libevent vs Boost.Beast)</h2>
          <div class="kpis">{''.join(tcards)}</div>
        </section>"""

    table_rows = []
    for r in rows:
        def td(wl):
            m = r.get(wl)
            if not m:
                return "<td>N/A</td>"
            vs = m.get("versus_abc_percent")
            return f"<td><strong>{m['median']:,.0f}</strong><br>{_delta_badge(vs)}</td>"
        table_rows.append(f"""
        <tr>
          <td><strong>{r['point']}</strong><br><code>{html.escape(r['commit'][:10])}</code></td>
          {td('json_rpc_batch50_steady')}
          {td('single_tx_steady')}
          {td('single_tx_loaded_steady')}
          {td('concurrent_reads')}
          <td class="desc">{html.escape(r['footnote'])}</td>
        </tr>""")

    charts = "\n".join([
        _svg_bars(rows, "json_rpc_batch50_steady", "Batched JSON-RPC Admission (Arrays50)", "tx/s", "#38bdf8"),
        _svg_bars(rows, "single_tx_steady", "Individual Single-Tx RPC Admission", "tx/s", "#818cf8"),
        _svg_bars(rows, "single_tx_loaded_steady", "Loaded Admission (Under 12 Concurrent Readers)", "tx/s", "#a78bfa"),
        _svg_bars(rows, "concurrent_reads", "Concurrent Read Throughput During Loaded Admission", "RPC/s", "#34d399"),
    ])

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>{html.escape(title)}</title>
<style>
  :root {{ --bg:#0b1120; --panel:#111827; --border:#1f2937; --text:#e2e8f0; --muted:#94a3b8; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; padding:32px; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; line-height:1.45; }}
  .wrap {{ max-width:1120px; margin:0 auto; }}
  h1 {{ margin:0 0 6px; font-size:28px; letter-spacing:-0.02em; }}
  h2 {{ margin:28px 0 12px; font-size:18px; color:#cbd5e1; border-bottom:1px solid var(--border); padding-bottom:6px; }}
  .subtitle {{ color:var(--muted); margin:0 0 24px; font-size:14px; }}
  .kpis {{ display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:14px; margin-bottom:24px; }}
  .kpi {{ background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:16px; }}
  .kpi-label {{ font-size:12px; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); }}
  .kpi-val {{ font-size:28px; font-weight:700; margin:6px 0 2px; color:#f8fafc; }}
  .kpi-unit {{ font-size:13px; font-weight:500; color:var(--muted); }}
  .kpi-sub {{ font-size:13px; color:#22d3ee; font-weight:600; }}
  .kpi-meta {{ font-size:12px; color:var(--muted); margin-top:4px; }}
  .panel {{ background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px; }}
  svg.chart {{ display:block; margin-bottom:18px; }}
  .chart-title {{ fill:#f8fafc; font-size:14px; font-weight:600; }}
  .lbl {{ fill:#e2e8f0; font-size:12px; font-weight:600; }}
  .sublbl {{ fill:#94a3b8; font-size:10px; }}
  .val {{ fill:#f8fafc; font-size:12px; font-weight:600; }}
  table {{ width:100%; border-collapse:collapse; font-size:13px; }}
  th, td {{ padding:10px 10px; border-bottom:1px solid var(--border); text-align:right; vertical-align:top; }}
  th:first-child, td:first-child, th:last-child, td:last-child {{ text-align:left; }}
  th {{ color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; }}
  code {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:#93c5fd; }}
  .desc {{ color:#cbd5e1; max-width:340px; font-size:12px; }}
  .badge {{ display:inline-block; padding:1px 6px; border-radius:999px; font-size:11px; font-weight:600; margin-top:2px; }}
  .badge.pos {{ background:#064e3b; color:#6ee7b7; }}
  .badge.neg {{ background:#7f1d1d; color:#fca5a5; }}
  .badge.neutral {{ background:#1e293b; color:#94a3b8; }}
  footer {{ margin-top:24px; color:var(--muted); font-size:12px; }}
</style>
</head>
<body>
<div class="wrap">
  <h1>{html.escape(title)}</h1>
  <p class="subtitle">ABC-anchored 3-round rotated steady-state commit-regression suite (<code>daemon/bench/commit-regressions/</code>) · Status: <strong>{html.escape(summary_data.get('status', 'complete'))}</strong></p>

  <div class="kpis">
    {kpi('json_rpc_batch50_steady', 'Arrays50 RPC Admission', 'tx/s')}
    {kpi('single_tx_steady', 'Individual RPC Admission', 'tx/s')}
    {kpi('single_tx_loaded_steady', 'Loaded Admission', 'tx/s')}
    {kpi('concurrent_reads', 'Concurrent Reads', 'RPC/s')}
  </div>

  {transport_html}

  <section class="panel">
    <h2>Milestone Progression Charts (Median + Min/Max Whiskers)</h2>
    {charts}
  </section>

  <section class="panel">
    <h2>Per-Milestone Attribution Table</h2>
    <table>
      <thead>
        <tr>
          <th>Point / Commit</th>
          <th>Arrays50 tx/s</th>
          <th>Individual tx/s</th>
          <th>Loaded tx/s</th>
          <th>Concurrent Reads RPC/s</th>
          <th>What Changed</th>
        </tr>
      </thead>
      <tbody>
        {''.join(table_rows)}
      </tbody>
    </table>
  </section>

  <footer>Generated by <code>daemon/bench/commit-regressions/commit_infographic.py</code>. Rates are 3-round medians of sustained (&ge;5s) warmed loopback windows; white whiskers indicate min–max range across rounds.</footer>
</div>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--summary", type=Path, required=True)
    ap.add_argument("--notes", type=Path)
    ap.add_argument("--transport", type=Path)
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--title", default="eCashd v0.34.6-preview.1 — Commit-Regression Progression")
    args = ap.parse_args()
    summary = json.loads(args.summary.read_text())
    notes = json.loads(args.notes.read_text()) if args.notes and args.notes.exists() else None
    transport = json.loads(args.transport.read_text()) if args.transport and args.transport.exists() else None
    args.output.write_text(render_commit_infographic(summary, notes, transport, args.title))
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
