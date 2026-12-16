/**
 * Deterministic Design-by-Contract (DbC) & provenance semantics (`lotus/contract-semantics/1`)
 * for Lotus Language Edition "2026.3".
 *
 * Produces canonical normalized IR (key-sorted, span-free), sorted `reads[]`,
 * `BLAKE3(canonical(semantics))` hash, and static check summaries.
 */
import { blake3 } from '@noble/hashes/blake3';
import { artifactSpan, hex, unhex, type Span } from './compiler.js';
import type { Diagnostic } from './diagnostics.js';
import {
  isTaggedHashType,
  type ClauseDecl,
  type Contract,
  type DocMetadata,
  type Enforcement,
  type Expr,
  type MethodArtifact,
  type Stmt,
  type ValueType,
} from './ast.js';
import { staticInvocationCu } from './vm-cost.js';

export const CONTRACT_SEMANTICS_SCHEMA = 'lotus/contract-semantics/1' as const;

export type SemanticSpan = { start: number; end: number; module?: string };

export type AssumptionEntry = {
  key: string;
  value: string;
  note?: string;
  span: SemanticSpan;
};

export type LineageMetadata = {
  supersedes?: string;
  intent?: string;
};

export type DiagnosticSummary = {
  code: string;
  severity: 'error' | 'warning' | 'note';
  message: string;
  span?: SemanticSpan;
};

export type CanonicalIrExpr =
  | { kind: 'binary'; left: CanonicalIrExpr; op: string; right: CanonicalIrExpr }
  | { kind: 'bool'; value: boolean }
  | { kind: 'call'; args: CanonicalIrExpr[]; name: string }
  | { kind: 'index'; index: CanonicalIrExpr; target: CanonicalIrExpr }
  | { kind: 'member'; field: string; target: CanonicalIrExpr }
  | { kind: 'member_call'; args: CanonicalIrExpr[]; method: string; target: CanonicalIrExpr }
  | { kind: 'name'; name: string }
  | { kind: 'number'; value: string }
  | { kind: 'string'; value: string }
  | { base?: CanonicalIrExpr; fields: { expr: CanonicalIrExpr; name: string }[]; kind: 'struct_lit'; name: string }
  | { kind: 'unary'; op: string; operand: CanonicalIrExpr };

export type CanonicalIrStmt =
  | { kind: 'assign'; op: '=' | '+=' | '-='; value: CanonicalIrExpr; variable: string }
  | { kind: 'break' }
  | { kind: 'continue' }
  | { body: CanonicalIrStmt[]; collection: 'tx.inputs' | 'tx.outputs' | 'map.keys' | 'map.entries' | 'range'; kind: 'for'; mapExpr?: CanonicalIrExpr; rangeEnd?: CanonicalIrExpr; rangeMax?: CanonicalIrExpr; rangeStart?: CanonicalIrExpr; unroll?: boolean; variable?: string; variables?: string[] }
  | { condition: CanonicalIrExpr; kind: 'if'; otherwise: CanonicalIrStmt[]; then: CanonicalIrStmt[] }
  | { expr: CanonicalIrExpr; kind: 'let'; type?: ValueType; variable: string }
  | { expr: CanonicalIrExpr; kind: 'let_tuple'; variables: string[] }
  | { expr: CanonicalIrExpr; kind: 'require' };

export type ClauseSemantics = {
  id: string;
  enforcement: Enforcement;
  span: SemanticSpan;
  scriptHex?: string;
  ir: CanonicalIrStmt[];
  reads: string[];
};

export type MethodSemantics = {
  notice?: string;
  params?: Record<string, string>;
  in: ClauseSemantics[];
  out: ClauseSemantics[];
};

export type StaticChecksSummary = {
  warnings: DiagnosticSummary[];
  maxCu: number;
  maxScriptBytes: number;
  maxStackItems: number;
};

