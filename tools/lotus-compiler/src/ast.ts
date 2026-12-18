/** Core AST, type, binding, Merkle-tree, and artifact definitions for Lotus V2 contracts. */
import { bytes, concat, tagged, uint, unhex, type CommitmentProfile, type Span } from './compiler.js';
import { schnorr } from '@noble/curves/secp256k1';
import type { CompilerEdition, OptimizerVersion } from './optimizer.js';
import type { TargetId } from './targets.js';
import type { ContractSemantics } from './contract-semantics.js';

export type BuiltinValueType =
  | 'PublicKey'
  | 'Signature'
  | 'Bytes8'
  | 'Bytes32'
  | `Bytes(${number})`
  | `String(${number})`
  | 'Int'
  | 'Amount'
  | 'TokenId'
  | 'TxId'
  | 'StateRoot'
  | 'ChainId'
  | 'SigHash'
  | 'BranchRoot'
  | 'Bool'
  | 'MethodLeafHash'
  | 'ContractRootHash'
  | 'InputIndex'
  | 'OutputIndex'
  | 'ReadIndex';

export type ValueType = BuiltinValueType | (string & {});

export const TAGGED_HASH_TYPES = [
  'TxId',
  'StateRoot',
  'ChainId',
  'SigHash',
  'TokenId',
  'BranchRoot',
  'ContractRootHash',
  'MethodLeafHash',
] as const;

export type TaggedHashType = (typeof TAGGED_HASH_TYPES)[number];

export function isTaggedHashType(type: ValueType): type is TaggedHashType {
  return (TAGGED_HASH_TYPES as readonly string[]).includes(type);
}

/** BranchRoot and ContractRootHash are compatible nominal aliases for a 32-byte contract branch root. */
export function isBranchRootType(type: ValueType): boolean {
  return type === 'BranchRoot' || type === 'ContractRootHash';
}

/** Omitted/0 preserves legacy source and artifact bytes; 1 selects explicit LC-1 entries. */
export type LanguageVersion = 0 | 1;
export type BoundValue = string | boolean | bigint;
export type Token = { text: string; span: Span; kind?: 'doc' };
export type Enforcement = 'consensus' | 'wallet';
export type AssumptionDecl = {
  key: string;
  value: string;
  note?: string;
  span: Span;
};
export type DocMetadata = {
  entityId?: string;
  entitySpan?: Span;
  interfaceId?: string;
  interfaceIdSpan?: Span;
  supersedes?: string;
  supersedesSpan?: Span;
  intent?: string;
  assumptions?: AssumptionDecl[];
  notice?: string;
  params?: Record<string, string>;
  paramSpans?: Record<string, Span>;
};
export type ClauseDecl = {
  enforcement: Enforcement;
  body: Stmt[];
  span: Span;
};
export type Param = { name: string; type: ValueType; span: Span };
export type StructFieldInit = { name: string; expr: Expr; span: Span };
export type Expr = {
  kind: 'name' | 'number' | 'bool' | 'string' | 'call' | 'binary' | 'unary' | 'index' | 'member' | 'member_call' | 'struct_lit';
  span: Span;
  value?: string;
  args?: Expr[];
  left?: Expr;
  right?: Expr;
  /** For `struct_lit`: optional `..base` functional update expression. */
  base?: Expr;
  /** For `struct_lit`: explicit field initializers. */
  fields?: StructFieldInit[];
  /** Optional explicit type annotation (e.g. `SmallMap<K, V, MAX_N>.empty()`). */
  typeName?: ValueType;
};
export type Stmt = {
  kind: 'require' | 'if' | 'for' | 'assign' | 'let' | 'let_tuple' | 'break' | 'continue';
  span: Span;
  expr?: Expr;
  then?: Stmt[];
  otherwise?: Stmt[];
  variable?: string;
  nameSpan?: Span;
  type?: ValueType;
  variables?: { name: string; span: Span }[];
  collection?: 'tx.inputs' | 'tx.outputs' | 'map.keys' | 'map.entries' | 'range';
  /** For `for k in map.keys()` / `for (k, v) in map`: the SmallMap expression. */
  mapExpr?: Expr;
  /** For `for i in start..end [max K]`: range bounds and optional static cap. */
  rangeStart?: Expr;
  rangeEnd?: Expr;
  rangeMax?: Expr;
  /** For `@unroll for i in start..end`: compile-time unrolling flag. */
  unroll?: boolean;
  assignOp?: '=' | '+=' | '-=';
};

