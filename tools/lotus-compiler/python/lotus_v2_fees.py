"""Price a planned transaction at the rates published for one chain tip."""

from lotus_v2_vm_cost import static_invocation_cu  # noqa: F401  (re-exported)

# Wire bytes of one read input (input kind 05). A read pays for itself by these
# bytes and nothing else: no script charge, and no dust discount. The shape's
# wireBytes includes them; its inputs list only the consuming inputs.
READ_INPUT_WIRE_BYTES = 41


def _int(value, name: str) -> int:
    if isinstance(value, str) and value.isdigit():
        value = int(value)
    if type(value) is not int or value < 0:
        raise ValueError(f"fee parameter {name} must be a nonnegative integer")
    return value


def fee_policy(policy: dict) -> dict:
    if not isinstance(policy, dict) or not isinstance(policy.get("parameters"), dict):
        raise ValueError("fee policy required: { parameters, maxFeeAtoms?, invocationCu? }")
    p = {name: _int(policy["parameters"].get(name), name)
         for name in ("relayAtomsPerKcu", "floorAtomsPerKcu", "dustLimitAtoms")}
    for name, value in p.items():
        if value == 0:
            raise ValueError(f"fee parameter {name} must be positive")
    result = {"parameters": p, "invocationCu": {}}
    for key, value in (policy.get("invocationCu") or {}).items():
        a, _, b = str(key).partition(":")
        if not (a.isdigit() and b.isdigit() and str(int(a)) == a and str(int(b)) == b):
            raise ValueError(f"invocationCu key {key} is not input:witness")
        result["invocationCu"][key] = _int(value, f"invocationCu[{key}]")
    if policy.get("maxFeeAtoms") is not None:
        result["maxFeeAtoms"] = _int(policy["maxFeeAtoms"], "maxFeeAtoms")
    return result


def fee_requirement(shape: dict, token_outputs: int, policy: dict) -> dict:
    p = policy["parameters"]
    cost = 2 * shape["wireBytes"] + sum(charge for item in shape["inputs"]
                                        for charge in item["scriptCosts"])
    if cost >= 1 << 64:
        raise ValueError("transaction cost exceeds u64")
    spent = sum(item["kind"] != "mint" for item in shape["inputs"])
    created = sum(not output["burn"] for output in shape["outputs"])
    dust = p["dustLimitAtoms"]
    burn = 2 * dust * token_outputs
    relay = (cost * p["relayAtomsPerKcu"] + 999) // 1000
    floor = (cost * p["floorAtomsPerKcu"] + 999) // 1000
    after_discount = max(floor, relay - dust * max(0, spent - created))
    minimum = burn + after_discount
    return {
        "wireBytes": shape["wireBytes"], "transactionCostCu": cost,
        "tokenOutputBurnAtoms": burn, "costFeeAtoms": relay, "floorFeeAtoms": floor,
        "removalDiscountAtoms": relay - after_discount, "minimumFeeAtoms": minimum,
        "requiredFeeAtoms": minimum + 2 * ((dust + 99) // 100) * token_outputs,
        "maxFeeAtoms": policy.get("maxFeeAtoms", 100 * minimum),
    }
