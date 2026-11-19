"""Section 7: real (USD) floor P*(S/H)^alpha for alpha 0, 0.5, 1 over event windows, and the
drift of the index over mempool waits. Usage: python3 -I fee_hist.py <data dir> <scripts dir>"""
import sys, math
D, SD = sys.argv[1], sys.argv[2]
src = open(SD + "/hist.py").read().split("R={a:series")[0]
ns = {"__name__": "x"}; sys.argv = [SD, D]; exec(src, ns)
R = {a: ns["series"](ns["load"](a)) for a in ["btc", "ltc", "zec", "xmr", "etc"]}
R["kas"] = ns["series"](ns["load_kas"]())
W = [("btc","2013-01-31","2014-12-31","BTC first ASICs"),("btc","2017-12-17","2018-12-15","BTC 2018 crash"),
     ("btc","2021-05-12","2021-07-03","BTC China ban"),("btc","2021-11-10","2022-11-21","BTC 2022 crash"),
     ("btc","2024-04-15","2024-05-15","BTC 2024 halving"),("ltc","2014-01-01","2015-06-30","LTC scrypt ASICs"),
     ("zec","2018-05-01","2019-05-01","ZEC Equihash ASIC"),("etc","2022-09-01","2022-09-30","ETC Merge inflow"),
     ("etc","2020-07-25","2020-08-31","ETC 51% rentals"),("kas","2023-01-01","2024-06-01","KAS GPU->ASIC"),
     ("kas","2024-08-01","2025-04-01","KAS 2024-25 fall")]
print("event windows: real floor end/start for alpha = 0 / 0.5 / 1")
for a, s, e, l in W:
    r = [x for x in R[a] if s <= x[0] <= e and x[3]]
    f = lambda x, al: x[1] * (x[3] / x[2]) ** al
    print(f"  {l:20s} price {r[-1][1]/r[0][1]:7.3f}x work {r[-1][2]/r[0][2]:9.3f}x | "
          + "  ".join(f"{f(r[-1],al)/f(r[0],al):8.4f}" for al in (0, 0.5, 1)))
print("\nindex drift over a mempool wait: |change| of sqrt(I) from smoothed hash (median / p99 / max)")
for a in ["btc", "kas", "etc"]:
    r = [x for x in R[a] if x[0] >= "2016-01-01"]
    for days in (1, 7):
        d = sorted(abs(math.log(r[i][2] / r[i - days][2])) for i in range(days, len(r)))
        q = lambda p: d[min(len(d) - 1, int(p * len(d)))]
        for lab, k in (("bootstrap", 0.5), ("tail", 0.25)):
            print(f"  {a} {days}d {lab:9s}: {100*(math.exp(k*q(.5))-1):5.2f}% / {100*(math.exp(k*q(.99))-1):5.2f}% / {100*(math.exp(k*d[-1])-1):5.2f}%")
