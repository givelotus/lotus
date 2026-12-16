/**
 * Forth IR lowering routines for Lotus Script Edition "2026.4":
 *   - Packed/unpacked struct marshaling (`emitPackStruct`, `emitUnpackStruct`)
 *   - `SmallMap<K, V, MAX_N>` operations (`len`, `has`, `get`, `try_get`, `set`, `delete`)
 *   - `MerkleMap<K, V>` operations (`empty`, `verify`, `is_absent`, `insert`, `update`, `delete`)
 *   - Canonical `LESSSWAP` unsigned-LE ordering and BLAKE3 tagged hashing (`Lotus/smt-key`, `Lotus/smt-leaf`)
 */
import type { Span } from './compiler.js';
import type { EnumDecl, StructDecl, ValueType } from './ast.js';
import type { ForthEmitter } from './forth-ir.js';
import {
  bytesBound,
  computeStructLayout,
  isMerkleMapType,
  isSmallMapType,
  isStringType,
  packedTypeLayout,
  stringBound,
  type ParsedSmallMapType,
  type StructLayout,
} from './types-2026-4.js';
import { EMPTY_SMT_NODE, smtNodeHash } from './vm.js';

const utf8Encoder = new TextEncoder();
const SMT_KEY_PREFIX = utf8Encoder.encode('Lotus/smt-key\0');
const SMT_LEAF_PREFIX = utf8Encoder.encode('Lotus/smt-leaf\0');
export const ZERO32 = new Uint8Array(32);
export const EMPTY_SMT_ROOT: Uint8Array = smtNodeHash(255, EMPTY_SMT_NODE[255]!, EMPTY_SMT_NODE[255]!);

/** Push copy of stack item at `depthFromTop` (0 = top). Net delta: +1. */
export function emitPick(emitter: ForthEmitter, depthFromTop: number, span: Span, origin?: Span): void {
  if (depthFromTop === 0) {
    emitter.op('DUP', span, origin, 1);
  } else if (depthFromTop === 1) {
    emitter.op('OVER', span, origin, 1);
  } else {
    emitter.number(BigInt(depthFromTop), span, origin);
    emitter.op('PICK', span, origin, 0);
  }
}

/**
 * Replace stack item at `depthFromTop` (>= 1) with the value currently on top of stack.
 * Consumes top value. Net delta: -1.
 */
export function emitReplaceAt(emitter: ForthEmitter, depthFromTop: number, span: Span, origin?: Span): void {
  if (depthFromTop === 1) {
    emitter.op('NIP', span, origin, -1);
    return;
  }
  if (depthFromTop === 2) {
    emitter.op('ROT', span, origin, 0);
    emitter.op('DROP', span, origin, -1);
    emitter.op('SWAP', span, origin, 0);
    return;
  }
  emitter.number(BigInt(depthFromTop), span, origin);
  emitter.op('ROLL', span, origin, -1);
  emitter.op('DROP', span, origin, -1);
  for (let i = 0; i < depthFromTop - 1; i++) {
    emitter.number(BigInt(depthFromTop - 1), span, origin);
    emitter.op('ROLL', span, origin, -1);
  }
}

/** Decode 1-byte unsigned u8 on top of stack to VM Int (0..255). Net delta: 0. */
export function emitDecodeU8(emitter: ForthEmitter, span: Span, origin?: Span): void {
  emitter.push(Uint8Array.of(0), span, origin, true);
  emitter.op('CAT', span, origin, -1);
  emitter.op('BIN2NUM', span, origin, 0);
}

/** Encode VM Int (0..255) on top of stack to 1-byte unsigned u8. Net delta: 0. */
export function emitEncodeU8(emitter: ForthEmitter, span: Span, origin?: Span): void {
  emitter.number(2n, span, origin);
  emitter.op('NUM2BIN', span, origin, -1);
  emitter.number(0n, span, origin);
  emitter.number(1n, span, origin);
  emitter.op('SLICE', span, origin, -2);
}

/** Decode 2-byte unsigned u16 LE on top of stack to VM Int (0..65535). Net delta: 0. */
export function emitDecodeU16(emitter: ForthEmitter, span: Span, origin?: Span): void {
  emitter.push(Uint8Array.of(0), span, origin, true);
  emitter.op('CAT', span, origin, -1);
  emitter.op('BIN2NUM', span, origin, 0);
}

/**
 * Emit strict canonical unsigned-LE comparison `a < b` matching VM `LESSSWAP`.
 * Stack: [..., a, b] -> [..., Bool(a < b)]. Net delta: -1.
 */
export function emitUnsignedLELess(emitter: ForthEmitter, span: Span, origin?: Span): void {
  emitter.op('2DUP', span, origin, 2);
  emitter.op('LESSSWAP', span, origin, 0);
  emitter.op('NIP', span, origin, -1); // [a, b, max]
  emitter.op('OVER', span, origin, 1); // [a, b, max, b]
  emitter.op('EQUAL', span, origin, -1); // [a, b, a<=b]
  emitter.op('ROT', span, origin, 0); // [b, a<=b, a]
  emitter.op('ROT', span, origin, 0); // [a<=b, a, b]
  emitter.op('EQUAL', span, origin, -1); // [a<=b, a==b]
  emitter.op('NOT', span, origin, 0); // [a<=b, a!=b]
  emitter.op('BOOLAND', span, origin, -1); // [a<b]
}

