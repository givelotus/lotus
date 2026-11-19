"""Fee floors for planned transactions (C14a, C14b, C14c, P05); mirrors src/fees.ts.

Every chain-dependent value comes from an explicit parameter mapping. Integer
values are Python ints; JSON callers pass decimal strings, which `fee_policy`
converts.
"""

from __future__ import annotations
from math import isqrt

from lotus_v2_vm_cost import static_invocation_cu  # noqa: F401  (re-exported)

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
    "byteIndexSubsidy": 1,
    "byteIndexWork": 1,
    "blockSubsidy": 1,
    "parentWork": 1,
    "ema": 0,
}
_NAMES = (
    "wireByteCu", "txKneeShift", "emaMin", "linearShift", "quadShift", "minFeePerKb",
    "dustLimitAtoms", "genesisTail", "genesisWork", "byteIndexSubsidy", "byteIndexWork", "blockSubsidy",
    "parentWork", "ema",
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
    for name in ("genesisTail", "genesisWork", "byteIndexWork", "parentWork", "emaMin", "wireByteCu"):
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


def _radicand(v: int, subsidy: int, work: int, p: dict) -> int:
    return v * v * subsidy * p["genesisWork"] // work // p["genesisTail"]


def byte_fee(size: int, p: dict) -> int:
    return (p["minFeePerKb"] * size + 999) // 1000


def indexed_byte_fee(size: int, p: dict) -> int:
    return _ceil_sqrt(_radicand(byte_fee(size, p), p["byteIndexSubsidy"], p["byteIndexWork"], p))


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
    indexed = _ceil_sqrt(_radicand((cost * m + shift - 1) // shift, p["blockSubsidy"], p["parentWork"], p))
    block = p.get("blockCostCu", 0)
    return 2 * (indexed + concentration(block + cost, p, True) - concentration(block, p, False))


def concentration(cost: int, p: dict, up: bool = False) -> int:
    """P05 Q = max(C^2 >> S_quad, floor(S * e^2 / E_min^2)); `up` rounds up."""
    def div(a: int, b: int) -> int:
        return -(-a // b) if up else a // b
    excess = max(0, cost - p["emaMin"])
    return max(div(cost * cost, 1 << p["quadShift"]), div(p["blockSubsidy"] * excess * excess, p["emaMin"] ** 2))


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
