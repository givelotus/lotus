/**
 * Advisory lints over a parsed program. Lints never change compilation: a contract
 * with warnings compiles to the same artifact. Each warning has a stable `W` code.
 */
import type { Expr, Method, Program, Stmt } from './generic.js';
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
        const value = (side: Expr | undefined) => outputLoops.some(v => mentions(side, `${v}.value`));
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

/** Lint the methods of contract `name` in an already compiled program. */
export function lintProgram(program: Program, name: string, file = '<source>'): Diagnostic[] {
  const contract = program.contracts.get(name);
  if (!contract) return [];
  const out: Diagnostic[] = [];
  for (const method of contract.methods) {
    const merge = payoutMerge(method, file); if (merge) out.push(merge);
  }
  return out;
}