/** Encode a single fixed-width value on top of stack to its exact wire bytes. Net delta: 0. */
export function emitEncodeFixedValue(
  emitter: ForthEmitter,
  type: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  if (type === 'Bool') {
    emitter.number(1n, span, origin);
    emitter.op('NUM2BIN', span, origin, -1);
    return;
  }
  if (enums?.has(type)) {
    emitEncodeU8(emitter, span, origin);
    return;
  }
  if (type === 'Int' || type === 'Amount') {
    emitter.number(16n, span, origin);
    emitter.op('NUM2BIN', span, origin, -1);
    return;
  }
  // 32-byte types (Bytes32, PublicKey, tagged hashes, MerkleMap), 64-byte Signature,
  // and already-packed fixed structs are already in exact wire bytes.
}

/** Decode a single fixed-width wire slice on top of stack to its VM stack representation. Net delta: 0. */
export function emitDecodeFixedValue(
  emitter: ForthEmitter,
  type: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  if (type === 'Bool') {
    emitDecodeU8(emitter, span, origin);
    emitter.op('DUP', span, origin, 1);
    emitter.number(2n, span, origin);
    emitter.op('LESSTHAN', span, origin, -1);
    emitter.op('VERIFY', span, origin, -1);
    return;
  }
  const en = enums?.get(type);
  if (en) {
    emitDecodeU8(emitter, span, origin);
    if (en.variants.length < 256) {
      emitter.op('DUP', span, origin, 1);
      emitter.number(BigInt(en.variants.length), span, origin);
      emitter.op('LESSTHAN', span, origin, -1);
      emitter.op('VERIFY', span, origin, -1);
    }
    return;
  }
  // Int/Amount (16B signed LE), 32B hashes/keys/MerkleMap, 64B Signature, fixed structs: direct bytes.
}

/**
 * Encode a variable-width value on top of stack to `[u16_le_len || raw_bytes]`,
 * enforcing `len <= maxSize`. Net delta: 0.
 */
export function emitEncodeVarValue(
  emitter: ForthEmitter,
  maxSize: number,
  span: Span,
  origin?: Span,
): void {
  emitter.op('SIZE', span, origin, 1); // [val, len]
  emitter.op('DUP', span, origin, 1);
  emitter.number(BigInt(maxSize), span, origin);
  emitter.op('LESSTHANOREQUAL', span, origin, -1);
  emitter.op('VERIFY', span, origin, -1);
  emitter.number(2n, span, origin);
  emitter.op('NUM2BIN', span, origin, -1); // [val, len_u16]
  emitter.op('SWAP', span, origin, 0);
  emitter.op('CAT', span, origin, -1); // [len_u16 || val]
}

/**
 * Encode any value (fixed or variable) on top of stack into its wire-entry bytes
 * (for SmallMap entry encoding: fixed => raw fixed bytes, var => u16 LE len + raw bytes).
 * Net delta: 0.
 */
export function emitEncodeEntryPart(
  emitter: ForthEmitter,
  type: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  const layout = packedTypeLayout(type, enums, structs);
  if (layout.kind === 'fixed') {
    emitEncodeFixedValue(emitter, type, enums, span, origin);
  } else {
    emitEncodeVarValue(emitter, layout.maxSize, span, origin);
  }
}

/**
 * Encode a value on top of stack into its canonical bytes for SMT key/leaf hashing.
 * Fixed types use exact fixed wire width; variable types use their raw bytes (validating `len <= maxSize`).
 * Net delta: 0.
 */
export function emitEncodeForSmt(
  emitter: ForthEmitter,
  type: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  const layout = packedTypeLayout(type, enums, structs);
  if (layout.kind === 'fixed') {
    emitEncodeFixedValue(emitter, type, enums, span, origin);
  } else {
    emitter.op('SIZE', span, origin, 1);
    emitter.number(BigInt(layout.maxSize), span, origin);
    emitter.op('LESSTHANOREQUAL', span, origin, -1);
    emitter.op('VERIFY', span, origin, -1);
  }
}

/**
 * Push a canonical zero/default value of type `type` (1 stack item) for `SmallMap.try_get` when absent.
 * Net delta: +1.
 */
export function emitDefaultValue(
  emitter: ForthEmitter,
  type: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  if (type === 'Int' || type === 'Amount' || type === 'Bool' || enums?.has(type)) {
    emitter.number(0n, span, origin);
    return;
  }
  if (isMerkleMapType(type)) {
    emitter.push(EMPTY_SMT_ROOT, span, origin, false);
    return;
  }
  if (isSmallMapType(type)) {
    emitter.push(Uint8Array.of(0), span, origin, false);
    return;
  }
  if (isStringType(type) || bytesBound(type) !== undefined) {
    emitter.push(new Uint8Array(0), span, origin, false);
    return;
  }
  const layout = packedTypeLayout(type, enums, structs);
  if (layout.kind === 'fixed') {
    emitter.push(new Uint8Array(layout.size), span, origin, false);
    return;
  }
  // Variable struct: fixed zeros + 2-byte zero lengths for each var field.
  const st = structs?.get(type);
  if (st) {
    const sl = computeStructLayout(st, enums, structs);
    emitter.push(new Uint8Array(sl.fixedSize + sl.varFields.length * 2), span, origin, false);
    return;
  }
  emitter.push(new Uint8Array(0), span, origin, false);
}

/**
 * Pack `F` unpacked struct field slots `[f_0, ..., f_{F-1}]` (declaration order) into 1 packed blob.
 * Wire layout: `[fixed_fields (decl order)] || [var_fields (decl order, u16 LE len + raw bytes)]`.
 * Net delta: 1 - F.
 */
export function emitPackStruct(
  emitter: ForthEmitter,
  layout: StructLayout,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  const F = layout.fields.length;
  emitter.push(new Uint8Array(0), span, origin, false); // [f_0..f_{F-1}, acc]

  for (const ff of layout.fixedFields) {
    emitPick(emitter, F - ff.index, span, origin);
    emitEncodeFixedValue(emitter, ff.type, enums, span, origin);
    emitter.op('CAT', span, origin, -1);
  }
  for (const vf of layout.varFields) {
    emitPick(emitter, F - vf.index, span, origin);
    emitEncodeVarValue(emitter, vf.maxSize, span, origin);
    emitter.op('CAT', span, origin, -1);
  }

  for (let i = 0; i < F; i++) {
    emitter.op('NIP', span, origin, -1);
  }
}