export type ContractSemantics = {
  schema: typeof CONTRACT_SEMANTICS_SCHEMA;
  entityId?: string;
  notice?: string;
  lineage?: LineageMetadata;
  assumptions: AssumptionEntry[];
  invariants: ClauseSemantics[];
  methods: Record<string, MethodSemantics>;
  staticChecks: StaticChecksSummary;
};

const encoder = new TextEncoder();

function compareCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic JSON serialization with recursively sorted object keys and omitted undefined values. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(k => record[k] !== undefined).sort(compareCodepoint);
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
}

/** Compute `BLAKE3(canonical(semantics))` as 64 lowercase hex chars. */
export function computeSemanticsHash(semantics: ContractSemantics): string {
  return hex(blake3(encoder.encode(canonicalJson(semantics))));
}

/** Normalize an AST expression into canonical, span-free, key-sorted IR. */
export function normalizeExpr(expr: Expr): CanonicalIrExpr {
  switch (expr.kind) {
    case 'number':
      return { kind: 'number', value: expr.value! };
    case 'bool':
      return { kind: 'bool', value: expr.value === 'true' };
    case 'string':
      return { kind: 'string', value: expr.value! };
    case 'struct_lit':
      return {
        ...(expr.base ? { base: normalizeExpr(expr.base) } : {}),
        fields: (expr.fields ?? []).map(f => ({ expr: normalizeExpr(f.expr), name: f.name })),
        kind: 'struct_lit',
        name: expr.value!,
      };
    case 'name':
      return { kind: 'name', name: expr.value! };
    case 'unary':
      return { kind: 'unary', op: expr.value!, operand: normalizeExpr(expr.right!) };
    case 'binary':
      return {
        kind: 'binary',
        left: normalizeExpr(expr.left!),
        op: expr.value!,
        right: normalizeExpr(expr.right!),
      };
    case 'call':
      return {
        args: (expr.args ?? []).map(normalizeExpr),
        kind: 'call',
        name: expr.value!,
      };
    case 'index':
      return {
        index: normalizeExpr(expr.right!),
        kind: 'index',
        target: normalizeExpr(expr.left!),
      };
    case 'member':
      return {
        field: expr.value!,
        kind: 'member',
        target: normalizeExpr(expr.left!),
      };
    case 'member_call':
      return {
        args: (expr.args ?? []).map(normalizeExpr),
        kind: 'member_call',
        method: expr.value!,
        target: normalizeExpr(expr.left!),
      };
  }
}

/** Normalize an AST statement into canonical, span-free, key-sorted IR. */
export function normalizeStmt(stmt: Stmt): CanonicalIrStmt {
  switch (stmt.kind) {
    case 'require':
      return { expr: normalizeExpr(stmt.expr!), kind: 'require' };
    case 'if':
      return {
        condition: normalizeExpr(stmt.expr!),
        kind: 'if',
        otherwise: (stmt.otherwise ?? []).map(normalizeStmt),
        then: (stmt.then ?? []).map(normalizeStmt),
      };
    case 'for':
      return {
        body: (stmt.then ?? []).map(normalizeStmt),
        collection: stmt.collection!,
        kind: 'for',
        ...(stmt.mapExpr ? { mapExpr: normalizeExpr(stmt.mapExpr) } : {}),
        ...(stmt.rangeEnd ? { rangeEnd: normalizeExpr(stmt.rangeEnd) } : {}),
        ...(stmt.rangeMax ? { rangeMax: normalizeExpr(stmt.rangeMax) } : {}),
        ...(stmt.rangeStart ? { rangeStart: normalizeExpr(stmt.rangeStart) } : {}),
        ...(stmt.unroll ? { unroll: true } : {}),
        ...(stmt.variable !== undefined ? { variable: stmt.variable } : {}),
        ...(stmt.variables ? { variables: stmt.variables.map(v => v.name) } : {}),
      };
    case 'assign':
      return {
        kind: 'assign',
        op: stmt.assignOp!,
        value: normalizeExpr(stmt.expr!),
        variable: stmt.variable!,
      };
    case 'let':
      return {
        expr: normalizeExpr(stmt.expr!),
        kind: 'let',
        ...(stmt.type ? { type: stmt.type } : {}),
        variable: stmt.variable!,
      };
    case 'let_tuple':
      return {
        expr: normalizeExpr(stmt.expr!),
        kind: 'let_tuple',
        variables: (stmt.variables ?? []).map(v => v.name),
      };
    case 'break':
      return { kind: 'break' };
    case 'continue':
      return { kind: 'continue' };
  }
}

