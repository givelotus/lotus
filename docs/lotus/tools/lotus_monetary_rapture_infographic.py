"""Infographic page: how economic rapture works.

Reads research/monetary-sim/rapture-paths.json (adoption and price paths on the accepted
constants, written by lotus_monetary_rapture.py) and reference-paths.json (fixed against
moving reference under a forced hardware leap, written by
lotus_monetary_reference_charts.py --paths, simulated at a tenth of the accepted scale).

Run: python3 docs/lotus/tools/lotus_monetary_rapture_infographic.py
Writes research/monetary-sim/economic-rapture.html, one self-contained file.
"""

from __future__ import annotations

import json

import lotus_monetary_sim as sim

SCALE = 10  # reference-paths.json was simulated at B_0 = 1,000,000 XPI
USD_PER_AVU_2026 = 0.10  # calibration.py electricity benchmark: 1 AVU = 1 kWh ≈ $0.10 in 2026 USD


def thin(xs, step, log=False, window=9):
    """A centred 9-month mean (of the logarithm for prices), then every `step`-th point:
    each line is the median of about 27 paths, which is jagged month to month."""
    import math
    v = [math.log(max(x, 1e-12)) for x in xs] if log else list(xs)
    h = window // 2
    sm = [sum(v[max(0, i - h):i + h + 1]) / len(v[max(0, i - h):i + h + 1]) for i in range(len(v))]
    return [float(f"{(math.exp(x) if log else x):.4g}") for x in sm[::step]]


def data() -> dict:
    paths = json.loads((sim.OUT_DIR / "rapture-paths.json").read_text())
    ref = json.loads((sim.OUT_DIR / "reference-paths.json").read_text())
    launch = paths["launch"]
    curves = {}
    for name, c in paths["curves"].items():
        curves[name] = {"tip": launch + c["tip"], "t": [round(launch + t, 2) for t in c["t"][::3]],
                        "N": [thin(q, 3) for q in c["N"]], "P": [thin(q, 3, log=True) for q in c["P"]]}
    leap = {}
    for rule in ("fixed", "moving"):
        base, hit = ref[f"{rule}|1"]["P"][1], ref[f"{rule}|100"]["P"][1]
        # Price with the leap as a share of the same future without it: free of scale.
        leap[rule] = [float(f"{100 * b / a:.4g}") for a, b in zip(base, hit)]
    c = sim.PROPOSED
    return {"launch": launch, "curves": curves, "milestones": paths["milestones"], "leap": leap,
            "usd_per_avu": USD_PER_AVU_2026,
            "b0": (c.r0 >> c.k_boot) / sim.ATOMS, "tg": c.tg / sim.ATOMS, "r0": c.r0 / sim.ATOMS,
            "tau": (1 << c.k_boot) * 120 / 31_557_600, "kref_years": (1 << c.k_ref) * 120 / 31_557_600}


PAGE = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>How economic rapture works</title>
<style>
:root {
  --paper: #fff; --panel: #faf7fb; --ink: #221c25; --soft: #6a6170; --line: #e3dae6; --grid: #efe8f1;
  --purple: #6b0080; --purple-soft: #c9a8d6; --wash: #f3ebf7;
  --early: #00a383; --typical: #6b0080; --late: #e0621f; --hyper: #b81d3a; --fixed: #8a8390;
  --sans: "Brandon Grotesque", "Avenir Next", Avenir, "Segoe UI", Arial, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #17121a; --panel: #1f1823; --ink: #f3edf5; --soft: #b3a8b9; --line: #3a2f40; --grid: #2a2130;
    --purple: #d08be6; --purple-soft: #6f4a7d; --wash: #2a1c31;
    --early: #2fd0ad; --typical: #d08be6; --late: #ff9257; --hyper: #ff6b81; --fixed: #8f8796;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 17px/1.56 var(--sans); }
main { width: min(92%, 68rem); margin: auto; padding: 3.5rem 0 5rem; }
.eyebrow { color: var(--purple); font-weight: 700; letter-spacing: .14em; text-transform: uppercase; font-size: .78rem; }
h1 { font-size: clamp(2.3rem, 6vw, 4.2rem); line-height: 1.04; margin: .5rem 0 1rem; letter-spacing: -.02em; }
h1 em { font-style: normal; color: var(--purple); }
.lede { font-size: 1.3rem; max-width: 44rem; color: var(--soft); margin: 0 0 1.6rem; }
.lede strong { color: var(--ink); }
.call { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 1.6rem; align-items: center; background: var(--purple);
  color: var(--paper); border-radius: 20px; padding: 2rem 2.2rem; margin: 0 0 1.4rem; }
@media (max-width: 48rem) { .call { grid-template-columns: 1fr; } }
.call-main { font-size: clamp(1.7rem, 4.2vw, 2.7rem); font-weight: 800; line-height: 1.12; letter-spacing: -.015em; }
.call-main em { font-style: normal; display: block; margin-top: .35rem; }
.call-side { font-size: 1.05rem; line-height: 1.45; }
.call-side span { display: block; margin-top: .8rem; font-weight: 700; font-size: .82rem; letter-spacing: .1em; text-transform: uppercase; opacity: .85; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(13.5rem, 1fr)); gap: 1rem; margin-bottom: 4rem; }
.tile { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 1.2rem 1.3rem 1.3rem; }
.tile b { display: block; font-size: 2.15rem; line-height: 1.1; color: var(--purple); letter-spacing: -.01em; }
.tile span { display: block; margin-top: .45rem; color: var(--soft); font-size: .95rem; line-height: 1.4; }
section { margin: 0 0 4.5rem; }
.num { display: inline-grid; place-items: center; width: 2.1rem; height: 2.1rem; border-radius: 50%; background: var(--purple);
  color: var(--paper); font-weight: 700; margin-right: .7rem; font-size: 1rem; vertical-align: .25em; }
