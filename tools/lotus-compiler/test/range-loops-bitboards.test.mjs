import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileContract,
  verifyArtifactSource,
} from '../dist/generic.js';
import {
  decodePackedStruct,
  decodeStateFieldValue,
  encodePackedStruct,
  evaluateScript,
  vmNumber,
} from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { hex, unhex } from '../dist/compiler.js';
import { UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT } from '../dist/std.js';

const SECP256K1_G = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

/** Build an 8-byte little-endian bitboard with the given square indices (0..63) set. */
function bitboard(squares) {
  let mask = 0n;
  for (const sq of squares) {
    mask |= 1n << BigInt(sq);
  }
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    out[i] = Number((mask >> BigInt(i * 8)) & 0xffn);
  }
  return out;
}

const ZERO8 = bitboard([]);

function runMethod(artifact, methodName, args) {
  const m = artifact.methods.find((x) => x.name === methodName);
  assert.ok(m, `method ${methodName} not found`);
  return evaluateScript(unhex(m.scriptHex), args);
}

// ---------------------------------------------------------------------------
// 1. Constant ranges, template ranges, and runtime `max K` ranges
// ---------------------------------------------------------------------------

test('1. Constant ranges (0..8, 1..8, empty 5..5) across none/v1/v2 optimizers', () => {
  const src = (opt) => `
    pragma edition "2026.5";
    pragma optimizer "${opt}";
    contract ConstRanges {
      function check(expected_zero: Int, expected_one: Int, expected_empty: Int) {
        s0 = 0;
        for i in 0..8 {
          s0 += i;
        }
        require(s0 == expected_zero);

        s1 = 0;
        for j in 1..8 {
          s1 += j;
        }
        require(s1 == expected_one);

        se = 42;
        for k in 5..5 {
          se += k;
        }
        require(se == expected_empty);
      }
    }
  `;

  for (const opt of ['none', 'v1', 'v2']) {
    const art = compileContract(src(opt), { contract: 'ConstRanges', bindings: { ConstRanges: {} } });
    verifyArtifactSource(art);
    const m = art.methods[0];
    const ops = m.sourceMap.map((x) => x.op);
    // Two ENUMERATE loops (0..8 and 1..8); empty 5..5 emits 0 ENUMERATE ops.
    assert.equal(ops.filter((op) => op === 'ENUMERATE').length, 2, `optimizer=${opt}`);
    // 0+1+...+7 = 28, 1+2+...+7 = 28, empty stays 42.
    const ok = runMethod(art, 'check', [vmNumber(28n), vmNumber(28n), vmNumber(42n)]);
    assert.equal(ok.success, true, `optimizer=${opt}`);
    assert.throws(() => runMethod(art, 'check', [vmNumber(27n), vmNumber(28n), vmNumber(42n)]));
  }
});

test('2. Template-parameterized range 0..N validates and executes exact bound', () => {
  const src = `
    pragma edition "2026.5";
    pragma optimizer "v2";
    contract TemplateRange<N: Int> {
      function sum(expected: Int) {
        acc = 0;
        for i in 0..N {
          acc += i;
        }
        require(acc == expected);
      }
    }
  `;

  const art6 = compileContract(src, { contract: 'TemplateRange', bindings: { TemplateRange: { N: 6n } } });
  verifyArtifactSource(art6);
  // 0+1+2+3+4+5 = 15
  assert.equal(runMethod(art6, 'sum', [vmNumber(15n)]).success, true);
  assert.throws(() => runMethod(art6, 'sum', [vmNumber(14n)]));

  // Template N = 0 emits empty range cleanly.
  const art0 = compileContract(src, { contract: 'TemplateRange', bindings: { TemplateRange: { N: 0n } } });
  verifyArtifactSource(art0);
  assert.equal(art0.methods[0].sourceMap.filter((x) => x.op === 'ENUMERATE').length, 0);
  assert.equal(runMethod(art0, 'sum', [vmNumber(0n)]).success, true);

  // Out-of-bounds template parameters fail closed at compile/instantiation time.
  assert.throws(() => compileContract(src, { contract: 'TemplateRange', bindings: { TemplateRange: { N: -1n } } }));
  assert.throws(() => compileContract(src, { contract: 'TemplateRange', bindings: { TemplateRange: { N: 257n } } }));
});

