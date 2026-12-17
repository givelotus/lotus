/**
 * The machine a wallet runs `view` functions on: the pure part of the P03 VM.
 *
 * A view compiles through the same lowering as a spending method, so a formula a
 * view shares with a method becomes the same opcodes in both scripts. This file
 * executes those opcodes with the reference VM's arithmetic
 * (`tools/lotus-v2-reference/lotus_v2_reference/vm.py`): widths, overflow,
 * truncating division and the rest. Tests run every view script on both and
 * compare.
 *
 * Only opcodes that read nothing but the stack are here. No transaction,
 * coin, signature, lock, clock or loop opcode exists in this machine, and the
 * compiler rejects a view whose script contains any other opcode, so a view
 * cannot observe anything it was not given. A script has at most 10,000 bytes
 * and no loop, so it runs at most once through each instruction.
 */
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';
import { keccak_256, sha3_256 } from '@noble/hashes/sha3';
import { MAX_ARGUMENTS, MAX_SCRIPT_BYTES, MAX_STACK_ITEMS, MAX_VM_BYTES } from './limits.js';
import { concat, cs, tagged } from './compiler.js';
import { evalTweakMerkle, evalWotsPk } from './pq-hash.js';

export class ViewError extends Error {
  constructor(message: string) { super(message); this.name = 'ViewError'; }
}

const MIN_NUMERIC = 16, MAX_NUMERIC = 1024, MAX_MUL = 2048;
const MAX_ELEMENT = 8192, MAX_DEPTH = 64, MAX_STATE_ITEMS = 64;

const PURE: Record<number, string> = {
  0x00: 'ZERO', 0x4c: 'PUSHDATA', 0x60: 'NOP', 0x61: 'IF', 0x62: 'NOTIF', 0x63: 'ELSE', 0x64: 'ENDIF', 0x65: 'VERIFY',
  0x70: 'TOALTSTACK', 0x71: 'FROMALTSTACK', 0x72: '2DROP', 0x73: '2DUP', 0x74: '3DUP', 0x75: '2OVER', 0x76: '2ROT', 0x77: '2SWAP',
  0x78: 'DEPTH', 0x79: 'DROP', 0x7a: 'DUP', 0x7b: 'NIP', 0x7c: 'OVER', 0x7d: 'PICK', 0x7e: 'ROLL', 0x7f: 'ROT', 0x80: 'SWAP', 0x81: 'TUCK',
  0x88: 'CAT', 0x89: 'SPLIT', 0x8a: 'NUM2BIN', 0x8b: 'BIN2NUM', 0x8c: 'SIZE', 0x8d: 'INVERT', 0x8e: 'AND', 0x8f: 'OR', 0x90: 'XOR',
  0x91: 'EQUAL', 0x92: 'EQUALVERIFY', 0x93: 'LESSSWAP', 0x94: 'RAWLEFTBITSHIFT', 0x95: 'SLICE', 0x96: 'SPLICE', 0x97: 'POPCOUNT',
  0x98: '1ADD', 0x99: '1SUB', 0x9a: 'NEGATE', 0x9b: 'ABS', 0x9c: 'NOT', 0x9d: '0NOTEQUAL',
  0x9e: 'ADD', 0x9f: 'SUB', 0xa0: 'MUL', 0xa1: 'DIV', 0xa2: 'MOD', 0xa3: 'MULPOW2', 0xa4: 'BOOLAND', 0xa5: 'BOOLOR',
  0xa6: 'NUMEQUAL', 0xa7: 'NUMEQUALVERIFY', 0xa8: 'NUMNOTEQUAL', 0xa9: 'LESSTHAN', 0xaa: 'GREATERTHAN',
  0xab: 'LESSTHANOREQUAL', 0xac: 'GREATERTHANOREQUAL', 0xad: 'MIN', 0xae: 'MAX', 0xaf: 'WITHIN',
  0xb0: 'ADDCARRY', 0xb1: 'SUBCARRY', 0xb2: 'MUL128_WIDE', 0xb3: 'LOG', 0xb4: 'SQRT',
  0xb5: 'WOTS_PK', 0xb6: 'TWEAK_MERKLE',
  0x83: 'MULMOD', 0x84: 'SHA3_256', 0xf9: 'MODEXP', 0xfa: 'MODINV',
  0xb7: 'KECCAK256', 0xb8: 'SHA256', 0xb9: 'HASH256', 0xba: 'BLAKE3', 0xc3: 'STATEHASH', 0xc7: 'SMT_ROOT',
};