/**
 * Unpack 1 packed struct blob `[blob]` into `F` validated field slots `[f_0, ..., f_{F-1}]` (decl order).
 * Enforces exact fixed length, `Bool < 2`, `enum < K`, var field `len <= N`, and `SIZE == 0` at end of tail.
 * Net delta: F - 1.
 */
export function emitUnpackStruct(
  emitter: ForthEmitter,
  layout: StructLayout,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  const F = layout.fields.length;
  const V = layout.varFields.length;

  // Validate minimum/exact byte size.
  emitter.op('SIZE', span, origin, 1);
  emitter.number(BigInt(layout.fixedSize), span, origin);
  emitter.op(V === 0 ? 'NUMEQUAL' : 'GREATERTHANOREQUAL', span, origin, -1);
  emitter.op('VERIFY', span, origin, -1);

  const varSlotIndex = new Map<number, number>(); // field.index -> index among extracted var fields (0..V-1)
  if (V > 0) {
    emitter.number(BigInt(layout.fixedSize), span, origin);
    emitter.op('SPLIT', span, origin, 0); // [fixed, tail]
    for (let j = 0; j < V; j++) {
      const vf = layout.varFields[j]!;
      varSlotIndex.set(vf.index, j);
      // 2 SPLIT SWAP PUSH_1(0x00) CAT BIN2NUM DUP N LESSTHANOREQUAL VERIFY SPLIT
      emitter.number(2n, span, origin);
      emitter.op('SPLIT', span, origin, 0); // [..., len2, rest]
      emitter.op('SWAP', span, origin, 0); // [..., rest, len2]
      emitDecodeU16(emitter, span, origin); // [..., rest, len]
      emitter.op('DUP', span, origin, 1);
      emitter.number(BigInt(vf.maxSize), span, origin);
      emitter.op('LESSTHANOREQUAL', span, origin, -1);
      emitter.op('VERIFY', span, origin, -1);
      emitter.op('SPLIT', span, origin, 0); // [..., vf_bytes, next_tail]
    }
    // Validate no trailing bytes remain in tail.
    emitter.op('SIZE', span, origin, 1);
    emitter.number(0n, span, origin);
    emitter.op('NUMEQUAL', span, origin, -1);
    emitter.op('VERIFY', span, origin, -1);
    emitter.op('DROP', span, origin, -1); // [fixed, vf_0, ..., vf_{V-1}]
  }

  // Push f_0 .. f_{F-1} in declaration order.
  // Before pushing field `i`, stack has `1 + V + i` items: [fixed, vf_0..vf_{V-1}, f_0..f_{i-1}].
  const fixedByIndex = new Map(layout.fixedFields.map(ff => [ff.index, ff]));
  for (let i = 0; i < F; i++) {
    const ff = fixedByIndex.get(i);
    if (ff) {
      const depthOfFixed = V + i;
      emitPick(emitter, depthOfFixed, span, origin);
      emitter.number(BigInt(ff.offset), span, origin);
      emitter.number(BigInt(ff.size), span, origin);
      emitter.op('SLICE', span, origin, -2);
      emitDecodeFixedValue(emitter, ff.type, enums, span, origin);
    } else {
      const vj = varSlotIndex.get(i)!;
      const depthOfVf = (V - 1 - vj) + i;
      emitPick(emitter, depthOfVf, span, origin);
    }
  }

  // Remove the `1 + V` temporaries sitting at depth `F` below `[f_0..f_{F-1}]`.
  for (let k = 0; k < 1 + V; k++) {
    emitter.number(BigInt(F), span, origin);
    emitter.op('ROLL', span, origin, -1);
    emitter.op('DROP', span, origin, -1);
  }
}

// ---------------------------------------------------------------------------
// SmallMap<K, V, MAX_N> lowering
// ---------------------------------------------------------------------------

/**
 * Emit `map.len()` (O(1) via SLICE, 0 loops), also validating `count <= MAX_N`.
 * Stack: [blob] -> [Int(count)]. Net delta: 0.
 */
export function emitSmallMapLen(
  emitter: ForthEmitter,
  maxEntries: number,
  span: Span,
  origin?: Span,
): void {
  emitter.number(0n, span, origin);
  emitter.number(1n, span, origin);
  emitter.op('SLICE', span, origin, -2);
  emitDecodeU8(emitter, span, origin);
  emitter.op('DUP', span, origin, 1);
  emitter.number(BigInt(maxEntries), span, origin);
  emitter.op('LESSTHANOREQUAL', span, origin, -1);
  emitter.op('VERIFY', span, origin, -1);
}

/**
 * Helper to read entry `(entryKey, entryVal, nextOff)` from `(blob, off)`.
 * Stack before: [..., blob, off] (top = off, second = blob) -> pops nothing? No:
 * Expects caller to have pushed `blob` and `off` on top: [..., blob, off] -> [..., entryKey, entryVal, nextOff].
 * Net delta: +1 (2 consumed, 3 pushed).
 */
