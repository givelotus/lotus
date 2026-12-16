"""Explicit P01 spend/mint planner; no script or chain-context validation."""

from __future__ import annotations
from dataclasses import dataclass, replace
import json
from typing import Any
from lotus_v2_call_runtime import (
    TARGET,
    check_transaction_wire_size,
    commitment_hasher,
    commitment_profile,
    cs,
    encode_value,
    hx,
    indexed_root,
    instantiate_contract_artifact,
    money_range,
    output_policy_limits,
    selected,
    sized,
    ui,
)
from lotus_v2_fees import fee_policy, fee_requirement, static_invocation_cu


def _seal(value: Any) -> str:
    def convert(obj: Any) -> Any:
        if type(obj) is bytes:
            return {"bytes": obj.hex()}
        raise TypeError(f"unsupported plan value {type(obj).__name__}")

    return json.dumps(value, default=convert, separators=(",", ":"), sort_keys=True)


def encode_asset_output(output: dict, profile: str = 'reset') -> bytes:
    flags = output["flags"]
    if type(flags) is not int or flags not in (0, 1, 2, 3, 4, 5):
        raise ValueError("output flags or policy")
    token, burn, has_state = bool(flags & 1), bool(flags & 2), bool(flags & 4)
    token_id = output.get("tokenId")
    if token:
        if token_id is None or hx(token_id, 32) == bytes(32):
            raise ValueError("token ID required")
    elif token_id is not None:
        raise ValueError("native output has token ID")
    state = b""
    if has_state:
        state_root = output.get("stateRoot")
        if not state_root:
            raise ValueError("state root required")
        state = hx(state_root, 32)
        if state == bytes(32):
            raise ValueError("state root required")
    elif "stateRoot" in output:
        raise ValueError("stateless output has state root")
    branches, paths = output["branches"], output["paths"]
    max_branches, max_paths, max_bytes = output_policy_limits(profile)
    if not 1 <= len(branches) <= max_branches or len(set(branches)) != len(branches):
        raise ValueError("output branch count or duplicate")
    if burn:
        if paths:
            raise ValueError("output path count")
    elif not 1 <= len(paths) <= max_paths:
        raise ValueError("output path count")
    previous = None
    for path in paths:
        if (
            not 1 <= len(path) <= max_branches
            or any(type(v) is not int or v < 0 or v >= len(branches) for v in path)
            or path != sorted(set(path))
        ):
            raise ValueError("invalid output path")
        if previous is not None and previous >= path:
            raise ValueError("output path order")
        previous = path
    wire = (
        bytes([flags])
        + ui(output["value"], 8)
        + (hx(token_id, 32) if token else b"")
        + state
        + cs(len(branches))
        + b"".join(hx(x, 32) for x in branches)
        + cs(len(paths))
        + b"".join(cs(len(path)) + b"".join(cs(v) for v in path) for path in paths)
    )
    if len(wire) > max_bytes:
        raise ValueError("output exceeds the maximum wire size")
    return wire


def _witnesses(item: dict) -> list[dict]:
    if item["kind"] == "mint":
        return [
            {
                "artifact": item["artifact"],
                "methodName": item["methodName"],
                "args": item["args"],
            }
        ]
    return item["witnesses"]


