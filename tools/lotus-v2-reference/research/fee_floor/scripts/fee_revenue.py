"""Fee-inclusive index I_rev = (S_n + Fbar_miner)*W_g/(T_g*W) against the subsidy-only I.
Part A: V2 cost model (equilibrium, transitions, self-dealing). Part B: Bitcoin history with fees.
Run from fee_floor/: python3 -I scripts/fee_revenue.py data scripts"""
import sys, math, json
from math import sqrt
TG=378.0; M_SH=0.5; DESIGN=12_000_000; FEE0=251e-6   # byte fee per payment at 1,000 atoms/kB, I=1 (XPI)
CTX=1454; EMIN=2**34
# ---------------- Part A: V2 model, tail era at 2 cents, W in units of W_g -----------------
# equilibrium: W/W_g = (S+F_kept)/T_g at the calibration price (I_rev = 1 by construction)
N_CUR=[DESIGN]
def fee_per_pay(I, n=None):
    # max(byte fee, 2x the per-payment share of R): R/n = 4*C_tx*max(E,E_min)/E_min*sqrt(I) (indexed linear) + n*C_tx^2/2^32 (fixed Q), E = n*C_tx
    n=N_CUR[0] if n is None else n
    return max(FEE0*sqrt(I), 2*(4*CTX*max(1.0,n*CTX/EMIN)*sqrt(I)+n*CTX**2/2**32)*1e-6)
def kept(n,I): return n*fee_per_pay(I)/2                      # floor(G/2): miners' half, XPI per block
def equilibrium(S, n, rev, iters=2000):
    w=S/TG
    for _ in range(iters):
        I=(S+(kept(n,(S+0)/(TG*w)) if not rev else 0))/(TG*w)   # placeholder, replaced below
        break
    w=S/TG
    for _ in range(iters):
        N_CUR[0]=n
        if rev:
            # fixed point in I: I = (S+kept(n,I))/(TG*w), and w = (S+kept)/TG at equilibrium -> I=1
            I=1.0; F=kept(n,I); w=(S+F)/TG
        else:
            I=S/(TG*w); F=kept(n,I); w=(S+F)/TG
    return w, I, F
print("A1. self-consistent equilibrium at design load (12M payments/block), 2 cents")
for S,lab in ((378.0,"tail era"),(123_561.0,"year 1")):
    for rev in (False,True):
        w,I,F=equilibrium(S,DESIGN,rev)
        print(f"  {lab:8s} {'I_rev' if rev else 'I_sub'}: W={w:7.1f} W_g, I={I:.4f}, fee/payment {fee_per_pay(I)*1e6:9,.0f} atoms, "
              f"miner fees {F:,.0f} XPI/block (F/S={F/S:.2f}), floor vs AVU-constant x{fee_per_pay(I)/fee_per_pay(1):.3f}")
