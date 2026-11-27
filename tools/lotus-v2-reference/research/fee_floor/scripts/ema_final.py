K_PER_CU=0.5  # K per cu at 1,000 atoms/kB: 1 atom per byte, 2 cu per byte (was 50 at 100,000)
# Copy of the review's ema_coinbase_attack.py with the final rule: (d) coinbase route, (e) ordinary txs with sqrt(I), (f) = (d).
# Reviewer check: cheapest constant-C EMA push that breaks G3 at the POW_LIMIT tail,
# (a) approved rule, attacker uses ordinary txs: burn >= C*M>>32 + C^2>>32 (byte fee ignored: favours attacker)
# (b) rule R, attacker uses ordinary txs: burn >= ((C*M)>>32)*I + S*C^2>>68
# (c) rule R, attacker puts the bulk in the coinbase (zero-value IS_BURN outputs, 2 cu/byte):
#     burn >= K (100 atoms/byte = 50 atoms/cu) + C*M>>32 (unindexed) + S*C^2>>68
# (d) rule R + fixed C^2>>32 kept as a floor: max(S*C^2>>68, C^2>>32)
from math import isqrt
TG=378_000_000; WG=1_800_000_641_450_944; R0=150_000_000_000<<20
EMIN=1<<34; W=10; CCB=1438; KCB=37_700
WP=1<<32; T=isqrt(TG*TG*WP//WG); S=T; I_num=S*WG; I_den=TG*WP
def g3_broken(E): return max(KCB,(CCB*max(E,EMIN))>>32) > T
def burn(rule,C,E):
    M=max(E,EMIN); lin=(C*M)>>32
    if rule=="a": return lin+((C*C)>>32)
    if rule=="b": return lin*I_num//I_den+((S*C*C)>>68)
    if rule=="c": return max(2*C*K_PER_CU-S, lin+((S*C*C)>>68))   # coinbase K must be funded by fees, half of which burn
    ex=max(0,C-EMIN); Qf=max((C*C)>>32, S*ex*ex//(EMIN*EMIN))
    if rule=="d": return max(2*C*K_PER_CU-S, lin+Qf)
    if rule=="e": return isqrt(lin*lin*I_num//I_den)+Qf
    if rule=="f": return max(2*C*K_PER_CU-S, lin+Qf)
def attack(rule,C,k):
    E=EMIN; D=0
    for _ in range(k):
        D=D-(D>>W)+burn(rule,C,E)   # decayed burn, as the pricing note's D
        E=E-(E>>W)+(C>>W)
    # then coinbase-only blocks: is the next one unpayable?
    return g3_broken(E), D, E
print(f"POW_LIMIT tail T={T:,} atoms; I={I_num/I_den:.1f}")
for rule in "adef":
    best=None
    for k in [1,4,16,32,64,128,256,512,1024,2048,4096]:
        lo,hi=1,(1<<63)
        if not attack(rule,hi,k)[0]: continue
        while lo<hi:
            mid=(lo+hi)//2
            if attack(rule,mid,k)[0]: hi=mid
            else: lo=mid+1
        ok,D,E=attack(rule,lo,k)
        if best is None or D<best[1]: best=(k,D,lo,E)
    k,D,C,E=best
    print(f"rule {rule}: cheapest k={k}, C={C:.3g} cu/block ({C/EMIN:.0f} E_min), decayed burn D={D/R0:.3g} R_0")