def _method(witness: dict, root: str, kind: str, profile: str) -> dict:
    artifact = witness["artifact"]
    method = selected(artifact, witness["methodName"], allow_mint=True, profile=profile)
    if kind == "mint":
        if artifact.get("kind") != "token" or method.get("invocation") != "mint":
            raise ValueError("wrong artifact or method invocation kind")
    elif artifact.get("kind") == "token" or method.get("invocation") == "mint":
        raise ValueError("wrong artifact or method invocation kind")
    if artifact["policy"]["root"] != root or method["root"] != root:
        raise ValueError("witness branch root mismatch")
    arguments = witness["args"]
    if set(arguments) != {a["name"] for a in method["args"]}:
        raise ValueError("argument names mismatch")
    if len(method["args"]) > 32:
        raise ValueError("candidate call argument cap")
    for arg in method["args"]:
        value = arguments[arg["name"]]
        if arg["type"] == "Signature":
            if value is not None and value not in _MODE_BYTE and value != "ABSTAIN":
                raise ValueError(
                    f"signature slot {arg['name']} must be null, \"FULL\", \"OWN_INPUT_ALL_OUTPUTS\", "
                    '"OWN_INPUT_ONE_OUTPUT" or "ABSTAIN"'
                )
            if kind == "mint" and value in ("OWN_INPUT_ALL_OUTPUTS", "OWN_INPUT_ONE_OUTPUT"):
                raise ValueError(
                    f"signature slot {arg['name']}: modes 01 and 02 are defined only for spend invocations"
                )
        elif isinstance(value, str):
            raise ValueError(f"argument {arg['name']} is a {arg['type']}, not a signing mode")
        else:
            encode_value(arg["type"], value)
    return method


# P01 signing modes for a Signature slot; None means FULL. ABSTAIN leaves the slot
# empty: the plain forms CHECKSIG and CHECKMULTISIG push false for any signature that
# does not verify, and the VERIFY forms fail the script (P03).
_MODE_BYTE = {"FULL": 0, "OWN_INPUT_ALL_OUTPUTS": 1, "OWN_INPUT_ONE_OUTPUT": 2}


def _signing_mode(witness: dict, name: str) -> str:
    value = witness["args"][name]
    return value if isinstance(value, str) else "FULL"


def _core_witness(witness: dict) -> bytes:
    method = next(
        m for m in witness["artifact"]["methods"] if m["name"] == witness["methodName"]
    )
    return (
        sized(hx(method["scriptHex"]))
        + cs(len(method["proof"]))
        + b"".join(hx(x, 32) for x in method["proof"])
    )


def _values(
    item: dict,
    index: int,
    signatures: dict[str, bytes] | None = None,
    projected: bool = False,
) -> list[list[bytes]]:
    values = []
    for j, witness in enumerate(_witnesses(item)):
        method = next(
            m
            for m in witness["artifact"]["methods"]
            if m["name"] == witness["methodName"]
        )
        args = []
        for arg in method["args"]:
            if arg["type"] == "Signature":
                key = f"{index}:{j}:{arg['name']}"
                mode = _signing_mode(witness, arg["name"])
                suffix = b"" if mode in ("FULL", "ABSTAIN") else bytes([_MODE_BYTE[mode]])
                if mode == "ABSTAIN":
                    value = b""
                elif projected:
                    value = bytes(64 + len(suffix))
                elif signatures is None:
                    value = b""
                else:
                    signature = signatures[key]
                    if type(signature) is not bytes or len(signature) != 64:
                        raise ValueError(f"signature {key} must be the 64-byte BIP340 signature")
                    value = signature + suffix
            else:
                value = encode_value(arg["type"], witness["args"][arg["name"]])
            args.append(value)
        values.append(args)
    return values


def _input_bytes(item: dict, values: list[list[bytes]], full: bool) -> bytes:
    witnesses = _witnesses(item)

    def encoded(witness: dict, j: int) -> bytes:
        core = _core_witness(witness)
        if not full:
            return core
        return core + cs(len(values[j])) + b"".join(sized(v) for v in values[j])

    if item["kind"] == "mint":
        return (
            hx(item["artifact"]["policy"]["root"], 32)
            + ui(0, 4)
            + ui(0xFFFFFFFF, 4)
            + b"\x03"
            + encoded(witnesses[0], 0)
        )
    return (
        hx(item["prevTxid"], 32)
        + ui(item["prevIndex"], 4)
        + ui(item["sequence"], 4)
        + b"\x01"
        + cs(item["pathIndex"])
        + cs(len(witnesses))
        + b"".join(encoded(w, j) for j, w in enumerate(witnesses))
    )


def encode_read_input(read: dict) -> bytes:
    """The 41 wire bytes of a read input (flags 05), which are also its core."""
    return hx(read["prevTxid"], 32) + ui(read["prevIndex"], 4) + ui(0xFFFFFFFF, 4) + b"\x05"