/** True if a view script may contain this opcode byte (pushes included). */
export function isViewOpcode(op: number): boolean {
  return (op >= 0x01 && op <= 0x4b) || (op >= 0x4d && op <= 0x5d) || Object.hasOwn(PURE, op);
}

export type DecodedInstruction = { op: number; data?: Uint8Array; start: number; end: number };

/** Instruction boundaries of a script, with push data. Rejects truncated or noncanonical pushes. */
export function decodeScript(script: Uint8Array): DecodedInstruction[] {
  if (script.length > MAX_SCRIPT_BYTES) throw new ViewError(`script exceeds ${MAX_SCRIPT_BYTES} bytes`);
  const out: DecodedInstruction[] = [];
  let pos = 0;
  while (pos < script.length) {
    const start = pos, op = script[pos++]!;
    if (op >= 1 && op <= 75) {
      if (pos + op > script.length) throw new ViewError('truncated push');
      out.push({ op, data: script.slice(pos, pos + op), start, end: pos + op }); pos += op;
    } else if (op === 0x4c) {
      // CompactSize length; 1..75 bytes must use a fixed push.
      if (pos >= script.length) throw new ViewError('truncated PUSHDATA');
      const first = script[pos++]!;
      let length = first, extra = 0;
      if (first === 0xfd) extra = 2; else if (first === 0xfe) extra = 4; else if (first === 0xff) throw new ViewError('oversized PUSHDATA');
      if (extra) {
        if (pos + extra > script.length) throw new ViewError('truncated PUSHDATA');
        length = 0; for (let i = extra - 1; i >= 0; i--) length = length * 256 + script[pos + i]!;
        if (length < (extra === 2 ? 0xfd : 0x10000)) throw new ViewError('noncanonical PUSHDATA length');
        pos += extra;
      }
      if (length >= 1 && length <= 75) throw new ViewError('noncanonical PUSHDATA length');
      if (length > MAX_ELEMENT || pos + length > script.length) throw new ViewError('truncated or oversized PUSHDATA');
      out.push({ op, data: script.slice(pos, pos + length), start, end: pos + length }); pos += length;
    } else out.push({ op, start, end: pos });
  }
  return out;
}

type Node = DecodedInstruction | { op: 0x61 | 0x62; then: Node[]; otherwise: Node[] };

function structure(instructions: DecodedInstruction[]): Node[] {
  let cursor = 0;
  const sequence = (depth: number, terminators: number[]): [Node[], number | undefined] => {
    if (depth > MAX_DEPTH) throw new ViewError('conditional nesting too deep');
    const nodes: Node[] = [];
    while (cursor < instructions.length) {
      const ins = instructions[cursor++]!;
      if (ins.op === 0x63 || ins.op === 0x64) {
        if (!terminators.includes(ins.op)) throw new ViewError('unmatched ELSE or ENDIF');
        return [nodes, ins.op];
      }
      if (ins.op === 0x61 || ins.op === 0x62) {
        const [then, end] = sequence(depth + 1, [0x63, 0x64]);
        let otherwise: Node[] = [], close = end;
        if (end === 0x63) [otherwise, close] = sequence(depth + 1, [0x64]);
        if (close !== 0x64) throw new ViewError('unclosed IF');
        nodes.push({ op: ins.op, then, otherwise });
      } else nodes.push(ins);
    }
    return [nodes, undefined];
  };
  const [nodes] = sequence(0, []);
  return nodes;
}

// Python's bit_length() of 0 is 0, so -1 has minimal width 1.
function bitLength(value: bigint): number { return value === 0n ? 0 : value.toString(2).length; }
function minimalSignedWidth(value: bigint): number {
  if (value === 0n) return 1;
  return Math.floor(bitLength(value > 0n ? value : -value - 1n) / 8) + 1;
}

