import { blake3 } from '@noble/hashes/blake3';
import { schnorr } from '@noble/curves/secp256k1';
import { randomBytes } from '@noble/hashes/utils';
import {
  LOTUS_REGTEST,
  encodeLotusTransaction,
  lotusBranchLeaf,
  lotusKeyhashProgram,
  lotusKeyhashTemplate,
  lotusSignatureMessage,
  lotusTaggedHash,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import { sha256 } from '@noble/hashes/sha256';
import {
  assertContractArtifact,
  encodeCallValue,
  finalizeContractCall,
  prepareContractCall,
} from '@givelotus/compiler/call-runtime';
import { feeRequirement, staticInvocationCu } from '@givelotus/compiler/fees';
import { parseLotusTokenAsset } from '@givelotus/browser-connect/wallet';

const ZERO_32 = new Uint8Array(32);
const ZERO_SIG = new Uint8Array(64);
const DUMMY_KEYHASH_PROGRAM = lotusKeyhashProgram(ZERO_32);
const HEX_RE = /^(?:0x)?([0-9a-fA-F]*)$/;
const INT128_MIN = -(1n << 127n);
const INT128_MAX = (1n << 127n) - 1n;
const U128_MOD = 1n << 128n;

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function fromHex(value, expectedLength) {
  if (typeof value !== 'string') {
    throw new Error('Expected hex string.');
  }
  const m = HEX_RE.exec(value.trim());
  if (!m || m[1].length % 2 !== 0) {
    throw new Error('Invalid hex string.');
  }
  const body = m[1];
  if (expectedLength !== undefined && body.length !== expectedLength * 2) {
    throw new Error(`Expected ${expectedLength}-byte hex string.`);
  }
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function encodeCompactSize(n) {
  if (n < 253) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(253, n & 0xff, (n >> 8) & 0xff);
  return Uint8Array.of(254, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff);
}

function encodeInt128(n) {
  if (typeof n !== 'bigint' || n < INT128_MIN || n > INT128_MAX) {
    throw new Error('P03 int128 out of range.');
  }
  let v = n < 0n ? U128_MOD + n : n;
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function decodeInt128(bytes) {
  if (bytes.length === 0) return 0n;
  if (bytes.length > 16) {
    throw new Error(`P03 numeric operand exceeds 16 bytes (${bytes.length}).`);
  }
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    v = (v << 8n) | BigInt(bytes[i]);
  }
  const signBit = 1n << BigInt(bytes.length * 8 - 1);
  if (bytes.length === 16 && v >= signBit) {
    v -= U128_MOD;
  }
  return v;
}

function isTruthy(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return true;
  }
  return false;
}

function boolBytes(flag) {
  return encodeInt128(flag ? 1n : 0n);
}

function decodeInstructions(script) {
  const list = [];
  for (let i = 0; i < script.length;) {
    const op = script[i++];
    if (op >= 1 && op <= 75) {
      if (i + op > script.length) throw new Error('Truncated pushdata.');
      list.push({ op, data: script.subarray(i, i + op) });
      i += op;
      continue;
    }
    if (op === 0x4c) {
      if (i >= script.length) throw new Error('Truncated PUSHDATA.');
      let n = script[i++];
      if (n === 0xfd) {
        if (i + 2 > script.length) throw new Error('Truncated PUSHDATA2.');
        n = script[i] | (script[i + 1] << 8);
        i += 2;
      } else if (n >= 0xfe) {
        throw new Error('PUSHDATA exceeds max element length.');
      }
      if (i + n > script.length) throw new Error('Truncated PUSHDATA payload.');
      list.push({ op, data: script.subarray(i, i + n) });
      i += n;
      continue;
    }
    list.push({ op });
  }
  let cursor = 0;
  function parseSeq(stops) {
    const nodes = [];
    while (cursor < list.length) {
      const ins = list[cursor++];
      if (ins.op === 0x63 || ins.op === 0x64 || ins.op === 0x6a) {
        if (!stops.includes(ins.op)) throw new Error('Unmatched control delimiter in P03 script.');
        return { nodes, end: ins.op };
      }
      if (ins.op === 0x61 || ins.op === 0x62) {
        const thenPart = parseSeq([0x63, 0x64]);
        let elseNodes = [];
        let end = thenPart.end;
        if (end === 0x63) {
          const elsePart = parseSeq([0x64]);
          elseNodes = elsePart.nodes;
          end = elsePart.end;
        }
        if (end !== 0x64) throw new Error('Unclosed IF/NOTIF in P03 script.');
        nodes.push({ kind: 'cond', op: ins.op, thenNodes: thenPart.nodes, elseNodes });
      } else if (ins.op === 0x69) {
        const body = parseSeq([0x6a]);
        if (body.end !== 0x6a) throw new Error('Unclosed ENUMERATE in P03 script.');
        nodes.push({ kind: 'loop', body: body.nodes });
      } else {
        nodes.push({ kind: 'op', ins });
      }
    }
    return { nodes, end: undefined };
  }
  return parseSeq([]).nodes;
}

function outputFlagsOf(out) {
  let flags = 0;
  if (out.tokenId) flags |= 1;
  if (out.burn) flags |= 2;
  if (out.stateRoot) flags |= 4;
  return flags;
}

function outputBranchesOf(out) {
  return (out.branches ?? []).map((b) => fromHex(b, 32));
}

function outputPathsOf(out) {
  return out.paths ?? (out.burn ? [] : [[0]]);
}

function outputRequiresBranch(out, rootBytes) {
  const branches = outputBranchesOf(out);
  const idx = branches.findIndex((b) => bytesEqual(b, rootBytes));
  if (idx < 0) return false;
  const paths = outputPathsOf(out);
  return paths.length > 0 && paths.every((p) => p.includes(idx));
}

function outputExclusiveBranch(out, rootBytes) {
  const branches = outputBranchesOf(out);
  const paths = outputPathsOf(out);
  return (
    branches.length === 1 &&
    bytesEqual(branches[0], rootBytes) &&
    paths.length === 1 &&
    paths[0].length === 1 &&
    paths[0][0] === 0
  );
}

/**
 * Deterministically evaluate a compiled P03 `walletCheck` (`wallet invariant`,
 * `wallet in`, or `wallet out`) script locally against the assembled transaction.
 * Fails closed on any false verification, stack error, or unsupported opcode.
 */
export function evaluateP03WalletCheck(scriptHex, initialStack, txContext) {
  const script = fromHex(scriptHex);
  const ast = decodeInstructions(script);
  const stack = initialStack.map((item) => Uint8Array.from(item));
  const alt = [];
  let steps = 0;
  const MAX_STEPS = 50_000;

  const pop = () => {
    if (stack.length === 0) throw new Error('P03 stack underflow.');
    return stack.pop();
  };
  const popInt = () => decodeInt128(pop());
  const push = (bytes) => {
    if (stack.length >= 1000) throw new Error('P03 stack overflow.');
    stack.push(bytes);
  };
  const pushInt = (n) => push(encodeInt128(n));
  const getInput = (idx) => {
    const i = Number(idx);
    if (!Number.isSafeInteger(i) || i < 0 || i >= txContext.inputs.length) {
      throw new Error(`Input index ${idx} out of range.`);
    }
    return txContext.inputs[i];
  };
  const getOutput = (idx) => {
    const i = Number(idx);
    if (!Number.isSafeInteger(i) || i < 0 || i >= txContext.outputs.length) {
      throw new Error(`Output index ${idx} out of range.`);
    }
    return txContext.outputs[i];
  };

  let returned = false;
  let breakDepth = 0;

  function execNodes(nodes) {
    for (const node of nodes) {
      if (returned || breakDepth > 0) return;
      if (++steps > MAX_STEPS) throw new Error('P03 wallet check step limit exceeded.');
      if (node.kind === 'cond') {
        const cond = isTruthy(pop());
        const takeThen = node.op === 0x61 ? cond : !cond;
        execNodes(takeThen ? node.thenNodes : node.elseNodes);
        continue;
      }
      if (node.kind === 'loop') {
        const count = Number(popInt());
        if (!Number.isSafeInteger(count) || count < 0 || count > 256) {
          throw new Error(`Invalid ENUMERATE bound ${count}.`);
        }
        for (let idx = 0; idx < count; idx++) {
          pushInt(BigInt(idx));
          execNodes(node.body);
          if (returned) return;
          if (breakDepth > 0) {
            breakDepth -= 1;
            break;
          }
        }
        continue;
      }

      const { op, data } = node.ins;
      if (data !== undefined) {
        push(Uint8Array.from(data));
        continue;
      }
      if (op === 0x00) {
        push(new Uint8Array(0));
        continue;
      }
      if (op === 0x4d) {
        pushInt(-1n);
        continue;
      }
      if (op >= 0x4e && op <= 0x5d) {
        pushInt(BigInt(op - 0x4d));
        continue;
      }

      switch (op) {
        case 0x60: // NOP
          break;
        case 0x65: { // VERIFY
          if (!isTruthy(pop())) throw new Error('Wallet check failed (OP_VERIFY).');
          break;
        }
        case 0x66: // RETURN
          returned = true;
          return;
        case 0x6b: { // BREAK
          const depth = Number(popInt());
          if (!Number.isSafeInteger(depth) || depth < 1) throw new Error('Invalid BREAK depth.');
          breakDepth = depth;
          return;
        }
        case 0x6d: { // COND_BREAK
          const depth = Number(popInt());
          const cond = isTruthy(pop());
          if (cond) {
            if (!Number.isSafeInteger(depth) || depth < 1) throw new Error('Invalid COND_BREAK depth.');
            breakDepth = depth;
            return;
          }
          break;
        }
        // Stack ops
        case 0x70: alt.push(pop()); break; // TOALTSTACK
        case 0x71: { // FROMALTSTACK
          if (alt.length === 0) throw new Error('Altstack underflow.');
          push(alt.pop());
          break;
        }
        case 0x72: pop(); pop(); break; // 2DROP
        case 0x73: { // 2DUP
          const b = pop(), a = pop();
          push(a); push(b); push(Uint8Array.from(a)); push(Uint8Array.from(b));
          break;
        }
        case 0x74: { // 3DUP
          const c = pop(), b = pop(), a = pop();
          push(a); push(b); push(c);
          push(Uint8Array.from(a)); push(Uint8Array.from(b)); push(Uint8Array.from(c));
          break;
        }
        case 0x75: { // 2OVER
          if (stack.length < 4) throw new Error('Stack underflow (2OVER).');
          push(Uint8Array.from(stack[stack.length - 4]));
          push(Uint8Array.from(stack[stack.length - 3]));
          break;
        }
        case 0x76: { // 2ROT
          if (stack.length < 6) throw new Error('Stack underflow (2ROT).');
          const [a, b] = stack.splice(stack.length - 6, 2);
          stack.push(a, b);
          break;
        }
        case 0x77: { // 2SWAP
          if (stack.length < 4) throw new Error('Stack underflow (2SWAP).');
          const [a, b] = stack.splice(stack.length - 4, 2);
          stack.push(a, b);
          break;
        }
        case 0x78: pushInt(BigInt(stack.length)); break; // DEPTH
        case 0x79: pop(); break; // DROP
        case 0x7a: { // DUP
          if (stack.length < 1) throw new Error('Stack underflow (DUP).');
          push(Uint8Array.from(stack[stack.length - 1]));
          break;
        }
        case 0x7b: { // NIP
          const top = pop(); pop(); push(top);
          break;
        }
        case 0x7c: { // OVER
          if (stack.length < 2) throw new Error('Stack underflow (OVER).');
          push(Uint8Array.from(stack[stack.length - 2]));
          break;
        }
        case 0x7d: { // PICK
          const n = Number(popInt());
          if (!Number.isSafeInteger(n) || n < 0 || n >= stack.length) throw new Error('PICK out of range.');
          push(Uint8Array.from(stack[stack.length - 1 - n]));
          break;
        }
        case 0x7e: { // ROLL
          const n = Number(popInt());
          if (!Number.isSafeInteger(n) || n < 0 || n >= stack.length) throw new Error('ROLL out of range.');
          const [item] = stack.splice(stack.length - 1 - n, 1);
          push(item);
          break;
        }
        case 0x7f: { // ROT
          if (stack.length < 3) throw new Error('Stack underflow (ROT).');
          const [item] = stack.splice(stack.length - 3, 1);
          push(item);
          break;
        }
        case 0x80: { // SWAP
          const b = pop(), a = pop();
          push(b); push(a);
          break;
        }
        case 0x81: { // TUCK
          const b = pop(), a = pop();
          push(Uint8Array.from(b)); push(a); push(b);
          break;
        }
        // Bytes & bitwise
        case 0x88: { // CAT
          const b = pop(), a = pop();
          push(concatBytes(a, b));
          break;
        }
        case 0x89: { // SPLIT
          const idx = Number(popInt());
          const src = pop();
          if (!Number.isSafeInteger(idx) || idx < 0 || idx > src.length) throw new Error('SPLIT out of range.');
          push(src.slice(0, idx));
          push(src.slice(idx));
          break;
        }
        case 0x8a: { // NUM2BIN
          const size = Number(popInt());
          const n = popInt();
          if (!Number.isSafeInteger(size) || size < 0 || size > 8192) throw new Error('NUM2BIN size.');
          const raw = encodeInt128(n);
          const out = new Uint8Array(size);
          out.set(raw.subarray(0, Math.min(size, raw.length)));
          push(out);
          break;
        }
        case 0x8b: pushInt(decodeInt128(pop())); break; // BIN2NUM
        case 0x8c: { // SIZE (keeps element on stack, pushes length)
          if (stack.length < 1) throw new Error('Stack underflow (SIZE).');
          pushInt(BigInt(stack[stack.length - 1].length));
          break;
        }
        case 0x8d: { // INVERT
          const a = pop();
          push(a.map((b) => (~b) & 0xff));
          break;
        }
        case 0x8e: case 0x8f: case 0x90: { // AND / OR / XOR
          const b = pop(), a = pop();
          if (a.length !== b.length) throw new Error('Bitwise length mismatch.');
          const out = new Uint8Array(a.length);
          for (let i = 0; i < a.length; i++) {
            out[i] = op === 0x8e ? a[i] & b[i] : op === 0x8f ? a[i] | b[i] : a[i] ^ b[i];
          }
          push(out);
          break;
        }
        case 0x91: { // EQUAL
          const b = pop(), a = pop();
          push(boolBytes(bytesEqual(a, b)));
          break;
        }
        case 0x92: { // EQUALVERIFY
          const b = pop(), a = pop();
          if (!bytesEqual(a, b)) throw new Error('Wallet check failed (OP_EQUALVERIFY).');
          break;
        }
        // Arithmetic
        case 0x98: pushInt(popInt() + 1n); break; // 1ADD
        case 0x99: pushInt(popInt() - 1n); break; // 1SUB
        case 0x9a: pushInt(-popInt()); break; // NEGATE
        case 0x9b: { const a = popInt(); pushInt(a < 0n ? -a : a); break; } // ABS
        case 0x9c: push(boolBytes(!isTruthy(pop()))); break; // NOT
        case 0x9d: push(boolBytes(isTruthy(pop()))); break; // 0NOTEQUAL
        case 0x9e: { const b = popInt(), a = popInt(); pushInt(a + b); break; } // ADD
        case 0x9f: { const b = popInt(), a = popInt(); pushInt(a - b); break; } // SUB
        case 0xa0: { const b = popInt(), a = popInt(); pushInt(a * b); break; } // MUL
        case 0xa1: {
          const b = popInt(), a = popInt();
          if (b === 0n) throw new Error('Division by zero.');
          pushInt(a / b);
          break;
        }
        case 0xa2: {
          const b = popInt(), a = popInt();
          if (b === 0n) throw new Error('Modulo by zero.');
          pushInt(a % b);
          break;
        }
        case 0xa4: { const b = isTruthy(pop()), a = isTruthy(pop()); push(boolBytes(a && b)); break; } // BOOLAND
        case 0xa5: { const b = isTruthy(pop()), a = isTruthy(pop()); push(boolBytes(a || b)); break; } // BOOLOR
        case 0xa6: { const b = popInt(), a = popInt(); push(boolBytes(a === b)); break; } // NUMEQUAL
        case 0xa7: {
          const b = popInt(), a = popInt();
          if (a !== b) throw new Error('Wallet check failed (OP_NUMEQUALVERIFY).');
          break;
        }
        case 0xa8: { const b = popInt(), a = popInt(); push(boolBytes(a !== b)); break; } // NUMNOTEQUAL
        case 0xa9: { const b = popInt(), a = popInt(); push(boolBytes(a < b)); break; } // LESSTHAN
        case 0xaa: { const b = popInt(), a = popInt(); push(boolBytes(a > b)); break; } // GREATERTHAN
        case 0xab: { const b = popInt(), a = popInt(); push(boolBytes(a <= b)); break; } // LESSTHANOREQUAL
        case 0xac: { const b = popInt(), a = popInt(); push(boolBytes(a >= b)); break; } // GREATERTHANOREQUAL
        case 0xad: { const b = popInt(), a = popInt(); pushInt(a < b ? a : b); break; } // MIN
        case 0xae: { const b = popInt(), a = popInt(); pushInt(a > b ? a : b); break; } // MAX
        case 0xaf: {
          const max = popInt(), min = popInt(), x = popInt();
          push(boolBytes(x >= min && x < max));
          break;
        }
        // Cryptography
        case 0xb8: push(sha256(pop())); break; // SHA256
        case 0xb9: push(sha256(sha256(pop()))); break; // HASH256
        case 0xba: push(blake3(pop())); break; // BLAKE3
        case 0xbe: { // LEAFHASH
          const payload = pop();
          push(lotusTaggedHash(LOTUS_REGTEST, 'branch', concatBytes(Uint8Array.of(0), encodeCompactSize(payload.length), payload)));
          break;
        }
        case 0xbf: { // NODEHASH
          const b = pop(), a = pop();
          let cmp = 0;
          for (let i = 31; i >= 0; i--) {
            if (a[i] !== b[i]) { cmp = a[i] - b[i]; break; }
          }
          push(lotusTaggedHash(LOTUS_REGTEST, 'branch', concatBytes(Uint8Array.of(1), ...(cmp <= 0 ? [a, b] : [b, a]))));
          break;
        }
        // Transaction introspection
        case 0xc8: pushInt(7n); break; // TXVERSION
        case 0xc9: pushInt(BigInt(txContext.inputs.length)); break; // TXINPUTCOUNT
        case 0xca: pushInt(BigInt(txContext.outputs.length)); break; // TXOUTPUTCOUNT
        case 0xcb: pushInt(0n); break; // TXMINTCOUNT
        case 0xcc: pushInt(txContext.lock ?? 0n); break; // TXLOCKTIME
        case 0xcd: pushInt((txContext.lock ?? 0n) & 255n); break; // TXLOCKKIND
        case 0xce: push(fromHex(txContext.txid, 32)); break; // TXID
        case 0xcf: push(fromHex(txContext.chainId, 32)); break; // CHAINID
        // Input introspection
        case 0xd0: pushInt(BigInt(txContext.inputIndex ?? 0)); break; // INPUTINDEX
        case 0xd1: { getInput(popInt()); pushInt(0n); break; } // INPUTFLAGS
        case 0xd2: push(fromHex(getInput(popInt()).prevTxid, 32)); break; // OUTPOINTTXID
        case 0xd3: pushInt(BigInt(getInput(popInt()).prevIndex)); break; // OUTPOINTINDEX
        case 0xd4: pushInt(BigInt(getInput(popInt()).sequence)); break; // INPUTSEQUENCENUMBER
        case 0xd5: { getInput(popInt()); pushInt(0n); break; } // INPUTPATHINDEX
        case 0xd6: pushInt(getInput(popInt()).coin.value); break; // UTXOVALUE
        case 0xd7: {
          const inp = getInput(popInt());
          push(inp.coin.tokenId ? fromHex(inp.coin.tokenId, 32) : Uint8Array.from(ZERO_32));
          break;
        }
        case 0xd8: pushInt(BigInt(outputBranchesOf(getInput(popInt()).coin).length)); break; // UTXOBRANCHCOUNT
        case 0xd9: { // UTXOBRANCH (inputIdx, branchIdx)
          const branchIdx = Number(popInt());
          const branches = outputBranchesOf(getInput(popInt()).coin);
          if (branchIdx < 0 || branchIdx >= branches.length) throw new Error('UTXOBRANCH out of range.');
          push(branches[branchIdx]);
          break;
        }
        case 0xda: pushInt(BigInt(outputPathsOf(getInput(popInt()).coin).length)); break; // UTXOPATHCOUNT
        case 0xdd: { // UTXOREQUIRESBRANCH
          const root = pop();
          const inp = getInput(popInt());
          push(boolBytes(outputRequiresBranch(inp.coin, root)));
          break;
        }
        case 0xde: pushInt(BigInt(outputFlagsOf(getInput(popInt()).coin))); break; // UTXOFLAGS
        case 0xee: { // UTXOSTATEROOT
          const inp = getInput(popInt());
          push(inp.coin.stateRoot ? fromHex(inp.coin.stateRoot, 32) : Uint8Array.from(ZERO_32));
          break;
        }
        // Output introspection
        case 0xe0: pushInt(BigInt(outputFlagsOf(getOutput(popInt())))); break; // OUTPUTFLAGS
        case 0xe1: pushInt(getOutput(popInt()).value); break; // OUTPUTVALUE
        case 0xe2: { // OUTPUTTOKENID
          const out = getOutput(popInt());
          push(out.tokenId ? fromHex(out.tokenId, 32) : Uint8Array.from(ZERO_32));
          break;
        }
        case 0xe3: pushInt(BigInt(outputBranchesOf(getOutput(popInt())).length)); break; // OUTPUTBRANCHCOUNT
        case 0xe4: { // OUTPUTBRANCH (outputIdx, branchIdx)
          const branchIdx = Number(popInt());
          const branches = outputBranchesOf(getOutput(popInt()));
          if (branchIdx < 0 || branchIdx >= branches.length) throw new Error('OUTPUTBRANCH out of range.');
          push(branches[branchIdx]);
          break;
        }
        case 0xe5: pushInt(BigInt(outputPathsOf(getOutput(popInt())).length)); break; // OUTPUTPATHCOUNT
        case 0xe8: { // OUTPUTREQUIRESBRANCH
          const root = pop();
          const out = getOutput(popInt());
          push(boolBytes(outputRequiresBranch(out, root)));
          break;
        }
        case 0xe9: { // OUTPUTEXCLUSIVEBRANCH
          const root = pop();
          const out = getOutput(popInt());
          push(boolBytes(outputExclusiveBranch(out, root)));
          break;
        }
        case 0xea: { // OUTPUTCONTINUESBRANCH
          const root = pop();
          const out = getOutput(popInt());
          push(boolBytes(outputRequiresBranch(out, root)));
          break;
        }
        case 0xec: { // TXTOKENBALANCE (tokenId) -> (totalIn, totalOut)
          const tokenIdHex = toHex(pop());
          let totalIn = 0n;
          let totalOut = 0n;
          for (const inp of txContext.inputs) {
            if ((inp.coin.tokenId ?? toHex(ZERO_32)) === tokenIdHex) totalIn += inp.coin.value;
          }
          for (const out of txContext.outputs) {
            if ((out.tokenId ?? toHex(ZERO_32)) === tokenIdHex) totalOut += out.value;
          }
          pushInt(totalIn);
          pushInt(totalOut);
          break;
        }
        case 0xef: { // OUTPUTSTATEROOT
          const out = getOutput(popInt());
          push(out.stateRoot ? fromHex(out.stateRoot, 32) : Uint8Array.from(ZERO_32));
          break;
        }
        // Invocation
        case 0xf1: pushInt(0n); break; // INVOCATIONKIND (spend = 0)
        case 0xf2: push(fromHex(txContext.branchRoot, 32)); break; // BRANCHROOT
        case 0xf5: pushInt(0n); break; // ACTIVEBRANCHINDEX
        case 0xf6: pushInt(0n); break; // ACTIVEWITNESSINDEX
        default:
          throw new Error(`Unsupported P03 wallet-check opcode 0x${op.toString(16).padStart(2, '0')}.`);
      }
    }
  }

  execNodes(ast);
  // If a value remains on the top of the stack, it must be truthy.
  if (stack.length > 0 && !isTruthy(stack[stack.length - 1])) {
    throw new Error('Wallet check evaluated to false.');
  }
  return true;
}

function coerceCallArgs(methodSpec, rawArgs = {}) {
  const result = {};
  for (const param of methodSpec.args) {
    const val = rawArgs[param.name];
    if (param.type === 'Signature') {
      if (val !== undefined && val !== null) {
        throw new Error(`Signature argument "${param.name}" must be null (wallet-filled).`);
      }
      result[param.name] = null;
      continue;
    }
    if (val === undefined || val === null) {
      throw new Error(`Missing required contract argument "${param.name}" (${param.type}).`);
    }
    if (param.type === 'Int' || param.type === 'Amount') {
      if (typeof val === 'bigint') result[param.name] = val;
      else if (typeof val === 'number' && Number.isSafeInteger(val)) result[param.name] = BigInt(val);
      else if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) result[param.name] = BigInt(val.trim());
      else throw new Error(`Argument "${param.name}" must be an integer (${param.type}).`);
      continue;
    }
    if (param.type === 'Bool') {
      if (typeof val !== 'boolean') throw new Error(`Argument "${param.name}" must be a boolean.`);
      result[param.name] = val;
      continue;
    }
    if (val instanceof Uint8Array) {
      result[param.name] = Uint8Array.from(val);
    } else if (typeof val === 'string') {
      result[param.name] = fromHex(val);
    } else {
      throw new Error(`Argument "${param.name}" (${param.type}) must be a Uint8Array or hex string.`);
    }
  }
  return result;
}