export function emitReadSmallMapEntry(
  emitter: ForthEmitter,
  sm: ParsedSmallMapType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  const kl = packedTypeLayout(sm.keyType, enums, structs);
  const vl = packedTypeLayout(sm.valueType, enums, structs);
  // Stack: [blob, off]
  if (kl.kind === 'fixed') {
    // entryKey = SLICE(blob, off, kl.size); kEnd = off + kl.size
    emitter.op('2DUP', span, origin, 2); // [blob, off, blob, off]
    emitter.number(BigInt(kl.size), span, origin);
    emitter.op('SLICE', span, origin, -2); // [blob, off, entryKey]
    emitter.op('SWAP', span, origin, 0); // [blob, entryKey, off]
    emitter.number(BigInt(kl.size), span, origin);
    emitter.op('ADD', span, origin, -1); // [blob, entryKey, kEnd]
  } else {
    // kLen = u16(SLICE(blob, off, 2)); verify <= maxSize; entryKey = SLICE(blob, off+2, kLen); kEnd = off+2+kLen
    emitter.op('2DUP', span, origin, 2); // [blob, off, blob, off]
    emitter.number(2n, span, origin);
    emitter.op('SLICE', span, origin, -2); // [blob, off, len2]
    emitDecodeU16(emitter, span, origin); // [blob, off, kLen]
    emitter.op('DUP', span, origin, 1);
    emitter.number(BigInt(kl.maxSize), span, origin);
    emitter.op('LESSTHANOREQUAL', span, origin, -1);
    emitter.op('VERIFY', span, origin, -1);
    emitter.op('SWAP', span, origin, 0); // [blob, kLen, off]
    emitter.number(2n, span, origin);
    emitter.op('ADD', span, origin, -1); // [blob, kLen, kStart]
    // Push entryKey = SLICE(blob, kStart, kLen)
    emitPick(emitter, 2, span, origin); // blob
    emitPick(emitter, 1, span, origin); // kStart
    emitPick(emitter, 3, span, origin); // kLen
    emitter.op('SLICE', span, origin, -2); // [blob, kLen, kStart, entryKey]
    // Compute kEnd = kStart + kLen
    emitter.op('ROT', span, origin, 0); // [blob, kStart, entryKey, kLen]
    emitter.op('ROT', span, origin, 0); // [blob, entryKey, kLen, kStart]
    emitter.op('ADD', span, origin, -1); // [blob, entryKey, kEnd]
  }
  // Stack now: [blob, entryKey, kEnd]
  if (vl.kind === 'fixed') {
    emitPick(emitter, 2, span, origin); // blob
    emitPick(emitter, 1, span, origin); // kEnd
    emitter.number(BigInt(vl.size), span, origin);
    emitter.op('SLICE', span, origin, -2); // [blob, entryKey, kEnd, entryVal]
    emitter.op('SWAP', span, origin, 0); // [blob, entryKey, entryVal, kEnd]
    emitter.number(BigInt(vl.size), span, origin);
    emitter.op('ADD', span, origin, -1); // [blob, entryKey, entryVal, nextOff]
  } else {
    emitPick(emitter, 2, span, origin); // blob
    emitPick(emitter, 1, span, origin); // kEnd
    emitter.number(2n, span, origin);
    emitter.op('SLICE', span, origin, -2); // [blob, entryKey, kEnd, vLen2]
    emitDecodeU16(emitter, span, origin); // [blob, entryKey, kEnd, vLen]
    emitter.op('DUP', span, origin, 1);
    emitter.number(BigInt(vl.maxSize), span, origin);
    emitter.op('LESSTHANOREQUAL', span, origin, -1);
    emitter.op('VERIFY', span, origin, -1);
    emitter.op('SWAP', span, origin, 0); // [blob, entryKey, vLen, kEnd]
    emitter.number(2n, span, origin);
    emitter.op('ADD', span, origin, -1); // [blob, entryKey, vLen, vStart]
    emitPick(emitter, 3, span, origin); // blob
    emitPick(emitter, 1, span, origin); // vStart
    emitPick(emitter, 3, span, origin); // vLen
    emitter.op('SLICE', span, origin, -2); // [blob, entryKey, vLen, vStart, entryVal]
    emitter.op('ROT', span, origin, 0); // [blob, entryKey, vStart, entryVal, vLen]
    emitter.op('ROT', span, origin, 0); // [blob, entryKey, entryVal, vLen, vStart]
    emitter.op('ADD', span, origin, -1); // [blob, entryKey, entryVal, nextOff]
  }
  // Remove `blob` at depth 3 -> [entryKey, entryVal, nextOff]
  emitter.number(3n, span, origin);
  emitter.op('ROLL', span, origin, -1);
  emitter.op('DROP', span, origin, -1);
}

/**
 * Emit `SmallMap` lookup returning `[found: Bool, rawVal: Bytes]` (validating canonical order & exact end).
 * Stack before: [blob, keyBytes] -> [found, decodedVal]. Net delta: 0.
 * If `requireFound` is true, verifies `found == 1` and drops `found`, leaving `[decodedVal]` (delta -1).
 * If `onlyFound` is true, drops `val` and leaves `[found]` (delta -1).
 */
