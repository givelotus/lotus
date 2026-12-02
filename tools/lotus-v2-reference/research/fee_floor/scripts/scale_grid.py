from math import isqrt, sqrt
TG=378_000_000; WG=1_800_000_641_450_944; B0=150_000_000_000; R0=B0<<20
EMIN=1<<34; M=0.5; KE=2.10e-15; PAY=1454; CCB=1438; YB=262_980  # PAY = C_tx of a 1-in/2-out payment, reference 2026-11-18
def T(w): return isqrt(TG*TG*int(w)//WG)
def eqW(P,B):
    w=WG
    for _ in range(300): w=M*P*(B+TG*sqrt(w/WG))/1e6/KE
    return w
# stages: (name, blocks elapsed, W) ; launch = end of day 1 at genesis work; later at 2-cent equilibrium
def state(n, P=0.02, launch=False):
    Rn=R0; sup=0; t_acc=0
    # bootstrap exact-ish via closed form, tail integrated yearly
    Rn=int(R0*(1-2**-20)**n); boot_issued=R0-Rn; Bn=Rn>>20
    if launch: w=WG; tail_iss=n*TG
    else:
        tail_iss=0; step=max(1,n//400)
        for k in range(0,n,step):
            Bk=R0*(1-2**-20)**k/2**20; tail_iss+=T(eqW(P,Bk))*min(step,n-k)
        w=eqW(P,Bn)
    t=T(w); return dict(S=Bn+t,T=t,W=w,sup=boot_issued+tail_iss,I=(Bn+t)*WG/(TG*w))
stages=[("launch (day 1)",state(720,launch=True)),("year 1",state(YB)),("year 10",state(10*YB)),("year 100",state(100*YB))]
GB=(1_000_000_000//251)*PAY; D2=24_000_000*PAY
own=lambda: (CCB*EMIN)>>32
def lin(C): return (C*EMIN)>>32
def quad(C): return (C*C)>>32
rules={
 "F-lin  fixed linear":            lambda C,s: lin(C),
 "F-quad fixed quadratic":         lambda C,s: own()+quad(C),
 "F-mix  approved rule":           lambda C,s: lin(C)+quad(C),
 "W-lin  work linear":             lambda C,s: own()+int(lin(C)*s["I"]),
 "W-quad work quadratic":          lambda C,s: own()+int(quad(C)*s["I"]),
 "W-mix  both indexed":            lambda C,s: own()+int((lin(C)+quad(C))*s["I"]),
 "S-lin  supply linear":           lambda C,s: own()+lin(C)*s["sup"]//R0,
 "S-quad supply quadratic":        lambda C,s: own()+quad(C)*s["sup"]//R0,
 "S-mix  supply both":             lambda C,s: own()+(lin(C)+quad(C))*s["sup"]//R0,
 "E-lin  S_n*C/M":                 lambda C,s: own()+s["S"]*C//EMIN,
 "E-quad S_n*(C/M)^2":             lambda C,s: own()+s["S"]*C*C//(EMIN*EMIN),
 "E-quad, knee floor 2^28":        lambda C,s: own()+s["S"]*C*C//(2**28*2**28),
 "R1 W-lin + fixed quad":          lambda C,s: own()+lin(C)*TG//s["T"]+quad(C),
 "R  superseded: W-lin + S(C/E)^2": lambda C,s: own()+int(lin(C)*s["I"])+s["S"]*C*C//(EMIN*EMIN),
 "FINAL sqrt(I)-lin + Q_fix":      lambda C,s: own()+isqrt((lin(C)**2*s["S"]*WG//int(s["W"]))//TG)+max(quad(C+CCB), s["S"]*max(0,C+CCB-EMIN)**2//(EMIN*EMIN)),
}
for name,s in stages:
    print(f"\n{name}: index I={s['I']:.4g}, subsidy {s['S']/1e6:,.0f} XPI, tail {s['T']/1e6:,.1f}, W {s['W']/WG:.3g} W_g, supply {s['sup']/1e6:,.4g} XPI")
    print(f"  {'rule':26s} {'1 GB XPI':>14s} {'subs':>8s} {'of supply':>10s} | {'2x design XPI':>15s} {'subs':>8s} {'of supply':>10s} {'2xD/2(1xD)':>10s}")
    for rn,f in rules.items():
        a=f(GB,s); b=f(D2,s); one=f(D2//2,s)
        print(f"  {rn:26s} {a/1e6:14,.0f} {a/s['S']:8.3g} {a/s['sup']:10.2e} | {b/1e6:15,.0f} {b/s['S']:8.3g} {b/s['sup']:10.2e} {b/(2*one):10.2f}")
print("\ncoinbase-only floor (atoms) at each stage, every rule:")
for name,s in stages:
    # coinbase-only block: F-lin/F-mix/E-lin take the coinbase as C; every other rule adds own() itself, so C_txs = 0
    print(" ",name, {rn.split()[0]:(f(CCB,s) if rn.startswith(("F-lin","F-mix","E-lin")) else f(0,s)) for rn,f in rules.items()})
print("byte fees a 1 GB block of payments carries (100 atoms/byte):", 1_000_000_000*100/1e6, "XPI; burned half", 50_000)