/** Normalize a clause statement list into canonical IR. */
export function normalizeStmts(stmts: readonly Stmt[]): CanonicalIrStmt[] {
  return stmts.map(normalizeStmt);
}

const INTROSPECTION_CALLS = new Set([
  'checksig',
  'checkmultisig',
  'checkdatasig',
  'checksig_with',
  'checkmultisig_with',
  'sighash',
  'check_lock',
  'check_sequence',
  'state_verify',
  'enforce_output',
  'tx_token_in',
  'tx_token_out',
  'tx_token_balance',
]);

/** Collect sorted, deduplicated read references from a clause body. */
export function collectClauseReads(stmts: readonly Stmt[]): string[] {
  const reads = new Set<string>();
  const loopVars = new Map<string, 'tx.inputs' | 'tx.outputs'>();
  const locals = new Set<string>();

  const walkExpr = (expr: Expr | undefined): void => {
    if (!expr) return;
    if (expr.kind === 'name' && expr.value) {
      const val = expr.value;
      const dot = val.indexOf('.');
      const root = dot >= 0 ? val.slice(0, dot) : val;
      const loopCol = loopVars.get(root);
      if (loopCol) {
        reads.add(dot >= 0 ? `${loopCol}${val.slice(dot)}` : loopCol);
      } else if (!locals.has(root)) {
        reads.add(val);
      }
      return;
    }
    if (expr.kind === 'index') {
      if (expr.left?.kind === 'name' && (expr.left.value === 'tx.inputs' || expr.left.value === 'tx.outputs' || expr.left.value === 'tx.reads')) {
        reads.add(expr.left.value);
      } else {
        walkExpr(expr.left);
      }
      walkExpr(expr.right);
      return;
    }
    if (expr.kind === 'member') {
      if (expr.left?.kind === 'index' && expr.left.left?.kind === 'name' &&
          (expr.left.left.value === 'tx.inputs' || expr.left.left.value === 'tx.outputs' || expr.left.left.value === 'tx.reads')) {
        reads.add(`${expr.left.left.value}.${expr.value}`);
        walkExpr(expr.left.right);
        return;
      }
      if (expr.left?.kind === 'member' && expr.left.value === 'coin' &&
          expr.left.left?.kind === 'index' && expr.left.left.left?.kind === 'name' &&
          expr.left.left.left.value === 'tx.inputs') {
        reads.add(`tx.inputs.coin.${expr.value}`);
        walkExpr(expr.left.left.right);
        return;
      }
      walkExpr(expr.left);
      return;
    }
    if (expr.kind === 'member_call') {
      if (expr.left?.kind === 'index' && expr.left.left?.kind === 'name' &&
          (expr.left.left.value === 'tx.inputs' || expr.left.left.value === 'tx.outputs' || expr.left.left.value === 'tx.reads')) {
        reads.add(`${expr.left.left.value}.${expr.value}`);
        walkExpr(expr.left.right);
      } else {
        walkExpr(expr.left);
      }
      for (const arg of expr.args ?? []) walkExpr(arg);
      return;
    }
    if (expr.kind === 'call' && expr.value) {
      const name = expr.value;
      const dot = name.indexOf('.');
      const root = dot >= 0 ? name.slice(0, dot) : name;
      const loopCol = loopVars.get(root);
      if (loopCol && dot >= 0) {
        reads.add(`${loopCol}${name.slice(dot)}`);
      } else if (name.startsWith('this.coin.')) {
        reads.add(name);
      } else if (INTROSPECTION_CALLS.has(name)) {
        reads.add(name);
      }
      for (const arg of expr.args ?? []) walkExpr(arg);
      return;
    }
    walkExpr(expr.left);
    walkExpr(expr.right);
    for (const arg of expr.args ?? []) walkExpr(arg);
  };

  const walkStmts = (body: readonly Stmt[]): void => {
    for (const stmt of body) {
      if (stmt.kind === 'require') {
        walkExpr(stmt.expr);
      } else if (stmt.kind === 'if') {
        walkExpr(stmt.expr);
        walkStmts(stmt.then ?? []);
        walkStmts(stmt.otherwise ?? []);
      } else if (stmt.kind === 'for') {
        if (stmt.collection === 'tx.inputs' || stmt.collection === 'tx.outputs') {
          reads.add(stmt.collection);
          const prev = stmt.variable ? loopVars.get(stmt.variable) : undefined;
          if (stmt.variable) loopVars.set(stmt.variable, stmt.collection);
          walkStmts(stmt.then ?? []);
          if (stmt.variable) {
            if (prev) loopVars.set(stmt.variable, prev);
            else loopVars.delete(stmt.variable);
          }
        } else if (stmt.collection === 'range') {
          walkExpr(stmt.rangeStart);
          walkExpr(stmt.rangeEnd);
          walkExpr(stmt.rangeMax);
          walkStmts(stmt.then ?? []);
        } else {
          walkExpr(stmt.mapExpr);
          walkStmts(stmt.then ?? []);
        }
      } else if (stmt.kind === 'let') {
        walkExpr(stmt.expr);
        if (stmt.variable) locals.add(stmt.variable);
      } else if (stmt.kind === 'assign') {
        walkExpr(stmt.expr);
        if (stmt.variable && stmt.assignOp === '=') locals.add(stmt.variable);
      } else if (stmt.kind === 'let_tuple') {
        walkExpr(stmt.expr);
        for (const v of stmt.variables ?? []) locals.add(v.name);
      }
    }
  };

  walkStmts(stmts);
  return [...reads].sort(compareCodepoint);
}