export function emitSmallMapLookup(
  emitter: ForthEmitter,
  sm: ParsedSmallMapType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  mode: 'has' | 'get' | 'try_get',
  span: Span,
  origin?: Span,
): void {
  // Normalize keyBytes on top if fixed numeric/bool/enum (Amount is 16B).
  const kl = packedTypeLayout(sm.keyType, enums, structs);
  if (kl.kind === 'fixed') {
    emitEncodeFixedValue(emitter, sm.keyType, enums, span, origin);
  }
  // Frame: [blob, key, count, off, prevKey, found, val]
  // Index from frame bottom: blob=0, key=1, count=2, off=3, prevKey=4, found=5, val=6
  emitPick(emitter, 1, span, origin); // blob
  emitSmallMapLen(emitter, sm.maxEntries, span, origin); // count
  emitter.number(1n, span, origin); // off = 1
  emitter.push(new Uint8Array(0), span, origin, false); // prevKey = ""
  emitter.number(0n, span, origin); // found = 0
  emitDefaultValue(emitter, sm.valueType, enums, structs, span, origin); // val = default

  // ENUMERATE(MAX_N) pushes loop index `i` at top -> frame height is 8:
  // depths from top: i=0, val=1, found=2, prevKey=3, off=4, count=5, key=6, blob=7
  emitter.number(BigInt(sm.maxEntries), span, origin);
  emitter.op('ENUMERATE', span, origin, 0);

  // if (i < count)
  emitPick(emitter, 0, span, origin); // i
  emitPick(emitter, 6, span, origin); // count
  emitter.op('LESSTHAN', span, origin, -1);
  emitter.control('IF', span, origin);
  {
    // Read entry at (blob, off) -> pushes [entryKey, entryVal, nextOff] (depths shift by +3)
    emitPick(emitter, 7, span, origin); // blob
    emitPick(emitter, 5, span, origin); // off (was 4, +1)
    emitReadSmallMapEntry(emitter, sm, enums, structs, span, origin);
    // Stack: [blob, key, count, off, prevKey, found, val, i, entryKey, entryVal, nextOff]
    // Depths: nextOff=0, entryVal=1, entryKey=2, i=3, val=4, found=5, prevKey=6, off=7, count=8, key=9, blob=10

    // Enforce strict ascending order for i > 0: prevKey < entryKey
    emitPick(emitter, 3, span, origin); // i
    emitter.number(0n, span, origin);
    emitter.op('GREATERTHAN', span, origin, -1);
    emitter.control('IF', span, origin);
    {
      emitPick(emitter, 6, span, origin); // prevKey
      emitPick(emitter, 3, span, origin); // entryKey (was 2, +1)
      emitUnsignedLELess(emitter, span, origin);
      emitter.op('VERIFY', span, origin, -1);
    }
    emitter.control('ENDIF', span, origin);

    // Update off = nextOff (depth 7)
    emitReplaceAt(emitter, 7, span, origin);
    // Stack: [blob, key, count, off, prevKey, found, val, i, entryKey, entryVal]
    // Depths: entryVal=0, entryKey=1, i=2, val=3, found=4, prevKey=5, off=6, count=7, key=8, blob=9

    // Check if entryKey == key
    emitPick(emitter, 1, span, origin); // entryKey
    emitPick(emitter, 9, span, origin); // key (was 8, +1)
    emitter.op('EQUAL', span, origin, -1);
    emitter.control('IF', span, origin);
    {
      // found = 1 (depth 4)
      emitter.number(1n, span, origin);
      emitReplaceAt(emitter, 5, span, origin);
      if (mode !== 'has') {
        // Decode entryVal and store in val (depth 3)
        emitPick(emitter, 0, span, origin); // entryVal
        const vl = packedTypeLayout(sm.valueType, enums, structs);
        if (vl.kind === 'fixed') {
          emitDecodeFixedValue(emitter, sm.valueType, enums, span, origin);
        }
        emitReplaceAt(emitter, 4, span, origin);
      }
    }
    emitter.control('ENDIF', span, origin);

    // Drop entryVal, then update prevKey = entryKey (depth 4)
    emitter.op('DROP', span, origin, -1); // [..., i, entryKey]
    emitReplaceAt(emitter, 4, span, origin); // [..., i]
  }
  emitter.control('ENDIF', span, origin);

  emitter.op('DROP', span, origin, -1); // drop i
  emitter.op('ENDENUMERATE', span, origin, 0);

  // Stack: [blob, key, count, off, prevKey, found, val]
  // Validate exact end of blob: off == blob.length (rejects trailing garbage!)
  emitPick(emitter, 6, span, origin); // blob
  emitter.op('SIZE', span, origin, 1);
  emitter.op('NIP', span, origin, -1); // blob.length
  emitPick(emitter, 4, span, origin); // off (was 3, +1)
  emitter.op('NUMEQUAL', span, origin, -1);
  emitter.op('VERIFY', span, origin, -1);

  if (mode === 'has') {
    emitter.op('DROP', span, origin, -1); // drop val -> [blob, key, count, off, prevKey, found]
    for (let k = 0; k < 5; k++) emitter.op('NIP', span, origin, -1);
    return; // [found]
  }
  if (mode === 'get') {
    emitter.op('SWAP', span, origin, 0); // [..., val, found]
    emitter.op('VERIFY', span, origin, -1); // [..., val]
    for (let k = 0; k < 5; k++) emitter.op('NIP', span, origin, -1);
    return; // [val]
  }
  // mode === 'try_get': keep [found, val], remove 5 temps below them.
  for (let k = 0; k < 5; k++) {
    emitter.number(2n, span, origin);
    emitter.op('ROLL', span, origin, -1);
    emitter.op('DROP', span, origin, -1);
  }
}

/**
 * Emit `map.set(k, v) -> SmallMap<K, V, MAX_N>`.
 * Stack before: [blob, key, val] -> [newBlob]. Net delta: -2.
 */