/** Statement-bodied helper. `return` is only legal as the function body's last statement. */
export type HelperStmt =
  | { kind: 'let'; name: string; type: ValueType; expr: Expr; nameSpan: Span; span: Span }
  | { kind: 'let_tuple'; variables: { name: string; span: Span }[]; expr: Expr; span: Span }
  | { kind: 'require'; expr: Expr; span: Span }
  | { kind: 'if'; expr: Expr; then: HelperStmt[]; otherwise: HelperStmt[]; span: Span }
  | { kind: 'return'; expr: Expr; span: Span };

/** `private` (default, module only), `package` (same package) or `export` (other packages via exported modules). */
export type Visibility = 'private' | 'package' | 'export';
export type StateMode = 'separate' | 'inline';
export type StateDecl = { name: string; mode: StateMode; fields: Param[]; doc?: DocMetadata; span: Span; visibility: Visibility };
export type InterfaceMethodSig = {
  name: string;
  params: Param[];
  /** True when declared as `function <name>(state inline);` (bound to the contract's `state inline` fields). */
  stateInlineParams?: true;
  span: Span;
};
export type InterfaceDecl = {
  name: string;
  canonicalKey?: string;
  id?: string;
  methods: InterfaceMethodSig[];
  doc?: DocMetadata;
  span: Span;
  visibility: Visibility;
};
export type InterfaceRef = { name: string; span: Span };
export type Helper = { name: string; params: Param[]; result: ValueType; body: HelperStmt[]; doc?: DocMetadata; span: Span; visibility: Visibility };
export type Method = {
  invocation?: 'spend' | 'mint';
  name: string;
  params: Param[];
  inClauses?: ClauseDecl[];
  outClauses?: ClauseDecl[];
  body: Stmt[];
  doc?: DocMetadata;
  span: Span;
};
/**
 * `view name(params): T { ... }`: a pure function the wallet runs. It is not a
 * method: it compiles to no leaf, guards nothing and never changes the root.
 */
export type ViewDecl = { name: string; params: Param[]; result: ValueType; body: HelperStmt[]; span: Span };
export type Contract = {
  name: string;
  kind: 'contract' | 'token';
  params: Param[];
  implements?: InterfaceRef[];
  invariants?: ClauseDecl[];
  methods: Method[];
  /** Wallet-only view functions; omitted when none are declared. */
  views?: ViewDecl[];
  doc?: DocMetadata;
  span: Span;
  visibility: Visibility;
};

/** Compile-time link to a library contract. Not a VM call. Present only on package artifacts that commit to one. */
export type LinkedContract = {
  name: string;
  kind: 'contract' | 'token';
  package: string;
  module: string;
  packageDigest: string;
  root: string;
  methods: { name: string; leaf: string }[];
};

/** `import TARGET::path::{a, b as c};` or `import TARGET::path as alias;`. TARGET is a dependency alias, `package`, or a quoted module selector (`"host/owner/repo@vX.Y.Z"`). */
export type ImportDecl = {
  target: string;
  targetSpan: Span;
  path: string[];
  pathSpan: Span;
  span: Span;
  items?: { name: string; local: string; span: Span }[];
  moduleAlias?: { name: string; span: Span };
};