function resolveOutputSpec(out, wallet, caip2) {
  const tokenId = out.asset ? parseLotusTokenAsset(out.asset, caip2).tokenId : undefined;
  let branches;
  if (out.branches && out.branches.length > 0) {
    branches = out.branches.map((b) => b.toLowerCase());
  } else if (out.recipient) {
    if (typeof wallet.resolveRecipientRoot !== 'function') {
      throw new Error('Wallet cannot resolve recipient addresses for contract outputs.');
    }
    branches = [wallet.resolveRecipientRoot(out.recipient)];
  } else {
    throw new Error('Contract output must include branches or recipient.');
  }
  const paths = out.paths
    ? out.paths.map((p) => [...p])
    : out.burn
      ? []
      : [[0]];
  return {
    value: out.value,
    branches,
    paths,
    ...(tokenId ? { tokenId } : {}),
    ...(out.stateRoot ? { stateRoot: out.stateRoot.toLowerCase() } : {}),
    ...(out.burn ? { burn: true } : {}),
  };
}

function extractProvenance(artifact, methodName) {
  const semantics = artifact?.semantics;
  if (!semantics || typeof semantics !== 'object') return undefined;
  const methodSem = semantics.methods?.[methodName];
  const assumptions = Array.isArray(semantics.assumptions)
    ? semantics.assumptions.map((a) => ({
        key: String(a.key ?? ''),
        value: String(a.value ?? ''),
        ...(a.note ? { note: String(a.note) } : {}),
      }))
    : [];
  const intent = semantics.lineage?.intent ? String(semantics.lineage.intent) : undefined;
  const notice = semantics.notice ? String(semantics.notice) : undefined;
  const methodNotice = methodSem?.notice ? String(methodSem.notice) : undefined;
  if (!notice && !methodNotice && !intent && assumptions.length === 0) return undefined;
  return {
    ...(notice ? { notice } : {}),
    ...(methodNotice ? { methodNotice } : {}),
    ...(intent ? { intent } : {}),
    assumptions,
  };
}