def _hash_parts(intent: dict, values: list[list[list[bytes]]], hash_commitment, profile: str) -> dict:
    inputs, outputs = intent["inputs"], [
        encode_asset_output(o, profile) for o in intent["outputs"]
    ]
    reads = [encode_read_input(read) for read in intent.get("reads") or []]
    header = (
        ui(7, 4)
        + ui(intent.get("lock", 0), 8)
        + ui(len(inputs) + len(reads), 2)
        + ui(len(outputs), 2)
    )
    # A read input's core and full encodings are both its 41 bytes; its leaves
    # follow the other inputs' leaves in wire order.
    core = [_input_bytes(item, values[i], False) for i, item in enumerate(inputs)] + reads
    full = [_input_bytes(item, values[i], True) for i, item in enumerate(inputs)] + reads
    wire_parts = [header, *full, *outputs]
    check_transaction_wire_size(wire_parts)
    outputs_root = indexed_root([hash_commitment("output", sized(o)) for o in outputs], hash_commitment)
    chain = hx(intent["chainId"], 32)
    txid = hash_commitment(
        "txid",
        chain
        + header
        + indexed_root([hash_commitment("inputcore", x) for x in core], hash_commitment)
        + outputs_root,
    )
    txhash = hash_commitment(
        "txhash",
        chain
        + header
        + indexed_root([hash_commitment("inputfull", x) for x in full], hash_commitment)
        + outputs_root,
    )
    coins_root = indexed_root(
        [
            hash_commitment(
                "coinentry",
                (
                    b"\x00"
                    if item["kind"] == "mint"
                    else sized(encode_asset_output(item["coin"], profile))
                ),
            )
            for item in inputs
        ],
        hash_commitment,
    )
    return {
        "wire": b"".join(wire_parts),
        "core": core,
        "full": full,
        "outputs": outputs,
        "outputsRoot": outputs_root,
        "txid": txid.hex(),
        "txhash": txhash.hex(),
        "coinsRoot": coins_root,
        # ReadsRoot, committed by signature modes 01 and 02 when the transaction reads.
        "readsRoot": indexed_root([hash_commitment("inputcore", x) for x in reads], hash_commitment)
        if reads else b"",
    }


def _cost_shape(intent: dict, parts: dict, values: list[list[list[bytes]]], policy: dict) -> dict:
    inputs, outputs = intent["inputs"], intent["outputs"]
    # Serialized sizes the field reads push, from the transaction itself (P05).
    def path_sizes(items):
        widths: list[int] = []
        for item in items:
            for slot, path in enumerate(item["paths"]):
                widths.extend([0] * (slot + 1 - len(widths)))
                widths[slot] = max(widths[slot], 1 + len(path))
        return widths
    fields = {
        0xE6: path_sizes(outputs),
        0xE7: [len(b) for b in parts["outputs"]],
    }
    shaped = []
    for i, item in enumerate(inputs):
        witnesses = []
        for j, witness in enumerate(_witnesses(item)):
            method = next(m for m in witness["artifact"]["methods"] if m["name"] == witness["methodName"])
            script = hx(method["scriptHex"])
            sizes = [len(v) for v in values[i][j]] + ([16] if item["kind"] == "mint" else [])
            key = f"{i}:{j}"
            witnesses.append(policy["invocationCu"][key] if key in policy["invocationCu"]
                             else static_invocation_cu(script, sizes, len(inputs), len(outputs), fields))
        shaped.append({"kind": item["kind"], "scriptCosts": witnesses})
    return {
        "wireBytes": len(parts["wire"]),
        "inputs": shaped,
        "outputs": [{"burn": bool(output["flags"] & 2)} for output in outputs],
    }