function signedBytes(value: bigint, width: number, error: string): Uint8Array {
  const bits = BigInt(8 * width);
  if (value < -(1n << (bits - 1n)) || value >= (1n << (bits - 1n))) throw new ViewError(error);
  let raw = value < 0n ? value + (1n << bits) : value;
  const out = new Uint8Array(width);
  for (let i = 0; i < width; i++) { out[i] = Number(raw & 255n); raw >>= 8n; }
  return out;
}
function unsignedBytes(value: bigint, width: number): Uint8Array {
  if (value < 0n || value >= (1n << BigInt(8 * width))) throw new ViewError('unsigned width');
  const out = new Uint8Array(width);
  for (let i = 0; i < width; i++) { out[i] = Number(value & 255n); value >>= 8n; }
  return out;
}
function fromSigned(data: Uint8Array): bigint {
  let n = 0n;
  for (let i = data.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(data[i]!);
  return data.length && data[data.length - 1]! & 0x80 ? n - (1n << BigInt(8 * data.length)) : n;
}
/** Bytes as an unsigned little-endian integer, of any length. */
function littleEndian(data: Uint8Array): bigint {
  let n = 0n;
  for (let i = data.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(data[i]!);
  return n;
}
function fromUnsigned(data: Uint8Array): bigint {
  if (data.length > MAX_NUMERIC) throw new ViewError('operand is not U');
  return littleEndian(data);
}

/** Number of set bits in a byte string (POPCOUNT, 0x97). */
/** MULMOD, MODEXP and MODINV; the same rule as vm.ts `modular`. */
function modular(op: number, a: bigint, m: bigint, top: bigint): bigint | string {
  if (m <= 0n) return 'modulus must be positive';
  const mod = (x: bigint) => ((x % m) + m) % m;
  if (op === 0x83) return mod(a * top);
  if (op === 0xf9) {
    if (top < 0n) return 'negative exponent';
    let result = 1n % m, base = mod(a), e = top;
    for (; e > 0n; e >>= 1n) {
      if (e & 1n) result = (result * base) % m;
      base = (base * base) % m;
    }
    return result;
  }
  let [r, nextR, t, nextT] = [m, mod(a), 0n, 1n];
  while (nextR !== 0n) {
    const q = r / nextR;
    [r, nextR] = [nextR, r - q * nextR];
    [t, nextT] = [nextT, t - q * nextT];
  }
  return r === 1n ? mod(t) : 'no modular inverse';
}

function popcount(data: Uint8Array): number {
  let count = 0;
  for (let byte of data) {
    while (byte) { count += byte & 1; byte >>= 1; }
  }
  return count;
}

/** N(value) at `width` bytes (at least 16). */
export function viewNumber(value: bigint, width = MIN_NUMERIC): Uint8Array {
  if (width < MIN_NUMERIC) throw new ViewError('int128 overflow');
  return signedBytes(value, width, 'int128 overflow');
}
/** A numeric stack item: 16..1024 bytes, signed little-endian. */
export function viewNumeric(data: Uint8Array): bigint {
  if (data.length < MIN_NUMERIC || data.length > MAX_NUMERIC) throw new ViewError('numeric operand is not N');
  return fromSigned(data);
}
/** A Boolean stack item: exactly N(0) or N(1). */
export function viewBoolean(data: Uint8Array): boolean {
  const value = viewNumeric(data);
  if (data.length !== MIN_NUMERIC || (value !== 0n && value !== 1n)) throw new ViewError('noncanonical Boolean');
  return value === 1n;
}
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
function smtNodeHash(level: number, left: Uint8Array, right: Uint8Array): Uint8Array {
  const payload = new Uint8Array(66);
  payload[0] = 0x01;
  payload[1] = level;
  payload.set(left, 2);
  payload.set(right, 34);
  return tagged('smt-node', payload);
}
const EMPTY_SMT_NODE: readonly Uint8Array[] = (() => {
  const table: Uint8Array[] = [new Uint8Array(32)];
  for (let s = 0; s < 255; s++) table.push(smtNodeHash(s, table[s]!, table[s]!));
  return table;
})();
function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) >> 1n;
  while (y < x) { x = y; y = (x + n / x) >> 1n; }
  return x;
}
/** P03 LOG2_Q64, as in the reference VM. */
function log2Q64(x: bigint): bigint {
  if (x <= 0n) throw new ViewError('LOG requires x>0');
  const e = BigInt(bitLength(x) - 1);
  const k = e > 127n ? e : 127n;
  let z = x << (k - e), fraction = 0n;
  for (let i = 0; i < 64; i++) {
    const t = (z * z) >> k;
    const bit = t >= (1n << (k + 1n)) ? 1n : 0n;
    z = bit ? t >> 1n : t;
    fraction = (fraction << 1n) | bit;
  }
  return (e << 64n) | fraction;
}

