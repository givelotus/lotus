/**
 * On-device parameterized template instantiation for `lotus/contract-artifact/2`.
 *
 * Pure runtime module with zero compiler/parser/optimizer dependencies: wallets load
 * one precompiled template artifact (with `templateSlots`) and bind fresh constructor
 * values on-device via exact P03 push-instruction splicing and P02 Merkle tree rebuild.
 */
import { bytes, commitmentHasher, concat, hex, resolveCommitmentProfile, unhex } from './compiler.js';
import {
  leafHash,
  literal,
  tree,
  type BoundValue,
  type ContractArtifact,
  type MethodArtifact,
  type TemplateSlot,
  type ValueType,
} from './ast.js';

const TARGET = 'P01-P02-P03-candidate-2026-10-14';
const MAX_SCRIPT = 8192;

export function encodePushBytes(data: Uint8Array): { wire: Uint8Array; op: string } {
  if (data.length > MAX_SCRIPT) throw new Error('MAX_ELEMENT_BYTES exceeded');
  if (data.length > 0 && data.length <= 75) {
    return { wire: concat(Uint8Array.of(data.length), data), op: `PUSH_${data.length}` };
  }
  return { wire: concat(Uint8Array.of(0x4c), bytes(data)), op: 'PUSHDATA' };
}

/**
 * Instantiate a parameterized `lotus/contract-artifact/2` template with fresh constructor
 * bindings without running the `.lotus` compiler.
 *
 * The resulting artifact is byte-for-byte identical to compiling the contract with those
 * bindings directly (same `scriptHex`, `leaf`, `proof`, `policy.root`, `bindings`, and
 * `sourceMap`/`staticResources`).
 */
export function instantiateContractArtifact<T extends Pick<ContractArtifact,
  'schema' | 'target' | 'contract' | 'constructor' | 'bindings' | 'methods' | 'policy'
