/**
 * Symbolic Forth-like stack IR and lowering pipeline for Lotus V2 contracts.
 *
 * AST lowering emits structured `ForthNode` values rather than raw wire bytes.
 * `ForthEmitter.finish()` lowers the IR to `Instruction[]`, runs the versioned
 * bounded fixed-point symbolic optimizer (`optimizer.ts`), validates stack
 * invariants, and serializes final P03 bytecode with full source maps.
 */
import { artifactSpan, bytes, concat, type Span } from './compiler.js';
import type { DiagnosticExtra } from './diagnostics.js';
import { encodedInt, MAX_OPS, MAX_SCRIPT, type MethodArtifact, type TemplateSlot, type ValueType } from './ast.js';
import { opcodeByte, type P03OpcodeName } from './opcodes.js';
import { OptimizerError, optimizeInstructions, type Instruction, type OptimizerVersion } from './optimizer.js';

export type Frame = { name: string; at: Span };

export type ForthNode =
  | { kind: 'op'; op: P03OpcodeName; span: Span; origin?: Span; delta: number }
  | { kind: 'number'; value: bigint; span: Span; origin?: Span }
  | { kind: 'push'; data: Uint8Array; span: Span; origin?: Span; foldable: boolean; templateParam?: { name: string; type: ValueType } }
  | { kind: 'control'; op: 'IF' | 'ELSE' | 'ENDIF'; span: Span; origin?: Span };

export type ForthProgram = {
  readonly args: number;
  readonly nodes: readonly ForthNode[];
};

export type LoweredMethod = {
  script: Uint8Array;
  map: MethodArtifact['sourceMap'];
  templateSlots: TemplateSlot[];
  resources: Pick<MethodArtifact['staticResources'], 'scriptBytes' | 'opcodes' | 'maxStackItems'>;
};

function encodeNode(node: ForthNode): { wire: Uint8Array; op: string; delta: number; foldable: boolean } {
  if (node.kind === 'number') {
    const n = node.value;
    if (n === 0n) return { wire: Uint8Array.of(0), op: 'ZERO', delta: 1, foldable: true };
    if (n === -1n) return { wire: Uint8Array.of(0x4d), op: 'NEGATIVE_ONE', delta: 1, foldable: true };
    if (n >= 1n && n <= 16n) return { wire: Uint8Array.of(0x4d + Number(n)), op: `N(${n})`, delta: 1, foldable: true };
    const data = encodedInt(n);
    const wire = concat(Uint8Array.of(data.length), data);
    return { wire, op: `PUSH_${data.length}`, delta: 1, foldable: true };
  }
  if (node.kind === 'push') {
    const data = node.data;
    const wire = data.length > 0 && data.length <= 75
      ? concat(Uint8Array.of(data.length), data)
      : concat(Uint8Array.of(0x4c), bytes(data));
    const op = data.length <= 75 && data.length > 0 ? `PUSH_${data.length}` : 'PUSHDATA';
    return { wire, op, delta: 1, foldable: node.foldable };
  }
  if (node.kind === 'control') {
    return { wire: Uint8Array.of(opcodeByte(node.op)), op: node.op, delta: node.op === 'IF' ? -1 : 0, foldable: false };
  }
  return { wire: Uint8Array.of(opcodeByte(node.op)), op: node.op, delta: node.delta, foldable: false };
}

export class ForthEmitter {
  private readonly ir: ForthNode[] = [];
  private readonly instructions: Instruction[] = [];
  private length = 0;
  readonly map: MethodArtifact['sourceMap'] = [];
  height: number;
  maxHeight: number;
  opcodes = 0;
  signatureChecks = 0;
  expansions = 0;
  /** Inline chain of the expression currently being lowered. */
  frames: Frame[] = [];

  constructor(
    readonly args: number,
    private readonly fail: (code: string, message: string, span: Span, frames: Frame[], extra?: DiagnosticExtra) => never,
  ) {
    this.height = args;
    this.maxHeight = args;
  }