h2 { font-size: clamp(1.5rem, 3.4vw, 2.1rem); line-height: 1.15; margin: 0 0 .5rem; letter-spacing: -.01em; }
.sub { color: var(--soft); max-width: 46rem; margin: 0 0 1.4rem; }
.sub strong { color: var(--ink); }
figure { margin: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 16px; padding: 1.1rem 1.1rem .7rem; position: relative; }
figure svg { display: block; width: 100%; height: auto; overflow: visible; }
.legend { display: flex; flex-wrap: wrap; gap: .35rem 1.3rem; font-size: .92rem; color: var(--soft); padding: 0 .3rem .5rem; }
.legend i { display: inline-block; width: 1.5rem; height: 3px; border-radius: 2px; vertical-align: middle; margin-right: .45rem; }
.note { font-size: .88rem; color: var(--soft); margin: .7rem .3rem 0; }
.tip { position: absolute; pointer-events: none; background: var(--paper); border: 1px solid var(--line); border-radius: 10px;
  padding: .55rem .75rem; font-size: .88rem; line-height: 1.45; box-shadow: 0 6px 24px rgba(40, 10, 50, .16); opacity: 0;
  transition: opacity .12s; white-space: nowrap; z-index: 2; }
.tip b { display: block; margin-bottom: .15rem; }
.tip i { display: inline-block; width: .7rem; height: .7rem; border-radius: 50%; margin-right: .4rem; }
.axis text, .lab { font: 13px var(--sans); fill: var(--soft); }
.lab-strong { font: 700 14px var(--sans); fill: var(--ink); }
.grid { stroke: var(--grid); stroke-width: 1; }
.phases { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; }
.phase { padding: 1.3rem 1.3rem 1.5rem; background: var(--panel); border-right: 1px solid var(--line); }
.phase:last-child { border-right: 0; }
.phase.hot { background: var(--wash); }
.phase small { color: var(--purple); font-weight: 700; letter-spacing: .1em; text-transform: uppercase; font-size: .74rem; }
.phase h3 { margin: .2rem 0 .1rem; font-size: 1.35rem; }
.phase .when { color: var(--soft); font-size: .92rem; margin-bottom: .7rem; }
.phase ul { margin: 0; padding-left: 1.1rem; font-size: .95rem; }
.phase li { margin: .25rem 0; }
.loop-wrap { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 1.5rem; align-items: center; }
@media (max-width: 48rem) { .loop-wrap { grid-template-columns: 1fr; } }
.loop-wrap ol { margin: 0; padding-left: 1.2rem; }
.loop-wrap li { margin: .55rem 0; }
.loop-wrap li strong { color: var(--purple); }
.node rect { fill: var(--paper); stroke: var(--purple); stroke-width: 2; }
.node text { font: 700 14.5px var(--sans); fill: var(--ink); text-anchor: middle; }
.node text.small { font: 13px var(--sans); fill: var(--soft); }
.loopfig svg { max-width: 40rem; margin: auto; }
.avu-card { background: var(--wash); border: 1px solid var(--line); border-radius: 16px; padding: 1.2rem 1.3rem; display: flex; flex-direction: column; gap: .7rem; }
.avu-card p { margin: 0; font-size: .96rem; line-height: 1.45; }
.avu-card .avu-def strong { color: var(--purple); }
.avu-card .avu-why { color: var(--soft); font-size: .92rem; }
.avu-table { width: 100%; border-collapse: collapse; background: var(--paper); border: 1px solid var(--line); border-radius: 10px; font-size: .88rem; margin-top: auto; }
.avu-table caption { caption-side: top; text-align: left; font-size: .78rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--soft); padding: 0 0 .35rem; background: transparent; }
.avu-table th, .avu-table td { padding: .4rem .65rem; border-bottom: 1px solid var(--line); text-align: left; }
.avu-table thead th { background: var(--panel); color: var(--soft); font-size: .8rem; }
.avu-table tbody tr:last-child td { border-bottom: 0; }
.avu-table .col-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.avu-dot { display: inline-block; width: .6rem; height: .6rem; border-radius: 50%; margin-right: .45rem; vertical-align: -1px; }
.badge { display: inline-grid; place-items: center; padding: 0 .55rem; height: 2.1rem; border-radius: 999px; background: var(--purple); color: var(--paper); font-weight: 700; margin-right: .7rem; font-size: .82rem; letter-spacing: .05em; vertical-align: .25em; }
footer { color: var(--soft); font-size: .9rem; border-top: 1px solid var(--line); padding-top: 1.4rem; max-width: 50rem; }
</style>
</head>
<body>
<main>
<div class="eyebrow">Lotus · the monetary design in pictures</div>
<h1>How <em>economic rapture</em> works</h1>
<p class="lede">A circle of people paying each other in Lotus grows slowly, then all at once.</p>
<div class="call">
<div class="call-main"><span style="opacity:.8">Lotus is still essentially free.</span><em>Get some early. Bring everyone you can.</em></div>
<div class="call-side">On the data we have, the people who arrive before the tipping point receive most of the supply, and every person you onboard brings that point closer.
<span>These are simulations. This is not financial advice. An earlier run from December 2026 that starts with thousands of users; the current forecast is on lotus.net/economic-rapture.</span></div>
</div>

