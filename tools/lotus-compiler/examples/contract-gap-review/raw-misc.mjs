// Raw-script probes: batch payout to 255 recipients (hash over every output
// record), byte reversal (no REVERSEBYTES), population count (no POPCOUNT),
// success-byte behaviour (unassigned single byte and 0xff pair).
import { blake3 } from '@noble/hashes/blake3';
import { asm, cost, run, OP } from './asm.mjs';
import { encodeVmOutput } from '../../dist/vm.js';
import { record, saveResults } from './lib.mjs';

const ctx = (outputs) => ({
  invocation: {
    inputs: [{ flags: 1, coin: { flags: 0, value: 10n ** 9n, branches: [new Uint8Array(32).fill(1)], paths: [[0]] } }],
    outputs, invocationKind: 'spend', inputIndex: 0, branchRoot: new Uint8Array(32).fill(1),
    selectedPathIndex: 0, selectedBranchIndex: 0,
  },
});

// ---- batch payout: the coin commits to H(outputs); the spend must create exactly them
{
  const outs = Array.from({ length: 255 }, (_, i) => ({ flags: 0, value: 10_000n + BigInt(i), branches: [blake3(Uint8Array.of(i))], paths: [[0]] }));
  let acc = new Uint8Array(32);
  for (const o of outs) acc = blake3(new Uint8Array([...acc, ...blake3(encodeVmOutput(o))]));
  const script = asm([new Uint8Array(32), 'TXOUTPUTCOUNT', 'ENUMERATE', 'OUTPUTRECORD', 'BLAKE3', 'CAT', 'BLAKE3', 'ENDENUMERATE', 'EQUAL']);
  const fields = { 0xe7: outs.map((o) => encodeVmOutput(o).length) };
  const ok = run(script, [acc], ctx(outs));
  const moved = outs.map((o, i) => (i === 100 ? { ...o, value: o.value + 1n } : o));
  const bad = run(script, [acc], ctx(moved));
  const cu = cost(script, [acc], 1, 255, fields);
  record({ name: 'Batch payout to 255 recipients (hash of all output records)', pass: ok.ok, reject: !bad.ok,
    budget: [{ method: 'payout', scriptBytes: script.length, staticCu: cu }], note: ok.error ?? `${cu} cu for 255 outputs; language cannot accumulate bytes in a loop` });
}

// ---- byte reversal of a 32-byte big-endian value (Ethereum uint256 -> LE number)
{
  // stack: x ; acc = empty ; 32 times: split off first byte, prepend to acc
  const script = asm([
    new Uint8Array(0), 'SWAP', // acc x
    32n, 'ENUMERATE', 'DROP', 'ONE', 'SPLIT', // acc b rest
    'ROT', 'ROT', 'SWAP', 'CAT', 'SWAP', // (b||acc) rest  -> acc' x'
    'ENDENUMERATE', 'DROP', 'EQUAL']);
  const x = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const ok = run(script, [x.slice().reverse(), x]);
  const bad = run(script, [x, x]);
  const cu = cost(script, [x, x]);
  record({ name: 'Byte reversal of 32 bytes (no REVERSEBYTES opcode)', pass: ok.ok, reject: !bad.ok,
    budget: [{ method: 'reverse32', scriptBytes: script.length, staticCu: cu }], note: ok.error ?? `${cu} cu; accumulator grows so the size pass charges MAX_ELEMENT_BYTES operands` });
}

// ---- population count of a 32-byte string (no POPCOUNT)
{
  const script = asm([
    'ZERO', 'SWAP', // cnt x
    256n, 'ENUMERATE', // cnt x i
    'OVER', 'SWAP', 'NEGATE', 'RAWLEFTBITSHIFT', // cnt x (x>>i)
    Uint8Array.of(1), 'AND', Uint8Array.of(0), 'CAT', 'BIN2NUM', // cnt x bit... (AND keeps 32 bytes: first byte & 1)
    'ROT', 'ADD', 'SWAP',
    'ENDENUMERATE', 'DROP', 'NUMEQUAL']);
  const x = Uint8Array.from({ length: 32 }, (_, i) => i * 37);
  const pc = [...x].reduce((a, b) => a + b.toString(2).split('1').length - 1, 0);
  const ok = run(script, [asm([BigInt(pc)]).slice(1), x]);
  const bad = run(script, [asm([BigInt(pc + 1)]).slice(1), x]);
  const cu = cost(script, [new Uint8Array(16), x]);
  record({ name: 'Population count of 256 bits (no POPCOUNT opcode)', pass: ok.ok, reject: !bad.ok,
    budget: [{ method: 'popcount', scriptBytes: script.length, staticCu: cu }], note: ok.error ?? `${cu} cu` });
}

// ---- success bytes: an unassigned byte anywhere at an instruction boundary
// makes the whole invocation succeed before decoding; inside push data it
// does not; EMITLOG before it rejects; 0xff + any selector succeeds.
{
  const cases = {
    'RETURN then 0x95 (SLICE byte, unassigned on main)': [Uint8Array.of(OP.RETURN, 0x95), true],
    '0x95 inside push data': [Uint8Array.of(0x01, 0x95, OP.ZERO), false],
    'unmatched IF then 0xc7': [Uint8Array.of(OP.ONE, OP.IF, 0xc7), true],
    '0xff 0x00': [Uint8Array.of(0xff, 0x00, OP.ZERO), true],
    'EMITLOG then 0xfe': [Uint8Array.of(OP.EMITLOG, 0xfe), false],
    'lone 0xff': [Uint8Array.of(OP.ONE, 0xff), false],
  };
  const out = {};
  let allOk = true;
  for (const [k, [s, expect]] of Object.entries(cases)) {
    const r = run(s, []);
    out[k] = { success: r.ok, automatic: r.automatic ?? false, err: r.error };
    if (r.ok !== expect) allOk = false;
  }
  console.log(out);
  record({ name: 'Success-byte scan behaviour (compiler VM)', pass: allOk, reject: allOk, measured: out, note: 'scan-time, whole invocation, independent of control flow' });
}
saveResults('results-misc.json');