function extractWalletChecks(artifact, methodName) {
  const checks = [];
  if (artifact?.semantics) {
    for (const inv of artifact.semantics.invariants ?? []) {
      if (inv.enforcement === 'wallet' && inv.scriptHex) {
        checks.push({ id: inv.id, kind: 'invariant', scriptHex: inv.scriptHex });
      }
    }
    const ms = artifact.semantics.methods?.[methodName];
    if (ms) {
      for (const cl of ms.in ?? []) {
        if (cl.enforcement === 'wallet' && cl.scriptHex) {
          checks.push({ id: cl.id, kind: 'in', scriptHex: cl.scriptHex });
        }
      }
      for (const cl of ms.out ?? []) {
        if (cl.enforcement === 'wallet' && cl.scriptHex) {
          checks.push({ id: cl.id, kind: 'out', scriptHex: cl.scriptHex });
        }
      }
    }
  }
  return checks;
}

function decodeLotusLock(lockBigInt = 0n) {
  const lock = typeof lockBigInt === 'bigint' ? lockBigInt : BigInt(lockBigInt);
  if (lock < 0n || lock > (1n << 64n) - 1n) {
    throw new Error('Invalid P01 lock encoding.');
  }
  const kind = Number(lock & 255n);
  const value = lock >> 8n;
  if (kind > 2 || (kind === 0 && value !== 0n)) {
    throw new Error('Invalid P01 lock encoding.');
  }
  return { kind, value };
}

