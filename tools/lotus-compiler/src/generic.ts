/** Bounded, typed P03 contract frontend. No VM or consensus-validation code. */
import { schnorr } from '@noble/curves/secp256k1';
import { artifactSpan, commitmentHasher, hex, resolveCommitmentProfile, uint, type Span } from './compiler.js';
import { DiagnosticBag, SourceManager, suggest, type Diagnostic, type DiagnosticExtra } from './diagnostics.js';
import { lintProgram } from './lints.js';
import { COMPILER_NAME, COMPILER_VERSION } from './version.js';
import { resolveTarget } from './targets.js';
import {
  DEFAULT_COMPILER_EDITION,
  DEFAULT_OPTIMIZER_VERSION,
  OPTIMIZER_PASSES_BY_VERSION,
  SUPPORTED_COMPILER_EDITIONS,
  SUPPORTED_OPTIMIZER_VERSIONS,
  isSupportedCompilerEdition,
  isSupportedOptimizerVersion,
  BUILTIN_EDITIONS,
  builtinInEdition,
  editionAtLeast,
  resolveCompilerEdition,
  resolveOptimizerVersion,
  type CompilerEdition,
  type OptimizerVersion,
} from './optimizer.js';
import { PromiseScheduler, type SchedulerEvent } from './scheduler.js';
import {
  INT_MAX,
  INT_MIN,
  INT_RANGE,
  MAX_DEPENDENCY_VISITS,
  MAX_EXPANSIONS,
  MAX_INFERENCE_VISITS,
  TAGGED_HASH_TYPES,
  comparable,
  conjuncts,
  decodedInt,
  helperReturn,
  isBranchRootType,
  isTaggedHashType,
  leafHash,
  linkedProgramSource,
  literal,
  sourceBindings,
  tree,
  type ArtifactCompiler,
  type ArtifactSource,
  type ArtifactStructFieldLayout,
  type ArtifactTypeDescriptor,
  type AssumptionDecl,
  type Binding,
  type BoundValue,
  type ClauseDecl,
  type CompileOptions,
  type Contract,
  type ContractArtifact,
  type DocMetadata,
  type Enforcement,
  type EnumDecl,
  type Expr,
  type Helper,
  type HelperStmt,
  type ImplementsEntry,
  type ImportDecl,
  type InterfaceDecl,
  type InterfaceMethodArtifact,
  type InterfaceMethodSig,
  type InterfaceRef,
  type InterfaceStateBinding,
  type LanguageVersion,
  type LinkedContract,
  type LinkedProgramSource,
  type Method,
  type MethodArg,
  type MethodArtifact,
  type Param,
  type Program,
  type StateDecl,
  type StateMode,
  type Stmt,
  type StructDecl,
  type TaggedHashType,
  type TemplateSlot,
  type Tree,
  type ValueType,
  type ViewArtifact,
  type ViewDecl,
  type Visibility,
} from './ast.js';
import {
  MAX_ELEMENT_BYTES_2026_4,
  buildArtifactTypesTable,
  computeStructLayout,
  isBuiltinTypeName,
  isEdition20264Type,
  isMerkleMapType,
  isSmallMapKeyType,
  isSmallMapType,
  isStringType,
  packedTypeLayout,
  parseMerkleMapType,
  parseSmallMapType,
  smallMapWorstCaseBytes,
  stringBound,
  type StructLayout,
} from './types-2026-4.js';
import {
  EMPTY_SMT_ROOT,
  ZERO32,
  emitDecodeFixedValue,
  emitMerkleTransitionFromHashes,
  emitMerkleVerifyFromHashes,
  emitPackStruct,
  emitPick,
  emitReadSmallMapEntry,
  emitReplaceAt,
  emitSmallMapDelete,
  emitSmallMapLen,
  emitSmallMapLookup,
  emitSmallMapSet,
  emitSmtKeyHash,
  emitSmtLeafHash,
  emitUnpackStruct,
  emitUnsignedLELess,
} from './lowering-2026-4.js';
import { encodedInt } from './ast.js';
import { unhex } from './compiler.js';
import { decodeScript, isViewOpcode } from './view-vm.js';
import { instantiateContractArtifact } from './template.js';
import { lex, Parser } from './parser.js';
import { ForthEmitter, type Frame } from './forth-ir.js';
import type { P03OpcodeName } from './opcodes.js';
import {
  CONTRACT_SEMANTICS_SCHEMA,
  buildContractSemantics,
  canonicalJson,
  collectClauseReads,
  computeSemanticsHash,
  hasContractSemantics,
  normalizeExpr,
  normalizeStmt,
  normalizeStmts,
  type AssumptionEntry,
  type CanonicalIrExpr,
  type CanonicalIrStmt,
  type ClauseSemantics,
  type ContractSemantics,
  type DiagnosticSummary,
  type LineageMetadata,
  type MethodSemantics,
  type SemanticSpan,
  type StaticChecksSummary,
} from './contract-semantics.js';
import { checkAndBuildImplements, computeInterfaceDigest } from './interfaces.js';

export {
  DEFAULT_COMPILER_EDITION,
  DEFAULT_OPTIMIZER_VERSION,
  OPTIMIZER_PASSES_BY_VERSION,
  SUPPORTED_COMPILER_EDITIONS,
  SUPPORTED_OPTIMIZER_VERSIONS,
  isSupportedCompilerEdition,
  isSupportedOptimizerVersion,
  BUILTIN_EDITIONS,
  builtinInEdition,
  editionAtLeast,
  resolveCompilerEdition,
  resolveOptimizerVersion,
  type CompilerEdition,
  type OptimizerVersion,
} from './optimizer.js';
export type { SchedulerEvent } from './scheduler.js';
export {
  TAGGED_HASH_TYPES,
  isBranchRootType,
  isTaggedHashType,
  linkedProgramSource,
  sourceBindings,
  type ArtifactCompiler,
  type ArtifactSource,
  type ArtifactStructFieldLayout,
  type ArtifactTypeDescriptor,
  type AssumptionDecl,
  type BoundValue,
  type ClauseDecl,
  type CompileOptions,
  type Contract,
  type ContractArtifact,
  type DocMetadata,
  type Enforcement,
  type EnumDecl,
  type Expr,
  type Helper,
  type HelperStmt,
  type ImplementsEntry,
  type ImportDecl,
  type InterfaceDecl,
  type InterfaceMethodArtifact,
  type InterfaceMethodSig,
  type InterfaceRef,
  type InterfaceStateBinding,
  type LanguageVersion,
  type LinkedContract,
  type LinkedProgramSource,
  type Method,
  type MethodArtifact,
  type Param,
  type Program,
  type StateDecl,
  type StateMode,
  type Stmt,
  type StructDecl,
  type TaggedHashType,
  type TemplateSlot,
  type ValueType,
  type ViewArtifact,
  type ViewDecl,
  type Visibility,
} from './ast.js';
export { instantiateContractArtifact } from './template.js';
export {
  CONTRACT_SEMANTICS_SCHEMA,
  buildContractSemantics,
  canonicalJson,
  collectClauseReads,
  computeSemanticsHash,
  hasContractSemantics,
  normalizeExpr,
  normalizeStmt,
  normalizeStmts,
  type AssumptionEntry,
  type CanonicalIrExpr,
  type CanonicalIrStmt,
  type ClauseSemantics,
  type ContractSemantics,
  type DiagnosticSummary,
  type LineageMetadata,
  type MethodSemantics,
  type SemanticSpan,
  type StaticChecksSummary,
} from './contract-semantics.js';
export { checkAndBuildImplements, computeInterfaceDigest } from './interfaces.js';

/** Notes for an inlined helper chain. The expansion stack itself is capped at 16. */
const MAX_INLINE_NOTES = 16;
type Checked = ValueType | 'Error';
const utf8Encoder = new TextEncoder();
const SMALL_MAP_EMPTY_SENTINEL: ValueType = 'SmallMap<_, _, 0>';
const MERKLE_MAP_EMPTY_SENTINEL: ValueType = 'MerkleMap<_, _>';
const isRawBytes = (t: ValueType): boolean =>
  t === 'PublicKey' || t === 'Signature' || t === 'Bytes8' || t === 'Bytes32' || t.startsWith('Bytes(') || isStringType(t);
const fixedBitwiseWidth = (t: ValueType): number | undefined =>
  t === 'Bytes8' ? 8 : (t === 'Bytes32' || t === 'PublicKey') ? 32 : t === 'Signature' ? 64 : undefined;
const containsUnnestedBreak = (stmts: readonly Stmt[]): boolean => {
  for (const s of stmts) {
    if (s.kind === 'break') return true;
    if (s.kind === 'if' && (containsUnnestedBreak(s.then ?? []) || containsUnnestedBreak(s.otherwise ?? []))) return true;
  }
  return false;
};
const containsUnnestedContinue = (stmts: readonly Stmt[]): boolean => {
  for (const s of stmts) {
    if (s.kind === 'continue') return true;
    if (s.kind === 'if' && (containsUnnestedContinue(s.then ?? []) || containsUnnestedContinue(s.otherwise ?? []))) return true;
  }
  return false;
};
const isBytesLike = (t: ValueType): boolean => isRawBytes(t) || isTaggedHashType(t);
const isNumeric = (t: ValueType): boolean => t === 'Int' || t === 'Amount';
const typeMatches = (actual: ValueType, expected: ValueType): boolean => {
  if (actual === expected) return true;
  if (isBranchRootType(actual) && isBranchRootType(expected)) return true;
  const sa = stringBound(actual);
  const se = stringBound(expected);
  if (sa !== undefined && se !== undefined && sa <= se) return true;
  if (actual === SMALL_MAP_EMPTY_SENTINEL && isSmallMapType(expected)) return true;
  if (actual === MERKLE_MAP_EMPTY_SENTINEL && isMerkleMapType(expected)) return true;
  return false;
};

const TAGGED_HASH_CONSTRUCTORS = new Set<ValueType>([
  'TxId', 'StateRoot', 'ChainId', 'SigHash', 'TokenId', 'BranchRoot',
]);

function constructorFor(t: ValueType): string | undefined {
  if (t === 'ContractRootHash') return 'BranchRoot';
  return TAGGED_HASH_CONSTRUCTORS.has(t) ? t : undefined;
}

function taggedHashHelp(actual: ValueType, expected: ValueType | 'bytes'): DiagnosticExtra {
  if (expected === 'bytes' || expected === 'Bytes32') {
    if (isTaggedHashType(actual)) {
      return { help: `convert ${actual} to raw bytes with bytes32(...)` };
    }
    return {};
  }
  const ctor = constructorFor(expected);
  if (actual === 'Bytes32' && isTaggedHashType(expected)) {
    return ctor ? { help: `wrap Bytes32 with ${ctor}(...)` } : {};
  }
  if (isTaggedHashType(actual) && isTaggedHashType(expected) && !typeMatches(actual, expected)) {
    return ctor
      ? { help: `cannot mix ${actual} and ${expected}; convert explicitly via ${ctor}(bytes32(...)) if intended` }
      : { help: `cannot mix ${actual} and ${expected}; use bytes32(...) for raw bytes` };
  }
  return {};
}

function taggedHashCompareHelp(a: ValueType, b: ValueType): DiagnosticExtra {
  if (isTaggedHashType(a) && isTaggedHashType(b)) {
    return { help: `cannot compare ${a} with ${b}; use bytes32(...) on both sides if you intentionally want raw byte equality` };
  }
  if (a === 'Bytes32' && isTaggedHashType(b)) {
    const ctor = constructorFor(b);
    return { help: ctor ? `convert with bytes32(...) or ${ctor}(...) so both sides have the same type` : `convert ${b} with bytes32(...) to compare raw bytes` };
  }
  if (isTaggedHashType(a) && b === 'Bytes32') {
    const ctor = constructorFor(a);
    return { help: ctor ? `convert with bytes32(...) or ${ctor}(...) so both sides have the same type` : `convert ${a} with bytes32(...) to compare raw bytes` };
  }
  return {};
}

type EVar =
  | { kind: 'argument'; type: ValueType; index: number }
  | { kind: 'local'; type: ValueType; index: number }
  | { kind: 'struct_local'; type: string; slots: number[]; fieldTypes: ValueType[] }
  | { kind: 'constant'; type: ValueType; data: Uint8Array; templateParam?: { name: string; type: ValueType } }
  | { kind: 'substitute'; type: ValueType; expr: Expr; env: Env; origin: Span; frames: Frame[] };
type Env = Map<string, EVar>;
type Compiled = { script: Uint8Array; leaf: Uint8Array; map: MethodArtifact['sourceMap']; templateSlots: TemplateSlot[]; resources: MethodArtifact['staticResources']; argEncodings: Map<string, ArgEncoding> };
/** What a method argument that flows straight into an encoding-specific builtin must hold. */
type ArgEncoding = { encoding: string; signs?: { sighash: number; key?: string; keys?: string[]; bitfield?: string; index?: number } };
/**
 * The signature schemes of CHECKDATASIG's algorithms 0 to 9, which the
 * scheme-taking builtins name by number: the argument encodings of their
 * signatures and keys. 7, 8 and 9 are SHRINCS (BIP 363, empty context):
 * either kind of signature, stateful only and stateless only.
 */
const SIG_SCHEMES = ['bip340', 'p256', 'ed25519', 'secp256k1-ecdsa', 'ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87',
  'shrincs', 'shrincs', 'shrincs'] as const;
const SCHEME_KEY_ENCODINGS = ['bip340-public-key', 'p256-public-key', 'ed25519-public-key', 'secp256k1-public-key',
  'ml-dsa-44-public-key', 'ml-dsa-65-public-key', 'ml-dsa-87-public-key',
  'shrincs-public-key', 'shrincs-public-key', 'shrincs-public-key'] as const;
/**
 * Whether a wallet can fill a signature of this scheme from its encoding
 * alone: a SHRINCS signature for algorithm 8 or 9 must be of one kind, which
 * the encoding does not say, so only algorithm 7 names what it signs.
 */
const schemeFillable = (scheme: number): boolean => scheme !== 8 && scheme !== 9;
/** The 2026.5 builtins that take a signature scheme. */
const SCHEME_SIG_BUILTINS = new Set(['checksig_with', 'checkmultisig_with', 'checkdatamultisig']);

class Compiler {
  private scheduledJob?: string;
  private enforceScheduledJobs = false;
  private dependencyVisits = 0;
  private readonly helperDependencies = new Map<string, string[]>();
  private methodMemo = new Map<string, Compiled>();
  private methodActive = new Set<string>();
  private rootMemo = new Map<string, Tree>();
  private rootActive = new Set<string>();
  private bindingMemo = new Map<string, Map<string, { bytes: Uint8Array; binding: Binding }>>();
  private readonly resolvedEdition: CompilerEdition;
  private readonly resolvedOptimizerVersion: OptimizerVersion;
  private readonly hash: ReturnType<typeof commitmentHasher>;
  private readonly commitmentProfile: ReturnType<typeof resolveCommitmentProfile>;
  constructor(private readonly program: Program, private readonly options: CompileOptions, private readonly diag: DiagnosticBag) {
    this.commitmentProfile = resolveCommitmentProfile(options.commitmentProfile);
    this.hash = commitmentHasher(this.commitmentProfile);
    if ((program.languageVersion ?? 0) !== (options.languageVersion ?? 0)) this.fatal('E0131', 'linked program languageVersion differs from compile options');
    if (program.edition !== undefined && options.edition !== undefined && program.edition !== options.edition) {
      this.fatal('E0133', `compile option edition "${options.edition}" conflicts with source pragma edition "${program.edition}"`);
    }
    if (program.optimizerVersion !== undefined) {
      if (options.optimizerVersion !== undefined && program.optimizerVersion !== options.optimizerVersion) {
        this.fatal('E0134', `compile option optimizerVersion "${options.optimizerVersion}" conflicts with source pragma optimizer "${program.optimizerVersion}"`);
      }
      if (options.optimize === false && program.optimizerVersion !== 'none') {
        this.fatal('E0134', `compile option optimize: false conflicts with source pragma optimizer "${program.optimizerVersion}"`);
      }
      if (options.optimize === true && program.optimizerVersion === 'none') {
        this.fatal('E0134', 'compile option optimize: true conflicts with source pragma optimizer "none"');
      }
    }
    this.resolvedEdition = resolveCompilerEdition(options.edition ?? program.edition);
    this.resolvedOptimizerVersion = resolveOptimizerVersion({
      optimize: options.optimize,
      optimizerVersion: options.optimizerVersion ?? program.optimizerVersion,
    });
    if (options.languageVersion === 1) for (const contract of program.contracts.values()) for (const method of contract.methods) {
      if (method.invocation !== (contract.kind === 'token' ? 'mint' : 'spend')) this.fatal('E0130', 'LC-1 entry requires its declared invocation kind', method.span);
    }
    if (!editionAtLeast(this.resolvedEdition, '2026.3')) {
      for (const contract of program.contracts.values()) {
        if (contract.invariants?.length) {
          this.fatal('E0145', 'invariant clauses require compiler edition "2026.3"', contract.invariants[0]!.span, [], {
            help: 'add `pragma edition "2026.3";` at the top of the file or pass `edition: "2026.3"`',
          });
        }
        for (const method of contract.methods) {
          if (method.inClauses?.length) {
            this.fatal('E0145', 'in clauses require compiler edition "2026.3"', method.inClauses[0]!.span, [], {
              help: 'add `pragma edition "2026.3";` at the top of the file or pass `edition: "2026.3"`',
            });
          }
          if (method.outClauses?.length) {
            this.fatal('E0145', 'out clauses require compiler edition "2026.3"', method.outClauses[0]!.span, [], {
              help: 'add `pragma edition "2026.3";` at the top of the file or pass `edition: "2026.3"`',
            });
          }
        }
      }
    }
    this.validateEdition20264Declarations();
  }

