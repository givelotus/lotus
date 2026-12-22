import math, numpy as np
def run(mu, period_days, rule, k=20, years=40, dt_h=1.0, duty=0.5):
    tau_a = 2.885*24  # ASERT lag, hours
    win = 2.0**k
    W = 1.0; A = 1.0; hist=[]
    att = hon = tot = 0.0; hashtime = 0.0
    steps = int(years*8766/dt_h)
    box_sum = 0.0; from collections import deque; q = deque(); box_b = 0.0
    for i in range(steps):
        t = i*dt_h
        on = ((t/24.0) % period_days) < duty*period_days
        H = (1-mu) + (mu if on else 0.0)
        blocks = H/W * dt_h*30.0
        tail = 1.0 if rule=="flat" else math.sqrt(W) if rule=="fixed" else math.sqrt(W/A)
        pay = tail*blocks
        tot += pay
        if on: att += pay*mu/H; hashtime += mu*dt_h
        if rule=="ema": A += (W-A)*(1-math.exp(-blocks/win))
        elif rule=="box":
            q.append((blocks, W)); box_b += blocks; box_sum += blocks*W
            while box_b - q[0][0] >= win:
                b,w = q.popleft(); box_b -= b; box_sum -= b*w
            A = (box_sum + max(win-box_b,0)*1.0)/max(box_b,win)
        W += (H-W)*(1-math.exp(-dt_h/tau_a))
    # honest benchmark: always on at share mu -> revenue mu*tail_const per block-time; per hash-hour = 30 (tail 1, W 1)
    return (att/hashtime)/30.0, tot/(steps*dt_h*30.0)
print("revenue per hash-hour of an on/off miner (share 30%), relative to mining steadily; and total tail issued relative to steady")
for per in (2, 14, 90, 365, 1461, 2922):
    print(per, "days:", "  ".join("%s %.4f / %.4f" % ((r,)+run(0.3, per, r, years=48 if per>1000 else 16)) for r in ("flat","fixed","ema","box")))