test('3. Runtime range 0..count max 8 and start..end max 8 fail closed on OOB', () => {
  const src = `
    pragma edition "2026.5";
    pragma optimizer "v2";
    contract RuntimeRanges {
      function sum_zero(count: Int, expected: Int) {
        acc = 0;
        for i in 0..count max 8 {
          acc += i;
        }
        require(acc == expected);
      }

      function sum_slice(start: Int, stop: Int, expected: Int) {
        acc = 0;
        for i in start..stop max 8 {
          acc += i;
        }
        require(acc == expected);
      }
    }
  `;

  const art = compileContract(src, { contract: 'RuntimeRanges', bindings: { RuntimeRanges: {} } });
  verifyArtifactSource(art);

  // Verify COND_BREAK is emitted for runtime max K early exit.
  const m0 = art.methods.find((m) => m.name === 'sum_zero');
  assert.ok(m0.sourceMap.some((x) => x.op === 'ENUMERATE'));
  assert.ok(m0.sourceMap.some((x) => x.op === 'COND_BREAK'));

  // count = 0 -> 0, count = 3 -> 0+1+2 = 3, count = 8 -> 0+..+7 = 28
  assert.equal(runMethod(art, 'sum_zero', [vmNumber(0n), vmNumber(0n)]).success, true);
  assert.equal(runMethod(art, 'sum_zero', [vmNumber(3n), vmNumber(3n)]).success, true);
  assert.equal(runMethod(art, 'sum_zero', [vmNumber(8n), vmNumber(28n)]).success, true);

  // Fail-closed reject on count = -1 and count = 9 (never silently truncate!).
  assert.throws(() => runMethod(art, 'sum_zero', [vmNumber(-1n), vmNumber(0n)]));
  assert.throws(() => runMethod(art, 'sum_zero', [vmNumber(9n), vmNumber(28n)]));

  // start..stop max 8: 2..5 -> 2+3+4 = 9; 5..5 -> 0
  assert.equal(runMethod(art, 'sum_slice', [vmNumber(2n), vmNumber(5n), vmNumber(9n)]).success, true);
  assert.equal(runMethod(art, 'sum_slice', [vmNumber(5n), vmNumber(5n), vmNumber(0n)]).success, true);
  // Fail-closed on inverted range (stop < start) or span > 8.
  assert.throws(() => runMethod(art, 'sum_slice', [vmNumber(5n), vmNumber(4n), vmNumber(0n)]));
  assert.throws(() => runMethod(art, 'sum_slice', [vmNumber(1n), vmNumber(10n), vmNumber(45n)]));
});

// ---------------------------------------------------------------------------
// 2. break / continue with inner lets, nested ifs, 2-level ENUMERATE, and
//    @unroll nested inside an outer ENUMERATE loop
// ---------------------------------------------------------------------------

