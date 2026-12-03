import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';
import { assertContractArtifact, encodeCallValue } from '../dist/call-runtime.js';
import { generateContractPython, generateContractTypeScript } from '../dist/bindings.js';

const PK1 = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const H1 = '11'.repeat(32);
const H2 = '22'.repeat(32);
const H3 = '33'.repeat(32);
const H4 = '44'.repeat(32);
const H5 = '55'.repeat(32);
const H6 = '66'.repeat(32);

test('edition 2026.2 supports all 5 new nominal tagged hash types + TokenId + MethodLeafHash', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    function check_tx(a: TxId, b: TxId): Bool {
      let c: TxId = TxId(bytes32(a));
      return c == b;
    }

    function check_branch(root: BranchRoot): Bool {
      let same: BranchRoot = BranchRoot(bytes32(root));
      return same == root;
    }

    contract LeafTarget {
      function ping() { require(true); }
    }

    contract TaggedAudit<
      expected_tx: TxId,
      expected_state: StateRoot,
      expected_chain: ChainId,
      expected_sighash: SigHash,
      expected_branch: BranchRoot,
      expected_token: TokenId
    > {
      function audit(
        sig: Signature,
        owner: PublicKey,
        arg_tx: TxId,
        arg_state: StateRoot,
        arg_chain: ChainId,
        arg_sighash: SigHash,
        arg_branch: BranchRoot,
        arg_token: TokenId,
        arg_leaf: MethodLeafHash,
        raw: Bytes32
      ) {
        require(checksig(sig, owner));
        require(check_tx(tx.id, expected_tx));
        require(this.coin.txid == arg_tx);
        require(tx.chain_id == expected_chain && tx.chain_id == arg_chain);
        require(sighash(0) == expected_sighash && sighash(0) == arg_sighash);
        require(this.coin.state_root == expected_state);
        require(state_verify(arg_state));
        require(state_hash(bytes32(arg_tx), raw) == arg_state);
        require(arg_leaf == leaf_hash(LeafTarget.ping));
        require(check_branch(this.root));
        require(check_branch(contract_root(LeafTarget)));
        require(BranchRoot(contract_root(LeafTarget)) == expected_branch);
        require(BranchRoot(this.root) == this.root);
        require(arg_branch == expected_branch);
        let (tin, tout) = tx_token_balance(arg_token);
        require(tin >= tout);
        require(tx_token_in(expected_token) >= tx_token_out(expected_token));
        require(TxId(raw) == arg_tx);
        require(StateRoot(raw) == arg_state);
        require(ChainId(raw) == arg_chain);
        require(SigHash(raw) == arg_sighash);
        require(TokenId(raw) == arg_token);
        require(BranchRoot(raw) == arg_branch);
        require(sha256(cat(bytes32(arg_tx), bytes32(arg_state))) != raw);
        for inp in tx.inputs {
          if inp.is_spend {
            require(inp.txid == arg_tx);
            require(inp.state_root == arg_state);
            require(inp.requires_branch(arg_branch));
          }
        }
        for out in tx.outputs {
          require(out.state_root == arg_state);
          require(out.requires_branch(arg_branch));
          require(out.continues_branch(expected_branch));
          require(out.exclusive_branch(this.root));
        }
      }
    }
  `;

  const art = compileContract(src, {
    contract: 'TaggedAudit',
    bindings: {
      TaggedAudit: {
        expected_tx: H1,
        expected_state: H2,
        expected_chain: H3,
        expected_sighash: H4,
        expected_branch: H5,
        expected_token: H6,
      },
      LeafTarget: {},
    },
  });

  assert.equal(art.compiler.edition, '2026.2');
  assert.deepEqual(
    art.constructor.map(p => [p.name, p.type]),
    [
      ['expected_tx', 'TxId'],
      ['expected_state', 'StateRoot'],
      ['expected_chain', 'ChainId'],
      ['expected_sighash', 'SigHash'],
      ['expected_branch', 'BranchRoot'],
      ['expected_token', 'TokenId'],
    ],
  );
  assert.deepEqual(
    art.methods[0].args.map(p => [p.name, p.type]),
    [
      ['sig', 'Signature'],
      ['owner', 'PublicKey'],
      ['arg_tx', 'TxId'],
      ['arg_state', 'StateRoot'],
      ['arg_chain', 'ChainId'],
      ['arg_sighash', 'SigHash'],
      ['arg_branch', 'BranchRoot'],
      ['arg_token', 'TokenId'],
      ['arg_leaf', 'MethodLeafHash'],
      ['raw', 'Bytes32'],
    ],
  );
  verifyArtifactSource(art);
  assertContractArtifact(art);
});

test('zero-cost verification: 2026.2 tagged hashes + conversions emit byte-for-byte identical bytecode and BranchRoot to 2026.1 raw Bytes32', () => {
  const src2026_1 = `
    pragma edition "2026.1";
    pragma optimizer "v2";

    contract Covenant<owner: PublicKey, chain: Bytes32, target_branch: Bytes32, asset: Bytes32> {
      function spend(sig: Signature, prev_tx: Bytes32, prev_state: Bytes32, raw_payload: Bytes32) {
        require(checksig(sig, owner));
        require(tx.chain_id == chain);
        require(this.coin.txid == prev_tx);
        require(sighash(0) != tx.id);
        require(state_verify(prev_state));
        require(state_hash(prev_tx, raw_payload) == this.coin.state_root);
        let (tin, tout) = tx_token_balance(asset);
        require(tin == tout);
        require(sha256(cat(prev_tx, prev_state)) != raw_payload);
        for inp in tx.inputs {
          if inp.is_spend {
            require(inp.txid == prev_tx);
            require(inp.requires_branch(target_branch));
          }
        }
        for out in tx.outputs {
          require(out.state_root == prev_state);
          require(out.continues_branch(target_branch));
        }
      }
    }
  `;

  const src2026_2 = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    contract Covenant<owner: PublicKey, chain: ChainId, target_branch: BranchRoot, asset: TokenId> {
      function spend(sig: Signature, prev_tx: TxId, prev_state: StateRoot, raw_payload: Bytes32) {
        require(checksig(sig, owner));
        require(tx.chain_id == chain);
        require(this.coin.txid == prev_tx);
        require(bytes32(sighash(0)) != bytes32(tx.id));
        require(state_verify(prev_state));
        require(state_hash(bytes32(prev_tx), raw_payload) == this.coin.state_root);
        let (tin, tout) = tx_token_balance(asset);
        require(tin == tout);
        require(sha256(cat(bytes32(prev_tx), bytes32(prev_state))) != raw_payload);
        for inp in tx.inputs {
          if inp.is_spend {
            require(inp.txid == prev_tx);
            require(inp.requires_branch(BranchRoot(bytes32(target_branch))));
          }
        }
        for out in tx.outputs {
          require(out.state_root == StateRoot(bytes32(prev_state)));
          require(out.continues_branch(target_branch));
        }
      }
    }
  `;

  const bindings = {
    Covenant: {
      owner: PK1,
      chain: H1,
      target_branch: H2,
      asset: H3,
    },
  };

  const a1 = compileContract(src2026_1, { contract: 'Covenant', bindings });
  const a2 = compileContract(src2026_2, { contract: 'Covenant', bindings });

  assert.equal(a1.compiler.edition, '2026.1');
  assert.equal(a2.compiler.edition, '2026.2');
  assert.equal(a2.methods[0].scriptHex, a1.methods[0].scriptHex, 'bytecode must be identical (0 extra opcodes)');
  assert.equal(a2.methods[0].leaf, a1.methods[0].leaf, 'method leaf must be identical');
  assert.equal(a2.policy.root, a1.policy.root, 'BranchRoot must be byte-for-byte identical');
  verifyArtifactSource(a1);
  verifyArtifactSource(a2);
});

