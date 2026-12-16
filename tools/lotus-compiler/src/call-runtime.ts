import { schnorr } from '@noble/curves/secp256k1';
import { bytes, commitmentHasher, concat, cs, hex, resolveCommitmentProfile, tagged, uint, unhex, type CommitmentProfile } from './compiler.js';
import { assertMoneyRange, encodeOutputForProfile, type PaymentOutput } from './runtime.js';
import { checkTransactionWireSize } from './limits.js';
import { verifyArtifactSource, type ArtifactTypeDescriptor, type ContractArtifact as GenericArtifact, type ImplementsEntry } from './generic.js';
import type { ContractSemantics } from './contract-semantics.js';
import { isMerkleMapType, isStringType, parseSmallMapType, stringBound } from './types-2026-4.js';
import { encodePackedStruct, encodeSmallMap } from './vm.js';
export { instantiateContractArtifact } from './template.js';

export type WalletCheck = { id: string; kind: 'invariant' | 'in' | 'out'; scriptHex: string };

export type ContractArtifact = {
  schema: 'lotus/contract-artifact/2'; target: 'P01-P02-P03-candidate-2026-10-14'; contract: string;
  kind?: 'contract' | 'token';
  commitmentProfile?: 'reset';
  constructor: { name: string; type: string }[]; bindings: { name: string; type: string; value: string | boolean }[];
  methods: { name: string; invocation?: 'spend' | 'mint'; mintAmountParam?: string; args: { name: string; type: string }[]; scriptHex: string; leaf: string; proof: string[]; root: string; templateSlots?: { name: string; type: string; byteStart: number; byteEnd: number }[] }[];
  policy: { branches: string[]; paths: number[][]; root: string; treeRecipe: string };
  implements?: ImplementsEntry[];
  semantics?: ContractSemantics;
  types?: Record<string, ArtifactTypeDescriptor>;
};
export type CallContext = { chainId: string; prevTxid: string; prevIndex: number; sequence: number; coin: PaymentOutput; outputs: PaymentOutput[]; lock?: bigint; profile: 'P01-P02-P03-candidate-2026-10-14'; commitmentProfile?: CommitmentProfile };
export type CallValue =
  | Uint8Array
  | bigint
  | boolean
  | string
  | Record<string, unknown>
  | readonly { key: unknown; value: unknown }[]
  | null;
export type SignatureRequest = { argument: string; mode: 0; digest: string; chainId: string; txid: string; inputIndex: 0; branchIndex: 0; leaf: string; feeAtoms: bigint };
export type CallPlan = { artifact: ContractArtifact; methodName: string; context: CallContext; arguments: Record<string, CallValue>; unsignedWire: Uint8Array; txid: string; requests: SignatureRequest[]; walletChecks?: WalletCheck[] };
export type CallFinal = { wire: Uint8Array; txid: string; txhash: string; stages: { assembly: 'passed'; framing: 'passed'; signature: 'unavailable'; invocation: 'unavailable'; contextual: 'unavailable'; block: 'unavailable' } };