export function emitSmallMapSet(
  emitter: ForthEmitter,
  sm: ParsedSmallMapType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  // Encode key & val into entryEnc = encodeEntryPart(k) || encodeEntryPart(v),
  // while keeping raw key bytes for LESSSWAP comparison.
  const kl = packedTypeLayout(sm.keyType, enums, structs);
  // Stack: [blob, key, val]
  emitEncodeEntryPart(emitter, sm.valueType, enums, structs, span, origin); // [blob, key, vEnc]
  emitter.op('SWAP', span, origin, 0); // [blob, vEnc, key]
  if (kl.kind === 'fixed') {
    emitEncodeFixedValue(emitter, sm.keyType, enums, span, origin);
  }
  emitter.op('DUP', span, origin, 1); // [blob, vEnc, keyRaw, keyRaw]
  if (kl.kind === 'var') {
    emitEncodeVarValue(emitter, kl.maxSize, span, origin); // [blob, vEnc, keyRaw, kEnc]
  }
  // Combine kEnc || vEnc -> entryEnc
  emitter.op('ROT', span, origin, 0); // [blob, keyRaw, kEnc, vEnc]
  emitter.op('CAT', span, origin, -1); // [blob, keyRaw, entryEnc]

  // Frame: [blob, key, entryEnc, count, off, prevKey, done, newBlob, newCount]
  emitPick(emitter, 2, span, origin); // blob
  emitSmallMapLen(emitter, sm.maxEntries, span, origin); // count
  emitter.number(1n, span, origin); // off = 1
  emitter.push(new Uint8Array(0), span, origin, false); // prevKey = ""
  emitter.number(0n, span, origin); // done = 0
  emitPick(emitter, 6, span, origin); // newBlob = blob
  emitPick(emitter, 4, span, origin); // newCount = count

  // ENUMERATE(MAX_N) pushes `i`:
  // Depths: i=0, newCount=1, newBlob=2, done=3, prevKey=4, off=5, count=6, entryEnc=7, key=8, blob=9
  emitter.number(BigInt(sm.maxEntries), span, origin);
  emitter.op('ENUMERATE', span, origin, 0);

  // if (i < count)
  emitPick(emitter, 0, span, origin); // i
  emitPick(emitter, 7, span, origin); // count (was 6, +1)
  emitter.op('LESSTHAN', span, origin, -1);
  emitter.control('IF', span, origin);
  {
    emitPick(emitter, 9, span, origin); // blob
    emitPick(emitter, 6, span, origin); // off (was 5, +1)
    emitReadSmallMapEntry(emitter, sm, enums, structs, span, origin);
    // Stack: [blob, key, entryEnc, count, off, prevKey, done, newBlob, newCount, i, entryKey, entryVal, nextOff]
    // Depths: nextOff=0, entryVal=1, entryKey=2, i=3, newCount=4, newBlob=5, done=6, prevKey=7, off=8, count=9, entryEnc=10, key=11, blob=12

    // Drop entryVal (not needed for set)
    emitter.op('SWAP', span, origin, 0);
    emitter.op('DROP', span, origin, -1);
    // Stack: [blob, key, entryEnc, count, off, prevKey, done, newBlob, newCount, i, entryKey, nextOff]
    // Depths: nextOff=0, entryKey=1, i=2, newCount=3, newBlob=4, done=5, prevKey=6, off=7, count=8, entryEnc=9, key=10, blob=11

    // Enforce strict ascending order for i > 0
    emitPick(emitter, 2, span, origin); // i
    emitter.number(0n, span, origin);
    emitter.op('GREATERTHAN', span, origin, -1);
    emitter.control('IF', span, origin);
    {
      emitPick(emitter, 6, span, origin); // prevKey
      emitPick(emitter, 2, span, origin); // entryKey (was 1, +1)
      emitUnsignedLELess(emitter, span, origin);
      emitter.op('VERIFY', span, origin, -1);
    }
    emitter.control('ENDIF', span, origin);

    // If (!done):
    emitPick(emitter, 5, span, origin); // done
    emitter.op('NOT', span, origin, 0);
    emitter.control('IF', span, origin);
    {
      // Check if entryKey == key -> replace in place
      emitPick(emitter, 1, span, origin); // entryKey
      emitPick(emitter, 11, span, origin); // key (was 10, +1)
      emitter.op('EQUAL', span, origin, -1);
      emitter.control('IF', span, origin);
      {
        // newBlob = SPLICE(blob, entryEnc, off, nextOff - off)
        emitPick(emitter, 11, span, origin); // blob
        emitPick(emitter, 10, span, origin); // entryEnc (was 9, +1)
        emitPick(emitter, 9, span, origin); // off (was 7, +2)
        emitPick(emitter, 3, span, origin); // nextOff (was 0, +3)
        emitPick(emitter, 11, span, origin); // off (was 7, +4)
        emitter.op('SUB', span, origin, -1); // nextOff - off
        emitter.op('SPLICE', span, origin, -3); // newBlob
        emitReplaceAt(emitter, 5, span, origin); // store newBlob (depth 4 -> 5 with top)
        emitter.number(1n, span, origin);
        emitReplaceAt(emitter, 6, span, origin); // done = 1 (depth 5 -> 6 with top)
      }
      emitter.control('ELSE', span, origin);
      {
        // Check if key < entryKey -> insert before off
        emitPick(emitter, 10, span, origin); // key
        emitPick(emitter, 2, span, origin); // entryKey (was 1, +1)
        emitUnsignedLELess(emitter, span, origin);
        emitter.control('IF', span, origin);
        {
          // Verify count < MAX_N
          emitPick(emitter, 8, span, origin); // count
          emitter.number(BigInt(sm.maxEntries), span, origin);
          emitter.op('LESSTHAN', span, origin, -1);
          emitter.op('VERIFY', span, origin, -1);
          // newBlob = SPLICE(blob, entryEnc, off, 0)
          emitPick(emitter, 11, span, origin); // blob
          emitPick(emitter, 10, span, origin); // entryEnc (was 9, +1)
          emitPick(emitter, 9, span, origin); // off (was 7, +2)
          emitter.number(0n, span, origin);
          emitter.op('SPLICE', span, origin, -3);
          emitReplaceAt(emitter, 5, span, origin); // newBlob
          // newCount = count + 1
          emitPick(emitter, 8, span, origin); // count
          emitter.op('1ADD', span, origin, 0);
          emitReplaceAt(emitter, 4, span, origin); // newCount (depth 3 -> 4 with top)
          // done = 1
          emitter.number(1n, span, origin);
          emitReplaceAt(emitter, 6, span, origin);
        }
        emitter.control('ENDIF', span, origin);
      }
      emitter.control('ENDIF', span, origin);
    }
    emitter.control('ENDIF', span, origin);

    // Update off = nextOff (depth 7) and prevKey = entryKey (depth 5 after consuming nextOff)
    emitReplaceAt(emitter, 7, span, origin);
    emitReplaceAt(emitter, 5, span, origin);
  }
  emitter.control('ENDIF', span, origin);

  emitter.op('DROP', span, origin, -1); // drop i
  emitter.op('ENDENUMERATE', span, origin, 0);

  // Stack: [blob, key, entryEnc, count, off, prevKey, done, newBlob, newCount]
  // Depths: newCount=0, newBlob=1, done=2, prevKey=3, off=4, count=5, entryEnc=6, key=7, blob=8
  // Validate exact end of original blob: off == blob.length
  emitPick(emitter, 8, span, origin);
  emitter.op('SIZE', span, origin, 1);
  emitter.op('NIP', span, origin, -1);
  emitPick(emitter, 5, span, origin); // off (was 4, +1)
  emitter.op('NUMEQUAL', span, origin, -1);
  emitter.op('VERIFY', span, origin, -1);

  // If (!done): append at end (off)
  emitPick(emitter, 2, span, origin); // done
  emitter.op('NOT', span, origin, 0);
  emitter.control('IF', span, origin);
  {
    emitPick(emitter, 5, span, origin); // count
    emitter.number(BigInt(sm.maxEntries), span, origin);
    emitter.op('LESSTHAN', span, origin, -1);
    emitter.op('VERIFY', span, origin, -1);
    emitPick(emitter, 8, span, origin); // blob
    emitPick(emitter, 7, span, origin); // entryEnc (was 6, +1)
    emitter.op('CAT', span, origin, -1); // blob || entryEnc
    emitReplaceAt(emitter, 2, span, origin); // newBlob (depth 1 -> 2)
    emitPick(emitter, 5, span, origin); // count
    emitter.op('1ADD', span, origin, 0);
    emitReplaceAt(emitter, 1, span, origin); // newCount (depth 0 -> 1)
  }
  emitter.control('ENDIF', span, origin);

  // Update byte 0 of newBlob with u8(newCount): SPLICE(newBlob, u8(newCount), 0, 1)
  // Stack: [blob, key, entryEnc, count, off, prevKey, done, newBlob, newCount]
  emitEncodeU8(emitter, span, origin); // [..., newBlob, newCountByte]
  emitter.number(0n, span, origin);
  emitter.number(1n, span, origin);
  emitter.op('SPLICE', span, origin, -3); // [blob, key, entryEnc, count, off, prevKey, done, finalBlob]
  for (let k = 0; k < 7; k++) emitter.op('NIP', span, origin, -1);
}

