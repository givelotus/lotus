# Reviewer check: floor in dollars = P * (S/H)^alpha, alpha=0 fixed atoms, alpha=1 the note's I_n
# (hashprice). Also P/sqrt(H) (the note's "sqrt index"). Reuses the note's loaders.
import sys, math, importlib.util
D=sys.argv[1]; S=sys.argv[2]
spec=importlib.util.spec_from_file_location("h", S+"/hist.py")
src=open(S+"/hist.py").read().split("R={a:series")[0]
ns={"__name__":"x"}; sys.argv=[S,D]; exec(src, ns)
R={a:ns["series"](ns["load"](a)) for a in ["btc","ltc","zec","xmr","etc"]}
R["kas"]=ns["series"](ns["load_kas"]())
def st(v):
    rng=10**(max(v)-min(v)); n=len(v); xs=range(n); mx=(n-1)/2; my=sum(v)/n
    sl=sum((a-mx)*(b-my) for a,b in zip(xs,v))/sum((a-mx)**2 for a in xs)*365.25
    y=sorted(abs(v[i]-v[i-365]) for i in range(365,n))
    return rng, 10**y[len(y)//2], 10**sl
for a,s in [("btc",None),("btc","2016-01-01"),("btc","2019-01-01"),("ltc",None),("zec","2017-06-01"),("xmr",None),("etc",None),("kas",None)]:
    r=[x for x in R[a] if (s is None or x[0]>=s) and x[3]]
    out=[]
    for al in [0,0.25,0.5,0.75,1]:
        v=[math.log10(x[1]*(x[3]/x[2])**al) for x in r]
        out.append("a=%.2f %9.3g %5.2fx %5.2fx/yr"%((al,)+st(v)))
    v=[math.log10(x[1]/math.sqrt(x[2])) for x in r]
    print(f"{a} {r[0][0]}..{r[-1][0]}: "+" | ".join(out)+" || sqrtH %9.3g"%st(v)[0])