def _accounting(intent: dict) -> tuple[int, dict[str, int], dict[str, int], int]:
    incoming: dict[str, int] = {}
    outgoing: dict[str, int] = {}
    explicit: dict[str, int] = {}
    native_in = native_out = token_outputs = 0

    def record(table: dict[str, int], token_id: str, value: int) -> None:
        table[token_id] = table.get(token_id, 0) + value

    for item in intent["inputs"]:
        if item["kind"] != "spend":
            continue
        coin = item["coin"]
        if coin["flags"] & 2:
            raise ValueError("burn output cannot be spent")
        if coin["flags"] & 1:
            record(incoming, coin["tokenId"], coin["value"])
        else:
            native_in += coin["value"]
    for output in intent["outputs"]:
        if output["flags"] & 1:
            record(outgoing, output["tokenId"], output["value"])
            token_outputs += 1
            if output["flags"] & 2:
                record(explicit, output["tokenId"], output["value"])
        else:
            native_out += output["value"]
    money_range(native_in, "native input total")
    money_range(native_out, "native output total")
    if native_out > native_in:
        raise ValueError("negative native fee")
    deltas, burns = {}, {}
    for token_id in incoming.keys() | outgoing.keys():
        input_amount, output_amount = incoming.get(token_id, 0), outgoing.get(
            token_id, 0
        )
        money_range(input_amount, f"input total for token {token_id}")
        money_range(output_amount, f"output total for token {token_id}")
        if output_amount > input_amount:
            deltas[token_id] = output_amount - input_amount
        burn = max(0, input_amount - output_amount) + explicit.get(token_id, 0)
        if burn:
            burns[token_id] = burn
    return native_in - native_out, deltas, burns, token_outputs


@dataclass(frozen=True)
class TransactionPlan:
    intent: dict
    seal: str
    unsigned_wire: bytes
    projected_full_bytes: int
    txid: str
    fee_atoms: int
    minimum_fee_atoms: int
    required_fee_atoms: int
    max_fee_atoms: int
    fee_requirement: dict
    token_deltas: dict[str, int]
    token_burns: dict[str, int]
    requests: tuple[dict, ...]
    stages: dict
    change_index: int | None = None


def prepare_transaction_call(intent: dict) -> TransactionPlan:
    """Plan `intent`. With `change` ({output, index?}) the planner computes the fee from
    the final shape and fills the change; change below the dust limit is dropped."""
    if intent.get("change") is None:
        return _prepare_exact(intent)
    rest = {k: v for k, v in intent.items() if k != "change"}
    change = intent["change"]
    output = change.get("output") if isinstance(change, dict) else None
    if not isinstance(output, dict) or output.get("flags") != 0 or output.get("tokenId") is not None:
        raise ValueError("change output must be native and spendable (flags 0)")
    outputs = list(rest["outputs"])
    at = change.get("index", len(outputs))
    if type(at) is not int or not 0 <= at <= len(outputs):
        raise ValueError(f"change index {at} is outside 0..{len(outputs)}")
    remainder = sum(i["coin"]["value"] for i in rest["inputs"] if i["kind"] == "spend" and not i["coin"]["flags"] & 1)
    remainder -= sum(o["value"] for o in outputs if not o["flags"] & 1)

    def placed(value: int) -> dict:
        return {**rest, "outputs": [*outputs[:at], {**output, "value": value}, *outputs[at:]]}

    dust = fee_policy(rest.get("fee"))["parameters"]["dustLimitAtoms"]
    if remainder >= 0:
        need = _prepare_exact(placed(0), at).required_fee_atoms
        if remainder - need >= dust:
            return replace(_prepare_exact(placed(remainder - need)), change_index=at)
    need = _prepare_exact(rest, -1).required_fee_atoms if remainder >= 0 else None
    if need is None or remainder < need:
        raise ValueError(
            f"native inputs leave {remainder} atoms after the outputs, but the fee needs {need if need is not None else 'more'} atoms"
        )
    return _prepare_exact(rest)


