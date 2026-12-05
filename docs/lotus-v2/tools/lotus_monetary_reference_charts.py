"""Charts for the moving reference: one self-contained HTML page.

Reads research/monetary-sim/reference.json, reference-fine.json, reference-burn.json and
reference-paths.json (year-by-year quartiles of fast-adoption paths toward 1 billion users,
fixed against moving reference, with forced efficiency leaps of 100x and 1,000x in year 12;
`--paths` regenerates it, about two minutes). Amounts are shown at the proposed 10x scale:
XPI x 10, price / 10.

Run: python3 docs/lotus-v2/tools/lotus_monetary_reference_charts.py [--paths]
Writes research/monetary-sim/reference-charts.html.
"""

from __future__ import annotations

import json
import sys
from multiprocessing import Pool

import numpy as np

import lotus_monetary_reference as ref
import lotus_monetary_sim as sim
from lotus_monetary_sim import ATOMS

SCALE = 10  # proposed scale over the simulated B_0 = 1,000,000 XPI
DRAWS = 32


def _path(job):
    rule, leap = job
    cons = sim.FIXED_SET if rule == "fixed" else ref.moving(240_000, 19, "ema")
    p = sim.draw(DRAWS, "fast", seed=31)
    if leap > 1:
        p["shock_asic"] = np.full(DRAWS, float(leap))
        p["shock_year"] = np.full(DRAWS, 12.0)
    o = sim.simulate(p, cons, ceiling=1e9, shock="asic" if leap > 1 else "none", years=100.0, dt=2.0,
                     rec_days=365.25, seed=5)
    ign = o["N"][-1] >= 0.25e9

    def q(x):
        return [[float(v) for v in np.percentile(x[:, ign], pc, axis=1)] for pc in (25, 50, 75)]
    boot = np.minimum(1.0, cons.r0 / ATOMS / o["minted"])
    return f"{rule}|{leap}", {"P": q(o["P"]), "minted": q(o["minted"]), "T": q(o["T"]), "B": q(o["B"]),
                              "infl": q(o["infl"]), "sr": q(o["sr"]), "boot": q(boot), "N": q(o["N"]),
                              "n_ign": int(ign.sum())}


def paths() -> dict:
    with Pool() as pool:
        return dict(pool.map(_path, [(a, b) for a in ("fixed", "moving") for b in (1, 100, 1000)]))


def page() -> str:
    d = sim.OUT_DIR
    paths_ = json.loads((d / "reference-paths.json").read_text())
    grid = json.loads((d / "reference.json").read_text())["grid"]
    fine = json.loads((d / "reference-fine.json").read_text())
    burn = json.loads((d / "reference-burn.json").read_text())

    def sc(a, f):
        return [[v * f for v in row] for row in a]
    series = {}
    for key, v in paths_.items():
        series[key] = {"P": sc(v["P"], 1 / SCALE), "minted": sc(v["minted"], SCALE), "T": sc(v["T"], SCALE),
                       "B": sc(v["B"], SCALE), "infl": sc(v["infl"], 100), "boot": sc(v["boot"], 100)}
    heat = {k: float(np.nanmean([c["handoff"] for c in cells.values()])) for k, cells in fine.items()}
    burns = {f"{k.split('|')[0]}|{float(k.split('|')[1]):g}": float(np.median([c["infl_late"] for c in v.values()])) * 100
             for k, v in burn.items()}
    f1, m1, f100, m100 = (paths_[k] for k in ("fixed|1", "moving|1", "fixed|100", "moving|100"))
    tiles = {
        "hand_fixed": round(100 * grid["fixed|0|700"]["handoff"]), "hand_moving": round(100 * heat["ema|19|240000"]),
        "leap_fixed": round(100 * (1 - f100["P"][1][39] / f1["P"][1][39])),
        "leap_moving": round(100 * (1 - m100["P"][1][39] / m1["P"][1][39])),
        "boot_fixed": round(100 * f1["boot"][1][-1], 1), "boot_moving": round(100 * m1["boot"][1][-1]),
        "n_fixed": f1["n_ign"], "n_moving": m1["n_ign"],
    }
    data = {"series": series, "heat": heat, "burn": burns, "tiles": tiles, "scale": SCALE}
    return TEMPLATE.replace("/*DATA*/", json.dumps(data, separators=(",", ":")))