  private validateTypeRef(type: ValueType, span: Span): void {
    const sm = parseSmallMapType(type);
    if (sm) {
      if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
        this.fatal('E0145', 'SmallMap types require compiler edition "2026.4"', span, [], {
          help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
        });
      }
      this.validateTypeRef(sm.keyType, span);
      this.validateTypeRef(sm.valueType, span);
      if (!isSmallMapKeyType(sm.keyType)) {
        this.fatal('E0405', `unsupported SmallMap key type ${sm.keyType}; expected Bytes32, PublicKey, TokenId, Amount, String(N), or Bytes(N)`, span);
      }
      const worstBytes = smallMapWorstCaseBytes(sm, this.program.enums, this.program.structs);
      if (worstBytes > MAX_ELEMENT_BYTES_2026_4) {
        this.fatal('E0707', `SmallMap ${type} worst-case packed size (${worstBytes} bytes) exceeds ${MAX_ELEMENT_BYTES_2026_4}-byte limit`, span);
      }
      return;
    }
    const mm = parseMerkleMapType(type);
    if (mm) {
      if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
        this.fatal('E0145', 'MerkleMap types require compiler edition "2026.4"', span, [], {
          help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
        });
      }
      this.validateTypeRef(mm.keyType, span);
      this.validateTypeRef(mm.valueType, span);
      return;
    }
    if (isStringType(type)) {
      if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
        this.fatal('E0145', 'String(N) types require compiler edition "2026.4"', span, [], {
          help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
        });
      }
      return;
    }
    if (type === 'Bytes8') {
      if (!editionAtLeast(this.resolvedEdition, '2026.5')) {
        this.fatal('E0145', 'Bytes8 requires compiler edition "2026.5"', span, [], {
          help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
        });
      }
      return;
    }
    if (isBuiltinTypeName(type)) return;
    if (this.program.enums?.has(type) || this.program.structs?.has(type)) {
      if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
        this.fatal('E0145', `type ${type} requires compiler edition "2026.4"`, span, [], {
          help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
        });
      }
      return;
    }
    this.fatal('E0103', `unsupported type ${type}`, span);
  }

  private validateEdition20264Declarations(): void {
    const editionHelp = { help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`' };
    if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
      const firstEnum = this.program.enums?.values().next().value;
      if (firstEnum) this.fatal('E0145', 'enum declarations require compiler edition "2026.4"', firstEnum.span, [], editionHelp);
      const firstStruct = this.program.structs?.values().next().value;
      if (firstStruct) this.fatal('E0145', 'struct declarations require compiler edition "2026.4"', firstStruct.span, [], editionHelp);
    }
    for (const st of this.program.structs?.values() ?? []) {
      for (const f of st.fields) this.validateTypeRef(f.type, f.span);
      let layout: StructLayout;
      try {
        layout = computeStructLayout(st, this.program.enums, this.program.structs);
      } catch (err) {
        this.fatal('E0405', (err as Error).message, st.span);
      }
      if (layout.maxSize > MAX_ELEMENT_BYTES_2026_4) {
        this.fatal('E0707', `struct ${st.name} worst-case packed size (${layout.maxSize} bytes) exceeds ${MAX_ELEMENT_BYTES_2026_4}-byte limit`, st.span);
      }
    }
    for (const st of this.program.states?.values() ?? []) {
      for (const f of st.fields) this.validateTypeRef(f.type, f.span);
    }
    for (const h of this.program.helpers.values()) {
      for (const p of h.params) this.validateTypeRef(p.type, p.span);
      this.validateTypeRef(h.result, h.span);
      const checkHStmts = (stmts: readonly HelperStmt[]): void => {
        for (const s of stmts) {
          if (s.kind === 'let') this.validateTypeRef(s.type, s.span);
          else if (s.kind === 'if') { checkHStmts(s.then); checkHStmts(s.otherwise); }
        }
      };
      checkHStmts(h.body);
    }
    for (const c of this.program.contracts.values()) {
      for (const p of c.params) this.validateTypeRef(p.type, p.span);
      for (const m of c.methods) {
        for (const p of m.params) this.validateTypeRef(p.type, p.span);
        const checkStmts = (stmts: readonly Stmt[]): void => {
          for (const s of stmts) {
            if (s.kind === 'let' && s.type) this.validateTypeRef(s.type, s.span);
            else if (s.kind === 'if') { checkStmts(s.then ?? []); checkStmts(s.otherwise ?? []); }
            else if (s.kind === 'continue') {
              if (!editionAtLeast(this.resolvedEdition, '2026.5')) {
                this.fatal('E0145', 'continue requires compiler edition "2026.5"', s.span, [], {
                  help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
                });
              }
            }
            else if (s.kind === 'for') {
              if ((s.collection === 'map.keys' || s.collection === 'map.entries') && !editionAtLeast(this.resolvedEdition, '2026.4')) {
                this.fatal('E0145', 'SmallMap iteration requires compiler edition "2026.4"', s.span, [], editionHelp);
              }
              if (s.collection === 'range' && !editionAtLeast(this.resolvedEdition, '2026.5')) {
                this.fatal('E0145', 'range for loops require compiler edition "2026.5"', s.span, [], {
                  help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
                });
              }
              checkStmts(s.then ?? []);
            }
          }
        };
        checkStmts(m.body);
        for (const cl of m.inClauses ?? []) checkStmts(cl.body);
        for (const cl of m.outClauses ?? []) checkStmts(cl.body);
      }
      for (const v of c.views ?? []) {
        for (const p of v.params) this.validateTypeRef(p.type, p.span);
        this.validateTypeRef(v.result, v.span);
      }
    }
  }
  /** Record a diagnostic, including the inline-expansion chain, and keep going until the cap. */
  private problem(code: string, message: string, span: Span | undefined, frames: Frame[] = [], extra: DiagnosticExtra = {}): 'Error' {
    const related = frames.slice(-MAX_INLINE_NOTES).reverse().map(frame => ({
      file: frame.at.file ?? this.diag.fallbackFile, span: frame.at, message: `in expansion of helper ${frame.name} called here`,
    }));
    this.diag.report(code, message, span, { ...extra, related: [...(extra.related ?? []), ...related] });
    return 'Error';
  }
  private fatal(code: string, message: string, span?: Span, frames: Frame[] = [], extra: DiagnosticExtra = {}): never {
    this.problem(code, message, span, frames, extra); this.diag.finish();
  }
  /**
   * checkmultisig(bitfield, sig_1, .., sig_m, pk_1, .., pk_n): the argument
   * types alone give m and n. Returns them, or reports the problem.
   */
  private multisigShape(types: readonly ValueType[], expr: Expr, frames: Frame[]): { m: number; n: number } | undefined {
    const usage = 'checkmultisig expects a bitfield, then m Signature values, then n PublicKey values, 1 <= m <= n <= 64';
    if (types.length < 3) { this.problem('E0502', usage, expr.span, frames); return undefined; }
    if (!isRawBytes(types[0]!) || types[0] === 'Signature' || types[0] === 'PublicKey') {
      this.problem('E0405', `checkmultisig's first argument is the bitfield (bytes), got ${types[0]}`, expr.args![0]!.span, frames);
      return undefined;
    }
    let m = 0;
    while (1 + m < types.length && types[1 + m] === 'Signature') m++;
    const n = types.length - 1 - m;
    for (let i = 1 + m; i < types.length; i++) {
      if (types[i] !== 'PublicKey') {
        this.problem('E0405', `${usage}; argument ${i + 1} is ${types[i]}`, expr.args![i]!.span, frames);
        return undefined;
      }
    }
    if (m < 1 || n < 1) { this.problem('E0502', usage, expr.span, frames); return undefined; }
    if (m > n) { this.problem('E0502', `checkmultisig has ${m} signatures for ${n} keys; it needs m <= n`, expr.span, frames); return undefined; }
    if (n > 64) { this.problem('E0502', 'checkmultisig accepts at most 64 keys', expr.span, frames); return undefined; }
    return { m, n };
  }
  /** False for a builtin that a later edition than the resolved one introduces: under older editions its name is free. */
  private hasBuiltin(name: string): boolean {
    return builtinInEdition(name, this.resolvedEdition);
  }
  /** A constant ML-DSA algorithm (4, 5 or 6) for checkdatasig, under an edition before "2026.5". */
  private mlDsaBelowEdition(alg: Expr): boolean {
    return !editionAtLeast(this.resolvedEdition, '2026.5') && alg.kind === 'number' && ['4', '5', '6'].includes(String(BigInt(alg.value!)));
  }
  /** A constant SHRINCS algorithm (7, 8 or 9) for checkdatasig, under an edition before "2026.5". */
  private shrincsBelowEdition(alg: Expr): boolean {
    return !editionAtLeast(this.resolvedEdition, '2026.5') && alg.kind === 'number' && ['7', '8', '9'].includes(String(BigInt(alg.value!)));
  }
  private editionBuiltin(name: string, expr: Expr, frames: Frame[]): 'Error' {
    const since = BUILTIN_EDITIONS[name]!;
    return this.problem('E0145', `${name} requires compiler edition "${since}"`, expr.span, frames, {
      help: `add \`pragma edition "${since}";\` at the top of the file or pass \`edition: "${since}"\``,
    });
  }
  private hint(name: string, scope?: Env): DiagnosticExtra {
    const best = suggest(name, [
      ...(scope ? scope.keys() : []), ...this.program.helpers.keys(), ...this.program.contracts.keys(),
      'checksig', 'checkmultisig', 'checkdatasig', 'sighash', 'sha256', 'hash256', 'blake3',
      'leaf_hash', 'leaf_hash_bytes', 'node_hash', 'contract_root', 'merkle_root',
      'num_bytes', 'check_lock', 'check_sequence',
      'abs', 'sqrt', 'log', 'min', 'max', 'mulpow2', 'within',
      'cat', 'size', 'num2bin', 'bin2num',
      'bit_not', 'bit_and', 'bit_or', 'bit_xor', 'bit_shl', 'bit_shr', 'bit64', 'popcount', 'keccak256',
      'bls_g1_msm', 'bls_pairing_check',
      'mul_mod', 'mod_exp', 'mod_inv', 'checkshrincs',
      'checksig_with', 'checkmultisig_with', 'checkdatamultisig',
      'merkle_root_sorted', 'merkle_root_indexed', 'wots_pk', 'tweak_merkle',
      'state_hash', 'state_verify', 'enforce_output', 'tx_token_in', 'tx_token_out',
      'bytes32', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'TokenId', 'BranchRoot',
    ].filter(n => this.hasBuiltin(n)));
    return best ? { help: `did you mean '${best}'?` } : {};
  }
  /** A call to a view: views are not callable, from a method, a helper or another view. */
  private viewCall(name: string, expr: Expr, frames: Frame[]): 'Error' | undefined {
    for (const contract of this.program.contracts.values()) {
      if (contract.views?.some(v => v.name === name)) {
        return this.problem('E0426', `${contract.name}.${name} is a view: it runs only in the wallet and guards nothing, so no script can call it`, expr.span, frames, {
          help: `move the formula into a top-level \`function\` and call that from both the view and the method`,
        });
      }
    }
    return undefined;
  }
  private contract(name: string, span?: Span): Contract { const c = this.program.contracts.get(name); if (!c) this.fatal(span ? 'E0303' : 'E0605', `unknown contract ${name}`, span ?? this.program.contracts.values().next().value?.span); return c; }
  private bound(name: string): Map<string, { bytes: Uint8Array; binding: Binding }> {
    const old = this.bindingMemo.get(name); if (old) return old;
    const c = this.contract(name); const input = this.options.bindings[name] ?? {};
    if (typeof input !== 'object' || Array.isArray(input)) this.fatal('E0602', `constructor bindings for ${name} must be an object`, c.span);
    const out = new Map<string, { bytes: Uint8Array; binding: Binding }>();
    for (const p of c.params) {
      if (!Object.hasOwn(input, p.name)) this.fatal('E0603', `missing constructor binding ${name}.${p.name}`, p.span);
      try {
        const val = input[p.name]!;
        const enumDecl = this.program.enums?.get(p.type);
        const structDecl = this.program.structs?.get(p.type);
        if (enumDecl) {
          let tag: number;
          if (typeof val === 'string' && enumDecl.variants.some(v => v.name === val)) {
            tag = enumDecl.variants.findIndex(v => v.name === val);
            out.set(p.name, { bytes: encodedInt(BigInt(tag)), binding: { type: p.type, value: val } });
          } else {
            const n = typeof val === 'bigint' ? Number(val) : (typeof val === 'string' && /^[0-9]+$/.test(val) ? Number(val) : -1);
            if (!Number.isInteger(n) || n < 0 || n >= enumDecl.variants.length) {
              throw new Error(`enum ${p.type} binding must be a variant name or tag 0..${enumDecl.variants.length - 1}`);
            }
            out.set(p.name, { bytes: encodedInt(BigInt(n)), binding: { type: p.type, value: enumDecl.variants[n]!.name } });
          }
        } else if (structDecl) {
          if (typeof val !== 'string') throw new Error(`struct ${p.type} binding requires lowercase packed hex`);
          const raw = unhex(val);
          const layout = computeStructLayout(structDecl, this.program.enums, this.program.structs);
          if (raw.length < layout.fixedSize || raw.length > layout.maxSize) {
            throw new Error(`struct ${p.type} packed binding length ${raw.length} outside ${layout.fixedSize}..${layout.maxSize}`);
          }
          out.set(p.name, { bytes: raw, binding: { type: p.type, value: val } });
        } else {
          out.set(p.name, literal(val, p.type));
        }
      }
      catch (error) { this.fatal('E0604', `invalid constructor binding ${name}.${p.name} (${p.type}): ${(error as Error).message}`, p.span); }
    }
    const extra = Object.keys(input).find(key => !out.has(key));
    if (extra !== undefined) this.fatal('E0602', `unexpected constructor binding ${name}.${extra}`, c.span);
    this.bindingMemo.set(name, out); return out;
  }
  private findMethod(contract: string, method: string, span?: Span): Method {
    const m = this.contract(contract, span).methods.find(x => x.name === method);
    if (!m) this.fatal('E0304', `unknown method ${contract}.${method}`, span);
    return m;
  }
  private dependencies(method: Method, contract?: Contract): string[] {
    const found = new Set<string>();
    const scanHelper = (body: HelperStmt[], target: Set<string>, helpers: string[]): void => {
      for (const stmt of body) {
        if (stmt.kind === 'if') { scan(stmt.expr, target, helpers); scanHelper(stmt.then, target, helpers); scanHelper(stmt.otherwise, target, helpers); }
        else scan(stmt.expr, target, helpers);
      }
    };
    const scan = (expr: Expr, target: Set<string>, helpers: string[]): void => {
      if (++this.dependencyVisits > MAX_DEPENDENCY_VISITS) this.fatal('E0705', 'dependency scan visit budget exceeded', expr.span);
      if (expr.kind === 'call') {
        const args = expr.args ?? [];
        if (expr.value === 'leaf_hash' && args.length === 1 && args[0]?.kind === 'name') {
          const path = args[0].value!.split('.');
          if (path.length === 2) {
            target.add(`leaf:${path[0]}.${path[1]}`);
          }
        } else if ((expr.value === 'contract_root' || expr.value === 'merkle_root') && args.length === 1 && args[0]?.kind === 'name' && !args[0].value!.includes('.')) {
          target.add(`root:${args[0].value}`);
        } else {
          for (const arg of args) scan(arg, target, helpers);
          const helper = this.program.helpers.get(expr.value!);
          if (helper && !helpers.includes(helper.name)) {
            let dependencies = this.helperDependencies.get(helper.name);
            if (!dependencies) {
              if (helpers.length >= 16) this.fatal('E0706', 'helper dependency depth exceeded', expr.span);
              const inner = new Set<string>();
              scanHelper(helper.body, inner, [...helpers, helper.name]);
              dependencies = [...inner];
              this.helperDependencies.set(helper.name, dependencies);
            }
            for (const dependency of dependencies) target.add(dependency);
          }
        }
      } else {
        if (expr.left) scan(expr.left, target, helpers);
        if (expr.right) scan(expr.right, target, helpers);
        if (expr.args) for (const arg of expr.args) scan(arg, target, helpers);
      }
    };
    const statements = (body: Stmt[]): void => {
      for (const stmt of body) {
        if (stmt.expr) scan(stmt.expr, found, []);
        if (stmt.then) statements(stmt.then);
        if (stmt.otherwise) statements(stmt.otherwise);
      }
    };
    for (const inv of contract?.invariants ?? []) statements(inv.body);
    for (const cl of method.inClauses ?? []) statements(cl.body);
    statements(method.body);
    for (const cl of method.outClauses ?? []) statements(cl.body);
    return [...found];
  }
  async compileAsync(onEvent?: (event: SchedulerEvent) => void): Promise<ContractArtifact> {
    this.contract(this.options.contract);
    const scheduler = new PromiseScheduler<void>(onEvent);
    this.enforceScheduledJobs = true;
    const execute = (name: string, job: () => void): void => {
      this.scheduledJob = name;
      try { job(); } finally { this.scheduledJob = undefined; }
    };
    // Register all declarations from the single parsed program. Jobs compile
    // only after their leaf/root dependencies have completed successfully.
    for (const contract of this.program.contracts.values()) {
      for (const method of contract.methods) {
        const name = `leaf:${contract.name}.${method.name}`;
        scheduler.register(name, () => this.dependencies(method, contract), () => execute(name, () => { this.method(contract.name, method.name); }), artifactSpan(method.span));
      }
      const name = `root:${contract.name}`;
      scheduler.register(name, contract.methods.map(method => `leaf:${contract.name}.${method.name}`), () => execute(name, () => { this.root(contract.name); }), artifactSpan(contract.span));
    }
    await scheduler.run(`root:${this.options.contract}`);
    this.enforceScheduledJobs = false;
    return this.compile();
  }
  private root(name: string): Tree {
    const old = this.rootMemo.get(name); if (old) return old;
    if (this.enforceScheduledJobs && this.scheduledJob !== `root:${name}`) this.fatal('E9001', `unscheduled root dependency ${name}`, this.contract(name).span);
    if (this.rootActive.has(name)) this.fatal('E0801', `contract-root dependency cycle at ${name}`, this.contract(name).span);
    this.rootActive.add(name);
    try {
      this.bound(name);
      const leaves = this.contract(name).methods.map(m => ({ name: m.name, hash: this.method(name,m.name).leaf }));
      let result: Tree;
      try { result = tree(leaves, this.hash); }
      catch (error) {
        const message = (error as Error).message;
        this.fatal(message === 'duplicate method leaf' ? 'E0207' : 'E0119', message, this.contract(name).span);
      }
      this.rootMemo.set(name, result); return result;
    } finally { this.rootActive.delete(name); }
  }
  private method(contractName: string, methodName: string): Compiled {
    const key = `${contractName}.${methodName}`; const old = this.methodMemo.get(key); if (old) return old;
    if (this.enforceScheduledJobs && this.scheduledJob !== `leaf:${key}`) this.fatal('E9001', `unscheduled leaf dependency ${key}`, this.findMethod(contractName, methodName).span);
    if (this.methodActive.has(key)) this.fatal('E0801', `method-leaf dependency cycle at ${key}`, this.findMethod(contractName, methodName).span);
    this.methodActive.add(key);
    try {
      const method = this.findMethod(contractName, methodName);
      const c = this.contract(contractName);
      const bindings = this.bound(contractName);
      const trackSlots = !!this.options.includeTemplateSlots && contractName === this.options.contract;
      const stackParams = c.kind === 'token' ? [...method.params.slice(1), method.params[0]!] : method.params;
      const compiled = this.lowerScript({
        contract: c,
        bindings,
        stackParams,
        invocationGuard: this.options.languageVersion === 1 ? (method.invocation === 'mint' ? 'mint' : 'spend') : undefined,
        span: method.span,
        trackSlots,
        consensusInvariants: (c.invariants ?? []).filter(inv => inv.enforcement === 'consensus'),
        consensusIn: (method.inClauses ?? []).filter(cl => cl.enforcement === 'consensus'),
        body: method.body,
        consensusOut: (method.outClauses ?? []).filter(cl => cl.enforcement === 'consensus'),
      });
      this.methodMemo.set(key, compiled);
      return compiled;
    } finally { this.methodActive.delete(key); }
  }
  private lowerScript(opts: {
    contract: Contract;
    bindings: Map<string, { bytes: Uint8Array; binding: Binding }>;
    stackParams: Param[];
    invocationGuard?: 'spend' | 'mint';
    span: Span;
    trackSlots: boolean;
    consensusInvariants?: ClauseDecl[];
    consensusIn?: ClauseDecl[];
    body: Stmt[];
    consensusOut?: ClauseDecl[];
    bodyLocalNames?: ReadonlySet<string>;
    /** Compile this view's body instead: the script leaves its one result. */
    view?: ViewDecl;
  }): Compiled {
      const { contract: c, bindings, stackParams, span: unitSpan, trackSlots } = opts;
      const constEnv: Env = new Map();
      for (const p of c.params) constEnv.set(p.name, { kind: 'constant', type: p.type, data: bindings.get(p.name)!.bytes, ...(trackSlots ? { templateParam: { name: p.name, type: p.type } } : {}) });
      const env: Env = new Map(constEnv);
      for (const [index, p] of stackParams.entries()) {
        if (env.has(p.name)) this.fatal('E0205', `${opts.view ? 'view' : 'method'} parameter ${p.name} shadows constructor`, p.span);
        env.set(p.name, { kind: 'argument', type: p.type, index });
      }
      const emitter = new ForthEmitter(stackParams.length, (code, message, span, frames, extra) => this.fatal(code, message, span, frames, extra));
      if (opts.invocationGuard !== undefined) {
        emitter.op('INVOCATIONKIND', unitSpan, undefined, 1);
        emitter.number(opts.invocationGuard === 'mint' ? 3n : 1n, unitSpan);
        emitter.op('NUMEQUAL', unitSpan, undefined, -1);
        emitter.op('VERIFY', unitSpan, undefined, -1);
      }
      const helperStack: string[] = [];
      // Arguments that reach an encoding-specific builtin operand directly
      // (or through helper parameters): the artifact names their encoding so
      // a client can check them and a wallet can tell what to produce. An
      // argument used with two different encodings gets none.
      const argEncodings = new Map<string, ArgEncoding | null>();
      const noteEncoding = (arg: Expr, scope: Env, encoding: ArgEncoding): void => {
        let e = arg;
        // bit_xor(point, 0x20) negates a compressed point; its operand is still one.
        if (e.kind === 'call' && e.value === 'bit_xor' && e.args?.length === 2 && encoding.encoding.startsWith('bls12-381-g')) e = e.args[0]!;
        if (e.kind !== 'name') return;
        const v = scope.get(e.value!);
        if (v?.kind === 'substitute') return noteEncoding(v.expr, v.env, encoding);
        if (v?.kind !== 'argument') return;
        const p = stackParams[v.index]!;
        if (!isRawBytes(p.type)) return;
        const old = argEncodings.get(p.name);
        argEncodings.set(p.name, old === undefined || JSON.stringify(old) === JSON.stringify(encoding) ? encoding : null);
      };
      // The sighash mode of a message `sighash(N)` or `bytes32(sighash(N))` with constant N.
      const sighashMode = (e: Expr): number | undefined => {
        if (e.kind === 'call' && e.value === 'bytes32' && e.args?.length === 1) e = e.args[0]!;
        if (e.kind !== 'call' || e.value !== 'sighash' || e.args?.length !== 1 || e.args[0]!.kind !== 'number') return undefined;
        const n = Number(BigInt(e.args[0]!.value!));
        return Number.isSafeInteger(n) ? n : undefined;
      };
      let inferenceVisits = 0;
      const acceptsBytes = (t: ValueType): boolean => isRawBytes(t);
      const acceptsBranchRoot = (t: ValueType): boolean => isBranchRootType(t);
      const acceptsTokenId = (t: ValueType): boolean => t === 'TokenId';
      const acceptsStateRoot = (t: ValueType): boolean => t === 'StateRoot';
      const txIdType: ValueType = 'TxId';
      const stateRootType: ValueType = 'StateRoot';
      // Fields of a read coin, `tx.reads[j].<field>`: the READCOIN field number
      // and the value's type. A read coin's fields other than its token id can
      // be copied by anyone who makes a coin with the same script; a contract
      // authenticates a read coin by its token id.
      const readFields: Record<string, readonly [bigint, ValueType]> = {
        flags: [0n, 'Int'],
        value: [1n, 'Amount'],
        token_id: [2n, 'TokenId'],
        state_root: [3n, stateRootType],
        output_bytes: [10n, 'Bytes(227)'],
        txid: [11n, txIdType],
        vout: [12n, 'Int'],
      };
      const readMethods: Record<string, readonly [field: bigint, indexed: boolean, result: ValueType]> = {
        branch_count: [4n, false, 'Int'],
        branch: [5n, true, 'Bytes32'],
        path_count: [9n, false, 'Int'],
      };
      const chainIdType: ValueType = 'ChainId';
      const sigHashType: ValueType = 'SigHash';
      const inferTupleCall = (expr: Expr, scope: Env, active: string[], frames: Frame[]): [ValueType, ValueType] | 'Error' => {
        // Edition 2026.4: `map.try_get(k)` returns `(Bool, V)`
        if (expr.kind === 'member_call' && expr.value === 'try_get' && expr.left) {
          const base = infer(expr.left, scope, active, frames);
          if (base === 'Error') return 'Error';
          const sm = parseSmallMapType(base);
          if (!sm) { this.problem('E0412', `try_get requires SmallMap, got ${base}`, expr.span, frames); return 'Error'; }
          const args = expr.args ?? [];
          if (args.length !== 1) { this.problem('E0502', 'SmallMap.try_get expects 1 key argument', expr.span, frames); return 'Error'; }
          const kt = infer(args[0]!, scope, active, frames);
          if (kt === 'Error') return 'Error';
          if (!typeMatches(kt, sm.keyType)) { this.problem('E0405', `SmallMap.try_get expects key ${sm.keyType}, got ${kt}`, args[0]!.span, frames); return 'Error'; }
          return ['Bool', sm.valueType];
        }
        if (expr.kind === 'call' && expr.value?.endsWith('.try_get')) {
          const recvName = expr.value.slice(0, -8);
          const recvExpr: Expr = { kind: 'name', value: recvName, span: expr.span };
          const base = infer(recvExpr, scope, active, frames);
          if (base === 'Error') return 'Error';
          const sm = parseSmallMapType(base);
          if (!sm) { this.problem('E0412', `try_get requires SmallMap, got ${base}`, expr.span, frames); return 'Error'; }
          const args = expr.args ?? [];
          if (args.length !== 1) { this.problem('E0502', 'SmallMap.try_get expects 1 key argument', expr.span, frames); return 'Error'; }
          const kt = infer(args[0]!, scope, active, frames);
          if (kt === 'Error') return 'Error';
          if (!typeMatches(kt, sm.keyType)) { this.problem('E0405', `SmallMap.try_get expects key ${sm.keyType}, got ${kt}`, args[0]!.span, frames); return 'Error'; }
          return ['Bool', sm.valueType];
        }
        if (expr.kind !== 'call') {
          this.problem('E0125', 'tuple destructuring requires a multi-return builtin call (mul128_wide, add_carry, sub_carry, split, less_swap, tx_token_balance, map.try_get)', expr.span, frames);
          return 'Error';
        }
        const name = expr.value!, args = expr.args ?? [];
        if (name === 'mul128_wide') {
          if (args.length !== 2) { this.problem('E0502', 'mul128_wide expects two numeric/byte operands', expr.span, frames); return 'Error'; }
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if ((!isNumeric(a) && !acceptsBytes(a)) || (!isNumeric(b) && !acceptsBytes(b))) {
            const bad = (!isNumeric(a) && !acceptsBytes(a)) ? a : b;
            this.problem('E0405', 'mul128_wide expects Int/Amount or bytes operands', expr.span, frames, taggedHashHelp(bad, 'bytes')); return 'Error';
          }
          return ['Bytes(8192)', 'Bytes(8192)'];
        }
        if (name === 'add_carry' || name === 'sub_carry') {
          if (args.length !== 3) { this.problem('E0502', `${name} expects a, b, and carry/borrow Int`, expr.span, frames); return 'Error'; }
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames), cIn = infer(args[2]!, scope, active, frames);
          if (a === 'Error' || b === 'Error' || cIn === 'Error') return 'Error';
          if ((!isNumeric(a) && !acceptsBytes(a)) || (!isNumeric(b) && !acceptsBytes(b)) || cIn !== 'Int') {
            const bad = (!isNumeric(a) && !acceptsBytes(a)) ? a : (!isNumeric(b) && !acceptsBytes(b)) ? b : cIn;
            this.problem('E0405', `${name} expects Int/Amount/bytes operands and Int carry`, expr.span, frames, taggedHashHelp(bad, 'bytes')); return 'Error';
          }
          return ['Bytes(8192)', 'Int'];
        }
        if (name === 'split') {
          if (args.length !== 2) { this.problem('E0502', 'split expects bytes value and Int offset', expr.span, frames); return 'Error'; }
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') { this.problem('E0405', 'split expects bytes and Int offset', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {}); return 'Error'; }
          return ['Bytes(8192)', 'Bytes(8192)'];
        }
        if (name === 'less_swap') {
          if (args.length !== 2) { this.problem('E0502', 'less_swap expects two byte values', expr.span, frames); return 'Error'; }
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || !acceptsBytes(b)) { this.problem('E0405', 'less_swap expects byte values', expr.span, frames, taggedHashHelp(!acceptsBytes(a) ? a : b, 'bytes')); return 'Error'; }
          return [a === b ? a : 'Bytes(8192)', a === b ? b : 'Bytes(8192)'];
        }
        if (name === 'tx_token_balance') {
          if (args.length !== 1) { this.problem('E0502', 'tx_token_balance expects TokenId', expr.span, frames); return 'Error'; }
          const a = infer(args[0]!, scope, active, frames);
          if (a === 'Error') return 'Error';
          if (!acceptsTokenId(a)) {
            this.problem('E0405', `tx_token_balance expects TokenId, got ${a}`, args[0]!.span, frames, taggedHashHelp(a, 'TokenId'));
            return 'Error';
          }
          return ['Amount', 'Amount'];
        }
        this.problem('E0125', `function ${name} does not return a 2-tuple`, expr.span, frames);
        return 'Error';
      };
      const inferBlock = (body: HelperStmt[], scope: Env, active: string[], frames: Frame[], returning: boolean): Checked => {
        const introduced: string[] = [];
        try {
          for (const stmt of body) {
            if (stmt.kind === 'let') {
              if (scope.has(stmt.name)) return this.problem('E0208', `let ${stmt.name} shadows a binding`, stmt.nameSpan, frames);
              const t = infer(stmt.expr, scope, active, frames);
              if (t === 'Error') return 'Error';
              if (!typeMatches(t, stmt.type)) return this.problem('E0414', `let ${stmt.name} expects ${stmt.type}, got ${t}`, stmt.expr.span, frames, taggedHashHelp(t, stmt.type));
              scope.set(stmt.name, { kind: 'local', type: stmt.type, index: -1 });
              introduced.push(stmt.name);
            } else if (stmt.kind === 'let_tuple') {
              const [va, vb] = stmt.variables;
              if (scope.has(va!.name)) return this.problem('E0208', `let ${va!.name} shadows a binding`, va!.span, frames);
              if (scope.has(vb!.name)) return this.problem('E0208', `let ${vb!.name} shadows a binding`, vb!.span, frames);
              const pair = inferTupleCall(stmt.expr, scope, active, frames);
              if (pair === 'Error') return 'Error';
              scope.set(va!.name, { kind: 'local', type: pair[0], index: -1 });
              scope.set(vb!.name, { kind: 'local', type: pair[1], index: -1 });
              introduced.push(va!.name, vb!.name);
            } else if (stmt.kind === 'require') {
              for (const part of conjuncts(stmt.expr)) {
                const t = infer(part, scope, active, frames);
                if (t === 'Error') return 'Error';
                if (t !== 'Bool') return this.problem('E0404', `require requires Bool, got ${t}`, part.span, frames);
              }
            } else if (stmt.kind === 'if') {
              const t = infer(stmt.expr, scope, active, frames);
              if (t === 'Error') return 'Error';
              if (t !== 'Bool') return this.problem('E0404', `if requires Bool, got ${t}`, stmt.expr.span, frames);
              if (inferBlock(stmt.then, scope, active, frames, false) === 'Error') return 'Error';
              if (inferBlock(stmt.otherwise, scope, active, frames, false) === 'Error') return 'Error';
            } else {
              if (!returning) return this.problem('E0123', 'return must be the final statement of the helper', stmt.span, frames);
              return infer(stmt.expr, scope, active, frames);
            }
          }
          if (returning) return this.problem('E0123', 'helper must end with return', body.at(-1)?.span, frames);
          return 'Bool';
        } finally { for (const name of introduced) scope.delete(name); }
      };
      const infer = (expr: Expr, scope: Env, active: string[] = [], frames: Frame[] = []): Checked => {
        if (++inferenceVisits > MAX_INFERENCE_VISITS) this.fatal('E0704', 'type inference visit budget exceeded', expr.span, frames);
        if (expr.kind === 'number') { const n = BigInt(expr.value!); if (n < INT_MIN || n >= INT_MAX) return this.problem('E0413', INT_RANGE, expr.span, frames); return 'Int'; }
        if (expr.kind === 'bool') return 'Bool';
        if (expr.kind === 'string') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
            return this.problem('E0145', 'string literals require compiler edition "2026.4"', expr.span, frames, {
              help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
            });
          }
          const len = utf8Encoder.encode(expr.value!).length;
          if (len > MAX_ELEMENT_BYTES_2026_4) return this.problem('E0707', `string literal exceeds ${MAX_ELEMENT_BYTES_2026_4} UTF-8 bytes`, expr.span, frames);
          return `String(${Math.max(1, len)})`;
        }
        if (expr.kind === 'struct_lit') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
            return this.problem('E0145', 'struct literals require compiler edition "2026.4"', expr.span, frames, {
              help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
            });
          }
          const structDecl = this.program.structs?.get(expr.value!);
          if (!structDecl) return this.problem('E0103', `unknown struct ${expr.value}`, expr.span, frames);
          if (expr.base) {
            const bt = infer(expr.base, scope, active, frames);
            if (bt === 'Error') return 'Error';
            if (bt !== structDecl.name) return this.problem('E0405', `struct update base expects ${structDecl.name}, got ${bt}`, expr.base.span, frames);
          }
          const seen = new Set<string>();
          for (const f of expr.fields ?? []) {
            if (seen.has(f.name)) return this.problem('E0201', `duplicate field ${f.name} in ${structDecl.name} literal`, f.span, frames);
            seen.add(f.name);
            const declField = structDecl.fields.find(df => df.name === f.name);
            if (!declField) return this.problem('E0412', `unknown field ${f.name} on struct ${structDecl.name}`, f.span, frames);
            const ft = infer(f.expr, scope, active, frames);
            if (ft === 'Error') return 'Error';
            if (!typeMatches(ft, declField.type)) {
              return this.problem('E0405', `${structDecl.name}.${f.name} expects ${declField.type}, got ${ft}`, f.expr.span, frames, taggedHashHelp(ft, declField.type));
            }
          }
          if (!expr.base) {
            for (const df of structDecl.fields) {
              if (!seen.has(df.name)) return this.problem('E0502', `missing field ${df.name} in ${structDecl.name} literal`, expr.span, frames);
            }
          }
          return structDecl.name;
        }
        if (expr.kind === 'name') {
          // Edition 2026.4: Enum variant `Role.Admin` or `m::Role.Admin`
          if (expr.value!.includes('.')) {
            const dotParts = expr.value!.split('.');
            const enumDecl = dotParts.length === 2 ? this.program.enums?.get(dotParts[0]!) : undefined;
            if (enumDecl) {
              if (!enumDecl.variants.some(v => v.name === dotParts[1])) {
                return this.problem('E0412', `unknown variant ${dotParts[1]} on enum ${enumDecl.name}`, expr.span, frames);
              }
              return enumDecl.name;
            }
            // Edition 2026.4: Struct field chain `x.field` or `x.a.b`
            const head = scope.get(dotParts[0]!);
            if (head) {
              let curType: ValueType | 'Error' = head.kind === 'substitute' ? infer(head.expr, head.env, active, head.frames) : head.type;
              if (curType === 'Error') return 'Error';
              if (this.program.structs?.has(curType)) {
                for (let di = 1; di < dotParts.length; di++) {
                  const stDecl = this.program.structs?.get(curType);
                  if (!stDecl) return this.problem('E0412', `cannot access .${dotParts[di]} on ${curType}`, expr.span, frames);
                  const field = stDecl.fields.find(f => f.name === dotParts[di]);
                  if (!field) return this.problem('E0412', `unknown field .${dotParts[di]} on struct ${stDecl.name}`, expr.span, frames);
                  curType = field.type;
                }
                return curType;
              }
            }
          }
          if (expr.value === 'this.root') return c.kind === 'token' ? 'TokenId' : 'ContractRootHash';
          if (expr.value === 'this.input_index') return 'Int';
          if (expr.value === 'this.active_branch_index') return 'Int';
          if (expr.value === 'tx.id') return txIdType;
          if (expr.value === 'tx.chain_id') return chainIdType;
          if (expr.value === 'tx.mint_count') return 'Int';
          if (expr.value === 'tx.read_count') {
            if (!editionAtLeast(this.resolvedEdition, '2026.5')) return this.problem('E0145', 'tx.read_count requires compiler edition "2026.5"', expr.span, frames, { help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`' });
            return 'Int';
          }
          if (expr.value === 'this.coin.token_id') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return 'TokenId'; }
          if (expr.value === 'this.coin.value') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return 'Amount'; }
          if (expr.value === 'this.coin.txid') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return txIdType; }
          if (expr.value === 'this.coin.vout') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return 'Int'; }
          if (expr.value === 'this.coin.path_index') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return 'Int'; }
          if (expr.value === 'this.coin.flags') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return 'Int'; }
          if (expr.value === 'this.coin.state_root') { if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames); return stateRootType; }
          const dot = expr.value!.split('.');
          const recordFields = ['token_id', 'value', 'is_spend', 'txid', 'vout', 'path_index', 'flags', 'state_root'];
          const coinFields = ['token_id', 'value', 'txid', 'vout', 'path_index', 'flags', 'state_root'];
          if ((dot.length === 2 && recordFields.includes(dot[1]!)) || (dot.length === 3 && dot[1] === 'coin' && coinFields.includes(dot[2]!))) {
            const v = scope.get(dot[0]!);
            if (!v || v.kind !== 'local' || (v.type !== 'InputIndex' && v.type !== 'OutputIndex')) return this.problem('E0305', `unbound record ${dot[0]}`, expr.span, frames, this.hint(dot[0]!, scope));
            if (dot.length === 3 && v.type !== 'InputIndex') return this.problem('E0412', 'coin field requires input', expr.span, frames);
            const field = dot.at(-1)!;
            if (field === 'is_spend') { if (v.type !== 'InputIndex') return this.problem('E0412', 'is_spend requires input', expr.span, frames); return 'Bool'; }
            if (field === 'txid' || field === 'vout' || field === 'path_index') {
              if (v.type !== 'InputIndex') return this.problem('E0412', `${field} requires input`, expr.span, frames);
              return field === 'txid' ? txIdType : 'Int';
            }
            if (field === 'flags') return 'Int';
            if (field === 'state_root') return stateRootType;
            return field === 'token_id' ? 'TokenId' : 'Amount';
          }
          const v = scope.get(expr.value!);
          if (!v) {
            if (opts.bodyLocalNames?.has(expr.value!)) {
              return this.problem('E0421', `wallet clause cannot reference body-local variable "${expr.value}"`, expr.span, frames);
            }
            return this.problem('E0301', `unbound name ${expr.value}`, expr.span, frames, this.hint(expr.value!, scope));
          }
          return v.kind === 'substitute' ? infer(v.expr, v.env, active, v.frames) : v.type;
        }
        if (expr.kind === 'unary') {
          if (expr.value === '-' && expr.right?.kind === 'number') { const n = -BigInt(expr.right.value!); if (n < INT_MIN || n >= INT_MAX) return this.problem('E0413', INT_RANGE, expr.span, frames); return 'Int'; }
          if (expr.value === '~') {
            if (!editionAtLeast(this.resolvedEdition, '2026.5')) {
              return this.problem('E0145', 'bitwise operator ~ requires compiler edition "2026.5"', expr.span, frames, {
                help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
              });
            }
            const t = infer(expr.right!, scope, active, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `~ expects bytes, got ${t}`, expr.right!.span, frames, taggedHashHelp(t, 'bytes'));
            return t === 'Bytes8' || t === 'Bytes32' ? t : 'Bytes(8192)';
          }
          const t = infer(expr.right!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if ((expr.value === '!' && t === 'Bool') || (expr.value === '-' && t === 'Int')) return t;
          return this.problem('E0402', `invalid unary ${expr.value} on ${t}`, expr.span, frames);
        }
        if (expr.kind === 'index') {
          const target = expr.left!;
          if (target.kind !== 'name' || (target.value !== 'tx.inputs' && target.value !== 'tx.outputs' && target.value !== 'tx.reads')) {
            return this.problem('E0412', 'indexing is only supported on tx.inputs[...] and tx.outputs[...]', target.span, frames, {
              labels: [{ span: target.span, message: 'expected tx.inputs or tx.outputs here', primary: true }],
            });
          }
          if (target.value === 'tx.reads' && !editionAtLeast(this.resolvedEdition, '2026.5')) {
            return this.problem('E0145', 'tx.reads requires compiler edition "2026.5"', target.span, frames, { help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`' });
          }
          const idx = infer(expr.right!, scope, active, frames);
          if (idx === 'Error') return 'Error';
          if (idx !== 'Int') {
            return this.problem('E0405', `index must be Int, got ${idx}`, expr.right!.span, frames, {
              labels: [{ span: expr.right!.span, message: `expected Int index, found ${idx}`, primary: true }],
            });
          }
          return target.value === 'tx.inputs' ? 'InputIndex' : target.value === 'tx.reads' ? 'ReadIndex' : 'OutputIndex';
        }
        if (expr.kind === 'member') {
          const base = infer(expr.left!, scope, active, frames);
          if (base === 'Error') return 'Error';
          if (base === 'ReadIndex') {
            const read = readFields[expr.value!];
            if (!read) return this.problem('E0412', `unknown field .${expr.value} on a read coin`, expr.span, frames);
            return read[1];
          }
          const stDecl = this.program.structs?.get(base);
          if (stDecl) {
            const field = stDecl.fields.find(f => f.name === expr.value);
            if (!field) return this.problem('E0412', `unknown field .${expr.value} on struct ${stDecl.name}`, expr.span, frames);
            return field.type;
          }
          if (base !== 'InputIndex' && base !== 'OutputIndex') {
            return this.problem('E0412', `cannot access .${expr.value} on ${base}`, expr.span, frames, {
              labels: [{ span: expr.left!.span, message: `expression has type ${base}`, primary: true }],
            });
          }
          const field = expr.value!;
          const onCoin = expr.left!.kind === 'member' && expr.left!.value === 'coin';
          if (field === 'coin') {
            if (base !== 'InputIndex' || onCoin) return this.problem('E0412', 'coin field requires an input', expr.span, frames);
            return 'InputIndex';
          }
          if (field === 'is_spend') {
            if (base !== 'InputIndex' || onCoin) return this.problem('E0412', 'is_spend requires an input', expr.span, frames);
            return 'Bool';
          }
          if (field === 'txid' || field === 'vout' || field === 'path_index') {
            if (base !== 'InputIndex') return this.problem('E0412', `${field} requires an input`, expr.span, frames);
            return field === 'txid' ? txIdType : 'Int';
          }
          if (field === 'flags') return 'Int';
          if (field === 'state_root') return stateRootType;
          if (field === 'token_id') return 'TokenId';
          if (field === 'value') return 'Amount';
          return this.problem('E0412', `unknown field .${field} on ${base}`, expr.span, frames);
        }
        if (expr.kind === 'member_call') {
          const base = infer(expr.left!, scope, active, frames);
          if (base === 'Error') return 'Error';
          if (base === 'ReadIndex') {
            const method = readMethods[expr.value!], margs = expr.args ?? [];
            if (!method) return this.problem('E0412', `unknown method .${expr.value}(...) on a read coin`, expr.span, frames);
            if (margs.length !== (method[1] ? 1 : 0) || (method[1] && infer(margs[0]!, scope, active, frames) !== 'Int')) {
              return this.problem('E0405', `${expr.value} expects ${method[1] ? 'one Int index' : 'no arguments'}`, expr.span, frames);
            }
            return method[2];
          }
          const mname = expr.value!, margs = expr.args ?? [];
          // Edition 2026.4: struct `.pack()`, SmallMap methods, MerkleMap methods
          const stDecl = this.program.structs?.get(base);
          if (stDecl) {
            if (mname === 'pack') {
              if (margs.length !== 0) return this.problem('E0502', `${stDecl.name}.pack() takes no arguments`, expr.span, frames);
              const layout = computeStructLayout(stDecl, this.program.enums, this.program.structs);
              return `Bytes(${Math.max(1, layout.maxSize)})`;
            }
            return this.problem('E0412', `unknown method .${mname}(...) on struct ${stDecl.name}`, expr.span, frames);
          }
          const sm = parseSmallMapType(base);
          if (sm) {
            if (mname === 'len') {
              if (margs.length !== 0) return this.problem('E0502', 'SmallMap.len() takes no arguments', expr.span, frames);
              return 'Int';
            }
            if (mname === 'has' || mname === 'get' || mname === 'delete') {
              if (margs.length !== 1) return this.problem('E0502', `SmallMap.${mname} expects 1 key argument`, expr.span, frames);
              const kt = infer(margs[0]!, scope, active, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, sm.keyType)) return this.problem('E0405', `SmallMap.${mname} expects key ${sm.keyType}, got ${kt}`, margs[0]!.span, frames);
              return mname === 'has' ? 'Bool' : mname === 'get' ? sm.valueType : base;
            }
            if (mname === 'try_get') {
              return this.problem('E0125', 'SmallMap.try_get returns a 2-tuple; bind it with `let (ok, v) = map.try_get(k);`', expr.span, frames);
            }
            if (mname === 'set') {
              if (margs.length !== 2) return this.problem('E0502', 'SmallMap.set expects key and value arguments', expr.span, frames);
              const kt = infer(margs[0]!, scope, active, frames);
              const vt = infer(margs[1]!, scope, active, frames);
              if (kt === 'Error' || vt === 'Error') return 'Error';
              if (!typeMatches(kt, sm.keyType)) return this.problem('E0405', `SmallMap.set expects key ${sm.keyType}, got ${kt}`, margs[0]!.span, frames);
              if (!typeMatches(vt, sm.valueType)) return this.problem('E0405', `SmallMap.set expects value ${sm.valueType}, got ${vt}`, margs[1]!.span, frames);
              return base;
            }
            return this.problem('E0412', `unknown method .${mname}(...) on ${base}`, expr.span, frames);
          }
          const mm = parseMerkleMapType(base);
          if (mm) {
            if (mname === 'verify' || mname === 'insert' || mname === 'delete') {
              if (margs.length !== 4) return this.problem('E0502', `MerkleMap.${mname} expects (key, value, mask, siblings)`, expr.span, frames);
              const kt = infer(margs[0]!, scope, active, frames);
              const vt = infer(margs[1]!, scope, active, frames);
              const mt = infer(margs[2]!, scope, active, frames);
              const st = infer(margs[3]!, scope, active, frames);
              if (kt === 'Error' || vt === 'Error' || mt === 'Error' || st === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.${mname} expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              if (!typeMatches(vt, mm.valueType)) return this.problem('E0405', `MerkleMap.${mname} expects value ${mm.valueType}, got ${vt}`, margs[1]!.span, frames);
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.${mname} expects Bytes32 mask, got ${mt}`, margs[2]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.${mname} expects bytes siblings, got ${st}`, margs[3]!.span, frames);
              return mname === 'verify' ? 'Bool' : base;
            }
            if (mname === 'is_absent') {
              if (margs.length !== 3) return this.problem('E0502', 'MerkleMap.is_absent expects (key, mask, siblings)', expr.span, frames);
              const kt = infer(margs[0]!, scope, active, frames);
              const mt = infer(margs[1]!, scope, active, frames);
              const st = infer(margs[2]!, scope, active, frames);
              if (kt === 'Error' || mt === 'Error' || st === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.is_absent expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.is_absent expects Bytes32 mask, got ${mt}`, margs[1]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.is_absent expects bytes siblings, got ${st}`, margs[2]!.span, frames);
              return 'Bool';
            }
            if (mname === 'update') {
              if (margs.length !== 5) return this.problem('E0502', 'MerkleMap.update expects (key, old_v, new_v, mask, siblings)', expr.span, frames);
              const kt = infer(margs[0]!, scope, active, frames);
              const ovt = infer(margs[1]!, scope, active, frames);
              const nvt = infer(margs[2]!, scope, active, frames);
              const mt = infer(margs[3]!, scope, active, frames);
              const st = infer(margs[4]!, scope, active, frames);
              if (kt === 'Error' || ovt === 'Error' || nvt === 'Error' || mt === 'Error' || st === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.update expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              if (!typeMatches(ovt, mm.valueType)) return this.problem('E0405', `MerkleMap.update expects old_v ${mm.valueType}, got ${ovt}`, margs[1]!.span, frames);
              if (!typeMatches(nvt, mm.valueType)) return this.problem('E0405', `MerkleMap.update expects new_v ${mm.valueType}, got ${nvt}`, margs[2]!.span, frames);
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.update expects Bytes32 mask, got ${mt}`, margs[3]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.update expects bytes siblings, got ${st}`, margs[4]!.span, frames);
              return base;
            }
            return this.problem('E0412', `unknown method .${mname}(...) on ${base}`, expr.span, frames);
          }
          if (base !== 'InputIndex' && base !== 'OutputIndex') {
            return this.problem('E0412', `cannot call .${expr.value}(...) on ${base}`, expr.span, frames, {
              labels: [{ span: expr.left!.span, message: `expression has type ${base}`, primary: true }],
            });
          }
          if (['branch', 'branch_count', 'path', 'path_count'].includes(mname)) {
            const indexed = mname === 'branch' || mname === 'path';
            const pathRead = mname === 'path' || mname === 'path_count';
            if (margs.length !== (indexed ? 1 : 0) || (indexed && infer(margs[0]!, scope, active, frames) !== 'Int')) {
              return this.problem('E0405', `${mname} expects ${indexed ? 'one Int index' : 'no arguments'}`, expr.span, frames);
            }
            return indexed ? (pathRead ? 'Bytes(8192)' : 'Bytes32') : 'Int';
          }
          if (['requires_branch', 'exclusive_branch', 'continues_branch'].includes(mname)) {
            if (mname !== 'requires_branch' && base !== 'OutputIndex') {
              return this.problem('E0412', `${mname} requires an output`, expr.span, frames);
            }
            if (margs.length !== 1) return this.problem('E0412', `${mname} expects one root argument`, expr.span, frames);
            const arg = infer(margs[0]!, scope, active, frames);
            if (arg === 'Error') return 'Error';
            if (!acceptsBranchRoot(arg)) {
              return this.problem('E0412', `${mname} expects a BranchRoot or ContractRootHash, got ${arg}`,
                margs[0]!.span, frames, taggedHashHelp(arg, 'BranchRoot'));
            }
            return 'Bool';
          }
          return this.problem('E0412', `unknown method .${mname}(...) on ${base}`, expr.span, frames);
        }
        if (expr.kind === 'binary') {
          if (expr.value === '&' || expr.value === '|' || expr.value === '^') {
            if (!editionAtLeast(this.resolvedEdition, '2026.5')) {
              return this.problem('E0145', `bitwise operator ${expr.value} requires compiler edition "2026.5"`, expr.span, frames, {
                help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
              });
            }
            const a = infer(expr.left!, scope, active, frames), b = infer(expr.right!, scope, active, frames);
            if (a === 'Error' || b === 'Error') return 'Error';
            if (!acceptsBytes(a) || !acceptsBytes(b)) {
              const bad = !acceptsBytes(a) ? a : b;
              return this.problem('E0405', `${expr.value} expects byte values, got ${bad}`, !acceptsBytes(a) ? expr.left!.span : expr.right!.span, frames, taggedHashHelp(bad, 'bytes'));
            }
            const wa = fixedBitwiseWidth(a), wb = fixedBitwiseWidth(b);
            if (wa !== undefined && wb !== undefined && wa !== wb) {
              return this.problem('E0405', `mismatched fixed-width bitwise operands ${a} ${expr.value} ${b}`, expr.span, frames);
            }
            return a === 'Bytes8' && b === 'Bytes8' ? 'Bytes8' : a === 'Bytes32' && b === 'Bytes32' ? 'Bytes32' : 'Bytes(8192)';
          }
          const a = infer(expr.left!, scope, active, frames), b = infer(expr.right!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if ((expr.value === '==' || expr.value === '!=') && comparable(a, b, this.resolvedEdition)) return 'Bool';
          if (a !== b && !(isNumeric(a) && isNumeric(b))) {
            return this.problem('E0401', `binary type mismatch ${a}, ${b}`, expr.span, frames, {
              ...((expr.value === '==' || expr.value === '!=') ? taggedHashCompareHelp(a, b) : {}),
              labels: [
                { span: expr.left!.span, message: `left operand has type ${a}` },
                { span: expr.right!.span, message: `right operand has type ${b}`, primary: true },
              ],
            });
          }
          if (expr.value === '==' || expr.value === '!=') return 'Bool';
          if (['+', '-', '*', '/', '%'].includes(expr.value!) && isNumeric(a) && isNumeric(b)) return a === 'Amount' || b === 'Amount' ? 'Amount' : 'Int';
          if (['<', '>', '<=', '>='].includes(expr.value!) && isNumeric(a) && isNumeric(b)) return 'Bool';
          if (['&&', '||'].includes(expr.value!) && a === 'Bool') return 'Bool';
          return this.problem('E0403', `invalid binary ${expr.value} on ${a}`, expr.span, frames, {
            labels: [
              { span: expr.left!.span, message: `left operand has type ${a}` },
              { span: expr.right!.span, message: `right operand has type ${b}`, primary: true },
            ],
          });
        }
        if (expr.kind !== 'call') return this.problem('E9001', 'unknown expression', expr.span, frames);
        const name = expr.value!, args = expr.args ?? [];
        // Edition 2026.4 static & dotted receiver calls:
        // SmallMap.empty(), MerkleMap.empty(), Struct.unpack(bytes), x.pack(), map.len()/has()/get()/set()/delete(), merkle.*
        if (name === 'SmallMap.empty') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) return this.problem('E0145', 'SmallMap.empty() requires compiler edition "2026.4"', expr.span, frames);
          if (args.length !== 0) return this.problem('E0502', 'SmallMap.empty() takes no arguments', expr.span, frames);
          if (expr.typeName) { this.validateTypeRef(expr.typeName, expr.span); return expr.typeName; }
          return SMALL_MAP_EMPTY_SENTINEL;
        }
        if (name === 'MerkleMap.empty') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) return this.problem('E0145', 'MerkleMap.empty() requires compiler edition "2026.4"', expr.span, frames);
          if (args.length !== 0) return this.problem('E0502', 'MerkleMap.empty() takes no arguments', expr.span, frames);
          if (expr.typeName) { this.validateTypeRef(expr.typeName, expr.span); return expr.typeName; }
          return MERKLE_MAP_EMPTY_SENTINEL;
        }
        if (name.includes('.')) {
          const lastDot = name.lastIndexOf('.');
          const recv = name.slice(0, lastDot);
          const method = name.slice(lastDot + 1);
          const structDecl = this.program.structs?.get(recv);
          if (structDecl && method === 'unpack') {
            if (args.length !== 1) return this.problem('E0502', `${structDecl.name}.unpack expects 1 bytes argument`, expr.span, frames);
            const at = infer(args[0]!, scope, active, frames);
            if (at === 'Error') return 'Error';
            if (!acceptsBytes(at)) return this.problem('E0405', `${structDecl.name}.unpack expects bytes, got ${at}`, args[0]!.span, frames);
            return structDecl.name;
          }
          // Delegate `x.pack()`, `map.len()`, `merkle.verify(...)`, etc. to `member_call` inference!
          if (!this.program.states?.has(recv) && !['this', 'this.coin'].includes(recv) && !['branch', 'branch_count', 'path', 'path_count', 'requires_branch', 'exclusive_branch', 'continues_branch'].includes(method)) {
            const rootName = recv.split('.')[0]!;
            const rootVar = scope.get(rootName);
            if (rootVar && rootVar.type !== 'InputIndex' && rootVar.type !== 'OutputIndex') {
              return infer({ kind: 'member_call', left: { kind: 'name', value: recv, span: expr.span }, value: method, args, span: expr.span }, scope, active, frames);
            }
          }
        }
        if (name === 'bytes32') {
          if (args.length !== 1) return this.problem('E0502', 'bytes32 expects one 32-byte hash argument', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Bytes32' && !isTaggedHashType(t)) {
            return this.problem('E0405', `bytes32 expects Bytes32 or a 32-byte tagged hash, got ${t}`, args[0]!.span, frames);
          }
          return 'Bytes32';
        }
        if (TAGGED_HASH_CONSTRUCTORS.has(name as ValueType)) {
          const target = name as ValueType;
          if (args.length !== 1) return this.problem('E0502', `${target} expects one Bytes32 argument`, expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Bytes32' && !typeMatches(t, target)) {
            return this.problem('E0405', `${target}(...) expects Bytes32${target === 'BranchRoot' ? ', BranchRoot, or ContractRootHash' : ` or ${target}`}, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, target));
          }
          return target;
        }
        if (name === 'num_bytes') {
          if (args.length !== 1 || infer(args[0]!, scope, active, frames) !== 'Int') return this.problem('E0405', 'num_bytes expects Int', expr.span, frames);
          return 'Bytes(16)';
        }
        if (name === 'check_lock' || name === 'check_sequence') {
          if (args.length !== 2 || args.some(arg => infer(arg, scope, active, frames) !== 'Int')) return this.problem('E0405', `${name} expects Int kind and bound`, expr.span, frames);
          return 'Bool';
        }
        if (['.branch','.branch_count','.path','.path_count'].some(suffix => name.endsWith(suffix))) {
          const path = name.split('.'), current = path.slice(0,-1).join('.') === 'this.coin', receiver = scope.get(path[0]!);
          if (current ? c.kind === 'token' : !(receiver?.kind === 'local' && ['InputIndex','OutputIndex'].includes(receiver.type) && (path.length === 2 || path.length === 3 && path[1] === 'coin' && receiver.type === 'InputIndex'))) return this.problem('E0412', 'branch/path read requires a spend coin or enumerated input/output', expr.span, frames);
          const branch = name.endsWith('.branch') || name.endsWith('.path'), pathRead = name.endsWith('.path') || name.endsWith('.path_count');
          if (args.length !== (branch ? 1 : 0) || branch && infer(args[0]!, scope, active, frames) !== 'Int') return this.problem('E0405', 'branch/path index must be Int; count takes no arguments', expr.span, frames);
          return branch ? (pathRead ? 'Bytes(8192)' : 'Bytes32') : 'Int';
        }
        if (name === 'leaf_hash') { if (args.length !== 1 || args[0]!.kind !== 'name' || args[0]!.value!.split('.').length !== 2) return this.problem('E0502', 'leaf_hash requires Contract.method', expr.span, frames); return 'MethodLeafHash'; }
        if (name === 'contract_root' || name === 'merkle_root') { if (args.length !== 1 || args[0]!.kind !== 'name' || args[0]!.value!.includes('.')) return this.problem('E0502', `${name} requires tree name`, expr.span, frames); return this.contract(args[0]!.value!, args[0]!.span).kind === 'token' ? 'TokenId' : 'ContractRootHash'; }
        if (name.endsWith('.requires_branch') || name.endsWith('.exclusive_branch') || name.endsWith('.continues_branch')) {
          const parts = name.split('.'), receiver = scope.get(parts[0]!);
          const inputPredicate = name.endsWith('.requires_branch') && receiver?.type === 'InputIndex';
          if (inputPredicate ? !(parts.length === 2 || parts.length === 3 && parts[1] === 'coin') : parts.length !== 2 || receiver?.type !== 'OutputIndex') return this.problem('E0412', 'branch predicate requires an enumerated input/output receiver', expr.span, frames);
          if (args.length !== 1) return this.problem('E0412', 'requires_branch expects output and contract root', expr.span, frames);
          const arg = infer(args[0]!, scope, active, frames); if (arg === 'Error') return 'Error';
          if (!acceptsBranchRoot(arg)) return this.problem('E0412', `requires_branch expects a BranchRoot or ContractRootHash, got ${arg}`,
            args[0]!.span, frames, taggedHashHelp(arg, 'BranchRoot'));
          return 'Bool';
        }
        if (name === 'checksig') { if (args.length !== 2) return this.problem('E0502', 'checksig expects Signature, PublicKey', expr.span, frames); const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames); if (a === 'Error' || b === 'Error') return 'Error'; if (a !== 'Signature' || b !== 'PublicKey') return this.problem('E0405', 'checksig expects Signature, PublicKey', expr.span, frames); return 'Bool'; }
        if (['sha256', 'hash256', 'blake3', 'keccak256'].includes(name) && this.hasBuiltin(name)) {
          if (args.length !== 1) return this.problem('E0502', `${name} expects one byte value`, expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `${name} expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          return 'Bytes32';
        }
        if (name === 'abs' || name === 'sqrt' || name === 'log') {
          if (args.length !== 1) return this.problem('E0502', `${name} expects one numeric argument`, expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!isNumeric(t)) return this.problem('E0405', `${name} expects Int or Amount`, expr.span, frames);
          return name === 'abs' ? t : 'Int';
        }
        if (name === 'min' || name === 'max') {
          if (args.length !== 2) return this.problem('E0502', `${name} expects two numeric arguments`, expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!isNumeric(a) || !isNumeric(b)) return this.problem('E0405', `${name} expects Int or Amount`, expr.span, frames);
          return a === 'Amount' || b === 'Amount' ? 'Amount' : 'Int';
        }
        if (name === 'mulpow2') {
          if (args.length !== 2) return this.problem('E0502', 'mulpow2 expects numeric value and Int exponent', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!isNumeric(a) || b !== 'Int') return this.problem('E0405', 'mulpow2 expects Int/Amount and Int', expr.span, frames);
          return a;
        }
        if ((name === 'mul_mod' || name === 'mod_exp' || name === 'mod_inv') && this.hasBuiltin(name)) {
          const arity = name === 'mod_inv' ? 2 : 3;
          const shape = name === 'mul_mod' ? 'a, b, modulus' : name === 'mod_exp' ? 'base, exponent, modulus' : 'a, modulus';
          if (args.length !== arity) return this.problem('E0502', `${name} expects ${shape}`, expr.span, frames);
          // Int operands, or byte strings holding a 16- to 1,024-byte N for
          // wide numbers. The result has the modulus's width and type.
          let result: ValueType = 'Int';
          for (const [i, arg] of args.entries()) {
            const t = infer(arg, scope, active, frames);
            if (t === 'Error') return 'Error';
            if (!isNumeric(t) && !acceptsBytes(t)) return this.problem('E0405', `${name} expects Int or byte-string numbers, got ${t}`, arg.span, frames);
            if (i === args.length - 1 && !isNumeric(t)) result = 'Bytes(8192)';
          }
          return result;
        }
        if (name === 'within') {
          if (args.length !== 3) return this.problem('E0502', 'within expects value, low, high', expr.span, frames);
          for (const arg of args) {
            const t = infer(arg, scope, active, frames);
            if (t === 'Error') return 'Error';
            if (!isNumeric(t)) return this.problem('E0405', 'within expects numeric arguments', arg.span, frames);
          }
          return 'Bool';
        }
        if (name === 'cat') {
          if (args.length !== 2) return this.problem('E0502', 'cat expects two byte values', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || !acceptsBytes(b)) {
            const bad = !acceptsBytes(a) ? a : b;
            const badSpan = !acceptsBytes(a) ? args[0]!.span : args[1]!.span;
            return this.problem('E0405', `cat expects byte values, got ${bad}`, badSpan, frames, taggedHashHelp(bad, 'bytes'));
          }
          return 'Bytes(8192)';
        }
        if (name === 'size' || name === 'bin2num') {
          if (args.length !== 1) return this.problem('E0502', `${name} expects one byte value`, expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `${name} expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          return 'Int';
        }
        if (name === 'num2bin') {
          if (args.length !== 2) return this.problem('E0502', 'num2bin expects numeric value and Int width', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!isNumeric(a) || b !== 'Int') return this.problem('E0405', 'num2bin expects Int/Amount and Int', expr.span, frames);
          return 'Bytes(8192)';
        }
        if (name === 'leaf_hash_bytes') {
          if (args.length !== 1) return this.problem('E0502', 'leaf_hash_bytes expects one byte value', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `leaf_hash_bytes expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          return 'Bytes32';
        }
        if (name === 'node_hash') {
          if (args.length !== 2) return this.problem('E0502', 'node_hash expects two Bytes32 values', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!comparable(a, 'Bytes32', this.resolvedEdition) || !comparable(b, 'Bytes32', this.resolvedEdition)) {
            const bad = !comparable(a, 'Bytes32', this.resolvedEdition) ? a : b;
            const badSpan = !comparable(a, 'Bytes32', this.resolvedEdition) ? args[0]!.span : args[1]!.span;
            return this.problem('E0405', `node_hash expects 32-byte hashes, got ${bad}`, badSpan, frames, taggedHashHelp(bad, 'Bytes32'));
          }
          return 'Bytes32';
        }
        if (name === 'checkmultisig') {
          const types: ValueType[] = [];
          for (const arg of args) { const t = infer(arg, scope, active, frames); if (t === 'Error') return 'Error'; types.push(t); }
          return this.multisigShape(types, expr, frames) ? 'Bool' : 'Error';
        }
        if (name === 'checkshrincs' && this.hasBuiltin(name)) {
          if (args.length !== 5) return this.problem('E0502', 'checkshrincs expects signature, message, context, key, mode', expr.span, frames);
          const types = args.map(arg => infer(arg, scope, active, frames));
          if (types.includes('Error')) return 'Error';
          const bad = types.findIndex((t, i) => (i === 4 ? t !== 'Int' : !acceptsBytes(t)));
          if (bad >= 0) return this.problem('E0405', 'checkshrincs expects bytes signature, bytes message, bytes context, bytes key, Int mode', args[bad]!.span, frames, taggedHashHelp(types[bad]!, bad === 4 ? 'Int' : 'bytes'));
          if (!shrincsAliasOk(args, scope, expr, frames)) return 'Error';
          return 'Bool';
        }
        if (name === 'checkdatasig') {
          if (args.length !== 4) return this.problem('E0502', 'checkdatasig expects signature, message, key, algorithm', expr.span, frames);
          if (this.mlDsaBelowEdition(args[3]!)) return this.problem('E0145', 'checkdatasig algorithms 4 to 6 (ML-DSA) require compiler edition "2026.5"', args[3]!.span, frames, {
            help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
          });
          if (this.shrincsBelowEdition(args[3]!)) return this.problem('E0145', 'checkdatasig algorithms 7 to 9 (SHRINCS) require compiler edition "2026.5"', args[3]!.span, frames, {
            help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
          });
          const s = infer(args[0]!, scope, active, frames), m = infer(args[1]!, scope, active, frames),
            k = infer(args[2]!, scope, active, frames), alg = infer(args[3]!, scope, active, frames);
          if (s === 'Error' || m === 'Error' || k === 'Error' || alg === 'Error') return 'Error';
          if (!acceptsBytes(s) || !acceptsBytes(m) || !acceptsBytes(k) || alg !== 'Int') {
            const bad = !acceptsBytes(s) ? s : !acceptsBytes(m) ? m : !acceptsBytes(k) ? k : alg;
            return this.problem('E0405', 'checkdatasig expects bytes signature, bytes message, bytes key, Int algorithm', expr.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          return 'Bool';
        }
        if (SCHEME_SIG_BUILTINS.has(name) && this.hasBuiltin(name)) {
          const layout = schemeLayout(name, args, scope, expr, frames);
          if (!layout) return 'Error';
          const operands = [...(layout.bitfield !== undefined ? [layout.bitfield] : []), ...layout.sigs,
            ...(layout.message !== undefined ? [layout.message] : []), ...layout.keys];
          for (const i of operands) {
            const t = infer(args[i]!, scope, active, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `${name} expects byte-string operands; argument ${i + 1} is ${t}`, args[i]!.span, frames, taggedHashHelp(t, 'bytes'));
          }
          for (const i of [args.length - 1, ...(name === 'checksig_with' ? [] : [args.length - 2])]) {
            if (infer(args[i]!, scope, active, frames) !== 'Int') return this.problem('E0405', `${name}'s m and scheme are Int constants`, args[i]!.span, frames);
          }
          return 'Bool';
        }
        if (name === 'sighash') {
          if (args.length !== 1) return this.problem('E0502', 'sighash expects Int mode', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Int') return this.problem('E0405', 'sighash expects Int mode', expr.span, frames);
          return sigHashType;
        }
        if ((name === 'bls_g1_msm' || name === 'bls_pairing_check') && this.hasBuiltin(name)) {
          const msm = name === 'bls_g1_msm', cap = msm ? 64 : 16;
          if (args.length < 2 || args.length % 2 || args.length > 2 * cap) return this.problem('E0502', msm ? 'bls_g1_msm expects 1 to 64 (point, scalar) pairs' : 'bls_pairing_check expects 1 to 16 (G1 point, G2 point) pairs', expr.span, frames);
          for (const arg of args) {
            const t = infer(arg, scope, active, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `${name} operands must be bytes, got ${t}`, arg.span, frames, taggedHashHelp(t, 'bytes'));
          }
          return msm ? 'Bytes(48)' : 'Bool';
        }
        if (name === 'state_hash') {
          if (args.length > 64) return this.problem('E0502', 'state_hash accepts at most 64 items', expr.span, frames);
          for (const arg of args) {
            const t = infer(arg, scope, active, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `state_hash items must be bytes, got ${t}`, arg.span, frames, taggedHashHelp(t, 'bytes'));
          }
          return stateRootType;
        }
        if (name === 'state_verify') {
          if (c.kind === 'token') return this.problem('E0411', 'state_verify requires a spend method', expr.span, frames);
          if (args.length !== 1) return this.problem('E0502', 'state_verify expects StateRoot', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsStateRoot(t)) {
            return this.problem('E0405', `state_verify expects StateRoot, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'StateRoot'));
          }
          return 'Bool';
        }
        if (name === 'enforce_output') {
          if (args.length !== 2) return this.problem('E0502', 'enforce_output expects template bytes and Int claim', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') return this.problem('E0405', 'enforce_output expects bytes template and Int claim', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {});
          return 'Bool';
        }
        if (name === 'tx_token_in' || name === 'tx_token_out') {
          if (args.length !== 1) return this.problem('E0502', `${name} expects TokenId`, expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsTokenId(t)) {
            return this.problem('E0405', `${name} expects TokenId, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'TokenId'));
          }
          return 'Amount';
        }
        if (name === 'bit_not') {
          if (args.length !== 1) return this.problem('E0502', 'bit_not expects one byte value', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `bit_not expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          return editionAtLeast(this.resolvedEdition, '2026.5') && (t === 'Bytes8' || t === 'Bytes32') ? t : 'Bytes(8192)';
        }
        if (name === 'bit_and' || name === 'bit_or' || name === 'bit_xor') {
          if (args.length !== 2) return this.problem('E0502', `${name} expects two byte values`, expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || !acceptsBytes(b)) {
            const bad = !acceptsBytes(a) ? a : b;
            return this.problem('E0405', `${name} expects byte values, got ${bad}`, !acceptsBytes(a) ? args[0]!.span : args[1]!.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          if (editionAtLeast(this.resolvedEdition, '2026.5')) {
            const wa = fixedBitwiseWidth(a), wb = fixedBitwiseWidth(b);
            if (wa !== undefined && wb !== undefined && wa !== wb) {
              return this.problem('E0405', `mismatched fixed-width bitwise operands ${a} and ${b} in ${name}`, expr.span, frames);
            }
            if (a === 'Bytes8' && b === 'Bytes8') return 'Bytes8';
            if (a === 'Bytes32' && b === 'Bytes32') return 'Bytes32';
          }
          return 'Bytes(8192)';
        }
        if (name === 'bit_shl') {
          if (args.length !== 2) return this.problem('E0502', 'bit_shl expects bytes value and Int shift', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') return this.problem('E0405', 'bit_shl expects bytes and Int shift', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {});
          return editionAtLeast(this.resolvedEdition, '2026.5') && (a === 'Bytes8' || a === 'Bytes32') ? a : 'Bytes(8192)';
        }
        if (name === 'bit_shr' && this.hasBuiltin(name)) {
          if (args.length !== 2) return this.problem('E0502', 'bit_shr expects bytes value and Int shift', expr.span, frames);
          const a = infer(args[0]!, scope, active, frames), b = infer(args[1]!, scope, active, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') return this.problem('E0405', 'bit_shr expects bytes and Int shift', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {});
          return a === 'Bytes8' || a === 'Bytes32' ? a : 'Bytes(8192)';
        }
        if (name === 'bit64' && this.hasBuiltin(name)) {
          if (args.length !== 1) return this.problem('E0502', 'bit64 expects one Int square index', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Int') return this.problem('E0405', `bit64 expects Int, got ${t}`, args[0]!.span, frames);
          return 'Bytes8';
        }
        if (name === 'popcount' && this.hasBuiltin(name)) {
          if (args.length !== 1) return this.problem('E0502', 'popcount expects one byte value', expr.span, frames);
          const t = infer(args[0]!, scope, active, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `popcount expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          return 'Int';
        }
        if (name === 'merkle_root_sorted') {
          if (args.length !== 3) return this.problem('E0502', 'merkle_root_sorted expects leaf, proof, selector', expr.span, frames);
          const leaf = infer(args[0]!, scope, active, frames), proof = infer(args[1]!, scope, active, frames), sel = infer(args[2]!, scope, active, frames);
          if (leaf === 'Error' || proof === 'Error' || sel === 'Error') return 'Error';
          if (!comparable(leaf, 'Bytes32', this.resolvedEdition) || !acceptsBytes(proof) || sel !== 'Int') {
            const bad = !comparable(leaf, 'Bytes32', this.resolvedEdition) ? leaf : !acceptsBytes(proof) ? proof : sel;
            return this.problem('E0405', 'merkle_root_sorted expects Bytes32 leaf, bytes proof, Int selector', expr.span, frames, taggedHashHelp(bad, 'Bytes32'));
          }
          return 'Bytes32';
        }
        if (name === 'merkle_root_indexed') {
          if (args.length !== 4) return this.problem('E0502', 'merkle_root_indexed expects leaf, key, proof, selector', expr.span, frames);
          const leaf = infer(args[0]!, scope, active, frames), key = infer(args[1]!, scope, active, frames),
            proof = infer(args[2]!, scope, active, frames), sel = infer(args[3]!, scope, active, frames);
          if (leaf === 'Error' || key === 'Error' || proof === 'Error' || sel === 'Error') return 'Error';
          if (!comparable(leaf, 'Bytes32', this.resolvedEdition) || !acceptsBytes(key) || !acceptsBytes(proof) || sel !== 'Int') {
            const bad = !comparable(leaf, 'Bytes32', this.resolvedEdition) ? leaf : !acceptsBytes(key) ? key : !acceptsBytes(proof) ? proof : sel;
            return this.problem('E0405', 'merkle_root_indexed expects Bytes32 leaf, bytes key, bytes proof, Int selector', expr.span, frames, taggedHashHelp(bad, 'Bytes32'));
          }
          return 'Bytes32';
        }
        if (name === 'wots_pk' && this.hasBuiltin(name)) {
          if (args.length !== 5) return this.problem('E0502', 'wots_pk expects sig, msg, pk_seed, adrs_base, params', expr.span, frames);
          const sig = infer(args[0]!, scope, active, frames), msg = infer(args[1]!, scope, active, frames),
            pkSeed = infer(args[2]!, scope, active, frames), adrsBase = infer(args[3]!, scope, active, frames),
            params = infer(args[4]!, scope, active, frames);
          if (sig === 'Error' || msg === 'Error' || pkSeed === 'Error' || adrsBase === 'Error' || params === 'Error') return 'Error';
          if (!acceptsBytes(sig) || !acceptsBytes(msg) || !acceptsBytes(pkSeed) || !acceptsBytes(adrsBase) || params !== 'Int') {
            const bad = !acceptsBytes(sig) ? sig : !acceptsBytes(msg) ? msg : !acceptsBytes(pkSeed) ? pkSeed : !acceptsBytes(adrsBase) ? adrsBase : params;
            return this.problem('E0405', 'wots_pk expects bytes sig, bytes msg, bytes pk_seed, bytes adrs_base, Int params', expr.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          return 'Bytes(8192)';
        }
        if (name === 'tweak_merkle' && this.hasBuiltin(name)) {
          if (args.length !== 5) return this.problem('E0502', 'tweak_merkle expects leaf, auth_path, pk_seed, adrs_base, params', expr.span, frames);
          const leaf = infer(args[0]!, scope, active, frames), authPath = infer(args[1]!, scope, active, frames),
            pkSeed = infer(args[2]!, scope, active, frames), adrsBase = infer(args[3]!, scope, active, frames),
            params = infer(args[4]!, scope, active, frames);
          if (leaf === 'Error' || authPath === 'Error' || pkSeed === 'Error' || adrsBase === 'Error' || params === 'Error') return 'Error';
          if (!acceptsBytes(leaf) || !acceptsBytes(authPath) || !acceptsBytes(pkSeed) || !acceptsBytes(adrsBase) || params !== 'Int') {
            const bad = !acceptsBytes(leaf) ? leaf : !acceptsBytes(authPath) ? authPath : !acceptsBytes(pkSeed) ? pkSeed : !acceptsBytes(adrsBase) ? adrsBase : params;
            return this.problem('E0405', 'tweak_merkle expects bytes leaf, bytes auth_path, bytes pk_seed, bytes adrs_base, Int params', expr.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          return 'Bytes(8192)';
        }
        if (name.includes('.')) {
          const dotParts = name.split('.');
          const stateDecl = dotParts.length === 2 ? this.program.states?.get(dotParts[0]!) : undefined;
          if (stateDecl) {
            const sm = dotParts[1]!;
            if (sm !== 'hash' && sm !== 'verify' && sm !== 'matches') {
              return this.problem('E0302', `unknown state method ${name}; expected hash, verify, or matches`, expr.span, frames);
            }
            if (sm === 'verify' && c.kind === 'token') return this.problem('E0411', `${name} requires a spend method`, expr.span, frames);
            const offset = sm === 'matches' ? 1 : 0;
            if (args.length !== stateDecl.fields.length + offset) {
              return this.problem('E0502', `${name} expects ${stateDecl.fields.length + offset} argument(s), got ${args.length}`, expr.span, frames);
            }
            if (sm === 'matches') {
              const ioType = infer(args[0]!, scope, active, frames);
              if (ioType === 'Error') return 'Error';
              if (ioType !== 'OutputIndex' && ioType !== 'InputIndex') {
                return this.problem('E0405', `${name} first argument must be an input or output, got ${ioType}`, args[0]!.span, frames, {
                  labels: [{ span: args[0]!.span, message: `expected InputIndex or OutputIndex, found ${ioType}`, primary: true }],
                });
              }
            }
            for (let fi = 0; fi < stateDecl.fields.length; fi++) {
              const field = stateDecl.fields[fi]!;
              const argExpr = args[fi + offset]!;
              const actual = infer(argExpr, scope, active, frames);
              if (actual === 'Error') return 'Error';
              const ok = typeMatches(actual, field.type) || (isNumeric(actual) && isNumeric(field.type)) || comparable(actual, field.type, this.resolvedEdition);
              if (!ok) {
                return this.problem('E0405', `${stateDecl.name}.${field.name} expects ${field.type}, got ${actual}`, argExpr.span, frames, {
                  ...taggedHashHelp(actual, field.type),
                  labels: [{ span: argExpr.span, message: `expected ${field.type} for field '${field.name}', found ${actual}`, primary: true }],
                });
              }
            }
            return sm === 'hash' ? stateRootType : 'Bool';
          }
        }
        if (['mul128_wide', 'add_carry', 'sub_carry', 'split', 'less_swap', 'tx_token_balance'].includes(name)) {
          return this.problem('E0125', `${name} returns a 2-tuple; bind it with \`let (a, b) = ${name}(...);\``, expr.span, frames);
        }
        if (!this.hasBuiltin(name) && !this.program.helpers.has(name)) return this.editionBuiltin(name, expr, frames);
        const helper = this.program.helpers.get(name); if (!helper) return this.viewCall(name, expr, frames) ?? this.problem('E0302', `unknown function ${name}`, expr.span, frames, this.hint(name, scope));
        if (helper.params.length !== args.length) return this.problem('E0501', `helper ${name} arity mismatch`, expr.span, frames);
        if (active.includes(name) || active.length >= 16) this.fatal('E0503', `recursive helper ${name}`, expr.span, frames);
        const inner: Env = new Map();
        const next = [...frames, { name: helper.name, at: expr.span }];
        for (let i = 0; i < args.length; i++) {
          const p = helper.params[i]!, actual = infer(args[i]!, scope, active, frames);
          if (actual === 'Error') return 'Error';
          if (!typeMatches(actual, p.type)) return this.problem('E0406', `helper ${name}.${p.name} expects ${p.type}, got ${actual}`, args[i]!.span, frames, taggedHashHelp(actual, p.type));
          inner.set(p.name, { kind:'substitute', type:p.type, expr:args[i]!, env:scope, origin:expr.span, frames });
        }
        const result = inferBlock(helper.body, inner, [...active, name], next, true);
        if (result === 'Error') return 'Error';
        if (!typeMatches(result, helper.result)) return this.problem('E0407', `helper ${name} returns ${result}, declared ${helper.result}`, helperReturn(helper.body)?.expr.span ?? helper.span, next, taggedHashHelp(result, helper.result));
        return helper.result;
      };
      // Compile-time value of an Int expression built from literals, bound
      // constructor values and helper arguments, or undefined if it depends on
      // the witness or the transaction.
      const constInt = (expr: Expr, scope: Env, depth = 0): bigint | undefined => {
        if (depth > 64) return undefined;
        if (expr.kind === 'number') return BigInt(expr.value!);
        if (expr.kind === 'unary' && expr.value === '-') { const v = constInt(expr.right!, scope, depth + 1); return v === undefined ? undefined : -v; }
        if (expr.kind === 'name') {
          const v = scope.get(expr.value!);
          if (v?.kind === 'constant' && (v.type === 'Int' || v.type === 'Amount')) return decodedInt(v.data);
          if (v?.kind === 'substitute') return constInt(v.expr, v.env, depth + 1);
          return undefined;
        }
        if (expr.kind === 'binary' && ['+', '-', '*'].includes(expr.value!)) {
          const a = constInt(expr.left!, scope, depth + 1), b = constInt(expr.right!, scope, depth + 1);
          if (a === undefined || b === undefined) return undefined;
          return expr.value === '+' ? a + b : expr.value === '-' ? a - b : a * b;
        }
        return undefined;
      };
      // An empty byte string known at compile time: the literal "" or a constant
      // bound to no bytes.
      const isEmptyBytes = (expr: Expr, scope: Env, depth = 0): boolean => {
        if (depth > 64) return false;
        if (expr.kind === 'string') return expr.value === '';
        if (expr.kind !== 'name') return false;
        const v = scope.get(expr.value!);
        if (v?.kind === 'constant') return v.data.length === 0;
        if (v?.kind === 'substitute') return isEmptyBytes(v.expr, v.env, depth + 1);
        return false;
      };
      // The argument layout of checksig_with(sig, key, scheme),
      // checkmultisig_with(bitfield, sig_1..sig_m, key_1..key_n, m, scheme)
      // and checkdatamultisig(bitfield, sig_1..sig_m, message, key_1..key_n,
      // m, scheme): the scheme and m are compile-time constants, which fix
      // the opcode, n and the static charge.
      type SchemeLayout = { scheme: number; m: number; n: number; bitfield?: number; sigs: number[]; message?: number; keys: number[] };
      const schemeLayout = (name: string, args: Expr[], scope: Env, expr: Expr, frames: Frame[]): SchemeLayout | undefined => {
        const usage = name === 'checksig_with' ? 'checksig_with expects signature, key, scheme'
          : name === 'checkmultisig_with' ? 'checkmultisig_with expects bitfield, m signatures, n keys, m, scheme'
            : 'checkdatamultisig expects bitfield, m signatures, a 32-byte message, n keys, m, scheme';
        const minimum = name === 'checksig_with' ? 3 : name === 'checkmultisig_with' ? 5 : 6;
        if (name === 'checksig_with' ? args.length !== 3 : args.length < minimum) { this.problem('E0502', usage, expr.span, frames); return undefined; }
        const schemeArg = args[args.length - 1]!, scheme = constInt(schemeArg, scope);
        if (scheme === undefined || scheme < 0n || scheme > 9n) {
          this.problem('E0405', `${name}'s scheme must be a compile-time constant: 0 BIP340, 1 P-256, 2 Ed25519, 3 secp256k1 ECDSA, 4 ML-DSA-44, 5 ML-DSA-65, 6 ML-DSA-87, 7 SHRINCS, 8 SHRINCS stateful or 9 SHRINCS stateless`, schemeArg.span, frames);
          return undefined;
        }
        if (name === 'checksig_with') return { scheme: Number(scheme), m: 1, n: 1, sigs: [0], keys: [1] };
        const mArg = args[args.length - 2]!, mValue = constInt(mArg, scope);
        const fixed = name === 'checkmultisig_with' ? 3 : 4; // bitfield, [message,] m, scheme
        // n = args.length - fixed - m, so m <= n is 2m <= args.length - fixed.
        if (mValue === undefined || mValue < 1n || 2n * mValue > BigInt(args.length - fixed)) {
          this.problem('E0502', `${usage}: m must be a compile-time constant with 1 <= m <= n`, mArg.span, frames);
          return undefined;
        }
        const m = Number(mValue), n = args.length - fixed - m;
        if (n > 64) { this.problem('E0502', `${name} accepts at most 64 keys`, expr.span, frames); return undefined; }
        const sigs = Array.from({ length: m }, (_, i) => 1 + i);
        const first = name === 'checkmultisig_with' ? 1 + m : 2 + m;
        return { scheme: Number(scheme), m, n, bitfield: 0, sigs, ...(name === 'checkdatamultisig' ? { message: 1 + m } : {}),
          keys: Array.from({ length: n }, (_, i) => first + i) };
      };
      // checkshrincs(sig, msg, ctx, key, mode), the earlier spelling of
      // checkdatasig(sig, msg, key, 7 + mode): BIP 363 under the empty
      // context only, a constant mode 0, 1 or 2.
      const shrincsAliasOk = (args: Expr[], scope: Env, expr: Expr, frames: Frame[]): boolean => {
        if (!isEmptyBytes(args[2]!, scope)) {
          this.problem('E0405', 'checkshrincs takes only the empty context ""; SHRINCS checks run under the empty context', args[2]!.span, frames);
          return false;
        }
        const mode = constInt(args[4]!, scope);
        if (mode === undefined || mode < 0n || mode > 2n) {
          this.problem('E0405', 'checkshrincs mode must be a compile-time constant: 0 either kind, 1 stateful only, 2 stateless only', args[4]!.span, frames);
          return false;
        }
        return true;
      };
      // P01/P03 lock rules. A refund path whose lock can never be met would
      // strand the coin, so constant kinds and bounds are checked here.
      const lockProblem = (name: 'check_lock' | 'check_sequence', args: Expr[], scope: Env, span: Span, frames: Frame[]): boolean => {
        if (name === 'check_sequence' && c.kind === 'token') {
          this.problem('E0418', 'check_sequence needs a consuming input; a mint has none (P03)', span, frames); return true;
        }
        const kind = constInt(args[0]!, scope);
        if (kind === undefined) {
          this.problem('E0415', `${name} kind must be a compile-time constant: 1 (block height) or 2 (${name === 'check_lock' ? 'median time past' : '512-second units'})`, args[0]!.span, frames, { notes: ['a kind chosen by the witness would let the spender pick the clock'] });
          return true;
        }
        if (kind !== 1n && kind !== 2n) {
          this.problem('E0416', `${name} kind ${kind} is not a P01 lock kind; use 1 (block height) or 2 (${name === 'check_lock' ? 'median time past' : '512-second units'})`, args[0]!.span, frames, { notes: ['the method could never be spent'] });
          return true;
        }
        const bound = constInt(args[1]!, scope);
        if (bound === undefined) return false;
        let message: string | undefined;
        if (name === 'check_sequence') {
          if (bound < 0n || bound > 65535n) message = `check_sequence bound ${bound} is outside 0..65535, the relative delay a sequence can encode (P01)`;
        } else if (bound < 0n) message = `check_lock bound ${bound} is negative`;
        else if (bound > (1n << 56n) - 1n) message = `check_lock bound ${bound} exceeds the 56-bit lock_value (P01)`;
        else if (kind === 1n && bound > 0xffffffffn) message = `check_lock height ${bound} exceeds the largest u32 block height (P01)`;
        if (!message) return false;
        this.problem('E0417', message, args[1]!.span, frames, { notes: ['the method could never be spent'] });
        return true;
      };
      let emitBlock!: (body: HelperStmt[], scope: Env, origin: Span | undefined, frames: Frame[], returning: boolean) => Checked;
      let currentLoopDepth = 0;

      /**
       * Evaluate a struct expression into `F` unpacked stack slots `[f_0, ..., f_{F-1}]`
       * in declaration order (zero-cost multi-slot stack variables).
       */
      const emitStructUnpacked = (expr: Expr, scope: Env, origin: Span | undefined, frames: Frame[]): string | 'Error' => {
        if (expr.kind === 'struct_lit') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
            return this.problem('E0145', 'struct literals require compiler edition "2026.4"', expr.span, frames);
          }
          const structDecl = this.program.structs?.get(expr.value!);
          if (!structDecl) return this.problem('E0103', `unknown struct ${expr.value}`, expr.span, frames);
          const fieldInitMap = new Map<string, Expr>();
          for (const f of expr.fields ?? []) {
            if (fieldInitMap.has(f.name)) return this.problem('E0201', `duplicate field ${f.name} in ${structDecl.name} literal`, f.span, frames);
            if (!structDecl.fields.some(df => df.name === f.name)) return this.problem('E0412', `unknown field ${f.name} on struct ${structDecl.name}`, f.span, frames);
            fieldInitMap.set(f.name, f.expr);
          }
          let baseSlots: number[] | undefined;
          let tempBaseCount = 0;
          if (expr.base) {
            // Fast path: `..base` where `base` is an unpacked `struct_local` -> zero-cost PICK!
            const directBase = expr.base.kind === 'name' ? scope.get(expr.base.value!) : undefined;
            if (directBase?.kind === 'struct_local' && directBase.type === structDecl.name) {
              baseSlots = directBase.slots;
            } else {
              const bt = emitStructUnpacked(expr.base, scope, origin, frames);
              if (bt === 'Error') return 'Error';
              if (bt !== structDecl.name) return this.problem('E0405', `struct update base expects ${structDecl.name}, got ${bt}`, expr.base.span, frames);
              tempBaseCount = structDecl.fields.length;
              baseSlots = [];
              for (let i = 0; i < tempBaseCount; i++) baseSlots.push(emitter.height - tempBaseCount + i);
            }
          }
          for (let i = 0; i < structDecl.fields.length; i++) {
            const df = structDecl.fields[i]!;
            const initExpr = fieldInitMap.get(df.name);
            if (initExpr) {
              const ft = expression(initExpr, scope, origin, frames);
              if (ft === 'Error') return 'Error';
              if (!typeMatches(ft, df.type)) {
                return this.problem('E0405', `${structDecl.name}.${df.name} expects ${df.type}, got ${ft}`, initExpr.span, frames, taggedHashHelp(ft, df.type));
              }
            } else if (baseSlots) {
              emitPick(emitter, emitter.height - 1 - baseSlots[i]!, expr.span, origin);
            } else {
              return this.problem('E0502', `missing field ${df.name} in ${structDecl.name} literal`, expr.span, frames);
            }
          }
          // If we unpacked a temporary `..base`, remove those `tempBaseCount` slots from below the `F` new slots.
          if (tempBaseCount > 0) {
            const F = structDecl.fields.length;
            for (let k = 0; k < tempBaseCount; k++) {
              emitter.number(BigInt(F), expr.span, origin);
              emitter.op('ROLL', expr.span, origin, -1);
              emitter.op('DROP', expr.span, origin, -1);
            }
          }
          return structDecl.name;
        }
        if (expr.kind === 'call' && expr.value?.endsWith('.unpack')) {
          const sName = expr.value.slice(0, -7);
          const structDecl = this.program.structs?.get(sName);
          if (structDecl) {
            const args = expr.args ?? [];
            if (args.length !== 1) return this.problem('E0502', `${structDecl.name}.unpack expects 1 bytes argument`, expr.span, frames);
            const at = expression(args[0]!, scope, origin, frames);
            if (at === 'Error') return 'Error';
            if (!acceptsBytes(at)) return this.problem('E0405', `${structDecl.name}.unpack expects bytes, got ${at}`, args[0]!.span, frames);
            const layout = computeStructLayout(structDecl, this.program.enums, this.program.structs);
            emitUnpackStruct(emitter, layout, this.program.enums, expr.span, origin);
            return structDecl.name;
          }
        }
        if (expr.kind === 'name') {
          const v = scope.get(expr.value!);
          if (v?.kind === 'struct_local') {
            for (const slot of v.slots) {
              emitPick(emitter, emitter.height - 1 - slot, expr.span, origin);
            }
            return v.type;
          }
          if (v?.kind === 'substitute' && this.program.structs?.has(v.type)) {
            return emitStructUnpacked(v.expr, v.env, v.origin, v.frames);
          }
        }
        const t = expression(expr, scope, origin, frames);
        if (t === 'Error') return 'Error';
        const structDecl = this.program.structs?.get(t);
        if (!structDecl) return this.problem('E0405', `expected struct, got ${t}`, expr.span, frames);
        const layout = computeStructLayout(structDecl, this.program.enums, this.program.structs);
        emitUnpackStruct(emitter, layout, this.program.enums, expr.span, origin);
        return structDecl.name;
      };

      const expression = (expr: Expr, scope: Env, origin?: Span, frames: Frame[] = []): Checked => {
        emitter.frames = frames;
        if (expr.kind === 'number') {
          const n = BigInt(expr.value!); if (n < INT_MIN || n >= INT_MAX) return this.problem('E0413', INT_RANGE, expr.span, frames);
          emitter.number(n, expr.span, origin); return 'Int';
        }
        if (expr.kind === 'bool') { emitter.number(expr.value === 'true' ? 1n : 0n, expr.span, origin); return 'Bool'; }
        if (expr.kind === 'string') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) {
            return this.problem('E0145', 'string literals require compiler edition "2026.4"', expr.span, frames, {
              help: 'add `pragma edition "2026.4";` at the top of the file or pass `edition: "2026.4"`',
            });
          }
          const raw = utf8Encoder.encode(expr.value!);
          if (raw.length > MAX_ELEMENT_BYTES_2026_4) return this.problem('E0707', `string literal exceeds ${MAX_ELEMENT_BYTES_2026_4} UTF-8 bytes`, expr.span, frames);
          emitter.push(raw, expr.span, origin, true);
          return `String(${Math.max(1, raw.length)})`;
        }
        if (expr.kind === 'struct_lit') {
          const sName = emitStructUnpacked(expr, scope, origin, frames);
          if (sName === 'Error') return 'Error';
          const structDecl = this.program.structs!.get(sName)!;
          const layout = computeStructLayout(structDecl, this.program.enums, this.program.structs);
          emitPackStruct(emitter, layout, this.program.enums, expr.span, origin);
          return sName;
        }
        if (expr.kind === 'name') {
          // Edition 2026.4: Enum variant `Role.Admin` or struct field chain `x.field`
          if (expr.value!.includes('.')) {
            const dotParts = expr.value!.split('.');
            const enumDecl = dotParts.length === 2 ? this.program.enums?.get(dotParts[0]!) : undefined;
            if (enumDecl) {
              const vIdx = enumDecl.variants.findIndex(v => v.name === dotParts[1]);
              if (vIdx < 0) return this.problem('E0412', `unknown variant ${dotParts[1]} on enum ${enumDecl.name}`, expr.span, frames);
              emitter.number(BigInt(vIdx), expr.span, origin);
              return enumDecl.name;
            }
            const head = scope.get(dotParts[0]!);
            if (head) {
              const headType = head.kind === 'substitute' ? infer(head.expr, head.env, helperStack, head.frames) : head.type;
              if (headType !== 'Error' && this.program.structs?.has(headType)) {
                // Fast path: 1-level field access on an unpacked `struct_local` -> single PICK!
                if (dotParts.length === 2 && head.kind === 'struct_local') {
                  const stDecl = this.program.structs.get(head.type)!;
                  const fIdx = stDecl.fields.findIndex(f => f.name === dotParts[1]);
                  if (fIdx < 0) return this.problem('E0412', `unknown field .${dotParts[1]} on struct ${stDecl.name}`, expr.span, frames);
                  emitPick(emitter, emitter.height - 1 - head.slots[fIdx]!, expr.span, origin);
                  return stDecl.fields[fIdx]!.type;
                }
                // General path (nested fields, substitute, or packed struct arg/local)
                let curExpr: Expr = { kind: 'name', value: dotParts[0]!, span: expr.span };
                for (let di = 1; di < dotParts.length; di++) {
                  curExpr = { kind: 'member', left: curExpr, value: dotParts[di]!, span: expr.span };
                }
                return expression(curExpr, scope, origin, frames);
              }
            }
          }
          if (expr.value === 'this.root') { emitter.op('BRANCHROOT', expr.span, origin, 1); return c.kind === 'token' ? 'TokenId' : 'ContractRootHash'; }
          if (expr.value === 'this.input_index') { emitter.op('INPUTINDEX', expr.span, origin, 1); return 'Int'; }
          if (expr.value === 'this.active_branch_index') { emitter.op('ACTIVEBRANCHINDEX', expr.span, origin, 1); return 'Int'; }
          if (expr.value === 'tx.id') { emitter.op('TXID', expr.span, origin, 1); return txIdType; }
          if (expr.value === 'tx.chain_id') { emitter.op('CHAINID', expr.span, origin, 1); return chainIdType; }
          if (expr.value === 'tx.mint_count') { emitter.op('TXMINTCOUNT', expr.span, origin, 1); return 'Int'; }
          if (expr.value === 'tx.read_count') {
            if (!editionAtLeast(this.resolvedEdition, '2026.5')) return this.problem('E0145', 'tx.read_count requires compiler edition "2026.5"', expr.span, frames, { help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`' });
            emitter.op('TXREADCOUNT', expr.span, origin, 1);
            return 'Int';
          }
          if (expr.value === 'this.coin.token_id' || expr.value === 'this.coin.value' || expr.value === 'this.coin.txid' || expr.value === 'this.coin.vout' || expr.value === 'this.coin.path_index' || expr.value === 'this.coin.flags' || expr.value === 'this.coin.state_root') {
            if (c.kind === 'token') return this.problem('E0411', 'mint method has no coin', expr.span, frames);
            emitter.op('INPUTINDEX', expr.span, origin, 1);
            const field = expr.value.slice('this.coin.'.length);
            const opMap: Record<string, [P03OpcodeName, ValueType]> = {
              token_id: ['UTXOTOKENID', 'TokenId'],
              value: ['UTXOVALUE', 'Amount'],
              txid: ['OUTPOINTTXID', txIdType],
              vout: ['OUTPOINTINDEX', 'Int'],
              path_index: ['INPUTPATHINDEX', 'Int'],
              flags: ['UTXOFLAGS', 'Int'],
              state_root: ['UTXOSTATEROOT', stateRootType],
            };
            const [opName, resultType] = opMap[field]!;
            emitter.op(opName, expr.span, origin);
            return resultType;
          }
          const dot = expr.value!.split('.');
          const recordFields = ['token_id', 'value', 'is_spend', 'txid', 'vout', 'path_index', 'flags', 'state_root'];
          const coinFields = ['token_id', 'value', 'txid', 'vout', 'path_index', 'flags', 'state_root'];
          if ((dot.length === 2 && recordFields.includes(dot[1]!)) || (dot.length === 3 && dot[1] === 'coin' && coinFields.includes(dot[2]!))) {
            const v = scope.get(dot[0]!);
            if (!v || v.kind !== 'local' || (v.type !== 'InputIndex' && v.type !== 'OutputIndex')) return this.problem('E0305', `unbound record ${dot[0]}`, expr.span, frames, this.hint(dot[0]!, scope));
            if (dot.length === 3 && v.type !== 'InputIndex') return this.problem('E0412', 'coin field requires input', expr.span, frames);
            const field = dot.at(-1)!;
            if ((field === 'is_spend' || field === 'txid' || field === 'vout' || field === 'path_index') && v.type !== 'InputIndex') {
              return this.problem('E0412', `${field} requires input`, expr.span, frames);
            }
            emitter.number(BigInt(emitter.height - 1 - v.index), expr.span, origin); emitter.op('PICK', expr.span, origin);
            if (field === 'is_spend') { emitter.op('INPUTFLAGS', expr.span, origin); emitter.number(1n, expr.span, origin); emitter.op('NUMEQUAL', expr.span, origin, -1); return 'Bool'; }
            if (field === 'txid') { emitter.op('OUTPOINTTXID', expr.span, origin); return txIdType; }
            if (field === 'vout') { emitter.op('OUTPOINTINDEX', expr.span, origin); return 'Int'; }
            if (field === 'path_index') { emitter.op('INPUTPATHINDEX', expr.span, origin); return 'Int'; }
            if (field === 'flags') { emitter.op(v.type === 'OutputIndex' ? 'OUTPUTFLAGS' : 'UTXOFLAGS', expr.span, origin); return 'Int'; }
            if (field === 'state_root') { emitter.op(v.type === 'OutputIndex' ? 'OUTPUTSTATEROOT' : 'UTXOSTATEROOT', expr.span, origin); return stateRootType; }
            const op = v.type === 'OutputIndex' ? (field === 'token_id' ? 'OUTPUTTOKENID' : 'OUTPUTVALUE') : (field === 'token_id' ? 'UTXOTOKENID' : 'UTXOVALUE');
            emitter.op(op, expr.span, origin); return field === 'token_id' ? 'TokenId' : 'Amount';
          }
          const v = scope.get(expr.value!);
          if (!v) {
            if (opts.bodyLocalNames?.has(expr.value!)) {
              return this.problem('E0421', `wallet clause cannot reference body-local variable "${expr.value}"`, expr.span, frames);
            }
            return this.problem('E0301', `unbound name ${expr.value}`, expr.span, frames, this.hint(expr.value!, scope));
          }
          if (v.kind === 'constant') emitter.push(v.data, expr.span, origin, false, v.templateParam);
          else if (v.kind === 'argument' || v.kind === 'local') { emitter.number(BigInt(emitter.height - 1 - v.index), expr.span, origin); emitter.op('PICK', expr.span, origin); }
          else if (v.kind === 'struct_local') {
            for (const slot of v.slots) emitPick(emitter, emitter.height - 1 - slot, expr.span, origin);
            const structDecl = this.program.structs!.get(v.type)!;
            const layout = computeStructLayout(structDecl, this.program.enums, this.program.structs);
            emitPackStruct(emitter, layout, this.program.enums, expr.span, origin);
          }
          else {
            const actual = expression(v.expr, v.env, v.origin, v.frames);
            if (actual === 'Error') return 'Error';
            if (!typeMatches(actual, v.type)) return this.problem('E0406', `helper substitution expected ${v.type}, got ${actual}`, expr.span, frames, taggedHashHelp(actual, v.type));
            return v.type;
          }
          return v.type;
        }
        if (expr.kind === 'unary') {
          if (expr.value === '-' && expr.right?.kind === 'number') {
            const n = -BigInt(expr.right.value!); if (n < INT_MIN || n >= INT_MAX) return this.problem('E0413', INT_RANGE, expr.span, frames);
            emitter.number(n, expr.span, origin); return 'Int';
          }
          if (expr.value === '~') {
            if (!editionAtLeast(this.resolvedEdition, '2026.5')) {
              return this.problem('E0145', 'bitwise operator ~ requires compiler edition "2026.5"', expr.span, frames, {
                help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
              });
            }
            const t = expression(expr.right!, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `~ expects bytes, got ${t}`, expr.right!.span, frames, taggedHashHelp(t, 'bytes'));
            emitter.op('INVERT', expr.span, origin);
            return t === 'Bytes8' || t === 'Bytes32' ? t : 'Bytes(8192)';
          }
          const t = expression(expr.right!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (expr.value === '!' && t === 'Bool') { emitter.op('NOT', expr.span, origin); return 'Bool'; }
          if (expr.value === '-' && t === 'Int') { emitter.op('NEGATE', expr.span, origin); return 'Int'; }
          return this.problem('E0402', `invalid unary ${expr.value} on ${t}`, expr.span, frames);
        }
        if (expr.kind === 'index') {
          const target = expr.left!;
          if (target.kind !== 'name' || (target.value !== 'tx.inputs' && target.value !== 'tx.outputs' && target.value !== 'tx.reads')) {
            return this.problem('E0412', 'indexing is only supported on tx.inputs[...] and tx.outputs[...]', target.span, frames, {
              labels: [{ span: target.span, message: 'expected tx.inputs or tx.outputs here', primary: true }],
            });
          }
          if (target.value === 'tx.reads' && !editionAtLeast(this.resolvedEdition, '2026.5')) {
            return this.problem('E0145', 'tx.reads requires compiler edition "2026.5"', target.span, frames, { help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`' });
          }
          const idx = expression(expr.right!, scope, origin, frames);
          if (idx === 'Error') return 'Error';
          if (idx !== 'Int') {
            return this.problem('E0405', `index must be Int, got ${idx}`, expr.right!.span, frames, {
              labels: [{ span: expr.right!.span, message: `expected Int index, found ${idx}`, primary: true }],
            });
          }
          return target.value === 'tx.inputs' ? 'InputIndex' : target.value === 'tx.reads' ? 'ReadIndex' : 'OutputIndex';
        }
        if (expr.kind === 'member') {
          // Edition 2026.4: struct field access on expression
          const baseTypePeek = infer(expr.left!, scope, helperStack, frames);
          if (baseTypePeek !== 'Error' && this.program.structs?.has(baseTypePeek)) {
            // Fast path: direct `struct_local`
            const directVar = expr.left!.kind === 'name' ? scope.get(expr.left!.value!) : undefined;
            const stDecl = this.program.structs.get(baseTypePeek)!;
            const fIdx = stDecl.fields.findIndex(f => f.name === expr.value);
            if (fIdx < 0) return this.problem('E0412', `unknown field .${expr.value} on struct ${stDecl.name}`, expr.span, frames);
            if (directVar?.kind === 'struct_local') {
              emitPick(emitter, emitter.height - 1 - directVar.slots[fIdx]!, expr.span, origin);
              return stDecl.fields[fIdx]!.type;
            }
            const sName = emitStructUnpacked(expr.left!, scope, origin, frames);
            if (sName === 'Error') return 'Error';
            const F = stDecl.fields.length;
            // Stack has [f_0, ..., f_{F-1}]. Keep f_{fIdx}, drop the other F - 1 slots.
            emitPick(emitter, F - 1 - fIdx, expr.span, origin);
            for (let k = 0; k < F; k++) emitter.op('NIP', expr.span, origin, -1);
            return stDecl.fields[fIdx]!.type;
          }
          const base = expression(expr.left!, scope, origin, frames);
          if (base === 'Error') return 'Error';
          if (base === 'ReadIndex') {
            // READCOIN pops the field (top) and then the read index. The field
            // is a literal just before READCOIN, so the size pass knows the
            // item's exact size.
            const read = readFields[expr.value!];
            if (!read) return this.problem('E0412', `unknown field .${expr.value} on a read coin`, expr.span, frames);
            emitter.number(read[0], expr.span, origin);
            emitter.op('READCOIN', expr.span, origin, -1);
            return read[1];
          }
          if (base !== 'InputIndex' && base !== 'OutputIndex') {
            return this.problem('E0412', `cannot access .${expr.value} on ${base}`, expr.span, frames, {
              labels: [{ span: expr.left!.span, message: `expression has type ${base}`, primary: true }],
            });
          }
          const field = expr.value!;
          if (field === 'coin') {
            if (base !== 'InputIndex') return this.problem('E0412', 'coin field requires an input', expr.span, frames);
            return 'InputIndex';
          }
          if (field === 'is_spend') {
            if (base !== 'InputIndex') return this.problem('E0412', 'is_spend requires an input', expr.span, frames);
            emitter.op('INPUTFLAGS', expr.span, origin);
            emitter.number(1n, expr.span, origin);
            emitter.op('NUMEQUAL', expr.span, origin, -1);
            return 'Bool';
          }
          if (field === 'txid' || field === 'vout' || field === 'path_index') {
            if (base !== 'InputIndex') return this.problem('E0412', `${field} requires an input`, expr.span, frames);
            emitter.op(field === 'txid' ? 'OUTPOINTTXID' : field === 'vout' ? 'OUTPOINTINDEX' : 'INPUTPATHINDEX', expr.span, origin);
            return field === 'txid' ? txIdType : 'Int';
          }
          if (field === 'flags') {
            emitter.op(base === 'OutputIndex' ? 'OUTPUTFLAGS' : 'UTXOFLAGS', expr.span, origin);
            return 'Int';
          }
          if (field === 'state_root') {
            emitter.op(base === 'OutputIndex' ? 'OUTPUTSTATEROOT' : 'UTXOSTATEROOT', expr.span, origin);
            return stateRootType;
          }
          if (field === 'token_id' || field === 'value') {
            const op = base === 'OutputIndex'
              ? (field === 'token_id' ? 'OUTPUTTOKENID' : 'OUTPUTVALUE')
              : (field === 'token_id' ? 'UTXOTOKENID' : 'UTXOVALUE');
            emitter.op(op, expr.span, origin);
            return field === 'token_id' ? 'TokenId' : 'Amount';
          }
          return this.problem('E0412', `unknown field .${field} on ${base}`, expr.span, frames);
        }
        if (expr.kind === 'member_call') {
          const base = expression(expr.left!, scope, origin, frames);
          if (base === 'Error') return 'Error';
          if (base === 'ReadIndex') {
            const method = readMethods[expr.value!], margs = expr.args ?? [];
            if (!method) return this.problem('E0412', `unknown method .${expr.value}(...) on a read coin`, expr.span, frames);
            if (margs.length !== (method[1] ? 1 : 0)) {
              return this.problem('E0405', `${expr.value} expects ${method[1] ? 'one Int index' : 'no arguments'}`, expr.span, frames);
            }
            if (method[1]) {
              // branch(k) is field 5 + k, so k must be a constant 0..3: a
              // computed k past 3 would name another field.
              const k = constInt(margs[0]!, scope);
              if (k === undefined) return this.problem('E0405', 'a read coin\'s branch index must be a compile-time constant 0..3', margs[0]!.span, frames);
              if (k < 0n || k > 3n) return this.problem('E0405', `branch index ${k} is outside 0..3`, margs[0]!.span, frames);
              emitter.number(method[0] + k, expr.span, origin);
            } else emitter.number(method[0], expr.span, origin);
            emitter.op('READCOIN', expr.span, origin, -1);
            return method[2];
          }
          const mname = expr.value!, margs = expr.args ?? [];
          // Edition 2026.4: struct `.pack()`, SmallMap methods, MerkleMap methods
          const stDecl = this.program.structs?.get(base);
          if (stDecl) {
            if (mname === 'pack') {
              if (margs.length !== 0) return this.problem('E0502', `${stDecl.name}.pack() takes no arguments`, expr.span, frames);
              // `expression(expr.left!)` already pushed the canonical packed bytes for `struct`!
              const layout = computeStructLayout(stDecl, this.program.enums, this.program.structs);
              return `Bytes(${Math.max(1, layout.maxSize)})`;
            }
            return this.problem('E0412', `unknown method .${mname}(...) on struct ${stDecl.name}`, expr.span, frames);
          }
          const sm = parseSmallMapType(base);
          if (sm) {
            if (mname === 'len') {
              if (margs.length !== 0) return this.problem('E0502', 'SmallMap.len() takes no arguments', expr.span, frames);
              emitSmallMapLen(emitter, sm.maxEntries, expr.span, origin);
              return 'Int';
            }
            if (mname === 'has' || mname === 'get' || mname === 'delete') {
              if (currentLoopDepth + 1 > 2) return this.problem('E0108', 'loop nesting exceeds two (SmallMap operation uses an ENUMERATE loop)', expr.span, frames);
              if (margs.length !== 1) return this.problem('E0502', `SmallMap.${mname} expects 1 key argument`, expr.span, frames);
              const kt = expression(margs[0]!, scope, origin, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, sm.keyType)) return this.problem('E0405', `SmallMap.${mname} expects key ${sm.keyType}, got ${kt}`, margs[0]!.span, frames);
              if (mname === 'delete') {
                emitSmallMapDelete(emitter, sm, this.program.enums, this.program.structs, expr.span, origin);
                return base;
              }
              emitSmallMapLookup(emitter, sm, this.program.enums, this.program.structs, mname, expr.span, origin);
              return mname === 'has' ? 'Bool' : sm.valueType;
            }
            if (mname === 'try_get') {
              return this.problem('E0125', 'SmallMap.try_get returns a 2-tuple; bind it with `let (ok, v) = map.try_get(k);`', expr.span, frames);
            }
            if (mname === 'set') {
              if (currentLoopDepth + 1 > 2) return this.problem('E0108', 'loop nesting exceeds two (SmallMap.set uses an ENUMERATE loop)', expr.span, frames);
              if (margs.length !== 2) return this.problem('E0502', 'SmallMap.set expects key and value arguments', expr.span, frames);
              const kt = expression(margs[0]!, scope, origin, frames);
              const vt = expression(margs[1]!, scope, origin, frames);
              if (kt === 'Error' || vt === 'Error') return 'Error';
              if (!typeMatches(kt, sm.keyType)) return this.problem('E0405', `SmallMap.set expects key ${sm.keyType}, got ${kt}`, margs[0]!.span, frames);
              if (!typeMatches(vt, sm.valueType)) return this.problem('E0405', `SmallMap.set expects value ${sm.valueType}, got ${vt}`, margs[1]!.span, frames);
              emitSmallMapSet(emitter, sm, this.program.enums, this.program.structs, expr.span, origin);
              return base;
            }
            return this.problem('E0412', `unknown method .${mname}(...) on ${base}`, expr.span, frames);
          }
          const mm = parseMerkleMapType(base);
          if (mm) {
            if (mname === 'verify') {
              if (margs.length !== 4) return this.problem('E0502', 'MerkleMap.verify expects (key, value, mask, siblings)', expr.span, frames);
              // Push [root, leafHash, keyHash, mask, siblings]
              const vt = expression(margs[1]!, scope, origin, frames);
              if (vt === 'Error') return 'Error';
              if (!typeMatches(vt, mm.valueType)) return this.problem('E0405', `MerkleMap.verify expects value ${mm.valueType}, got ${vt}`, margs[1]!.span, frames);
              emitSmtLeafHash(emitter, mm.valueType, this.program.enums, this.program.structs, margs[1]!.span, origin);
              const kt = expression(margs[0]!, scope, origin, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.verify expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              emitSmtKeyHash(emitter, mm.keyType, this.program.enums, this.program.structs, margs[0]!.span, origin);
              const mt = expression(margs[2]!, scope, origin, frames);
              const st = expression(margs[3]!, scope, origin, frames);
              if (mt === 'Error' || st === 'Error') return 'Error';
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.verify expects Bytes32 mask, got ${mt}`, margs[2]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.verify expects bytes siblings, got ${st}`, margs[3]!.span, frames);
              emitMerkleVerifyFromHashes(emitter, expr.span, origin);
              return 'Bool';
            }
            if (mname === 'is_absent') {
              if (margs.length !== 3) return this.problem('E0502', 'MerkleMap.is_absent expects (key, mask, siblings)', expr.span, frames);
              emitter.push(ZERO32, expr.span, origin, false);
              const kt = expression(margs[0]!, scope, origin, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.is_absent expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              emitSmtKeyHash(emitter, mm.keyType, this.program.enums, this.program.structs, margs[0]!.span, origin);
              const mt = expression(margs[1]!, scope, origin, frames);
              const st = expression(margs[2]!, scope, origin, frames);
              if (mt === 'Error' || st === 'Error') return 'Error';
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.is_absent expects Bytes32 mask, got ${mt}`, margs[1]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.is_absent expects bytes siblings, got ${st}`, margs[2]!.span, frames);
              emitMerkleVerifyFromHashes(emitter, expr.span, origin);
              return 'Bool';
            }
            if (mname === 'insert') {
              if (margs.length !== 4) return this.problem('E0502', 'MerkleMap.insert expects (key, value, mask, siblings)', expr.span, frames);
              // Push [root, oldLeaf=ZERO32, newLeaf=smtLeaf(v), keyHash=smtKey(k), mask, siblings]
              emitter.push(ZERO32, expr.span, origin, false);
              const vt = expression(margs[1]!, scope, origin, frames);
              if (vt === 'Error') return 'Error';
              if (!typeMatches(vt, mm.valueType)) return this.problem('E0405', `MerkleMap.insert expects value ${mm.valueType}, got ${vt}`, margs[1]!.span, frames);
              emitSmtLeafHash(emitter, mm.valueType, this.program.enums, this.program.structs, margs[1]!.span, origin);
              const kt = expression(margs[0]!, scope, origin, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.insert expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              emitSmtKeyHash(emitter, mm.keyType, this.program.enums, this.program.structs, margs[0]!.span, origin);
              const mt = expression(margs[2]!, scope, origin, frames);
              const st = expression(margs[3]!, scope, origin, frames);
              if (mt === 'Error' || st === 'Error') return 'Error';
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.insert expects Bytes32 mask, got ${mt}`, margs[2]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.insert expects bytes siblings, got ${st}`, margs[3]!.span, frames);
              emitMerkleTransitionFromHashes(emitter, expr.span, origin);
              return base;
            }
            if (mname === 'update') {
              if (margs.length !== 5) return this.problem('E0502', 'MerkleMap.update expects (key, old_v, new_v, mask, siblings)', expr.span, frames);
              const ovt = expression(margs[1]!, scope, origin, frames);
              if (ovt === 'Error') return 'Error';
              if (!typeMatches(ovt, mm.valueType)) return this.problem('E0405', `MerkleMap.update expects old_v ${mm.valueType}, got ${ovt}`, margs[1]!.span, frames);
              emitSmtLeafHash(emitter, mm.valueType, this.program.enums, this.program.structs, margs[1]!.span, origin);
              const nvt = expression(margs[2]!, scope, origin, frames);
              if (nvt === 'Error') return 'Error';
              if (!typeMatches(nvt, mm.valueType)) return this.problem('E0405', `MerkleMap.update expects new_v ${mm.valueType}, got ${nvt}`, margs[2]!.span, frames);
              emitSmtLeafHash(emitter, mm.valueType, this.program.enums, this.program.structs, margs[2]!.span, origin);
              const kt = expression(margs[0]!, scope, origin, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.update expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              emitSmtKeyHash(emitter, mm.keyType, this.program.enums, this.program.structs, margs[0]!.span, origin);
              const mt = expression(margs[3]!, scope, origin, frames);
              const st = expression(margs[4]!, scope, origin, frames);
              if (mt === 'Error' || st === 'Error') return 'Error';
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.update expects Bytes32 mask, got ${mt}`, margs[3]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.update expects bytes siblings, got ${st}`, margs[4]!.span, frames);
              emitMerkleTransitionFromHashes(emitter, expr.span, origin);
              return base;
            }
            if (mname === 'delete') {
              if (margs.length !== 4) return this.problem('E0502', 'MerkleMap.delete expects (key, old_v, mask, siblings)', expr.span, frames);
              const ovt = expression(margs[1]!, scope, origin, frames);
              if (ovt === 'Error') return 'Error';
              if (!typeMatches(ovt, mm.valueType)) return this.problem('E0405', `MerkleMap.delete expects old_v ${mm.valueType}, got ${ovt}`, margs[1]!.span, frames);
              emitSmtLeafHash(emitter, mm.valueType, this.program.enums, this.program.structs, margs[1]!.span, origin);
              emitter.push(ZERO32, expr.span, origin, false);
              const kt = expression(margs[0]!, scope, origin, frames);
              if (kt === 'Error') return 'Error';
              if (!typeMatches(kt, mm.keyType)) return this.problem('E0405', `MerkleMap.delete expects key ${mm.keyType}, got ${kt}`, margs[0]!.span, frames);
              emitSmtKeyHash(emitter, mm.keyType, this.program.enums, this.program.structs, margs[0]!.span, origin);
              const mt = expression(margs[2]!, scope, origin, frames);
              const st = expression(margs[3]!, scope, origin, frames);
              if (mt === 'Error' || st === 'Error') return 'Error';
              if (mt !== 'Bytes32') return this.problem('E0405', `MerkleMap.delete expects Bytes32 mask, got ${mt}`, margs[2]!.span, frames);
              if (!acceptsBytes(st)) return this.problem('E0405', `MerkleMap.delete expects bytes siblings, got ${st}`, margs[3]!.span, frames);
              emitMerkleTransitionFromHashes(emitter, expr.span, origin);
              return base;
            }
            return this.problem('E0412', `unknown method .${mname}(...) on ${base}`, expr.span, frames);
          }
          if (base !== 'InputIndex' && base !== 'OutputIndex') {
            return this.problem('E0412', `cannot call .${expr.value}(...) on ${base}`, expr.span, frames, {
              labels: [{ span: expr.left!.span, message: `expression has type ${base}`, primary: true }],
            });
          }
          if (['branch', 'branch_count', 'path', 'path_count'].includes(mname)) {
            const indexed = mname === 'branch' || mname === 'path';
            const pathRead = mname === 'path' || mname === 'path_count';
            if (margs.length !== (indexed ? 1 : 0)) {
              return this.problem('E0405', `${mname} expects ${indexed ? 'one Int index' : 'no arguments'}`, expr.span, frames);
            }
            if (indexed) {
              const idx = expression(margs[0]!, scope, origin, frames);
              if (idx === 'Error') return 'Error';
              if (idx !== 'Int') return this.problem('E0405', `${mname} index must be Int, got ${idx}`, margs[0]!.span, frames);
            }
            const output = base === 'OutputIndex';
            const op = pathRead
              ? (output ? (indexed ? 'OUTPUTPATH' : 'OUTPUTPATHCOUNT') : (indexed ? 'UTXOPATH' : 'UTXOPATHCOUNT'))
              : (output ? (indexed ? 'OUTPUTBRANCH' : 'OUTPUTBRANCHCOUNT') : (indexed ? 'UTXOBRANCH' : 'UTXOBRANCHCOUNT'));
            emitter.op(op, expr.span, origin, indexed ? -1 : 0);
            return indexed ? (pathRead ? 'Bytes(8192)' : 'Bytes32') : 'Int';
          }
          if (['requires_branch', 'exclusive_branch', 'continues_branch'].includes(mname)) {
            if (mname !== 'requires_branch' && base !== 'OutputIndex') {
              return this.problem('E0412', `${mname} requires an output`, expr.span, frames);
            }
            if (margs.length !== 1) return this.problem('E0412', `${mname} expects one root argument`, expr.span, frames);
            const t = expression(margs[0]!, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBranchRoot(t)) {
              return this.problem('E0412', `${mname} expects a BranchRoot or ContractRootHash, got ${t}`,
                margs[0]!.span, frames, taggedHashHelp(t, 'BranchRoot'));
            }
            const op = base === 'InputIndex'
              ? 'UTXOREQUIRESBRANCH'
              : mname === 'exclusive_branch' ? 'OUTPUTEXCLUSIVEBRANCH'
              : mname === 'continues_branch' ? 'OUTPUTCONTINUESBRANCH'
              : 'OUTPUTREQUIRESBRANCH';
            emitter.op(op, expr.span, origin, -1);
            return 'Bool';
          }
          return this.problem('E0412', `unknown method .${mname}(...) on ${base}`, expr.span, frames);
        }
        if (expr.kind === 'binary') {
          if (expr.value === '&&' || expr.value === '||') {
            const a = expression(expr.left!, scope, origin, frames);
            if (a === 'Error') return 'Error';
            if (a !== 'Bool') return this.problem('E0404', `${expr.value} requires Bool`, expr.left?.span ?? expr.span, frames);
            if (expr.value === '||') emitter.op('NOT', expr.span, origin);
            emitter.control('IF', expr.span); const before = emitter.height;
            const b = expression(expr.right!, scope, origin, frames);
            if (b === 'Error') return 'Error';
            if (b !== 'Bool') return this.problem('E0404', `${expr.value} requires Bool`, expr.right?.span ?? expr.span, frames);
            if (emitter.height !== before + 1) this.fatal('E9001', 'logical branch stack mismatch', expr.span, frames);
            emitter.control('ELSE', expr.span); emitter.height = before;
            emitter.number(expr.value === '&&' ? 0n : 1n, expr.span, origin);
            emitter.control('ENDIF', expr.span); return 'Bool';
          }
          if (expr.value === '&' || expr.value === '|' || expr.value === '^') {
            if (!editionAtLeast(this.resolvedEdition, '2026.5')) {
              return this.problem('E0145', `bitwise operator ${expr.value} requires compiler edition "2026.5"`, expr.span, frames, {
                help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
              });
            }
            const a = expression(expr.left!, scope, origin, frames);
            if (a === 'Error') return 'Error';
            const b = expression(expr.right!, scope, origin, frames);
            if (b === 'Error') { emitter.op('DROP', expr.span, origin, -1); return 'Error'; }
            if (!acceptsBytes(a) || !acceptsBytes(b)) {
              const bad = !acceptsBytes(a) ? a : b;
              return this.problem('E0405', `${expr.value} expects byte values, got ${bad}`, !acceptsBytes(a) ? expr.left!.span : expr.right!.span, frames, taggedHashHelp(bad, 'bytes'));
            }
            const wa = fixedBitwiseWidth(a), wb = fixedBitwiseWidth(b);
            if (wa !== undefined && wb !== undefined && wa !== wb) {
              return this.problem('E0405', `mismatched fixed-width bitwise operands ${a} ${expr.value} ${b}`, expr.span, frames);
            }
            emitter.op(expr.value === '&' ? 'AND' : expr.value === '|' ? 'OR' : 'XOR', expr.span, origin, -1);
            return a === 'Bytes8' && b === 'Bytes8' ? 'Bytes8' : a === 'Bytes32' && b === 'Bytes32' ? 'Bytes32' : 'Bytes(8192)';
          }
          const a = expression(expr.left!, scope, origin, frames);
          if (a === 'Error') return 'Error';
          const b = expression(expr.right!, scope, origin, frames);
          if (b === 'Error') { emitter.op('DROP', expr.span, origin, -1); return 'Error'; }
          if (expr.value === '==' || expr.value === '!=') {
            if (!comparable(a, b, this.resolvedEdition)) {
              return this.problem('E0401', `equality type mismatch ${a} and ${b}`, expr.span, frames, {
                ...taggedHashCompareHelp(a, b),
                labels: [
                  { span: expr.left!.span, message: `left operand has type ${a}` },
                  { span: expr.right!.span, message: `right operand has type ${b}`, primary: true },
                ],
              });
            }
            emitter.op('EQUAL', expr.span, origin, -1); if (expr.value === '!=') emitter.op('NOT', expr.span, origin); return 'Bool';
          }
          const cases: Record<string, [P03OpcodeName, ValueType]> = {
            '+': ['ADD', a], '-': ['SUB', a], '*': ['MUL', a], '/': ['DIV', a], '%': ['MOD', a],
            '<': ['LESSTHAN', 'Bool'], '>': ['GREATERTHAN', 'Bool'], '<=': ['LESSTHANOREQUAL', 'Bool'], '>=': ['GREATERTHANOREQUAL', 'Bool'],
          };
          const rule = cases[expr.value!];
          if (!rule || !isNumeric(a) || !isNumeric(b)) {
            return this.problem('E0403', `invalid ${expr.value} operands ${a}, ${b}`, expr.span, frames, {
              labels: [
                { span: expr.left!.span, message: `left operand has type ${a}` },
                { span: expr.right!.span, message: `right operand has type ${b}`, primary: true },
              ],
            });
          }
          emitter.op(rule[0], expr.span, origin, -1); return ['+', '-', '*', '/', '%'].includes(expr.value!) && (a === 'Amount' || b === 'Amount') ? 'Amount' : rule[1];
        }
        if (expr.kind !== 'call') return this.problem('E9001', 'unknown expression', expr.span, frames);
        const args = expr.args ?? [];
        const name = expr.value!;
        // Edition 2026.4 static & dotted receiver calls
        if (name === 'SmallMap.empty') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) return this.problem('E0145', 'SmallMap.empty() requires compiler edition "2026.4"', expr.span, frames);
          if (args.length !== 0) return this.problem('E0502', 'SmallMap.empty() takes no arguments', expr.span, frames);
          if (expr.typeName) this.validateTypeRef(expr.typeName, expr.span);
          emitter.push(Uint8Array.of(0), expr.span, origin, false);
          return expr.typeName ?? SMALL_MAP_EMPTY_SENTINEL;
        }
        if (name === 'MerkleMap.empty') {
          if (!editionAtLeast(this.resolvedEdition, '2026.4')) return this.problem('E0145', 'MerkleMap.empty() requires compiler edition "2026.4"', expr.span, frames);
          if (args.length !== 0) return this.problem('E0502', 'MerkleMap.empty() takes no arguments', expr.span, frames);
          if (expr.typeName) this.validateTypeRef(expr.typeName, expr.span);
          emitter.push(EMPTY_SMT_ROOT, expr.span, origin, false);
          return expr.typeName ?? MERKLE_MAP_EMPTY_SENTINEL;
        }
        if (name.includes('.')) {
          const lastDot = name.lastIndexOf('.');
          const recv = name.slice(0, lastDot);
          const method = name.slice(lastDot + 1);
          const structDecl = this.program.structs?.get(recv);
          if (structDecl && method === 'unpack') {
            if (args.length !== 1) return this.problem('E0502', `${structDecl.name}.unpack expects 1 bytes argument`, expr.span, frames);
            const at = expression(args[0]!, scope, origin, frames);
            if (at === 'Error') return 'Error';
            if (!acceptsBytes(at)) return this.problem('E0405', `${structDecl.name}.unpack expects bytes, got ${at}`, args[0]!.span, frames);
            const layout = computeStructLayout(structDecl, this.program.enums, this.program.structs);
            emitUnpackStruct(emitter, layout, this.program.enums, expr.span, origin);
            emitPackStruct(emitter, layout, this.program.enums, expr.span, origin);
            return structDecl.name;
          }
          if (!this.program.states?.has(recv) && !['this', 'this.coin'].includes(recv) && !['branch', 'branch_count', 'path', 'path_count', 'requires_branch', 'exclusive_branch', 'continues_branch'].includes(method)) {
            const rootName = recv.split('.')[0]!;
            const rootVar = scope.get(rootName);
            if (rootVar && rootVar.type !== 'InputIndex' && rootVar.type !== 'OutputIndex') {
              return expression({ kind: 'member_call', left: { kind: 'name', value: recv, span: expr.span }, value: method, args, span: expr.span }, scope, origin, frames);
            }
          }
        }
        if (name === 'bytes32') {
          if (args.length !== 1) return this.problem('E0502', 'bytes32 expects one 32-byte hash argument', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Bytes32' && !isTaggedHashType(t)) {
            emitter.op('DROP', expr.span, origin, -1);
            return this.problem('E0405', `bytes32 expects Bytes32 or a 32-byte tagged hash, got ${t}`, args[0]!.span, frames);
          }
          // Zero-cost explicit retyping: 0 VM instructions emitted.
          return 'Bytes32';
        }
        if (TAGGED_HASH_CONSTRUCTORS.has(name as ValueType)) {
          const target = name as ValueType;
          if (args.length !== 1) return this.problem('E0502', `${target} expects one Bytes32 argument`, expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Bytes32' && !typeMatches(t, target)) {
            emitter.op('DROP', expr.span, origin, -1);
            return this.problem('E0405', `${target}(...) expects Bytes32${target === 'BranchRoot' ? ', BranchRoot, or ContractRootHash' : ` or ${target}`}, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, target));
          }
          // Zero-cost explicit retyping: 0 VM instructions emitted.
          return target;
        }
        if (name === 'num_bytes') {
          if (args.length !== 1) return this.problem('E0405', 'num_bytes expects Int', expr.span, frames);
          if (expression(args[0]!, scope, origin, frames) !== 'Int') return this.problem('E0405', 'num_bytes expects Int', expr.span, frames);
          // Numeric ADD validates an adversarial witness as canonical P03 N.
          emitter.number(0n, expr.span, origin); emitter.op('ADD', expr.span, origin, -1);
          return 'Bytes(16)';
        }
        if (name === 'check_lock' || name === 'check_sequence') {
          if (args.length !== 2) return this.problem('E0405', `${name} expects Int kind and bound`, expr.span, frames);
          if (lockProblem(name, args, scope, expr.span, frames)) return 'Error';
          const kind = expression(args[0]!, scope, origin, frames), bound = expression(args[1]!, scope, origin, frames);
          if (kind !== 'Int' || bound !== 'Int') return this.problem('E0405', `${name} expects Int kind and bound`, expr.span, frames);
          emitter.op(name === 'check_lock' ? 'CHECKLOCKTIMEVERIFY' : 'CHECKSEQUENCEVERIFY', expr.span, origin, -2);
          emitter.number(1n, expr.span, origin); return 'Bool';
        }
        if (['.branch','.branch_count','.path','.path_count'].some(suffix => name.endsWith(suffix))) {
          const path = name.split('.'), current = path.slice(0,-1).join('.') === 'this.coin', receiver = scope.get(path[0]!);
          if (current ? c.kind === 'token' : !(receiver?.kind === 'local' && ['InputIndex','OutputIndex'].includes(receiver.type) && (path.length === 2 || path.length === 3 && path[1] === 'coin' && receiver.type === 'InputIndex'))) return this.problem('E0412', 'branch/path read requires a spend coin or enumerated input/output', expr.span, frames);
          const branch = name.endsWith('.branch') || name.endsWith('.path'), pathRead = name.endsWith('.path') || name.endsWith('.path_count');
          if (args.length !== (branch ? 1 : 0)) return this.problem('E0405', 'branch/path expects one Int index; count takes no arguments', expr.span, frames);
          if (current) emitter.op('INPUTINDEX', expr.span, origin, 1);
          else { const v = receiver!; if (v.kind !== 'local') return this.problem('E0412', 'branch/path read requires a local index', expr.span, frames); emitter.number(BigInt(emitter.height - 1 - v.index), expr.span, origin); emitter.op('PICK', expr.span, origin); }
          if (branch && expression(args[0]!, scope, origin, frames) !== 'Int') return this.problem('E0405', 'branch/path index must be Int', expr.span, frames);
          const output = !current && receiver!.type === 'OutputIndex';
          const op = pathRead ? (output ? (branch ? 'OUTPUTPATH' : 'OUTPUTPATHCOUNT') : (branch ? 'UTXOPATH' : 'UTXOPATHCOUNT')) : (output ? (branch ? 'OUTPUTBRANCH' : 'OUTPUTBRANCHCOUNT') : (branch ? 'UTXOBRANCH' : 'UTXOBRANCHCOUNT'));
          emitter.op(op, expr.span, origin, branch ? -1 : 0);
          return branch ? (pathRead ? 'Bytes(8192)' : 'Bytes32') : 'Int';
        }
        if (name === 'leaf_hash') {
          if (args.length !== 1 || args[0]!.kind !== 'name') return this.problem('E0502', 'leaf_hash requires Contract.method name', expr.span, frames);
          const path = args[0]!.value!.split('.'); if (path.length !== 2) return this.problem('E0502', 'leaf_hash requires Contract.method name', expr.span, frames);
          emitter.push(this.method(path[0]!, path[1]!).leaf, expr.span, origin); return 'MethodLeafHash';
        }
        if (name === 'contract_root' || name === 'merkle_root') {
          if (args.length !== 1 || args[0]!.kind !== 'name' || args[0]!.value!.includes('.')) return this.problem('E0502', 'contract_root requires Contract name', expr.span, frames);
          const other = this.contract(args[0]!.value!, args[0]!.span); emitter.push(this.root(other.name).root, expr.span, origin); return other.kind === 'token' ? 'TokenId' : 'ContractRootHash';
        }
        if (name.endsWith('.requires_branch') || name.endsWith('.exclusive_branch') || name.endsWith('.continues_branch')) {
          const parts = name.split('.'), v = scope.get(parts[0]!);
          const inputPredicate = name.endsWith('.requires_branch') && v?.type === 'InputIndex';
          if (inputPredicate ? !(parts.length === 2 || parts.length === 3 && parts[1] === 'coin') : parts.length !== 2 || v?.type !== 'OutputIndex') return this.problem('E0412', 'branch predicate requires an enumerated input/output receiver', expr.span, frames);
          if (!v || v.kind !== 'local' || args.length !== 1) return this.problem('E0412', 'requires_branch requires output index and one root', expr.span, frames);
          emitter.number(BigInt(emitter.height - 1 - v.index), expr.span, origin); emitter.op('PICK', expr.span, origin);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBranchRoot(t)) return this.problem('E0412', `requires_branch expects a BranchRoot or ContractRootHash, got ${t}`,
            args[0]!.span, frames, taggedHashHelp(t, 'BranchRoot'));
          emitter.op(inputPredicate ? 'UTXOREQUIRESBRANCH' : name.endsWith('.exclusive_branch') ? 'OUTPUTEXCLUSIVEBRANCH' : name.endsWith('.continues_branch') ? 'OUTPUTCONTINUESBRANCH' : 'OUTPUTREQUIRESBRANCH', expr.span, origin, -1); return 'Bool';
        }
        if (name === 'checksig') {
          if (args.length !== 2) return this.problem('E0502', 'checksig needs signature and PublicKey', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (a !== 'Signature' || b !== 'PublicKey') return this.problem('E0405', 'checksig expects Signature, PublicKey', expr.span, frames);
          emitter.op('CHECKSIG', expr.span, origin, -1); return 'Bool';
        }
        const hashes: Record<string, P03OpcodeName> = { sha256: 'SHA256', hash256: 'HASH256', blake3: 'BLAKE3', keccak256: 'KECCAK256' };
        if (hashes[name] && this.hasBuiltin(name)) {
          if (args.length !== 1) return this.problem('E0502', `${name} expects one byte value`, expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `${name} expects byte value, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          emitter.op(hashes[name], expr.span, origin); return 'Bytes32';
        }
        if (name === 'abs' || name === 'sqrt' || name === 'log') {
          if (args.length !== 1) return this.problem('E0502', `${name} expects one numeric argument`, expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!isNumeric(t)) return this.problem('E0405', `${name} expects Int or Amount`, expr.span, frames);
          emitter.op(name === 'abs' ? 'ABS' : name === 'sqrt' ? 'SQRT' : 'LOG', expr.span, origin);
          return name === 'abs' ? t : 'Int';
        }
        if (name === 'min' || name === 'max') {
          if (args.length !== 2) return this.problem('E0502', `${name} expects two numeric arguments`, expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!isNumeric(a) || !isNumeric(b)) return this.problem('E0405', `${name} expects Int or Amount`, expr.span, frames);
          emitter.op(name === 'min' ? 'MIN' : 'MAX', expr.span, origin, -1);
          return a === 'Amount' || b === 'Amount' ? 'Amount' : 'Int';
        }
        if (name === 'mulpow2') {
          if (args.length !== 2) return this.problem('E0502', 'mulpow2 expects numeric value and Int exponent', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!isNumeric(a) || b !== 'Int') return this.problem('E0405', 'mulpow2 expects Int/Amount and Int', expr.span, frames);
          emitter.op('MULPOW2', expr.span, origin, -1);
          return a;
        }
        if ((name === 'mul_mod' || name === 'mod_exp' || name === 'mod_inv') && this.hasBuiltin(name)) {
          const arity = name === 'mod_inv' ? 2 : 3;
          const shape = name === 'mul_mod' ? 'a, b, modulus' : name === 'mod_exp' ? 'base, exponent, modulus' : 'a, modulus';
          if (args.length !== arity) return this.problem('E0502', `${name} expects ${shape}`, expr.span, frames);
          // MODEXP takes base, modulus, exponent, so that a constant exponent
          // sits just before the opcode and is priced at its bit length.
          const order = name === 'mod_exp' ? [args[0]!, args[2]!, args[1]!] : args;
          let result: ValueType = 'Int';
          for (const arg of order) {
            const t = expression(arg, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!isNumeric(t) && !acceptsBytes(t)) return this.problem('E0405', `${name} expects Int or byte-string numbers, got ${t}`, arg.span, frames);
            if (arg === args[args.length - 1] && !isNumeric(t)) result = 'Bytes(8192)';
          }
          for (const arg of args) noteEncoding(arg, scope, { encoding: 'lotus-number' });
          emitter.op(name === 'mul_mod' ? 'MULMOD' : name === 'mod_exp' ? 'MODEXP' : 'MODINV', expr.span, origin, 1 - arity);
          return result;
        }
        if (name === 'within') {
          if (args.length !== 3) return this.problem('E0502', 'within expects value, low, high', expr.span, frames);
          for (const arg of args) {
            const t = expression(arg, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!isNumeric(t)) return this.problem('E0405', 'within expects numeric arguments', arg.span, frames);
          }
          emitter.op('WITHIN', expr.span, origin, -2);
          return 'Bool';
        }
        if (name === 'cat') {
          if (args.length !== 2) return this.problem('E0502', 'cat expects two byte values', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || !acceptsBytes(b)) {
            const bad = !acceptsBytes(a) ? a : b;
            const badSpan = !acceptsBytes(a) ? args[0]!.span : args[1]!.span;
            return this.problem('E0405', `cat expects byte values, got ${bad}`, badSpan, frames, taggedHashHelp(bad, 'bytes'));
          }
          emitter.op('CAT', expr.span, origin, -1);
          return 'Bytes(8192)';
        }
        if (name === 'size') {
          if (args.length !== 1) return this.problem('E0502', 'size expects one byte value', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `size expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          // P03 SIZE peeks TOS and pushes length; NIP drops the original item.
          emitter.op('SIZE', expr.span, origin, 1);
          emitter.op('NIP', expr.span, origin, -1);
          return 'Int';
        }
        if (name === 'bin2num') {
          if (args.length !== 1) return this.problem('E0502', 'bin2num expects one byte value', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `bin2num expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          emitter.op('BIN2NUM', expr.span, origin);
          return 'Int';
        }
        if (name === 'num2bin') {
          if (args.length !== 2) return this.problem('E0502', 'num2bin expects numeric value and Int width', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!isNumeric(a) || b !== 'Int') return this.problem('E0405', 'num2bin expects Int/Amount and Int', expr.span, frames);
          emitter.op('NUM2BIN', expr.span, origin, -1);
          return 'Bytes(8192)';
        }
        if (name === 'leaf_hash_bytes') {
          if (args.length !== 1) return this.problem('E0502', 'leaf_hash_bytes expects one byte value', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `leaf_hash_bytes expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          emitter.op('LEAFHASH', expr.span, origin);
          return 'Bytes32';
        }
        if (name === 'node_hash') {
          if (args.length !== 2) return this.problem('E0502', 'node_hash expects two Bytes32 values', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!comparable(a, 'Bytes32', this.resolvedEdition) || !comparable(b, 'Bytes32', this.resolvedEdition)) {
            const bad = !comparable(a, 'Bytes32', this.resolvedEdition) ? a : b;
            const badSpan = !comparable(a, 'Bytes32', this.resolvedEdition) ? args[0]!.span : args[1]!.span;
            return this.problem('E0405', `node_hash expects 32-byte hashes, got ${bad}`, badSpan, frames, taggedHashHelp(bad, 'Bytes32'));
          }
          emitter.op('NODEHASH', expr.span, origin, -1);
          return 'Bytes32';
        }
        if (name === 'checkmultisig') {
          // bitfield sig_1..sig_m pk_1..pk_n N(m) N(n) CHECKMULTISIG. The two
          // counts are constants directly before the opcode, which is what
          // the static charge reads: 320 cu for each of the m signatures.
          const types: ValueType[] = [];
          for (const arg of args) { const t = expression(arg, scope, origin, frames); if (t === 'Error') return 'Error'; types.push(t); }
          const shape = this.multisigShape(types, expr, frames);
          if (!shape) return 'Error';
          emitter.number(BigInt(shape.m), expr.span, origin);
          emitter.number(BigInt(shape.n), expr.span, origin);
          emitter.op('CHECKMULTISIG', expr.span, origin, -(shape.m + shape.n + 2), shape.m);
          return 'Bool';
        }
        if (name === 'checkshrincs' && this.hasBuiltin(name)) {
          // checkdatasig(sig, msg, key, 7 + mode): sig msg key N(7 + mode)
          // CHECKDATASIG. The context must be the empty bytes and is not
          // emitted; the constant algorithm just before the opcode prices it.
          if (args.length !== 5) return this.problem('E0502', 'checkshrincs expects signature, message, context, key, mode', expr.span, frames);
          if (!shrincsAliasOk(args, scope, expr, frames)) return 'Error';
          const types: ValueType[] = [];
          for (const i of [0, 1, 3]) { const t = expression(args[i]!, scope, origin, frames); if (t === 'Error') return 'Error'; types.push(t); }
          const bad = types.findIndex(t => !acceptsBytes(t));
          if (bad >= 0) return this.problem('E0405', 'checkshrincs expects bytes signature, bytes message, bytes context, bytes key, Int mode', args[[0, 1, 3][bad]!]!.span, frames, taggedHashHelp(types[bad]!, 'bytes'));
          // A wallet can fill the signature when it signs sighash(N) and may
          // choose either kind (mode 0).
          const algorithm = 7n + constInt(args[4]!, scope)!;
          const mode = sighashMode(args[1]!);
          const key = args[3]!.kind === 'name' && scope.get(args[3]!.value!)?.kind === 'constant' && c.params.some(p => p.name === args[3]!.value) ? args[3]!.value! : undefined;
          const signs = mode !== undefined && algorithm === 7n ? { signs: { sighash: mode, ...(key !== undefined ? { key } : {}) } } : {};
          noteEncoding(args[0]!, scope, { encoding: 'shrincs-signature', ...signs });
          noteEncoding(args[3]!, scope, { encoding: 'shrincs-public-key' });
          emitter.number(algorithm, expr.span, origin);
          emitter.op('CHECKDATASIG', expr.span, origin, -3);
          return 'Bool';
        }
        if (name === 'checkdatasig') {
          if (args.length !== 4) return this.problem('E0502', 'checkdatasig expects signature, message, key, algorithm', expr.span, frames);
          if (this.mlDsaBelowEdition(args[3]!)) return this.problem('E0145', 'checkdatasig algorithms 4 to 6 (ML-DSA) require compiler edition "2026.5"', args[3]!.span, frames, {
            help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
          });
          if (this.shrincsBelowEdition(args[3]!)) return this.problem('E0145', 'checkdatasig algorithms 7 to 9 (SHRINCS) require compiler edition "2026.5"', args[3]!.span, frames, {
            help: 'add `pragma edition "2026.5";` at the top of the file or pass `edition: "2026.5"`',
          });
          const s = expression(args[0]!, scope, origin, frames), m = expression(args[1]!, scope, origin, frames),
            k = expression(args[2]!, scope, origin, frames), alg = expression(args[3]!, scope, origin, frames);
          if (s === 'Error' || m === 'Error' || k === 'Error' || alg === 'Error') return 'Error';
          if (!acceptsBytes(s) || !acceptsBytes(m) || !acceptsBytes(k) || alg !== 'Int') {
            const bad = !acceptsBytes(s) ? s : !acceptsBytes(m) ? m : !acceptsBytes(k) ? k : alg;
            return this.problem('E0405', 'checkdatasig expects bytes signature, bytes message, bytes key, Int algorithm', expr.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          const profile = constInt(args[3]!, scope);
          if (profile === 4n || profile === 5n || profile === 6n) {
            const level = profile === 4n ? 44 : profile === 5n ? 65 : 87, mode = sighashMode(args[1]!);
            const key = args[2]!.kind === 'name' && scope.get(args[2]!.value!)?.kind === 'constant' && c.params.some(p => p.name === args[2]!.value) ? args[2]!.value! : undefined;
            noteEncoding(args[0]!, scope, { encoding: `ml-dsa-${level}-signature`, ...(mode !== undefined ? { signs: { sighash: mode, ...(key !== undefined ? { key } : {}) } } : {}) });
            noteEncoding(args[2]!, scope, { encoding: `ml-dsa-${level}-public-key` });
          }
          if (profile === 7n || profile === 8n || profile === 9n) {
            const mode = sighashMode(args[1]!);
            const key = args[2]!.kind === 'name' && scope.get(args[2]!.value!)?.kind === 'constant' && c.params.some(p => p.name === args[2]!.value) ? args[2]!.value! : undefined;
            noteEncoding(args[0]!, scope, { encoding: 'shrincs-signature', ...(mode !== undefined && profile === 7n ? { signs: { sighash: mode, ...(key !== undefined ? { key } : {}) } } : {}) });
            noteEncoding(args[2]!, scope, { encoding: 'shrincs-public-key' });
          }
          emitter.op('CHECKDATASIG', expr.span, origin, -3);
          return 'Bool';
        }
        if (SCHEME_SIG_BUILTINS.has(name) && this.hasBuiltin(name)) {
          // BIP340 transaction signatures use CHECKSIG / CHECKMULTISIG, their
          // compact common case. Every other scheme, and every data message,
          // goes through CHECKDATASIG / CHECKDATAMULTISIG, with SIGHASH(0)
          // (the input's full signing message) as the message of a
          // transaction signature. The constants just before the opcode fix
          // its static charge: the scheme's price for each of m signatures.
          const layout = schemeLayout(name, args, scope, expr, frames);
          if (!layout) return 'Error';
          const { scheme, m, n } = layout;
          const data = name === 'checkdatamultisig' || scheme !== 0;
          const emit = (i: number): Checked | undefined => {
            const t = expression(args[i]!, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `${name} expects byte-string operands; argument ${i + 1} is ${t}`, args[i]!.span, frames, taggedHashHelp(t, 'bytes'));
            return t;
          };
          const types = new Map<number, Checked>();
          const run = (indices: number[]): boolean => {
            for (const i of indices) { const t = emit(i); if (t === 'Error') return false; types.set(i, t!); }
            return true;
          };
          if (layout.bitfield !== undefined && !run([layout.bitfield])) return 'Error';
          if (!run(layout.sigs)) return 'Error';
          let mode: number | undefined = 0;
          if (layout.message !== undefined) {
            if (!run([layout.message])) return 'Error';
            mode = sighashMode(args[layout.message]!);
          } else if (data) {
            emitter.number(0n, expr.span, origin);
            emitter.op('SIGHASH', expr.span, origin);
          }
          if (!run(layout.keys)) return 'Error';
          // What a wallet needs to fill each signature: its encoding, and for
          // a signature over sighash(mode), that mode, the constructor
          // parameter(s) holding the keys and, for a multisig, the bitfield
          // argument and the signature's place among the m. Signature and
          // PublicKey arguments keep their own type's rules.
          const paramName = (e: Expr): string | undefined =>
            e.kind === 'name' && scope.get(e.value!)?.kind === 'constant' && c.params.some(p => p.name === e.value) ? e.value! : undefined;
          const argName = (e: Expr): string | undefined => {
            if (e.kind !== 'name') return undefined;
            const v = scope.get(e.value!);
            return v?.kind === 'argument' ? stackParams[v.index]!.name : undefined;
          };
          const keyNames = layout.keys.map(i => paramName(args[i]!));
          const bitfieldName = layout.bitfield !== undefined ? argName(args[layout.bitfield]!) : undefined;
          // A Signature is a transaction signature the wallet fills as
          // BIP340 over the sighash; it can never verify under another
          // scheme or over a message, so it is refused there.
          const signatureOnlyHere = name !== 'checkdatamultisig' && scheme === 0;
          for (const i of layout.sigs) if (types.get(i) === 'Signature' && !signatureOnlyHere) {
            this.problem('E0502', `${name} with scheme ${scheme}${name === 'checkdatamultisig' ? ' over a message' : ''} takes signatures as Bytes, not Signature: a Signature is a BIP340 transaction signature`, args[i]!.span, frames);
            return 'Error';
          }
          layout.sigs.forEach((i, slot) => {
            if (types.get(i) === 'Signature') return;
            const signs = mode === undefined || !schemeFillable(scheme) ? undefined : name === 'checksig_with'
              ? { sighash: mode, ...(keyNames[0] !== undefined ? { key: keyNames[0] } : {}) }
              : { sighash: mode, ...(keyNames.every(k => k !== undefined) ? { keys: keyNames as string[] } : {}),
                ...(bitfieldName !== undefined ? { bitfield: bitfieldName } : {}), index: slot };
            noteEncoding(args[i]!, scope, { encoding: `${SIG_SCHEMES[scheme]}-signature`, ...(signs ? { signs } : {}) });
          });
          for (const i of layout.keys) if (types.get(i) !== 'PublicKey') noteEncoding(args[i]!, scope, { encoding: SCHEME_KEY_ENCODINGS[scheme]! });
          if (name === 'checksig_with') {
            if (scheme === 0) emitter.op('CHECKSIG', expr.span, origin, -1);
            else { emitter.number(BigInt(scheme), expr.span, origin); emitter.op('CHECKDATASIG', expr.span, origin, -3); }
            return 'Bool';
          }
          emitter.number(BigInt(m), expr.span, origin);
          emitter.number(BigInt(n), expr.span, origin);
          if (!data) { emitter.op('CHECKMULTISIG', expr.span, origin, -(m + n + 2), m); return 'Bool'; }
          emitter.number(BigInt(scheme), expr.span, origin);
          emitter.op('CHECKDATAMULTISIG', expr.span, origin, -(m + n + 4), m);
          return 'Bool';
        }
        if (name === 'sighash') {
          if (args.length !== 1) return this.problem('E0502', 'sighash expects Int mode', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Int') return this.problem('E0405', 'sighash expects Int mode', expr.span, frames);
          emitter.op('SIGHASH', expr.span, origin);
          return sigHashType;
        }
        if ((name === 'bls_g1_msm' || name === 'bls_pairing_check') && this.hasBuiltin(name)) {
          // The operands in order, then their pair count as a constant, which
          // prices the opcode for exactly that many terms or pairs.
          const msm = name === 'bls_g1_msm', cap = msm ? 64 : 16;
          if (args.length < 2 || args.length % 2 || args.length > 2 * cap) return this.problem('E0502', msm ? 'bls_g1_msm expects 1 to 64 (point, scalar) pairs' : 'bls_pairing_check expects 1 to 16 (G1 point, G2 point) pairs', expr.span, frames);
          for (const arg of args) {
            const t = expression(arg, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `${name} operands must be bytes, got ${t}`, arg.span, frames, taggedHashHelp(t, 'bytes'));
          }
          args.forEach((arg, i) => noteEncoding(arg, scope, { encoding: i % 2 === 0 ? 'bls12-381-g1' : msm ? 'bls12-381-scalar' : 'bls12-381-g2' }));
          emitter.number(BigInt(args.length / 2), expr.span, origin);
          emitter.op(msm ? 'BLS_G1_MSM' : 'BLS_PAIRING_CHECK', expr.span, origin, -args.length);
          return msm ? 'Bytes(48)' : 'Bool';
        }
        if (name === 'state_hash') {
          if (args.length > 64) return this.problem('E0502', 'state_hash accepts at most 64 items', expr.span, frames);
          for (const arg of args) {
            const t = expression(arg, scope, origin, frames);
            if (t === 'Error') return 'Error';
            if (!acceptsBytes(t)) return this.problem('E0405', `state_hash items must be bytes, got ${t}`, arg.span, frames, taggedHashHelp(t, 'bytes'));
          }
          emitter.number(BigInt(args.length), expr.span, origin);
          emitter.op('STATEHASH', expr.span, origin, -args.length);
          return stateRootType;
        }
        if (name === 'state_verify') {
          if (c.kind === 'token') return this.problem('E0411', 'state_verify requires a spend method', expr.span, frames);
          if (args.length !== 1) return this.problem('E0502', 'state_verify expects StateRoot', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsStateRoot(t)) {
            return this.problem('E0405', `state_verify expects StateRoot, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'StateRoot'));
          }
          emitter.op('STATEVERIFY', expr.span, origin, -1);
          emitter.number(1n, expr.span, origin);
          return 'Bool';
        }
        if (name === 'enforce_output') {
          if (args.length !== 2) return this.problem('E0502', 'enforce_output expects template bytes and Int claim', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') return this.problem('E0405', 'enforce_output expects bytes template and Int claim', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {});
          emitter.op('ENFORCEOUTPUT', expr.span, origin, -2);
          emitter.number(1n, expr.span, origin);
          return 'Bool';
        }
        if (name === 'tx_token_in' || name === 'tx_token_out') {
          if (args.length !== 1) return this.problem('E0502', `${name} expects TokenId`, expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsTokenId(t)) {
            return this.problem('E0405', `${name} expects TokenId, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'TokenId'));
          }
          // TXTOKENBALANCE pops asset, pushes N(in) then N(out) (delta +1).
          emitter.op('TXTOKENBALANCE', expr.span, origin, 1);
          emitter.op(name === 'tx_token_in' ? 'DROP' : 'NIP', expr.span, origin, -1);
          return 'Amount';
        }
        if (name === 'bit_not') {
          if (args.length !== 1) return this.problem('E0502', 'bit_not expects one byte value', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `bit_not expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          emitter.op('INVERT', expr.span, origin);
          return editionAtLeast(this.resolvedEdition, '2026.5') && (t === 'Bytes8' || t === 'Bytes32') ? t : 'Bytes(8192)';
        }
        if (name === 'bit_and' || name === 'bit_or' || name === 'bit_xor') {
          if (args.length !== 2) return this.problem('E0502', `${name} expects two byte values`, expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || !acceptsBytes(b)) {
            const bad = !acceptsBytes(a) ? a : b;
            return this.problem('E0405', `${name} expects byte values, got ${bad}`, !acceptsBytes(a) ? args[0]!.span : args[1]!.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          if (editionAtLeast(this.resolvedEdition, '2026.5')) {
            const wa = fixedBitwiseWidth(a), wb = fixedBitwiseWidth(b);
            if (wa !== undefined && wb !== undefined && wa !== wb) {
              return this.problem('E0405', `mismatched fixed-width bitwise operands ${a} and ${b} in ${name}`, expr.span, frames);
            }
          }
          emitter.op(name === 'bit_and' ? 'AND' : name === 'bit_or' ? 'OR' : 'XOR', expr.span, origin, -1);
          if (editionAtLeast(this.resolvedEdition, '2026.5')) {
            if (a === 'Bytes8' && b === 'Bytes8') return 'Bytes8';
            if (a === 'Bytes32' && b === 'Bytes32') return 'Bytes32';
          }
          return 'Bytes(8192)';
        }
        if (name === 'bit_shl') {
          if (args.length !== 2) return this.problem('E0502', 'bit_shl expects bytes value and Int shift', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') return this.problem('E0405', 'bit_shl expects bytes and Int shift', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {});
          emitter.op('RAWLEFTBITSHIFT', expr.span, origin, -1);
          return editionAtLeast(this.resolvedEdition, '2026.5') && (a === 'Bytes8' || a === 'Bytes32') ? a : 'Bytes(8192)';
        }
        if (name === 'bit_shr' && this.hasBuiltin(name)) {
          // Guard k >= 0 before NEGATE so INT_MIN cannot overflow NEGATE and negative shifts fail closed.
          if (args.length !== 2) return this.problem('E0502', 'bit_shr expects bytes value and Int shift', expr.span, frames);
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return 'Error';
          if (!acceptsBytes(a) || b !== 'Int') return this.problem('E0405', 'bit_shr expects bytes and Int shift', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {});
          emitter.op('DUP', expr.span, origin, 1);
          emitter.number(0n, expr.span, origin);
          emitter.op('GREATERTHANOREQUAL', expr.span, origin, -1);
          emitter.op('VERIFY', expr.span, origin, -1);
          emitter.op('NEGATE', expr.span, origin);
          emitter.op('RAWLEFTBITSHIFT', expr.span, origin, -1);
          return a === 'Bytes8' || a === 'Bytes32' ? a : 'Bytes(8192)';
        }
        if (name === 'bit64' && this.hasBuiltin(name)) {
          if (args.length !== 1) return this.problem('E0502', 'bit64 expects one Int square index', expr.span, frames);
          const sqConst = constInt(args[0]!, scope);
          if (sqConst !== undefined && sqConst >= 0n && sqConst < 64n) {
            const t = infer(args[0]!, scope, helperStack, frames);
            if (t === 'Error') return 'Error';
            if (t !== 'Int') return this.problem('E0405', `bit64 expects Int, got ${t}`, args[0]!.span, frames);
            emitter.push(uint(1n << sqConst, 8), expr.span, origin, false);
            return 'Bytes8';
          }
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (t !== 'Int') return this.problem('E0405', `bit64 expects Int, got ${t}`, args[0]!.span, frames);
          emitter.op('DUP', expr.span, origin, 1);
          emitter.number(0n, expr.span, origin);
          emitter.number(64n, expr.span, origin);
          emitter.op('WITHIN', expr.span, origin, -2);
          emitter.op('VERIFY', expr.span, origin, -1);
          emitter.push(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0), expr.span, origin, false);
          emitter.op('SWAP', expr.span, origin);
          emitter.op('RAWLEFTBITSHIFT', expr.span, origin, -1);
          return 'Bytes8';
        }
        if (name === 'popcount' && this.hasBuiltin(name)) {
          if (args.length !== 1) return this.problem('E0502', 'popcount expects one byte value', expr.span, frames);
          const t = expression(args[0]!, scope, origin, frames);
          if (t === 'Error') return 'Error';
          if (!acceptsBytes(t)) return this.problem('E0405', `popcount expects bytes, got ${t}`, args[0]!.span, frames, taggedHashHelp(t, 'bytes'));
          emitter.op('POPCOUNT', expr.span, origin);
          return 'Int';
        }
        if (name === 'merkle_root_sorted') {
          if (args.length !== 3) return this.problem('E0502', 'merkle_root_sorted expects leaf, proof, selector', expr.span, frames);
          const leaf = expression(args[0]!, scope, origin, frames), proof = expression(args[1]!, scope, origin, frames), sel = expression(args[2]!, scope, origin, frames);
          if (leaf === 'Error' || proof === 'Error' || sel === 'Error') return 'Error';
          if (!comparable(leaf, 'Bytes32', this.resolvedEdition) || !acceptsBytes(proof) || sel !== 'Int') {
            const bad = !comparable(leaf, 'Bytes32', this.resolvedEdition) ? leaf : !acceptsBytes(proof) ? proof : sel;
            return this.problem('E0405', 'merkle_root_sorted expects Bytes32 leaf, bytes proof, Int selector', expr.span, frames, taggedHashHelp(bad, 'Bytes32'));
          }
          emitter.op('MERKLEROOT_SORTED', expr.span, origin, -2);
          return 'Bytes32';
        }
        if (name === 'merkle_root_indexed') {
          if (args.length !== 4) return this.problem('E0502', 'merkle_root_indexed expects leaf, key, proof, selector', expr.span, frames);
          const leaf = expression(args[0]!, scope, origin, frames), key = expression(args[1]!, scope, origin, frames),
            proof = expression(args[2]!, scope, origin, frames), sel = expression(args[3]!, scope, origin, frames);
          if (leaf === 'Error' || key === 'Error' || proof === 'Error' || sel === 'Error') return 'Error';
          if (!comparable(leaf, 'Bytes32', this.resolvedEdition) || !acceptsBytes(key) || !acceptsBytes(proof) || sel !== 'Int') {
            const bad = !comparable(leaf, 'Bytes32', this.resolvedEdition) ? leaf : !acceptsBytes(key) ? key : !acceptsBytes(proof) ? proof : sel;
            return this.problem('E0405', 'merkle_root_indexed expects Bytes32 leaf, bytes key, bytes proof, Int selector', expr.span, frames, taggedHashHelp(bad, 'Bytes32'));
          }
          emitter.op('MERKLEROOT_INDEXED', expr.span, origin, -3);
          return 'Bytes32';
        }
        if (name === 'wots_pk' && this.hasBuiltin(name)) {
          if (args.length !== 5) return this.problem('E0502', 'wots_pk expects sig, msg, pk_seed, adrs_base, params', expr.span, frames);
          const sig = expression(args[0]!, scope, origin, frames), msg = expression(args[1]!, scope, origin, frames),
            pkSeed = expression(args[2]!, scope, origin, frames), adrsBase = expression(args[3]!, scope, origin, frames),
            params = expression(args[4]!, scope, origin, frames);
          if (sig === 'Error' || msg === 'Error' || pkSeed === 'Error' || adrsBase === 'Error' || params === 'Error') return 'Error';
          if (!acceptsBytes(sig) || !acceptsBytes(msg) || !acceptsBytes(pkSeed) || !acceptsBytes(adrsBase) || params !== 'Int') {
            const bad = !acceptsBytes(sig) ? sig : !acceptsBytes(msg) ? msg : !acceptsBytes(pkSeed) ? pkSeed : !acceptsBytes(adrsBase) ? adrsBase : params;
            return this.problem('E0405', 'wots_pk expects bytes sig, bytes msg, bytes pk_seed, bytes adrs_base, Int params', expr.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          emitter.op('WOTS_PK', expr.span, origin, -4);
          return 'Bytes(8192)';
        }
        if (name === 'tweak_merkle' && this.hasBuiltin(name)) {
          if (args.length !== 5) return this.problem('E0502', 'tweak_merkle expects leaf, auth_path, pk_seed, adrs_base, params', expr.span, frames);
          const leaf = expression(args[0]!, scope, origin, frames), authPath = expression(args[1]!, scope, origin, frames),
            pkSeed = expression(args[2]!, scope, origin, frames), adrsBase = expression(args[3]!, scope, origin, frames),
            params = expression(args[4]!, scope, origin, frames);
          if (leaf === 'Error' || authPath === 'Error' || pkSeed === 'Error' || adrsBase === 'Error' || params === 'Error') return 'Error';
          if (!acceptsBytes(leaf) || !acceptsBytes(authPath) || !acceptsBytes(pkSeed) || !acceptsBytes(adrsBase) || params !== 'Int') {
            const bad = !acceptsBytes(leaf) ? leaf : !acceptsBytes(authPath) ? authPath : !acceptsBytes(pkSeed) ? pkSeed : !acceptsBytes(adrsBase) ? adrsBase : params;
            return this.problem('E0405', 'tweak_merkle expects bytes leaf, bytes auth_path, bytes pk_seed, bytes adrs_base, Int params', expr.span, frames, taggedHashHelp(bad, 'bytes'));
          }
          emitter.op('TWEAK_MERKLE', expr.span, origin, -4);
          return 'Bytes(8192)';
        }
        if (name.includes('.')) {
          const dotParts = name.split('.');
          const stateDecl = dotParts.length === 2 ? this.program.states?.get(dotParts[0]!) : undefined;
          if (stateDecl) {
            const sm = dotParts[1]!;
            if (sm !== 'hash' && sm !== 'verify' && sm !== 'matches') {
              return this.problem('E0302', `unknown state method ${name}; expected hash, verify, or matches`, expr.span, frames);
            }
            if (sm === 'verify' && c.kind === 'token') return this.problem('E0411', `${name} requires a spend method`, expr.span, frames);
            const offset = sm === 'matches' ? 1 : 0;
            if (args.length !== stateDecl.fields.length + offset) {
              return this.problem('E0502', `${name} expects ${stateDecl.fields.length + offset} argument(s), got ${args.length}`, expr.span, frames);
            }
            const emitStateHash = (): boolean => {
              const startH = emitter.height;
              for (let fi = 0; fi < stateDecl.fields.length; fi++) {
                const field = stateDecl.fields[fi]!;
                const argExpr = args[fi + offset]!;
                const actual = expression(argExpr, scope, origin, frames);
                if (actual === 'Error') {
                  while (emitter.height > startH) emitter.op('DROP', expr.span, origin, -1);
                  return false;
                }
                const ok = typeMatches(actual, field.type) || (isNumeric(actual) && isNumeric(field.type)) || comparable(actual, field.type, this.resolvedEdition);
                if (!ok) {
                  this.problem('E0405', `${stateDecl.name}.${field.name} expects ${field.type}, got ${actual}`, argExpr.span, frames, {
                    ...taggedHashHelp(actual, field.type),
                    labels: [{ span: argExpr.span, message: `expected ${field.type} for field '${field.name}', found ${actual}`, primary: true }],
                  });
                  while (emitter.height > startH) emitter.op('DROP', expr.span, origin, -1);
                  return false;
                }
                if (isNumeric(field.type) || field.type === 'Bool') {
                  emitter.number(16n, argExpr.span, origin);
                  emitter.op('NUM2BIN', argExpr.span, origin, -1);
                }
              }
              emitter.number(BigInt(stateDecl.fields.length), expr.span, origin);
              emitter.op('STATEHASH', expr.span, origin, -stateDecl.fields.length);
              return true;
            };
            if (sm === 'hash') {
              return emitStateHash() ? stateRootType : 'Error';
            }
            if (sm === 'verify') {
              if (stateDecl.mode === 'inline') {
                if (!emitStateHash()) return 'Error';
                emitter.op('STATEVERIFY', expr.span, origin, -1);
                emitter.number(1n, expr.span, origin);
                return 'Bool';
              }
              emitter.op('INPUTINDEX', expr.span, origin, 1);
              emitter.op('UTXOBRANCHCOUNT', expr.span, origin);
              emitter.number(2n, expr.span, origin);
              emitter.op('NUMEQUAL', expr.span, origin, -1);
              emitter.control('IF', expr.span, origin);
              const before = emitter.height;
              emitter.op('INPUTINDEX', expr.span, origin, 1);
              emitter.number(1n, expr.span, origin);
              emitter.op('UTXOBRANCH', expr.span, origin, -1);
              if (!emitStateHash()) {
                emitter.op('DROP', expr.span, origin, -1);
                emitter.number(0n, expr.span, origin);
                emitter.control('ELSE', expr.span, origin); emitter.height = before;
                emitter.number(0n, expr.span, origin);
                emitter.control('ENDIF', expr.span, origin);
                emitter.op('DROP', expr.span, origin, -1);
                return 'Error';
              }
              emitter.op('EQUAL', expr.span, origin, -1);
              emitter.control('ELSE', expr.span, origin); emitter.height = before;
              emitter.number(0n, expr.span, origin);
              emitter.control('ENDIF', expr.span, origin);
              return 'Bool';
            }
            const ioType = expression(args[0]!, scope, origin, frames);
            if (ioType === 'Error') return 'Error';
            if (ioType !== 'OutputIndex' && ioType !== 'InputIndex') {
              emitter.op('DROP', expr.span, origin, -1);
              return this.problem('E0405', `${name} first argument must be an input or output, got ${ioType}`, args[0]!.span, frames, {
                labels: [{ span: args[0]!.span, message: `expected InputIndex or OutputIndex, found ${ioType}`, primary: true }],
              });
            }
            const isOut = ioType === 'OutputIndex';
            if (stateDecl.mode === 'inline') {
              emitter.op(isOut ? 'OUTPUTSTATEROOT' : 'UTXOSTATEROOT', expr.span, origin);
              if (!emitStateHash()) {
                emitter.op('DROP', expr.span, origin, -1);
                return 'Error';
              }
              emitter.op('EQUAL', expr.span, origin, -1);
              return 'Bool';
            }
            emitter.op('DUP', expr.span, origin, 1);
            emitter.op(isOut ? 'OUTPUTBRANCHCOUNT' : 'UTXOBRANCHCOUNT', expr.span, origin);
            emitter.number(2n, expr.span, origin);
            emitter.op('NUMEQUAL', expr.span, origin, -1);
            emitter.control('IF', expr.span, origin);
            const before = emitter.height;
            emitter.number(1n, expr.span, origin);
            emitter.op(isOut ? 'OUTPUTBRANCH' : 'UTXOBRANCH', expr.span, origin, -1);
            if (!emitStateHash()) {
              emitter.op('DROP', expr.span, origin, -1);
              emitter.number(0n, expr.span, origin);
              emitter.control('ELSE', expr.span, origin); emitter.height = before;
              emitter.op('DROP', expr.span, origin, -1);
              emitter.number(0n, expr.span, origin);
              emitter.control('ENDIF', expr.span, origin);
              emitter.op('DROP', expr.span, origin, -1);
              return 'Error';
            }
            emitter.op('EQUAL', expr.span, origin, -1);
            emitter.control('ELSE', expr.span, origin); emitter.height = before;
            emitter.op('DROP', expr.span, origin, -1);
            emitter.number(0n, expr.span, origin);
            emitter.control('ENDIF', expr.span, origin);
            return 'Bool';
          }
        }
        if (['mul128_wide', 'add_carry', 'sub_carry', 'split', 'less_swap', 'tx_token_balance'].includes(name)) {
          return this.problem('E0125', `${name} returns a 2-tuple; bind it with \`let (a, b) = ${name}(...);\``, expr.span, frames);
        }
        if (!this.hasBuiltin(name) && !this.program.helpers.has(name)) return this.editionBuiltin(name, expr, frames);
        const helper = this.program.helpers.get(name); if (!helper) return this.viewCall(name, expr, frames) ?? this.problem('E0302', `unknown function ${name}`, expr.span, frames, this.hint(name, scope));
        if (helper.params.length !== args.length) return this.problem('E0501', `helper ${name} arity mismatch`, expr.span, frames);
        if (helperStack.includes(name)) this.fatal('E0503', `recursive helper ${name}`, expr.span, frames);
        if (++emitter.expansions > MAX_EXPANSIONS || helperStack.length >= 16) this.fatal('E0703', 'helper expansion budget exceeded', expr.span, frames);
        const inner: Env = new Map();
        // Each helper parameter is a hygienically scoped expression thunk. The
        // source argument is checked against the declared parameter type once.
        // `frames` stays the caller's chain; the body is checked under `next`.
        for (let i = 0; i < args.length; i++) {
          const p = helper.params[i]!;
          const actual = infer(args[i]!, scope, helperStack, frames);
          if (actual === 'Error') return 'Error';
          if (!typeMatches(actual, p.type)) return this.problem('E0406', `helper ${name}.${p.name} expects ${p.type}, got ${actual}`, args[i]!.span, frames, taggedHashHelp(actual, p.type));
          inner.set(p.name, { kind: 'substitute', type: p.type, expr: args[i]!, env: scope, origin: expr.span, frames });
        }
        const next = [...frames, { name: helper.name, at: expr.span }];
        helperStack.push(name);
        try {
          const result = emitBlock(helper.body, inner, expr.span, next, true);
          if (result === 'Error') return 'Error';
          if (!typeMatches(result, helper.result)) return this.problem('E0407', `helper ${name} returns ${result}, declared ${helper.result}`, helperReturn(helper.body)?.expr.span ?? helper.span, next, taggedHashHelp(result, helper.result));
          return helper.result;
        } finally { helperStack.pop(); }
      };
      // Split only a require operand. Each conjunct is verified immediately, so
      // CHECKSIG/EQUAL sit next to VERIFY. `||` is left as a short-circuit.
      const emitRequire = (expr: Expr, scope: Env, origin: Span | undefined, frames: Frame[], span: Span): void => {
        for (const part of conjuncts(expr)) {
          const t = expression(part, scope, origin, frames);
          if (t === 'Error') continue;
          if (t !== 'Bool') {
            this.problem('E0404', `require requires Bool, got ${t}`, part.span, frames);
            emitter.op('DROP', part.span, origin, -1);
            continue;
          }
          emitter.op('VERIFY', span, origin, -1);
        }
      };
      const emitTupleCall = (expr: Expr, scope: Env, origin: Span | undefined, frames: Frame[]): [ValueType, ValueType] | 'Error' => {
        const startHeight = emitter.height;
        const unwind = (): 'Error' => {
          while (emitter.height > startHeight) emitter.op('DROP', expr.span, origin, -1);
          return 'Error';
        };
        // Edition 2026.4: `map.try_get(k)` -> `(Bool, V)`
        const tryGetRecv = expr.kind === 'member_call' && expr.value === 'try_get' && expr.left
          ? expr.left
          : expr.kind === 'call' && expr.value?.endsWith('.try_get')
            ? ({ kind: 'name', value: expr.value.slice(0, -8), span: expr.span } as Expr)
            : undefined;
        if (tryGetRecv) {
          if (currentLoopDepth + 1 > 2) {
            this.problem('E0108', 'loop nesting exceeds two (SmallMap.try_get uses an ENUMERATE loop)', expr.span, frames);
            return unwind();
          }
          const base = expression(tryGetRecv, scope, origin, frames);
          if (base === 'Error') return unwind();
          const sm = parseSmallMapType(base);
          if (!sm) { this.problem('E0412', `try_get requires SmallMap, got ${base}`, expr.span, frames); return unwind(); }
          const args = expr.args ?? [];
          if (args.length !== 1) { this.problem('E0502', 'SmallMap.try_get expects 1 key argument', expr.span, frames); return unwind(); }
          const kt = expression(args[0]!, scope, origin, frames);
          if (kt === 'Error') return unwind();
          if (!typeMatches(kt, sm.keyType)) { this.problem('E0405', `SmallMap.try_get expects key ${sm.keyType}, got ${kt}`, args[0]!.span, frames); return unwind(); }
          emitSmallMapLookup(emitter, sm, this.program.enums, this.program.structs, 'try_get', expr.span, origin);
          return ['Bool', sm.valueType];
        }
        if (expr.kind !== 'call') {
          this.problem('E0125', 'tuple destructuring requires a multi-return builtin call (mul128_wide, add_carry, sub_carry, split, less_swap, tx_token_balance, map.try_get)', expr.span, frames);
          return unwind();
        }
        const name = expr.value!, args = expr.args ?? [];
        if (name === 'mul128_wide') {
          if (args.length !== 2) { this.problem('E0502', 'mul128_wide expects two numeric/byte operands', expr.span, frames); return unwind(); }
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return unwind();
          if ((!isNumeric(a) && !acceptsBytes(a)) || (!isNumeric(b) && !acceptsBytes(b))) {
            const bad = (!isNumeric(a) && !acceptsBytes(a)) ? a : b;
            this.problem('E0405', 'mul128_wide expects Int/Amount or bytes operands', expr.span, frames, taggedHashHelp(bad, 'bytes')); return unwind();
          }
          // MUL128_WIDE pops b, a -> pushes high, low (delta 0).
          emitter.op('MUL128_WIDE', expr.span, origin, 0);
          return ['Bytes(8192)', 'Bytes(8192)'];
        }
        if (name === 'add_carry' || name === 'sub_carry') {
          if (args.length !== 3) { this.problem('E0502', `${name} expects a, b, and carry/borrow Int`, expr.span, frames); return unwind(); }
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames), cIn = expression(args[2]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error' || cIn === 'Error') return unwind();
          if ((!isNumeric(a) && !acceptsBytes(a)) || (!isNumeric(b) && !acceptsBytes(b)) || cIn !== 'Int') {
            const bad = (!isNumeric(a) && !acceptsBytes(a)) ? a : (!isNumeric(b) && !acceptsBytes(b)) ? b : cIn;
            this.problem('E0405', `${name} expects Int/Amount/bytes operands and Int carry`, expr.span, frames, taggedHashHelp(bad, 'bytes')); return unwind();
          }
          // ADDCARRY/SUBCARRY pops carry, b, a -> pushes out, flag (delta -1).
          emitter.op(name === 'add_carry' ? 'ADDCARRY' : 'SUBCARRY', expr.span, origin, -1);
          return ['Bytes(8192)', 'Int'];
        }
        if (name === 'split') {
          if (args.length !== 2) { this.problem('E0502', 'split expects bytes value and Int offset', expr.span, frames); return unwind(); }
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return unwind();
          if (!acceptsBytes(a) || b !== 'Int') { this.problem('E0405', 'split expects bytes and Int offset', expr.span, frames, !acceptsBytes(a) ? taggedHashHelp(a, 'bytes') : {}); return unwind(); }
          // SPLIT pops offset, value -> pushes left, right (delta 0).
          emitter.op('SPLIT', expr.span, origin, 0);
          return ['Bytes(8192)', 'Bytes(8192)'];
        }
        if (name === 'less_swap') {
          if (args.length !== 2) { this.problem('E0502', 'less_swap expects two byte values', expr.span, frames); return unwind(); }
          const a = expression(args[0]!, scope, origin, frames), b = expression(args[1]!, scope, origin, frames);
          if (a === 'Error' || b === 'Error') return unwind();
          if (!acceptsBytes(a) || !acceptsBytes(b)) { this.problem('E0405', 'less_swap expects byte values', expr.span, frames, taggedHashHelp(!acceptsBytes(a) ? a : b, 'bytes')); return unwind(); }
          // LESSSWAP pops b, a -> pushes smaller, larger (delta 0).
          emitter.op('LESSSWAP', expr.span, origin, 0);
          return [a === b ? a : 'Bytes(8192)', a === b ? b : 'Bytes(8192)'];
        }
        if (name === 'tx_token_balance') {
          if (args.length !== 1) { this.problem('E0502', 'tx_token_balance expects TokenId', expr.span, frames); return unwind(); }
          const a = expression(args[0]!, scope, origin, frames);
          if (a === 'Error') return unwind();
          if (!acceptsTokenId(a)) {
            this.problem('E0405', `tx_token_balance expects TokenId, got ${a}`, args[0]!.span, frames, taggedHashHelp(a, 'TokenId'));
            return unwind();
          }
          // TXTOKENBALANCE pops asset -> pushes N(in), N(out) (delta +1).
          emitter.op('TXTOKENBALANCE', expr.span, origin, 1);
          return ['Amount', 'Amount'];
        }
        this.problem('E0125', `function ${name} does not return a 2-tuple`, expr.span, frames);
        return unwind();
      };
      emitBlock = (body, scope, origin, frames, returning) => {
        const introduced: string[] = [];
        let introducedSlots = 0;
        const forget = (): void => { for (const name of introduced) scope.delete(name); introduced.length = 0; introducedSlots = 0; };
        const dropTop = (span: Span): void => {
          for (let n = introducedSlots; n > 0; n--) emitter.op('DROP', span, origin, -1);
          forget();
        };
        // Locals sit under the return value. ROLL 1 brings each one to the top.
        const buryReturn = (span: Span): void => {
          for (let n = introducedSlots; n > 0; n--) {
            emitter.number(1n, span, origin); emitter.op('ROLL', span, origin, -1); emitter.op('DROP', span, origin, -1);
          }
          forget();
        };
        try {
          for (const stmt of body) {
            if (stmt.kind === 'let') {
              if (scope.has(stmt.name)) { this.problem('E0208', `let ${stmt.name} shadows a binding`, stmt.nameSpan, frames); continue; }
              const stDecl = this.program.structs?.get(stmt.type);
              if (stDecl) {
                const sName = emitStructUnpacked(stmt.expr, scope, origin, frames);
                if (sName === 'Error') continue;
                if (sName !== stmt.type) {
                  this.problem('E0414', `let ${stmt.name} expects ${stmt.type}, got ${sName}`, stmt.expr.span, frames);
                  for (let k = 0; k < stDecl.fields.length; k++) emitter.op('DROP', stmt.span, origin, -1);
                  continue;
                }
                const F = stDecl.fields.length;
                const slots = Array.from({ length: F }, (_, i) => emitter.height - F + i);
                scope.set(stmt.name, { kind: 'struct_local', type: stmt.type, slots, fieldTypes: stDecl.fields.map(f => f.type) });
                introduced.push(stmt.name);
                introducedSlots += F;
                continue;
              }
              const t = expression(stmt.expr, scope, origin, frames);
              if (t === 'Error') continue;
              if (!typeMatches(t, stmt.type)) {
                this.problem('E0414', `let ${stmt.name} expects ${stmt.type}, got ${t}`, stmt.expr.span, frames, taggedHashHelp(t, stmt.type));
                emitter.op('DROP', stmt.span, origin, -1); continue;
              }
              scope.set(stmt.name, { kind: 'local', type: stmt.type, index: emitter.height - 1 });
              introduced.push(stmt.name);
              introducedSlots += 1;
            } else if (stmt.kind === 'let_tuple') {
              const [va, vb] = stmt.variables;
              if (scope.has(va!.name)) { this.problem('E0208', `let ${va!.name} shadows a binding`, va!.span, frames); continue; }
              if (scope.has(vb!.name)) { this.problem('E0208', `let ${vb!.name} shadows a binding`, vb!.span, frames); continue; }
              const pair = emitTupleCall(stmt.expr, scope, origin, frames);
              if (pair === 'Error') continue;
              scope.set(va!.name, { kind: 'local', type: pair[0], index: emitter.height - 2 });
              scope.set(vb!.name, { kind: 'local', type: pair[1], index: emitter.height - 1 });
              introduced.push(va!.name, vb!.name);
              introducedSlots += 2;
            } else if (stmt.kind === 'require') emitRequire(stmt.expr, scope, origin, frames, stmt.span);
            else if (stmt.kind === 'if') {
              const t = expression(stmt.expr, scope, origin, frames);
              if (t === 'Error') continue;
              if (t !== 'Bool') { this.problem('E0404', `if requires Bool, got ${t}`, stmt.expr.span, frames); emitter.op('DROP', stmt.span, origin, -1); continue; }
              emitter.control('IF', stmt.span, origin);
              const before = emitter.height;
              if (emitBlock(stmt.then, scope, origin, frames, false) === 'Error') return 'Error';
              if (emitter.height !== before) this.fatal('E9001', 'then stack mismatch', stmt.span, frames);
              emitter.control('ELSE', stmt.span, origin);
              if (emitBlock(stmt.otherwise, scope, origin, frames, false) === 'Error') return 'Error';
              if (emitter.height !== before) this.fatal('E9001', 'else stack mismatch', stmt.span, frames);
              emitter.control('ENDIF', stmt.span, origin);
            } else {
              if (!returning) return this.problem('E0123', 'return must be the final statement of the helper', stmt.span, frames);
              const t = expression(stmt.expr, scope, origin, frames);
              if (t === 'Error') return 'Error';
              buryReturn(stmt.span);
              return t;
            }
          }
          if (returning) return this.problem('E0123', 'helper must end with return', body.at(-1)?.span ?? frames.at(-1)?.at, frames);
          dropTop(body.at(-1)?.span ?? frames.at(-1)?.at ?? { start: 0, end: 0 });
          return 'Bool';
        } finally { for (const name of introduced) scope.delete(name); }
      };
      type LoopContext =
        | { kind: 'enumerate'; baseHeight: number; contSlot?: number }
        | { kind: 'unroll'; baseHeight: number; doneSlot?: number; contSlot?: number };
      const checkEmptyLoopBody = (body: readonly Stmt[], scope: Env, loopDepth: number): void => {
        const introduced: string[] = [];
        try {
          for (let idx = 0; idx < body.length; idx++) {
            const s = body[idx]!;
            if (s.kind === 'break' || s.kind === 'continue') {
              if (idx !== body.length - 1) this.fatal('E0124', `unreachable statement after ${s.kind}`, body[idx + 1]!.span);
              continue;
            }
            if (s.kind === 'require') {
              const t = infer(s.expr!, scope, helperStack, []);
              if (t !== 'Error' && t !== 'Bool') this.problem('E0404', `require requires Bool, got ${t}`, s.expr?.span ?? s.span);
              continue;
            }
            if (s.kind === 'let') {
              const name = s.variable!;
              if (scope.has(name)) { this.problem('E0208', `let ${name} shadows a binding`, s.nameSpan ?? s.span); continue; }
              const t = infer(s.expr!, scope, helperStack, []);
              if (t === 'Error') continue;
              if (s.type && !typeMatches(t, s.type)) {
                this.problem('E0414', `let ${name} expects ${s.type}, got ${t}`, s.expr!.span, [], taggedHashHelp(t, s.type));
                continue;
              }
              scope.set(name, { kind: 'local', type: s.type ?? t, index: 0 });
              introduced.push(name);
              continue;
            }
            if (s.kind === 'let_tuple') {
              const [va, vb] = s.variables!;
              if (scope.has(va!.name)) { this.problem('E0208', `let ${va!.name} shadows a binding`, va!.span); continue; }
              if (scope.has(vb!.name)) { this.problem('E0208', `let ${vb!.name} shadows a binding`, vb!.span); continue; }
              scope.set(va!.name, { kind: 'local', type: 'Int', index: 0 });
              scope.set(vb!.name, { kind: 'local', type: 'Int', index: 0 });
              introduced.push(va!.name, vb!.name);
              continue;
            }
            if (s.kind === 'assign') {
              const name = s.variable!, existing = scope.get(name);
              if (!existing) this.fatal('E0410', `local ${name} must be initialized at method top level`, s.span);
              const t = infer(s.expr!, scope, helperStack, []);
              if (t === 'Error') continue;
              if (existing.kind === 'struct_local') {
                if (s.assignOp !== '=' || t !== existing.type) this.fatal('E0409', `cannot assign ${t} to ${existing.type}`, s.expr?.span ?? s.span);
              } else if (existing.kind !== 'local') {
                this.fatal('E0409', `cannot assign ${name}`, s.span);
              } else if (s.assignOp === '=' && editionAtLeast(this.resolvedEdition, '2026.4') && !isNumeric(existing.type)) {
                if (!typeMatches(t, existing.type)) this.fatal('E0409', `cannot assign ${t} to ${existing.type}`, s.expr?.span ?? s.span);
              } else if (!isNumeric(existing.type) || !isNumeric(t)) {
                this.fatal('E0408', 'numeric local required', s.expr?.span ?? s.span);
              }
              continue;
            }
            if (s.kind === 'if') {
              const t = infer(s.expr!, scope, helperStack, []);
              if (t !== 'Error' && t !== 'Bool') this.problem('E0404', `if requires Bool, got ${t}`, s.expr?.span ?? s.span);
              checkEmptyLoopBody(s.then ?? [], scope, loopDepth);
              checkEmptyLoopBody(s.otherwise ?? [], scope, loopDepth);
              continue;
            }
            if (s.kind === 'for') {
              if (!s.unroll && loopDepth + 1 > 2) this.fatal('E0108', 'loop nesting exceeds two', s.span);
              if (s.collection === 'range') {
                const st = infer(s.rangeStart!, scope, helperStack, []);
                const et = infer(s.rangeEnd!, scope, helperStack, []);
                if (st !== 'Error' && st !== 'Int') this.fatal('E0405', `range loop start expects Int, got ${st}`, s.rangeStart!.span);
                if (et !== 'Error' && et !== 'Int') this.fatal('E0405', `range loop end expects Int, got ${et}`, s.rangeEnd!.span);
                if (s.rangeMax) {
                  const mt = infer(s.rangeMax, scope, helperStack, []);
                  if (mt !== 'Error' && mt !== 'Int') this.fatal('E0405', `range loop max bound expects Int, got ${mt}`, s.rangeMax.span);
                }
                const vName = s.variable!;
                if (scope.has(vName)) this.fatal('E0206', `loop variable ${vName} shadows binding`, s.nameSpan ?? s.span);
                scope.set(vName, { kind: 'local', type: 'Int', index: 0 });
                checkEmptyLoopBody(s.then ?? [], scope, s.unroll ? loopDepth : loopDepth + 1);
                scope.delete(vName);
              } else if (s.collection === 'tx.inputs' || s.collection === 'tx.outputs') {
                const vName = s.variable!;
                if (scope.has(vName)) this.fatal('E0206', `loop variable ${vName} shadows binding`, s.span);
                scope.set(vName, { kind: 'local', type: s.collection === 'tx.inputs' ? 'InputIndex' : 'OutputIndex', index: 0 });
                checkEmptyLoopBody(s.then ?? [], scope, loopDepth + 1);
                scope.delete(vName);
              } else {
                infer(s.mapExpr!, scope, helperStack, []);
                checkEmptyLoopBody(s.then ?? [], scope, loopDepth + 1);
              }
            }
          }
        } finally {
          for (const name of introduced) scope.delete(name);
        }
      };
      const statements = (body: Stmt[], targetEnv: Env, nested = false, loopCtx?: LoopContext): void => {
        const introduced: string[] = [];
        let introducedSlots = 0;
        try {
          for (let idx = 0; idx < body.length; idx++) {
            const stmt = body[idx]!;
            if (stmt.kind === 'break') {
              if (!loopCtx) this.fatal('E0124', 'break is only allowed inside a for loop', stmt.span);
              if (idx !== body.length - 1) this.fatal('E0124', 'unreachable statement after break', body[idx + 1]!.span);
              if (loopCtx.kind === 'unroll') {
                // Inside @unroll: NEVER emit OP_BREAK (which would break an enclosing outer loop).
                emitter.number(1n, stmt.span);
                emitReplaceAt(emitter, emitter.height - 1 - loopCtx.doneSlot!, stmt.span);
                continue;
              }
              const savedHeight = emitter.height;
              for (let d = emitter.height - loopCtx.baseHeight; d > 0; d--) emitter.op('DROP', stmt.span, undefined, -1);
              // P03: BREAK (0x6b) pops N(depth) only and always exits.
              emitter.number(1n, stmt.span);
              emitter.op('BREAK', stmt.span, undefined, -1);
              emitter.height = savedHeight;
              continue;
            }
            if (stmt.kind === 'continue') {
              if (!loopCtx) this.fatal('E0124', 'continue is only allowed inside a for loop', stmt.span);
              if (idx !== body.length - 1) this.fatal('E0124', 'unreachable statement after continue', body[idx + 1]!.span);
              emitter.number(1n, stmt.span);
              emitReplaceAt(emitter, emitter.height - 1 - loopCtx.contSlot!, stmt.span);
              continue;
            }
            if (stmt.kind === 'let') {
              const name = stmt.variable!;
              if (targetEnv.has(name)) { this.problem('E0208', `let ${name} shadows a binding`, stmt.nameSpan ?? stmt.span); continue; }
              const inferredType = stmt.type ?? infer(stmt.expr!, targetEnv, helperStack, []);
              if (inferredType === 'Error') continue;
              const stDecl = this.program.structs?.get(inferredType);
              if (stDecl) {
                const sName = emitStructUnpacked(stmt.expr!, targetEnv, undefined, []);
                if (sName === 'Error') continue;
                if (sName !== inferredType) {
                  this.problem('E0414', `let ${name} expects ${inferredType}, got ${sName}`, stmt.expr!.span);
                  for (let k = 0; k < stDecl.fields.length; k++) emitter.op('DROP', stmt.span, undefined, -1);
                  continue;
                }
                const F = stDecl.fields.length;
                const slots = Array.from({ length: F }, (_, i) => emitter.height - F + i);
                targetEnv.set(name, { kind: 'struct_local', type: inferredType, slots, fieldTypes: stDecl.fields.map(f => f.type) });
                if (nested) { introduced.push(name); introducedSlots += F; }
                continue;
              }
              const t = expression(stmt.expr!, targetEnv);
              if (t === 'Error') continue;
              if (stmt.type && !typeMatches(t, stmt.type)) {
                this.problem('E0414', `let ${name} expects ${stmt.type}, got ${t}`, stmt.expr!.span, [], taggedHashHelp(t, stmt.type));
                emitter.op('DROP', stmt.span, undefined, -1);
                continue;
              }
              const boundType = stmt.type ?? t;
              if (boundType === SMALL_MAP_EMPTY_SENTINEL || boundType === MERKLE_MAP_EMPTY_SENTINEL) {
                this.problem('E0414', `let ${name} requires an explicit map type annotation`, stmt.span);
                emitter.op('DROP', stmt.span, undefined, -1);
                continue;
              }
              targetEnv.set(name, { kind: 'local', type: boundType, index: emitter.height - 1 });
              if (nested) { introduced.push(name); introducedSlots += 1; }
              continue;
            }
            if (stmt.kind === 'let_tuple') {
              const [va, vb] = stmt.variables!;
              if (targetEnv.has(va!.name)) { this.problem('E0208', `let ${va!.name} shadows a binding`, va!.span); continue; }
              if (targetEnv.has(vb!.name)) { this.problem('E0208', `let ${vb!.name} shadows a binding`, vb!.span); continue; }
              const pair = emitTupleCall(stmt.expr!, targetEnv, undefined, []);
              if (pair === 'Error') continue;
              targetEnv.set(va!.name, { kind: 'local', type: pair[0], index: emitter.height - 2 });
              targetEnv.set(vb!.name, { kind: 'local', type: pair[1], index: emitter.height - 1 });
              if (nested) { introduced.push(va!.name, vb!.name); introducedSlots += 2; }
              continue;
            }
            if (stmt.kind === 'for') {
              if (stmt.collection === 'map.keys' || stmt.collection === 'map.entries') {
                if (currentLoopDepth + 1 > 2) this.fatal('E0108', 'loop nesting exceeds two', stmt.span);
                const mapType = expression(stmt.mapExpr!, targetEnv);
                if (mapType === 'Error') continue;
                const sm = parseSmallMapType(mapType);
                if (!sm) { this.problem('E0109', `for loop requires SmallMap, got ${mapType}`, stmt.mapExpr!.span); emitter.op('DROP', stmt.span, undefined, -1); continue; }
                const isEntries = stmt.collection === 'map.entries';
                const kName = isEntries ? stmt.variables![0]!.name : stmt.variable!;
                const vName = isEntries ? stmt.variables![1]!.name : undefined;
                if (targetEnv.has(kName)) this.fatal('E0206', `loop variable ${kName} shadows binding`, stmt.span);
                if (vName && targetEnv.has(vName)) this.fatal('E0206', `loop variable ${vName} shadows binding`, stmt.span);

                // Frame: [blob, count, off=1, prevKey=""]
                emitPick(emitter, 0, stmt.span); // blob
                emitSmallMapLen(emitter, sm.maxEntries, stmt.span); // count
                emitter.number(1n, stmt.span); // off = 1
                emitter.push(new Uint8Array(0), stmt.span, undefined, false); // prevKey = ""
                const beforeLoop = emitter.height;
                emitter.number(BigInt(sm.maxEntries), stmt.span);
                emitter.op('ENUMERATE', stmt.span); // pushes `i`: depths i=0, prevKey=1, off=2, count=3, blob=4
                currentLoopDepth++;
                try {
                  emitPick(emitter, 0, stmt.span); // i
                  emitPick(emitter, 4, stmt.span); // count (was 3, +1)
                  emitter.op('LESSTHAN', stmt.span, undefined, -1);
                  emitter.control('IF', stmt.span);
                  {
                    // Read (entryKey, entryVal, nextOff) from (blob, off)
                    emitPick(emitter, 4, stmt.span); // blob
                    emitPick(emitter, 3, stmt.span); // off (was 2, +1)
                    emitReadSmallMapEntry(emitter, sm, this.program.enums, this.program.structs, stmt.span);
                    // Stack: [blob, count, off, prevKey, i, entryKey, entryVal, nextOff]
                    // Depths: nextOff=0, entryVal=1, entryKey=2, i=3, prevKey=4, off=5, count=6, blob=7

                    // Verify strict ascending order for i > 0
                    emitPick(emitter, 3, stmt.span); // i
                    emitter.number(0n, stmt.span);
                    emitter.op('GREATERTHAN', stmt.span, undefined, -1);
                    emitter.control('IF', stmt.span);
                    {
                      emitPick(emitter, 4, stmt.span); // prevKey
                      emitPick(emitter, 3, stmt.span); // entryKey (was 2, +1)
                      emitUnsignedLELess(emitter, stmt.span);
                      emitter.op('VERIFY', stmt.span, undefined, -1);
                    }
                    emitter.control('ENDIF', stmt.span);

                    // Update off = nextOff (depth 5)
                    emitReplaceAt(emitter, 5, stmt.span);
                    // Stack: [blob, count, off, prevKey, i, entryKey, entryVal]
                    // Update prevKey = copy of entryKey (depth 3 -> 4 with copy)
                    emitPick(emitter, 1, stmt.span); // entryKey copy
                    emitReplaceAt(emitter, 4, stmt.span);

                    const kl = packedTypeLayout(sm.keyType, this.program.enums, this.program.structs);
                    const vl = packedTypeLayout(sm.valueType, this.program.enums, this.program.structs);
                    if (isEntries) {
                      // Decode entryVal on top if fixed
                      if (vl.kind === 'fixed') emitDecodeFixedValue(emitter, sm.valueType, this.program.enums, stmt.span);
                      // Decode entryKey at depth 1 if fixed
                      if (kl.kind === 'fixed') {
                        emitter.op('SWAP', stmt.span);
                        emitDecodeFixedValue(emitter, sm.keyType, this.program.enums, stmt.span);
                        emitter.op('SWAP', stmt.span);
                      }
                      const kIdx = emitter.height - 2;
                      const vIdx = emitter.height - 1;
                      targetEnv.set(kName, { kind: 'local', type: sm.keyType, index: kIdx });
                      targetEnv.set(vName!, { kind: 'local', type: sm.valueType, index: vIdx });
                      const hasCont = containsUnnestedContinue(stmt.then!);
                      let contSlot: number | undefined;
                      if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                      statements(stmt.then!, targetEnv, true, { kind: 'enumerate', baseHeight: beforeLoop, ...(contSlot !== undefined ? { contSlot } : {}) });
                      if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                      targetEnv.delete(kName);
                      targetEnv.delete(vName!);
                      emitter.op('DROP', stmt.span, undefined, -1);
                      emitter.op('DROP', stmt.span, undefined, -1);
                    } else {
                      emitter.op('DROP', stmt.span, undefined, -1); // drop entryVal
                      if (kl.kind === 'fixed') emitDecodeFixedValue(emitter, sm.keyType, this.program.enums, stmt.span);
                      const kIdx = emitter.height - 1;
                      targetEnv.set(kName, { kind: 'local', type: sm.keyType, index: kIdx });
                      const hasCont = containsUnnestedContinue(stmt.then!);
                      let contSlot: number | undefined;
                      if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                      statements(stmt.then!, targetEnv, true, { kind: 'enumerate', baseHeight: beforeLoop, ...(contSlot !== undefined ? { contSlot } : {}) });
                      if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                      targetEnv.delete(kName);
                      emitter.op('DROP', stmt.span, undefined, -1);
                    }
                  }
                  emitter.control('ENDIF', stmt.span);
                } finally {
                  currentLoopDepth--;
                }
                if (emitter.height !== beforeLoop + 1) this.fatal('E9001', 'SmallMap loop body stack mismatch', stmt.span);
                emitter.op('DROP', stmt.span, undefined, -1); // drop i
                emitter.op('ENDENUMERATE', stmt.span);
                // Verify exact end of blob (off == blob.length) and drop [blob, count, off, prevKey]
                // Stack: [blob, count, off, prevKey] -> depths: prevKey=0, off=1, count=2, blob=3
                emitter.op('DROP', stmt.span, undefined, -1); // drop prevKey -> [blob, count, off]
                emitPick(emitter, 2, stmt.span); // blob
                emitter.op('SIZE', stmt.span, undefined, 1);
                emitter.op('NIP', stmt.span, undefined, -1); // blob.length
                emitter.op('NUMEQUAL', stmt.span, undefined, -1); // off == blob.length
                emitter.op('VERIFY', stmt.span, undefined, -1); // [blob, count]
                emitter.op('DROP', stmt.span, undefined, -1);
                emitter.op('DROP', stmt.span, undefined, -1);
                continue;
              }
              if (stmt.collection === 'range') {
                const name = stmt.variable!;
                if (targetEnv.has(name)) this.fatal('E0206', `loop variable ${name} shadows binding`, stmt.nameSpan ?? stmt.span);
                const startT = infer(stmt.rangeStart!, targetEnv, helperStack, []);
                const endT = infer(stmt.rangeEnd!, targetEnv, helperStack, []);
                if (startT === 'Error' || endT === 'Error') continue;
                if (startT !== 'Int') this.fatal('E0405', `range loop start expects Int, got ${startT}`, stmt.rangeStart!.span);
                if (endT !== 'Int') this.fatal('E0405', `range loop end expects Int, got ${endT}`, stmt.rangeEnd!.span);

                const hasCont = containsUnnestedContinue(stmt.then!);
                if (stmt.rangeMax !== undefined) {
                  // Runtime-bounded range loop: `for i in start..end max K`
                  if (stmt.unroll) this.fatal('E0109', '@unroll is not allowed on runtime-bounded (max K) loops', stmt.span);
                  if (currentLoopDepth + 1 > 2) this.fatal('E0108', 'loop nesting exceeds two', stmt.span);
                  const maxT = infer(stmt.rangeMax, targetEnv, helperStack, []);
                  if (maxT === 'Error') continue;
                  if (maxT !== 'Int') this.fatal('E0405', `range loop max bound expects Int, got ${maxT}`, stmt.rangeMax.span);
                  const kVal = constInt(stmt.rangeMax, targetEnv);
                  if (kVal === undefined || kVal < 1n || kVal > 256n) {
                    this.fatal('E0109', 'range loop max bound must be a compile-time constant in 1..256', stmt.rangeMax.span);
                  }
                  const startConst = constInt(stmt.rangeStart!, targetEnv);
                  if (startConst === 0n) {
                    // `for i in 0..count max K`: fail-closed `0 <= count <= K`, then ENUMERATE(K) + COND_BREAK on idx >= count.
                    const ct = expression(stmt.rangeEnd!, targetEnv);
                    if (ct === 'Error') continue;
                    // Fail-closed: require(0 <= count <= K) via WITHIN(count, 0, K + 1)
                    emitter.op('DUP', stmt.span, undefined, 1);
                    emitter.number(0n, stmt.span);
                    emitter.number(kVal + 1n, stmt.span);
                    emitter.op('WITHIN', stmt.span, undefined, -2);
                    emitter.op('VERIFY', stmt.span, undefined, -1);
                    // Pre-allocate iSlot below ENUMERATE so COND_BREAK exits at exact loopBaseHeight.
                    emitter.number(0n, stmt.span);
                    const loopBaseHeight = emitter.height;
                    emitter.number(kVal, stmt.span);
                    emitter.op('ENUMERATE', stmt.span); // [..., count, iSlot, idx]
                    currentLoopDepth++;
                    try {
                      emitter.op('DUP', stmt.span, undefined, 1); // [..., count, iSlot, idx, idx]
                      emitPick(emitter, 3, stmt.span); // [..., count, iSlot, idx, idx, count]
                      emitter.op('GREATERTHANOREQUAL', stmt.span, undefined, -1); // [..., count, iSlot, idx, done]
                      emitter.op('ROT', stmt.span); // [..., count, idx, done, iSlot]
                      emitter.op('DROP', stmt.span, undefined, -1); // [..., count, idx, done]
                      emitter.number(1n, stmt.span); // [..., count, idx, done, 1]
                      emitter.op('COND_BREAK', stmt.span, undefined, -2); // [..., count, idx] (height == loopBaseHeight)
                      targetEnv.set(name, { kind: 'local', type: 'Int', index: loopBaseHeight - 1 });
                      let contSlot: number | undefined;
                      if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                      statements(stmt.then!, targetEnv, true, { kind: 'enumerate', baseHeight: loopBaseHeight, ...(contSlot !== undefined ? { contSlot } : {}) });
                      if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                    } finally {
                      currentLoopDepth--;
                      targetEnv.delete(name);
                    }
                    if (emitter.height !== loopBaseHeight) this.fatal('E9001', 'range loop body stack mismatch', stmt.span);
                    emitter.op('ENDENUMERATE', stmt.span);
                    emitter.op('DROP', stmt.span, undefined, -1); // drop iSlot
                    emitter.op('DROP', stmt.span, undefined, -1); // drop count
                    continue;
                  }
                  // General `for i in start..end max K`
                  const st = expression(stmt.rangeStart!, targetEnv);
                  if (st === 'Error') continue;
                  const et = expression(stmt.rangeEnd!, targetEnv);
                  if (et === 'Error') { emitter.op('DROP', stmt.span, undefined, -1); continue; }
                  // Fail-closed: require(end >= start) before computing count = end - start
                  emitter.op('DUP', stmt.span, undefined, 1); // [..., start, end, end]
                  emitPick(emitter, 2, stmt.span); // [..., start, end, end, start]
                  emitter.op('GREATERTHANOREQUAL', stmt.span, undefined, -1);
                  emitter.op('VERIFY', stmt.span, undefined, -1); // [..., start, end]
                  emitPick(emitter, 1, stmt.span); // [..., start, end, start]
                  emitter.op('SUB', stmt.span, undefined, -1); // [..., start, count]
                  // Fail-closed: require(0 <= count <= K)
                  emitter.op('DUP', stmt.span, undefined, 1);
                  emitter.number(0n, stmt.span);
                  emitter.number(kVal + 1n, stmt.span);
                  emitter.op('WITHIN', stmt.span, undefined, -2);
                  emitter.op('VERIFY', stmt.span, undefined, -1);
                  emitter.number(0n, stmt.span); // iSlot
                  const loopBaseHeight = emitter.height;
                  emitter.number(kVal, stmt.span);
                  emitter.op('ENUMERATE', stmt.span); // [..., start, count, iSlot, idx]
                  currentLoopDepth++;
                  try {
                    emitter.op('DUP', stmt.span, undefined, 1);
                    emitPick(emitter, 3, stmt.span); // count
                    emitter.op('GREATERTHANOREQUAL', stmt.span, undefined, -1);
                    emitter.op('ROT', stmt.span);
                    emitter.op('DROP', stmt.span, undefined, -1);
                    emitter.number(1n, stmt.span);
                    emitter.op('COND_BREAK', stmt.span, undefined, -2); // [..., start, count, idx]
                    emitPick(emitter, 2, stmt.span); // start
                    emitter.op('ADD', stmt.span, undefined, -1); // [..., start, count, idx + start]
                    targetEnv.set(name, { kind: 'local', type: 'Int', index: loopBaseHeight - 1 });
                    let contSlot: number | undefined;
                    if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                    statements(stmt.then!, targetEnv, true, { kind: 'enumerate', baseHeight: loopBaseHeight, ...(contSlot !== undefined ? { contSlot } : {}) });
                    if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                  } finally {
                    currentLoopDepth--;
                    targetEnv.delete(name);
                  }
                  if (emitter.height !== loopBaseHeight) this.fatal('E9001', 'range loop body stack mismatch', stmt.span);
                  emitter.op('ENDENUMERATE', stmt.span);
                  emitter.op('DROP', stmt.span, undefined, -1); // drop iSlot
                  emitter.op('DROP', stmt.span, undefined, -1); // drop count
                  emitter.op('DROP', stmt.span, undefined, -1); // drop start
                  continue;
                }

                // Constant-bounded range loop: `for i in start..end` (or `@unroll for i in start..end`)
                const startVal = constInt(stmt.rangeStart!, targetEnv);
                const endVal = constInt(stmt.rangeEnd!, targetEnv);
                if (startVal === undefined || endVal === undefined) {
                  this.fatal('E0109', 'range loop bounds must be compile-time constants (or specify `max K` for runtime bounds)', stmt.span);
                }
                if (startVal < 0n || endVal < 0n) {
                  this.fatal('E0109', `range loop constant bounds must be non-negative (got ${startVal}..${endVal})`, stmt.span);
                }
                if (endVal < startVal) {
                  this.fatal('E0109', `range loop end (${endVal}) must be >= start (${startVal})`, stmt.span);
                }
                const count = endVal - startVal;
                if (count > 256n) {
                  this.fatal('E0109', `range loop trip count (${count}) exceeds maximum 256`, stmt.span);
                }

                if (stmt.unroll) {
                  if (count > 16n) {
                    this.fatal('E0109', `@unroll range loop trip count (${count}) exceeds maximum 16`, stmt.span);
                  }
                  if (count === 0n) {
                    targetEnv.set(name, { kind: 'constant', type: 'Int', data: encodedInt(startVal) });
                    try { checkEmptyLoopBody(stmt.then!, targetEnv, currentLoopDepth); } finally { targetEnv.delete(name); }
                    continue;
                  }
                  const hasBreak = containsUnnestedBreak(stmt.then!);
                  let doneSlot: number | undefined;
                  if (hasBreak) {
                    emitter.number(0n, stmt.span);
                    doneSlot = emitter.height - 1;
                  }
                  for (let k = 0n; k < count; k++) {
                    targetEnv.set(name, { kind: 'constant', type: 'Int', data: encodedInt(startVal + k) });
                    try {
                      if (hasBreak && k > 0n) {
                        emitPick(emitter, emitter.height - 1 - doneSlot!, stmt.span);
                        emitter.op('NOT', stmt.span);
                        emitter.control('IF', stmt.span);
                        const beforeArm = emitter.height;
                        let contSlot: number | undefined;
                        if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                        statements(stmt.then!, targetEnv, true, { kind: 'unroll', baseHeight: beforeArm, doneSlot, ...(contSlot !== undefined ? { contSlot } : {}) });
                        if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                        if (emitter.height !== beforeArm) this.fatal('E9001', '@unroll loop body stack mismatch', stmt.span);
                        emitter.control('ELSE', stmt.span);
                        emitter.control('ENDIF', stmt.span);
                      } else {
                        const beforeIter = emitter.height;
                        let contSlot: number | undefined;
                        if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                        statements(stmt.then!, targetEnv, true, { kind: 'unroll', baseHeight: beforeIter, ...(doneSlot !== undefined ? { doneSlot } : {}), ...(contSlot !== undefined ? { contSlot } : {}) });
                        if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                        if (emitter.height !== beforeIter) this.fatal('E9001', '@unroll loop body stack mismatch', stmt.span);
                      }
                    } finally {
                      targetEnv.delete(name);
                    }
                  }
                  if (hasBreak) emitter.op('DROP', stmt.span, undefined, -1);
                  continue;
                }

                // Non-@unroll constant range loop -> literal N(count) ENUMERATE ... ENDENUMERATE
                if (currentLoopDepth + 1 > 2) this.fatal('E0108', 'loop nesting exceeds two', stmt.span);
                if (count === 0n) {
                  targetEnv.set(name, { kind: 'constant', type: 'Int', data: encodedInt(startVal) });
                  try { checkEmptyLoopBody(stmt.then!, targetEnv, currentLoopDepth + 1); } finally { targetEnv.delete(name); }
                  continue;
                }
                const before = emitter.height;
                emitter.number(count, stmt.span);
                emitter.op('ENUMERATE', stmt.span);
                if (startVal !== 0n) {
                  emitter.number(startVal, stmt.span);
                  emitter.op('ADD', stmt.span, undefined, -1);
                }
                targetEnv.set(name, { kind: 'local', type: 'Int', index: before });
                currentLoopDepth++;
                try {
                  let contSlot: number | undefined;
                  if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                  statements(stmt.then!, targetEnv, true, { kind: 'enumerate', baseHeight: before, ...(contSlot !== undefined ? { contSlot } : {}) });
                  if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
                } finally {
                  currentLoopDepth--;
                }
                if (emitter.height !== before + 1) this.fatal('E9001', 'loop body stack mismatch', stmt.span);
                emitter.op('DROP', stmt.span, undefined, -1);
                emitter.op('ENDENUMERATE', stmt.span);
                targetEnv.delete(name);
                continue;
              }
              const name = stmt.variable!;
              if (targetEnv.has(name)) this.fatal('E0206', `loop variable ${name} shadows binding`, stmt.span);
              if (currentLoopDepth + 1 > 2) this.fatal('E0108', 'loop nesting exceeds two', stmt.span);
              const before = emitter.height;
              // P03: a loop over inputs or outputs is the count followed by
              // ENUMERATE, which pops it as the bound and pushes each index.
              emitter.op(stmt.collection === 'tx.inputs' ? 'TXINPUTCOUNT' : 'TXOUTPUTCOUNT', stmt.span, undefined, 1);
              emitter.op('ENUMERATE', stmt.span);
              targetEnv.set(name, { kind: 'local', type: stmt.collection === 'tx.inputs' ? 'InputIndex' : 'OutputIndex', index: before });
              currentLoopDepth++;
              const hasCont = containsUnnestedContinue(stmt.then!);
              try {
                let contSlot: number | undefined;
                if (hasCont) { emitter.number(0n, stmt.span); contSlot = emitter.height - 1; }
                statements(stmt.then!, targetEnv, true, { kind: 'enumerate', baseHeight: before, ...(contSlot !== undefined ? { contSlot } : {}) });
                if (hasCont) emitter.op('DROP', stmt.span, undefined, -1);
              } finally {
                currentLoopDepth--;
              }
              if (emitter.height !== before + 1) this.fatal('E9001', 'loop body stack mismatch', stmt.span);
              emitter.op('DROP', stmt.span, undefined, -1);
              emitter.op('ENDENUMERATE', stmt.span);
              targetEnv.delete(name); continue;
            }
            if (stmt.kind === 'assign') {
              const name = stmt.variable!, existing = targetEnv.get(name);
              if (!existing && opts.bodyLocalNames?.has(name) && (nested || stmt.assignOp !== '=')) {
                this.fatal('E0421', `wallet clause cannot reference body-local variable "${name}"`, stmt.span);
              }
              if (!existing && (nested || stmt.assignOp !== '=')) this.fatal('E0410', `local ${name} must be initialized at method top level`, stmt.span);
              if (editionAtLeast(this.resolvedEdition, '2026.4') && stmt.assignOp === '=') {
                if (existing && existing.kind === 'struct_local') {
                  const sName = emitStructUnpacked(stmt.expr!, targetEnv, undefined, []);
                  if (sName === 'Error') continue;
                  if (sName !== existing.type) this.fatal('E0409', `cannot assign ${sName} to ${existing.type}`, stmt.expr?.span ?? stmt.span);
                  // Stack has new [f_0..f_{F-1}] on top; replace each slot from F-1 down to 0.
                  for (let si = existing.slots.length - 1; si >= 0; si--) {
                    const depth = emitter.height - 1 - existing.slots[si]!;
                    emitReplaceAt(emitter, depth, stmt.span);
                  }
                  continue;
                }
                if (!existing) {
                  const peekT = infer(stmt.expr!, targetEnv, helperStack, []);
                  if (peekT !== 'Error' && this.program.structs?.has(peekT)) {
                    const sName = emitStructUnpacked(stmt.expr!, targetEnv, undefined, []);
                    if (sName === 'Error') continue;
                    const stDecl = this.program.structs.get(sName)!;
                    const F = stDecl.fields.length;
                    const slots = Array.from({ length: F }, (_, i) => emitter.height - F + i);
                    targetEnv.set(name, { kind: 'struct_local', type: sName, slots, fieldTypes: stDecl.fields.map(f => f.type) });
                    continue;
                  }
                }
                if (existing && existing.kind === 'local' && !isNumeric(existing.type)) {
                  const t = expression(stmt.expr!, targetEnv);
                  if (t === 'Error') continue;
                  if (!typeMatches(t, existing.type)) this.fatal('E0409', `cannot assign ${t} to ${existing.type}`, stmt.expr?.span ?? stmt.span);
                  const depth = emitter.height - 1 - existing.index;
                  emitReplaceAt(emitter, depth, stmt.span);
                  continue;
                }
              }
              if (existing && (existing.kind !== 'local' || (existing.type !== 'Int' && existing.type !== 'Amount'))) this.fatal('E0409', `cannot assign ${name}`, stmt.span);
              if (stmt.assignOp !== '=') {
                emitter.number(BigInt(emitter.height - 1 - existing!.index), stmt.span); emitter.op('PICK', stmt.span);
              }
              const t = expression(stmt.expr!, targetEnv);
              if (t === 'Error') continue;
              if (editionAtLeast(this.resolvedEdition, '2026.4') && !existing && stmt.assignOp === '=' && !isNumeric(t)) {
                if (t === SMALL_MAP_EMPTY_SENTINEL || t === MERKLE_MAP_EMPTY_SENTINEL) {
                  this.fatal('E0414', `assignment to ${name} requires an explicit map type annotation (use \`let ${name}: SmallMap<...> = ...\`)`, stmt.span);
                }
                targetEnv.set(name, { kind: 'local', type: t, index: emitter.height - 1 });
                continue;
              }
              if (t !== 'Int' && t !== 'Amount') this.fatal('E0408', 'numeric local required', stmt.expr?.span ?? stmt.span);
              if (stmt.assignOp !== '=') emitter.op(stmt.assignOp === '+=' ? 'ADD' : 'SUB', stmt.span, undefined, -1);
              if (!existing) targetEnv.set(name, { kind: 'local', type: t, index: emitter.height - 1 });
              else {
                const oldHeight = emitter.height - 1;
                const depth = oldHeight - existing.index;
                emitter.number(BigInt(depth), stmt.span); emitter.op('ROLL', stmt.span, undefined, -1); emitter.op('DROP', stmt.span, undefined, -1);
                for (let i = 0; i < depth - 1; i++) { emitter.number(BigInt(depth - 1), stmt.span); emitter.op('ROLL', stmt.span, undefined, -1); }
                targetEnv.set(name, { ...existing, type: t === 'Amount' ? 'Amount' : existing.type });
              }
              continue;
            }
            if (stmt.kind === 'require') { emitRequire(stmt.expr!, targetEnv, undefined, [], stmt.span); continue; }
            const t = expression(stmt.expr!, targetEnv);
            if (t === 'Error') continue;
            if (t !== 'Bool') { this.problem('E0404', `${stmt.kind} requires Bool, got ${t}`, stmt.expr?.span ?? stmt.span); emitter.op('DROP', stmt.span, undefined, -1); continue; }
            if (
              loopCtx?.kind === 'enumerate' &&
              stmt.otherwise!.length === 0 &&
              stmt.then!.length === 1 &&
              stmt.then![0]!.kind === 'break' &&
              emitter.height - 1 === loopCtx.baseHeight
            ) {
              // Fast path: `if (c) { break; }` with zero inner locals to drop -> native COND_BREAK.
              emitter.number(1n, stmt.span);
              emitter.op('COND_BREAK', stmt.span, undefined, -2);
              continue;
            }
            {
              emitter.control('IF', stmt.span);
              const before = emitter.height;
              statements(stmt.then!, targetEnv, true, loopCtx);
              if (emitter.height !== before) this.fatal('E9001', 'then stack mismatch', stmt.span);
              emitter.control('ELSE', stmt.span);
              statements(stmt.otherwise!, targetEnv, true, loopCtx);
              if (emitter.height !== before) this.fatal('E9001', 'else stack mismatch', stmt.span);
              emitter.control('ENDIF', stmt.span);
            }
            if (idx < body.length - 1 && loopCtx) {
              const mayCont = loopCtx.contSlot !== undefined &&
                (containsUnnestedContinue(stmt.then!) || containsUnnestedContinue(stmt.otherwise!));
              const unrollDoneSlot = loopCtx.kind === 'unroll' ? loopCtx.doneSlot : undefined;
              const mayBreakUnroll = unrollDoneSlot !== undefined &&
                (containsUnnestedBreak(stmt.then!) || containsUnnestedBreak(stmt.otherwise!));
              if (mayCont || mayBreakUnroll) {
                if (mayCont && mayBreakUnroll) {
                  emitPick(emitter, emitter.height - 1 - loopCtx.contSlot!, stmt.span);
                  emitPick(emitter, emitter.height - 1 - unrollDoneSlot!, stmt.span);
                  emitter.op('BOOLOR', stmt.span, undefined, -1);
                  emitter.op('NOT', stmt.span);
                } else if (mayCont) {
                  emitPick(emitter, emitter.height - 1 - loopCtx.contSlot!, stmt.span);
                  emitter.op('NOT', stmt.span);
                } else {
                  emitPick(emitter, emitter.height - 1 - unrollDoneSlot!, stmt.span);
                  emitter.op('NOT', stmt.span);
                }
                emitter.control('IF', stmt.span);
                const beforeRem = emitter.height;
                statements(body.slice(idx + 1), targetEnv, true, loopCtx);
                if (emitter.height !== beforeRem) this.fatal('E9001', 'loop remainder stack mismatch', stmt.span);
                emitter.control('ELSE', stmt.span);
                emitter.control('ENDIF', stmt.span);
                break;
              }
            }
          }
          for (let n = introducedSlots; n > 0; n--) emitter.op('DROP', body.at(-1)?.span ?? unitSpan, undefined, -1);
        } finally {
          for (const name of introduced) targetEnv.delete(name);
        }
      };
      if (opts.view) {
        // A view leaves exactly its result: the helper body's value with the
        // arguments rolled out from under it.
        const v = opts.view;
        const t = emitBlock(v.body, env, undefined, [], true);
        this.diag.checkpoint();
        if (t !== 'Error' && !typeMatches(t, v.result)) this.fatal('E0407', `view ${v.name} returns ${t}, declared ${v.result}`, helperReturn(v.body)?.expr.span ?? v.span, [], taggedHashHelp(t, v.result));
        for (let i = 0; i < stackParams.length; i++) {
          emitter.number(1n, unitSpan); emitter.op('ROLL', unitSpan, undefined, -1); emitter.op('DROP', unitSpan, undefined, -1);
        }
        if (emitter.height !== 1) this.fatal('E9001', 'compiled view final stack mismatch', unitSpan);
        const finished = emitter.finish(this.resolvedOptimizerVersion);
        return { script: finished.script, leaf: new Uint8Array(32), map: finished.map, templateSlots: finished.templateSlots,
          resources: { ...finished.resources, helperExpansions: emitter.expansions, dynamicSignatureChecks: 0 },
          argEncodings: new Map([...argEncodings].filter((e): e is [string, ArgEncoding] => e[1] !== null)) };
      }
      // 1. Consensus invariants in isolated lexical scope (constructor constants only; locals dropped after each invariant).
      const baseHeight = emitter.height;
      for (const inv of opts.consensusInvariants ?? []) {
        const invEnv: Env = new Map(constEnv);
        statements(inv.body, invEnv, false);
        while (emitter.height > baseHeight) emitter.op('DROP', inv.span, undefined, -1);
      }
      // 2. Consensus in -> body -> consensus out (shared sequential method scope).
      for (const cl of opts.consensusIn ?? []) {
        statements(cl.body, env, false);
      }
      statements(opts.body, env, false);
      for (const cl of opts.consensusOut ?? []) {
        statements(cl.body, env, false);
      }
      this.diag.checkpoint();
      for (let i = emitter.height - stackParams.length; i > 0; i--) emitter.op('DROP', unitSpan, undefined, -1);
      for (let i = 0; i < stackParams.length; i++) emitter.op('DROP', unitSpan, undefined, -1);
      emitter.number(1n, unitSpan);
      if (emitter.height !== 1) this.fatal('E9001', 'compiled method final stack mismatch', unitSpan);
      const finished = emitter.finish(this.resolvedOptimizerVersion); const script = finished.script;
      let loopMultiplier = 1, worstCaseSignatureChecks = 0;
      const loopStack: number[] = [];
      for (let i = 0; i < finished.map.length; i++) {
        const entry = finished.map[i]!;
        if (entry.op === 'ENUMERATE') {
          const prev = i > 0 ? finished.map[i - 1] : undefined;
          let bound = 256;
          if (prev) {
            const wire = script.subarray(prev.byteStart, prev.byteEnd);
            let n: number | undefined;
            if (wire.length === 1 && wire[0] === 0x00) n = 0;
            else if (wire.length === 1 && wire[0] === 0x4d) n = -1;
            else if (wire.length === 1 && wire[0]! >= 0x4e && wire[0]! <= 0x5d) n = wire[0]! - 0x4d;
            else if (wire.length === 17 && wire[0] === 16) {
              const v = decodedInt(wire.subarray(1));
              if (v >= 0n && v <= 256n) n = Number(v);
            }
            if (n !== undefined && n >= 0 && n <= 256) bound = n;
          }
          loopStack.push(bound);
          loopMultiplier *= bound;
        } else if (entry.op === 'ENDENUMERATE') {
          const bound = loopStack.pop() ?? 256;
          loopMultiplier = bound === 0 ? loopStack.reduce((a, b) => a * b, 1) : loopMultiplier / bound;
        } else if (entry.op === 'CHECKSIG' || entry.op === 'CHECKSIGVERIFY' || entry.op === 'CHECKDATASIG' ||
          entry.op === 'CHECKDATASIGVERIFY') worstCaseSignatureChecks += loopMultiplier;
        else if (entry.op === 'CHECKMULTISIG' || entry.op === 'CHECKMULTISIGVERIFY' ||
          entry.op === 'CHECKDATAMULTISIG' || entry.op === 'CHECKDATAMULTISIGVERIFY') {
          // The count m is the constant two instructions before CHECKMULTISIG,
          // three before CHECKDATAMULTISIG (its scheme is in between).
          const count = finished.map[i - (entry.op.startsWith('CHECKDATA') ? 3 : 2)];
          const wire = count ? script.subarray(count.byteStart, count.byteEnd) : new Uint8Array();
          const m = wire.length === 1 && wire[0]! >= 0x4e && wire[0]! <= 0x5d ? wire[0]! - 0x4d
            : wire.length === 17 && wire[0] === 16 && wire.subarray(2).every(b => b === 0) ? wire[1]! : 64;
          worstCaseSignatureChecks += loopMultiplier * (m >= 1 && m <= 64 ? m : 64);
        }
      }
      return { script, leaf: leafHash(script, this.hash), map: finished.map, templateSlots: finished.templateSlots,
        resources: { ...finished.resources,
          helperExpansions: emitter.expansions, dynamicSignatureChecks: worstCaseSignatureChecks },
        argEncodings: new Map([...argEncodings].filter((e): e is [string, ArgEncoding] => e[1] !== null)) };
  }
  compile(contractName = this.options.contract): ContractArtifact {
    const c = this.contract(contractName);
    const implementsEntries = checkAndBuildImplements(c, this.program, this.diag);
    const root = this.root(c.name); const bound = this.bound(c.name);
    const methods: MethodArtifact[] = c.methods.map(m => {
      const compiled = this.method(c.name,m.name);
      return { name: m.name, invocation:c.kind === 'token' ? 'mint' as const : 'spend' as const,
        ...(c.kind === 'token' ? { mintAmountParam:m.params[0]!.name } : {}),
        args: (c.kind === 'token' ? m.params.slice(1) : m.params).map(p => ({ name:p.name,type:p.type,...(compiled.argEncodings.get(p.name) as Pick<MethodArg, 'encoding' | 'signs'> | undefined) })), scriptHex: hex(compiled.script), leaf: hex(compiled.leaf),
        proof: root.proofs.get(m.name)!.map(hex), root: hex(root.root),
        ...(this.options.includeTemplateSlots ? { templateSlots: compiled.templateSlots } : {}),
        sourceMap: compiled.map, staticResources: compiled.resources };
    });
    const artifact: ContractArtifact = { ...(this.options.languageVersion === 1 ? { languageVersion: 1 as const } : {}), schema: 'lotus/contract-artifact/2', target: 'P01-P02-P03-candidate-2026-10-14',
      ...(this.commitmentProfile === 'reset' ? { commitmentProfile: 'reset' as const } : {}),
      contract: c.name, kind:c.kind,
      constructor: c.params.map(p => ({ name:p.name,type:p.type })), bindings: c.params.map(p => ({ name:p.name,...bound.get(p.name)!.binding })),
      methods, policy: { branches: [hex(root.root)], paths: [[0]], root: hex(root.root), treeRecipe: 'sorted-leaves-largest-power-split-v1' },
      compiler: { name: COMPILER_NAME, version: COMPILER_VERSION, edition: this.resolvedEdition, optimizerVersion: this.resolvedOptimizerVersion } };
    if (implementsEntries && implementsEntries.length > 0) {
      artifact.implements = implementsEntries;
    }
    const typesTable = buildArtifactTypesTable(this.program);
    if (typesTable) {
      artifact.types = typesTable;
    }
    if (hasContractSemantics(c)) {
      const walletScripts = new Map<string, string>();
      const collectAssignedLocals = (body: readonly Stmt[], out: Set<string>): void => {
        for (const stmt of body) {
          if (stmt.kind === 'assign' && stmt.variable) out.add(stmt.variable);
          else if (stmt.kind === 'let_tuple' && stmt.variables) {
            for (const v of stmt.variables) out.add(v.name);
          }
          if (stmt.then) collectAssignedLocals(stmt.then, out);
          if (stmt.otherwise) collectAssignedLocals(stmt.otherwise, out);
        }
      };
      for (let idx = 0; idx < (c.invariants ?? []).length; idx++) {
        const inv = c.invariants![idx]!;
        if (inv.enforcement === 'wallet') {
          const compiled = this.lowerScript({
            contract: c,
            bindings: bound,
            stackParams: [],
            span: inv.span,
            trackSlots: false,
            body: inv.body,
          });
          walletScripts.set(`invariant[${idx}]`, hex(compiled.script));
        }
      }
      for (const m of c.methods) {
        const stackParams = c.kind === 'token' ? [...m.params.slice(1), m.params[0]!] : m.params;
        const bodyLocals = new Set<string>();
        for (const cl of m.inClauses ?? []) if (cl.enforcement === 'consensus') collectAssignedLocals(cl.body, bodyLocals);
        collectAssignedLocals(m.body, bodyLocals);
        for (const cl of m.outClauses ?? []) if (cl.enforcement === 'consensus') collectAssignedLocals(cl.body, bodyLocals);
        for (let idx = 0; idx < (m.inClauses ?? []).length; idx++) {
          const cl = m.inClauses![idx]!;
          if (cl.enforcement === 'wallet') {
            const compiled = this.lowerScript({
              contract: c,
              bindings: bound,
              stackParams,
              span: cl.span,
              trackSlots: false,
              body: cl.body,
              bodyLocalNames: bodyLocals,
            });
            walletScripts.set(`${m.name}.in[${idx}]`, hex(compiled.script));
          }
        }
        for (let idx = 0; idx < (m.outClauses ?? []).length; idx++) {
          const cl = m.outClauses![idx]!;
          if (cl.enforcement === 'wallet') {
            const compiled = this.lowerScript({
              contract: c,
              bindings: bound,
              stackParams,
              span: cl.span,
              trackSlots: false,
              body: cl.body,
              bodyLocalNames: bodyLocals,
            });
            walletScripts.set(`${m.name}.out[${idx}]`, hex(compiled.script));
          }
        }
      }
      const warnings = lintProgram(this.program, c.name, this.diag.fallbackFile, artifact);
      artifact.semantics = buildContractSemantics({
        contract: c,
        methods,
        walletScripts,
        warnings,
      });
    }
    if (c.views?.length) {
      // A view may push another contract's root; that is no dependency of this contract's
      // scripts, so roots computed only for views are not reported as links.
      const before = new Set(this.rootMemo.keys());
      artifact.views = c.views.map(v => this.view(c, v, bound));
      for (const name of [...this.rootMemo.keys()]) if (!before.has(name)) this.rootMemo.delete(name);
    }
    return artifact;
  }
  /**
   * A view's script. It is compiled after the root and never enters the method
   * tree. Any opcode outside the pure set (transaction, coin, signature, lock,
   * loop) rejects the view, so it can read only its arguments and constants.
   */
  private view(c: Contract, v: ViewDecl, bound: Map<string, { bytes: Uint8Array; binding: Binding }>): ViewArtifact {
    const compiled = this.lowerScript({
      contract: c, bindings: bound, stackParams: v.params, span: v.span,
      trackSlots: !!this.options.includeTemplateSlots && c.name === this.options.contract, body: [], view: v,
    });
    for (const ins of decodeScript(compiled.script)) {
      if (isViewOpcode(ins.op)) continue;
      const entry = compiled.map.find(m => m.byteStart === ins.start);
      const op = entry?.op ?? `0x${ins.op.toString(16).padStart(2, '0')}`;
      this.fatal('E0427', `view ${v.name} cannot use ${op}: a view reads only its arguments and constructor values, never the transaction, a coin, a signature, a lock or a loop`, entry?.expandedFrom ?? entry?.source ?? v.span, [], {
        help: 'pass the value the wallet already knows (coin value, decoded state, height) as a view parameter',
      });
    }
    return { name: v.name, params: v.params.map(p => ({ name: p.name, type: p.type })), returns: v.result, scriptHex: hex(compiled.script),
      sourceMap: compiled.map, ...(this.options.includeTemplateSlots ? { templateSlots: compiled.templateSlots } : {}) };
  }
  /** Roots actually compiled for this program, including dependencies of the selected contract. */
  computedRoots(): { name: string; root: string; methods: { name: string; leaf: string }[] }[] {
    const out: { name: string; root: string; methods: { name: string; leaf: string }[] }[] = [];
    for (const [name, tree] of this.rootMemo) {
      const c = this.contract(name);
      out.push({ name, root: hex(tree.root), methods: c.methods.map(m => {
        const compiled = this.methodMemo.get(`${name}.${m.name}`);
        if (!compiled) this.fatal('E9001', `missing compiled method ${name}.${m.name}`, m.span);
        return { name: m.name, leaf: hex(compiled.leaf) };
      }) });
    }
    out.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    return out;
  }
}

function requireOptions(options: CompileOptions, bag: DiagnosticBag): void {
  try { resolveCommitmentProfile(options?.commitmentProfile); }
  catch (error) { bag.raise('E0601', (error as Error).message); }
  if (options?.languageVersion !== undefined && options.languageVersion !== 0 && options.languageVersion !== 1) bag.raise('E0132', 'unsupported languageVersion; expected 0 or 1');
  if (options?.edition !== undefined && !isSupportedCompilerEdition(options.edition)) {
    bag.raise('E0133', `unsupported compiler edition "${String(options.edition)}"; expected one of: ${SUPPORTED_COMPILER_EDITIONS.join(', ')}`);
  }
  if (options?.optimizerVersion !== undefined && !isSupportedOptimizerVersion(options.optimizerVersion)) {
    bag.raise('E0134', `unsupported optimizerVersion "${String(options.optimizerVersion)}"; expected one of: ${SUPPORTED_OPTIMIZER_VERSIONS.join(', ')}`);
  }
  if (options?.optimize === false && options?.optimizerVersion !== undefined && options.optimizerVersion !== 'none') {
    bag.raise('E0134', `conflicting compile options: optimize: false cannot be combined with optimizerVersion: "${options.optimizerVersion}"`);
  }
  if (options?.optimize === true && options?.optimizerVersion === 'none') {
    bag.raise('E0134', 'conflicting compile options: optimize: true cannot be combined with optimizerVersion: "none"');
  }
  if (options?.target !== undefined) {
    try { resolveTarget(options.target); } catch (error) { bag.raise('E1200', (error as Error).message); }
    if (options.target !== 'lotus-v2') bag.raise('E1201', 'compileContract emits Lotus policies only; use compileTargetContract for an explicit eCash script artifact.');
  }
  if (typeof options?.contract !== 'string' || !options.bindings || typeof options.bindings !== 'object') bag.raise('E0601', 'compile options require contract and bindings');
}
function openSource(source: string, file: string, sources = new SourceManager()): DiagnosticBag {
  if (!sources.get(file)) sources.add(file, source);
  return new DiagnosticBag(sources, file);
}
function singleModule(source: string, file: string, bag: DiagnosticBag, languageVersion: LanguageVersion = 0): Program {
  const program = new Parser(lex(source, file, bag), bag, languageVersion).parse();
  if (program.imports.length) bag.raise('E0121', 'import requires a package build (compilePackage)', program.imports[0]!.span);
  bag.checkpoint();
  return program;
}
export function compileContract(source: string, options: CompileOptions, file = '<source>'): ContractArtifact {
  const bag = openSource(source, file); requireOptions(options, bag);
  return withSource(new Compiler(singleModule(source, file, bag, options.languageVersion), options, bag).compile(), source, options, file);
}
function placeholderForType(type: ValueType, index: number): BoundValue {
  if (type === 'PublicKey') {
    const sk = new Uint8Array(32);
    const n = BigInt(index + 1);
    for (let i = 0; i < 8; i++) sk[31 - i] = Number((n >> BigInt(i * 8)) & 255n);
    return hex(schnorr.getPublicKey(sk));
  }
  if (type === 'Int' || type === 'Amount') return String(index + 1);
  if (type === 'Bool') return (index % 2) === 0;
  if (type === 'Signature') return ((index + 1) & 0xff).toString(16).padStart(2, '0').repeat(64);
  if (type.startsWith('Bytes(')) {
    const max = Number(type.slice(6, -1));
    const len = Math.min(max, 32);
    return ((index + 1) & 0xff).toString(16).padStart(2, '0').repeat(len);
  }
  return ((index + 1) & 0xff).toString(16).padStart(2, '0').repeat(32);
}
/**
 * Compile a parameterized `lotus/contract-artifact/2` template with `templateSlots`
 * metadata on every method so wallets can bind fresh constructor parameters on-device
 * via `instantiateContractArtifact(template, bindings)` without running the compiler.
 */
export function compileContractTemplate(
  source: string,
  options: Omit<CompileOptions, 'bindings' | 'includeTemplateSlots'> & { bindings?: CompileOptions['bindings'] },
  file = '<source>',
): ContractArtifact {
  const bag = openSource(source, file);
  const program = singleModule(source, file, bag, options.languageVersion);
  const contract = program.contracts.get(options.contract);
  if (!contract) { bag.raise('E0605', `unknown contract ${options.contract}`, program.contracts.values().next().value?.span); throw new Error(`unknown contract ${options.contract}`); }
  const existing = options.bindings?.[options.contract] ?? {};
  const filled: Record<string, BoundValue> = { ...existing };
  for (let i = 0; i < contract.params.length; i++) {
    const param = contract.params[i]!;
    if (!Object.hasOwn(filled, param.name)) {
      filled[param.name] = placeholderForType(param.type, i);
    }
  }
  const bindings: CompileOptions['bindings'] = { ...(options.bindings ?? {}), [options.contract]: filled };
  return compileContract(source, { ...options, bindings, includeTemplateSlots: true }, file);
}
function withSource(artifact: ContractArtifact, text: string, options: CompileOptions, file: string): ContractArtifact {
  return { ...artifact, source: { text, file, bindings: sourceBindings(options.bindings) } };
}

function verifyBuildGraph(artifact: ContractArtifact, contracts: Contract[], compiler: Compiler, compiledEntry: ContractArtifact): void {
  const build = artifact.build;
  if (!build || build.schema !== 'lotus/build-graph/1' || build.target !== artifact.target ||
      !Array.isArray(build.packages) || !Array.isArray(build.modules) ||
      !build.modules.some(module => module.id === build.root?.module && module.package === build.root.package) ||
      !build.packages.some(pkg => pkg.id === build.root?.package)) {
    throw new Error('linked artifact requires a package build graph');
  }
  const { digest, ...graph } = build;
  const hash = commitmentHasher(artifact.commitmentProfile);
  if (hex(hash('build-graph', new TextEncoder().encode(JSON.stringify(graph)))) !== digest) {
    throw new Error('artifact does not match its source: build graph digest');
  }
  if (compiledEntry.languageVersion === 1) {
    const instances = build.instances;
    if (build.interfaceVersion !== 'lotus/module-interface/lc1' || !Array.isArray(instances)) {
      throw new Error('artifact does not match its source: missing instance graph');
    }
    // LC1 embeds each bound program and, when selected directly, the entry module's declaration.
    const required = contracts.filter(contract => contract.name !== compiledEntry.contract || contract.span.module !== build.root.module);
    const names = new Set(instances.map(row => row?.name));
    if (names.size !== instances.length || !instances.every(row => typeof row?.template === 'string') ||
        required.some(contract => !names.has(contract.name))) {
      throw new Error('artifact does not match its source: instance names');
    }
    for (const instance of instances) {
      // The import alias is build provenance. The bound values and code can be recompiled from the linked program.
      const compiled = instance.name === artifact.contract ? compiledEntry : compiler.compile(instance.name);
      if (instance.root !== compiled.policy.root || JSON.stringify(instance.bindings) !== JSON.stringify(compiled.bindings)) {
        throw new Error(`artifact does not match its source: instance ${instance.name} bindings or root`);
      }
    }
  } else if (build.instances !== undefined || build.interfaceVersion !== undefined) {
    throw new Error('artifact does not match its source: instances require languageVersion 1');
  }
  const links = [];
  for (const root of compiler.computedRoots()) {
    if (root.name === artifact.contract) continue;
    const contract = contracts.find(row => row.name === root.name);
    const module = build.modules.find(row => row.id === contract?.span.module);
    const pkg = build.packages.find(row => row.id === module?.package);
    if (!contract || !module || !pkg) throw new Error(`artifact does not match its source: link package ${root.name}`);
    if (pkg.id === build.root.package) continue;
    const { name, root: branchRoot, methods } = root;
    links.push({ name, kind: contract.kind, package: pkg.id, module: module.id, packageDigest: pkg.treeDigest, root: branchRoot, methods });
  }
  if (JSON.stringify(artifact.links) !== JSON.stringify(links.length ? links : undefined)) {
    throw new Error('artifact does not match its source: links and package identities');
  }
}

/**
 * Recompile an artifact from its embedded source or linked program. The resulting scripts
 * must match the artifact's ABI, bindings and commitments.
 */
export function verifyArtifactSource(artifact: ContractArtifact): void {
  const s = artifact.source;
  const text = s && 'text' in s && typeof s.text === 'string' && typeof s.file === 'string';
  const linked = s && 'program' in s && s.program && Array.isArray(s.program.helpers) && Array.isArray(s.program.contracts);
  if (!s || (!text && !linked) || !s.bindings || typeof s.bindings !== 'object')
    throw new Error('artifact has no source; recompile it with this compiler');
  const c = artifact.compiler;
  if (!c || c.name !== COMPILER_NAME || c.version !== COMPILER_VERSION)
    throw new Error(`artifact compiler ${c?.name ?? '?'} ${c?.version ?? '?'} is not this compiler (${COMPILER_NAME} ${COMPILER_VERSION})`);
  const includeTemplateSlots = artifact.methods.some(m => m.templateSlots !== undefined);
  if (linked && includeTemplateSlots) throw new Error('linked templates are not supported');
  if (!linked && (artifact.build || artifact.links?.length)) {
    throw new Error('package commitments require a linked program');
  }
  const options: CompileOptions = { contract: artifact.contract, bindings: s.bindings, edition: c.edition, optimizerVersion: c.optimizerVersion,
    ...(artifact.commitmentProfile === undefined ? {} : { commitmentProfile: artifact.commitmentProfile }),
    ...(includeTemplateSlots ? { includeTemplateSlots: true } : {}),
    ...(artifact.languageVersion === undefined ? {} : { languageVersion: artifact.languageVersion }) };
  let fresh: ContractArtifact;
  let linkedCompiler: Compiler | undefined;
  try {
    if ('text' in s) fresh = compileContract(s.text, options, s.file);
    else {
      const program: Program = {
        ...(s.program.languageVersion === 1 ? { languageVersion: 1 as const } : {}),
        ...(s.program.edition !== undefined ? { edition: s.program.edition } : {}),
        ...(s.program.optimizerVersion !== undefined ? { optimizerVersion: s.program.optimizerVersion } : {}),
        ...(s.program.enums?.length ? { enums: new Map(s.program.enums.map(e => [e.name, e])) } : {}),
        ...(s.program.structs?.length ? { structs: new Map(s.program.structs.map(st => [st.name, st])) } : {}),
        ...(s.program.states?.length ? { states: new Map(s.program.states.map(st => [st.name, st])) } : {}),
        ...(s.program.interfaces?.length ? { interfaces: new Map(s.program.interfaces.map(i => [i.canonicalKey ?? i.name, i])) } : {}),
        helpers: new Map(s.program.helpers.map(h => [h.name, h])), contracts: new Map(s.program.contracts.map(x => [x.name, x])), imports: [],
      };
      const bag = new DiagnosticBag(new SourceManager(), '<source>'); requireOptions(options, bag);
      linkedCompiler = new Compiler(program, options, bag);
      fresh = { ...linkedCompiler.compile(), source: s };
    }
  } catch (error) { throw new Error(`artifact does not match its source: ${(error as Error).message.split('\n')[0]}`); }
  if ('program' in s && linkedCompiler) {
    verifyBuildGraph(artifact, s.program.contracts, linkedCompiler, fresh);
    const roots = linkedCompiler.computedRoots();
    // Links name roots this program computed; their package digests are build metadata.
    for (const link of artifact.links ?? []) {
      const root = roots.find(r => r.name === link.name);
      if (!root || root.root !== link.root || JSON.stringify(root.methods) !== JSON.stringify(link.methods))
        throw new Error(`artifact does not match its source: links ${link.name}`);
    }
    fresh = { ...fresh, ...(artifact.links ? { links: artifact.links } : {}), ...(artifact.build ? { build: artifact.build } : {}) };
  }
  const keys = new Set([...Object.keys(fresh), ...Object.keys(artifact)]);
  for (const key of keys) {
    if (JSON.stringify((fresh as Record<string, unknown>)[key]) !== JSON.stringify((artifact as Record<string, unknown>)[key]))
      throw new Error(`artifact does not match its source: ${key}`);
  }
}
export const compileGenericContract = compileContract;
export async function compileContractAsync(source: string, options: CompileOptions, onEvent?: (event: SchedulerEvent) => void, file = '<source>'): Promise<ContractArtifact> {
  const bag = openSource(source, file); requireOptions(options, bag);
  return withSource(await new Compiler(singleModule(source, file, bag, options.languageVersion), options, bag).compileAsync(onEvent), source, options, file);
}
export const compileGenericContractAsync = compileContractAsync;
/** @internal Package linker entry: parse one module (declaration-only modules may omit contracts). */
export function parseModuleSource(source: string, requireContract: boolean, file = '<source>', sources?: SourceManager, languageVersion: LanguageVersion = 0): Program {
  const bag = openSource(source, file, sources);
  if (languageVersion !== 0 && languageVersion !== 1) bag.raise('E0132', 'unsupported languageVersion; expected 0 or 1');
  const program = new Parser(lex(source, file, bag), bag, languageVersion).parse(requireContract);
  bag.checkpoint();
  return program;
}
/** @internal Package linker entry: compile an already linked program through the promise scheduler. */
export async function compileLinkedProgramAsync(program: Program, options: CompileOptions, onEvent?: (event: SchedulerEvent) => void, sources?: SourceManager): Promise<{ artifact: ContractArtifact; roots: { name: string; root: string; methods: { name: string; leaf: string }[] }[] }> {
  const bag = new DiagnosticBag(sources ?? new SourceManager(), '<source>');
  requireOptions(options, bag);
  const compiler = new Compiler(program, options, bag);
  const artifact = await compiler.compileAsync(onEvent);
  return { artifact, roots: compiler.computedRoots() };
}
export async function compileContractWithTrace(source: string, options: CompileOptions, file = '<source>'): Promise<{ artifact: ContractArtifact; trace: SchedulerEvent[] }> {
  const trace: SchedulerEvent[] = [];
  const artifact = await compileContractAsync(source, options, event => trace.push(event), file);
  return { artifact, trace };
}
export { lintProgram } from './lints.js';
/**
 * Compile `source` (throwing on errors) and return advisory lint warnings for the selected
 * contract. Warnings never change the artifact.
 */
export function lintContract(source: string, options: CompileOptions, file = '<source>'): Diagnostic[] {
  const compiled = compileContract(source, options, file);
  return lintProgram(parseModuleSource(source, true, file, undefined, options.languageVersion ?? 0), options.contract, file, compiled);
}
export function methodLeafHash(artifact: ContractArtifact, method: string): { kind: 'MethodLeafHash'; hex: string } {
  const m = artifact.methods.find(x => x.name === method); if (!m) throw new Error(`unknown method ${method}`);
  return { kind: 'MethodLeafHash', hex: m.leaf };
}
export function contractRootHash(artifact: ContractArtifact): { kind: 'ContractRootHash'; hex: string } {
  return { kind: 'ContractRootHash', hex: artifact.policy.root };
}
