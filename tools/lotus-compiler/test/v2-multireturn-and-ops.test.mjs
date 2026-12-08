import test from 'node:test';
import assert from 'node:assert/strict';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';
import { P03_OPCODES } from '../dist/opcodes.js';

const TOKEN32 = '22'.repeat(32);
const HASH32 = '11'.repeat(32);

test('multi-return tuple destructuring compiles in methods, nested blocks, and helpers with exact P03 bytes', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    function split_first(raw: Bytes(64)): Bytes(8192) {
      let (left, right) = split(raw, 32);
      require(size(right) >= 0);
      return left;
    }
    contract WideMath<asset: TokenId> {
      function check(a: Int, b: Int, raw: Bytes(64)) {
        let (hi, lo) = mul128_wide(a, b);
        let (sum, carry) = add_carry(hi, lo, 0);
        let (diff, borrow) = sub_carry(sum, lo, carry);
        let (small, big) = less_swap(diff, split_first(raw));
        let (tin, tout) = tx_token_balance(asset);
        require(size(small) >= 0 && size(big) >= 0);
        require(borrow >= 0);
        require(tin >= tout);
        if a > 0 {
          let (h2, l2) = mul128_wide(a, a);
          require(size(h2) == size(l2));
        }
      }
    }
  `;
  const art = compileContract(src, { contract: 'WideMath', bindings: { WideMath: { asset: TOKEN32 } } });
  const wire = Buffer.from(art.methods[0].scriptHex, 'hex');
  const ops = new Set(art.methods[0].sourceMap.map(m => m.op));
  for (const [name, byte] of [
    ['MUL128_WIDE', 0xb2],
    ['ADDCARRY', 0xb0],
    ['SUBCARRY', 0xb1],
    ['SPLIT', 0x89],
    ['LESSSWAP', 0x93],
    ['TXTOKENBALANCE', 0xec],
  ]) {
    assert.ok(ops.has(name), `expected ${name}`);
    const entry = art.methods[0].sourceMap.find(m => m.op === name);
    assert.equal(wire[entry.byteStart], byte, `expected byte 0x${byte.toString(16)} for ${name}`);
  }
  verifyArtifactSource(art);
});

test('bitwise, Merkle root, break, and invocation introspection opcodes emit assigned P03 bytes', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "none";
    contract BitMerkleBreak {
      function spend(raw: Bytes(64), mask: Bytes(64), leaf: Bytes32, key: Bytes(32), proof: Bytes(256), root: Bytes32) {
        require(size(bit_not(raw)) == size(raw));
        require(size(bit_and(raw, mask)) == size(raw));
        require(size(bit_or(raw, mask)) == size(raw));
        require(size(bit_xor(raw, mask)) == size(raw));
        require(size(bit_shl(raw, 4)) == size(raw));
        require(merkle_root_sorted(leaf, proof, 0) == root);
        require(merkle_root_indexed(leaf, key, proof, 0) == root);
        require(this.input_index >= 0);
        require(this.active_branch_index >= 0);
        require(this.coin.path_index >= 0);
        found = 0;
        for inp in tx.inputs {
          let (hi, lo) = mul128_wide(inp.path_index, 2);
          require(size(hi) >= 0 && size(lo) >= 0);
          if inp.path_index == 0 {
            found += 1;
            break;
          }
        }
        require(found <= 1);
      }
    }
  `;
  const art = compileContract(src, { contract: 'BitMerkleBreak', bindings: {} });
  const wire = Buffer.from(art.methods[0].scriptHex, 'hex');
  for (const [name, byte] of [
    ['INVERT', 0x8d],
    ['AND', 0x8e],
    ['OR', 0x8f],
    ['XOR', 0x90],
    ['RAWLEFTBITSHIFT', 0x94],
    ['MERKLEROOT_SORTED', 0xc0],
    ['MERKLEROOT_INDEXED', 0xc1],
    ['INPUTINDEX', 0xd0],
    ['ACTIVEBRANCHINDEX', 0xf5],
    ['INPUTPATHINDEX', 0xd5],
    ['BREAK', 0x6b],
  ]) {
    const entry = art.methods[0].sourceMap.find(m => m.op === name);
    assert.ok(entry, `expected ${name}`);
    assert.equal(wire[entry.byteStart], byte, `expected byte 0x${byte.toString(16)} for ${name}`);
  }
  verifyArtifactSource(art);
});