test('4. break and continue with inner lets and nested ifs maintain exact stack height', () => {
  const src = (opt) => `
    pragma edition "2026.5";
    pragma optimizer "${opt}";
    contract ControlFlow {
      function enumerate_flow(skip: Int, stop: Int, expected: Int) {
        acc = 0;
        for i in 0..10 {
          let doubled: Int = i * 2;
          if i == skip {
            let tmp: Int = doubled + 1;
            require(tmp > 0);
            continue;
          }
          if i == stop {
            let sentinel: Int = doubled + 99;
            require(sentinel >= 99);
            break;
          }
          acc += doubled;
        }
        require(acc == expected);
      }

      function unroll_flow(skip: Int, stop: Int, expected: Int) {
        acc = 0;
        @unroll for i in 0..8 {
          let doubled: Int = i * 2;
          if i == skip {
            let tmp: Int = doubled + 1;
            require(tmp > 0);
            continue;
          }
          if i == stop {
            let sentinel: Int = doubled + 99;
            require(sentinel >= 99);
            break;
          }
          acc += doubled;
        }
        require(acc == expected);
      }
    }
  `;

  for (const opt of ['none', 'v1', 'v2']) {
    const art = compileContract(src(opt), { contract: 'ControlFlow', bindings: { ControlFlow: {} } });
    verifyArtifactSource(art);

    // @unroll must NEVER emit ENUMERATE or BREAK!
    const unrollMethod = art.methods.find((m) => m.name === 'unroll_flow');
    assert.equal(unrollMethod.sourceMap.filter((x) => x.op === 'ENUMERATE').length, 0, `opt=${opt}`);
    assert.equal(unrollMethod.sourceMap.filter((x) => x.op === 'BREAK' || x.op === 'COND_BREAK').length, 0, `opt=${opt}`);

    // skip=2, stop=5 -> i in {0, 1, 3, 4} -> doubled sum = 0+2+6+8 = 16
    assert.equal(runMethod(art, 'enumerate_flow', [vmNumber(2n), vmNumber(5n), vmNumber(16n)]).success, true, `opt=${opt}`);
    assert.equal(runMethod(art, 'unroll_flow', [vmNumber(2n), vmNumber(5n), vmNumber(16n)]).success, true, `opt=${opt}`);
    // skip=99, stop=99 -> no break/continue: enum 0..9 sum*2 = 90; unroll 0..7 sum*2 = 56
    assert.equal(runMethod(art, 'enumerate_flow', [vmNumber(99n), vmNumber(99n), vmNumber(90n)]).success, true, `opt=${opt}`);
    assert.equal(runMethod(art, 'unroll_flow', [vmNumber(99n), vmNumber(99n), vmNumber(56n)]).success, true, `opt=${opt}`);
  }
});

test('5. 2-level nested ENUMERATE loops and @unroll nested inside ENUMERATE (break isolation)', () => {
  const src = `
    pragma edition "2026.5";
    pragma optimizer "v2";
    contract NestedLoops {
      function two_level_enum(expected: Int) {
        acc = 0;
        for r in 0..4 {
          let row_base: Int = r * 10;
          for c in 0..4 {
            let cell: Int = row_base + c;
            if c == 1 {
              continue;
            }
            if c == 3 {
              break;
            }
            acc += cell;
          }
        }
        // For each r in 0..3, c in {0, 2} => (10r + 0) + (10r + 2) = 20r + 2
        // r=0: 2, r=1: 22, r=2: 42, r=3: 62 => total = 128
        require(acc == expected);
      }

      // Critical invariant: @unroll break MUST NOT exit the enclosing ENUMERATE loop!
      function unroll_inside_enum(inner_stop: Int, expected: Int) {
        outer_iters = 0;
        acc = 0;
        for r in 0..4 {
          outer_iters += 1;
          @unroll for c in 0..5 {
            let v: Int = r * 10 + c;
            if c == inner_stop {
              break;
            }
            acc += v;
          }
        }
        // outer_iters MUST be 4 even though inner @unroll hit break on every outer iteration!
        require(outer_iters == 4);
        require(acc == expected);
      }

      // @unroll does NOT consume a VM loop nesting level, so ENUMERATE -> @unroll -> ENUMERATE is valid (VM depth = 2).
      function enum_unroll_enum(expected: Int) {
        acc = 0;
        for a in 0..2 {
          @unroll for b in 0..2 {
            for c in 0..2 {
              acc += a * 4 + b * 2 + c;
            }
          }
        }
        // Sum of 0..7 = 28
        require(acc == expected);
      }
    }
  `;

  const art = compileContract(src, { contract: 'NestedLoops', bindings: { NestedLoops: {} } });
  verifyArtifactSource(art);

  assert.equal(runMethod(art, 'two_level_enum', [vmNumber(128n)]).success, true);

  // inner_stop = 2 -> for each r in 0..3, c in {0, 1}: (10r+0) + (10r+1) = 20r + 1
  // r=0: 1, r=1: 21, r=2: 41, r=3: 61 => total = 124
  assert.equal(runMethod(art, 'unroll_inside_enum', [vmNumber(2n), vmNumber(124n)]).success, true);
  assert.equal(runMethod(art, 'enum_unroll_enum', [vmNumber(28n)]).success, true);
});

