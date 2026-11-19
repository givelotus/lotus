# Reviewer check: burn per payment that a 100k tx/s design block must fund, under the note's own
# equilibrium model (avu_lotus.py), for rule R and two alternatives. Byte fee burns 12,550 atoms/payment.
from math import isqrt, sqrt
TG=378_000_000; WG=1_800_000_641_450_944; B0=150_000_000_000; R0=B0<<20
EMIN=1<<34; M=0.5; KE0=2.10e-15; ETA0=15e9*3600/0.45; YB=262_980; PAY=1437
N=12_000_000; C=N*PAY
def T(w): return isqrt(TG*TG*int(w)//WG)
def boot(y): return int(R0*(1-2**-20)**int(y*YB))>>20
def eqW(P,B,ke):
    w=WG
    for _ in range(400): w=M*P*(B+TG*sqrt(w/WG))/1e6/ke
    return w
def g(y,sc):
    if sc=="const": return 1
    gg=1.19**min(y,30)
    if sc=="asic" and y>=2: gg*=200
    return gg
print(f"{'hw':6s} {'P':>5s} {'yr':>4s} {'S XPI':>12s} {'I':>9s} | per-payment burn (atoms): {'R':>10s} {'R lin':>8s} {'R quad':>9s} | {'max(C2>>32, S(C-E)+^2)':>22s} | {'R alpha=.5':>10s} | AVU/XPI")
for sc,P in [("const",0.02),("const",0.2),("const",2.0),("eff",0.02),("asic",0.02),("asic",0.2)]:
    for y in [0,1,10,30,100]:
        B=boot(y); ke=KE0/g(y,sc); w=eqW(P,B,ke); t=T(w); S=B+t
        I=S*WG/(TG*w)
        lin=((C*EMIN)>>32)*I; quad=(S*C*C)>>68
        alt=((C*EMIN)>>32)*I+max((C*C)>>32, S*max(0,C-EMIN)**2//EMIN**2)
        a5=((C*EMIN)>>32)*sqrt(I)+quad
        avu=w/(M*S/1e6*ETA0*g(y,sc))
        print(f"{sc:6s} {P:5.2f} {y:4d} {S/1e6:12,.0f} {I:9.3g} | {'':26s}{(lin+quad)/N:10,.0f} {lin/N:8,.0f} {quad/N:9,.0f} | {alt/N:22,.0f} | {a5/N:10,.0f} | {avu:.3g}")