def _prepare_exact(intent: dict, probe: int | None = None) -> TransactionPlan:
    if intent.get("profile") != TARGET:
        raise ValueError("unsupported profile")
    profile = commitment_profile(intent)
    hash_commitment = commitment_hasher(profile)
    hx(intent["chainId"], 32)
    lock = intent.get("lock", 0)
    ui(lock, 8)
    if lock & 255 > 2 or (lock & 255 == 0 and lock != 0):
        raise ValueError("invalid P01 lock")
    policy = fee_policy(intent.get("fee"))
    dust = policy["parameters"]["dustLimitAtoms"]
    inputs, outputs = intent["inputs"], intent["outputs"]
    reads = intent.get("reads") or []
    if not isinstance(reads, list):
        raise ValueError("reads must be a list")
    if not 1 <= len(inputs) or len(inputs) + len(reads) > 256 or len(outputs) > 256:
        raise ValueError("input/output count exceeds the C06 cap of 256")
    for j, output in enumerate(outputs):
        encode_asset_output(output, profile)
        # C14c: a spendable native output holds at least the dust limit.
        if output["flags"] & 3 == 0 and output["value"] < dust and j != probe:
            raise ValueError(
                f"native output {j} holds {output['value']} atoms, below the dust limit of {dust} (C14c)"
            )
    for j, output in enumerate(outputs):
        money_range(output["value"], f"output {j} value")
    for i, item in enumerate(inputs):
        if item["kind"] == "spend":
            money_range(item["coin"]["value"], f"input {i} coin value")
    seen, mint_ids, spends = set(), [], 0
    for item in inputs:
        kind = item["kind"]
        if kind == "mint":
            token_id = item["artifact"]["policy"]["root"]
            if hx(token_id, 32) == bytes(32):
                raise ValueError("zero mint token ID")
            _method(_witnesses(item)[0], token_id, "mint", profile)
            key = token_id, 0
            mint_ids.append(token_id)
        elif kind == "spend":
            spends += 1
            hx(item["prevTxid"], 32)
            ui(item["prevIndex"], 4)
            ui(item["sequence"], 4)
            if item["sequence"] != 0xFFFFFFFF and item["sequence"] & ~0x40FFFF:
                raise ValueError("invalid P01 sequence")
            key = item["prevTxid"], item["prevIndex"]
            coin = item["coin"]
            encode_asset_output(coin, profile)
            if coin["flags"] & 2:
                raise ValueError("burn output cannot be spent")
            path_index = item["pathIndex"]
            if (
                type(path_index) is not int
                or path_index < 0
                or path_index >= len(coin["paths"])
            ):
                raise ValueError("invalid path index")
            path = coin["paths"][path_index]
            if len(item["witnesses"]) != len(path):
                raise ValueError("required witness count")
            for j, witness in enumerate(item["witnesses"]):
                _method(witness, coin["branches"][path[j]], "spend", profile)
        else:
            raise ValueError("unsupported input kind")
        if key in seen:
            raise ValueError("duplicate input outpoint")
        seen.add(key)
    if not spends:
        raise ValueError("ordinary transaction needs consuming input")
    # An outpoint appears once across all inputs and reads.
    for read in reads:
        hx(read["prevTxid"], 32)
        ui(read["prevIndex"], 4)
        key = read["prevTxid"], read["prevIndex"]
        if key in seen:
            raise ValueError("duplicate input outpoint")
        seen.add(key)
    fee, deltas, burns, token_outputs = _accounting(intent)
    if sorted(mint_ids) != sorted(deltas):
        raise ValueError("mint inputs do not match positive token deltas")
    empty = [_values(item, i) for i, item in enumerate(inputs)]
    projected = [_values(item, i, projected=True) for i, item in enumerate(inputs)]
    initial = _hash_parts(intent, empty, hash_commitment, profile)
    predicted = _hash_parts(intent, projected, hash_commitment, profile)
    need = fee_requirement(_cost_shape(intent, predicted, projected, policy), token_outputs, policy)
    if probe is None and fee < need["requiredFeeAtoms"]:
        raise ValueError(
            f"native fee {fee} is below the required {need['requiredFeeAtoms']} atoms "
            f"({need['transactionCostCu']} cost units, token-output burn {need['tokenOutputBurnAtoms']})"
        )
    if probe is None and fee > need["maxFeeAtoms"]:
        raise ValueError(
            f"native fee {fee} exceeds the ceiling of {need['maxFeeAtoms']} atoms; "
            "check the change output, or set fee.maxFeeAtoms to pay more"
        )
    requests = []
    for i, item in enumerate(inputs):
        for j, witness in enumerate(_witnesses(item)):
            method = next(
                m
                for m in witness["artifact"]["methods"]
                if m["name"] == witness["methodName"]
            )
            if item["kind"] == "mint":
                token_id = item["artifact"]["policy"]["root"]
                selector = (
                    b"\x03"
                    + hx(token_id, 32)
                    + ui(deltas[token_id], 16)
                    + hx(method["leaf"], 32)
                )
                invocation = {"tokenId": token_id, "positiveDelta": deltas[token_id]}
            else:
                branch_index = item["coin"]["paths"][item["pathIndex"]][j]
                selector = (
                    b"\x01" + ui(i, 4) + ui(branch_index, 4) + hx(method["leaf"], 32)
                )
                invocation = {"branchIndex": branch_index}
            def message(mode: int) -> str:
                chain = hx(intent["chainId"], 32)
                if mode == 0:
                    return hash_commitment("sighash", chain + b"\x00" + hx(initial["txid"], 32)
                                  + initial["coinsRoot"] + selector).hex()
                if mode == 2 and i >= len(initial["outputs"]):
                    raise ValueError(f"input {i} signs mode 02 but the transaction has no output {i}")
                # OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(CoinOutput(coin_i))).
                own = hash_commitment("owninput", initial["core"][i] + sized(encode_asset_output(item["coin"], profile)))
                outs = initial["outputsRoot"] if mode == 1 else hash_commitment("output", sized(initial["outputs"][i]))
                # With read inputs, ReadsRoot follows the output commitment.
                return hash_commitment("sighash", chain + bytes([mode]) + ui(7, 4) + ui(intent.get("lock", 0), 8)
                              + own + outs + initial["readsRoot"] + selector).hex()

            for arg in method["args"]:
                chosen = _signing_mode(witness, arg["name"]) if arg["type"] == "Signature" else None
                if chosen is not None and chosen != "ABSTAIN":
                    requests.append(
                        {
                            "key": f"{i}:{j}:{arg['name']}",
                            "argument": arg["name"],
                            "mode": _MODE_BYTE[chosen],
                            "signingMode": chosen,
                            "digest": message(_MODE_BYTE[chosen]),
                            "inputIndex": i,
                            "witnessIndex": j,
                            "leaf": method["leaf"],
                            "feeAtoms": fee,
                            **invocation,
                        }
                    )
    stages = {
        "framing": "passed",
        "proof": "passed",
        "accounting": "passed",
        "signature": "unavailable",
        "invocation": "unavailable",
        "contextual": "unavailable",
        "block": "unavailable",
    }
    return TransactionPlan(
        intent,
        _seal(intent),
        initial["wire"],
        len(predicted["wire"]),
        initial["txid"],
        fee,
        need["minimumFeeAtoms"],
        need["requiredFeeAtoms"],
        need["maxFeeAtoms"],
        need,
        deltas,
        burns,
        tuple(requests),
        stages,
    )