export type EnumDecl = {
  name: string;
  variants: { name: string; span: Span }[];
  doc?: DocMetadata;
  span: Span;
  visibility: Visibility;
};
export type StructDecl = {
  name: string;
  fields: Param[];
  doc?: DocMetadata;
  span: Span;
  visibility: Visibility;
};
export type ArtifactStructFieldLayout =
  | { name: string; type: ValueType; section: 'fixed'; offset: number; size: number }
  | { name: string; type: ValueType; section: 'var'; maxSize: number };
export type ArtifactTypeDescriptor =
  | { kind: 'enum'; variants: string[] }
  | { kind: 'struct'; fixedSize: number; maxSize: number; fields: ArtifactStructFieldLayout[] }
  | { kind: 'small_map'; keyType: ValueType; valueType: ValueType; maxEntries: number; maxSize: number }
  | { kind: 'merkle_map'; keyType: ValueType; valueType: ValueType };

export type Program = {
  languageVersion?: LanguageVersion;
  edition?: CompilerEdition;
  optimizerVersion?: OptimizerVersion;
  enums?: Map<string, EnumDecl>;
  structs?: Map<string, StructDecl>;
  states?: Map<string, StateDecl>;
  interfaces?: Map<string, InterfaceDecl>;
  helpers: Map<string, Helper>;
  contracts: Map<string, Contract>;
  imports: ImportDecl[];
};

export type Binding = { type: ValueType; value: string | boolean };

export type TemplateSlot = {
  name: string;
  type: ValueType;
  byteStart: number;
  byteEnd: number;
};

/**
 * The byte encoding a method argument must hold because it flows straight into
 * an operand of a builtin that reads it: compressed BLS12-381 G1 (48 bytes)
 * and G2 (96 bytes) points, 32-byte little-endian scalars below r, ML-DSA
 * public keys and signatures of their exact FIPS 204 lengths, Lotus signed
 * numbers (modular operands, at most 1,024 bytes), BIP 363 SHRINCS public
 * keys (48 bytes) and signatures (548 to 4,615 bytes stateful, 5,777
 * stateless), and the keys and
 * signatures of each signature scheme the scheme-taking builtins
 * (checksig_with, checkmultisig_with, checkdatamultisig) name: BIP340 x-only
 * keys (32) and signatures (64), SEC1-compressed P-256 and secp256k1 keys
 * (33) with their r||s low-S signatures (64), Ed25519 keys (32) and
 * signatures (64).
 */
export type ArgEncodingName =
  | 'bls12-381-g1' | 'bls12-381-g2' | 'bls12-381-scalar'
  | 'ml-dsa-44-public-key' | 'ml-dsa-65-public-key' | 'ml-dsa-87-public-key'
  | 'ml-dsa-44-signature' | 'ml-dsa-65-signature' | 'ml-dsa-87-signature'
  | 'bip340-public-key' | 'bip340-signature'
  | 'p256-public-key' | 'p256-signature'
  | 'ed25519-public-key' | 'ed25519-signature'
  | 'secp256k1-public-key' | 'secp256k1-ecdsa-signature'
  | 'shrincs-public-key' | 'shrincs-signature'
  | 'lotus-number';
export type MethodArg = {
  name: string;
  type: ValueType;
  encoding?: ArgEncodingName;
  /**
   * For a signature the script checks over `sighash(sighash)` of the spending
   * input, against the constructor parameter `key` when it is one: what a
   * wallet signs to fill the argument. A signature of a multisig
   * (checkmultisig_with, checkdatamultisig) names instead the constructor
   * parameters holding the n keys (`keys`, when every key is one), the
   * method argument holding the bitfield (`bitfield`, when it is one) and its
   * place among the m signatures (`index`, from 0): it answers the
   * `index`-th key the bitfield selects, counting from the lowest bit.
   */
  signs?: { sighash: number; key?: string; keys?: string[]; bitfield?: string; index?: number };
};

