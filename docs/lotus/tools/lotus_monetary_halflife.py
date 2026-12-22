import sys; sys.path.insert(0,'.')
import numpy as np
from multiprocessing import Pool
import lotus_monetary_sim as sim
import lotus_monetary_rapture as rp
R=sim.RESERVE; P=sim.PROPOSED
def job(a):
    k,regime=a
    c=sim.Consensus(k, R>>k, P.tg, P.wg, P.k_ref, P.ref, P.tg_index, R)
    o=sim.simulate(sim.draw(96,regime,seed=11), c, ceiling=1e9, years=60, seed=11)
    t,N,Pr=o["t"],o["N"],o["P"]
    tipped=N[-1]>=0.25e9
    # tipping year: peak of 12-month mean of growth
    step=t[1]-t[0]; w=max(1,int(round(1/step)))
    g=np.diff(N,axis=0)/step
    ker=np.ones(w)/w
    tips=[]
    for j in range(N.shape[1]):
        if tipped[j]:
            gs=np.convolve(g[:,j],ker,mode='same'); tips.append(t[gs.argmax()])
    tips=np.array(tips)
    i20=np.searchsorted(t,20); i40=np.searchsorted(t,40)
    return k,regime,tipped.mean(),np.percentile(tips,[10,50,90]),np.median(Pr[i20][tipped]),np.median(Pr[i40][tipped]),np.median(Pr.max(0)[tipped])
if __name__=="__main__":
    jobs=[(k,r) for k in (19,20,21,22,23) for r in ("modest","fast")]
    with Pool(8) as pool:
        for k,r,share,tp,p20,p40,pk in pool.map(job,jobs):
            hl=(1<<k)*120*0.6931/31557600
            print(f"k_boot {k} (half-life {hl:4.1f} y, first payment {R/(1<<k)/1e12:6.1f}M XPI) {r:>6}: tips {share:4.0%}, tipping year {tp[0]:.1f}/{tp[1]:.1f}/{tp[2]:.1f}, price y20 {100*p20:.2f}c y40 {100*p40:.2f}c peak {100*pk:.1f}c")
