/**
 * Advisory lints over a parsed program. Lints never change compilation: a contract
 * with warnings compiles to the same artifact. Each warning has a stable `W` code.
 */
import type { ContractArtifact, Expr, Method, Program, Stmt } from './generic.js';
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

function payoutMerge(method: Method, file: string): Diagnostic | undefined {
  let payout: Expr | undefined, bound = false;
  walkStmts(method.body, (s, loops) => {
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
function unguardedDivisors(method: Method, file: string): Diagnostic[] {
  const guarded = new Set<string>();
  const out: Diagnostic[] = [];
  const checkGuard = (expr: Expr | undefined): void => {
    walkExpr(expr, e => {
      if (e.kind !== 'binary') return;
      if ((e.value === '>' || e.value === '>=' || e.value === '!=') && e.left?.kind === 'name' && e.right?.kind === 'number') {
        const n = BigInt(e.right.value!);
        if ((e.value === '>' && n >= 0n) || (e.value === '>=' && n >= 1n) || (e.value === '!=' && n === 0n)) {
          guarded.add(e.left.value!);
        }
      }
      if ((e.value === '<' || e.value === '<=' || e.value === '!=') && e.right?.kind === 'name' && e.left?.kind === 'number') {
        const n = BigInt(e.left.value!);
        if ((e.value === '<' && n >= 0n) || (e.value === '<=' && n >= 1n) || (e.value === '!=' && n === 0n)) {
          guarded.add(e.right.value!);
        }
      }
    });
  };
  walkStmts(method.body, s => {
    if (s.kind === 'require') checkGuard(s.expr);
    walkExpr(s.expr, e => {
      if (e.kind === 'binary' && (e.value === '/' || e.value === '%') && e.right?.kind === 'name' && !guarded.has(e.right.value!)) {
        out.push(diagnostic('W0704', `method ${method.name} uses '${e.value}' with dynamic divisor ${e.right.value} without a prior non-zero require`,
          at(e.right.span, file), { severity: 'warning',
            notes: ['division or modulo by zero aborts script execution at runtime'],
            help: `guard it with require(${e.right.value} > 0); or require(${e.right.value} != 0); before dividing` }));
      }
    });
  });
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
function alwaysSucceeds(method: Method, mint: boolean, compiled: ContractArtifact | undefined, file: string): Diagnostic | undefined {
  const output = compiled?.methods.find(m => m.name === method.name);
  const ops = output?.sourceMap.map(entry => entry.op);
  // LC-1 checks the invocation kind before the user's code. The guard has
  // already succeeded in the only kind this method can be called in.
  const invocationGuard = ['INVOCATIONKIND', mint ? 'N(3)' : 'N(1)', 'NUMEQUAL', 'VERIFY'];
  const guarded = compiled?.languageVersion === 1 && invocationGuard.every((op, i) => ops?.[i] === op);
  const body = guarded ? ops?.slice(invocationGuard.length) : ops;
  const cleanupOnly = body?.at(-1) === 'N(1)' && body.slice(0, -1).every(op => op === 'DROP');
  const numericArgs = new Set(method.params.filter(p => p.type === 'Int' || p.type === 'Amount').map(p => p.name));
  const unconditional = method.body.every(stmt => stmt.kind === 'require' && booleanResult(stmt.expr!, numericArgs) === true);
  if (!cleanupOnly && !unconditional) return undefined;
  return diagnostic('W0702', `method ${method.name} always succeeds: anyone can ${mint ? 'mint this token' : 'spend a coin under it'}`,
    at(method.span, file), { severity: 'warning',
      notes: ['no method requirement can reject an invocation with well-formed arguments'],
      help: 'require a signature, a preimage or a transaction condition that a spender must meet' });
}

/** W0703: a Signature argument that nothing in the method reads. */
function unusedSignatures(method: Method, file: string): Diagnostic[] {
  const names = new Set<string>();
  walkStmts(method.body, s => walkExpr(s.expr, e => {
    if (e.kind === 'name') names.add(e.value!);
  }));
  return method.params.filter(p => p.type === 'Signature' && !names.has(p.name)).map(p =>
    diagnostic('W0703', `method ${method.name} never uses its Signature argument ${p.name}`, at(p.span, file), { severity: 'warning',
      notes: ['the spender must still supply it, and nothing checks what they supply'],
      help: `check it with checksig(${p.name}, key), or remove the argument` }));
}

/** Lint the methods of contract `name` in an already compiled program. */
export function lintProgram(program: Program, name: string, file = '<source>', compiled?: ContractArtifact): Diagnostic[] {
  const contract = program.contracts.get(name);
  if (!contract) return [];
  const out: Diagnostic[] = [];
  for (const method of contract.methods) {
    const merge = payoutMerge(method, file); if (merge) out.push(merge);
    const open = alwaysSucceeds(method, contract.kind === 'token', compiled, file); if (open) out.push(open);
    out.push(...unusedSignatures(method, file));
    out.push(...unguardedDivisors(method, file));
  }
  return out;
}
