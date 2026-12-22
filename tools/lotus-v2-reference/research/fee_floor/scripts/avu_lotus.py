from math import isqrt, sqrt
TG=378_000_000; WG=1_800_000_641_450_944; B0=150_000_000_000; R0=B0<<20
EMIN=1<<34; M=0.5; KE0=2.10e-15; ETA0=15e9*3600/0.45  # hashes per kWh, 15 GH/s at 450 W
PAY=1437; CCB=1438; YB=262_980
GB=(1_000_000_000//251)*PAY; D2=24_000_000*PAY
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
lin=lambda C: (C*EMIN)>>32
quad=lambda C: (C*C)>>32
own=(CCB*EMIN)>>32
def rules(s):
    t,Sn,w=s["T"],s["S"],s["W"]
    fA=lambda C: own+lin(C)*TG//t
    fB=lambda C: own+(lin(C)*Sn*WG)//(TG*int(w))
    sq=lambda C: Sn*C*C>>68
    return {"approved (fixed atoms)":lambda C: lin(C)+quad(C),
            "A: tail index + fixed quad":lambda C: fA(C)+quad(C),
            "B: work/XPI index + fixed quad":lambda C: fB(C)+quad(C),
            "B: work/XPI index + subsidy quad":lambda C: fB(C)+sq(C)}
for sc,Ps in [("const",[0.2,0.02,0.002]),("eff",[0.02]),("asic",[0.02])]:
    for P in Ps:
        print(f"\n=== hardware: {sc}; price {P} $/XPI (launch at genesis work) ===")
        print(f"{'stage':9s} {'W/W_g':>9s} {'AVU/XPI':>9s} | {'rule':33s} {'payment cu floor mAVU':>21s} {'1 GB AVU':>11s} {'2x design AVU':>13s} {'2xD subsidies':>13s}")
        for name,y in [("launch",0),("year 1",1),("year 10",10),("year 100",100)]:
            B=boot(y); ke=KE0/g(y,sc); eta=ETA0*g(y,sc)
            w=WG if y==0 else eqW(P,B,ke); t=T(w); Sn=B+t
            s=dict(T=t,S=Sn,W=w); avu=w/(M*Sn/1e6*eta)  # AVU per XPI (miner share)
            for i,(rn,f) in enumerate(rules(s).items()):
                pay=(f(PAY+CCB)-f(CCB))/1e6*avu*1000
                print(f"{name if i==0 else '':9s} {(f'{w/WG:9.3g}') if i==0 else ' '*9} {(f'{avu:9.3g}') if i==0 else ' '*9} | {rn:33s} {pay:21.4g} {f(GB)/1e6*avu:11.4g} {f(D2)/1e6*avu:13.4g} {f(D2)/Sn:13.3g}")
