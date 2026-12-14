"""Offline one-input Lotus V2 contract calls for artifact schema 2.

This module frames P01 bytes and hashes P02 proofs; it does not execute scripts,
verify generic signature arguments, or perform contextual validation.
"""
from __future__ import annotations
from dataclasses import dataclass
from typing import Any
import re
from blake3 import blake3

TARGET = 'P01-P02-P03-candidate-2026-10-14'


def hx(value: str, length: int | None = None) -> bytes:
    if not isinstance(value, str) or len(value) % 2 or value.lower() != value or any(c not in '0123456789abcdef' for c in value):
        raise ValueError('expected lowercase hex')
    result = bytes.fromhex(value)
    if length is not None and len(result) != length:
        raise ValueError('hex width')
    return result


def ui(value: int, width: int) -> bytes:
    if type(value) is not int or value < 0 or value >= 1 << (8 * width):
        raise ValueError(f'u{width * 8} range')
    return value.to_bytes(width, 'little')


def cs(n: int) -> bytes:
    if type(n) is not int or n < 0 or n > 0xffffffffffffffff:
        raise ValueError('CompactSize range')
    if n < 253: return bytes([n])
    if n <= 0xffff: return b'\xfd' + ui(n, 2)
    if n <= 0xffffffff: return b'\xfe' + ui(n, 4)
    return b'\xff' + ui(n, 8)


def sized(value: bytes) -> bytes:
    return cs(len(value)) + value


def commitment_profile(record: dict) -> str:
    value = record.get('commitmentProfile', 'commissioned')
    if value not in ('commissioned', 'reset'):
        raise ValueError('unsupported commitment profile')
    return value


def commitment_hasher(profile: str):
    if profile == 'commissioned':
        prefix = 'Lotus/v2/'
    elif profile == 'reset':
        prefix = 'Lotus/'
    else:
        raise ValueError('unsupported commitment profile')

    def hash_commitment(name: str, payload: bytes) -> bytes:
        return blake3(f'{prefix}{name}\0'.encode() + payload).digest()

    return hash_commitment


tagged = commitment_hasher('commissioned')


def node(a: bytes, b: bytes, hash_commitment=tagged) -> bytes:
    low, high = sorted((a, b), key=lambda h: int.from_bytes(h, 'little'))
    return hash_commitment('branch', b'\x01' + low + high)


def method_root(script_hex: str, proof: list[str], hash_commitment=tagged) -> str:
    if len(proof) > 64: raise ValueError('proof depth')
    result = hash_commitment('branch', b'\x00' + sized(hx(script_hex)))
    for sibling in proof: result = node(result, hx(sibling, 32), hash_commitment)
    return result.hex()


def encode_value(kind: str, value: Any) -> bytes:
    if kind == 'Signature':
        if type(value) is not bytes or len(value) != 64: raise ValueError('FULL signature must be 64 bytes')
        return value
    if kind in ('Int', 'Amount'):
        if type(value) is not int or not -(1 << 127) <= value < (1 << 127): raise ValueError('int128 range')
        return value.to_bytes(16, 'little', signed=True)
    if kind == 'Bool':
        if type(value) is not bool: raise ValueError('Bool required')
        return ui(int(value), 16)
    if type(value) is not bytes: raise ValueError('byte value required')
    if kind in ('PublicKey', 'Bytes32', 'TokenId', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'MethodLeafHash', 'ContractRootHash'): expected, bound = 32, None
    elif kind.startswith('Bytes(') and kind.endswith(')') and kind[6:-1].isdigit(): expected, bound = None, int(kind[6:-1])
    elif kind == 'Bytes': expected, bound = None, None
    else: raise ValueError('unsupported argument type')
    if expected is not None and len(value) != expected: raise ValueError(f'{kind} length')
    if bound is not None and len(value) > bound: raise ValueError(f'{kind} length')
    if len(value) > 8192: raise ValueError('argument too large')
    return value


def valid_type(kind: str) -> bool:
    if kind in ('PublicKey', 'Signature', 'Bytes32', 'TokenId', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'Int', 'Amount', 'Bool', 'MethodLeafHash', 'ContractRootHash'):
        return True
    match = re.fullmatch(r'Bytes\(([1-9][0-9]*)\)', kind)
    return match is not None and int(match.group(1)) <= 8192