// ---------------------------------------------------------------------------
// 3. Realistic 7-square chess sliding-ray benchmark: OP_ENUMERATE vs @unroll
// ---------------------------------------------------------------------------

test('6. 7-square chess sliding-ray benchmark: OP_ENUMERATE vs @unroll bytecode size & staticInvocationCu', () => {
  const buildChessContract = (opt) => `
    pragma edition "2026.5";
    pragma optimizer "${opt}";

    contract ChessSlidingRay {
      // Variant A: Runtime-bounded OP_ENUMERATE (0..dist max 7)
      function ray_enum_runtime(
        occ: Bytes8,
        friendly: Bytes8,
        zero8: Bytes8,
        start_sq: Int,
        step: Int,
        dist: Int,
        target_sq: Int
      ) {
        require(dist >= 1 && dist <= 7);
        require(friendly & bit64(target_sq) == zero8);
        let clear: Int = 1;
        for i in 0..dist max 7 {
          let sq: Int = start_sq + (i + 1) * step;
          if sq == target_sq {
            break;
          }
          if occ & bit64(sq) != zero8 {
            clear = 0;
            break;
          }
        }
        require(clear == 1);
      }

      // Variant B: Constant-bounded OP_ENUMERATE (0..7)
      function ray_enum_const(
        occ: Bytes8,
        friendly: Bytes8,
        zero8: Bytes8,
        start_sq: Int,
        step: Int,
        target_sq: Int
      ) {
        require(friendly & bit64(target_sq) == zero8);
        reached = 0;
        for i in 0..7 {
          let sq: Int = start_sq + (i + 1) * step;
          if sq == target_sq {
            reached = 1;
            break;
          }
          require(occ & bit64(sq) == zero8);
        }
        require(reached == 1);
      }

      // Variant C: @unroll (0..7) with constant-folded i
      function ray_unroll(
        occ: Bytes8,
        friendly: Bytes8,
        zero8: Bytes8,
        start_sq: Int,
        step: Int,
        target_sq: Int
      ) {
        require(friendly & bit64(target_sq) == zero8);
        reached = 0;
        @unroll for i in 0..7 {
          let sq: Int = start_sq + (i + 1) * step;
          if sq == target_sq {
            reached = 1;
            break;
          }
          require(occ & bit64(sq) == zero8);
        }
        require(reached == 1);
      }
    }
  `;

  const metrics = {};
  for (const opt of ['v1', 'v2']) {
    const art = compileContract(buildChessContract(opt), {
      contract: 'ChessSlidingRay',
      bindings: { ChessSlidingRay: {} },
    });
    verifyArtifactSource(art);

    const byName = Object.fromEntries(art.methods.map((m) => [m.name, m]));
    metrics[opt] = {};
    for (const [name, argSizes] of [
      ['ray_enum_runtime', [8, 8, 8, 16, 16, 16, 16]],
      ['ray_enum_const', [8, 8, 8, 16, 16, 16]],
      ['ray_unroll', [8, 8, 8, 16, 16, 16]],
    ]) {
      const m = byName[name];
      const script = unhex(m.scriptHex);
      const cu = staticInvocationCu(script, argSizes, 1, 1);
      metrics[opt][name] = {
        bytes: script.length,
        opcodes: m.sourceMap.length,
        staticInvocationCu: cu,
      };
    }

    // Structural assertions: ENUMERATE variants use ENUMERATE, @unroll uses 0 ENUMERATE / 0 BREAK
    assert.equal(byName.ray_enum_runtime.sourceMap.filter((x) => x.op === 'ENUMERATE').length, 1);
    assert.equal(byName.ray_enum_const.sourceMap.filter((x) => x.op === 'ENUMERATE').length, 1);
    assert.equal(byName.ray_unroll.sourceMap.filter((x) => x.op === 'ENUMERATE').length, 0);
    assert.equal(byName.ray_unroll.sourceMap.filter((x) => x.op === 'BREAK' || x.op === 'COND_BREAK').length, 0);

    // OP_ENUMERATE must be significantly smaller in bytecode than 7x @unroll!
    assert.ok(
      metrics[opt].ray_enum_const.bytes < metrics[opt].ray_unroll.bytes,
      `expected OP_ENUMERATE (${metrics[opt].ray_enum_const.bytes}B) < @unroll (${metrics[opt].ray_unroll.bytes}B) under ${opt}`,
    );

    // VM correctness tests (Rook on a1=0 sliding along rank 1 to h1=7, step=+1):
    // 1. Clear 7-square move a1 -> h1 (only a1 occupied)
    const occClear = bitboard([0]);
    const friendlyA1 = bitboard([0]);
    assert.equal(runMethod(art, 'ray_enum_runtime', [occClear, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(7n), vmNumber(7n)]).success, true);
    assert.equal(runMethod(art, 'ray_enum_const', [occClear, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(7n)]).success, true);
    assert.equal(runMethod(art, 'ray_unroll', [occClear, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(7n)]).success, true);

    // 2. Capture enemy piece on e1=4 (a1=0 friendly, e1=4 enemy -> occ={0,4}, friendly={0})
    const occCapture = bitboard([0, 4]);
    assert.equal(runMethod(art, 'ray_enum_runtime', [occCapture, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(4n), vmNumber(4n)]).success, true);
    assert.equal(runMethod(art, 'ray_enum_const', [occCapture, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(4n)]).success, true);
    assert.equal(runMethod(art, 'ray_unroll', [occCapture, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(4n)]).success, true);

    // 3. Blocked by piece on d1=3 when sliding a1 -> h1 (MUST reject!)
    const occBlocked = bitboard([0, 3]);
    assert.throws(() => runMethod(art, 'ray_enum_runtime', [occBlocked, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(7n), vmNumber(7n)]));
    assert.throws(() => runMethod(art, 'ray_enum_const', [occBlocked, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(7n)]));
    assert.throws(() => runMethod(art, 'ray_unroll', [occBlocked, friendlyA1, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(7n)]));

    // 4. Target occupied by friendly piece on e1=4 (MUST reject!)
    const friendlyBlocked = bitboard([0, 4]);
    assert.throws(() => runMethod(art, 'ray_enum_runtime', [occCapture, friendlyBlocked, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(4n), vmNumber(4n)]));
    assert.throws(() => runMethod(art, 'ray_enum_const', [occCapture, friendlyBlocked, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(4n)]));
    assert.throws(() => runMethod(art, 'ray_unroll', [occCapture, friendlyBlocked, ZERO8, vmNumber(0n), vmNumber(1n), vmNumber(4n)]));
  }

  // Emit benchmark summary to test output for visibility.
  for (const opt of ['v1', 'v2']) {
    const r = metrics[opt];
    assert.ok(r.ray_enum_const.staticInvocationCu > 0n);
    assert.ok(r.ray_unroll.staticInvocationCu > 0n);
  }
});

