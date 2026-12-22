import json, math, sys, datetime as dt
D = sys.argv[1]
def load(a):
    p = json.load(open(f"{D}/cm_{a}.json"))["data"]
    out = {}
    for r in p:
        d = r["time"][:10]
        out[d] = {"P": float(r["PriceUSD"]) if r.get("PriceUSD") else None,
                  "H": float(r["HashRate"]) if r.get("HashRate") else None}
    try:
        for r in json.load(open(f"{D}/cmi_{a}.json"))["data"]:
            d = r["time"][:10]
            if d in out and r.get("IssTotNtv"): out[d]["S"] = float(r["IssTotNtv"])
    except Exception: pass
    return out
def load_kas():
    rows = json.load(open(f"{D}/kas/kas_hr.json"))
    hd = {}
    for r in rows:
        d = r["date_time"][:10]; hd.setdefault(d, []).append(r["hashrate_kh"]*1e3)
    p = json.load(open(f"{D}/cm_kas.json"))["data"]
    out = {}
    t0 = dt.date(2022,5,7)
    for r in p:
        d = r["time"][:10]
        if d in hd and r.get("PriceUSD"):
            days = (dt.date.fromisoformat(d)-t0).days
            S = 440*86400*2**(-days/365.25)   # chromatic schedule approximation
            out[d] = {"P": float(r["PriceUSD"]), "H": sum(hd[d])/len(hd[d]), "S": S}
    return out
def series(data, tau=2.885):
    ds = sorted(d for d,v in data.items() if v.get("P") and v.get("H") and v["H"]>0)
    a = 1/tau; ema=None; rows=[]
    for d in ds:
        v = data[d]; ema = v["H"] if ema is None else ema + a*(v["H"]-ema)
        # smooth daily issuance over 7 days to remove block-luck noise
        rows.append((d, v["P"], ema, v.get("S")))
    # 7-day mean issuance
    out=[]
    for i,(d,P,H,S) in enumerate(rows):
        ss=[r[3] for r in rows[max(0,i-6):i+1] if r[3]]
        out.append((d,P,H,sum(ss)/len(ss) if ss else None))
    return out
def stats(rows, start=None, end=None, label=""):
    r=[x for x in rows if (start is None or x[0]>=start) and (end is None or x[0]<=end)]
    if len(r)<400: return
    fx = {"fixed atoms (P)": [math.log10(x[1]) for x in r],
          "A tail index (P/sqrt W)": [math.log10(x[1]/math.sqrt(x[2])) for x in r]}
    if all(x[3] for x in r):
        fx["B subsidy/work (P*S/W)"] = [math.log10(x[1]*x[3]/x[2]) for x in r]
    print(f"\n{label} {r[0][0]}..{r[-1][0]} ({len(r)} days)")
    print(f"  {'rule':26s} {'max/min':>10s} {'med|1y chg|':>11s} {'p90|1y|':>8s} {'med|30d|':>8s} {'trend/yr':>9s}")
    for k,v in fx.items():
        rng = 10**(max(v)-min(v))
        y=[abs(v[i]-v[i-365]) for i in range(365,len(v))]; y.sort()
        m=[abs(v[i]-v[i-30]) for i in range(30,len(v))]; m.sort()
        n=len(v); xs=list(range(n)); mx=sum(xs)/n; my=sum(v)/n
        sl=sum((a-mx)*(b-my) for a,b in zip(xs,v))/sum((a-mx)**2 for a in xs)*365.25
        print(f"  {k:26s} {rng:10.3g} {10**y[len(y)//2]:11.2f}x {10**y[int(len(y)*.9)]:7.2f}x {10**m[len(m)//2]:7.2f}x {10**sl:8.2f}x")
def window(rows, a, b, label):
    r=[x for x in rows if a<=x[0]<=b]
    if not r: return
    s,e=r[0],r[-1]
    f=lambda x:(x[1], x[1]/math.sqrt(x[2]), (x[1]*x[3]/x[2]) if x[3] else float('nan'))
    fs,fe=f(s),f(e)
    print(f"  {label:38s} {s[0]}->{e[0]}: price {e[1]/s[1]:7.3f}x  work {e[2]/s[2]:8.3f}x | real floor: fixed {fe[0]/fs[0]:7.3f}x  A {fe[1]/fs[1]:7.3f}x  B {fe[2]/fs[2]:8.4f}x")
R={a:series(load(a)) for a in ["btc","ltc","zec","xmr","etc"]}
R["kas"]=series(load_kas())
for a,rows in R.items():
    stats(rows,label=a.upper()+" all")
stats(R["btc"],"2016-01-01",label="BTC ASIC-mature")
stats(R["btc"],"2010-08-01","2016-01-01",label="BTC CPU->GPU->ASIC")
stats(R["kas"],"2024-06-01",label="KAS after ASIC ramp"); stats(R["zec"],"2017-06-01",label="ZEC after launch")
print("\nEvent windows")
W=[("btc","2010-08-01","2013-01-31","BTC CPU->GPU->FPGA era"),
   ("btc","2013-01-31","2014-12-31","BTC first ASICs (Avalon Jan 2013)"),
   ("btc","2017-12-17","2018-12-15","BTC 2018 crash"),
   ("btc","2021-05-12","2021-07-03","BTC China mining ban"),
   ("btc","2021-11-10","2022-11-21","BTC 2022 crash"),
   ("btc","2020-03-11","2020-03-16","BTC Covid crash (5 days)"),
   ("btc","2024-04-15","2024-05-15","BTC 2024 halving"),
   ("ltc","2014-01-01","2015-06-30","LTC scrypt ASICs"),
   ("zec","2018-05-01","2019-05-01","ZEC Equihash ASIC (Z9)"),
   ("etc","2022-09-01","2022-09-30","ETC Ethereum Merge inflow"),
   ("etc","2020-07-25","2020-08-31","ETC 2020 51% rental attacks"),
   ("xmr","2019-11-15","2020-11-15","XMR RandomX first year"),
   ("kas","2023-01-01","2024-06-01","KAS GPU->ASIC (KS0/KS3 2023)"),
   ("kas","2024-08-01","2025-04-01","KAS 2024-25 price fall")]
for a,s,e,l in W: window(R[a],s,e,l)
print("\nlog-log slope of price on smoothed hash rate (exponent beta in P ~ W^beta)")
import math
for a,s in [("btc",None),("btc","2016-01-01"),("ltc",None),("zec","2017-06-01"),("xmr",None),("etc",None),("kas",None)]:
    r=[x for x in R[a] if s is None or x[0]>=s]
    X=[math.log(x[2]) for x in r]; Y=[math.log(x[1]) for x in r]
    n=len(X); mx=sum(X)/n; my=sum(Y)/n
    b=sum((x-mx)*(y-my) for x,y in zip(X,Y))/sum((x-mx)**2 for x in X)
    res=[y-my-b*(x-mx) for x,y in zip(X,Y)]; sd=(sum(e*e for e in res)/n)**.5
    print(f"  {a} from {r[0][0]}: beta={b:.3f}  residual sd {math.exp(sd):.2f}x")