MAX_MONEY = 1 << 62
MAX_TRANSACTION_BYTES = 33_554_432


def check_transaction_wire_size(parts: list[bytes]) -> None:
    if sum(map(len, parts)) > MAX_TRANSACTION_BYTES:
        raise ValueError('transaction exceeds the maximum wire size')


def money_range(value: int, what: str) -> None:
    """C16a: every amount, native or token, is in 0..MAX_MONEY = 2^62."""
    if type(value) is not int or not 0 <= value <= MAX_MONEY:
        raise ValueError(f"{what} {value} is outside MoneyRange 0..2^62 (C16a)")


def output_policy_limits(profile: str) -> tuple[int, int, float]:
    if profile == 'reset':
        return 4, 6, 227
    if profile == 'commissioned':
        return 16, 16, float('inf')
    raise ValueError('unsupported commitment profile')


def encode_output(output: dict, profile: str = 'commissioned') -> bytes:
    flags = output.get('flags', 0)
    if flags != 0: raise ValueError('only native spendable output supported')
    branches, paths = output['branches'], output['paths']
    max_branches, max_paths, max_bytes = output_policy_limits(profile)
    if not 1 <= len(branches) <= max_branches or not 1 <= len(paths) <= max_paths: raise ValueError('output branch/path count')
    if len(set(branches)) != len(branches): raise ValueError('duplicate branches')
    previous = None
    encoded_paths = []
    for path in paths:
        if not 1 <= len(path) <= max_branches or any(type(x) is not int or x < 0 or x >= len(branches) for x in path) or path != sorted(set(path)):
            raise ValueError('invalid path')
        if previous is not None and not previous < path: raise ValueError('path order')
        previous = path
        encoded_paths.append(cs(len(path)) + b''.join(cs(x) for x in path))
    wire = b'\x00' + ui(output['value'], 8) + cs(len(branches)) + b''.join(hx(x, 32) for x in branches) + cs(len(paths)) + b''.join(encoded_paths)
    if len(wire) > max_bytes: raise ValueError('output exceeds the maximum wire size')
    return wire


def indexed_root(leaves: list[bytes], hash_commitment=tagged) -> bytes:
    if not leaves: return hash_commitment('merkleidx', b'\x02')
    nodes, level = leaves, 0
    while len(nodes) > 1:
        if len(nodes) % 2: nodes = nodes + [bytes(32)]
        nodes = [hash_commitment('merkleidx', b'\x01' + ui(level, 2) + nodes[i] + nodes[i+1]) for i in range(0, len(nodes), 2)]
        level += 1
    return nodes[0]