export type MethodArtifact = {
  name: string;
  args: MethodArg[];
  invocation?: 'spend' | 'mint';
  mintAmountParam?: string;
  scriptHex: string;
  leaf: string;
  proof: string[];
  root: string;
  templateSlots?: TemplateSlot[];
  sourceMap: {
    source: Span;
    expandedFrom?: Span;
    optimizedFrom?: { op: string; source: Span; expandedFrom?: Span }[];
    byteStart: number;
    byteEnd: number;
    op: string;
  }[];
  staticResources: {
    scriptBytes: number;
    opcodes: number;
    maxStackItems: number;
    helperExpansions: number;
    dynamicSignatureChecks: number;
  };
};

/** A compiled view: a pure script the wallet runs locally. Not part of the policy. */
export type ViewArtifact = {
  name: string;
  params: { name: string; type: ValueType }[];
  returns: ValueType;
  scriptHex: string;
  sourceMap: MethodArtifact['sourceMap'];
  templateSlots?: TemplateSlot[];
};

export type ArtifactCompiler = { name: string; version: string; edition: CompilerEdition; optimizerVersion: OptimizerVersion };

export type InterfaceStateBinding = {
  param: string;
  state: string;
  field: string;
  fieldIndex: number;
  type: ValueType;
};

export type InterfaceMethodArtifact = {
  name: string;
  params: { name: string; type: ValueType }[];
};

export type ImplementsEntry = {
  id: string;
  name: string;
  digest: string;
  methods: InterfaceMethodArtifact[];
  stateBindings?: Record<string, InterfaceStateBinding[]>;
};

export type LinkedProgramSource = {
  languageVersion?: LanguageVersion;
  edition?: CompilerEdition;
  optimizerVersion?: OptimizerVersion;
  enums?: EnumDecl[];
  structs?: StructDecl[];
  states?: StateDecl[];
  interfaces?: InterfaceDecl[];
  helpers: Helper[];
  contracts: Contract[];
};

/**
 * How to reproduce an artifact: the single source file, or for package builds the linked
 * program (every helper and contract after import resolution, with source spans) together
 * with the constructor values of every tree.
 */
export type ArtifactSource =
  | { text: string; file: string; bindings: Record<string, Record<string, string | boolean>> }
  | { program: LinkedProgramSource; bindings: Record<string, Record<string, string | boolean>> };

export type ContractArtifact = {
  languageVersion?: LanguageVersion;
  schema: 'lotus/contract-artifact/2';
  target: 'P01-P02-P03-candidate-2026-10-14';
  commitmentProfile?: 'reset';
  contract: string;
  kind?: 'contract' | 'token';
  constructor: { name: string; type: ValueType }[];
  bindings: { name: string; type: ValueType; value: string | boolean }[];
  methods: MethodArtifact[];
  policy: { branches: [string]; paths: [[0]]; root: string; treeRecipe: 'sorted-leaves-largest-power-split-v1' };
  /** Present only for package builds (CABI-07); see packages.ts. */
  build?: import('./packages.js').BuildGraph;
  /** Library contracts this artifact commits to (CABI-08). Omitted when empty so single-file artifacts stay unchanged. */
  links?: LinkedContract[];
  /** Deterministic Design-by-Contract & provenance semantics (`lotus/contract-semantics/1`), present when declared. */
  semantics?: ContractSemantics;
  /** Compile-time verified interface conformance entries (zero consensus impact); omitted when empty. */
  implements?: ImplementsEntry[];
  /** Wallet-only view functions (zero consensus impact); omitted when none are declared. */
  views?: ViewArtifact[];
  /** Edition 2026.4 type layout table (structs, enums, SmallMap, MerkleMap); omitted when empty. */
  types?: Record<string, ArtifactTypeDescriptor>;
  /** The compiler that produced the scripts; roots depend on its version, edition and optimizer. */
  compiler: ArtifactCompiler;
  /** Single-file builds: the exact source and options, so a reader can recompile and compare. */
  source?: ArtifactSource;
};

export type CompileOptions = {
  commitmentProfile?: CommitmentProfile;
  languageVersion?: LanguageVersion;
  edition?: CompilerEdition;
  optimizerVersion?: OptimizerVersion;
  contract: string;
  bindings: Record<string, Record<string, BoundValue>>;
  optimize?: boolean;
  includeTemplateSlots?: boolean;
  target?: TargetId;
};