/**
 * Emit `map.delete(k) -> SmallMap<K, V, MAX_N>`.
 * Stack before: [blob, key] -> [newBlob]. Net delta: -1.
 */
export function emitSmallMapDelete(
  emitter: ForthEmitter,
  sm: ParsedSmallMapType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  const kl = packedTypeLayout(sm.keyType, enums, structs);
  if (kl.kind === 'fixed') {
    emitEncodeFixedValue(emitter, sm.keyType, enums, span, origin);
  }
  // Frame: [blob, key, count, off, prevKey, done, newBlob, newCount]
  emitPick(emitter, 1, span, origin); // blob
  emitSmallMapLen(emitter, sm.maxEntries, span, origin); // count
  emitter.number(1n, span, origin); // off = 1
  emitter.push(new Uint8Array(0), span, origin, false); // prevKey = ""
  emitter.number(0n, span, origin); // done = 0
  emitPick(emitter, 5, span, origin); // newBlob = blob
  emitPick(emitter, 4, span, origin); // newCount = count

  // ENUMERATE(MAX_N) pushes `i`:
  // Depths: i=0, newCount=1, newBlob=2, done=3, prevKey=4, off=5, count=6, key=7, blob=8
  emitter.number(BigInt(sm.maxEntries), span, origin);
  emitter.op('ENUMERATE', span, origin, 0);

  emitPick(emitter, 0, span, origin); // i
  emitPick(emitter, 7, span, origin); // count (was 6, +1)
  emitter.op('LESSTHAN', span, origin, -1);
  emitter.control('IF', span, origin);
  {
    emitPick(emitter, 8, span, origin); // blob
    emitPick(emitter, 6, span, origin); // off (was 5, +1)
    emitReadSmallMapEntry(emitter, sm, enums, structs, span, origin);
    // Drop entryVal -> [..., i, entryKey, nextOff]
    emitter.op('SWAP', span, origin, 0);
    emitter.op('DROP', span, origin, -1);
    // Depths: nextOff=0, entryKey=1, i=2, newCount=3, newBlob=4, done=5, prevKey=6, off=7, count=8, key=9, blob=10

    emitPick(emitter, 2, span, origin); // i
    emitter.number(0n, span, origin);
    emitter.op('GREATERTHAN', span, origin, -1);
    emitter.control('IF', span, origin);
    {
      emitPick(emitter, 6, span, origin); // prevKey
      emitPick(emitter, 2, span, origin); // entryKey
      emitUnsignedLELess(emitter, span, origin);
      emitter.op('VERIFY', span, origin, -1);
    }
    emitter.control('ENDIF', span, origin);

    emitPick(emitter, 1, span, origin); // entryKey
    emitPick(emitter, 10, span, origin); // key (was 9, +1)
    emitter.op('EQUAL', span, origin, -1);
    emitter.control('IF', span, origin);
    {
      // newBlob = SPLICE(blob, "", off, nextOff - off)
      emitPick(emitter, 10, span, origin); // blob
      emitter.push(new Uint8Array(0), span, origin, false);
      emitPick(emitter, 9, span, origin); // off (was 7, +2)
      emitPick(emitter, 3, span, origin); // nextOff (was 0, +3)
      emitPick(emitter, 11, span, origin); // off (was 7, +4)
      emitter.op('SUB', span, origin, -1);
      emitter.op('SPLICE', span, origin, -3);
      emitReplaceAt(emitter, 5, span, origin); // newBlob
      emitPick(emitter, 8, span, origin); // count
      emitter.op('1SUB', span, origin, 0);
      emitReplaceAt(emitter, 4, span, origin); // newCount
      emitter.number(1n, span, origin);
      emitReplaceAt(emitter, 6, span, origin); // done = 1
    }
    emitter.control('ENDIF', span, origin);

    emitReplaceAt(emitter, 7, span, origin); // off = nextOff
    emitReplaceAt(emitter, 5, span, origin); // prevKey = entryKey
  }
  emitter.control('ENDIF', span, origin);

  emitter.op('DROP', span, origin, -1);
  emitter.op('ENDENUMERATE', span, origin, 0);

  // Validate exact end of blob: off == blob.length
  // Depths: newCount=0, newBlob=1, done=2, prevKey=3, off=4, count=5, key=6, blob=7
  emitPick(emitter, 7, span, origin);
  emitter.op('SIZE', span, origin, 1);
  emitter.op('NIP', span, origin, -1);
  emitPick(emitter, 5, span, origin); // off (was 4, +1)
  emitter.op('NUMEQUAL', span, origin, -1);
  emitter.op('VERIFY', span, origin, -1);

  // Update byte 0 with u8(newCount)
  emitEncodeU8(emitter, span, origin);
  emitter.number(0n, span, origin);
  emitter.number(1n, span, origin);
  emitter.op('SPLICE', span, origin, -3);
  for (let k = 0; k < 6; k++) emitter.op('NIP', span, origin, -1);
}