TEMPLATE = r"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lotus tail: fixed reference against a slow work average</title>
<style>
.viz-root{color-scheme:light;--surface:#ffffff;--page:#f6f6f6;--ink:#191919;--ink2:#666666;--grid:#e7e7e7;
--s1:#257de0;--s2:#f47230;--s3:#00b894;--o1:#84b9f3;--o2:#519ced;--o3:#257de0;--o4:#0f4a96;--band:#efefef}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;--surface:#191919;--page:#101010;
--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--s1:#338ced;--s2:#e76624;--s3:#00a888;--o1:#cce3fd;--o2:#84b9f3;--o3:#338ced;--o4:#1757ac;--band:#262626}}
:root[data-theme="dark"] .viz-root{color-scheme:dark;--surface:#191919;--page:#101010;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;
--s1:#338ced;--s2:#e76624;--s3:#00a888;--o1:#cce3fd;--o2:#84b9f3;--o3:#338ced;--o4:#1757ac;--band:#262626}
body{margin:0}
.viz-root{background:var(--page);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;padding:28px 20px 48px}
.wrap{max-width:1120px;margin:0 auto}
h1{font-size:24px;margin:0 0 6px;text-wrap:balance}
.lede{color:var(--ink2);max-width:74ch;margin:0 0 20px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;margin-bottom:16px}
.tile,.card{background:var(--surface);border-radius:10px;padding:16px}
.tile .k{color:var(--ink2);font-size:12.5px}
.tile .v{font-size:26px;font-weight:650;font-variant-numeric:tabular-nums;margin:4px 0 2px}
.tile .v small{font-size:14px;font-weight:500;color:var(--ink2)}
.tile .n{color:var(--ink2);font-size:12.5px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(480px,1fr));gap:12px}
@media (max-width:560px){.grid{grid-template-columns:1fr}}
.card h2{font-size:15px;margin:0 0 2px;text-wrap:balance}
.card .sub{color:var(--ink2);font-size:12.5px;margin:0 0 8px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12.5px;color:var(--ink2);margin-bottom:4px}
.legend i{display:inline-block;width:14px;height:3px;border-radius:2px;vertical-align:middle;margin-right:5px}
.plot{position:relative}
svg{display:block;width:100%;height:auto;overflow:visible}
svg text{fill:var(--ink2);font-size:11px;font-variant-numeric:tabular-nums}
svg .lab{fill:var(--ink);font-size:11.5px}
.tip{position:absolute;pointer-events:none;background:var(--surface);border:1px solid var(--grid);border-radius:8px;padding:8px 10px;font-size:12px;
box-shadow:0 4px 14px rgba(0,0,0,.14);white-space:nowrap;display:none;z-index:2;font-variant-numeric:tabular-nums}
.tip b{display:block;margin-bottom:3px}.tip i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}
details{margin-top:8px;font-size:12px;color:var(--ink2)}
table{border-collapse:collapse;margin-top:6px;font-variant-numeric:tabular-nums}
td,th{padding:2px 10px 2px 0;text-align:right;font-weight:400}th{color:var(--ink)}td:first-child,th:first-child{text-align:left}
.foot{color:var(--ink2);font-size:12.5px;margin-top:18px;max-width:90ch}
</style></head><body><div class="viz-root"><div class="wrap">
<h1>What a slow work average does to the Lotus tail</h1>
<p class="lede">Simulated paths, not a forecast. Each line is the median of the fast-adoption paths that reach 1 billion users; shaded bands are the middle half. Amounts are at the proposed scale: a 42 trillion XPI reserve and a 2.4 million XPI base tail.</p>
<div class="tiles" id="tiles"></div>
<div class="grid" id="grid"></div>
<p class="foot">Fixed reference: tail = base × √(work ÷ genesis work), base 7,000 XPI. Slow average: tail = base × √(work ÷ two-year average of work), base 2,400,000 XPI. Both: bootstrap reserve 42 trillion XPI, halving about every 11 years. Hardware leaps are forced in year 12 on top of the ASIC arrival the model already assumes. Source: lotus_monetary_reference.py and lotus_monetary_reference_charts.py; data in reference*.json beside this file.</p>
</div></div>
<script>
const D=/*DATA*/;
const NS="http://www.w3.org/2000/svg";
const el=(t,a={},p)=>{const e=document.createElementNS(NS,t);for(const k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e};
const h=(t,c,p,html)=>{const e=document.createElement(t);if(c)e.className=c;if(html!=null)e.innerHTML=html;if(p)p.appendChild(e);return e};
const sig=(v,n=2)=>{if(v===0)return"0";const m=Math.pow(10,n-1-Math.floor(Math.log10(Math.abs(v))));return String(Math.round(v*m)/m)};
const usd=v=>v>=1?"$"+sig(v,3):sig(v*100,2)+"¢";
const xpi=v=>{for(const[s,u]of[[1e15,"Q"],[1e12,"T"],[1e9,"B"],[1e6,"M"],[1e3,"k"]])if(v>=s)return sig(v/s,3)+u;return sig(v,3)};
const pct=v=>sig(v,2)+"%";
function card(title,sub){const c=h("div","card",document.getElementById("grid"));h("h2","",c,title);h("p","sub",c,sub);return c}
function lineChart(c,o){
  const W=520,H=300,L=52,R=o.right||96,T=10,B=30,n=o.series[0].v.length;
  if(o.series.length>1){const lg=h("div","legend",c);o.series.forEach(s=>h("span","",lg,`<i style="background:var(${s.c})"></i>${s.name}`))}
  const plot=h("div","plot",c),svg=el("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":o.aria},plot);
  const all=o.series.flatMap(s=>[...s.v,...(s.band?s.band.flat():[])]).concat((o.refs||[]).map(r=>r.y)).filter(v=>!o.log||v>0);
  let lo=o.min??Math.min(...all),hi=o.max??Math.max(...all);
  if(o.log){lo=Math.pow(10,Math.floor(Math.log10(lo)));hi=Math.pow(10,Math.ceil(Math.log10(hi)))}
  const fy=v=>o.log?Math.log10(Math.max(v,lo)):v,y0=fy(lo),y1=fy(hi);
  const X=i=>L+(i/(n-1))*(W-L-R),Y=v=>T+(1-(fy(v)-y0)/(y1-y0))*(H-T-B);
  const ticks=[];if(o.log){const step=Math.max(1,Math.round((y1-y0)/6));for(let e=y0;e<=y1+1e-9;e+=step)ticks.push(Math.pow(10,e))}else for(let i=0;i<=5;i++)ticks.push(lo+(hi-lo)*i/5);
  ticks.forEach(t=>{el("line",{x1:L,x2:W-R,y1:Y(t),y2:Y(t),stroke:"var(--grid)","stroke-width":1},svg);el("text",{x:L-6,y:Y(t)+4,"text-anchor":"end"},svg).textContent=o.fmt(t)});
  for(let yr=0;yr<=100;yr+=20){const i=Math.min(n-1,Math.max(0,yr-1));el("text",{x:X(i),y:H-10,"text-anchor":"middle"},svg).textContent=yr===0?"launch":"year "+yr}
  (o.bandY||[]).forEach(b=>{el("rect",{x:L,width:W-L-R,y:Y(b.hi),height:Y(b.lo)-Y(b.hi),fill:"var(--band)"},svg);el("text",{x:L+6,y:Y(b.hi)+13},svg).textContent=b.label});
  (o.refs||[]).forEach(r=>{el("line",{x1:L,x2:W-R,y1:Y(r.y),y2:Y(r.y),stroke:"var(--ink2)","stroke-width":1,"stroke-dasharray":"4 4"},svg);el("text",{x:W-R-6,y:Y(r.y)+14,"text-anchor":"end"},svg).textContent=r.label});
  o.series.forEach(s=>{if(s.band){const up=s.band[1].map((v,i)=>`${X(i)},${Y(v)}`),dn=s.band[0].map((v,i)=>`${X(i)},${Y(v)}`).reverse();el("polygon",{points:up.concat(dn).join(" "),fill:`var(${s.c})`,opacity:.14},svg)}});
  const ends=[];
  o.series.forEach(s=>{el("polyline",{points:s.v.map((v,i)=>`${X(i)},${Y(v)}`).join(" "),fill:"none",stroke:`var(${s.c})`,"stroke-width":2,"stroke-linejoin":"round","stroke-linecap":"round"},svg);if(s.label!==false)ends.push({y:Y(s.v[n-1]),t:s.label||s.name})});
  ends.sort((a,b)=>a.y-b.y);for(let i=1;i<ends.length;i++)if(ends[i].y-ends[i-1].y<13)ends[i].y=ends[i-1].y+13;
  ends.forEach(e=>el("text",{x:W-R+7,y:e.y+4,class:"lab"},svg).textContent=e.t);
  const cross=el("line",{y1:T,y2:H-B,stroke:"var(--ink2)","stroke-width":1,visibility:"hidden"},svg),tip=h("div","tip",plot);
  const dots=o.series.map(s=>el("circle",{r:4,fill:`var(${s.c})`,stroke:"var(--surface)","stroke-width":2,visibility:"hidden"},svg));
  const hit=el("rect",{x:L,y:T,width:W-L-R,height:H-T-B,fill:"transparent"},svg);
  hit.addEventListener("pointermove",ev=>{const r=svg.getBoundingClientRect(),px=(ev.clientX-r.left)*W/r.width,i=Math.max(0,Math.min(n-1,Math.round((px-L)/(W-L-R)*(n-1))));
    cross.setAttribute("x1",X(i));cross.setAttribute("x2",X(i));cross.setAttribute("visibility","visible");
    dots.forEach((d,k)=>{d.setAttribute("cx",X(i));d.setAttribute("cy",Y(o.series[k].v[i]));d.setAttribute("visibility","visible")});
    tip.innerHTML=`<b>Year ${i+1}</b>`+o.series.map(s=>`<div><i style="background:var(${s.c})"></i>${s.name}: ${o.fmt(s.v[i])}</div>`).join("");
    tip.style.display="block";const tx=X(i)*r.width/W;tip.style.left=(tx>r.width*0.55?tx-tip.offsetWidth-12:tx+12)+"px";tip.style.top="8px"});
  hit.addEventListener("pointerleave",()=>{cross.setAttribute("visibility","hidden");dots.forEach(d=>d.setAttribute("visibility","hidden"));tip.style.display="none"});
  const det=h("details","",c);h("summary","",det,"Table");const yrs=[1,5,10,20,40,60,80,99].filter(y=>y<=n);
  h("table","",det,`<tr><th>Year</th>${o.series.map(s=>`<th>${s.name}</th>`).join("")}</tr>`+yrs.map(y=>`<tr><td>${y}</td>${o.series.map(s=>`<td>${o.fmt(s.v[y-1])}</td>`).join("")}</tr>`).join(""));
}
const S=D.series,med=(k,f)=>S[k][f][1],band=(k,f)=>[S[k][f][0],S[k][f][2]];
const t=D.tiles,tiles=document.getElementById("tiles");
[["Paths with a smooth handoff from bootstrap to tail",`${t.hand_fixed}% <small>→</small> ${t.hand_moving}%`,"fixed reference → slow average, all regimes and shocks"],
 ["Price lost by year 40 to a 100× hardware leap",`${t.leap_fixed}% <small>→</small> ${t.leap_moving}%`,"fixed reference → slow average"],
 ["Early distribution's share of all XPI at year 100",`${t.boot_fixed}% <small>→</small> ${t.boot_moving}%`,"fixed reference → slow average"],
 ["Largest tail the rule can ever pay","724× <small>base</small>","a hard bound with a two-year average; the fixed rule has none"]]
 .forEach(([k,v,n])=>{const e=h("div","tile",tiles);h("div","k",e,k);h("div","v",e,v);h("div","n",e,n)});