test('negative tests in 2026.2 reject cross-type mixing with actionable help: hints', () => {
  const cases = [
    {
      name: 'inp.txid == out.state_root',
      src: `
        pragma edition "2026.2";
        contract C {
          function f() {
            for inp in tx.inputs {
              for out in tx.outputs {
                require(inp.txid == out.state_root);
              }
            }
          }
        }
      `,
      code: /E0401/,
      help: /help:.*bytes32\(\.\.\.\)/,
    },
    {
      name: 'tx_token_balance(inp.txid)',
      src: `
        pragma edition "2026.2";
        contract C {
          function f() {
            for inp in tx.inputs {
              let (a, b) = tx_token_balance(inp.txid);
              require(a == b);
            }
          }
        }
      `,
      code: /E0405/,
      help: /help:.*TokenId\(bytes32\(\.\.\.\)\)/,
    },
    {
      name: 'cat(inp.txid, ...) without bytes32(...)',
      src: `
        pragma edition "2026.2";
        contract C {
          function f(raw: Bytes32) {
            for inp in tx.inputs {
              require(cat(inp.txid, raw) != raw);
            }
          }
        }
      `,
      code: /E0405/,
      help: /help:.*convert TxId to raw bytes with bytes32\(\.\.\.\)/,
    },
    {
      name: 'TxId(out.state_root)',
      src: `
        pragma edition "2026.2";
        contract C {
          function f() {
            for out in tx.outputs {
              require(TxId(out.state_root) == tx.id);
            }
          }
        }
      `,
      code: /E0405/,
      help: /help:.*TxId\(bytes32\(\.\.\.\)\)/,
    },
    {
      name: 'passing raw Bytes32 to a TxId helper param in 2026.2',
      src: `
        pragma edition "2026.2";
        function expect_tx(id: TxId): Bool { return id == tx.id; }
        contract C {
          function f(raw: Bytes32) {
            require(expect_tx(raw));
          }
        }
      `,
      code: /E0406/,
      help: /help:.*wrap Bytes32 with TxId\(\.\.\.\)/,
    },
    {
      name: 'state_verify with raw Bytes32 in 2026.2',
      src: `
        pragma edition "2026.2";
        contract C {
          function f(raw: Bytes32) {
            require(state_verify(raw));
          }
        }
      `,
      code: /E0405/,
      help: /help:.*wrap Bytes32 with StateRoot\(\.\.\.\)/,
    },
    {
      name: 'out.requires_branch with raw Bytes32 in 2026.2',
      src: `
        pragma edition "2026.2";
        contract C {
          function f(raw: Bytes32) {
            for out in tx.outputs {
              require(out.requires_branch(raw));
            }
          }
        }
      `,
      code: /E0412/,
      help: /help:.*wrap Bytes32 with BranchRoot\(\.\.\.\)/,
    },
    {
      name: '2026.1 still rejects mixing two distinct tagged hash types',
      src: `
        pragma edition "2026.1";
        contract C {
          function f(a: TxId, b: StateRoot) {
            require(a == b);
          }
        }
      `,
      code: /E0401/,
      help: /help:.*cannot compare TxId with StateRoot/,
    },
  ];

  for (const tc of cases) {
    let err;
    try {
      compileContract(tc.src, { contract: 'C', bindings: { C: {} } });
    } catch (e) {
      err = e;
    }
    assert.ok(err, `expected compile failure for: ${tc.name}`);
    const diag = err.diagnostics?.[0];
    assert.ok(diag, `${tc.name}: expected structured diagnostic`);
    assert.match(diag.code, tc.code, `${tc.name}: expected code ${tc.code}, got ${diag.code}`);
    assert.ok(diag.help, `${tc.name}: expected help hint on diagnostic`);
    const rendered = err.format ? err.format({ color: false }) : `help: ${diag.help}`;
    assert.match(rendered, tc.help, `${tc.name}: expected help ${tc.help}, got:\n${rendered}`);
  }
});