def selected(artifact: dict, method_name: str, *, allow_mint: bool = False, profile: str = 'commissioned') -> dict:
    if commitment_profile(artifact) != profile:
        raise ValueError('artifact commitment profile does not match call context')
    if 'commitmentProfile' in artifact and profile != 'reset':
        raise ValueError('invalid artifact commitment profile')
    if profile == 'reset':
        source = artifact.get('source')
        if not isinstance(source, dict) or not isinstance(source.get('text'), str) or artifact.get('build') or artifact.get('links'):
            raise ValueError('reset commitments require a single-file artifact')
    hash_commitment = commitment_hasher(profile)
    if artifact.get('schema') != 'lotus/contract-artifact/2' or artifact.get('target') != TARGET: raise ValueError('unsupported artifact')
    if artifact.get('kind', 'contract') not in ('contract', 'token'): raise ValueError('unsupported artifact kind')
    policy = artifact['policy']
    if policy.get('treeRecipe') != 'sorted-leaves-largest-power-split-v1' or policy['branches'] != [policy['root']] or policy['paths'] != [[0]]:
        raise ValueError('unsupported policy')
    hx(policy['root'], 32)
    declared, bound = artifact['constructor'], artifact['bindings']
    if len(declared) != len(bound) or len({x['name'] for x in declared}) != len(declared): raise ValueError('constructor/binding mismatch')
    for dec, val in zip(declared, bound):
        if not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', dec['name']) or not valid_type(dec['type']) or dec['name'] != val['name'] or dec['type'] != val['type']:
            raise ValueError('constructor/binding mismatch')
        kind, value = val['type'], val['value']
        if kind == 'Bool':
            if type(value) is not bool: raise ValueError('noncanonical Bool binding')
        elif kind in ('Int', 'Amount'):
            if type(value) is not str or not re.fullmatch(r'0|-[1-9][0-9]*|[1-9][0-9]*', value): raise ValueError('noncanonical Int binding')
            encode_value(kind, int(value))
        elif kind == 'Signature':
            raw = hx(value)
            if len(raw) != 64 and not (len(raw) == 65 and raw[-1] in (1, 2)): raise ValueError('noncanonical Signature binding')
        else:
            encode_value(kind, hx(value))
            if kind == 'PublicKey':
                x = int.from_bytes(hx(value), 'big')
                p = (1 << 256) - (1 << 32) - 977
                if x >= p or pow((x * x * x + 7) % p, (p - 1) // 2, p) != 1:
                    raise ValueError('PublicKey is not a BIP340 x-only curve point')
    methods = artifact['methods']
    if not 1 <= len(methods) <= 16 or len({m['name'] for m in methods}) != len(methods): raise ValueError('invalid methods')
    leaves = []
    for entry in methods:
        if not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', entry['name']) or entry.get('invocation', 'spend') not in ('spend', 'mint') or len({x['name'] for x in entry['args']}) != len(entry['args']) or any(not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', x['name']) or not valid_type(x['type']) for x in entry['args']):
            raise ValueError('invalid method arguments')
        if artifact.get('kind') == 'token':
            amount_param = entry.get('mintAmountParam')
            if entry.get('invocation') != 'mint' or not isinstance(amount_param, str) or not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', amount_param) or amount_param in {x['name'] for x in entry['args']}:
                raise ValueError('invalid mint amount metadata')
        elif entry.get('invocation') == 'mint' or 'mintAmountParam' in entry:
            raise ValueError('mint metadata on spend artifact')
        script = hx(entry['scriptHex'])
        if not 1 <= len(script) <= 8192: raise ValueError('script width')
        leaf = hash_commitment('branch', b'\x00' + sized(script))
        if entry['leaf'] != leaf.hex() or method_root(entry['scriptHex'], entry['proof'], hash_commitment) != entry['root'] or entry['root'] != policy['root']:
            raise ValueError('method proof or root mismatch')
        leaves.append((entry['name'], leaf))
    root, _ = _build_method_tree(leaves, hash_commitment)
    if root.hex() != policy['root']: raise ValueError('method tree recipe mismatch')
    method = next((m for m in methods if m['name'] == method_name), None)
    if method is None: raise ValueError('unknown method')
    if not allow_mint and (artifact.get('kind') == 'token' or method.get('invocation') == 'mint'):
        raise ValueError('mint artifact requires transaction runtime')
    return method


def core(context: dict, method: dict) -> bytes:
    return hx(context['prevTxid'], 32) + ui(context['prevIndex'], 4) + ui(context['sequence'], 4) + b'\x01' + cs(0) + cs(1) + sized(hx(method['scriptHex'])) + cs(len(method['proof'])) + b''.join(hx(x, 32) for x in method['proof'])


def encoded_args(method: dict, arguments: dict, signatures: dict | None = None) -> list[bytes]:
    if set(arguments) != {x['name'] for x in method['args']}: raise ValueError('argument names mismatch')
    result = []
    for arg in method['args']:
        name, kind = arg['name'], arg['type']
        if kind == 'Signature':
            if arguments[name] is not None: raise ValueError('Signature argument must be an empty signing slot')
            result.append(encode_value(kind, signatures[name]) if signatures is not None else b'')
        else: result.append(encode_value(kind, arguments[name]))
    return result