<div class="tiles" id="tiles"></div>

<section>
<h2><span class="num">1</span>Slowly, then all at once</h2>
<p class="sub">Three simulated futures. The dot is the tipping point: the year the circle grows fastest.</p>
<figure><div class="legend" id="lg1"></div><svg id="c1" viewBox="0 0 980 440" role="img" aria-label="Adoption curves"></svg><div class="tip"></div>
<p class="note">People you can pay or be paid by, toward a ceiling of one billion. Band: the middle half of each group.</p></figure>
</section>

<section>
<h2><span class="num">2</span>The loop that tips it</h2>
<p class="sub">Each turn makes the next one easier. Past the tipping point, growth feeds itself.</p>
<figure class="loopfig"><svg id="loop" viewBox="0 0 640 520" role="img" aria-label="The feedback loop"></svg></figure>
</section>

<section>
<h2><span class="num">3</span>Real value of one XPI along the way</h2>
<p class="sub">Measured in <strong>AVU</strong> (1 AVU = 1 kWh ≈ 10¢ in 2026 USD), the real value climbs through the tipping point, overshoots, then <strong>settles near 0.21 AVU (≈ 2.1¢ in 2026 purchasing power)</strong>.</p>
<figure><div class="legend" id="lg2"></div><svg id="c2" viewBox="0 0 980 440" role="img" aria-label="Real value curves in AVU"></svg><div class="tip"></div>
<p class="note">AVU per XPI (1 AVU = 1 kWh ≈ 10¢ in 2026 USD). Includes fee burns + conservative 0–0.5%/yr voluntary burns (1–2%/yr nears zero net inflation or deflation); each step up is 10×.</p></figure>
</section>

<section>
<h2><span class="num">4</span>Nominal USD price under dollar inflation &amp; hyperinflation</h2>
<p class="sub">The simulation prices XPI in constant 2026 purchasing power. Because US dollars lose value to inflation, the <strong>nominal USD price rises</strong> even while real value holds near 0.21 AVU.</p>
<figure><div class="legend" id="lg_inf"></div><svg id="c_inf" viewBox="0 0 980 440" role="img" aria-label="Nominal USD price under inflation and hyperinflation"></svg><div class="tip"></div>
<p class="note">Typical path in nominal US dollars. Under hyperinflation, nominal dollar prices shoot off the chart while 1 XPI still buys the same ≈ 0.21 AVU of electricity.</p></figure>
</section>

<section>
<h2><span class="badge">AVU</span>What is an AVU?</h2>
<div class="avu-card" id="avu_card"></div>
</section>

<section>
<h2><span class="num">5</span>Who is paid, and when</h2>
<p class="sub">The <strong>bootstrap</strong> hands 42 trillion XPI to early participants and fades. The <strong>tail</strong> pays for security for good.</p>
<figure><div class="legend" id="lg3"></div><svg id="c3" viewBox="0 0 980 400" role="img" aria-label="Reward per block"></svg><div class="tip"></div>
<p class="note">XPI per block, one block every two minutes.</p></figure>
</section>

<section>
<h2><span class="num">6</span>The stabiliser: paid against the recent past</h2>
<p class="sub">The tail is paid against a two-year average of mining work, so a chip breakthrough <strong>cannot dilute holders for good</strong>.</p>
<figure><div class="legend" id="lg4"></div><svg id="c4" viewBox="0 0 980 400" role="img" aria-label="Price after a hardware leap"></svg><div class="tip"></div>
<p class="note">Price after a 100× chip leap, as a share of the price without it.</p></figure>
</section>

<section>
<h2><span class="num">7</span>Four phases</h2>
<p class="sub">Median dates from the simulations that tip, for a launch on 21 December 2026.</p>
<div class="phases" id="phases"></div>
</section>

<footer>
<p><strong>Simulations, not financial advice.</strong> Model scenarios on the constants accepted on 5 December 2026. About half of the modest-adoption paths and a tenth of the fast ones never tip; those are not drawn. No forecast of price, no promise of return.</p>
</footer>
</main>
<script>
const D = __DATA__;
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
const fmtUsers = n => n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + " billion" : n >= 1e6 ? Math.round(n / 1e6) + " million" : n >= 1e3 ? Math.round(n / 1e3) + " thousand" : Math.round(n) + "";
const fmtCents = p => {
  if (p >= 1e6) return "$" + (p / 1e6).toPrecision(3).replace(/\.0+$/, "") + "M";
  if (p >= 1e3) return "$" + (p / 1e3).toPrecision(3).replace(/\.0+$/, "") + "K";
  const c = p * 100;
  return c >= 100 ? "$" + p.toFixed(p < 10 ? 2 : 0) : c >= 10 ? c.toFixed(0) + "¢" : c >= 1 ? c.toFixed(1) + "¢" : c >= 0.01 ? c.toFixed(2) + "¢" : c.toPrecision(1) + "¢";
};
const fmtAvu = (p, tick = false) => {
  const a = p / (D.usd_per_avu || 0.1);
  if (tick) {
    const clean = Number(a.toPrecision(1));
    if (clean >= 1) return clean + " AVU";
    if (clean >= 0.001) return String(clean);
    const exp = Math.round(Math.log10(clean));
    return "10" + String(exp).replace("-", "−").replace(/\d/g, d => "⁰¹²³⁴⁵⁶⁷⁸⁹"[d]);
  }
  return (a >= 10 ? a.toFixed(0) : a >= 1 ? a.toFixed(1) : a >= 0.01 ? a.toFixed(2) : a >= 0.001 ? a.toFixed(3) : a.toPrecision(1)) + " AVU";
};
const fmtXpi = v => v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 1 : 2) + " million" : Math.round(v).toLocaleString("en-GB");