test('declarative state DSL with StateRoot fields and StateName.hash/verify/matches under 2026.2', () => {
  const src = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    state inline ChainState {
      prev_root: StateRoot,
      anchor_tx: TxId,
      nonce: Int,
    }

    contract StateChain<owner: PublicKey> {
      function advance(sig: Signature, prev_root: StateRoot, anchor: TxId, nonce: Int) {
        require(checksig(sig, owner));
        require(ChainState.verify(prev_root, anchor, nonce));
        require(state_verify(ChainState.hash(prev_root, anchor, nonce)));
        require(ChainState.matches(tx.outputs[0], this.coin.state_root, this.coin.txid, nonce + 1));
        require(tx.outputs[0].state_root == ChainState.hash(this.coin.state_root, this.coin.txid, nonce + 1));
      }
    }
  `;

  const art = compileContract(src, {
    contract: 'StateChain',
    bindings: { StateChain: { owner: PK1 } },
  });
  assert.equal(art.compiler.edition, '2026.2');
  verifyArtifactSource(art);

  // Passing a TxId where a StateRoot state field is expected must fail with help: hint.
  const badSrc = src.replace(
    'ChainState.verify(prev_root, anchor, nonce)',
    'ChainState.verify(anchor, anchor, nonce)',
  );
  let stateErr;
  try {
    compileContract(badSrc, { contract: 'StateChain', bindings: { StateChain: { owner: PK1 } } });
  } catch (e) {
    stateErr = e;
  }
  assert.ok(stateErr, 'expected state field mismatch error');
  assert.equal(stateErr.diagnostics[0].code, 'E0405');
  assert.match(stateErr.diagnostics[0].message, /ChainState\.prev_root expects StateRoot, got TxId/);
  assert.match(stateErr.diagnostics[0].help, /StateRoot\(bytes32\(\.\.\.\)\)/);
});

test('generated TS/Python bindings, runtime encoding, and artifact-v2.schema.json validate new tagged hash types', () => {
  const src = `
    pragma edition "2026.2";
    contract BindingsCheck<chain: ChainId, root: BranchRoot> {
      function verify(txid: TxId, st: StateRoot, sh: SigHash, br: BranchRoot) {
        require(tx.id == txid && tx.chain_id == chain);
        require(this.coin.state_root == st && sighash(0) == sh);
        require(br == root);
      }
    }
  `;
  const art = compileContract(src, {
    contract: 'BindingsCheck',
    bindings: { BindingsCheck: { chain: H1, root: H2 } },
  });

  // 1. Validate against artifact-v2.schema.json valueType regex & edition enum
  const schema = JSON.parse(readFileSync(new URL('../artifact-v2.schema.json', import.meta.url), 'utf8'));
  const valueTypeRe = new RegExp(schema.$defs.valueType.pattern);
  for (const t of ['TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'TokenId', 'ContractRootHash', 'MethodLeafHash']) {
    assert.ok(valueTypeRe.test(t), `artifact-v2.schema.json valueType must accept ${t}`);
  }
  assert.ok(schema.properties.compiler.properties.edition.enum.includes('2026.2'));
  assert.ok(schema.properties.source.oneOf[1].properties.program.properties.edition.enum.includes('2026.2'));

  // 2. Validate call-runtime encodeCallValue for all 5 new types
  for (const t of ['TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot']) {
    assert.equal(encodeCallValue(t, new Uint8Array(32)).length, 32);
    assert.throws(() => encodeCallValue(t, new Uint8Array(31)), new RegExp(`${t} length`));
  }

  // 3. Validate generated TypeScript bindings preserve nominal type names and transpile cleanly
  const tsCode = generateContractTypeScript(art);
  for (const t of ['TxId', 'StateRoot', 'SigHash', 'BranchRoot']) {
    assert.match(tsCode, new RegExp(`export type ${t} = `));
  }
  assert.match(tsCode, /txid: TxId; st: StateRoot; sh: SigHash; br: BranchRoot;/);
  const transpiled = ts.transpileModule(tsCode, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  assert.equal(transpiled.diagnostics?.length ?? 0, 0);

  // 4. Validate generated Python bindings preserve nominal type names and compile cleanly
  const pyCode = generateContractPython(art);
  for (const t of ['TxId', 'StateRoot', 'SigHash', 'BranchRoot']) {
    assert.match(pyCode, new RegExp(`^${t} = bytes$`, 'm'));
  }
  assert.match(pyCode, /txid: TxId/);
  assert.match(pyCode, /st: StateRoot/);
  assert.match(pyCode, /sh: SigHash/);
  assert.match(pyCode, /br: BranchRoot/);
  const pyCheck = spawnSync('python3', ['-c', 'import sys; compile(sys.stdin.read(), "bindings.py", "exec")'], {
    input: pyCode,
    encoding: 'utf8',
  });
  assert.equal(pyCheck.status, 0, pyCheck.stderr);
});