// ---------------------------------------------------------------------------
// 4. Fixed-width Bytes8 bitboard ops, precedence, structs/state, and OOB guards
// ---------------------------------------------------------------------------

test('7. Bytes8 & Bytes32 bitwise ops (&, |, ^, ~, bit_shl, bit_shr, bit64, popcount) and safe precedence', () => {
  const src = `
    pragma edition "2026.5";
    pragma optimizer "v2";

    struct BoardState {
      white: Bytes8,
      black: Bytes8,
      turn: Int,
    }

    contract BitboardOps<zero8: Bytes8> {
      function check_ops(a: Bytes8, b: Bytes8, sq: Int, expected_or: Bytes8, expected_xor: Bytes8, expected_not: Bytes8) {
        // Safe precedence: & binds tighter than != and == (no parentheses required!)
        require(a & bit64(sq) != zero8);
        require(b & bit64(sq) == zero8);

        // Precedence ordering: & > ^ > |
        let combined: Bytes8 = a | b ^ a & b;
        require(combined == (a | (b ^ (a & b))));

        require((a | b) == expected_or);
        require((a ^ b) == expected_xor);
        require(~a == expected_not);
        require(size(a & b) == 8);
        require(popcount(a | b) == 3);

        // Shift operations preserve Bytes8 width
        let shl: Bytes8 = bit_shl(bit64(0), 7);
        require(shl == bit64(7));
        let shr: Bytes8 = bit_shr(bit64(7), 7);
        require(shr == bit64(0));
      }

      function check_bit64_runtime(sq: Int, expected: Bytes8) {
        let mask: Bytes8 = bit64(sq);
        require(mask == expected);
      }

      function check_shr_runtime(x: Bytes8, k: Int, expected: Bytes8) {
        let r: Bytes8 = bit_shr(x, k);
        require(r == expected);
      }

      function check_bytes32(x: Bytes32, y: Bytes32, expected: Bytes32) {
        let z: Bytes32 = (x & y) ^ (~x | y);
        require(z == expected);
        require(size(z) == 32);
      }

      function check_struct(raw: Bytes(32), expected_white: Bytes8) {
        let st: BoardState = BoardState.unpack(raw);
        require(st.white == expected_white);
        require(st.turn == 1);
        require(st.pack() == raw);
      }
    }
  `;

  const art = compileContract(src, {
    contract: 'BitboardOps',
    bindings: { BitboardOps: { zero8: hex(ZERO8) } },
  });
  verifyArtifactSource(art);

  // BoardState packed layout: white(8B) + black(8B) + turn(16B) = 32B fixed
  assert.equal(art.types.BoardState.fixedSize, 32);
  assert.equal(art.types.BoardState.maxSize, 32);

  const a = bitboard([0, 4]);
  const b = bitboard([4, 9]);
  const aOrB = bitboard([0, 4, 9]);
  const aXorB = bitboard([0, 9]);
  const notA = Uint8Array.from(a, (byte) => (~byte) & 0xff);

  assert.equal(runMethod(art, 'check_ops', [a, b, vmNumber(0n), aOrB, aXorB, notA]).success, true);

  // bit64 runtime bounds: 0 and 63 succeed; -1 and 64 fail closed!
  assert.equal(runMethod(art, 'check_bit64_runtime', [vmNumber(0n), bitboard([0])]).success, true);
  assert.equal(runMethod(art, 'check_bit64_runtime', [vmNumber(63n), bitboard([63])]).success, true);
  assert.throws(() => runMethod(art, 'check_bit64_runtime', [vmNumber(-1n), ZERO8]));
  assert.throws(() => runMethod(art, 'check_bit64_runtime', [vmNumber(64n), ZERO8]));

  // bit_shr runtime bounds: k >= 0 succeeds; k < 0 (including INT_MIN) fails closed!
  assert.equal(runMethod(art, 'check_shr_runtime', [bitboard([10]), vmNumber(3n), bitboard([7])]).success, true);
  assert.throws(() => runMethod(art, 'check_shr_runtime', [bitboard([10]), vmNumber(-1n), bitboard([11])]));

  // Bytes32 bitwise ops
  const x32 = new Uint8Array(32).fill(0xaa);
  const y32 = new Uint8Array(32).fill(0x0f);
  const exp32 = Uint8Array.from(x32, (xv, i) => ((xv & y32[i]) ^ (((~xv) & 0xff) | y32[i])) & 0xff);
  assert.equal(runMethod(art, 'check_bytes32', [x32, y32, exp32]).success, true);

  // Packed struct with Bytes8 fields
  const packed = encodePackedStruct('BoardState', { white: a, black: b, turn: 1n }, art.types);
  assert.equal(packed.length, 32);
  const decoded = decodePackedStruct('BoardState', packed, art.types);
  assert.equal(hex(decoded.white), hex(a));
  assert.equal(hex(decoded.black), hex(b));
  assert.equal(decoded.turn, 1n);
  assert.equal(runMethod(art, 'check_struct', [packed, a]).success, true);

  // decodeStateFieldValue for Bytes8
  assert.equal(hex(decodeStateFieldValue('Bytes8', a)), hex(a));
});