print("\nA2. transition: demand steps or ramps to design load; hash relaxes to equilibrium with time constant tau_h;")
print("    Fbar is an EMA over 1024 blocks (w=10, ~1.4 days); fee in atoms per payment; ratio = fee / fee at the AVU-constant index (S+F)/(T_g W)")
BPD=720
def transition(S, tau_h, ramp_days, rev, days=1500):
    w=S/TG; Fbar=0.0; peak=0; trough=1e9; out={}
    a=1/1024
    for d in range(days):
        n=DESIGN*min(1.0,(d+1)/ramp_days) if ramp_days else DESIGN
        for _ in range(BPD//24):          # 30 sub-steps of 24 blocks
            I=((S+(Fbar if rev else 0))/(TG*w))
            N_CUR[0]=n; f=fee_per_pay(I); F=n*f/2
            Fbar+= (1-(1-a)**24)*(F-Fbar)
            wstar=(S+F)/TG                  # free-entry target: miners spend against subsidy + kept fees
            w+= (1-math.exp(-1/(24*tau_h)))*(wstar-w)
        # true AVU-constant fee: what keeps fee/(XPI per hash) at the calibration: 25,100*sqrt(true I)
        Itrue=(S+F)/(TG*w)
        ratio=f/fee_per_pay(Itrue)
        peak=max(peak,f*1e6); trough=min(trough,f*1e6)
        if d in (0,6,29,89,364,1499): out[d]=(f*1e6, ratio)
    return peak, out
for S,lab in ((378.0,"tail"),(123_561.0,"year1")):
  for ramp in (0,365,1461):
    for tau in (30,90,365):
        row=[]
        for rev in (False,True):
            pk,o=transition(S,tau,ramp,rev)
            row.append(f"{'rev' if rev else 'sub'}: peak {pk:12,.0f} | d1 {o[0][0]:10,.0f} d30 {o[29][0]:10,.0f} d365 {o[364][0]:10,.0f} d1500 {o[1499][0]:9,.0f} (x{o[1499][1]:.2f} of AVU target)")
        print(f"  {lab:5s} ramp {ramp:4d}d tau_h {tau:3d}d  "+"  ||  ".join(row))
print("\nA3. self-dealing (tail era at W_g, S=378 XPI, no organic fees)")
S=378.0
for x in (1,3,15):
    # to raise I by factor (1+x) the EMA must hold Fbar = x*S: miner fees kept x*S per block, burned x*S per block
    print(f"  raise I x{1+x}: floor x{sqrt(1+x):.2f}; fees paid {2*x*S:,.0f} XPI/block, burned {x*S:,.0f} XPI/block "
          f"({x*S*720:,.0f} XPI/day) if paid by a non-miner; a self-paying miner burns the same and gets the other half back")
# CPU campaign by a miner: it must burn R per block anyway; route it as fees (raises I, raises own floor) or via U (no effect)
for frac in (0.1,1.0):
    C=frac*2**34; lin=(C*2**34/2**32)/1e6; q=(C*C/2**32)/1e6
    # if burned as fees: kept half = R enters Fbar; fixed point R = lin*sqrt(1+R_kept/S) + q, R_kept = R (fees 2R)
    R=lin+q
    for _ in range(200): R=lin*sqrt(1+R/S)+q
    print(f"  CPU campaign C={frac} E_min: burn via underclaim {lin+q:,.0f} XPI/block (index unchanged); "
          f"via self-paid fees {R:,.0f} XPI/block ({R/(lin+q):.1f}x: self-dealing raises the attacker's own floor)")
# ---------------- Part B: Bitcoin history ---------------------------------------------------
D=sys.argv[1]; SC=sys.argv[2]
src=open(SC+"/hist.py").read().split("R={a:series")[0]
ns={"__name__":"x"}; sys.argv=[SC,D]; exec(src, ns)
data=ns["load"]("btc")
for r in json.load(open(f"{D}/cmf_btc.json"))["data"]:
    d=r["time"][:10]
    if d in data and r.get("FeeTotNtv"): data[d]["F"]=float(r["FeeTotNtv"])
rows=ns["series"](data)
F7={}; ds=sorted(data)
for i,d in enumerate(ds):
    xs=[data[e].get("F",0) for e in ds[max(0,i-6):i+1]]; F7[d]=sum(xs)/len(xs)
def rng(v):
    n=len(v); xs=range(n); mx=(n-1)/2; my=sum(v)/n
    sl=sum((a-mx)*(b-my) for a,b in zip(xs,v))/sum((a-mx)**2 for a in xs)*365.25
    return 10**(max(v)-min(v)), 10**sl
print("\nB1. Bitcoin real-floor range P*(rev/H)^alpha, rev = subsidy or subsidy+fees (7-day means)")
for start in (None,"2016-01-01","2019-01-01"):
    r=[x for x in rows if x[3] and (start is None or x[0]>=start)]
    out=[]
    for al in (0.5,1.0):
        for lab,useF in (("S",False),("S+F",True)):
            v=[math.log10(x[1]*((x[3]+(F7.get(x[0],0) if useF else 0))/x[2])**al) for x in r]
            g,sl=rng(v); out.append(f"a={al} {lab}: {g:8.3g}x ({sl:.2f}x/yr)")
    print(f"  {r[0][0]}..: "+" | ".join(out))
print("B2. events, end/start of the real floor, alpha=0.5 (S | S+F); fee share of revenue at start->end")
ev=[("2017 fee spike","2017-10-01","2017-12-22"),("2018 fee collapse","2017-12-22","2018-03-01"),
    ("2018 crash","2017-12-17","2018-12-15"),("2021 bull","2020-10-01","2021-04-14"),("2022 crash","2021-11-08","2022-11-21"),
    ("2023 ordinals","2023-01-01","2023-05-08"),("2024 halving","2024-04-01","2024-05-01"),("2024 runes day","2024-04-19","2024-04-21")]
idx={x[0]:x for x in rows}
for lab,a,b in ev:
    if a not in idx or b not in idx: print("  missing",lab); continue
    o=[]
    for useF in (False,True):
        def val(x): return x[1]*math.sqrt((x[3]+(F7.get(x[0],0) if useF else 0))/x[2])
        o.append(val(idx[b])/val(idx[a]))
    sh=lambda x:F7.get(x[0],0)/(x[3]+F7.get(x[0],0))
    print(f"  {lab:18s} {o[0]:.3f} | {o[1]:.3f}   fee share {sh(idx[a]):.1%} -> {sh(idx[b]):.1%}")
print("\nA4. fee era (tail, design load), long-run equilibria; variants: sub = I_sub, rev = I_rev, clamp = max(I_sub, min(I_rev, 1))")
def eq_variant(S, n, price_mult, eff_mult, var, iters=3000):
    # equilibrium W/W_g = price_mult*eff_mult*(S+F)/T_g ; AVU-constant fee = fee at I_true=(S+F)/(T_g*W)*price_mult*eff_mult... report fee in AVU units
    w=S/TG; N_CUR[0]=n
    for _ in range(iters):
        I_sub=S/(TG*w); F=kept(n, 1.0)  # initial
        break
    I=1.0
    for _ in range(iters):
        F=kept(n,I); w=price_mult*eff_mult*(S+F)/TG
        I_sub=S/(TG*w); I_rev=(S+F)/(TG*w)
        Inew={"sub":I_sub,"rev":I_rev,"clamp":max(I_sub,min(I_rev,1.0))}[var]
        I=0.5*I+0.5*Inew
    f=fee_per_pay(I)
    # real value relative to the calibration: fee * price_mult (AVU per XPI scales with price at fixed eta)
    N_CUR[0]=n; return f*1e6, f*price_mult/fee_per_pay(1.0), I
for lab,pm,em in (("calibration 2c",1,1),("price x0.1 (crash, miners exited)",0.1,1),("price x10",10,1),("ASIC x200",1,200)):
    print(f"  {lab:36s}"+" | ".join(f"{v}: fee {a:9,.0f} atoms, real x{r:6.3f} of approved-at-calibration (I={I:.3g})"
          for v in ("sub","rev","clamp") for a,r,I in [eq_variant(378.0,DESIGN,pm,em,v)]))
print("  quiet chain (n=1000 payments/block) for comparison:")
for lab,pm,em in (("calibration 2c",1,1),("price x0.1",0.1,1),("price x10",10,1),("ASIC x200",1,200)):
    print(f"  {lab:36s}"+" | ".join(f"{v}: fee {a:9,.0f}, real x{r:6.3f}" for v in ("sub","rev","clamp") for a,r,I in [eq_variant(378.0,1000,pm,em,v)]))
def transition_clamp(S,tau_h,ramp_days,days=1500):
    w=S/TG; Fbar=0.0; peak=0; a=1/1024
    for d in range(days):
        n=DESIGN*min(1.0,(d+1)/ramp_days) if ramp_days else DESIGN
        for _ in range(30):
            I_sub=S/(TG*w); I_rev=(S+Fbar)/(TG*w); I=max(I_sub,min(I_rev,1.0))
            N_CUR[0]=n; f=fee_per_pay(I); F=n*f/2
            Fbar+=(1-(1-a)**24)*(F-Fbar); w+=(1-math.exp(-1/(24*tau_h)))*((S+F)/TG-w)
        peak=max(peak,f*1e6)
    return peak, f*1e6
print("  clamp transitions (tail era): "+"; ".join(f"ramp {r}d tau {t}d peak {transition_clamp(378.0,t,r)[0]:,.0f} end {transition_clamp(378.0,t,r)[1]:,.0f}" for r in (0,365) for t in (30,365)))