def hashes(context: dict, method: dict, values: list[bytes]) -> dict:
    profile = commitment_profile(context)
    hash_commitment = commitment_hasher(profile)
    header = ui(7, 4) + ui(context.get('lock', 0), 8) + ui(1, 2) + ui(len(context['outputs']), 2)
    input_core = core(context, method)
    input_full = input_core + cs(len(values)) + b''.join(sized(x) for x in values)
    outputs = [encode_output(x, profile) for x in context['outputs']]
    wire_parts = [header, input_full, *outputs]
    check_transaction_wire_size(wire_parts)
    out_root = indexed_root([hash_commitment('output', sized(x)) for x in outputs], hash_commitment)
    chain = hx(context['chainId'], 32)
    txid = hash_commitment('txid', chain + header + indexed_root([hash_commitment('inputcore', input_core)], hash_commitment) + out_root)
    txhash = hash_commitment('txhash', chain + header + indexed_root([hash_commitment('inputfull', input_full)], hash_commitment) + out_root)
    coin_root = indexed_root([hash_commitment('coinentry', sized(encode_output(context['coin'], profile)))], hash_commitment)
    selector = b'\x01' + ui(0, 4) + ui(0, 4) + hx(method['leaf'], 32)
    message = hash_commitment('sighash', chain + b'\x00' + txid + coin_root + selector)
    return {'wire': b''.join(wire_parts), 'txid': txid.hex(), 'txhash': txhash.hex(), 'message': message.hex()}


@dataclass(frozen=True)
class CallPlan:
    artifact: dict
    method_name: str
    context: dict
    arguments: dict
    unsigned_wire: bytes
    txid: str
    requests: tuple[dict, ...]


def prepare_call(artifact: dict, method_name: str, context: dict, arguments: dict) -> CallPlan:
    method = selected(artifact, method_name, profile=commitment_profile(context))
    if context.get('profile') != TARGET: raise ValueError('unsupported profile')
    hx(context['chainId'], 32); hx(context['prevTxid'], 32); ui(context['prevIndex'], 4); ui(context['sequence'], 4)
    lock = context.get('lock', 0)
    ui(lock, 8)
    if lock & 255 > 2 or (lock & 255 == 0 and lock != 0): raise ValueError('invalid P01 lock encoding')
    if context['sequence'] != 0xffffffff and context['sequence'] & ~0x40ffff: raise ValueError('invalid P01 sequence bits')
    if context['coin']['paths'] != [[0]] or context['coin']['branches'] != [artifact['policy']['root']]: raise ValueError('resolved coin policy mismatch')
    money_range(context['coin']['value'], 'coin value')
    for j, output in enumerate(context['outputs']):
        money_range(output['value'], f'output {j} value')
    values = encoded_args(method, arguments)
    fee = context['coin']['value'] - sum(x['value'] for x in context['outputs'])
    if fee < 0: raise ValueError('negative fee')
    result = hashes(context, method, values)
    requests = tuple({'argument': x['name'], 'mode': 0, 'digest': result['message'], 'chainId': context['chainId'],
                      'txid': result['txid'], 'inputIndex': 0, 'branchIndex': 0, 'leaf': method['leaf'], 'feeAtoms': fee}
                     for x in method['args'] if x['type'] == 'Signature')
    return CallPlan(artifact, method_name, context, arguments, result['wire'], result['txid'], requests)


def finalize_call(plan: CallPlan, signatures: dict[str, bytes]) -> dict:
    fresh = prepare_call(plan.artifact, plan.method_name, plan.context, plan.arguments)
    if fresh.txid != plan.txid or fresh.unsigned_wire != plan.unsigned_wire or fresh.requests != plan.requests: raise ValueError('stale signing plan')
    if set(signatures) != {x['argument'] for x in fresh.requests}: raise ValueError('signature slots mismatch')
    method = selected(plan.artifact, plan.method_name, profile=commitment_profile(plan.context))
    result = hashes(plan.context, method, encoded_args(method, plan.arguments, signatures))
    return {'wire': result['wire'], 'txid': result['txid'], 'txhash': result['txhash'],
            'stages': {'assembly': 'passed', 'framing': 'passed', 'signature': 'unavailable', 'invocation': 'unavailable', 'contextual': 'unavailable', 'block': 'unavailable'}}