def finalize_transaction_call(
    plan: TransactionPlan, signatures: dict[str, bytes]
) -> dict:
    if _seal(plan.intent) != plan.seal:
        raise ValueError("stale transaction plan")
    fresh = prepare_transaction_call(plan.intent)
    if (
        fresh.txid != plan.txid
        or fresh.unsigned_wire != plan.unsigned_wire
        or fresh.projected_full_bytes != plan.projected_full_bytes
        or fresh.fee_atoms != plan.fee_atoms
        or fresh.minimum_fee_atoms != plan.minimum_fee_atoms
        or fresh.required_fee_atoms != plan.required_fee_atoms
        or fresh.max_fee_atoms != plan.max_fee_atoms
        or fresh.token_deltas != plan.token_deltas
        or fresh.token_burns != plan.token_burns
        or fresh.requests != plan.requests
    ):
        raise ValueError("stale transaction plan")
    if set(signatures) != {r["key"] for r in fresh.requests}:
        raise ValueError("signature slots mismatch")
    values = [
        _values(item, i, signatures) for i, item in enumerate(plan.intent["inputs"])
    ]
    profile = commitment_profile(plan.intent)
    result = _hash_parts(plan.intent, values, commitment_hasher(profile), profile)
    if len(result["wire"]) != plan.projected_full_bytes:
        raise ValueError("projected wire length mismatch")
    return {
        "wire": result["wire"],
        "txid": result["txid"],
        "txhash": result["txhash"],
        "stages": fresh.stages,
    }