function toLotusOutput(o) {
  return {
    value: o.value,
    ...(o.tokenId ? { tokenId: fromHex(o.tokenId, 32) } : {}),
    ...(o.burn ? { burn: true } : {}),
    ...(o.stateRoot ? { stateRoot: fromHex(o.stateRoot, 32) } : {}),
    branches: o.branches.map((b) => fromHex(b, 32)),
    paths: o.paths.map((p) => [...p]),
  };
}

function findMatchingWalletBindingPubKey(artifact, wallet) {
  if (!Array.isArray(artifact?.bindings) || typeof wallet?.primaryPublicKeyHex !== 'string') {
    return undefined;
  }
  const pkBindings = artifact.bindings.filter(
    (b) => b?.type === 'PublicKey' && typeof b.value === 'string',
  );
  for (const b of pkBindings) {
    const pubHex = b.value.toLowerCase();
    if (pubHex === wallet.primaryPublicKeyHex.toLowerCase()) {
      return pubHex;
    }
  }
  return undefined;
}

/**
 * Prepare and locally verify a `kind: 'contractCall'` intent:
 * 1. Authenticates the compiled `lotus/contract-artifact/2` artifact via `@givelotus/compiler/call-runtime`.
 * 2. Runs `prepareContractCall()` (for covenant spends) or `wallet.planOutputs()` (for funding calls).
 * 3. Evaluates every Edition "2026.3" `walletCheck` (`wallet invariant`, `wallet in`, `wallet out`)
 *    locally in the P03 VM evaluator, failing closed if any check fails.
 * 4. Computes exact XPI/token deltas, fee, max fee, and provenance metadata for `CheckoutApproval.vue`.
 */
