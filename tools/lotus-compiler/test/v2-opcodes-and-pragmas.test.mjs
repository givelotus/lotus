import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';
import { encodeAssetOutput } from '../dist/transaction-runtime.js';
import { compileTargetContract } from '../dist/target-compiler.js';
import { pythonWith } from './support.mjs';

const G_X = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const HASH32 = '11'.repeat(32);
const TOKEN32 = '22'.repeat(32);

test('source-level pragmas pin edition and optimizerVersion and reproduce byte-for-byte', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract MathGate {
      function check(x: Int) {
        require(x == (100 / 4) + (17 % 5) + sqrt(81) + abs(-3) + min(4, 9) + max(2, 7));
      }
    }
  `;
  const art = compileContract(src, { contract: 'MathGate', bindings: {} });
  assert.equal(art.compiler.edition, '2026.2');
  assert.equal(art.compiler.optimizerVersion, 'v2');
  // Constant expression 25 + 2 + 9 + 3 + 4 + 7 = 50 should fold completely under v2.
  const ops = art.methods[0].sourceMap.map(m => m.op);
  assert.ok(!ops.includes('DIV') && !ops.includes('MOD') && !ops.includes('SQRT') && !ops.includes('ABS'));
  verifyArtifactSource(art);

  // Conflicting CompileOptions must fail closed.
  assert.throws(
    () => compileContract(src, { contract: 'MathGate', bindings: {}, optimizerVersion: 'v1' }),
    /E0134/,
  );
  assert.throws(
    () => compileContract(src, { contract: 'MathGate', bindings: {}, optimize: false }),
    /E0134/,
  );
});

test('pragma validation rejects duplicate, unknown, and misplaced pragmas', () => {
  assert.throws(
    () => compileContract('pragma edition "2026.2"; pragma edition "2026.2"; contract A { function f() { require(true); } }', { contract: 'A', bindings: {} }),
    /E0136/,
  );
  assert.throws(
    () => compileContract('pragma unknown "x"; contract A { function f() { require(true); } }', { contract: 'A', bindings: {} }),
    /E0135/,
  );
  assert.throws(
    () => compileContract('contract A { function f() { require(true); } } pragma edition "2026.2";', { contract: 'A', bindings: {} }),
    /E0135/,
  );
});

test('arithmetic, byte, Merkle, crypto, outpoint, and LC-2 state opcodes emit assigned P03 bytes', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "none";
    contract FullV2<issuer: PublicKey, asset: TokenId> {
      function spend(
        a: Int, b: Int, lo: Int, hi: Int,
        raw: Bytes(64), sig: Signature, msg: Bytes(64),
        tpl: Bytes(128), expected_root: Bytes32
      ) {
        require(a / b >= 1);
        require(a % b == 0);
        require(sqrt(abs(a)) >= log(max(min(a, b), 1)));
        require(mulpow2(a, 2) > 0);
        require(within(a, lo, hi));
        require(size(cat(raw, num2bin(a, 16))) > 0);
        require(bin2num(raw) >= 0);
        require(node_hash(leaf_hash_bytes(raw), expected_root) == expected_root);
        require(checkdatasig(sig, msg, issuer, 0));
        require(bytes32(sighash(0)) == bytes32(tx.id));
        require(tx.chain_id == ChainId(expected_root));
        require(tx.mint_count >= 0);
        require(this.coin.txid == TxId(expected_root));
        require(this.coin.vout == 0);
        require(this.coin.flags == 4);
        require(this.coin.state_root == state_hash(raw, expected_root));
        require(state_verify(StateRoot(expected_root)));
        require(enforce_output(tpl, 0));
        require(tx_token_in(asset) >= tx_token_out(asset));
        for inp in tx.inputs {
          require(inp.txid == TxId(expected_root) || inp.vout >= 0 || inp.flags >= 0 || inp.state_root == StateRoot(expected_root));
        }
        for out in tx.outputs {
          require(out.flags >= 0 || out.state_root == StateRoot(expected_root));
        }
      }
    }
  `;
  const art = compileContract(src, {
    contract: 'FullV2',
    bindings: { FullV2: { issuer: G_X, asset: TOKEN32 } },
  });
  const ops = new Set(art.methods[0].sourceMap.map(m => m.op));
  for (const expected of [
    'DIV', 'MOD', 'SQRT', 'ABS', 'LOG', 'MIN', 'MAX', 'MULPOW2', 'WITHIN',
    'CAT', 'SIZE', 'NIP', 'NUM2BIN', 'BIN2NUM', 'LEAFHASH', 'NODEHASH',
    'CHECKDATASIG', 'SIGHASH', 'TXID', 'CHAINID', 'TXMINTCOUNT',
    'OUTPOINTTXID', 'OUTPOINTINDEX', 'UTXOFLAGS', 'OUTPUTFLAGS',
    'UTXOSTATEROOT', 'OUTPUTSTATEROOT', 'STATEHASH', 'STATEVERIFY',
    'ENFORCEOUTPUT', 'TXTOKENBALANCE',
  ]) {
    assert.ok(ops.has(expected), `expected opcode ${expected} in compiled sourceMap`);
  }
  assert.equal(art.methods[0].staticResources.dynamicSignatureChecks, 1);

  // Also ensure v2 optimizer handles the entire method cleanly without crashing.
  const opt = compileContract(src.replace('pragma optimizer "none";', 'pragma optimizer "v2";'), {
    contract: 'FullV2',
    bindings: { FullV2: { issuer: G_X, asset: TOKEN32 } },
  });
  assert.equal(opt.compiler.optimizerVersion, 'v2');
  assert.ok(opt.methods[0].staticResources.opcodes <= art.methods[0].staticResources.opcodes);
});

