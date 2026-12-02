import test from 'node:test';
import assert from 'node:assert/strict';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';

const TOKEN32 = '22'.repeat(32);
const HASH32 = '11'.repeat(32);

test('multi-return tuple destructuring compiles in methods, nested blocks, and helpers with exact P03 bytes', () => {
  const src = `
    pragma edition "2026.1";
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
    pragma edition "2026.1";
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
});
