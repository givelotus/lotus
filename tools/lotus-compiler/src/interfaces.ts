/**
 * Compile-time `interface` / `implements` conformance checker, deterministic BLAKE3
 * interface digest computation, and `state inline` witness auto-binding extraction.
 *
 * Zero consensus impact: never emits opcodes, consumes 0 cu, and never alters
 * compiled method scripts, leaves, or `policy.root`.
 */
import { concat, hex, tagged, uint, type Span } from './compiler.js';
import type { DiagnosticBag } from './diagnostics.js';
import {
  comparable,
  type Contract,
  type Expr,
  type ImplementsEntry,
  type InterfaceMethodArtifact,
  type InterfaceStateBinding,
  type Method,
  type Program,
  type StateDecl,
  type Stmt,
  type ValueType,
} from './ast.js';

const encoder = new TextEncoder();

function cmpUtf8(a: string, b: string): number {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  const len = Math.min(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    if (ab[i] !== bb[i]) return ab[i]! - bb[i]!;
  }
  return ab.length - bb.length;
}

function u32le(n: number): Uint8Array {
  return uint(BigInt(n), 4);
}

function lenStr(s: string): Uint8Array {
  const b = encoder.encode(s);
  return concat(u32le(b.length), b);
}

/**
 * Compute the deterministic `lotus/contract-artifact/2` interface digest per
 * `docs/lotus/script-abi.md`:
 *
 * ```text
 * BLAKE3(
 *   "Lotus/v2/interface\0"
 *   || len_u32_le(utf8(id)) || utf8(id)
 *   || u8(kind)                                   // 0x00 = contract, 0x01 = token
 *   || u32_le(methods.length)
 *   || concat over m in sort_utf8_asc(methods, by = m.name): (
 *        len_u32_le(utf8(m.name)) || utf8(m.name)
 *        || u32_le(m.params.length)
 *        || concat over p in m.params (declared order): (
 *             len_u32_le(utf8(p.type)) || utf8(p.type)
 *           )
 *      )
 * )
 * ```
 */
export function computeInterfaceDigest(
  id: string,
  kind: 'contract' | 'token',
  methods: readonly InterfaceMethodArtifact[],
): string {
  const sorted = [...methods].sort((a, b) => cmpUtf8(a.name, b.name));
  const parts: Uint8Array[] = [
    lenStr(id),
    Uint8Array.of(kind === 'token' ? 1 : 0),
    u32le(sorted.length),
  ];
  for (const m of sorted) {
    parts.push(lenStr(m.name), u32le(m.params.length));
    for (const p of m.params) {
      parts.push(lenStr(p.type));
    }
  }
  return hex(tagged('interface', concat(...parts)));
}

type StateBindingMismatch = {
  param: string;
  paramType: ValueType;
  paramSpan: Span;
  state: string;
  field: string;
  fieldType: ValueType;
};

type ExtractedStateBindings = {
  bindings: InterfaceStateBinding[];
  completeInlineState: boolean;
  mismatches: StateBindingMismatch[];
};

function extractMethodStateBindings(
  method: Method,
  states: Map<string, StateDecl> | undefined,
): ExtractedStateBindings {
  const bindings: InterfaceStateBinding[] = [];
  const seen = new Set<string>();
  const mismatches: StateBindingMismatch[] = [];
  let completeInlineState = false;

  if (!states || states.size === 0) {
    return { bindings, completeInlineState, mismatches };
  }

  const paramByName = new Map(method.params.map(p => [p.name, p]));

  const visitExpr = (expr: Expr | undefined): void => {
    if (!expr) return;
    if (expr.kind === 'call' && expr.value && expr.value.includes('.')) {
      const parts = expr.value.split('.');
      if (parts.length === 2 && parts[1] === 'verify') {
        const stateDecl = states.get(parts[0]!);
        if (stateDecl && stateDecl.mode === 'inline' && expr.args && expr.args.length === stateDecl.fields.length) {
          let matchedFields = 0;
          for (let fi = 0; fi < stateDecl.fields.length; fi++) {
            const field = stateDecl.fields[fi]!;
            const arg = expr.args[fi]!;
            if (arg.kind === 'name' && arg.value !== undefined) {
              const param = paramByName.get(arg.value);
              if (param) {
                if (!comparable(param.type, field.type)) {
                  mismatches.push({
                    param: param.name,
                    paramType: param.type,
                    paramSpan: param.span,
                    state: stateDecl.name,
                    field: field.name,
                    fieldType: field.type,
                  });
                } else {
                  matchedFields++;
                  const key = `${param.name}:${stateDecl.name}:${fi}`;
                  if (!seen.has(key)) {
                    seen.add(key);
                    bindings.push({
                      param: param.name,
                      state: stateDecl.name,
                      field: field.name,
                      fieldIndex: fi,
                      type: field.type,
                    });
                  }
                }
              }
            }
          }
          if (matchedFields === stateDecl.fields.length) {
            completeInlineState = true;
          }
        }
      }
    }
    if (expr.args) for (const a of expr.args) visitExpr(a);
    if (expr.left) visitExpr(expr.left);
    if (expr.right) visitExpr(expr.right);
  };

  const visitStmts = (stmts: readonly Stmt[] | undefined): void => {
    if (!stmts) return;
    for (const s of stmts) {
      visitExpr(s.expr);
      visitStmts(s.then);
      visitStmts(s.otherwise);
    }
  };

  for (const cl of method.inClauses ?? []) {
    if (cl.enforcement === 'consensus') visitStmts(cl.body);
  }
  visitStmts(method.body);
  for (const cl of method.outClauses ?? []) {
    if (cl.enforcement === 'consensus') visitStmts(cl.body);
  }

  return { bindings, completeInlineState, mismatches };
}

