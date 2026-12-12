/**
 * Advisory lints over a parsed program. Lints never change compilation: a contract
 * with warnings compiles to the same artifact. Each warning has a stable `W` code.
 */
import type { Contract, ContractArtifact, Expr, Method, Program, Stmt } from './generic.js';
import { at, diagnostic, type Diagnostic } from './diagnostics.js';

function walkExpr(expr: Expr | undefined, visit: (e: Expr) => void): void {
  if (!expr) return;
  visit(expr);
  walkExpr(expr.left, visit); walkExpr(expr.right, visit);
  for (const arg of expr.args ?? []) walkExpr(arg, visit);
}
function walkStmts(body: Stmt[] | undefined, visit: (s: Stmt, loops: Stmt[]) => void, loops: Stmt[] = []): void {
  for (const s of body ?? []) {
    visit(s, loops);
    const inner = s.kind === 'for' ? [...loops, s] : loops;
    walkStmts(s.then, visit, inner); walkStmts(s.otherwise, visit, inner);
  }
}
function mentions(expr: Expr | undefined, name: string): boolean {
  let found = false;
  walkExpr(expr, e => { if (e.value === name || (e.kind === 'name' && e.value?.startsWith(`${name}.`))) found = true; });
  return found;
}
const COMPARISONS = new Set(['==', '!=', '<', '>', '<=', '>=']);

/**
 * W0701: a loop over the outputs compares an output's value with `this.coin.value`, and
 * no loop over the inputs refers to `this.root`. Each input under this policy runs the
 * method on its own coin, so two such coins can share one payout and the other value
 * becomes fee. Count the inputs that carry `this.root` (and require one), or compare the
 * payout with their sum.
 */
function isIndexedOutputValue(expr: Expr | undefined): boolean {
  let found = false;
  walkExpr(expr, e => {
    if (e.kind === 'member' && e.value === 'value' && e.left?.kind === 'index' && e.left.left?.kind === 'name' && e.left.left.value === 'tx.outputs') {
      found = true;
    }
  });
  return found;
}

function consensusStatements(contract: Contract, method: Method): Stmt[] {
  return [
    ...(contract.invariants ?? []).filter(c => c.enforcement === 'consensus').flatMap(c => c.body),
    ...(method.inClauses ?? []).filter(c => c.enforcement === 'consensus').flatMap(c => c.body),
    ...method.body,
    ...(method.outClauses ?? []).filter(c => c.enforcement === 'consensus').flatMap(c => c.body),
  ];
}

function payoutMerge(contract: Contract, method: Method, file: string): Diagnostic | undefined {
  let payout: Expr | undefined, bound = false;
  walkStmts(consensusStatements(contract, method), (s, loops) => {
    const outputLoops = loops.filter(l => l.collection === 'tx.outputs').map(l => l.variable!);
    const inputLoop = loops.some(l => l.collection === 'tx.inputs');
    const exprs = [s.expr];
    for (const e of exprs) {
      if (inputLoop && mentions(e, 'this.root')) bound = true;
      walkExpr(e, x => {
        if (payout || x.kind !== 'binary' || !COMPARISONS.has(x.value!)) return;
        const value = (side: Expr | undefined) => outputLoops.some(v => mentions(side, `${v}.value`)) || isIndexedOutputValue(side);
        const coin = (side: Expr | undefined) => mentions(side, 'this.coin.value');
        if ((value(x.left) && coin(x.right)) || (value(x.right) && coin(x.left))) payout = x;
      });
    }
  });
  if (!payout || bound) return undefined;
  return diagnostic('W0701', `method ${method.name} compares an output value with this.coin.value, but no input loop refers to this.root`,
    at(payout.span, file), { severity: 'warning',
      notes: ['each input under this policy runs the method against its own coin, so two such coins can share one payout and the rest becomes fee'],
      help: 'count the spend inputs whose coin requires this.root and require exactly one, or compare the payout with their summed value' });
}

/** W0704: division or modulo by a dynamic identifier without an obvious non-zero guard. */
function unguardedDivisors(contract: Contract, method: Method, file: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const extractGuards = (expr: Expr | undefined, target: Set<string>): void => {
    if (!expr || expr.kind !== 'binary') return;
    if (expr.value === '&&') {
      extractGuards(expr.left, target);
      extractGuards(expr.right, target);
      return;
    }
    if ((expr.value === '>' || expr.value === '>=' || expr.value === '!=') && expr.left?.kind === 'name' && expr.right?.kind === 'number') {
      const n = BigInt(expr.right.value!);
      if ((expr.value === '>' && n >= 0n) || (expr.value === '>=' && n >= 1n) || (expr.value === '!=' && n === 0n)) {
        target.add(expr.left.value!);
      }
    }
    if ((expr.value === '<' || expr.value === '<=' || expr.value === '!=') && expr.right?.kind === 'name' && expr.left?.kind === 'number') {
      const n = BigInt(expr.left.value!);
      if ((expr.value === '<' && n >= 0n) || (expr.value === '<=' && n >= 1n) || (expr.value === '!=' && n === 0n)) {
        target.add(expr.right.value!);
      }
    }
  };
  const checkExpr = (expr: Expr | undefined, guarded: ReadonlySet<string>): void => {
    if (!expr) return;
    if (expr.kind === 'binary' && expr.value === '&&') {
      checkExpr(expr.left, guarded);
      const next = new Set(guarded);
      extractGuards(expr.left, next);
      checkExpr(expr.right, next);
      return;
    }
    if (expr.kind === 'binary' && (expr.value === '/' || expr.value === '%') && expr.right?.kind === 'name' && !guarded.has(expr.right.value!)) {
      out.push(diagnostic('W0704', `method ${method.name} uses '${expr.value}' with dynamic divisor ${expr.right.value} without a prior non-zero require`,
        at(expr.right.span, file), { severity: 'warning',
          notes: ['division or modulo by zero aborts script execution at runtime'],
          help: `guard it with require(${expr.right.value} > 0); or require(${expr.right.value} != 0); before dividing` }));
    }
    checkExpr(expr.left, guarded);
    checkExpr(expr.right, guarded);
    for (const arg of expr.args ?? []) checkExpr(arg, guarded);
  };
  const walkBlock = (body: Stmt[] | undefined, incoming: ReadonlySet<string>): void => {
    const guarded = new Set(incoming);
    for (const s of body ?? []) {
      if (s.kind === 'require') {
        checkExpr(s.expr, guarded);
        extractGuards(s.expr, guarded);
      } else if (s.kind === 'if') {
        checkExpr(s.expr, guarded);
        const thenGuarded = new Set(guarded);
        extractGuards(s.expr, thenGuarded);
        walkBlock(s.then, thenGuarded);
        walkBlock(s.otherwise, guarded);
      } else if (s.kind === 'for') {
        walkBlock(s.then, guarded);
      } else {
        checkExpr(s.expr, guarded);
      }
    }
  };
  walkBlock(consensusStatements(contract, method), new Set());
  return out;
}

