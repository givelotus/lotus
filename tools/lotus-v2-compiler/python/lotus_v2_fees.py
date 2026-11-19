"""Fee floors for planned transactions (C14a, C14b, C14c, P05); mirrors src/fees.ts.

Every chain-dependent value comes from an explicit parameter mapping. Integer
values are Python ints; JSON callers pass decimal strings, which `fee_policy`
converts.
"""

from __future__ import annotations
from math import ceil, isqrt

MAX_MONEY = 1 << 62  # C16a; the same value as lotus_v2_call_runtime.MAX_MONEY
U64 = (1 << 64) - 1
DEFAULT_MAX_FEE_MULTIPLE = 10

APPROVED_COST_SCHEDULE = {
    "wireByteCu": 2,
    "txKneeShift": 18,
    "emaMin": 1 << 34,
    "linearShift": 32,
    "quadShift": 32,
}
SPEC_FEE_PARAMETERS = {
    **APPROVED_COST_SCHEDULE,
    "minFeePerKb": 1000,
    "dustLimitAtoms": 546,
    "genesisTail": 1,
    "genesisWork": 1,
    "indexSubsidy": 1,
    "indexWork": 1,
    "ema": 0,
}
_NAMES = (
    "wireByteCu", "txKneeShift", "emaMin", "linearShift", "quadShift", "minFeePerKb",
    "dustLimitAtoms", "genesisTail", "genesisWork", "indexSubsidy", "indexWork", "ema",
)


def _int(value, name: str) -> int:
    if isinstance(value, str) and value.isdigit():
        value = int(value)
    if type(value) is not int or value < 0:
        raise ValueError(f"fee parameter {name} must be a nonnegative integer")
    return value


def fee_policy(policy: dict) -> dict:
    """Validate a policy {parameters, rule?, maxFeeAtoms?, invocationCu?} and return it with ints."""
    if not isinstance(policy, dict) or not isinstance(policy.get("parameters"), dict):
        raise ValueError("fee policy required: { parameters, rule?, maxFeeAtoms?, invocationCu? }")
    raw = policy["parameters"]
    p = {name: _int(raw.get(name), name) for name in _NAMES}
    if raw.get("blockCostCu") is not None:
        p["blockCostCu"] = _int(raw["blockCostCu"], "blockCostCu")
    for name in ("genesisTail", "genesisWork", "indexWork", "emaMin", "wireByteCu"):
        if p[name] == 0:
            raise ValueError(f"fee parameter {name} must be positive")
    if p["dustLimitAtoms"] > MAX_MONEY:
        raise ValueError("fee parameter dustLimitAtoms exceeds MAX_MONEY")
    for name in ("txKneeShift", "linearShift", "quadShift"):
        if p[name] > 255:
            raise ValueError(f"fee parameter {name} is not a shift")
    rule = policy.get("rule", "cu-share")
    if rule not in ("cu-share", "consensus"):
        raise ValueError("fee rule must be cu-share or consensus")
    result = {"parameters": p, "rule": rule, "invocationCu": {}}
    for key, value in (policy.get("invocationCu") or {}).items():
        a, _, b = str(key).partition(":")
        if not (a.isdigit() and b.isdigit() and str(int(a)) == a and str(int(b)) == b):
            raise ValueError(f"invocationCu key {key} is not input:witness")
        result["invocationCu"][key] = _int(value, f"invocationCu[{key}]")
    if policy.get("maxFeeAtoms") is not None:
        result["maxFeeAtoms"] = _int(policy["maxFeeAtoms"], "maxFeeAtoms")
    return result


def _ceil_sqrt(n: int) -> int:
    r = isqrt(n)
    return r + 1 if r * r < n else r


def _radicand(v: int, p: dict) -> int:
    return v * v * p["indexSubsidy"] * p["genesisWork"] // p["indexWork"] // p["genesisTail"]


def byte_fee(size: int, p: dict) -> int:
    return (p["minFeePerKb"] * size + 999) // 1000


def indexed_byte_fee(size: int, p: dict) -> int:
    return _ceil_sqrt(_radicand(byte_fee(size, p), p))


def transaction_cost(linear: int, p: dict) -> int:
    if not 0 <= linear <= U64:
        raise ValueError("linear cost out of u64 range")
    cost = linear + ((linear * linear) >> p["txKneeShift"])
    if cost > U64:
        raise ValueError("transaction cost exceeds u64")
    return cost