let c=card("Price of one XPI","US dollars, log scale. Median and middle half, no extra hardware leap.");
lineChart(c,{log:true,fmt:usd,aria:"Price per XPI over 100 years under each rule",series:[{name:"Fixed reference",c:"--s1",v:med("fixed|1","P"),band:band("fixed|1","P")},{name:"Slow average",c:"--s2",v:med("moving|1","P"),band:band("moving|1","P")}]});
c=card("Price after a sudden hardware leap","US dollars, log scale. A leap of 100× or 1,000× in hashes per dollar lands in year 12. Under the slow average the three lines coincide.");
lineChart(c,{log:true,fmt:usd,right:118,aria:"Price per XPI with forced efficiency leaps",series:[{name:"Fixed, no leap",c:"--o1",v:med("fixed|1","P")},{name:"Fixed, 100×",c:"--o3",v:med("fixed|100","P")},{name:"Fixed, 1,000×",c:"--o4",v:med("fixed|1000","P")},
 {name:"Slow average, no leap",c:"--s2",v:med("moving|1","P"),label:"Slow average, all three"},{name:"Slow average, 100×",c:"--s2",v:med("moving|100","P"),label:false},{name:"Slow average, 1,000×",c:"--s2",v:med("moving|1000","P"),label:false}]});