// Prove simple conditions that are true for every well-formed argument. A
// condition may vary without failing, but calls and arithmetic can abort.
function booleanResult(expr: Expr, numericArgs: ReadonlySet<string>): boolean | 'varying' | undefined {
  if (expr.kind === 'bool') return expr.value === 'true';
  if (expr.kind !== 'binary') return undefined;
  const left = expr.left!, right = expr.right!;
  const numeric = (term: Expr) => term.kind === 'number' || (term.kind === 'name' && numericArgs.has(term.value!));
  if (COMPARISONS.has(expr.value!) && numeric(left) && numeric(right)) return 'varying';
  const isOr = expr.value === '||';
  if (!isOr && expr.value !== '&&') return undefined;
  const a = booleanResult(left, numericArgs);
  if (a === undefined || a === isOr) return a;
  const b = booleanResult(right, numericArgs);
  if (a !== 'varying' || b === isOr || b === undefined) return b;
  return 'varying';
}

/** W0702: a method has no condition that restricts spending or minting. */
function alwaysSucceeds(contract: Contract, method: Method, mint: boolean, compiled: ContractArtifact | undefined, file: string): Diagnostic | undefined {
  const output = compiled?.methods.find(m => m.name === method.name);
  const ops = output?.sourceMap.map(entry => entry.op);
  // LC-1 checks the invocation kind before the user's code. The guard has
  // already succeeded in the only kind this method can be called in.
  const invocationGuard = ['INVOCATIONKIND', mint ? 'N(3)' : 'N(1)', 'NUMEQUAL', 'VERIFY'];
  const guarded = compiled?.languageVersion === 1 && invocationGuard.every((op, i) => ops?.[i] === op);
  const body = guarded ? ops?.slice(invocationGuard.length) : ops;
  const cleanupOnly = body?.at(-1) === 'N(1)' && body.slice(0, -1).every(op => op === 'DROP');
  const numericArgs = new Set(method.params.filter(p => p.type === 'Int' || p.type === 'Amount').map(p => p.name));
  const unconditional = consensusStatements(contract, method).every(stmt => stmt.kind === 'require' && booleanResult(stmt.expr!, numericArgs) === true);
  if (!cleanupOnly && !unconditional) return undefined;
  return diagnostic('W0702', `method ${method.name} always succeeds: anyone can ${mint ? 'mint this token' : 'spend a coin under it'}`,
    at(method.span, file), { severity: 'warning',
      notes: ['no method requirement can reject an invocation with well-formed arguments'],
      help: 'require a signature, a preimage or a transaction condition that a spender must meet' });
}

/** W0703: a Signature argument that nothing in the method reads. */
function unusedSignatures(contract: Contract, method: Method, file: string): Diagnostic[] {
  const names = new Set<string>();
  walkStmts(consensusStatements(contract, method), s => walkExpr(s.expr, e => {
    if (e.kind === 'name') names.add(e.value!);
  }));
  return method.params.filter(p => p.type === 'Signature' && !names.has(p.name)).map(p =>
    diagnostic('W0703', `method ${method.name} never uses its Signature argument ${p.name}`, at(p.span, file), { severity: 'warning',
      notes: ['the spender must still supply it, and nothing checks what they supply'],
      help: `check it with checksig(${p.name}, key) or checkmultisig, or remove the argument` }));
}

/** Lint the methods of contract `name` in an already compiled program. */
export function lintProgram(program: Program, name: string, file = '<source>', compiled?: ContractArtifact): Diagnostic[] {
  const contract = program.contracts.get(name);
  if (!contract) return [];
  const out: Diagnostic[] = [];
  for (const method of contract.methods) {
    const merge = payoutMerge(contract, method, file); if (merge) out.push(merge);
    const open = alwaysSucceeds(contract, method, contract.kind === 'token', compiled, file); if (open) out.push(open);
    out.push(...unusedSignatures(contract, method, file));
    out.push(...unguardedDivisors(contract, method, file));
  }
  return out;
}