# ---------------------------------------------------------------------------
# Intents for one contract call among other inputs (used by generated bindings).


def _placed(inputs: list, item: dict, index) -> list:
    if type(index) is not int or not 0 <= index <= len(inputs):
        raise ValueError(f"inputIndex {index} is outside 0..{len(inputs)}")
    return [*inputs[:index], item, *inputs[index:]]


def _framed(artifact: dict, context: dict, inputs: list) -> dict:
    intent = {
        "profile": artifact["target"],
        "chainId": context["chainId"],
        "fee": context.get("fee"),
        "inputs": inputs,
        "outputs": list(context["outputs"]),
    }
    if "commitmentProfile" in context:
        intent["commitmentProfile"] = commitment_profile(context)
    if context.get("lock") is not None:
        intent["lock"] = context["lock"]
    if context.get("change") is not None:
        intent["change"] = context["change"]
    return intent


def contract_spend_intent(artifact: dict, method_name: str, context: dict, args: dict) -> dict:
    """Context: chainId, prevTxid, prevIndex, sequence?, coin, pathIndex?, companions?,
    otherInputs?, inputIndex?, outputs, lock?, fee."""
    path_index = context.get("pathIndex", 0)
    paths = context["coin"]["paths"]
    if type(path_index) is not int or not 0 <= path_index < len(paths):
        raise ValueError(f"coin has no path {path_index}")
    companions = list(context.get("companions", []))
    own, witnesses = False, []
    for branch in paths[path_index]:
        if not own and context["coin"]["branches"][branch] == artifact["policy"]["root"]:
            own = True
            witnesses.append({"artifact": artifact, "methodName": method_name, "args": args})
        elif companions:
            witnesses.append(companions.pop(0))
        else:
            raise ValueError(f"coin path {path_index} needs a witness for branch {branch}; pass it in companions")
    if not own:
        raise ValueError(f"coin path {path_index} does not require contract {artifact['contract']}")
    if companions:
        raise ValueError(f"{len(companions)} unused companion witness(es)")
    item = {
        "kind": "spend",
        "prevTxid": context["prevTxid"],
        "prevIndex": context["prevIndex"],
        "sequence": context.get("sequence", 0xFFFFFFFF),
        "coin": context["coin"],
        "pathIndex": path_index,
        "witnesses": witnesses,
    }
    others = list(context.get("otherInputs", []))
    intent = _framed(artifact, context, _placed(others, item, context.get("inputIndex", 0)))
    if context.get("reads"):
        intent["reads"] = list(context["reads"])
    return intent


def contract_mint_intent(artifact: dict, method_name: str, context: dict, args: dict) -> dict:
    """Context: chainId, inputs, inputIndex?, outputs, lock?, fee."""
    others = list(context.get("inputs", []))
    item = {"kind": "mint", "artifact": artifact, "methodName": method_name, "args": args}
    return _framed(artifact, context, _placed(others, item, context.get("inputIndex", len(others))))


def plan_invokes(plan: TransactionPlan, artifact: dict, method_name: str) -> bool:
    if commitment_profile(plan.intent) != commitment_profile(artifact):
        return False
    root = artifact["policy"]["root"]
    for item in plan.intent["inputs"]:
        for witness in _witnesses(item):
            if witness["artifact"]["policy"]["root"] == root and witness["methodName"] == method_name:
                return True
    return False