function docHasContent(doc: DocMetadata | undefined): boolean {
  if (!doc) return false;
  return Boolean(
    doc.entityId !== undefined ||
    doc.supersedes !== undefined ||
    doc.intent !== undefined ||
    (doc.assumptions && doc.assumptions.length > 0) ||
    doc.notice !== undefined ||
    (doc.params && Object.keys(doc.params).length > 0),
  );
}

/** Returns true iff the contract declares any `///` provenance or DbC clauses. */
export function hasContractSemantics(contract: Contract): boolean {
  if (docHasContent(contract.doc)) return true;
  if (contract.invariants && contract.invariants.length > 0) return true;
  for (const method of contract.methods) {
    if (docHasContent(method.doc)) return true;
    if (method.inClauses && method.inClauses.length > 0) return true;
    if (method.outClauses && method.outClauses.length > 0) return true;
  }
  return false;
}

function argMaxBytes(type: ValueType): number {
  if (type === 'Signature') return 64;
  if (type === 'Bytes8') return 8;
  if (type === 'PublicKey' || type === 'Bytes32' || isTaggedHashType(type)) return 32;
  if (type === 'Int' || type === 'Amount' || type === 'Bool') return 16;
  if (type.startsWith('Bytes(')) return Number(type.slice(6, -1));
  return 32;
}

function buildClauseSemantics(id: string, clause: ClauseDecl, scriptHex?: string): ClauseSemantics {
  return {
    id,
    enforcement: clause.enforcement,
    span: artifactSpan(clause.span),
    ...(scriptHex !== undefined ? { scriptHex } : {}),
    ir: normalizeStmts(clause.body),
    reads: collectClauseReads(clause.body),
  };
}