def _encode_binding_literal(kind: str, value: Any) -> tuple[bytes, str | bool]:
    if kind in ('Int', 'Amount'):
        if type(value) is int:
            n = value
            canonical = str(n)
        elif isinstance(value, str) and re.fullmatch(r'0|-[1-9][0-9]*|[1-9][0-9]*', value):
            n = int(value)
            canonical = str(n)
        else:
            raise ValueError('Int binding requires canonical decimal string or int')
        return encode_value(kind, n), canonical
    if kind == 'Bool':
        if type(value) is not bool:
            raise ValueError('Bool binding requires boolean')
        return encode_value(kind, value), value
    if not isinstance(value, str):
        raise ValueError(f'{kind} binding requires lowercase hex')
    raw = hx(value)
    if kind == 'Signature':
        if len(raw) != 64:
            raise ValueError('Signature binding width')
        return raw, value
    encode_value(kind, raw)
    if kind == 'PublicKey':
        x = int.from_bytes(raw, 'big')
        p = (1 << 256) - (1 << 32) - 977
        if x >= p or pow((x * x * x + 7) % p, (p - 1) // 2, p) != 1:
            raise ValueError('PublicKey is not a BIP340 x-only curve point')
    return raw, value


def _encode_push(data: bytes) -> tuple[bytes, str]:
    if len(data) > 8192:
        raise ValueError('MAX_ELEMENT_BYTES exceeded')
    if 0 < len(data) <= 75:
        return bytes([len(data)]) + data, f'PUSH_{len(data)}'
    return b'\x4c' + sized(data), 'PUSHDATA'


def _build_method_tree(items: list[tuple[str, bytes]], hash_commitment) -> tuple[bytes, dict[str, list[bytes]]]:
    if not items:
        raise ValueError('empty method tree')
    ordered = sorted(items, key=lambda pair: int.from_bytes(pair[1], 'little'))
    for i in range(1, len(ordered)):
        if ordered[i - 1][1] == ordered[i][1]:
            raise ValueError('duplicate method leaf')

    def build(subset: list[tuple[str, bytes]]) -> tuple[bytes, dict[str, list[bytes]]]:
        if len(subset) == 1:
            return subset[0][1], {subset[0][0]: []}
        k = 1
        while k * 2 < len(subset):
            k *= 2
        left_root, left_proofs = build(subset[:k])
        right_root, right_proofs = build(subset[k:])
        proofs: dict[str, list[bytes]] = {}
        for name, proof in left_proofs.items():
            proofs[name] = proof + [right_root]
        for name, proof in right_proofs.items():
            proofs[name] = proof + [left_root]
        return node(left_root, right_root, hash_commitment), proofs

    return build(ordered)


def instantiate_contract_artifact(template: dict, bindings: dict[str, Any]) -> dict:
    """Bind a template on-device and preserve the profile of its verified method tree."""
    if not isinstance(template, dict) or template.get('schema') != 'lotus/contract-artifact/2' or template.get('target') != TARGET:
        raise ValueError('unsupported artifact template')
    profile = commitment_profile(template)
    hash_commitment = commitment_hasher(profile)
    methods = template['methods']
    if not isinstance(methods, list) or not 1 <= len(methods) <= 16:
        raise ValueError('invalid template methods')
    selected(template, methods[0]['name'], allow_mint=True, profile=profile)
    if not isinstance(bindings, dict):
        raise ValueError('constructor bindings must be a dict')
    contract = template['contract']
    declared = template['constructor']
    ctor_types: dict[str, str] = {}
    encoded_bindings: dict[str, tuple[bytes, str, str | bool]] = {}
    next_bindings: list[dict[str, Any]] = []
    for param in declared:
        name, kind = param['name'], param['type']
        if name in ctor_types:
            raise ValueError(f'duplicate constructor parameter {name}')
        ctor_types[name] = kind
        if name not in bindings:
            raise ValueError(f'missing constructor binding {contract}.{name}')
        raw, canonical = _encode_binding_literal(kind, bindings[name])
        encoded_bindings[name] = (raw, kind, canonical)
        next_bindings.append({'name': name, 'type': kind, 'value': canonical})
    for key in bindings:
        if key not in ctor_types:
            raise ValueError(f'unexpected constructor binding {contract}.{key}')

    original_pushes = {}
    for binding in template['bindings']:
        original, _ = _encode_binding_literal(binding['type'], binding['value'])
        original_pushes[binding['name']], _ = _encode_push(original)

    patched_methods: list[tuple[dict, bytes]] = []
    for method in methods:
        slots = method.get('templateSlots')
        if not isinstance(slots, list):
            raise ValueError(f"method {method['name']} has no templateSlots")
        old_script = hx(method['scriptHex'])
        chunks: list[bytes] = []
        next_slots: list[dict] = []
        slot_shifts: list[tuple[int, int, int, int, int, str]] = []
        cursor = 0
        delta = 0
        for slot in slots:
            s_start, s_end = slot['byteStart'], slot['byteEnd']
            if type(s_start) is not int or type(s_end) is not int or s_start < cursor or s_end <= s_start or s_end > len(old_script):
                raise ValueError(f"invalid template slot range in method {method['name']}")
            bound = encoded_bindings.get(slot['name'])
            if bound is None or bound[1] != slot['type']:
                raise ValueError(f"template slot {slot['name']} ({slot['type']}) does not match constructor declaration")
            if old_script[s_start:s_end] != original_pushes[slot['name']]:
                raise ValueError(f"template slot does not match the committed push in method {method['name']}")
            if s_start > cursor:
                chunks.append(old_script[cursor:s_start])
            push_wire, push_op = _encode_push(bound[0])
            new_start = s_start + delta
            new_end = new_start + len(push_wire)
            slot_delta = len(push_wire) - (s_end - s_start)
            chunks.append(push_wire)
            next_slots.append({'name': slot['name'], 'type': slot['type'], 'byteStart': new_start, 'byteEnd': new_end})
            slot_shifts.append((s_start, s_end, new_start, new_end, slot_delta, push_op))
            delta += slot_delta
            cursor = s_end
        if cursor < len(old_script):
            chunks.append(old_script[cursor:])
        new_script = b''.join(chunks)
        if not 1 <= len(new_script) <= 8192:
            raise ValueError(f"instantiated script for {method['name']} exceeds MAX_SCRIPT_BYTES (8192)")
        leaf = hash_commitment('branch', b'\x00' + sized(new_script))
        updated = dict(method)
        updated['scriptHex'] = new_script.hex()
        updated['leaf'] = leaf.hex()
        updated['templateSlots'] = next_slots
        if 'sourceMap' in method and isinstance(method['sourceMap'], list):
            next_map = []
            for entry in method['sourceMap']:
                hit = next((s for s in slot_shifts if s[0] == entry['byteStart'] and s[1] == entry['byteEnd']), None)
                if hit is not None:
                    e = dict(entry)
                    e['byteStart'] = hit[2]
                    e['byteEnd'] = hit[3]
                    e['op'] = hit[5]
                    next_map.append(e)
                else:
                    shift = sum(s[4] for s in slot_shifts if s[1] <= entry['byteStart'])
                    e = dict(entry)
                    e['byteStart'] = entry['byteStart'] + shift
                    e['byteEnd'] = entry['byteEnd'] + shift
                    next_map.append(e)
            updated['sourceMap'] = next_map
        if 'staticResources' in method and isinstance(method['staticResources'], dict):
            res = dict(method['staticResources'])
            res['scriptBytes'] = len(new_script)
            updated['staticResources'] = res
        patched_methods.append((updated, leaf))

    root, proofs = _build_method_tree([(m['name'], leaf) for m, leaf in patched_methods], hash_commitment)
    root_hex = root.hex()
    final_methods = []
    for m, _ in patched_methods:
        m['proof'] = [p.hex() for p in proofs[m['name']]]
        m['root'] = root_hex
        final_methods.append(m)

    result = dict(template)
    result['bindings'] = next_bindings
    result['methods'] = final_methods
    policy = dict(template['policy'])
    policy['branches'] = [root_hex]
    policy['root'] = root_hex
    result['policy'] = policy
    if 'source' in template and isinstance(template['source'], dict):
        src = dict(template['source'])
        src_bindings = dict(src.get('bindings', {}))
        src_bindings[contract] = {b['name']: b['value'] for b in next_bindings}
        src['bindings'] = src_bindings
        result['source'] = src
    return result
