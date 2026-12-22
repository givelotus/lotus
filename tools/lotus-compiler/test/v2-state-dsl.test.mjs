import test from 'node:test';
import assert from 'node:assert/strict';
import { compileContract, lintContract, verifyArtifactSource } from '../dist/generic.js';

const PK1 = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const TOKEN32 = '22'.repeat(32);

test('state separate declaration compiles verify/matches/hash with exact STATEHASH + branch(1) semantics', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    state separate SupplyState {
      issued: Amount,
      locked: Bool,
    }

    contract SugarController<issuer: PublicKey, token_id: TokenId, max_supply: Amount> {
      function mint(sig: Signature, prev_issued: Amount, delta: Amount) {
        require(checksig(sig, issuer));
        require(delta > 0 && prev_issued >= 0);
        next_issued = prev_issued + delta;
        require(next_issued <= max_supply);
        require(SupplyState.verify(prev_issued, false));
        let (tin, tout) = tx_token_balance(token_id);
        require(tout - tin == delta);
        seen_in = 0;
        for inp in tx.inputs {
          if inp.is_spend && inp.requires_branch(this.root) { seen_in += 1; }
        }
        require(seen_in == 1);
        continued = 0;
        for out in tx.outputs {
          if out.flags == this.coin.flags &&
             out.value == this.coin.value &&
             out.continues_branch(this.root) &&
             SupplyState.matches(out, next_issued, false) {
            continued += 1;
          }
        }
        require(continued == 1);
      }
    }
  `;
  const opts = { contract: 'SugarController', bindings: { SugarController: { issuer: PK1, token_id: TOKEN32, max_supply: 1000000n } } };
  const art = compileContract(src, opts);
  const warnings = lintContract(src, opts);
  assert.equal(warnings.length, 0);
  const ops = new Set(art.methods[0].sourceMap.map(m => m.op));
  for (const expected of ['STATEHASH', 'NUM2BIN', 'UTXOBRANCHCOUNT', 'UTXOBRANCH', 'OUTPUTBRANCHCOUNT', 'OUTPUTBRANCH']) {
    assert.ok(ops.has(expected), `expected ${expected}`);
  }
  verifyArtifactSource(art);
});

test('state inline declaration emits STATEVERIFY and OUTPUTSTATEROOT for HAS_STATE outputs', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    state inline VaultState {
      nonce: Int,
      owner_tag: Bytes32,
    }

    contract InlineVault<owner: PublicKey> {
      function step(sig: Signature, prev_nonce: Int, tag: Bytes32) {
        require(checksig(sig, owner));
        require(VaultState.verify(prev_nonce, tag));
        require(VaultState.matches(tx.outputs[0], prev_nonce + 1, tag));
        require(VaultState.hash(prev_nonce, tag) != VaultState.hash(prev_nonce + 1, tag));
      }
    }
  `;
  const art = compileContract(src, { contract: 'InlineVault', bindings: { InlineVault: { owner: PK1 } } });
  const ops = new Set(art.methods[0].sourceMap.map(m => m.op));
  for (const expected of ['STATEHASH', 'STATEVERIFY', 'OUTPUTSTATEROOT']) {
    assert.ok(ops.has(expected), `expected ${expected}`);
  }
  verifyArtifactSource(art);
});

test('state declarations enforce field types, arity, duplicate checks, and Clang-style diagnostics', () => {
  assert.throws(
    () => compileContract('state S { a: Int } state S { b: Int } contract C { function f() { require(true); } }', { contract: 'C', bindings: {} }),
    /E0209/,
  );
  let err;
  try {
    compileContract(`
      state Pool { r0: Amount, tag: Bytes32 }
      contract C {
        function f(x: Int) {
          require(Pool.verify(x, x));
        }
      }
    `, { contract: 'C', bindings: {} }, 'bad-state.lotus');
  } catch (e) {
    err = e;
  }
  assert.ok(err);
  const rendered = err.render();
  assert.match(rendered, /error\[E0405\]/);
  assert.match(rendered, /expected Bytes32 for field 'tag', found Int/);
  assert.match(rendered, /\^/);
});