test('outpoint-bound signed mint-code token compiles cleanly under v2', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    token VoucherStable<issuer: PublicKey> {
      function mint(amount: Amount, sig: Signature, bound_txid: TxId, bound_vout: Int) {
        found = 0;
        for inp in tx.inputs {
          if inp.txid == bound_txid && inp.vout == bound_vout {
            found += 1;
          }
        }
        require(found == 1);
        require(checkdatasig(sig, blake3(cat(bytes32(bound_txid), num2bin(amount, 16))), issuer, 0));
      }
    }
  `;
  const art = compileContract(src, {
    contract: 'VoucherStable',
    bindings: { VoucherStable: { issuer: G_X } },
  });
  assert.equal(art.kind, 'token');
  assert.equal(art.methods[0].staticResources.dynamicSignatureChecks, 1);
  verifyArtifactSource(art);
});

test('transaction-runtime encodes HAS_STATE outputs (flags 4 and 5) and rejects invalid state flags', () => {
  const nativeStateful = encodeAssetOutput({
    flags: 4,
    value: 1000n,
    stateRoot: HASH32,
    branches: [G_X],
    paths: [[0]],
  });
  assert.equal(nativeStateful[0], 4);
  // flags (1) + value (8) + stateRoot (32) + branch_count (1) + branch (32) + path_count (1) + path_len (1) + path[0] (1) = 77
  assert.equal(nativeStateful.length, 77);
  assert.equal(Buffer.from(nativeStateful.slice(9, 41)).toString('hex'), HASH32);

  const tokenStateful = encodeAssetOutput({
    flags: 5,
    value: 500n,
    tokenId: TOKEN32,
    stateRoot: HASH32,
    branches: [G_X],
    paths: [[0]],
  });
  assert.equal(tokenStateful[0], 5);
  assert.equal(tokenStateful.length, 109); // 77 + 32 tokenId
  assert.equal(Buffer.from(tokenStateful.slice(9, 41)).toString('hex'), TOKEN32);
  assert.equal(Buffer.from(tokenStateful.slice(41, 73)).toString('hex'), HASH32);

  // Missing or all-zero stateRoot on flags=4 must reject.
  assert.throws(() => encodeAssetOutput({ flags: 4, value: 1000n, branches: [G_X], paths: [[0]] }), /state root required/);
  assert.throws(() => encodeAssetOutput({ flags: 4, value: 1000n, stateRoot: '00'.repeat(32), branches: [G_X], paths: [[0]] }), /state root required/);
  // Unexpected stateRoot on flags=0 must reject.
  assert.throws(() => encodeAssetOutput({ flags: 0, value: 1000n, stateRoot: HASH32, branches: [G_X], paths: [[0]] }), /stateless output has state root/);
  // HAS_STATE | IS_BURN (flags=6) must reject.
  assert.throws(() => encodeAssetOutput({ flags: 6, value: 0n, stateRoot: HASH32, branches: [G_X], paths: [] }), /output flags or policy/);
});

test('Python and TypeScript planners agree on state-bearing output bytes and refusals', (t) => {
  const cwd = fileURLToPath(new URL('../python/', import.meta.url));
  const python = pythonWith(['blake3'], cwd);
  if (!python) return t.skip('Python runtime dependencies unavailable');
  const output = { value: 1000, branches: [G_X], paths: [[0]] };
  const cases = [
    { ...output, flags: 4, stateRoot: HASH32 },
    { ...output, flags: 5, tokenId: TOKEN32, stateRoot: HASH32 },
    { ...output, flags: 4 },
    { ...output, flags: 4, stateRoot: '00'.repeat(32) },
    { ...output, flags: 0, stateRoot: HASH32 },
    { ...output, flags: 6, value: 0, stateRoot: HASH32, paths: [] },
    { ...output, flags: 7, value: 0, tokenId: TOKEN32, stateRoot: HASH32, paths: [] },
  ];
  const script = `
import json, sys
from lotus_v2_transaction_runtime import encode_asset_output

def encode(output):
    try:
        return encode_asset_output(output).hex()
    except ValueError as error:
        return str(error)

print(json.dumps([encode(output) for output in json.load(sys.stdin)]))
`;
  const run = spawnSync(python, ['-c', script], {
    cwd,
    input: JSON.stringify(cases),
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const expected = cases.map((item) => {
    try {
      return Buffer.from(encodeAssetOutput({ ...item, value: BigInt(item.value) })).toString('hex');
    } catch (error) {
      return error.message;
    }
  });
  assert.deepEqual(JSON.parse(run.stdout), expected);
});

test('v2 optimizer encodes >75-byte CAT folds as PUSHDATA (0x4c) and refuses to fold trapping DIV/MOD/SQRT', () => {
  const catSrc = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract BigCat {
      function check(expected: Bytes(8192)) {
        require(expected == cat(cat(sha256(num_bytes(1)), sha256(num_bytes(2))), sha256(num_bytes(3))));
      }
    }
  `;
  const catArt = compileContract(catSrc, { contract: 'BigCat', bindings: {} });
  const pushEntry = catArt.methods[0].sourceMap.find(m => m.op === 'PUSHDATA');
  assert.ok(pushEntry, 'expected 96-byte CAT fold to emit PUSHDATA (0x4c)');
  const wire = Buffer.from(catArt.methods[0].scriptHex, 'hex');
  assert.equal(wire[pushEntry.byteStart], 0x4c);
  assert.equal(wire[pushEntry.byteStart + 1], 96);

  // INT_MIN % -1, x / 0, and sqrt(-1) must NOT be folded away by v2.
  const trapSrc = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract TrapOps {
      function check() {
        require((-170141183460469231731687303715884105728) % (-1) == 0);
        require(1 / 0 == 0);
        require(sqrt(-1) == 0);
      }
    }
  `;
  const trapArt = compileContract(trapSrc, { contract: 'TrapOps', bindings: {} });
  const trapOps = trapArt.methods[0].sourceMap.map(m => m.op);
  assert.ok(trapOps.includes('MOD'), 'INT_MIN % -1 must not fold');
  assert.ok(trapOps.includes('DIV'), '1 / 0 must not fold');
  assert.ok(trapOps.includes('SQRT'), 'sqrt(-1) must not fold');
});

test('eCash target rejects source pragma optimizer != none', () => {
  assert.throws(
    () => compileTargetContract(
      'pragma optimizer "v2"; contract E { function f(a: Bytes32, b: Bytes32) { require(a == b); } }',
      { target: 'ecash', contract: 'E', bindings: {} },
    ),
    /E1203/,
  );
});

test('Pratt parser supports indexed tx.inputs[k] and tx.outputs[k] member access and calls', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract IndexedPayout<maker: ContractRootHash> {
      function fill(i: Int, expected_txid: TxId) {
        require(tx.inputs[i].txid == expected_txid);
        require(tx.inputs[i].coin.value >= tx.outputs[2 * i].value);
        require(tx.outputs[2 * i].requires_branch(maker));
        require(tx.outputs[2 * i + 1].branch_count() >= 1);
      }
    }
  `;
  const art = compileContract(src, {
    contract: 'IndexedPayout',
    bindings: { IndexedPayout: { maker: HASH32 } },
  });
  const ops = new Set(art.methods[0].sourceMap.map(m => m.op));
  for (const expected of ['OUTPOINTTXID', 'UTXOVALUE', 'OUTPUTVALUE', 'OUTPUTREQUIRESBRANCH', 'OUTPUTBRANCHCOUNT']) {
    assert.ok(ops.has(expected), `expected ${expected}`);
  }
  verifyArtifactSource(art);
});

