"""Effect of the price shift A under fee rule (c), and the capture timeline.

Third revision of the upgrade note (review R4): A_0 = 0 and A >= 0. The vote
can only raise prices above (c)'s index, which itself moves both ways. A
multiplies (c)'s linear cu term L_tx and the byte fee by 2^A.

Prints a 1-in/2-out payment's quiet-chain fee for a range of A at several
index values, and the time a persistent stake majority needs to reach a given
payment fee.

    python3 -I scalar_bounds.py

Inputs are the approved values (lotus-v2-work-indexed-fee-floor.md sections
5 and 9.1, reference module 2026-11-18): MIN_FEE_PER_KB = 1,000 atoms/kB;
the payment is 251 bytes and C_tx = 1,454 cu; on a quiet chain (1,000
payments per block) its cu share is 11,633*sqrt(I) + 12 atoms, of which the
11,633*sqrt(I) part is L_tx's share and the 12 is unindexed. B_0 = 150,000 XPI;
T_g = 378 XPI; 1 XPI = 10^6 atoms; tau = 120 s; epoch P = 2,016 blocks.
"""
import math

COIN = 10**6
B_0 = 150_000 * COIN
T_G = 378 * COIN
MIN_FEE_PER_KB = 1_000
PAYMENT_BYTES = 251
CU_SHARE_INDEXED = 11_633  # atoms per payment at I = 1, from L_tx
CU_SHARE_FIXED = 12        # atoms per payment, unindexed
P = 2016
TAU = 120
PRICE = 0.02  # dollars per XPI, the calibration point


def payment_fee(sqrt_i, a):
    """Quiet-chain payment fee: the larger of the byte fee and the cu share,
    both indexed parts scaled by 2^A (A >= 0)."""
    assert a >= 0
    byte = math.ceil(PAYMENT_BYTES * MIN_FEE_PER_KB / 1000 * sqrt_i) << a
    cu = (math.floor(CU_SHARE_INDEXED * sqrt_i) << a) + CU_SHARE_FIXED
    return max(byte, cu), byte, cu


def main():
    s0 = B_0 + T_G
    root = math.sqrt(s0 / T_G)
    print(f'sqrt(I) at genesis work = sqrt(S_0/T_g) = {root:.4f} '
          '(the launch factor (c) removes as hash arrives)')
    print('A_0 = 0; A >= 0: the vote only raises prices (frozen minimum).')

    cases = (('genesis work, sqrt I = 19.95', root),
             ('I = 1 (2-cent point)', 1.0),
             ('ASIC step 200x, sqrt I = 0.0707', 1 / math.sqrt(200)))
    print('\nQuiet-chain payment fee (atoms) under (c), by A')
    print('A    ' + ''.join(f'{name:>34}' for name, _ in cases))
    for a in (0, 1, 2, 3, 4, 6, 8, 11, 12):
        row = [payment_fee(s, a)[0] for _, s in cases]
        print(f'{a:<5}' + ''.join(f'{x:>34,}' for x in row))
    _, byte, cu = payment_fee(1.0, 0)
    print(f'At I = 1, A = 0: byte fee {byte} atoms, cu share {cu}: the cu '
          'share sets the fee; the byte fee never binds.')
    asic = payment_fee(1 / math.sqrt(200), 0)[0]
    need = math.ceil(math.log2(payment_fee(1.0, 0)[0] / asic))
    print(f'After a 200x ASIC step the fee falls to {asic} atoms; '
          f'{need} raises (A = {need}) restore at least the I = 1 price.')

    epoch_days = P * TAU / 86400
    print(f'\nEpoch = {P} blocks = {epoch_days:.2f} days')
    print('Capture by a persistent stake majority, from A = 0 at I = 1:')
    print('steps  first effective (days)  payment fee (XPI)  at $0.02/XPI')
    for k in (1, 2, 4, 7, 10, 11, 12, 13):
        fee = payment_fee(1.0, k)[0]
        # Decided at the boundary after the snapshot that holds the ballots,
        # active one epoch later; one more step per epoch after that.
        days = (k + 1) * epoch_days
        print(f'{k:>5}  {days:>22.1f}  {fee / COIN:>17.3f}  ${fee / COIN * PRICE:>10.4f}')
    print('Holders\' counter-ballots enter the next snapshot and count at the '
          'boundary after it, so at most 2 steps are decided before the '
          'reversal starts (worst case: captor registers just before a '
          'snapshot). A falls back one step per epoch, never below 0.')


if __name__ == '__main__':
    main()