export const MAX_SOURCE = 65536;
export { MAX_SCRIPT_BYTES as MAX_SCRIPT } from './limits.js';
export const MAX_OPS = 4096;
export const MAX_EXPANSIONS = 256;
export const MAX_METHODS = 16;
export const MAX_INFERENCE_VISITS = 8192;
export const MAX_DEPENDENCY_VISITS = 8192;
export const INT_MIN = -(1n << 127n);
export const INT_MAX = 1n << 127n;
export const INT_RANGE = 'Int exceeds signed 128-bit range';

/** @internal Package builds: the linked program in the artifact's `source.program` form. */
export function linkedProgramSource(program: Program): LinkedProgramSource {
  return JSON.parse(JSON.stringify({
    ...(program.languageVersion === 1 ? { languageVersion: 1 } : {}),
    ...(program.edition !== undefined ? { edition: program.edition } : {}),
    ...(program.optimizerVersion !== undefined ? { optimizerVersion: program.optimizerVersion } : {}),
    ...(program.enums && program.enums.size > 0 ? { enums: [...program.enums.values()] } : {}),
    ...(program.structs && program.structs.size > 0 ? { structs: [...program.structs.values()] } : {}),
    ...(program.states && program.states.size > 0 ? { states: [...program.states.values()] } : {}),
    ...(program.interfaces && program.interfaces.size > 0 ? { interfaces: [...program.interfaces.values()] } : {}),
    helpers: [...program.helpers.values()],
    contracts: [...program.contracts.values()],
  }));
}

/** @internal Constructor values in the artifact's string form. */
export function sourceBindings(bindings: CompileOptions['bindings']): Record<string, Record<string, string | boolean>> {
  return Object.fromEntries(Object.entries(bindings).map(([tree, values]) => [
    tree,
    Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === 'bigint' ? value.toString() : value])),
  ]));
}

/** Top-level `&&` only. Nested `||` stays intact so it is not rewritten as `require`. */
export function conjuncts(expr: Expr): Expr[] {
  if (expr.kind === 'binary' && expr.value === '&&' && expr.left && expr.right) return [...conjuncts(expr.left), ...conjuncts(expr.right)];
  return [expr];
}

export function helperReturn(body: HelperStmt[]): Extract<HelperStmt, { kind: 'return' }> | undefined {
  const stmt = body.find(item => item.kind === 'return');
  return stmt?.kind === 'return' ? stmt : undefined;
}

/**
 * Equality operands: the same type, or compatible branch roots (BranchRoot / ContractRootHash).
 * Raw Bytes32 and tagged hash types are distinct and require explicit bytes32(...) or constructor
 * conversion. Distinct tagged hash kinds always stay incomparable with each other.
 */
export function comparable(a: ValueType, b: ValueType, _edition?: CompilerEdition): boolean {
  if (a === b) return true;
  if (isBranchRootType(a) && isBranchRootType(b)) return true;
  if (/^String\([1-9][0-9]*\)$/.test(a) && /^String\([1-9][0-9]*\)$/.test(b)) return true;
  if ((a === 'SmallMap<_, _, 0>' && b.startsWith('SmallMap<')) || (b === 'SmallMap<_, _, 0>' && a.startsWith('SmallMap<'))) return true;
  if ((a === 'MerkleMap<_, _>' && b.startsWith('MerkleMap<')) || (b === 'MerkleMap<_, _>' && a.startsWith('MerkleMap<'))) return true;
  return false;
}