export async function prepareVerifiedContractCall({ intent, caip2, wallet }) {
  const { artifact, method: methodName } = intent;

  // Always authenticate the artifact against its embedded source & policy root.
  assertContractArtifact(artifact);

  const methodSpec = artifact.methods.find((m) => m.name === methodName);
  if (!methodSpec) {
    throw new Error(`Contract "${artifact.contract}" has no method "${methodName}".`);
  }

  const contractRoot = artifact.policy.root.toLowerCase();
  const provenance = extractProvenance(artifact, methodName);
  const ownsRoot = (root) =>
    typeof wallet.ownsBranchRoot === 'function' ? wallet.ownsBranchRoot(root) : false;

  const contractInputs = intent.contractInputs ?? [];

  // Path A: Deploy / fund contract call (no existing covenant UTXO spent; funded from wallet UTXOs)
  if (contractInputs.length === 0) {
    const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
    if (resolvedOutputs.length === 0) {
      throw new Error('Contract call without contractInputs must specify at least one output to fund.');
    }
    const walletOutputSpecs = resolvedOutputs.map((o) =>
      o.burn
        ? { kind: 'burn', value: o.value, branches: o.branches, ...(o.tokenId ? { tokenId: o.tokenId } : {}) }
        : {
            kind: 'spendable',
            value: o.value,
            root: o.branches[0],
            ...(o.tokenId ? { tokenId: o.tokenId } : {}),
          },
    );
    const fundPlan = await wallet.planOutputs(walletOutputSpecs);
    const maxFeeAtoms = intent.maxFeeAtoms ?? fundPlan.fee;
    if (intent.maxFeeAtoms !== undefined && fundPlan.fee > intent.maxFeeAtoms) {
      throw new Error(
        `Contract call fee (${fundPlan.fee} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
      );
    }

    let xpiOutAtoms = 0n;
    const tokenOutMap = new Map();
    for (const o of resolvedOutputs) {
      const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
      if (o.tokenId) {
        if (!toWallet) {
          tokenOutMap.set(o.tokenId, (tokenOutMap.get(o.tokenId) ?? 0n) - o.value);
        }
      } else if (!toWallet) {
        xpiOutAtoms += o.value;
      }
    }
    const xpiDeltaAtoms = -(xpiOutAtoms + fundPlan.fee);
    const tokenDeltas = [...tokenOutMap.entries()]
      .filter(([, delta]) => delta !== 0n)
      .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

    return {
      summary: {
        contractName: artifact.contract,
        methodName,
        contractRoot,
        mode: 'fund',
        feeAtoms: fundPlan.fee,
        maxFeeAtoms,
        xpiDeltaAtoms,
        contractSpendAtoms: 0n,
        contractContinuationAtoms: resolvedOutputs
          .filter((o) => !o.tokenId && o.branches.includes(contractRoot))
          .reduce((sum, o) => sum + o.value, 0n),
        tokenDeltas,
        walletChecks: { total: 0, passed: 0, checks: [] },
        ...(provenance ? { provenance } : {}),
      },
      async execute({ broadcast }) {
        return wallet.sendOutputs({
          outputs: walletOutputSpecs,
          expectedFee: fundPlan.fee,
          ...(intent.maxFeeAtoms !== undefined ? { maxFee: intent.maxFeeAtoms } : {}),
          broadcast,
          memoLabel: `contract:${artifact.contract}.${methodName}`,
        });
      },
    };
  }

  // Path B: Covenant spend (single-input via prepareContractCall, or co-funded multi-input
  // when contract outputs + fee exceed the spent covenant UTXO value).
  if (contractInputs.length !== 1) {
    throw new Error('Single-covenant contractCall currently supports exactly 1 contractInput.');
  }
  const input = contractInputs[0];
  if (!input.coin) {
    throw new Error('contractInputs[0].coin must be provided to verify the spent covenant UTXO.');
  }
  const resolvedCoin = resolveOutputSpec(input.coin, wallet, caip2);
  const resolvedOutputs = (intent.outputs ?? []).map((o) => resolveOutputSpec(o, wallet, caip2));
  if (resolvedOutputs.length === 0) {
    throw new Error('Contract call must specify at least one output.');
  }

  const coercedArgs = coerceCallArgs(methodSpec, intent.args ?? {});
  const chainId = wallet.chainId;
  if (typeof chainId !== 'string' || !/^[0-9a-f]{64}$/.test(chainId)) {
    throw new Error('Active wallet is missing a valid 32-byte Lotus chainId.');
  }

  const totalOutNative = resolvedOutputs
    .filter((o) => !o.tokenId)
    .reduce((sum, o) => sum + o.value, 0n);

  // Path B2: Co-funded multi-input covenant spend (e.g. `join` adding Black's stake + fee,
  // or `move` paying relay fee from wallet UTXOs while keeping the game pot intact).
  if (totalOutNative >= resolvedCoin.value) {
    if (
      typeof wallet.planCoFundedInputs !== 'function' ||
      typeof wallet.signAndBroadcastCoFundedTransaction !== 'function'
    ) {
      throw new Error('Active wallet does not support co-funded contract calls.');
    }
    if (resolvedCoin.burn) {
      throw new Error('Burn output cannot be spent as a contract input.');
    }
    const sequence = input.sequence ?? 0xffffffff;
    if (sequence !== 0xffffffff && (sequence & ~0x40ffff) !== 0) {
      throw new Error('Invalid P01 sequence bits.');
    }
    const branchIndex = resolvedCoin.branches.indexOf(contractRoot);
    if (branchIndex < 0) {
      throw new Error('Resolved coin policy mismatch: contract root not in coin branches.');
    }
    const pathIndex = resolvedCoin.paths.findIndex(
      (p) => p.length === 1 && p[0] === branchIndex,
    );
    if (pathIndex < 0) {
      throw new Error('Resolved coin policy mismatch: missing single-branch spend path.');
    }

    const contractScriptBytes = fromHex(methodSpec.scriptHex);
    const contractProofBytes = methodSpec.proof.map((p) => fromHex(p, 32));
    const lotusLock = decodeLotusLock(intent.lock ?? 0n);
    const argStack = methodSpec.args.map((param) => {
      if (param.type === 'Signature') {
        if (coercedArgs[param.name] !== null) {
          throw new Error(`Signature argument "${param.name}" must be null.`);
        }
        return Uint8Array.from(ZERO_SIG);
      }
      return encodeCallValue(param.type, coercedArgs[param.name]);
    });
    const argInitialSizes = argStack.map((b) => b.length);
    const tokenOutputCount = resolvedOutputs.filter((o) => Boolean(o.tokenId)).length;
    const deficitAtoms = totalOutNative - resolvedCoin.value;

    const feeForShape = (walletInputCount, hasChange, rate) => {
      const numInputs = 1 + walletInputCount;
      const numOutputs = resolvedOutputs.length + (hasChange ? 1 : 0);
      const probeOutputs = [
        ...resolvedOutputs.map(toLotusOutput),
        ...(hasChange ? [{ value: 0n, branches: [ZERO_32], paths: [[0]] }] : []),
      ];
      const probeInputs = [
        {
          kind: 'spend',
          prevTxid: fromHex(input.prevTxid, 32),
          prevIndex: input.prevIndex,
          sequence,
          pathIndex,
          witnesses: [
            {
              script: contractScriptBytes,
              siblings: contractProofBytes,
              arguments: argStack,
            },
          ],
        },
        ...Array.from({ length: walletInputCount }, () => ({
          kind: 'spend',
          prevTxid: ZERO_32,
          prevIndex: 0,
          sequence: 0xffffffff,
          pathIndex: 0,
          witnesses: [
            {
              script: DUMMY_KEYHASH_PROGRAM,
              siblings: [],
              arguments: [ZERO_SIG, ZERO_32],
            },
          ],
        })),
      ];
      const wireBytes = encodeLotusTransaction(LOTUS_REGTEST, {
        lock: lotusLock,
        inputs: probeInputs,
        outputs: probeOutputs,
      }).length;
      const contractCu = staticInvocationCu(
        contractScriptBytes,
        argInitialSizes,
        numInputs,
        numOutputs,
      );
      const walletCu = staticInvocationCu(
        DUMMY_KEYHASH_PROGRAM,
        [64, 32],
        numInputs,
        numOutputs,
      );
      return feeRequirement(
        {
          wireBytes,
          inputs: [
            { kind: 'spend', scriptCosts: [contractCu] },
            ...Array.from({ length: walletInputCount }, () => ({
              kind: 'spend',
              scriptCosts: [walletCu],
            })),
          ],
          outputs: probeOutputs.map((o) => ({ burn: Boolean(o.burn) })),
        },
        tokenOutputCount,
        { parameters: rate },
      ).requiredFeeAtoms;
    };

    const coFundPlan = await wallet.planCoFundedInputs({
      deficitAtoms,
      feeForShape,
    });
    const { selectedCoins, walletInTotal, changeRoot, changeAtoms, feeAtoms, chain } = coFundPlan;
    const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
    if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
      throw new Error(
        `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
      );
    }

    const allResolvedOutputs =
      changeAtoms > 0n
        ? [...resolvedOutputs, { value: changeAtoms, branches: [changeRoot], paths: [[0]] }]
        : resolvedOutputs;
    const txOutputs = allResolvedOutputs.map(toLotusOutput);

    // Compute final txid (InputCore does not commit to witness arguments).
    const unsignedTx = {
      lock: lotusLock,
      inputs: [
        {
          kind: 'spend',
          prevTxid: fromHex(input.prevTxid, 32),
          prevIndex: input.prevIndex,
          sequence,
          pathIndex,
          witnesses: [
            {
              script: contractScriptBytes,
              siblings: contractProofBytes,
              arguments: methodSpec.args.map((param) =>
                param.type === 'Signature'
                  ? new Uint8Array(0)
                  : encodeCallValue(param.type, coercedArgs[param.name]),
              ),
            },
          ],
        },
        ...selectedCoins.map((c) => ({
          kind: 'spend',
          prevTxid: fromHex(c.txid, 32),
          prevIndex: c.outIdx,
          sequence: 0xffffffff,
          pathIndex: 0,
          witnesses: [
            {
              script: c.script ?? DUMMY_KEYHASH_PROGRAM,
              siblings: [],
              arguments: [new Uint8Array(0), ZERO_32],
            },
          ],
        })),
      ],
      outputs: txOutputs,
    };
    const txidHex = toHex(lotusTransactionIdentities(chain, unsignedTx).txid);

    // Evaluate EVERY compiled Edition "2026.3" walletCheck locally in P03 VM. Fail closed on any failure!
    const vmTxContext = {
      chainId,
      txid: txidHex,
      lock: intent.lock ?? 0n,
      branchRoot: contractRoot,
      inputIndex: 0,
      inputs: [
        {
          prevTxid: input.prevTxid,
          prevIndex: input.prevIndex,
          sequence,
          coin: resolvedCoin,
        },
        ...selectedCoins.map((c) => ({
          prevTxid: c.txid,
          prevIndex: c.outIdx,
          sequence: 0xffffffff,
          coin: { value: c.value, branches: [c.root], paths: [[0]] },
        })),
      ],
      outputs: allResolvedOutputs,
    };

    const rawChecks = extractWalletChecks(artifact, methodName);
    const verifiedChecks = [];
    for (const check of rawChecks) {
      const initialStack = check.kind === 'invariant' ? [] : argStack;
      try {
        evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`);
      }
      verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
    }

    let estimatedCu;
    try {
      estimatedCu = staticInvocationCu(
        contractScriptBytes,
        argInitialSizes,
        1 + selectedCoins.length,
        allResolvedOutputs.length,
      );
    } catch {
      estimatedCu = undefined;
    }

    // Strict net wallet delta accounting (SEC-03):
    // xpiDeltaAtoms = (wallet outputs + change) - wallet inputs
    let walletReceiveNative = changeAtoms;
    let contractContinuationAtoms = 0n;
    const tokenDeltaMap = new Map();

    for (const o of resolvedOutputs) {
      const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
      const toContract = !o.burn && o.branches.includes(contractRoot);
      if (o.tokenId) {
        if (toWallet) {
          tokenDeltaMap.set(o.tokenId, (tokenDeltaMap.get(o.tokenId) ?? 0n) + o.value);
        }
      } else {
        if (toWallet) walletReceiveNative += o.value;
        if (toContract) contractContinuationAtoms += o.value;
      }
    }
    const coinOwnedByWallet =
      resolvedCoin.branches.length === 1 && ownsRoot(resolvedCoin.branches[0]);
    if (coinOwnedByWallet && resolvedCoin.tokenId) {
      tokenDeltaMap.set(
        resolvedCoin.tokenId,
        (tokenDeltaMap.get(resolvedCoin.tokenId) ?? 0n) - resolvedCoin.value,
      );
    }
    const walletInputsNative =
      walletInTotal + (coinOwnedByWallet && !resolvedCoin.tokenId ? resolvedCoin.value : 0n);
    const xpiDeltaAtoms = walletReceiveNative - walletInputsNative;
    const tokenDeltas = [...tokenDeltaMap.entries()]
      .filter(([, delta]) => delta !== 0n)
      .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

    return {
      summary: {
        contractName: artifact.contract,
        methodName,
        contractRoot,
        mode: 'cofund',
        feeAtoms,
        maxFeeAtoms,
        xpiDeltaAtoms,
        contractSpendAtoms: resolvedCoin.value,
        contractContinuationAtoms,
        tokenDeltas,
        ...(estimatedCu !== undefined ? { estimatedCu } : {}),
        walletChecks: {
          total: verifiedChecks.length,
          passed: verifiedChecks.length,
          checks: verifiedChecks,
        },
        ...(provenance ? { provenance } : {}),
      },
      async execute({ broadcast }) {
        const matchedPubKey = findMatchingWalletBindingPubKey(artifact, wallet);
        const nativeOutflowAtoms = xpiDeltaAtoms < 0n ? -xpiDeltaAtoms : 0n;
        return wallet.signAndBroadcastCoFundedTransaction({
          selectedCoins,
          changeAtoms,
          nativeOutflowAtoms,
          feeAtoms,
          broadcast,
          memoLabel: `contract:${artifact.contract}.${methodName}`,
          buildAndSign(resolvedInputs, activeChain) {
            const templates = resolvedInputs.map((ri, idx) => {
              const pubKey = schnorr.getPublicKey(ri.secret);
              const template = lotusKeyhashTemplate(pubKey);
              const leafHex = toHex(lotusBranchLeaf(activeChain, template.script));
              if (leafHex !== selectedCoins[idx].root.toLowerCase()) {
                throw new Error('Wallet funding coin key does not match its UTXO branch root.');
              }
              return { ri, template };
            });

            const resolvedCoins = [
              toLotusOutput(resolvedCoin),
              ...selectedCoins.map((c) => ({
                value: c.value,
                branches: [fromHex(c.root, 32)],
                paths: [[0]],
              })),
            ];

            const signingTx = {
              lock: lotusLock,
              inputs: [
                {
                  kind: 'spend',
                  prevTxid: fromHex(input.prevTxid, 32),
                  prevIndex: input.prevIndex,
                  sequence,
                  pathIndex,
                  witnesses: [
                    {
                      script: contractScriptBytes,
                      siblings: contractProofBytes,
                      arguments: methodSpec.args.map((param) =>
                        param.type === 'Signature'
                          ? new Uint8Array(0)
                          : encodeCallValue(param.type, coercedArgs[param.name]),
                      ),
                    },
                  ],
                },
                ...templates.map(({ ri, template }) => ({
                  kind: 'spend',
                  prevTxid: fromHex(ri.txid, 32),
                  prevIndex: ri.outIdx,
                  sequence: 0xffffffff,
                  pathIndex: 0,
                  witnesses: [
                    {
                      script: template.script,
                      siblings: [],
                      arguments: [new Uint8Array(0), template.publicKey],
                    },
                  ],
                })),
              ],
              outputs: txOutputs,
            };

            // Sign contract input 0 (mode 00 FULL, SEC-06)
            const hasContractSig = methodSpec.args.some((p) => p.type === 'Signature');
            const contractDigest = hasContractSig
              ? lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                  inputIndex: 0,
                  witnessIndex: 0,
                  mode: 0,
                })
              : null;
            const signedContractArgs = methodSpec.args.map((param) =>
              param.type === 'Signature'
                ? wallet.signContractDigest(toHex(contractDigest), matchedPubKey)
                : encodeCallValue(param.type, coercedArgs[param.name]),
            );

            // Sign each wallet funding input 1..k (mode 00 FULL, SEC-06)
            const signedWalletInputs = templates.map(({ ri, template }, idx) => {
              const digest = lotusSignatureMessage(activeChain, signingTx, resolvedCoins, {
                inputIndex: idx + 1,
                witnessIndex: 0,
                mode: 0,
              });
              const sig = schnorr.sign(digest, ri.secret, randomBytes(32));
              return {
                kind: 'spend',
                prevTxid: fromHex(ri.txid, 32),
                prevIndex: ri.outIdx,
                sequence: 0xffffffff,
                pathIndex: 0,
                witnesses: [
                  {
                    script: template.script,
                    siblings: [],
                    arguments: [...template.arguments(sig)],
                  },
                ],
              };
            });

            const finalTx = {
              lock: lotusLock,
              inputs: [
                {
                  ...signingTx.inputs[0],
                  witnesses: [
                    {
                      script: contractScriptBytes,
                      siblings: contractProofBytes,
                      arguments: signedContractArgs,
                    },
                  ],
                },
                ...signedWalletInputs,
              ],
              outputs: txOutputs,
            };

            const rawTx = encodeLotusTransaction(activeChain, finalTx);
            const ids = lotusTransactionIdentities(activeChain, finalTx);
            return {
              txid: toHex(ids.txid),
              txHash: toHex(ids.txhash ?? ids.txHash),
              rawHex: toHex(rawTx),
              rawTx,
            };
          },
        });
      },
    };
  }

  const callContext = {
    profile: artifact.target,
    chainId,
    prevTxid: input.prevTxid,
    prevIndex: input.prevIndex,
    sequence: input.sequence ?? 0xffffffff,
    coin: resolvedCoin,
    outputs: resolvedOutputs,
    ...(intent.lock !== undefined ? { lock: intent.lock } : {}),
  };

  // Run @givelotus/compiler's prepareContractCall(): verifies artifact source,
  // coin policy root match, MoneyRange, non-negative fee, and derives P01 digests & walletChecks.
  const callPlan = prepareContractCall(artifact, methodName, callContext, coercedArgs);

  const feeAtoms = resolvedCoin.value - totalOutNative;
  const maxFeeAtoms = intent.maxFeeAtoms ?? feeAtoms;
  if (intent.maxFeeAtoms !== undefined && feeAtoms > intent.maxFeeAtoms) {
    throw new Error(
      `Contract call fee (${feeAtoms} atoms) exceeds maxFeeAtoms (${intent.maxFeeAtoms} atoms).`,
    );
  }

  // Evaluate EVERY compiled Edition "2026.3" walletCheck locally in P03 VM. Fail closed on any failure!
  const argStack = methodSpec.args.map((param) =>
    param.type === 'Signature'
      ? Uint8Array.from(ZERO_SIG)
      : encodeCallValue(param.type, coercedArgs[param.name]),
  );
  const vmTxContext = {
    chainId,
    txid: callPlan.txid,
    lock: intent.lock ?? 0n,
    branchRoot: contractRoot,
    inputIndex: 0,
    inputs: [
      {
        prevTxid: input.prevTxid,
        prevIndex: input.prevIndex,
        sequence: input.sequence ?? 0xffffffff,
        coin: resolvedCoin,
      },
    ],
    outputs: resolvedOutputs,
  };

  const rawChecks = callPlan.walletChecks ?? [];
  const verifiedChecks = [];
  for (const check of rawChecks) {
    const initialStack = check.kind === 'invariant' ? [] : argStack;
    try {
      evaluateP03WalletCheck(check.scriptHex, initialStack, vmTxContext);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Contract wallet check "${check.id}" (${check.kind}) failed: ${detail}`);
    }
    verifiedChecks.push({ id: check.id, kind: check.kind, passed: true });
  }

  // Estimate static compute units (cu) for transparency.
  let estimatedCu;
  try {
    const initialSizes = argStack.map((b) => b.length);
    estimatedCu = staticInvocationCu(
      fromHex(methodSpec.scriptHex),
      initialSizes,
      1,
      resolvedOutputs.length,
    );
  } catch {
    estimatedCu = undefined;
  }

  // Compute deterministic XPI & token deltas for the user's wallet.
  let walletReceiveNative = 0n;
  let contractContinuationAtoms = 0n;
  const tokenDeltaMap = new Map();

  for (const o of resolvedOutputs) {
    const toWallet = !o.burn && o.branches.length === 1 && ownsRoot(o.branches[0]);
    const toContract = !o.burn && o.branches.includes(contractRoot);
    if (o.tokenId) {
      if (toWallet) {
        tokenDeltaMap.set(o.tokenId, (tokenDeltaMap.get(o.tokenId) ?? 0n) + o.value);
      }
    } else {
      if (toWallet) walletReceiveNative += o.value;
      if (toContract) contractContinuationAtoms += o.value;
    }
  }
  const coinOwnedByWallet = resolvedCoin.branches.length === 1 && ownsRoot(resolvedCoin.branches[0]);
  const xpiDeltaAtoms = coinOwnedByWallet
    ? walletReceiveNative - resolvedCoin.value
    : walletReceiveNative;
  const tokenDeltas = [...tokenDeltaMap.entries()]
    .filter(([, delta]) => delta !== 0n)
    .map(([tokenId, deltaAtoms]) => ({ tokenId, deltaAtoms }));

  return {
    summary: {
      contractName: artifact.contract,
      methodName,
      contractRoot,
      mode: 'spend',
      feeAtoms,
      maxFeeAtoms,
      xpiDeltaAtoms,
      contractSpendAtoms: resolvedCoin.value,
      contractContinuationAtoms,
      tokenDeltas,
      ...(estimatedCu !== undefined ? { estimatedCu } : {}),
      walletChecks: {
        total: verifiedChecks.length,
        passed: verifiedChecks.length,
        checks: verifiedChecks,
      },
      ...(provenance ? { provenance } : {}),
    },
    async execute({ broadcast }) {
      const matchedPubKey = findMatchingWalletBindingPubKey(artifact, wallet);
      const signatures = {};
      for (const req of callPlan.requests) {
        signatures[req.argument] = wallet.signContractDigest(req.digest, matchedPubKey);
      }
      const finalized = finalizeContractCall(callPlan, signatures);
      const rawHex = toHex(finalized.wire);
      const tx = await wallet.broadcastRawTransaction({
        txid: finalized.txid,
        rawHex,
        broadcast,
      });
      return {
        ...tx,
        txid: finalized.txid,
        txHash: finalized.txhash,
        rawTx: finalized.wire,
      };
    },
  };
}