test('Clang-style multi-label diagnostics point to exact offending subexpressions', () => {
  const src = [
    'contract TypeErr {',
    '  function bad(x: Int, h: Bytes32) {',
    '    require(x == h);',
    '  }',
    '}',
  ].join('\n');
  let err;
  try {
    compileContract(src, { contract: 'TypeErr', bindings: {} }, 'type-err.lotus');
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'expected CompileError');
  const rendered = err.render();
  assert.match(rendered, /error\[E0401\]/);
  assert.match(rendered, /type-err\.lotus:3:13/);
  assert.match(rendered, /left operand has type Int/);
  assert.match(rendered, /right operand has type Bytes32/);
  // Primary caret must point specifically at `h` (1 char), not the entire `x == h` span.
  assert.match(rendered, /\|\s+\^ right operand has type Bytes32/);

  // Invalid index target points directly at the bad receiver with a caret.
  let idxErr;
  try {
    compileContract('contract IdxErr { function bad(x: Int) { require(x[0] == 1); } }', { contract: 'IdxErr', bindings: {} }, 'idx.lotus');
  } catch (e) {
    idxErr = e;
  }
  assert.ok(idxErr, 'expected CompileError');
  const idxRendered = idxErr.render();
  assert.match(idxRendered, /error\[E0412\]/);
  assert.match(idxRendered, /expected tx\.inputs or tx\.outputs here/);
  assert.match(idxRendered, /\^/);
});