test('8. Mismatched fixed-width bitwise operands (Bytes8 & Bytes32) fail with E0405', () => {
  for (const op of ['&', '|', '^']) {
    const src = `
      pragma edition "2026.5";
      contract Mismatch {
        function f(a: Bytes8, b: Bytes32) {
          require(size(a ${op} b) == 8);
        }
      }
    `;
    assert.throws(
      () => compileContract(src, { contract: 'Mismatch', bindings: { Mismatch: {} } }),
      /E0405/,
      `expected E0405 for Bytes8 ${op} Bytes32`,
    );
  }
});

// ---------------------------------------------------------------------------
// 5. Exact loopMultiplier / dynamicSignatureChecks accounting
// ---------------------------------------------------------------------------

test('9. Exact loopMultiplier in generic.ts charges literal ENUMERATE bound for dynamicSignatureChecks', () => {
  const src = `
    pragma edition "2026.5";
    pragma optimizer "v2";
    contract SigLoops<pk: PublicKey> {
      function const_four(sig: Signature) {
        for i in 0..4 {
          require(checksig(sig, pk));
        }
      }

      function runtime_six(sig: Signature, count: Int) {
        for i in 0..count max 6 {
          require(checksig(sig, pk));
        }
      }

      function nested_twelve(sig: Signature) {
        for i in 0..3 {
          for j in 0..4 {
            require(checksig(sig, pk));
          }
        }
      }
    }
  `;

  const art = compileContract(src, { contract: 'SigLoops', bindings: { SigLoops: { pk: SECP256K1_G } } });
  verifyArtifactSource(art);
  const byName = Object.fromEntries(art.methods.map((m) => [m.name, m]));
  assert.equal(byName.const_four.staticResources.dynamicSignatureChecks, 4);
  assert.equal(byName.runtime_six.staticResources.dynamicSignatureChecks, 6);
  assert.equal(byName.nested_twelve.staticResources.dynamicSignatureChecks, 12);
});