  private record(node: ForthNode): void {
    const { wire, op, delta, foldable } = encodeNode(node);
    if (this.length + wire.length > MAX_SCRIPT) this.fail('E0701', 'MAX_SCRIPT_BYTES exceeded', node.span, this.frames);
    if (++this.opcodes > MAX_OPS) this.fail('E0702', 'opcode budget exceeded', node.span, this.frames);
    // Artifacts and traces keep `{start,end[,module]}` only; `file` is diagnostic-only.
    const entryMap = {
      source: artifactSpan(node.span),
      ...(node.origin ? { expandedFrom: artifactSpan(node.origin) } : {}),
      byteStart: this.length,
      byteEnd: this.length + wire.length,
      op,
    };
    this.ir.push(node);
    this.map.push(entryMap);
    const templateParam = node.kind === 'push' ? node.templateParam : undefined;
    this.instructions.push({ wire, map: entryMap, delta, foldable, ...(node.span.file ? { file: node.span.file } : {}), ...(templateParam ? { templateParam } : {}) });
    this.length += wire.length;
    this.height += delta;
    if (this.height < 0) this.fail('E9001', 'compiler stack underflow', node.span, this.frames);
    this.maxHeight = Math.max(this.maxHeight, this.height);
  }

  push(data: Uint8Array, span: Span, origin?: Span, foldable = false, templateParam?: { name: string; type: ValueType }): void {
    if (data.length > 8192) this.fail('E0707', 'MAX_ELEMENT_BYTES exceeded', span, this.frames);
    this.record({ kind: 'push', data, span, ...(origin ? { origin } : {}), foldable, ...(templateParam ? { templateParam } : {}) });
  }

  number(n: bigint, span: Span, origin?: Span): void {
    this.record({ kind: 'number', value: n, span, ...(origin ? { origin } : {}) });
  }

  op(name: P03OpcodeName, span: Span, origin?: Span, delta = 0, signatures = 1): void {
    this.record({ kind: 'op', op: name, span, ...(origin ? { origin } : {}), delta });
    if (name === 'CHECKSIG' || name === 'CHECKSIGVERIFY' || name === 'CHECKDATASIG' ||
        name === 'CHECKDATASIGVERIFY' || name === 'CHECKSHRINCS' || name === 'CHECKSHRINCSVERIFY') this.signatureChecks++;
    else if (name === 'CHECKMULTISIG' || name === 'CHECKMULTISIGVERIFY' || name === 'CHECKDATAMULTISIG' ||
        name === 'CHECKDATAMULTISIGVERIFY') this.signatureChecks += signatures;
  }

  control(name: 'IF' | 'ELSE' | 'ENDIF', span: Span, origin?: Span): void {
    this.record({ kind: 'control', op: name, span, ...(origin ? { origin } : {}) });
  }

  program(): ForthProgram {
    return { args: this.args, nodes: this.ir };
  }

  finish(optimizeOrVersion: boolean | OptimizerVersion): LoweredMethod {
    const version: OptimizerVersion = typeof optimizeOrVersion === 'boolean' ? (optimizeOrVersion ? 'v1' : 'none') : optimizeOrVersion;
    let entries: Instruction[];
    try {
      entries = version === 'none' ? this.instructions : optimizeInstructions(this.instructions, this.args, version);
    } catch (error) {
      if (error instanceof OptimizerError) {
        const span = error.span ?? this.map.at(-1)?.source ?? { start: 0, end: 0 };
        const labels = error.relatedSpans.map((r, idx) => ({
          span: r.source,
          message: `while optimizing ${r.op} emitted here`,
          primary: idx === 0,
        }));
        this.fail(error.code, error.message, span, this.frames, labels.length ? { labels } : {});
      }
      throw error;
    }
    const structured = entries.some(entry => ['IF', 'ELSE', 'ENDIF', 'ENUMERATE', 'ENDENUMERATE'].includes(entry.map.op));
    const map: MethodArtifact['sourceMap'] = [];
    const templateSlots: TemplateSlot[] = [];
    let offset = 0, height = this.args, maxStackItems = height;
    for (const entry of entries) {
      map.push({ ...entry.map, byteStart: offset, byteEnd: offset + entry.wire.length });
      if (entry.templateParam) {
        templateSlots.push({
          name: entry.templateParam.name,
          type: entry.templateParam.type as ValueType,
          byteStart: offset,
          byteEnd: offset + entry.wire.length,
        });
      }
      offset += entry.wire.length;
      if (!structured) {
        height += entry.delta;
        if (height < 0) this.fail('E9001', 'optimized compiler stack underflow', entry.map.source, this.frames);
        maxStackItems = Math.max(maxStackItems, height);
      }
    }
    if (structured) { height = this.height; maxStackItems = this.maxHeight; }
    if (height !== 1) this.fail('E9001', 'optimized method final stack mismatch', map.at(-1)?.source ?? { start: 0, end: 0 }, this.frames);
    return {
      script: concat(...entries.map(entry => entry.wire)),
      map,
      templateSlots,
      resources: { scriptBytes: offset, opcodes: entries.length, maxStackItems },
    };
  }

  get bytes(): number {
    return this.length;
  }
}
