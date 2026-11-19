from math import isqrt, sqrt
TG=378_000_000; WG=1_800_000_641_450_944; B0=150_000_000_000; R0=B0<<20
EMIN=1<<34; SL=32; SQ=32; W_POW=1<<32  # POW_LIMIT 2^224-1 -> work 2^32
CCB=1438; PAY=1437; KCB=37_700; M=0.5; KE=2.10e-15  # $/hash
def T(w): return isqrt(TG*TG*w//WG)
def lin(c,e): return (c*max(e,EMIN))>>SL
def quad(c): return (c*c)>>SQ
def idx_lin(c,e,t): return (lin(c,e)*TG)//t        # two-step u128 form
print("A. index by work")
print(f"{'W/W_g':>10} {'T (XPI)':>12} {'T_g/T':>9} {'atoms/cu':>9} {'payment cu floor':>17} {'byte fee binds':>14}")
for m in [W_POW/WG,1e-4,1e-3,0.01,1/16,0.25,1,4,16,100,398,1e4,3.3e8]:
    w=max(1,int(m*WG)); t=T(w)
    f=4*TG/t; pf=idx_lin(PAY,0,t)
    print(f"{m:10.3g} {t/1e6:12.4f} {TG/t:9.4g} {f:9.4g} {pf:17,d} {str(pf<12_550):>14}")
print("\nB. liveness, coinbase-only block (C_cb=1438 cu), E=E_min, tail era (S=T)")
for name,f in [("whole linear term scaled", lambda t: idx_lin(CCB,0,t)+quad(CCB)),
               ("block's own cost unscaled", lambda t: lin(CCB,0)+quad(CCB))]:
    t=T(W_POW); r=max(KCB,f(t))
    print(f"  {name:28s}: at POW_LIMIT T={t:,} atoms, U_required={r:,} -> {'OK' if r<=t else 'FAILS'} (margin {t/r:.3g}x)")
# threshold for scaled form
lo,hi=1,WG
while lo<hi:
    mid=(lo+hi)//2
    if idx_lin(CCB,0,T(mid))<=T(mid): hi=mid
    else: lo=mid+1
print(f"  scaled form needs W >= {lo:.4g} hashes/block = {lo/120/1e6:.0f} MH/s = {lo/WG:.3g} W_g, T >= {T(lo)/1e6:.3f} XPI; POW_LIMIT work is {W_POW:.3g}")
print(f"  closed form W* = 4*C_cb*W_g/T_g = {4*CCB*WG/TG:.4g}")
# EMA-attack threshold scaling under the scaled form: D* ~ ((T-K)*2^SL/(C_cb*idx) - E0)^2 * 2^(w-SQ)
def Dstar(t,idx):
    x=(t-KCB-quad(CCB))*2**SL/(CCB*idx)-EMIN-1024
    return max(0,x)**2*2**(10-SQ)
for m in [W_POW/WG, 1e-3, 1/16, 1]:
    t=T(max(1,int(m*WG)))
    print(f"  EMA attack burn that breaks G3 at W={m:.3g} W_g: unscaled {Dstar(t,1)/R0:.3g} R_0, scaled {Dstar(t,TG/t)/R0:.3g} R_0")

print("\nD. bootstrap drift at constant price (equilibrium m*P*(B+T(W)) = W*k_e)")
def boot(year):
    n=int(year*262_980); return B0*(1-2**-20)**n
def eqW(P,B):
    w=WG
    for _ in range(200):
        w=M*P*(B+TG*sqrt(w/WG))/1e6/KE
    return w
print(f"{'P $':>6} {'year':>4} {'B XPI':>9} {'W/W_g':>9} {'A atoms/cu':>11} {'A $/Gcu':>8} {'B-rule atoms/cu':>15} {'fixed $/Gcu':>11}")
for P in [0.002,0.02,0.2]:
    for y in [0,1,4,10,20,30,50]:
        B=boot(y); w=eqW(P,B); t=TG*sqrt(w/WG)
        fa=4*TG/t; fb=4*(B+t)*WG/(TG*w)
        print(f"{P:6.3f} {y:4d} {B/1e6:9.0f} {w/WG:9.3g} {fa:11.4g} {fa*P/1e6*1e9:8.3g} {fb:15.4g} {4*P/1e6*1e9:11.3g}")

print("\nE. cost of pushing the index down by x (attacker supplies all hash) vs saving")
for era,B,P in [("tail era, 2c",0,0.02),("year 1, 2c",boot(1),0.02),("year 10, 2c",boot(10),0.02)]:
    w0=eqW(P,B); t0=TG*sqrt(w0/WG)
    for x in [2,4]:
        # sustained: attacker hash x^2*w0 earns whole miner share m*(B+x*t0); cost x^2*w0*k_e
        cost=(x*x*w0*KE*1e6/P) - M*(B+x*t0)   # XPI-atoms per block net loss
        print(f"  {era:13s} x={x}: net loss {cost/1e6:12,.0f} XPI/block; break-even indexed linear burn {cost/(1-1/x)/1e6:12,.0f} XPI/block"
              f" = {cost/(1-1/x)/(4*TG/t0)/PAY/120:10,.0f} tx/s of payments at quiet price")
print("\nF. linear tx burn per block at load (quiet E=E_min, W_g): ")
for tps in [1,100,1000,10000,100000]:
    n=tps*120; c=n*PAY
    print(f"  {tps:6d} tx/s: indexed linear {lin(c,c)/1e6:12,.1f} XPI, quadratic {quad(c+CCB)/1e6:12,.1f} XPI")