c=card("Total XPI ever issued","XPI, log scale, before burns. The dashed line marks what a 64-bit count of atoms can hold.");
lineChart(c,{log:true,fmt:xpi,aria:"Cumulative issuance under each rule",refs:[{y:18446744073709.55,label:"2^64 atoms (18.4T XPI)"}],series:[{name:"Fixed reference",c:"--s1",v:med("fixed|1","minted")},{name:"Slow average",c:"--s2",v:med("moving|1","minted")}]});
c=card("What each block pays","XPI per block, log scale. The bootstrap payment is the same under both rules.");
lineChart(c,{log:true,fmt:xpi,right:112,aria:"Bootstrap payment and tail per block",series:[{name:"Tail, fixed reference",c:"--s1",v:med("fixed|1","T")},{name:"Tail, slow average",c:"--s2",v:med("moving|1","T")},{name:"Bootstrap payment",c:"--s3",v:med("moving|1","B")}]});
c=card("Early distribution's share of all XPI issued","Per cent. The 42 trillion XPI bootstrap reserve as a share of everything minted so far.");
lineChart(c,{fmt:pct,min:0,max:100,aria:"Bootstrap share of supply over time",series:[{name:"Fixed reference",c:"--s1",v:med("fixed|1","boot")},{name:"Slow average",c:"--s2",v:med("moving|1","boot")}]});
c=card("Net inflation","Per cent a year, log scale, after burns. The shaded band is the 0.2–1% target.");
lineChart(c,{log:true,fmt:pct,min:0.1,aria:"Net inflation per year under each rule",bandY:[{lo:0.2,hi:1,label:"target band"}],series:[{name:"Fixed reference",c:"--s1",v:med("fixed|1","infl").map(v=>Math.max(v,0.1))},{name:"Slow average",c:"--s2",v:med("moving|1","infl").map(v=>Math.max(v,0.1))}]});
// burn sensitivity
c=card("Long-run net inflation against voluntary burning","Per cent a year in years 90–100, by base tail. Burning is a share of all balances per year; below zero the supply shrinks.");
(function(){const tg=[120000,160000,240000,320000],bs=[0,0.005,0.01,0.02],cols=["--o1","--o2","--o3","--o4"],W=520,H=300,L=52,R=96,T=10,B=30,lo=-0.8,hi=0.8;
 const lg=h("div","legend",c);tg.forEach((g,k)=>h("span","",lg,`<i style="background:var(${cols[k]})"></i>base tail ${xpi(g*D.scale)} XPI`));
 const plot=h("div","plot",c),svg=el("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":"Net inflation by burn rate and base tail"},plot);
 const X=b=>L+b/0.02*(W-L-R),Y=v=>T+(1-(v-lo)/(hi-lo))*(H-T-B);
 el("rect",{x:L,width:W-L-R,y:Y(hi),height:Y(0.2)-Y(hi),fill:"var(--band)"},svg);el("text",{x:L+6,y:Y(hi)+13},svg).textContent="target band (0.2–1%)";
 for(let v=lo;v<=hi+1e-9;v+=0.4){el("line",{x1:L,x2:W-R,y1:Y(v),y2:Y(v),stroke:Math.abs(v)<1e-9?"var(--ink2)":"var(--grid)","stroke-width":1},svg);el("text",{x:L-6,y:Y(v)+4,"text-anchor":"end"},svg).textContent=(v>0?"+":"")+sig(v,2)+"%"}
 bs.forEach(b=>el("text",{x:X(b),y:H-10,"text-anchor":"middle"},svg).textContent=b===0?"no burning":sig(b*100,2)+"% a year");
 const tip=h("div","tip",plot);
 tg.forEach((g,k)=>{const v=bs.map(b=>D.burn[`${g}|${b}`]);el("polyline",{points:v.map((y,i)=>`${X(bs[i])},${Y(y)}`).join(" "),fill:"none",stroke:`var(${cols[k]})`,"stroke-width":2},svg);
  el("text",{x:W-R+7,y:Y(v[3])+4,class:"lab"},svg).textContent=xpi(g*D.scale)+(g===240000?" (proposed)":"");
  v.forEach((y,i)=>{const d=el("circle",{cx:X(bs[i]),cy:Y(y),r:4.5,fill:`var(${cols[k]})`,stroke:"var(--surface)","stroke-width":2},svg),hitc=el("circle",{cx:X(bs[i]),cy:Y(y),r:12,fill:"transparent"},svg);
   hitc.addEventListener("pointerenter",()=>{tip.innerHTML=`<b>Base tail ${xpi(g*D.scale)} XPI</b>${sig(bs[i]*100,2)}% burned a year: ${(y>0?"+":"")+sig(y,2)}% net`;tip.style.display="block";const r=svg.getBoundingClientRect();tip.style.left=Math.min(X(bs[i])*r.width/W+12,r.width-200)+"px";tip.style.top=(Y(y)*r.height/H-10)+"px"});
   hitc.addEventListener("pointerleave",()=>tip.style.display="none")})});
 const det=h("details","",c);h("summary","",det,"Table");h("table","",det,`<tr><th>Base tail</th>${bs.map(b=>`<th>${sig(b*100,2)}%</th>`).join("")}</tr>`+tg.map(g=>`<tr><td>${xpi(g*D.scale)}</td>${bs.map(b=>{const y=D.burn[`${g}|${b}`];return`<td>${(y>0?"+":"")+sig(y,2)}%</td>`}).join("")}</tr>`).join(""))})();