/**
 * Runs a view script on `args` (bottom to top) and returns its single result.
 * Throws ViewError if the script fails or uses an opcode outside the pure set.
 */
export function evaluateViewScript(script: Uint8Array, args: readonly Uint8Array[]): Uint8Array {
  const instructions = decodeScript(script);
  for (const ins of instructions) {
    if (ins.op === 0x85 || ins.op === 0x86) {
      // Views are pure and cannot inspect transaction read inputs; run read checks in the full VM (vm.ts).
      throw new ViewError(`${ins.op === 0x85 ? 'TXREADCOUNT' : 'READCOIN'} (0x${ins.op.toString(16)}) is not available to a view`);
    }
    if (ins.op === 0xf7 || ins.op === 0xf8) {
      // The view evaluator carries no curve arithmetic; run BLS checks in the full VM (vm.ts).
      throw new ViewError(`${ins.op === 0xf7 ? 'BLS_G1_MSM' : 'BLS_PAIRING_CHECK'} (0x${ins.op.toString(16)}) is not available to a view`);
    }
    if (ins.op === 0xfd || ins.op === 0xfe) {
      // Signature checks are not pure: run them in the full VM (vm.ts).
      throw new ViewError(`${ins.op === 0xfd ? 'CHECKDATAMULTISIG' : 'CHECKDATAMULTISIGVERIFY'} (0x${ins.op.toString(16)}) is not available to a view`);
    }
    if (!isViewOpcode(ins.op)) throw new ViewError(`opcode 0x${ins.op.toString(16).padStart(2, '0')} is not available to a view`);
  }
  if (args.length > MAX_ARGUMENTS || args.some(arg => arg.length > MAX_ELEMENT)) throw new ViewError('arguments exceed bounds');
  if (args.length > MAX_STACK_ITEMS || args.reduce((sum, arg) => sum + arg.length, 0) > MAX_VM_BYTES) {
    throw new ViewError('initial stack exceeds bounds');
  }
  const stack: Uint8Array[] = args.map(arg => Uint8Array.from(arg));
  const alt: Uint8Array[] = [];
  const push = (value: Uint8Array, target = stack): void => {
    if (value.length > MAX_ELEMENT || target.length >= MAX_STACK_ITEMS) throw new ViewError('stack bound exceeded');
    let bytes = value.length;
    for (const item of stack) bytes += item.length;
    for (const item of alt) bytes += item.length;
    if (bytes > MAX_VM_BYTES) throw new ViewError('stack bound exceeded');
    target.push(value);
  };
  const pop = (): Uint8Array => { const v = stack.pop(); if (!v) throw new ViewError('stack underflow'); return v; };
  const need = (n: number): void => { if (stack.length < n) throw new ViewError('stack underflow'); };
  const run = (nodes: Node[]): void => {
    for (const node of nodes) {
      if ('then' in node) {
        let condition = viewBoolean(pop());
        if (node.op === 0x62) condition = !condition;
        run(condition ? node.then : node.otherwise);
        continue;
      }
      const op = node.op;
      if (node.data) { push(node.data); continue; }
      if (op === 0x00) push(viewNumber(0n));
      else if (op >= 0x4d && op <= 0x5d) push(viewNumber(op === 0x4d ? -1n : BigInt(op - 0x4d)));
      else if (op === 0x60) { /* NOP */ }
      else if (op === 0x65) { if (!viewBoolean(pop())) throw new ViewError('VERIFY failed'); }
      else if (op === 0x70) push(pop(), alt);
      else if (op === 0x71) { const v = alt.pop(); if (!v) throw new ViewError('alternate stack underflow'); push(v); }
      else if (op >= 0x72 && op <= 0x77) {
        need({ 0x72: 2, 0x73: 2, 0x74: 3, 0x75: 4, 0x76: 6, 0x77: 4 }[op]!);
        if (op === 0x72) stack.splice(-2);
        else if (op === 0x73) for (const v of stack.slice(-2)) push(v);
        else if (op === 0x74) for (const v of stack.slice(-3)) push(v);
        else if (op === 0x75) for (const v of stack.slice(-4, -2)) push(v);
        else if (op === 0x76) stack.splice(-6, 6, ...stack.slice(-4), ...stack.slice(-6, -4));
        else stack.splice(-4, 4, ...stack.slice(-2), ...stack.slice(-4, -2));
      }
      else if (op === 0x78) push(viewNumber(BigInt(stack.length)));
      else if (op === 0x79) pop();
      else if (op === 0x7a) { need(1); push(stack.at(-1)!); }
      else if (op === 0x7b) { need(2); stack.splice(-2, 1); }
      else if (op === 0x7c) { need(2); push(stack.at(-2)!); }
      else if (op === 0x7d || op === 0x7e) {
        const index = viewNumeric(pop());
        if (index < 0n || index >= BigInt(stack.length)) throw new ViewError('PICK/ROLL index out of range');
        const at = stack.length - 1 - Number(index);
        if (op === 0x7d) push(stack[at]!);
        else { const [v] = stack.splice(at, 1); push(v!); }
      }
      else if (op === 0x7f) { need(3); stack.splice(-3, 3, ...stack.slice(-2), stack.at(-3)!); }
      else if (op === 0x80) { need(2); stack.splice(-2, 2, stack.at(-1)!, stack.at(-2)!); }
      else if (op === 0x81) { need(2); const top = stack.at(-1)!, second = stack.at(-2)!; push(top); stack.splice(-3, 3, top, second, top); }
      else if (op === 0x88) { const b = pop(), a = pop(); push(concat(a, b)); }
      else if (op === 0x89) {
        const index = viewNumeric(pop()), data = pop();
        if (index < 0n || index > BigInt(data.length)) throw new ViewError('SPLIT index out of range');
        push(data.slice(0, Number(index))); push(data.slice(Number(index)));
      }
      else if (op === 0x8a) {
        const width = viewNumeric(pop()), value = viewNumeric(pop());
        if (width < 0n || width > BigInt(MAX_ELEMENT)) throw new ViewError('NUM2BIN width');
        if (width === 0n) { if (value !== 0n) throw new ViewError('NUM2BIN overflow'); push(new Uint8Array()); }
        else push(signedBytes(value, Number(width), 'NUM2BIN overflow'));
      }
      else if (op === 0x8b) {
        const value = pop();
        if (value.length > MAX_NUMERIC) throw new ViewError('BIN2NUM width');
        const n = fromSigned(value);
        push(viewNumber(n, Math.max(MIN_NUMERIC, minimalSignedWidth(n))));
      }
      else if (op === 0x8c) { need(1); push(viewNumber(BigInt(stack.at(-1)!.length))); }
      else if (op >= 0x8d && op <= 0x90) {
        const right = pop();
        if (op === 0x8d) push(right.map(b => b ^ 255));
        else {
          const left = pop(), width = Math.max(left.length, right.length), out = new Uint8Array(width);
          for (let i = 0; i < width; i++) {
            const a = left[i] ?? 0, b = right[i] ?? 0;
            out[i] = op === 0x8e ? a & b : op === 0x8f ? a | b : a ^ b;
          }
          push(out);
        }
      }
      else if (op === 0x91 || op === 0x92) {
        const b = pop(), a = pop(), same = equalBytes(a, b);
        if (op === 0x92) { if (!same) throw new ViewError('EQUALVERIFY failed'); }
        else push(viewNumber(same ? 1n : 0n));
      }
      else if (op === 0x93) {
        const right = pop(), left = pop();
        const key = (b: Uint8Array): [bigint, number] => [littleEndian(b), b.length];
        const [lv, ll] = key(left), [rv, rl] = key(right);
        const leftFirst = lv < rv || (lv === rv && ll <= rl);
        push(leftFirst ? left : right); push(leftFirst ? right : left);
      }
      else if (op === 0x94) {
        const shift = viewNumeric(pop()), data = pop();
        const width = BigInt(8 * data.length);
        let value = littleEndian(data);
        if (!(-width < shift && shift < width)) value = 0n;
        else if (shift >= 0n) value = (value << shift) & ((1n << width) - 1n);
        else value >>= -shift;
        push(unsignedBytes(value, data.length));
      }
      else if (op === 0x97) push(viewNumber(BigInt(popcount(pop()))));
      else if (op === 0x83 || op === 0xf9 || op === 0xfa) {
        let rawM: Uint8Array, top = 0n;
        if (op === 0xfa) rawM = pop();
        else if (op === 0x83) { rawM = pop(); top = viewNumeric(pop()); }
        else { top = viewNumeric(pop()); rawM = pop(); }
        const m = viewNumeric(rawM), a = viewNumeric(pop());
        const r = modular(op, a, m, top);
        if (typeof r === 'string') throw new ViewError(r);
        push(viewNumber(r, rawM.length));
      }
      else if (op === 0x95) {
        const len = viewNumeric(pop()), off = viewNumeric(pop()), data = pop();
        if (off < 0n || len < 0n || off + len > BigInt(data.length)) throw new ViewError('SLICE range out of bounds');
        const start = Number(off);
        push(data.slice(start, start + Number(len)));
      }
      else if (op === 0x96) {
        const len = viewNumeric(pop()), off = viewNumeric(pop()), repl = pop(), data = pop();
        if (off < 0n || len < 0n || off + len > BigInt(data.length)) throw new ViewError('SPLICE range out of bounds');
        if (BigInt(data.length) - len + BigInt(repl.length) > BigInt(MAX_ELEMENT)) throw new ViewError('SPLICE result exceeds MAX_ELEMENT_BYTES');
        const start = Number(off), count = Number(len);
        push(concat(data.subarray(0, start), repl, data.subarray(start + count)));
      }
      else if (op >= 0x98 && op <= 0x9d) {
        const raw = pop();
        if (op === 0x9c) push(viewNumber(viewBoolean(raw) ? 0n : 1n));
        else {
          const a = viewNumeric(raw);
          if (op === 0x9d) push(viewNumber(a !== 0n ? 1n : 0n));
          else push(viewNumber(op === 0x98 ? a + 1n : op === 0x99 ? a - 1n : op === 0x9a ? -a : (a < 0n ? -a : a), raw.length));
        }
      }
      else if (op === 0xa3) {
        const rawK = pop(), rawA = pop();
        const k = viewNumeric(rawK), a = viewNumeric(rawA), maxBits = BigInt(8 * rawA.length);
        let result: bigint;
        if (k >= maxBits) { if (a) throw new ViewError('MULPOW2 overflow'); result = 0n; }
        else if (k >= 0n) result = a << k;
        else if (k <= -maxBits) result = 0n;
        else { result = (a < 0n ? -a : a) >> -k; if (a < 0n) result = -result; }
        push(signedBytes(result, rawA.length, 'MULPOW2 overflow'));
      }
      else if ((op >= 0x9e && op <= 0xa2) || (op >= 0xa4 && op <= 0xae)) {
        const rawB = pop(), rawA = pop();
        if (op === 0xa4 || op === 0xa5) {
          const b = viewBoolean(rawB), a = viewBoolean(rawA);
          push(viewNumber((op === 0xa4 ? a && b : a || b) ? 1n : 0n));
        } else {
          const b = viewNumeric(rawB), a = viewNumeric(rawA), width = Math.max(rawA.length, rawB.length);
          if (op === 0xa1 || op === 0xa2) {
            if (b === 0n) throw new ViewError('invalid division');
            const q = a / b; // truncates toward zero, as the reference VM's quotient
            if (minimalSignedWidth(q) > width) throw new ViewError('invalid division');
            push(viewNumber(op === 0xa1 ? q : a - q * b, width));
          } else if (op === 0xa0) {
            const product = a * b, outWidth = Math.max(width, minimalSignedWidth(product));
            if (outWidth > MAX_MUL) throw new ViewError('int128 overflow');
            push(viewNumber(product, outWidth));
          } else if (op === 0x9e || op === 0x9f || op === 0xad || op === 0xae) {
            push(viewNumber(op === 0x9e ? a + b : op === 0x9f ? a - b : op === 0xad ? (a < b ? a : b) : (a > b ? a : b), width));
          } else {
            const result = op === 0xa6 || op === 0xa7 ? a === b : op === 0xa8 ? a !== b : op === 0xa9 ? a < b
              : op === 0xaa ? a > b : op === 0xab ? a <= b : a >= b;
            if (op === 0xa7) { if (!result) throw new ViewError('NUMEQUALVERIFY failed'); }
            else push(viewNumber(result ? 1n : 0n));
          }
        }
      }
      else if (op === 0xaf) {
        const hi = viewNumeric(pop()), lo = viewNumeric(pop()), x = viewNumeric(pop());
        push(viewNumber(lo <= x && x < hi ? 1n : 0n));
      }
      else if (op === 0xb0 || op === 0xb1) {
        const rawC = pop(), carry = viewNumeric(rawC), rawB = pop(), rawA = pop();
        const b = fromUnsigned(rawB), a = fromUnsigned(rawA);
        if (rawC.length !== MIN_NUMERIC || (carry !== 0n && carry !== 1n)) throw new ViewError('carry is not N(0)/N(1)');
        const width = Math.max(MIN_NUMERIC, rawA.length, rawB.length), modulus = 1n << BigInt(8 * width);
        if (op === 0xb0) {
          const total = a + b + carry;
          push(unsignedBytes(total & (modulus - 1n), width)); push(viewNumber(total >> BigInt(8 * width)));
        } else {
          push(unsignedBytes((((a - b - carry) % modulus) + modulus) % modulus, width)); push(viewNumber(a < b + carry ? 1n : 0n));
        }
      }
      else if (op === 0xb2) {
        const rawB = pop(), rawA = pop(), b = fromUnsigned(rawB), a = fromUnsigned(rawA);
        const width = Math.max(MIN_NUMERIC, rawA.length, rawB.length), product = a * b;
        push(unsignedBytes(product >> BigInt(8 * width), width));
        push(unsignedBytes(product & ((1n << BigInt(8 * width)) - 1n), width));
      }
      else if (op === 0xb3) push(viewNumber(log2Q64(viewNumeric(pop()))));
      else if (op === 0xb4) {
        const raw = pop(), value = viewNumeric(raw);
        if (value < 0n) throw new ViewError('SQRT requires x>=0');
        push(viewNumber(isqrt(value), raw.length));
      }
      else if (op === 0xb5) {
        const params = viewNumeric(pop()), adrsBase = pop(), pkSeed = pop(), msg = pop(), sig = pop();
        push(evalWotsPk(sig, msg, pkSeed, adrsBase, params, reason => { throw new ViewError(reason); }));
      }
      else if (op === 0xb6) {
        const params = viewNumeric(pop()), adrsBase = pop(), pkSeed = pop(), authPath = pop(), leaf = pop();
        push(evalTweakMerkle(leaf, authPath, pkSeed, adrsBase, params, reason => { throw new ViewError(reason); }));
      }
      else if (op === 0x84) push(sha3_256(pop()));
      else if (op === 0xb7) push(keccak_256(pop()));
      else if (op === 0xb8) push(sha256(pop()));
      else if (op === 0xb9) push(sha256(sha256(pop())));
      else if (op === 0xba) push(blake3(pop()));
      else if (op === 0xc3) {
        const k = viewNumeric(pop());
        if (k < 0n || k > BigInt(MAX_STATE_ITEMS)) throw new ViewError('STATEHASH item count');
        if (k > BigInt(stack.length)) throw new ViewError('stack underflow');
        const items = stack.splice(stack.length - Number(k));
        push(tagged('contractstate', concat(cs(items.length), ...items.map(item => concat(cs(item.length), item)))));
      }
      else if (op === 0xc7) {
        const siblings = pop(), mask = pop(), key = pop(), leaf = pop();
        if (leaf.length !== 32 || key.length !== 32 || mask.length !== 32) throw new ViewError('invalid SMT_ROOT operands');
        let popcount = 0;
        for (let i = 0; i < 32; i++) { let b = mask[i]!; while (b) { b &= b - 1; popcount++; } }
        if (siblings.length !== 32 * popcount) throw new ViewError('SMT_ROOT siblings length mismatch');
        let acc = leaf, sibOffset = 0;
        for (let s = 0; s < 256; s++) {
          const byteIdx = s >> 3, bitIdx = s & 7;
          const maskBit = (mask[byteIdx]! >> bitIdx) & 1;
          let sibling: Uint8Array;
          if (maskBit) {
            sibling = siblings.subarray(sibOffset, sibOffset + 32);
            sibOffset += 32;
            if (equalBytes(sibling, EMPTY_SMT_NODE[s]!)) throw new ViewError('SMT_ROOT non-canonical empty sibling');
          } else {
            sibling = EMPTY_SMT_NODE[s]!;
          }
          const keyBit = (key[byteIdx]! >> bitIdx) & 1;
          acc = keyBit ? smtNodeHash(s, sibling, acc) : smtNodeHash(s, acc, sibling);
        }
        push(acc);
      }
      else throw new ViewError(`opcode 0x${op.toString(16)} is not available to a view`);
    }
  };
  run(structure(instructions));
  if (stack.length !== 1 || alt.length !== 0) throw new ViewError(`view finished with ${stack.length} stack items; expected its one result`);
  return stack[0]!;
}