export type BuildContractSemanticsInput = {
  contract: Contract;
  methods: readonly MethodArtifact[];
  walletScripts: ReadonlyMap<string, string>;
  warnings: readonly Diagnostic[];
};

/** Construct a deterministic `lotus/contract-semantics/1` object. */
export function buildContractSemantics(input: BuildContractSemanticsInput): ContractSemantics {
  const { contract, methods, walletScripts, warnings } = input;
  const doc = contract.doc;
  const lineage: LineageMetadata | undefined =
    doc?.supersedes !== undefined || doc?.intent !== undefined
      ? {
          ...(doc.supersedes !== undefined ? { supersedes: doc.supersedes } : {}),
          ...(doc.intent !== undefined ? { intent: doc.intent } : {}),
        }
      : undefined;

  const assumptions: AssumptionEntry[] = (doc?.assumptions ?? []).map(a => ({
    key: a.key,
    value: a.value,
    ...(a.note !== undefined ? { note: a.note } : {}),
    span: artifactSpan(a.span),
  }));

  const invariants: ClauseSemantics[] = (contract.invariants ?? []).map((inv, idx) => {
    const id = `invariant[${idx}]`;
    return buildClauseSemantics(id, inv, walletScripts.get(id));
  });

  const methodsRecord: Record<string, MethodSemantics> = {};
  for (const m of contract.methods) {
    const mDoc = m.doc;
    const sortedParams = mDoc?.params && Object.keys(mDoc.params).length > 0
      ? Object.fromEntries(Object.keys(mDoc.params).sort(compareCodepoint).map(k => [k, mDoc.params![k]!]))
      : undefined;
    const inEntries = (m.inClauses ?? []).map((cl, idx) => {
      const id = `${m.name}.in[${idx}]`;
      return buildClauseSemantics(id, cl, walletScripts.get(id));
    });
    const outEntries = (m.outClauses ?? []).map((cl, idx) => {
      const id = `${m.name}.out[${idx}]`;
      return buildClauseSemantics(id, cl, walletScripts.get(id));
    });
    methodsRecord[m.name] = {
      ...(mDoc?.notice !== undefined ? { notice: mDoc.notice } : {}),
      ...(sortedParams !== undefined ? { params: sortedParams } : {}),
      in: inEntries,
      out: outEntries,
    };
  }

  let maxCu = 0;
  let maxScriptBytes = 0;
  let maxStackItems = 0;
  for (const m of methods) {
    maxScriptBytes = Math.max(maxScriptBytes, m.staticResources.scriptBytes);
    maxStackItems = Math.max(maxStackItems, m.staticResources.maxStackItems);
    const argSizes = m.args.map(a => argMaxBytes(a.type));
    if (m.invocation === 'mint') argSizes.push(16);
    const cu = Number(staticInvocationCu(unhex(m.scriptHex), argSizes, 256, 256));
    if (Number.isFinite(cu)) maxCu = Math.max(maxCu, cu);
  }

  const warningSummaries: DiagnosticSummary[] = warnings.map(w => ({
    code: w.code,
    severity: w.severity,
    message: w.message,
    ...(w.primary?.span ? { span: artifactSpan(w.primary.span) } : {}),
  }));

  return {
    schema: CONTRACT_SEMANTICS_SCHEMA,
    ...(doc?.entityId !== undefined ? { entityId: doc.entityId } : {}),
    ...(doc?.notice !== undefined ? { notice: doc.notice } : {}),
    ...(lineage !== undefined ? { lineage } : {}),
    assumptions,
    invariants,
    methods: methodsRecord,
    staticChecks: {
      warnings: warningSummaries,
      maxCu,
      maxScriptBytes,
      maxStackItems,
    },
  };
}