// ---------------------------------------------------------------------------
// MerkleMap<K, V> lowering (SMT_ROOT)
// ---------------------------------------------------------------------------

/** Compute `TaggedHash("Lotus/smt-key", encode(k))` on top of stack. Net delta: 0. */
export function emitSmtKeyHash(
  emitter: ForthEmitter,
  keyType: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  emitEncodeForSmt(emitter, keyType, enums, structs, span, origin);
  emitter.push(SMT_KEY_PREFIX, span, origin, false);
  emitter.op('SWAP', span, origin, 0);
  emitter.op('CAT', span, origin, -1);
  emitter.op('BLAKE3', span, origin, 0);
}

/** Compute `TaggedHash("Lotus/smt-leaf", encode(v))` on top of stack. Net delta: 0. */
export function emitSmtLeafHash(
  emitter: ForthEmitter,
  valType: ValueType,
  enums: ReadonlyMap<string, EnumDecl> | undefined,
  structs: ReadonlyMap<string, StructDecl> | undefined,
  span: Span,
  origin?: Span,
): void {
  emitEncodeForSmt(emitter, valType, enums, structs, span, origin);
  emitter.push(SMT_LEAF_PREFIX, span, origin, false);
  emitter.op('SWAP', span, origin, 0);
  emitter.op('CAT', span, origin, -1);
  emitter.op('BLAKE3', span, origin, 0);
}

/**
 * `map.verify(k, v, mask, siblings) -> Bool`
 * Stack before: [root, keyHash, leafHash, mask, siblings] -> [Bool]. Net delta: -4.
 */
export function emitMerkleVerifyFromHashes(emitter: ForthEmitter, span: Span, origin?: Span): void {
  // SMT_ROOT pops siblings(top), mask, key, leaf -> pushes computedRoot.
  // Reorder [root, keyHash, leafHash, mask, siblings] -> [root, leafHash, keyHash, mask, siblings]
  // Move leafHash below keyHash:
  // Actually simpler: push leafHash BEFORE keyHash in caller!
  // Assuming caller pushed: [root, leafHash, keyHash, mask, siblings]
  emitter.op('SMT_ROOT', span, origin, -3); // [root, computedRoot]
  emitter.op('EQUAL', span, origin, -1); // [Bool]
}

/**
 * Paired `SMT_ROOT` transition: verify `oldLeaf` matches `root`, then compute new root with `newLeaf`.
 * Stack before: [root, oldLeaf, newLeaf, keyHash, mask, siblings] -> [newRoot]. Net delta: -5.
 */
export function emitMerkleTransitionFromHashes(emitter: ForthEmitter, span: Span, origin?: Span): void {
  // Depths: siblings=0, mask=1, keyHash=2, newLeaf=3, oldLeaf=4, root=5
  emitPick(emitter, 4, span, origin); // oldLeaf
  emitPick(emitter, 3, span, origin); // keyHash (was 2, +1)
  emitPick(emitter, 3, span, origin); // mask (was 1, +2)
  emitPick(emitter, 3, span, origin); // siblings (was 0, +3)
  emitter.op('SMT_ROOT', span, origin, -3); // [root, oldLeaf, newLeaf, keyHash, mask, siblings, computedOldRoot]
  emitPick(emitter, 6, span, origin); // root (was 5, +1)
  emitter.op('EQUALVERIFY', span, origin, -2); // [root, oldLeaf, newLeaf, keyHash, mask, siblings]
  // Now compute newRoot with [newLeaf, keyHash, mask, siblings]:
  emitter.op('SMT_ROOT', span, origin, -3); // [root, oldLeaf, newRoot]
  emitter.op('NIP', span, origin, -1); // [root, newRoot]
  emitter.op('NIP', span, origin, -1); // [newRoot]
}