/**
 * Validate all `implements` clauses on `contract` against `program.interfaces` and
 * emit deterministic `ImplementsEntry[]` metadata (sorted by `(id, digest)`).
 * Returns `undefined` when `contract` declares no `implements` clause.
 */
export function checkAndBuildImplements(
  contract: Contract,
  program: Program,
  bag: DiagnosticBag,
): ImplementsEntry[] | undefined {
  if (!contract.implements || contract.implements.length === 0) return undefined;

  const hasAnyInlineState = [...(program.states?.values() ?? [])].some(s => s.mode === 'inline');
  const seenKeys = new Set<string>();
  const entries: ImplementsEntry[] = [];

  for (const ref of contract.implements) {
    const iface = program.interfaces?.get(ref.name);
    if (!iface) {
      const otherContract = program.contracts.get(ref.name);
      if (otherContract) {
        bag.raise('E0306', `${ref.name} is a ${otherContract.kind}, not an interface`, ref.span);
      }
      if (program.states?.has(ref.name)) {
        bag.raise('E0306', `${ref.name} is a state declaration, not an interface`, ref.span);
      }
      if (program.helpers.has(ref.name)) {
        bag.raise('E0306', `${ref.name} is a helper function, not an interface`, ref.span);
      }
      bag.raise('E0306', `unknown interface ${ref.name}`, ref.span);
    }

    const dedupKey = iface.canonicalKey ?? iface.name;
    if (seenKeys.has(dedupKey)) {
      bag.raise('E0211', `duplicate interface ${iface.name} in implements clause of ${contract.name}`, ref.span);
    }
    seenKeys.add(dedupKey);

    const resolvedMethods: InterfaceMethodArtifact[] = [];
    const stateBindingsRaw: Record<string, InterfaceStateBinding[]> = {};

    for (const im of iface.methods) {
      const cm = contract.methods.find(m => m.name === im.name);
      if (!cm) {
        bag.raise(
          'E0422',
          `${contract.kind} ${contract.name} does not implement method ${im.name} required by interface ${iface.name}`,
          ref.span,
        );
      }

      const extracted = extractMethodStateBindings(cm, program.states);

      if (im.stateInlineParams) {
        if (!hasAnyInlineState) {
          bag.raise(
            'E0425',
            `interface ${iface.name} requires a declared 'state inline' schema verified by ${contract.name}.${cm.name}`,
            cm.span,
          );
        }
        if (extracted.mismatches.length > 0) {
          const mm = extracted.mismatches[0]!;
          bag.raise(
            'E0425',
            `parameter ${mm.param} (${mm.paramType}) of ${contract.name}.${cm.name} does not match state inline field ${mm.state}.${mm.field} (${mm.fieldType})`,
            mm.paramSpan,
          );
        }
        if (!extracted.completeInlineState || extracted.bindings.length === 0) {
          bag.raise(
            'E0425',
            `${contract.name}.${cm.name} must verify a declared 'state inline' schema via <State>.verify(...) with matching method parameters to implement ${iface.name}`,
            cm.span,
          );
        }
        resolvedMethods.push({
          name: cm.name,
          params: cm.params.map(p => ({ name: p.name, type: p.type })),
        });
        stateBindingsRaw[cm.name] = extracted.bindings;
      } else {
        if (cm.params.length !== im.params.length) {
          bag.raise(
            'E0423',
            `method ${contract.name}.${cm.name} has ${cm.params.length} parameter(s), but interface ${iface.name} requires ${im.params.length}`,
            cm.span,
          );
        }
        for (let i = 0; i < im.params.length; i++) {
          const actual = cm.params[i]!;
          const expected = im.params[i]!;
          if (!comparable(actual.type, expected.type)) {
            bag.raise(
              'E0424',
              `parameter ${i} (${actual.name}) of ${contract.name}.${cm.name} has type ${actual.type}, but interface ${iface.name} requires ${expected.type}`,
              actual.span,
            );
          }
        }
        resolvedMethods.push({
          name: cm.name,
          params: cm.params.map((p, i) => ({ name: p.name, type: im.params[i]!.type })),
        });
        if (extracted.bindings.length > 0) {
          stateBindingsRaw[cm.name] = extracted.bindings;
        }
      }
    }

    resolvedMethods.sort((a, b) => cmpUtf8(a.name, b.name));

    const id = iface.id ?? '';
    const digest = computeInterfaceDigest(id, contract.kind, resolvedMethods);

    const bindingKeys = Object.keys(stateBindingsRaw).sort(cmpUtf8);
    let stateBindings: Record<string, InterfaceStateBinding[]> | undefined;
    if (bindingKeys.length > 0) {
      stateBindings = {};
      for (const k of bindingKeys) stateBindings[k] = stateBindingsRaw[k]!;
    }

    entries.push({
      id,
      name: iface.name,
      digest,
      methods: resolvedMethods,
      ...(stateBindings ? { stateBindings } : {}),
    });
  }

  entries.sort((a, b) => (a.id !== b.id ? cmpUtf8(a.id, b.id) : cmpUtf8(a.digest, b.digest)));
  return entries;
}