> & Partial<ContractArtifact>>(
  template: T,
  bindings: Record<string, BoundValue>,
): T {
  if (
    !template ||
    template.schema !== 'lotus/contract-artifact/2' ||
    template.target !== TARGET
  ) {
    throw new Error('unsupported artifact template');
  }
  const profile = resolveCommitmentProfile(template.commitmentProfile);
  if (!template.source || !('text' in template.source) || template.build || template.links?.length) {
    throw new Error('templates must be single-file');
  }
  const hash = commitmentHasher(profile);
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
    throw new Error('constructor bindings must be an object');
  }

  const ctorByName = new Map<string, ValueType>();
  const encodedBindings = new Map<string, { bytes: Uint8Array; value: string | boolean; type: ValueType }>();
  const nextBindings: { name: string; type: ValueType; value: string | boolean }[] = [];

  for (const param of template.constructor) {
    if (ctorByName.has(param.name)) throw new Error(`duplicate constructor parameter ${param.name}`);
    ctorByName.set(param.name, param.type);
    if (!Object.hasOwn(bindings, param.name)) {
      throw new Error(`missing constructor binding ${template.contract}.${param.name}`);
    }
    const lit = literal(bindings[param.name]!, param.type);
    encodedBindings.set(param.name, { bytes: lit.bytes, value: lit.binding.value, type: param.type });
    nextBindings.push({ name: param.name, type: param.type, value: lit.binding.value });
  }

  for (const key of Object.keys(bindings)) {
    if (!ctorByName.has(key)) {
      throw new Error(`unexpected constructor binding ${template.contract}.${key}`);
    }
  }

  if (!Array.isArray(template.methods) || template.methods.length === 0 || template.methods.length > 16) {
    throw new Error('invalid template methods');
  }
  const originalLeaves = template.methods.map(method => ({
    name: method.name,
    hash: leafHash(unhex(method.scriptHex), hash),
  }));
  const originalTree = tree(originalLeaves, hash);
  const originalRoot = hex(originalTree.root);
  if (template.policy.root !== originalRoot || template.policy.branches[0] !== originalRoot) {
    throw new Error('template commitment root mismatch');
  }
  for (const [index, method] of template.methods.entries()) {
    const proof = originalTree.proofs.get(method.name)!.map(hex);
    if (method.leaf !== hex(originalLeaves[index]!.hash) || method.root !== originalRoot ||
        proof.length !== method.proof.length || proof.some((sibling, i) => sibling !== method.proof[i])) {
      throw new Error(`template method proof mismatch for ${method.name}`);
    }
  }

  type PatchedMethod = {
    method: MethodArtifact;
    script: Uint8Array;
    leaf: Uint8Array;
  };
  const patched: PatchedMethod[] = [];

  // Replace each slot's constant push with the new binding and shift the source map.
  const patchScript = (what: string, scriptHex: string, slots: TemplateSlot[] | undefined, sourceMap: MethodArtifact['sourceMap'] | undefined) => {
    if (!Array.isArray(slots)) {
      throw new Error(`${what} has no templateSlots; compile with compileContractTemplate or includeTemplateSlots: true`);
    }
    const oldScript = unhex(scriptHex);
    const chunks: Uint8Array[] = [];
    const nextSlots: TemplateSlot[] = [];
    const slotShifts: { oldStart: number; oldEnd: number; newStart: number; newEnd: number; delta: number; newOp: string }[] = [];

    let cursor = 0;
    let delta = 0;
    for (const slot of slots) {
      if (
        !Number.isInteger(slot.byteStart) ||
        !Number.isInteger(slot.byteEnd) ||
        slot.byteStart < cursor ||
        slot.byteEnd <= slot.byteStart ||
        slot.byteEnd > oldScript.length
      ) {
        throw new Error(`invalid template slot range in ${what}`);
      }
      const bound = encodedBindings.get(slot.name);
      if (!bound || bound.type !== slot.type) {
        throw new Error(`template slot ${slot.name} (${slot.type}) does not match constructor declaration`);
      }
      if (slot.byteStart > cursor) {
        chunks.push(oldScript.subarray(cursor, slot.byteStart));
      }
      const { wire: pushWire, op: pushOp } = encodePushBytes(bound.bytes);
      const newStart = slot.byteStart + delta;
      const newEnd = newStart + pushWire.length;
      const slotDelta = pushWire.length - (slot.byteEnd - slot.byteStart);
      chunks.push(pushWire);
      nextSlots.push({ name: slot.name, type: slot.type, byteStart: newStart, byteEnd: newEnd });
      slotShifts.push({ oldStart: slot.byteStart, oldEnd: slot.byteEnd, newStart, newEnd, delta: slotDelta, newOp: pushOp });
      delta += slotDelta;
      cursor = slot.byteEnd;
    }
    if (cursor < oldScript.length) {
      chunks.push(oldScript.subarray(cursor));
    }

    const newScript = concat(...chunks);
    if (newScript.length === 0 || newScript.length > MAX_SCRIPT) {
      throw new Error(`instantiated script for ${what} exceeds MAX_SCRIPT_BYTES (${MAX_SCRIPT})`);
    }

    let nextSourceMap = sourceMap;
    if (Array.isArray(sourceMap)) {
      if (delta === 0 && slotShifts.every(s => s.delta === 0)) {
        nextSourceMap = sourceMap.map(entry => {
          const hit = slotShifts.find(s => s.oldStart === entry.byteStart && s.oldEnd === entry.byteEnd);
          return hit ? { ...entry, op: hit.newOp } : { ...entry };
        });
      } else {
        nextSourceMap = sourceMap.map(entry => {
          const hit = slotShifts.find(s => s.oldStart === entry.byteStart && s.oldEnd === entry.byteEnd);
          if (hit) {
            return { ...entry, byteStart: hit.newStart, byteEnd: hit.newEnd, op: hit.newOp };
          }
          let shift = 0;
          for (const s of slotShifts) {
            if (s.oldEnd <= entry.byteStart) shift += s.delta;
          }
          return { ...entry, byteStart: entry.byteStart + shift, byteEnd: entry.byteEnd + shift };
        });
      }
    }
    return { newScript, nextSlots, nextSourceMap };
  };

  for (const method of template.methods) {
    const { newScript, nextSlots, nextSourceMap } = patchScript(`method ${method.name}`, method.scriptHex, method.templateSlots, method.sourceMap);
    const leaf = leafHash(newScript, hash);

    const nextResources = method.staticResources
      ? { ...method.staticResources, scriptBytes: newScript.length }
      : undefined;

    const updatedMethod: MethodArtifact = {
      ...method,
      scriptHex: hex(newScript),
      leaf: hex(leaf),
      templateSlots: nextSlots,
      ...(nextSourceMap !== undefined ? { sourceMap: nextSourceMap } : {}),
      ...(nextResources !== undefined ? { staticResources: nextResources } : {}),
    };
    patched.push({ method: updatedMethod, script: newScript, leaf });
  }
  // Views carry the same constructor constants, so they are rebound the same way.
  const nextViews = template.views?.map(view => {
    const { newScript, nextSlots, nextSourceMap } = patchScript(`view ${view.name}`, view.scriptHex, view.templateSlots, view.sourceMap);
    return { ...view, scriptHex: hex(newScript), templateSlots: nextSlots, ...(nextSourceMap !== undefined ? { sourceMap: nextSourceMap } : {}) };
  });

  const built = tree(patched.map(p => ({ name: p.method.name, hash: p.leaf })), hash);
  const rootHex = hex(built.root);
  const nextMethods = patched.map(p => ({
    ...p.method,
    proof: built.proofs.get(p.method.name)!.map(hex),
    root: rootHex,
  }));

  const nextSource = template.source
    ? {
        ...template.source,
        bindings: {
          ...template.source.bindings,
          [template.contract]: Object.fromEntries(nextBindings.map(b => [b.name, b.value])),
        },
      }
    : undefined;

  return {
    ...template,
    bindings: nextBindings,
    methods: nextMethods,
    policy: {
      ...template.policy,
      branches: [rootHex] as [string],
      root: rootHex,
    },
    ...(nextViews !== undefined ? { views: nextViews } : {}),
    ...(nextSource !== undefined ? { source: nextSource } : {}),
  };
}
