"""Fp2 multiplication under the approved static schedule: the ADDMOD question.

Measures a Karatsuba Fp2 multiplication ((a0 + a1 u)(b0 + b1 u), u^2 = -1:
three products, five additions or subtractions) written three ways:
MUL then MOD for every product and sum, MULMOD with a MOD after every sum
(what an ADDMOD/SUBMOD could at best replace), and MULMOD with the sums left
unreduced until the two final MODs. Run from tools/lotus-v2-reference:

    PYTHONPATH=. python3 vectors/measure_fp2.py
"""
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import decode, evaluate
from lotus_v2_reference.vm_cost import static_size_cost

P = {"BN254": 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47,
     "BLS12-381": int("1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f624"
                      "1eabfffeb153ffffb9feffffffffaaab", 16),
     "secp256k1": 2**256 - 2**32 - 977}
MULMOD, MUL, MOD, ADD, SUB, OVER, PICK, ROLL, DROP, TWO = 0xb5, 0xa0, 0xa2, 0x9e, 0x9f, 0x7c, 0x7f, 0x81, 0x79, 0x4f

def enc(v, w): return v.to_bytes(w, "little", signed=True)
def push(d): return bytes([len(d)]) + d if len(d) <= 75 else b"\x4c" + bytes([len(d)]) + d

def cost(script, args):
    prof = approved_vm_profile()
    c = static_size_cost(decode(script, prof), prof, initial_sizes=tuple(len(a) for a in args),
                         script_length=len(script), input_count=1, output_count=1)
    return len(script) * prof.structural_byte_cost + c.cost

def width(p):
    return max(16, (p.bit_length() + 8) // 8)

def pick(n): return push(enc(n, 16)) + bytes([PICK])

def fp2_mul(p, style):
    """(a0 + a1 u)(b0 + b1 u), u^2 = -1, Karatsuba; stack a0 a1 b0 b1."""
    w = width(p); m = push(enc(p, w))
    def mm():  # x y -> x*y mod p
        return (m + bytes([MULMOD])) if style != "mulmod-free" else (bytes([MUL]) + m + bytes([MOD]))
    def red(op):  # reduce a sum or difference
        if style == "lazy": return bytes([op])
        return bytes([op]) + m + bytes([MOD])  # stands in for ADDMOD/SUBMOD at best
    s = b""
    s += pick(3) + pick(2) + mm()            # v0 = a0 b0
    s += pick(3) + pick(2) + mm()            # v1 = a1 b1
    s += pick(5) + pick(5) + red(ADD)        # a0 + a1
    s += pick(4) + pick(4) + red(ADD)        # b0 + b1
    s += mm()                                # (a0+a1)(b0+b1)
    s += pick(2) + red(SUB) + pick(1) + red(SUB)   # c1 = t - v0 - v1
    s += pick(2) + pick(2) + red(SUB)        # c0 = v0 - v1
    if style == "lazy":                      # final reduction of both outputs
        s += m + bytes([MOD]) + bytes([0x80]) + m + bytes([MOD])
    return s

for name, p in P.items():
    w = width(p)
    args = tuple(enc(x % p, w) for x in (3, 5, 7, 11))
    for style in ("mulmod-free", "reduce-each", "lazy"):
        s = fp2_mul(p, style)
        print(f"{name:10} Fp2 mul {style:12} {len(s):4} B {cost(s, args):5} cu")
    # one field multiplication
    m = push(enc(p, w))
    for label, s in (("MUL MOD", bytes([MUL]) + m + bytes([MOD])), ("MULMOD", m + bytes([MULMOD]))):
        print(f"{name:10} field mul {label:8} {len(s):4} B {cost(s, args[:2]):5} cu")