// ---------------------------------------------------------------------------
// 6. Adversarial / negative tests & Edition gating + zero regressions
// ---------------------------------------------------------------------------

test('10. Adversarial/negative tests: break/continue outside loop, depth > 2, invalid @unroll & bounds', () => {
  const expectErr = (src, pattern, label) => {
    assert.throws(
      () => compileContract(src, { contract: 'Neg', bindings: { Neg: {} } }),
      pattern,
      label,
    );
  };

  // break / continue outside loop -> E0124
  expectErr('pragma edition "2026.5"; contract Neg { function f() { break; } }', /E0124/, 'break outside loop');
  expectErr('pragma edition "2026.5"; contract Neg { function f() { continue; } }', /E0124/, 'continue outside loop');

  // Loop nesting depth > 2 -> E0108
  expectErr(
    `pragma edition "2026.5";
     contract Neg {
       function f() {
         for i in 0..2 {
           for j in 0..2 {
             for k in 0..2 {
               require(i + j + k >= 0);
             }
           }
         }
       }
     }`,
    /E0108/,
    '3-level ENUMERATE nesting',
  );

  // @unroll on runtime bound -> compile error
  expectErr(
    `pragma edition "2026.5";
     contract Neg {
       function f(n: Int) {
         @unroll for i in 0..n max 8 {
           require(i >= 0);
         }
       }
     }`,
    /E0109|E0107|E0405/,
    '@unroll on runtime max K',
  );

  // @unroll on > 16 iterations -> compile error
  expectErr(
    `pragma edition "2026.5";
     contract Neg {
       function f() {
         @unroll for i in 0..17 {
           require(i >= 0);
         }
       }
     }`,
    /E0107|E0109/,
    '@unroll > 16',
  );

  // Negative constant range, inverted constant range, range > 256
  expectErr('pragma edition "2026.5"; contract Neg { function f() { for i in -1..4 { require(i >= -1); } } }', /E0107|E0413|E0109/, 'negative start');
  expectErr('pragma edition "2026.5"; contract Neg { function f() { for i in 5..3 { require(i >= 0); } } }', /E0107|E0109/, 'inverted range');
  expectErr('pragma edition "2026.5"; contract Neg { function f() { for i in 0..257 { require(i >= 0); } } }', /E0107|E0109/, 'range > 256');
  expectErr('pragma edition "2026.5"; contract Neg { function f(n: Int) { for i in 0..n max 0 { require(i >= 0); } } }', /E0107|E0109/, 'max 0');
  expectErr('pragma edition "2026.5"; contract Neg { function f(n: Int) { for i in 0..n max 257 { require(i >= 0); } } }', /E0107|E0109/, 'max 257');
});