test('break emits N(1) BREAK: 0x6b pops the depth only (P03)', () => {
  // P03: BREAK (0x6b) pops N(depth) and always exits; the conditional form
  // is COND_BREAK (0x6d), which pops N(depth) and then a Boolean. A second
  // operand pushed before BREAK would be left on the stack after the loop.
  assert.deepEqual([P03_OPCODES.BREAK.byte, P03_OPCODES.BREAK.pops], [0x6b, 1]);
  assert.deepEqual([P03_OPCODES.COND_BREAK.byte, P03_OPCODES.COND_BREAK.pops], [0x6d, 2]);
  const src = `
    pragma edition "2026.2";
    pragma optimizer "none";
    contract OneBreak {
      function spend() {
        found = 0;
        for inp in tx.inputs {
          if inp.path_index == 0 {
            found += 1;
            break;
          }
        }
        require(found <= 1);
      }
    }
  `;
  const method = compileContract(src, { contract: 'OneBreak', bindings: {} }).methods[0];
  const wire = Buffer.from(method.scriptHex, 'hex');
  const ops = method.sourceMap.map(m => m.op);
  const at = ops.indexOf('BREAK');
  assert.ok(at >= 2);
  assert.equal(ops.lastIndexOf('BREAK'), at);
  // The loop index is dropped, then the depth is pushed, then BREAK.
  assert.deepEqual(ops.slice(at - 2, at + 1), ['DROP', 'N(1)', 'BREAK']);
  const start = method.sourceMap[at - 1].byteStart;
  assert.deepEqual([...wire.subarray(start, start + 2)], [0x4e, 0x6b]);
  assert.ok(!ops.includes('COND_BREAK'));
});

test('invalid break and invalid tuple destructuring reject with clear diagnostics', () => {
  assert.throws(
    () => compileContract('contract BadBreak { function f() { break; } }', { contract: 'BadBreak', bindings: {} }),
    /E0124/,
  );
  assert.throws(
    () => compileContract('contract BadAfterBreak { function f() { for i in tx.inputs { break; require(true); } } }', { contract: 'BadAfterBreak', bindings: {} }),
    /E0124/,
  );
  assert.throws(
    () => compileContract('contract BadTuple { function f(a: Int) { let (x, y) = abs(a); require(x == y); } }', { contract: 'BadTuple', bindings: {} }),
    /E0125/,
  );
  // Assigning to a non-numeric let_tuple local must reject with E0409.
  assert.throws(
    () => compileContract('contract BadAssign { function f(a: Int, b: Int) { let (hi, lo) = mul128_wide(a, b); hi = 1; require(size(lo) >= 0); } }', { contract: 'BadAssign', bindings: {} }),
    /E0409/,
  );
  // Type error inside let_tuple inside an if block must report E0405 without spurious E9001.
  let tupleErr;
  try {
    compileContract('contract BadNestedTuple { function f(a: Int) { if a > 0 { let (l, r) = split(a, 1); require(size(l) >= 0 && size(r) >= 0); } } }', { contract: 'BadNestedTuple', bindings: {} });
  } catch (e) {
    tupleErr = e;
  }
  assert.ok(tupleErr);
  assert.match(tupleErr.message, /E0405/);
  assert.ok(!tupleErr.render().includes('E9001'), 'must not emit spurious E9001 stack mismatch');
  // Calling a tuple builtin in single-value position reports E0125 with guidance.
  assert.throws(
    () => compileContract('contract BadValPos { function f(a: Int, b: Int) { require(mul128_wide(a, b) == 0); } }', { contract: 'BadValPos', bindings: {} }),
    /E0125/,
  );
  // v2 optimizer compiles BitMerkleBreak with BREAK and indexed path_index cleanly.
  const optArt = compileContract(`
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract OptBreak {
      function spend(i: Int) {
        require(tx.inputs[i].path_index >= 0);
        for inp in tx.inputs {
          if inp.path_index == 0 { break; }
        }
      }
    }
  `, { contract: 'OptBreak', bindings: {} });
  verifyArtifactSource(optArt);
});