// heatmap
c=card("Smooth-handoff rate by averaging period and base tail","Share of paths where miners stay paid and work never collapses, over all regimes, user ceilings and shocks. The outlined cell is the proposed set; the fixed reference scores "+t.hand_fixed+"%.");
(function(){const ks=[17,18,19,20],names=["½ year","1 year","2 years","4 years"],tg=[80000,120000,160000,240000,320000],W=520,L=64,T=26,cw=(W-L-8)/tg.length,ch=46,H=T+ks.length*ch+8;
 const vals=ks.flatMap(k=>tg.map(g=>D.heat[`ema|${k}|${g}`])),lo=Math.min(...vals),hi=Math.max(...vals),ramp=["#cce3fd","#9dc8f7","#6aabf1","#338ced","#2370cd","#1757ac","#0e3d7e"];
 const plot=h("div","plot",c),svg=el("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":"Handoff pass rate heatmap"},plot),tip=h("div","tip",plot);
 tg.forEach((g,j)=>el("text",{x:L+j*cw+cw/2,y:16,"text-anchor":"middle"},svg).textContent=xpi(g*D.scale)+" XPI");
 ks.forEach((k,i)=>{el("text",{x:L-8,y:T+i*ch+ch/2+4,"text-anchor":"end"},svg).textContent=names[i];
  tg.forEach((g,j)=>{const v=D.heat[`ema|${k}|${g}`],idx=Math.min(6,Math.floor((v-lo)/(hi-lo+1e-9)*7));
   const r=el("rect",{x:L+j*cw+1,y:T+i*ch+1,width:cw-2,height:ch-2,rx:4,fill:ramp[idx]},svg);
   el("text",{x:L+j*cw+cw/2,y:T+i*ch+ch/2+4,"text-anchor":"middle",style:`fill:${idx>=3?"#ffffff":"#191919"};font-size:12.5px`},svg).textContent=Math.round(v*100)+"%";
   if(k===19&&g===240000)el("rect",{x:L+j*cw+2,y:T+i*ch+2,width:cw-4,height:ch-4,rx:3,fill:"none",stroke:"var(--ink)","stroke-width":2.5},svg);
   r.addEventListener("pointerenter",()=>{tip.innerHTML=`<b>${names[i]} average, base tail ${xpi(g*D.scale)} XPI</b>${Math.round(v*100)}% of paths hand off smoothly`;tip.style.display="block";const b=svg.getBoundingClientRect();tip.style.left=Math.min((L+j*cw)*b.width/W,b.width-260)+"px";tip.style.top=((T+i*ch+ch)*b.height/H+4)+"px"});
   r.addEventListener("pointerleave",()=>tip.style.display="none")})})})();
</script></body></html>
"""

if __name__ == "__main__":
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    if "--paths" in sys.argv:
        (sim.OUT_DIR / "reference-paths.json").write_text(json.dumps(paths()) + "\n")
    out = sim.OUT_DIR / "reference-charts.html"
    out.write_text(page())
    print(out)