export function decodedInt(data: Uint8Array): bigint {
  let n = 0n;
  for (let i = data.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(data[i]!);
  return data.length && data[data.length - 1]! & 0x80 ? n - (1n << BigInt(8 * data.length)) : n;
}

export function encodedInt(value: bigint): Uint8Array {
  if (value < -(1n << 127n) || value >= (1n << 127n)) throw new Error('Int exceeds signed 128-bit range');
  return uint(value < 0n ? (1n << 128n) + value : value, 16);
}

export function literal(value: BoundValue, type: ValueType): { bytes: Uint8Array; binding: Binding } {
  if (type === 'Int' || type === 'Amount') {
    const text = typeof value === 'bigint' ? value.toString() : value;
    if (typeof text !== 'string' || !/^(0|-?[1-9][0-9]*)$/.test(text)) throw new Error('Int binding requires canonical decimal string or bigint');
    const n = BigInt(text);
    return { bytes: encodedInt(n), binding: { type, value: n.toString() } };
  }
  if (type === 'Bool') {
    if (typeof value !== 'boolean') throw new Error('Bool binding requires boolean');
    return { bytes: encodedInt(value ? 1n : 0n), binding: { type, value } };
  }
  if (/^String\([1-9][0-9]*\)$/.test(type)) {
    if (typeof value !== 'string') throw new Error(`${type} binding requires string`);
    const maxLen = Number(type.slice(7, -1));
    const encoded = new TextEncoder().encode(value);
    if (encoded.length > maxLen) throw new Error(`${type} binding exceeds ${maxLen} UTF-8 bytes`);
    return { bytes: encoded, binding: { type, value } };
  }
  if (typeof value !== 'string') throw new Error(`${type} binding requires lowercase hex`);
  const x = unhex(value);
  const exact8 = type === 'Bytes8';
  const exact32 = type === 'PublicKey' || type === 'Bytes32' || isTaggedHashType(type) || type.startsWith('MerkleMap<');
  const limit = exact8 ? 8 : exact32 ? 32 : type === 'Signature' ? 64 : type.startsWith('Bytes(') ? Number(type.slice(6, -1)) : type.startsWith('SmallMap<') ? 8192 : 0;
  if (!limit || (exact8 ? x.length !== 8 : exact32 ? x.length !== 32 : type === 'Signature' ? x.length !== 64 : x.length > limit)) throw new Error(`${type} binding width`);
  if (type === 'PublicKey') {
    try { schnorr.utils.lift_x(BigInt(`0x${value}`)); } catch { throw new Error('PublicKey is not a BIP340 x-only curve point'); }
  }
  return { bytes: x, binding: { type, value } };
}

function compareLE(a: Uint8Array, b: Uint8Array): number {
  for (let i = 31; i >= 0; i--) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function nodeHash(a: Uint8Array, b: Uint8Array, hash: typeof tagged): Uint8Array {
  return hash('branch', concat(Uint8Array.of(1), ...(compareLE(a, b) <= 0 ? [a, b] : [b, a])));
}

export function leafHash(script: Uint8Array, hash = tagged): Uint8Array {
  return hash('branch', concat(Uint8Array.of(0), bytes(script)));
}

export type Tree = { root: Uint8Array; proofs: Map<string, Uint8Array[]> };

export function tree(leaves: { name: string; hash: Uint8Array }[], hash = tagged): Tree {
  if (!leaves.length) throw new Error('empty method tree');
  const sorted = [...leaves].sort((a, b) => compareLE(a.hash, b.hash));
  for (let i = 1; i < sorted.length; i++) if (compareLE(sorted[i - 1]!.hash, sorted[i]!.hash) === 0) throw new Error('duplicate method leaf');
  function build(items: typeof sorted): Tree {
    if (items.length === 1) return { root: items[0]!.hash, proofs: new Map([[items[0]!.name, []]]) };
    let k = 1;
    while (k * 2 < items.length) k *= 2;
    const a = build(items.slice(0, k)), b = build(items.slice(k));
    const proofs = new Map<string, Uint8Array[]>();
    for (const [name, p] of a.proofs) proofs.set(name, [...p, b.root]);
    for (const [name, p] of b.proofs) proofs.set(name, [...p, a.root]);
    return { root: nodeHash(a.root, b.root, hash), proofs };
  }
  return build(sorted);
}