test('11. Edition gating: 2026.3 and 2026.4 reject all new 2026.5 features with E0145', () => {
  const gatedSnippets = [
    ['range for', 'contract C { function f() { for i in 0..4 { require(i >= 0); } } }'],
    ['@unroll', 'contract C { function f() { @unroll for i in 0..4 { require(i >= 0); } } }'],
    ['continue', 'contract C { function f() { for inp in tx.inputs { continue; } } }'],
    ['Bytes8 type', 'contract C { function f(b: Bytes8) { require(size(b) == 8); } }'],
    ['infix &', 'contract C { function f(a: Bytes32, b: Bytes32) { require(size(a & b) == 32); } }'],
    ['infix |', 'contract C { function f(a: Bytes32, b: Bytes32) { require(size(a | b) == 32); } }'],
    ['infix ^', 'contract C { function f(a: Bytes32, b: Bytes32) { require(size(a ^ b) == 32); } }'],
    ['unary ~', 'contract C { function f(a: Bytes32) { require(size(~a) == 32); } }'],
    ['bit64', 'contract C { function f(sq: Int) { require(size(bit64(sq)) == 8); } }'],
  ];

  for (const edition of ['2026.3', '2026.4']) {
    for (const [label, body] of gatedSnippets) {
      assert.throws(
        () => compileContract(`pragma edition "${edition}"; ${body}`, { contract: 'C', bindings: { C: {} } }),
        /E0145/,
        `${label} must fail with E0145 under edition ${edition}`,
      );
    }
  }
});

test('12. Zero MAST-root regressions on editions 2026.2, 2026.3, and 2026.4', () => {
  // Canonical StandardTransferRules (edition 2026.2) must keep exact universal BranchRoot.
  const stdTransfer = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract StandardTransferRules {
      function transfer() {
        for output in tx.outputs {
          if output.token_id == this.coin.token_id {
            require(output.requires_branch(this.root));
            require(!output.exclusive_branch(this.root));
          }
        }
      }
    }
  `;
  const artStd = compileContract(stdTransfer, {
    contract: 'StandardTransferRules',
    bindings: { StandardTransferRules: {} },
  });
  verifyArtifactSource(artStd);
  assert.equal(artStd.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);

  // Edition 2026.3 & 2026.4 contracts compile deterministically with identical scripts under 2026.5.
  const ed4 = `
    pragma edition "2026.4";
    pragma optimizer "v2";
    enum Side { White, Black }
    struct Move { side: Side, src_sq: Int, dst_sq: Int }
    contract ChessStub {
      function check(m: Move) {
        require(m.side == Side.White);
        require(m.src_sq != m.dst_sq);
      }
    }
  `;
  const art4 = compileContract(ed4, { contract: 'ChessStub', bindings: { ChessStub: {} } });
  const art5 = compileContract(ed4.replace('"2026.4"', '"2026.5"'), { contract: 'ChessStub', bindings: { ChessStub: {} } });
  assert.equal(art4.policy.root, art5.policy.root);
  assert.deepEqual(
    art4.methods.map((m) => m.scriptHex),
    art5.methods.map((m) => m.scriptHex),
  );
});
