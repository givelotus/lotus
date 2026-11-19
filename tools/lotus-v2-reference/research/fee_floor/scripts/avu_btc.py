import json, math, sys, datetime as dt
D=sys.argv[1]
p={r["time"][:10]:r for r in json.load(open(f"{D}/cm_btc.json"))["data"]}
iss={r["time"][:10]:float(r["IssTotNtv"]) for r in json.load(open(f"{D}/cmi_btc.json"))["data"] if r.get("IssTotNtv")}
# fleet efficiency anchors, J/TH (2018+ from Coin Metrics / Cambridge; earlier rough device-era estimates)
A=[("2010-07-01",5e6),("2012-01-01",5e5),("2013-06-01",1e4),("2014-06-01",1000),("2015-06-01",500),
   ("2016-06-01",250),("2018-07-01",89),("2023-05-01",33),("2024-06-01",28.2),("2026-11-18",28.2)]  # last sourced value held flat (no 2026 source)
A=[(dt.date.fromisoformat(d).toordinal(),math.log(v)) for d,v in A]
def jth(d):
    x=dt.date.fromisoformat(d).toordinal()
    for (x0,y0),(x1,y1) in zip(A,A[1:]):
        if x0<=x<=x1: return math.exp(y0+(y1-y0)*(x-x0)/(x1-x0))
    return None
print("year  $/kWh earned (eta known)  AVU/BTC(own chain)  P(USD)   error if eta frozen at 2018-07")
for y in range(2011,2027):
    rows=[]
    for m in range(1,13):
        d=f"{y}-{m:02d}-15"
        r=p.get(d)
        if not r or not r.get("PriceUSD") or d not in iss: continue
        P=float(r["PriceUSD"]); H=float(r["HashRate"])*1e12; S=iss[d]
        J=jth(d)
        if J is None: continue
        jph=J/1e12; usd_per_hash=P*S/(H*86400)
        rows.append((usd_per_hash*3.6e6/jph, H*86400/S*jph/3.6e6, P, 89/J))
    if rows:
        f=lambda i: sorted(x[i] for x in rows)[len(rows)//2]
        print(f"{y}   {f(0):10.3f}               {f(1):12.4g}      {f(2):9.4g}   x{f(3):.3g}")