function u32(n: number): Uint8Array { if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error('u32 range'); return uint(BigInt(n), 4); }
function equal(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
function validName(value: string): boolean { return typeof value === 'string' && /^[A-Za-z_][A-Za-z_0-9]*$/.test(value); }
const utf8Encoder = new TextEncoder();
function validType(type: string, types?: Readonly<Record<string, ArtifactTypeDescriptor>>): boolean {
  if (['PublicKey', 'Signature', 'Bytes32', 'TokenId', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'Int', 'Amount', 'Bool', 'MethodLeafHash', 'ContractRootHash'].includes(type)) return true;
  if (/^Bytes\(([1-9][0-9]*)\)$/.test(type) && Number(type.slice(6, -1)) <= 8192) return true;
  const sb = stringBound(type);
  if (sb !== undefined && sb >= 1 && sb <= 8192) return true;
  if (parseSmallMapType(type) !== undefined) return true;
  if (isMerkleMapType(type)) return true;
  if (types && Object.hasOwn(types, type)) return true;
  return false;
}
function node(a: Uint8Array, b: Uint8Array, hash: typeof tagged): Uint8Array {
  let cmp = 0;
  for (let i = 31; i >= 0; i--) if (a[i] !== b[i]) { cmp = a[i]! - b[i]!; break; }
  return hash('branch', concat(Uint8Array.of(1), ...(cmp <= 0 ? [a, b] : [b, a])));
}
export function methodRoot(scriptHex: string, proof: string[], hash = tagged): string {
  let result = hash('branch', concat(Uint8Array.of(0), bytes(unhex(scriptHex))));
  if (proof.length > 64) throw new Error('proof depth');
  for (const sibling of proof) result = node(result, unhex(sibling, 32), hash);
  return hex(result);
}
export function assertContractArtifact(a: ContractArtifact): void {
  if (a.schema !== 'lotus/contract-artifact/2' || a.target !== 'P01-P02-P03-candidate-2026-10-14' || !validName(a.contract)) throw new Error('unsupported artifact');
  if (a.kind !== undefined && a.kind !== 'contract' && a.kind !== 'token') throw new Error('unsupported artifact kind');
  if (a.policy.treeRecipe !== 'sorted-leaves-largest-power-split-v1' || a.policy.branches.length !== 1 || a.policy.branches[0] !== a.policy.root || !equal(a.policy.paths, [[0]])) throw new Error('unsupported policy');
  unhex(a.policy.root, 32);
  if (!Array.isArray(a.constructor) || !Array.isArray(a.bindings) || a.constructor.length !== a.bindings.length) throw new Error('constructor/binding mismatch');
  if (new Set(a.constructor.map(x => x.name)).size !== a.constructor.length) throw new Error('duplicate constructor names');
  for (let i = 0; i < a.constructor.length; i++) {
    const declaration = a.constructor[i]!, binding = a.bindings[i]!;
    if (!validName(declaration.name) || !validType(declaration.type, a.types) || binding.name !== declaration.name || binding.type !== declaration.type) throw new Error('constructor/binding mismatch');
    if (binding.type === 'Bool') { if (typeof binding.value !== 'boolean') throw new Error('noncanonical Bool binding'); }
    else if (binding.type === 'Int' || binding.type === 'Amount') {
      if (typeof binding.value !== 'string' || !/^(0|-?[1-9][0-9]*)$/.test(binding.value)) throw new Error('noncanonical Int binding');
      encodeCallValue('Int', BigInt(binding.value));
    } else if (isStringType(binding.type)) {
      if (typeof binding.value !== 'string') throw new Error('noncanonical String binding');
      encodeCallValue(binding.type, binding.value, a.types);
    } else if (a.types?.[binding.type]?.kind === 'enum') {
      if (typeof binding.value !== 'string') throw new Error('noncanonical enum binding');
      encodeCallValue(binding.type, binding.value, a.types);
    } else {
      if (typeof binding.value !== 'string') throw new Error('noncanonical byte binding');
      const raw = unhex(binding.value);
      if (binding.type === 'Signature') {
        if (raw.length !== 64 && !(raw.length === 65 && (raw[64] === 1 || raw[64] === 2))) throw new Error('noncanonical Signature binding');
      } else encodeCallValue(binding.type, raw, a.types);
      if (binding.type === 'PublicKey') try { schnorr.utils.lift_x(BigInt(`0x${binding.value}`)); } catch { throw new Error('PublicKey is not a BIP340 x-only curve point'); }
    }
  }
  if (!Array.isArray(a.methods) || !a.methods.length || a.methods.length > 16 || new Set(a.methods.map(m => m.name)).size !== a.methods.length) throw new Error('invalid methods');
  const leaves: Uint8Array[] = [];
  const hash = commitmentHasher(a.commitmentProfile);
  for (const m of a.methods) {
    if (!validName(m.name) || (m.invocation !== undefined && m.invocation !== 'spend' && m.invocation !== 'mint') || !Array.isArray(m.args) || new Set(m.args.map(x => x.name)).size !== m.args.length || m.args.some(x => !validName(x.name) || !validType(x.type, a.types))) throw new Error('invalid method arguments');
    if (a.kind === 'token') {
      if (m.invocation !== 'mint' || !validName(m.mintAmountParam!) || m.args.some(x => x.name === m.mintAmountParam)) throw new Error('invalid mint amount metadata');
    } else if (m.invocation === 'mint' || m.mintAmountParam !== undefined) throw new Error('mint metadata on spend artifact');
    const script = unhex(m.scriptHex);
    if (!script.length || script.length > 8192) throw new Error('script width');
    const leaf = hash('branch', concat(Uint8Array.of(0), bytes(script)));
    if (m.leaf !== hex(leaf) || methodRoot(m.scriptHex, m.proof, hash) !== m.root || m.root !== a.policy.root) throw new Error('method proof or root mismatch');
    leaves.push(leaf);
  }
  const ordered = leaves.sort((a,b) => { for (let i = 31; i >= 0; i--) if (a[i] !== b[i]) return a[i]! - b[i]!; return 0; });
  if (new Set(ordered.map(hex)).size !== ordered.length) throw new Error('duplicate method leaf');
  function tree(items: Uint8Array[]): Uint8Array {
    if (items.length === 1) return items[0]!;
    let k = 1; while (k * 2 < items.length) k *= 2;
    return node(tree(items.slice(0, k)), tree(items.slice(k)), hash);
  }
  if (hex(tree(ordered)) !== a.policy.root) throw new Error('method tree recipe mismatch');
  if (a.implements !== undefined) {
    if (!Array.isArray(a.implements)) throw new Error('invalid implements metadata');
    for (const entry of a.implements) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.id !== 'string' ||
        !validName(entry.name) ||
        typeof entry.digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(entry.digest) ||
        !Array.isArray(entry.methods)
      ) {
        throw new Error('invalid implements entry');
      }
      for (const im of entry.methods) {
        if (!validName(im.name) || !Array.isArray(im.params) || im.params.some(p => !validName(p.name) || !validType(p.type, a.types))) {
          throw new Error('invalid implements method');
        }
      }
      if (entry.stateBindings !== undefined) {
        if (!entry.stateBindings || typeof entry.stateBindings !== 'object' || Array.isArray(entry.stateBindings)) {
          throw new Error('invalid implements stateBindings');
        }
        for (const [mName, bindings] of Object.entries(entry.stateBindings)) {
          if (!validName(mName) || !Array.isArray(bindings)) throw new Error('invalid implements stateBindings entry');
          for (const b of bindings) {
            if (!validName(b.param) || !validName(b.state) || !validName(b.field) || !Number.isInteger(b.fieldIndex) || b.fieldIndex < 0 || !validType(b.type, a.types)) {
              throw new Error('invalid implements stateBinding');
            }
          }
        }
      }
    }
  }
  authenticated(a);
}
// Recompiling is the only check that ties the ABI and the displayed bindings to the
// scripts. Results are cached by the artifact's exact JSON, so a later edit is re-checked.
const verified = new Set<string>();
function authenticated(a: ContractArtifact): void {
  const text = JSON.stringify(a);
  if (verified.has(text)) return;
  verifyArtifactSource(a as unknown as GenericArtifact);
  if (verified.size >= 256) verified.clear();
  verified.add(text);
}
function methodOf(a: ContractArtifact, name: string): ContractArtifact['methods'][number] {
  assertContractArtifact(a);
  const m = a.methods.find(x => x.name === name);
  if (!m) throw new Error('unknown method');
  if (a.kind === 'token' || m.invocation === 'mint') throw new Error('mint artifact requires transaction runtime');
  return m;
}
function int128(n: bigint): Uint8Array {
  if (typeof n !== 'bigint' || n < -(1n << 127n) || n >= (1n << 127n)) throw new Error('int128 range');
  return uint(n < 0n ? (1n << 128n) + n : n, 16);
}
export function encodeCallValue(
  type: string,
  value: CallValue,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): Uint8Array {
  if (type === 'Signature') {
    if (!(value instanceof Uint8Array) || value.length !== 64) throw new Error('FULL signature must be 64 bytes');
    return Uint8Array.from(value);
  }
  if (type === 'Int' || type === 'Amount') return int128(value as bigint);
  if (type === 'Bool') {
    if (typeof value !== 'boolean') throw new Error('Bool required');
    return int128(value ? 1n : 0n);
  }
  const sb = stringBound(type);
  if (sb !== undefined) {
    const raw = typeof value === 'string'
      ? utf8Encoder.encode(value)
      : value instanceof Uint8Array
        ? Uint8Array.from(value)
        : undefined;
    if (!raw) throw new Error(`${type} value must be string or Uint8Array`);
    if (raw.length > sb) throw new Error(`${type} length`);
    return raw;
  }
  if (isMerkleMapType(type)) {
    const raw = value instanceof Uint8Array
      ? Uint8Array.from(value)
      : value && typeof value === 'object' && 'root' in value && (value as { root: unknown }).root instanceof Uint8Array
        ? Uint8Array.from((value as { root: Uint8Array }).root)
        : undefined;
    if (!raw || raw.length !== 32) throw new Error(`${type} root must be 32 bytes`);
    return raw;
  }
  if (parseSmallMapType(type) !== undefined) {
    if (value instanceof Uint8Array) {
      if (value.length > 8192) throw new Error('argument too large');
      return Uint8Array.from(value);
    }
    if (Array.isArray(value)) {
      return encodeSmallMap(type, value, types);
    }
    throw new Error(`${type} value must be Uint8Array or entries array`);
  }
  const desc = types?.[type];
  if (desc?.kind === 'enum') {
    let tag: number;
    if (typeof value === 'bigint') tag = Number(value);
    else if (typeof value === 'number') tag = value;
    else if (typeof value === 'string') tag = desc.variants.indexOf(value);
    else if (value && typeof value === 'object' && 'tag' in value && typeof (value as { tag: unknown }).tag === 'number') tag = (value as { tag: number }).tag;
    else tag = -1;
    if (!Number.isInteger(tag) || tag < 0 || tag >= desc.variants.length) {
      throw new Error(`invalid enum value for ${type}`);
    }
    return int128(BigInt(tag));
  }
  if (desc?.kind === 'struct') {
    if (value instanceof Uint8Array) {
      if (value.length > desc.maxSize) throw new Error(`${type} length`);
      return Uint8Array.from(value);
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return encodePackedStruct(type, value as Record<string, unknown>, types!);
    }
    throw new Error(`${type} value must be packed Uint8Array or struct object`);
  }
  const fixed = ['PublicKey', 'Bytes32', 'TokenId', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'MethodLeafHash', 'ContractRootHash'].includes(type) ? 32 : undefined;
  const bounded = /^Bytes\(([0-9]+)\)$/.exec(type)?.[1];
  if (!(value instanceof Uint8Array)) throw new Error('byte value required');
  if (fixed !== undefined && value.length !== Number(fixed)) throw new Error(`${type} length`);
  if (bounded !== undefined && value.length > Number(bounded)) throw new Error(`${type} length`);
  if (type !== 'Bytes' && fixed === undefined && bounded === undefined) throw new Error(`unsupported argument type ${type}`);
  if (value.length > 8192) throw new Error('argument too large');
  return Uint8Array.from(value);
}
function indexedRoot(leaves: Uint8Array[], hash: typeof tagged): Uint8Array {
  if (!leaves.length) return hash('merkleidx', Uint8Array.of(2));
  let nodes = leaves; let level = 0;
  while (nodes.length > 1) {
    if (nodes.length & 1) nodes = [...nodes, new Uint8Array(32)];
    const next: Uint8Array[] = [];
    for (let i = 0; i < nodes.length; i += 2) next.push(hash('merkleidx', concat(Uint8Array.of(1), uint(BigInt(level), 2), nodes[i]!, nodes[i + 1]!)));
    nodes = next; level++;
  }
  return nodes[0]!;
}
function core(c: CallContext, m: ContractArtifact['methods'][number]): Uint8Array {
  return concat(unhex(c.prevTxid, 32), u32(c.prevIndex), u32(c.sequence), Uint8Array.of(1), cs(0), cs(1), bytes(unhex(m.scriptHex)), cs(m.proof.length), ...m.proof.map(x => unhex(x, 32)));
}
function header(c: CallContext): Uint8Array { return concat(u32(7), uint(c.lock ?? 0n, 8), uint(1n, 2), uint(BigInt(c.outputs.length), 2)); }
function full(c: CallContext, m: ContractArtifact['methods'][number], values: Uint8Array[]): Uint8Array { return concat(core(c, m), cs(values.length), ...values.map(bytes)); }
function hashes(c: CallContext, m: ContractArtifact['methods'][number], values: Uint8Array[]): { txid: string; txhash: string; message: string; wire: Uint8Array } {
  const profile = resolveCommitmentProfile(c.commitmentProfile);
  const hash = commitmentHasher(profile);
  const h = header(c);
  const inputFull = full(c, m, values);
  const outputBytes = c.outputs.map(o => encodeOutputForProfile(o, profile));
  const wireParts = [h, inputFull, ...outputBytes];
  checkTransactionWireSize(wireParts);
  const outRoot = indexedRoot(outputBytes.map(x => hash('output', bytes(x))), hash);
  const id = hash('txid', concat(unhex(c.chainId, 32), h, indexedRoot([hash('inputcore', core(c, m))], hash), outRoot));
  const th = hash('txhash', concat(unhex(c.chainId, 32), h, indexedRoot([hash('inputfull', inputFull)], hash), outRoot));
  const coinRoot = indexedRoot([hash('coinentry', bytes(encodeOutputForProfile(c.coin, profile)))], hash);
  const selector = concat(Uint8Array.of(1), u32(0), u32(0), unhex(m.leaf, 32));
  const message = hash('sighash', concat(unhex(c.chainId, 32), Uint8Array.of(0), id, coinRoot, selector));
  return { txid: hex(id), txhash: hex(th), message: hex(message), wire: concat(...wireParts) };
}
function encodedArgs(
  m: ContractArtifact['methods'][number],
  args: Record<string, CallValue>,
  signatures?: Record<string, Uint8Array>,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): Uint8Array[] {
  if (Object.keys(args).sort().join(',') !== m.args.map(x => x.name).sort().join(',')) throw new Error('argument names mismatch');
  return m.args.map(x => {
    if (x.type === 'Signature') {
      if (args[x.name] !== null) throw new Error('Signature argument must be an empty signing slot');
      return signatures ? encodeCallValue('Signature', signatures[x.name] ?? null, types) : new Uint8Array();
    }
    return encodeCallValue(x.type, args[x.name] ?? null, types);
  });
}
export function prepareContractCall(a: ContractArtifact, methodName: string, c: CallContext, args: Record<string, CallValue>): CallPlan {
  if (resolveCommitmentProfile(a.commitmentProfile) !== resolveCommitmentProfile(c.commitmentProfile)) {
    throw new Error('artifact commitment profile does not match call context');
  }
  const m = methodOf(a, methodName);
  if (c.profile !== a.target) throw new Error('unsupported profile');
  unhex(c.chainId, 32); unhex(c.prevTxid, 32); u32(c.prevIndex); u32(c.sequence);
  const lock = c.lock ?? 0n; uint(lock, 8);
  if ((lock & 255n) > 2n || ((lock & 255n) === 0n && lock !== 0n)) throw new Error('invalid P01 lock encoding');
  if (c.sequence !== 0xffffffff && (c.sequence & ~0x40ffff) !== 0) throw new Error('invalid P01 sequence bits');
  if (!equal(c.coin.paths, [[0]]) || !equal(c.coin.branches, [a.policy.root])) throw new Error('resolved coin policy mismatch');
  if (c.outputs.length > 256) throw new Error('too many outputs: C06 caps outputs at 256');
  assertMoneyRange(c.coin.value, 'coin value');
  c.outputs.forEach((o, j) => assertMoneyRange(o.value, `output ${j} value`));
  const encoded = encodedArgs(m, args, undefined, a.types);
  const amount = c.outputs.reduce((n, o) => n + o.value, 0n);
  if (amount > c.coin.value) throw new Error('negative fee');
  const result = hashes(c, m, encoded);
  const requests = m.args.filter(x => x.type === 'Signature').map(x => ({ argument: x.name, mode: 0 as const, digest: result.message, chainId: c.chainId,
    txid: result.txid, inputIndex: 0 as const, branchIndex: 0 as const, leaf: m.leaf, feeAtoms: c.coin.value - amount }));
  const walletChecks: WalletCheck[] = [];
  if (a.semantics) {
    for (const inv of a.semantics.invariants) {
      if (inv.enforcement === 'wallet' && inv.scriptHex) {
        walletChecks.push({ id: inv.id, kind: 'invariant', scriptHex: inv.scriptHex });
      }
    }
    const ms = a.semantics.methods[methodName];
    if (ms) {
      for (const cl of ms.in) {
        if (cl.enforcement === 'wallet' && cl.scriptHex) {
          walletChecks.push({ id: cl.id, kind: 'in', scriptHex: cl.scriptHex });
        }
      }
      for (const cl of ms.out) {
        if (cl.enforcement === 'wallet' && cl.scriptHex) {
          walletChecks.push({ id: cl.id, kind: 'out', scriptHex: cl.scriptHex });
        }
      }
    }
  }
  return {
    artifact: a,
    methodName,
    context: c,
    arguments: args,
    unsignedWire: result.wire,
    txid: result.txid,
    requests,
    ...(walletChecks.length > 0 ? { walletChecks } : {}),
  };
}
export function finalizeContractCall(plan: CallPlan, signatures: Record<string, Uint8Array>): CallFinal {
  const fresh = prepareContractCall(plan.artifact, plan.methodName, plan.context, plan.arguments);
  if (fresh.txid !== plan.txid || hex(fresh.unsignedWire) !== hex(plan.unsignedWire) || fresh.requests.length !== plan.requests.length ||
      fresh.requests.some((r, i) => r.argument !== plan.requests[i]?.argument || r.digest !== plan.requests[i]?.digest || r.feeAtoms !== plan.requests[i]?.feeAtoms)) throw new Error('stale signing plan');
  if (Object.keys(signatures).sort().join(',') !== fresh.requests.map(x => x.argument).sort().join(',')) throw new Error('signature slots mismatch');
  const result = hashes(plan.context, methodOf(plan.artifact, plan.methodName), encodedArgs(methodOf(plan.artifact, plan.methodName), plan.arguments, signatures, plan.artifact.types));
  return { wire: result.wire, txid: result.txid, txhash: result.txhash,
    stages: { assembly: 'passed', framing: 'passed', signature: 'unavailable', invocation: 'unavailable', contextual: 'unavailable', block: 'unavailable' } };
}