// Generic line chart with crosshair and tooltip. series: [{name, color, x, y, band:[lo,hi], dash, mark:{x,label}}]
function chart(id, o) {
  const svg = document.getElementById(id), fig = svg.parentNode, tip = fig.querySelector(".tip");
  const [, , W, H] = svg.getAttribute("viewBox").split(" ").map(Number);
  const m = { l: 76, r: o.right || 120, t: 18, b: 40 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
  const ty = o.log ? Math.log10 : v => v;
  const X = x => m.l + (x - o.x0) / (o.x1 - o.x0) * pw;
  const Y = v => m.t + ph - (ty(Math.max(v, o.log ? o.y0 : -1e99)) - ty(o.y0)) / (ty(o.y1) - ty(o.y0)) * ph;
  svg.innerHTML = "";
  const ax = el("g", { class: "axis" }); svg.appendChild(ax);
  for (const v of o.yticks) {
    ax.appendChild(el("line", { class: "grid", x1: m.l, x2: m.l + pw, y1: Y(v), y2: Y(v) }));
    ax.appendChild(el("text", { x: m.l - 10, y: Y(v) + 4, "text-anchor": "end" }, o.yfmt(v)));
  }
  for (const v of o.xticks) ax.appendChild(el("text", { x: X(v), y: H - 12, "text-anchor": "middle" }, o.xfmt ? o.xfmt(v) : v));
  for (const a of o.areas || []) {
    let d = ""; a.x.forEach((x, i) => d += (i ? "L" : "M") + X(x).toFixed(1) + " " + Y(a.hi[i]).toFixed(1));
    for (let i = a.x.length - 1; i >= 0; i--) d += "L" + X(a.x[i]).toFixed(1) + " " + Y(a.lo[i]).toFixed(1);
    svg.appendChild(el("path", { d: d + "Z", fill: a.color, opacity: a.opacity || .14, stroke: css("--panel"), "stroke-width": a.gap ? 2 : 0 }));
  }
  for (const v of o.vlines || []) {
    svg.appendChild(el("line", { x1: X(v.x), x2: X(v.x), y1: m.t, y2: m.t + ph, stroke: css("--soft"), "stroke-dasharray": "4 5", "stroke-width": 1 }));
    svg.appendChild(el("text", { class: "lab", x: X(v.x) + 8, y: m.t + 14 }, v.label));
  }
  for (const s of o.series) {
    let d = "", lastX = s.x[s.x.length - 1], lastY = s.y[s.y.length - 1], clipped = false;
    for (let i = 0; i < s.x.length; i++) {
      const x = s.x[i], y = s.y[i];
      if (x < o.x0 || x > o.x1) continue;
      if (s.clipMax && y > o.y1) {
        if (i > 0 && s.y[i - 1] < o.y1) {
          const prevY = Math.max(s.y[i - 1], o.log ? o.y0 : -1e99);
          const frac = (ty(o.y1) - ty(prevY)) / (ty(y) - ty(prevY));
          lastX = s.x[i - 1] + frac * (x - s.x[i - 1]);
          lastY = o.y1;
          d += (d ? "L" : "M") + X(lastX).toFixed(1) + " " + Y(lastY).toFixed(1);
        }
        clipped = true;
        break;
      }
      d += (d ? "L" : "M") + X(x).toFixed(1) + " " + Y(y).toFixed(1);
      lastX = x; lastY = y;
    }
    svg.appendChild(el("path", { d, fill: "none", stroke: s.color, "stroke-width": s.width || 3, "stroke-linejoin": "round", "stroke-linecap": "round", "stroke-dasharray": s.dash || "" }));
    if (s.mark) {
      const i = s.x.findIndex(x => x >= s.mark.x), cx = X(s.x[i]), cy = Y(s.y[i]);
      svg.appendChild(el("circle", { cx, cy, r: 7, fill: s.color, stroke: css("--panel"), "stroke-width": 3 }));
      svg.appendChild(el("text", { class: "lab-strong", x: cx + (s.mark.dx || -12), y: cy + (s.mark.dy || -12), "text-anchor": s.mark.anchor || "end" }, s.mark.label));
    }
    if (s.end) {
      const ex = X(Math.min(lastX, o.x1)) + 8, ey = clipped ? Y(lastY) + 14 : Y(lastY) + 5 + (s.endDy || 0);
      svg.appendChild(el("text", { class: "lab-strong", x: ex, y: ey, fill: s.color }, s.end));
    }
  }
  const cross = el("line", { y1: m.t, y2: m.t + ph, stroke: css("--soft"), "stroke-width": 1, opacity: 0 }); svg.appendChild(cross);
  const dots = o.series.map(s => svg.appendChild(el("circle", { r: 5, fill: s.color, stroke: css("--panel"), "stroke-width": 2, opacity: 0 })));
  const hit = el("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "transparent" }); svg.appendChild(hit);
  hit.addEventListener("pointermove", ev => {
    const r = svg.getBoundingClientRect(), k = W / r.width, px = (ev.clientX - r.left) * k;
    const xv = o.x0 + (px - m.l) / pw * (o.x1 - o.x0);
    cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("opacity", .5);
    let html = "<b>" + (o.xtip ? o.xtip(xv) : Math.round(xv)) + "</b>";
    o.series.forEach((s, n) => {
      let i = 0, best = 1e9; s.x.forEach((x, j) => { const dd = Math.abs(x - xv); if (dd < best) { best = dd; i = j; } });
      dots[n].setAttribute("cx", X(s.x[i])); dots[n].setAttribute("cy", Y(s.y[i])); dots[n].setAttribute("opacity", 1);
      html += '<div><i style="background:' + s.color + '"></i>' + s.name + ": " + o.vfmt(s.y[i]) + "</div>";
    });
    tip.innerHTML = html; tip.style.opacity = 1;
    const fr = fig.getBoundingClientRect(); let left = ev.clientX - fr.left + 16;
    if (left + tip.offsetWidth > fr.width - 8) left = ev.clientX - fr.left - tip.offsetWidth - 16;
    tip.style.left = left + "px"; tip.style.top = (ev.clientY - fr.top - 20) + "px";
  });
  hit.addEventListener("pointerleave", () => { cross.setAttribute("opacity", 0); dots.forEach(d => d.setAttribute("opacity", 0)); tip.style.opacity = 0; });
}
const legend = (id, items) => document.getElementById(id).innerHTML = items.map(([c, t, dash]) => '<span><i style="background:' + (dash ? "repeating-linear-gradient(90deg," + c + " 0 6px,transparent 6px 10px)" : c) + '"></i>' + t + "</span>").join("");

function draw() {
  const C = D.curves, names = { early: "Early", typical: "Typical", late: "Late" }, col = { early: css("--early"), typical: css("--typical"), late: css("--late") };
  const yr = v => Math.floor(v), order = ["early", "typical", "late"], x1 = Math.floor(D.launch) + 60;
  const at = (c, x) => c.t.findIndex(t => t >= x);
  const typ = C.typical, ti = at(typ, typ.tip), ms = D.milestones, rate = D.usd_per_avu || 0.1;
  document.getElementById("tiles").innerHTML = [
    ["42 trillion", "XPI for early participants. Half is paid out in the first eleven years."],
    [yr(C.early.tip) + "–" + yr(typ.tip + 2), "when the tipping point most often comes."],
    ["< " + fmtAvu(0.0001), "real value before the first million people (< 0.01¢ in 2026 USD)."],
    ["≈ " + fmtAvu(ms["year 40"].price[1]), "where real value settles (≈ " + fmtCents(ms["year 40"].price[1]) + " in 2026 USD; nominal USD climbs with inflation)."],
  ].map(([b, s]) => '<div class="tile"><b>' + b + "</b><span>" + s + "</span></div>").join("");

  legend("lg1", order.map(k => [col[k], names[k] + " (tips " + yr(C[k].tip) + ")"]));
  chart("c1", { x0: D.launch, x1, y0: 0, y1: 1e9, yticks: [0, 2.5e8, 5e8, 7.5e8, 1e9], yfmt: v => v ? v / 1e6 + "M" : "0",
    xticks: [2030, 2040, 2050, 2060, 2070, 2080], vfmt: fmtUsers, xtip: v => "Year " + yr(v), right: 80,
    areas: order.map(k => ({ x: C[k].t, lo: C[k].N[0], hi: C[k].N[2], color: col[k], opacity: .13 })),
    series: order.map(k => ({ name: names[k], color: col[k], x: C[k].t, y: C[k].N[1], mark: { x: C[k].tip, label: "Tipping point " + yr(C[k].tip), dx: k == "late" ? -14 : 14, anchor: k == "late" ? "end" : "start", dy: k == "late" ? -10 : 6 } })) });

  legend("lg2", order.map(k => [col[k], names[k]]));
  chart("c2", { log: true, x0: D.launch, x1, y0: 1e-5, y1: 10, yticks: [1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1, 10], yfmt: v => fmtAvu(v * rate, true),
    xticks: [2030, 2040, 2050, 2060, 2070, 2080], vfmt: v => fmtAvu(v * rate) + " (" + fmtCents(v * rate) + " 2026 USD)", xtip: v => "Year " + yr(v), right: 80,
    series: order.map(k => ({ name: names[k], color: col[k], x: C[k].t, y: C[k].P[1].map(p => p / rate), mark: { x: C[k].tip, label: names[k], dx: k == "early" ? -12 : 14, anchor: k == "early" ? "end" : "start", dy: k == "early" ? -8 : 18 } })) });

  const infScen = [
    ["0%/yr (2026 USD = AVU)", 0, css("--purple"), "5 5", false],
    ["3%/yr (historical USD)", 0.03, css("--early"), "", false],
    ["8%/yr (high inflation)", 0.08, css("--late"), "", false],
    ["50%/yr (hyperinflation)", 0.50, css("--hyper"), "", true],
  ];
  legend("lg_inf", infScen.map(([nm, , c, dash]) => [c, nm, Boolean(dash)]));
  chart("c_inf", { log: true, x0: D.launch, x1, y0: 1e-4, y1: 1e6, yticks: [1e-4, 1e-2, 1, 1e2, 1e4, 1e6], yfmt: v => fmtCents(v),
    xticks: [2030, 2040, 2050, 2060, 2070, 2080], vfmt: fmtCents, xtip: v => "Year " + yr(v), right: 92,
    series: infScen.map(([nm, r, c, dash, clipMax]) => {
      const y = typ.P[1].map((p, i) => p * Math.pow(1 + r, Math.max(0, typ.t[i] - D.launch)));
      return { name: nm, color: c, x: typ.t, y, dash, clipMax, width: clipMax ? 3.2 : 2.8, end: clipMax ? "$1M+" : fmtCents(y[y.length - 1]) };
    }) });

  const p40 = ms["year 40"].price[1];
  const rows = [
    ["0%/yr (2026 USD)", css("--purple"), fmtAvu(p40), fmtCents(p40)],
    ["3%/yr (historical)", css("--early"), fmtAvu(p40), fmtCents(p40 * Math.pow(1.03, 40))],
    ["8%/yr (high)", css("--late"), fmtAvu(p40), fmtCents(p40 * Math.pow(1.08, 40))],
    ["50%/yr (hyperinflation)", css("--hyper"), fmtAvu(p40), fmtCents(p40 * Math.pow(1.50, 40))],
    ["50%/mo (Cagan collapse)", css("--hyper"), fmtAvu(p40), "adds zeros monthly"],
  ];
  document.getElementById("avu_card").innerHTML =
    '<p class="avu-def"><strong>1 AVU = 1 kWh of electricity.</strong> An Arbitrary Value Unit (≈ 10¢ in 2026 USD) is the fundamental unit of value in the economy underneath all other products, pricing money against physical energy rather than an inflating fiat currency.</p>' +
    '<p class="avu-why">Central banks can print dollars, not kilowatt-hours. Lotus’s adaptive PoW policy anchors real purchasing power in AVU—so even under severe inflation or hyperinflation, XPI holds its energy value while its nominal USD price rises.</p>' +
    '<table class="avu-table"><caption>Year 40 (2067) settled price per XPI</caption><thead><tr><th>USD inflation</th><th class="col-num">Real (AVU)</th><th class="col-num">Nominal USD</th></tr></thead><tbody>' +
    rows.map(([nm, c, a, u]) => '<tr><td><i class="avu-dot" style="background:' + c + '"></i>' + nm + '</td><td class="col-num">' + a + '</td><td class="col-num"><strong>' + u + '</strong></td></tr>').join("") +
    '</tbody></table>';

  const yrs = [], boot = [], tail = [], tot = [];
  for (let t = 0; t <= 60; t += 0.5) { yrs.push(D.launch + t); const b = D.b0 * Math.exp(-t / D.tau); boot.push(b); tail.push(D.tg); tot.push(b + D.tg); }
  legend("lg3", [[css("--purple"), "Bootstrap: the early distribution"], [css("--early"), "Tail: pays for security, for good"]]);
  chart("c3", { x0: D.launch, x1, y0: 0, y1: 13e6, yticks: [0, 2.5e6, 5e6, 7.5e6, 1e7, 1.25e7], yfmt: v => v ? v / 1e6 + "M" : "0",
    xticks: [2030, 2040, 2050, 2060, 2070, 2080], vfmt: v => fmtXpi(v) + " XPI", xtip: v => "Year " + yr(v), right: 40,
    areas: [{ x: yrs, lo: yrs.map(() => 0), hi: tail, color: css("--early"), opacity: .8, gap: 1 }, { x: yrs, lo: tail, hi: tot, color: css("--purple"), opacity: .85, gap: 1 }],
    vlines: [{ x: D.launch + D.tau * Math.LN2, label: "Half the reserve paid out" }],
    series: [{ name: "Bootstrap", color: css("--purple"), x: yrs, y: boot, width: 0.01 }, { name: "Tail", color: css("--early"), x: yrs, y: tail, width: 0.01 }, { name: "Both", color: css("--ink"), x: yrs, y: tot, width: 0.01 }] });

  const ly = D.leap.fixed.map((_, i) => D.launch + i + 1), n60 = 60, pct = v => Math.round(v) + "%";
  legend("lg4", [[css("--purple"), "Moving reference (accepted)"], [css("--fixed"), "Fixed reference (replaced)", 1]]);
  chart("c4", { x0: D.launch, x1, y0: 0, y1: 125, yticks: [0, 25, 50, 75, 100, 125], yfmt: pct,
    xticks: [2030, 2040, 2050, 2060, 2070, 2080], vfmt: pct, xtip: v => "Year " + yr(v), right: 150,
    vlines: [{ x: D.launch + 12, label: "Chips get 100× more efficient" }],
    series: [{ name: "Fixed reference", color: css("--fixed"), x: ly.slice(0, n60), y: D.leap.fixed.slice(0, n60), dash: "7 6", end: "Fixed: " + pct(D.leap.fixed[n60 - 1]) },
      { name: "Moving reference", color: css("--purple"), x: ly.slice(0, n60), y: D.leap.moving.slice(0, n60), width: 3.5, end: "Moving: " + pct(D.leap.moving[n60 - 1]) }] });

  const my = k => yr(D.launch + ms[k].year[1]), pk = ms["price peak"];
  document.getElementById("phases").innerHTML = [
    ["Phase 1", "Seed", "Launch to " + my("1 million"), ["Friends, gifts, first shops", "A Lotus is essentially free"], 0],
    ["Phase 2", "Spark", my("1 million") + " to " + my("100 million"), ["One million people, then ten, then a hundred", "Real value passes " + fmtAvu(ms["10 million"].price[1]) + ", then " + fmtAvu(ms["100 million"].price[1])], 0],
    ["Phase 3", "Rapture", "Around " + yr(typ.tip) + " on the typical path", [fmtUsers(typ.N[1][ti]) + " people at the tipping point", "Value " + fmtAvu(typ.P[1][ti]) + " and climbing; peak near " + fmtAvu(pk.price[1]) + " about " + Math.round(pk.years_after_tipping) + " years later"], 1],
    ["Phase 4", "Settle", "The decades after", ["Real value holds near " + fmtAvu(ms["year 40"].price[1]) + " (" + fmtCents(ms["year 40"].price[1]) + " in 2026 USD)", "The bootstrap has faded; the tail pays for security"], 0],
  ].map(([s, h, w, li, hot]) => '<div class="phase' + (hot ? " hot" : "") + '"><small>' + s + "</small><h3>" + h + '</h3><div class="when">' + w + "</div><ul>" + li.map(x => "<li>" + x + "</li>").join("") + "</ul></div>").join("");

  // The loop
  const g = document.getElementById("loop"); g.innerHTML = "";
  const cx = 320, cy = 262, R = 212, P = css("--purple");
  const nodes = [["A first balance", "a gift from a friend"], ["More people to pay", "shops and employers join"], ["A Lotus is worth more", "more trade, scarce supply"], ["Mining pays", "the chain is safer"], ["Early hands hold value", "and spend it onward"]];
  const defs = el("defs"); const mk = el("marker", { id: "arr", viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
  mk.appendChild(el("path", { d: "M0 0L10 5L0 10z", fill: P })); defs.appendChild(mk); g.appendChild(defs);
  const ang = i => -Math.PI / 2 + i * 2 * Math.PI / nodes.length;
  nodes.forEach((_, i) => {
    const a0 = ang(i) + 0.53, a1 = ang(i + 1) - 0.53;
    g.appendChild(el("path", { d: "M" + (cx + R * Math.cos(a0)) + " " + (cy + R * Math.sin(a0)) + "A" + R + " " + R + " 0 0 1 " + (cx + R * Math.cos(a1)) + " " + (cy + R * Math.sin(a1)),
      fill: "none", stroke: P, "stroke-width": 3, "marker-end": "url(#arr)", "stroke-linecap": "round" }));
  });
  g.appendChild(el("circle", { cx, cy, r: 74, fill: css("--wash") }));
  g.appendChild(el("text", { class: "lab-strong", x: cx, y: cy - 8, "text-anchor": "middle", style: "font-size:17px" }, "Tipping point"));
  g.appendChild(el("text", { class: "lab", x: cx, y: cy + 14, "text-anchor": "middle" }, "the loop feeds itself"));
  nodes.forEach(([a, b], i) => {
    const x = cx + R * Math.cos(ang(i)), y = cy + R * Math.sin(ang(i)), n = el("g", { class: "node" });
    n.appendChild(el("rect", { x: x - 94, y: y - 30, width: 188, height: 60, rx: 14 }));
    n.appendChild(el("text", { x, y: y - 3 }, (i + 1) + ". " + a)); n.appendChild(el("text", { class: "small", x, y: y + 17 }, b)); g.appendChild(n);
  });
}
draw();
document.title = "h=" + Math.ceil(document.documentElement.scrollHeight);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);
</script>
</body>
</html>
"""


WIDE_CSS = r"""
html, body { width: 1920px; height: 1200px; overflow: hidden; }
body { font-size: 15px; }
main { width: 1920px; height: 1200px; margin: 0; padding: 34px 44px 30px; display: grid; grid-template-columns: 500px minmax(0, 1fr); gap: 36px; }
.left { display: flex; flex-direction: column; min-height: 0; }
h1 { font-size: 62px; margin: 6px 0 10px; }
.lede { font-size: 20px; margin: 0 0 18px; }
.call { grid-template-columns: 1fr; gap: 12px; padding: 22px 24px; margin: 0 0 18px; }
.call-main { font-size: 33px; }
.call-side { font-size: 15.5px; }
.loopfig { flex: 1; display: grid; place-items: center; padding: 8px; min-height: 0; }
.loopfig svg { width: 100%; max-height: 100%; }
.left footer { border: 0; padding: 12px 2px 0; font-size: 12.5px; line-height: 1.4; max-width: none; }
.left footer p { margin: 0; }
.right { display: grid; grid-template-rows: auto 1fr 1fr 1fr auto; gap: 14px; min-height: 0; }
.tiles { grid-template-columns: repeat(4, 1fr); gap: 14px; margin: 0; }
.tile { padding: 11px 14px 12px; }
.tile b { font-size: 27px; }
.tile span { font-size: 12.5px; margin-top: 3px; line-height: 1.3; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; min-height: 0; }
section { margin: 0; display: flex; flex-direction: column; min-height: 0; }
h2 { font-size: 19px; margin: 0 0 5px; white-space: nowrap; }
.num, .badge { height: 26px; font-size: 13px; margin-right: 8px; vertical-align: 2px; }
.num { width: 26px; }
figure { padding: 8px 12px 6px; flex: 1; display: flex; flex-direction: column; min-height: 0; }
figure > svg { flex: 1; min-height: 0; }
.legend { font-size: 12px; padding: 0 2px 2px; gap: 2px 12px; }
.note { font-size: 11.5px; margin: 2px 2px 0; line-height: 1.3; }
.avu-card { flex: 1; padding: 10px 12px 8px; gap: 5px; border-radius: 14px; min-height: 0; }
.avu-card p { font-size: 12.5px; line-height: 1.32; }
.avu-card .avu-why { font-size: 11.8px; }
.avu-table { font-size: 11.5px; }
.avu-table caption { font-size: 10.5px; padding-bottom: 2px; }
.avu-table th, .avu-table td { padding: 2.5px 6px; }
.phase { padding: 10px 14px 11px; }
.phase small { display: block; margin-bottom: 1px; }
.phase h3 { font-size: 18px; display: inline; margin-right: 6px; }
.phase .when { display: inline; font-size: 12.5px; }
.phase ul { margin-top: 4px; font-size: 12.5px; }
.phase li { margin: 1px 0; }
.phases { grid-template-columns: repeat(4, 1fr); }
"""

WIDE_BODY = r"""<body>
<main>
<div class="left">
<div class="eyebrow">Lotus · the monetary design in pictures</div>
<h1>How <em>economic rapture</em> works</h1>
<p class="lede">A circle of people paying each other in Lotus grows slowly, then all at once.</p>
<div class="call">
<div class="call-main"><span style="opacity:.8">Lotus is still essentially free.</span><em>Get some early. Bring everyone you can.</em></div>
<div class="call-side">On the data we have, the people who arrive before the tipping point receive most of the supply, and every person you onboard brings that point closer.
<span>These are simulations. This is not financial advice. An earlier run from December 2026 that starts with thousands of users; the current forecast is on lotus.net/economic-rapture.</span></div>
</div>
<figure class="loopfig"><svg id="loop" viewBox="0 0 640 520" role="img" aria-label="The feedback loop"></svg></figure>
<footer><p><strong>Simulations, not financial advice.</strong> Model scenarios on the constants accepted on 5 December 2026. About half of the modest-adoption paths and a tenth of the fast ones never tip; those are not drawn.</p></footer>
</div>
<div class="right">
<div class="tiles" id="tiles"></div>
<div class="row">
<section><h2><span class="num">1</span>Slowly, then all at once</h2>
<figure><div class="legend" id="lg1"></div><svg id="c1" viewBox="0 0 640 205"></svg><div class="tip"></div><p class="note">People you can pay or be paid by. Dot: the tipping point.</p></figure></section>
<section><h2><span class="num">2</span>Real value of one XPI along the way</h2>
<figure><div class="legend" id="lg2"></div><svg id="c2" viewBox="0 0 640 205"></svg><div class="tip"></div><p class="note">AVU per XPI (1 AVU = 1 kWh ≈ 10¢ in 2026 USD). Fee burns + 0–0.5%/yr voluntary burns (1–2%/yr nears zero/deflation); each step is 10×.</p></figure></section>
</div>
<div class="row">
<section><h2><span class="num">3</span>Nominal USD under inflation &amp; hyperinflation</h2>
<figure><div class="legend" id="lg_inf"></div><svg id="c_inf" viewBox="0 0 640 205"></svg><div class="tip"></div><p class="note">Typical path in nominal USD. Real value stays anchored near 0.21 AVU.</p></figure></section>
<section><h2><span class="badge">AVU</span>What is an AVU?</h2>
<div class="avu-card" id="avu_card"></div></section>
</div>
<div class="row">
<section><h2><span class="num">4</span>Who is paid, and when</h2>
<figure><div class="legend" id="lg3"></div><svg id="c3" viewBox="0 0 640 205"></svg><div class="tip"></div><p class="note">XPI per block. The bootstrap hands 42 trillion XPI to early participants.</p></figure></section>
<section><h2><span class="num">5</span>A chip breakthrough cannot dilute holders</h2>
<figure><div class="legend" id="lg4"></div><svg id="c4" viewBox="0 0 640 205"></svg><div class="tip"></div><p class="note">Price after a 100× chip leap, as a share of the price without it.</p></figure></section>
</div>
<div class="phases" id="phases"></div>
</div>
</main>
"""


def wide_page() -> str:
    """The same graphics on one 1920 x 1200 screen (16:10), for a widescreen image."""
    head, rest = PAGE.split("</style>", 1)
    script = rest[rest.index("<script>"):]
    script = script.replace('const m = { l: 76, r: o.right || 120, t: 18, b: 40 }',
                            'const m = { l: 58, r: Math.min(o.right || 120, 96), t: 12, b: 30 }')
    for old, new in (('label: "Tipping point " + yr(C[k].tip)', 'label: "" + yr(C[k].tip)'),
                     ('"Around " + yr(typ.tip) + " on the typical path"', '"around " + yr(typ.tip)')):
        assert old in script, old
        script = script.replace(old, new)
    return head + WIDE_CSS + "</style>\n</head>\n" + WIDE_BODY + script


def main() -> None:
    blob = json.dumps(data(), separators=(",", ":"))
    wide = sim.OUT_DIR / "economic-rapture-wide.html"
    wide.write_text(wide_page().replace("__DATA__", blob))

    out = sim.OUT_DIR / "economic-rapture.html"
    out.write_text(PAGE.replace("__DATA__", json.dumps(data(), separators=(",", ":"))))
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