def cu_share_atoms(cost: int, p: dict) -> int:
    m = max(p["ema"], p["emaMin"])
    shift = 1 << p["linearShift"]
    indexed = _ceil_sqrt(_radicand((cost * m + shift - 1) // shift, p))
    block = p.get("blockCostCu", 0)
    return 2 * (indexed + concentration(block + cost, p, True) - concentration(block, p, False))


def concentration(cost: int, p: dict, up: bool = False) -> int:
    """P05 Q = max(C^2 >> S_quad, floor(S * e^2 / E_min^2)); `up` rounds up."""
    def div(a: int, b: int) -> int:
        return -(-a // b) if up else a // b
    excess = max(0, cost - p["emaMin"])
    return max(div(cost * cost, 1 << p["quadShift"]), div(p["indexSubsidy"] * excess * excess, p["emaMin"] ** 2))


_W = {"invocationBase": 6, "coinRead": 64, "coinByte": 1, "keyRead": 64, "keyLevels": 27,
      "pathMatch": 2, "assetRecord": 1, "mintLookup": 2}


def _cs(n: int) -> int:
    return 1 if n < 253 else 3 if n <= 0xFFFF else 5 if n <= 0xFFFFFFFF else 9


def _h(n: int) -> int:
    return (n + 64 + 63) // 64


def _coin_length(n: int) -> int:
    return 32 + 4 + _cs(n) + n + 8 + 8 + 1 + 1 + 8 + 8


def _state_key(coin: int) -> int:
    return _h(36) + _h(33 + _cs(coin) + coin) + _W["keyLevels"] * _h(67) + _W["keyRead"]


def linear_cost(shape: dict, p: dict) -> int:
    total = p["wireByteCu"] * shape["wireBytes"] + 2 * _h(112)
    spends = 0
    for item in shape["inputs"]:
        total += _h(item["coreBytes"]) + _h(item["fullBytes"])
        for w in item["witnesses"]:
            total += (w["vmCu"] + _W["invocationBase"] + _h(1 + _cs(w["scriptBytes"]) + w["scriptBytes"])
                      + w["siblings"] * _h(65))
        if item["kind"] == "spend":
            spends += 1
            n = item["coinOutputBytes"]
            coin = _coin_length(n)
            total += _W["coinRead"] + _W["coinByte"] * coin
            total += _h(_cs(n) + n) + _h(item["coreBytes"] + _cs(n) + n)
            total += _W["pathMatch"] + _state_key(coin)
        else:
            total += _h(0) + _W["mintLookup"]
    total += (6 * max(len(shape["inputs"]), 1) + 2 * max(len(shape["outputs"]), 1)) * _h(66)
    for output in shape["outputs"]:
        total += _h(_cs(output["bytes"]) + output["bytes"])
        if not output["burn"]:
            total += _state_key(_coin_length(output["bytes"]))
    total += _W["assetRecord"] * (len(shape["inputs"]) + len(shape["outputs"]) + spends)
    if total > U64:
        raise ValueError("transaction linear cost exceeds u64")
    return total


_DEFAULT_OP = (1, 1, 1)
_OPS: dict[int, tuple[int, int, int]] = {}
for _op in (0x98, 0x99, 0x9A, 0x9B, 0x9E, 0x9F, 0xAD, 0xAE):
    _OPS[_op] = (2, 20, 20)
for _op in (0x9C, 0x9D, 0xA4, 0xA5, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xAB, 0xAC, 0xAF):
    _OPS[_op] = (2, 25, 1)
_OPS.update({
    0xEB: (2, 0, 0), 0x88: (1, 0, 1), 0x8A: (2, 25, 4), 0x8B: (2, 17, 17), 0x94: (1, 11, 1), 0xA0: (2, 7, 7),
    0xA1: (2, 24, 24), 0xA2: (2, 24, 24), 0xA3: (2, 25, 25), 0xB0: (2, 9, 9), 0xB1: (2, 9, 9), 0xB2: (2, 8, 8),
    0xB3: (3, 175, 1), 0xB4: (4, 34, 1), 0xB8: (3, 5, 0), 0xB9: (4, 5, 0), 0xBA: (2, 11, 0), 0xBE: (2, 14, 0),
    0xBF: (3, 0, 0), 0xC2: (4, 0, 1), 0xC3: (2, 11, 0),
})
_SIGNATURE = {0xBB: 210, 0xBC: 210, 0xBD: 49_400}
_TRACKED = {0x00, 0x4D, *range(0x4E, 0x5E), 0x61, 0x62, 0x63, 0x64, 0x65, 0x69, 0x6A, 0x79, 0x7A, 0x7D, 0x7E,
            0x80, 0x91, 0x92, 0x9A, 0x9C, 0x9E, 0x9F, 0xA0, 0xA4, 0xA5, 0xA6, 0xA7, 0xA9, 0xAA, 0xAB, 0xAC,
            0xB8, 0xB9, 0xBA, 0xBB, 0xBC, 0xC9, 0xCA, 0xD0, 0xD1, 0xD6, 0xD7, 0xD8, 0xD9, 0xDA, 0xDB, 0xDD,
            0xE1, 0xE2, 0xE3, 0xE4, 0xE5, 0xE6, 0xE8, 0xE9, 0xEA, 0xF1, 0xF2, 0xF3, 0xF4}
_MAX_ELEMENT = 8192


def _decode(script: bytes):
    state = {"i": 0, "max": 0, "tracked": True}

    def sequence(end: set[int]):
        nodes = []
        while state["i"] < len(script):
            op = script[state["i"]]
            state["i"] += 1
            if op in end:
                return nodes, op
            if 0x01 <= op <= 0x4B:
                state["i"] += op
                state["max"] = max(state["max"], op)
                nodes.append(("push", op))
                continue
            if op == 0x4C:
                n = script[state["i"]] if state["i"] < len(script) else 0
                state["i"] += 1
                if n == 0xFD:
                    n = int.from_bytes(script[state["i"]:state["i"] + 2], "little")
                    state["i"] += 2
                elif n >= 0xFE:
                    state["tracked"] = False
                    n = _MAX_ELEMENT
                state["i"] += n
                state["max"] = max(state["max"], n)
                nodes.append(("push", n))
                continue
            if op == 0xFF:
                state["i"] += 1
                state["tracked"] = False
                nodes.append(("op", op))
                continue
            if op not in _TRACKED:
                state["tracked"] = False
            if op in (0x61, 0x62):
                then, stop = sequence({0x63, 0x64})
                otherwise = sequence({0x64})[0] if stop == 0x63 else []
                nodes.append(("if", then, otherwise))
                continue
            if op == 0x69:
                bound = 256
                if nodes and nodes[-1][0] == "op":
                    previous = nodes[-1][1]
                    if previous == 0xC9:
                        bound = "inputs"
                    elif previous == 0xCA:
                        bound = "outputs"
                    elif previous == 0x00:
                        bound = 0
                    elif 0x4E <= previous <= 0x5D:
                        bound = previous - 0x4D
                nodes.append(("loop", sequence({0x6A})[0], bound))
                continue
            nodes.append(("op", op))
        return nodes, -1

    nodes = sequence(set())[0]
    return nodes, state["max"], state["tracked"]


def estimate_invocation_cu(script: bytes, argument_bytes: list[int], input_count: int, output_count: int) -> int:
    nodes, max_push, tracked = _decode(script)
    size = max(65, 32, 17, max_push, *argument_bytes) if tracked else _MAX_ELEMENT

    def charge(op: int) -> int:
        if op in _SIGNATURE:
            return _SIGNATURE[op]
        base, operand, result = _OPS.get(op, _DEFAULT_OP)
        return base + ceil((operand * 3 * size + result * 2 * size) / 1024)

    def cost(items) -> int:
        total = 0
        for node in items:
            if node[0] == "loop":
                bound = input_count if node[2] == "inputs" else output_count if node[2] == "outputs" else node[2]
                total += charge(0x69) + bound * (charge(0x6A) + cost(node[1]))
            elif node[0] == "if":
                total += charge(0x61) + charge(0x63) + charge(0x64) + cost(node[1]) + cost(node[2])
            elif node[0] == "push":
                total += 1 + ceil(node[1] / 1024)
            else:
                total += charge(node[1])
        return total

    return len(script) + cost(nodes)


def fee_requirement(shape: dict, token_outputs: int, policy: dict) -> dict:
    """`policy` must already be validated by fee_policy."""
    p, rule = policy["parameters"], policy["rule"]
    linear = linear_cost(shape, p)
    cost = transaction_cost(linear, p)
    byte, burn = indexed_byte_fee(shape["wireBytes"], p), 2 * p["dustLimitAtoms"] * token_outputs
    share = cu_share_atoms(cost, p)
    minimum = max(byte, burn)
    required = minimum if rule == "consensus" else max(minimum, burn + share)
    return {
        "wireBytes": shape["wireBytes"], "linearCostCu": linear, "transactionCostCu": cost,
        "byteFeeAtoms": byte, "tokenOutputBurnAtoms": burn, "cuShareAtoms": share,
        "minimumFeeAtoms": minimum, "requiredFeeAtoms": required,
        "maxFeeAtoms": policy.get("maxFeeAtoms", DEFAULT_MAX_FEE_MULTIPLE * required), "rule": rule,
    }
