"""Final rule (F1 concentration fix, sqrt(I) linear index, sqrt(I) byte fee) against the approved
fixed rule, under the issuance note's free-entry cost model. Standard library only."""
from math import isqrt, sqrt
TG=378_000_000; WG=1_800_000_641_450_944; B0=150_000_000_000; R0=B0<<20
EMIN=1<<34; M_SH=0.5; KE0=2.10e-15; ETA0=15e9*3600/0.45; YB=262_980
# 2026-11-18 reference figures: 1-in/2-out payment C_tx 1,454 cu (L 1,447), 251 wire bytes; coinbase-only block 1,438 cu;
# owner's MIN_FEE_PER_KB = 1,000 atoms/kB (2026-11-13), so the byte fee is 251 atoms and K = 377 atoms
MIN_FEE_PER_KB=1000
PAY, PAYB, CCB, KCB, BYTEFEE = 1454, 251, 1438, 377, 251
def T(w): return isqrt(TG*TG*int(w)//WG)
def boot(y): return int(R0*(1-2**-20)**int(y*YB))>>20
def eqW(P,B,ke=KE0,fees=0):
    w=WG
    for _ in range(500): w=M_SH*P*(B+TG*sqrt(w/WG)+fees)/1e6/ke
    return w
def st(S,W): return dict(S=int(S),W=int(W))
# ---- exact integer rule pieces --------------------------------------------------------
def sqrtI_scale(x, s):            # floor(x*sqrt(I)) = isqrt(floor(floor(x^2*S*W_g/W)/T_g))
    return isqrt((x*x*s["S"]*WG//s["W"])//TG)
def Q_fix(C,s):                   # max(C^2>>32, floor(S*((C-E_min)+)^2 / E_min^2))
    ex=max(0,C-EMIN); return max((C*C)>>32, s["S"]*ex*ex//(EMIN*EMIN))
def R_final(c_txs, c_own, E, s):
    M=max(E,EMIN); X=(c_txs*M)>>32
    return ((c_own*M)>>32) + sqrtI_scale(X,s) + Q_fix(c_txs+c_own,s)
def R_appr(C,E): M=max(E,EMIN); return ((C*M)>>32)+((C*C)>>32)
def bytefee_final(b,s):           # ceil(ceil(b*MIN_FEE_PER_KB/1000)*sqrt(I))
    v=-(-b*MIN_FEE_PER_KB//1000); n=(v*v*s["S"]*WG//s["W"])//TG; r=isqrt(n); return r+(r*r<n)
def I(s): return s["S"]*WG/(TG*s["W"])
# ---- block outcomes ---------------------------------------------------------------------
def block(n_pay, s, rule, E=None):
    """burn a block of n payments must make = max(R, burned half of byte fees); fee per payment needed"""
    C=n_pay*PAY; E=EMIN if E is None else E
    if rule=="appr": R=R_appr(C+CCB,E); bf=BYTEFEE
    else: R=R_final(C,CCB,E,s); bf=bytefee_final(PAYB,s)
    burned=n_pay*bf-(n_pay*bf)//2
    fee=max(bf, -(-2*R//n_pay)) if n_pay else 0
    return max(R,burned), fee, bf
GBN=1_000_000_000//PAYB; D1=12_000_000; D2=24_000_000
def avu(s,eta_mult=1): return s["W"]/(M_SH*s["S"]/1e6*ETA0*eta_mult)
def row(label,s,eta=1):
    a=avu(s,eta); out=[label,f"I={I(s):.3g}",f"AVU/XPI={a:.3g}"]
    for rule in ("appr","final"):
        q=block(1000,s,rule)[1]; g1=block(D1,s,rule,E=D1*PAY)[1]
        gb=block(GBN,s,rule)[0]; d2=block(D2,s,rule)[0]
        out.append(f"{rule}: fee {q:,} at ({q/1e6*a*1e3:.3g} mAVU) | design-load fee {g1:,} | 1GB {gb/1e6:,.0f} XPI ({gb/s['S']:.3g} subs) | 2xD {d2/1e6:,.0f} XPI ({d2/s['S']:.3g} subs)")
    print("\n  ".join(out))
print("=== comparison under the cost model, 2 cents unless stated ===")
row("launch day 1, genesis work", st(boot(0)+TG, WG))
for y in (1,10,100):
    B=boot(y); w=eqW(0.02,B); row(f"year {y}", st(B+T(w), w))
# ASIC step: tail era, efficiency x200 at constant price -> W x 200^2 (k_e/200)
w=eqW(0.02,0,KE0/200); row("ASIC step x200 (tail era)", st(T(w),w), eta=200)
# crash: year 1 at 2c then price -90%: short run (hash unchanged), long run (new equilibrium)
B=boot(1); w=eqW(0.02,B); s0=st(B+T(w),w); w2=eqW(0.002,B); s2=st(B+T(w2),w2)
print("crash -90% in year 1 (fee per payment in mAVU, AVU/XPI falls 10x):")
for rule in ("appr","final"):
    f0=block(1000,s0,rule)[1]; f1=block(1000,s0,rule)[1]; f2=block(1000,s2,rule)[1]
    print(f"  {rule}: before {f0/1e6*avu(s0)*1e3:.3g}; at once {f1/1e6*avu(s0)/10*1e3:.3g}; after miners exit {f2/1e6*avu(s2)*1e3:.3g}")
print("\nlaunch factor sqrt(I) at genesis difficulty, by hash that has arrived (x launch fleet):")
for x in (1,10,100,398):
    s=st(boot(0)+T(x*WG), x*WG); f=block(1000,s,"final")[1]; print(f"  {x:4d}x: sqrt(I)={sqrt(I(s)):6.2f}, payment fee {f:,} atoms (byte fee {bytefee_final(PAYB,s):,}) "
          + " ".join(f"${f/1e6*p:.5f}@{p}" for p in (0.00005,0.002,0.02)))
print("\nF4 fee-funded tail era (design-load byte fees, 2c): ", end="")
F=D1*block(D1,st(TG,WG),'appr',E=D1*PAY)[1]//2; w=eqW(0.02,0,fees=F); s=st(T(w),w)
true=(s["S"]+F)*WG/(TG*s["W"]); print(f"W={w/WG:.0f} W_g, I={I(s):.3f}, sqrt(I)={sqrt(I(s)):.3f}, AVU-constant factor={true:.3f}")
print("\nG1/G2 checks, quiet E=E_min unless stated, recommended rule, tail era at W_g:")
s=st(TG,WG)
for k in (1,1.0037,2,3,10):
    C=int(k*EMIN); print(f"  k={k}: Q={Q_fix(C,s)/1e6:,.0f} XPI, (k-1)^2 subsidies={(max(0,k-1))**2*s['S']/1e6:,.0f}, C^2>>32={((C*C)>>32)/1e6:,.0f}")
print("\n=== year 10, other prices ===")
for P in (0.002,0.2,2.0):
    B=boot(10); w=eqW(P,B); row(f"year 10 at {P} $/XPI", st(B+T(w),w))
print("\n=== F7: sustained campaign, tail era at W_g, 2c; attacker adds hash so W = w*W_g ===")
# cost per block = indexed linear*w^(-alpha/2) + fixed quad + net mining loss m*T0*(w - sqrt(w))
T0=TG/1e6
for frac in (0.1,1.0):
    C=int(frac*EMIN); lin=((C*EMIN)>>32)/1e6; q=((C*C)>>32)/1e6
    for al in (0.5,1.0):
        best=min(((lin*w**(-al/2)+q+M_SH*T0*(w-sqrt(w))),w) for w in [1+i/100 for i in range(0,20000)])
        print(f"  C={frac} E_min alpha={al}: honest {lin+q:,.0f} XPI/block -> best {best[0]:,.0f} at W={best[1]:.1f} W_g "
              f"(attacker {100*(1-1/best[1]):.0f}% of hash), {(lin+q)/best[0]:.2f}x cheaper")
