import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blake3 } from '@noble/hashes/blake3';
import { bytes, commitmentHasher, concat, cs, hex, uint } from '../dist/compiler.js';
import {
  compileContract,
  computeInterfaceDigest,
  verifyArtifactSource,
} from '../dist/generic.js';
import { assertContractArtifact } from '../dist/call-runtime.js';
import { compilePackage, updateLock } from '../dist/packages.js';
import {
  STANDARD_INTERFACES,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  readStandardInterfacesSource,
} from '../dist/std.js';

const PK = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const HASH_A = '11'.repeat(32);

function independentDigest(id, kind, methods) {
  const enc = new TextEncoder();
  const lenStr = (s) => {
    const b = enc.encode(s);
    return concat(uint(BigInt(b.length), 4), b);
  };
  const sorted = [...methods].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const parts = [
    enc.encode('Lotus/v2/interface\0'),
    lenStr(id),
    Uint8Array.of(kind === 'token' ? 1 : 0),
    uint(BigInt(sorted.length), 4),
  ];
  for (const m of sorted) {
    parts.push(lenStr(m.name), uint(BigInt(m.params.length), 4));
    for (const p of m.params) parts.push(lenStr(p.type));
  }
  return hex(blake3(concat(...parts)));
}

function checkExportedInterfaceDigests(artifact, commitmentProfile) {
  const module = artifact.build.modules.find(item => item.id === 'std@0.2.0/interfaces');
  assert.ok(module, 'the build graph must include the imported interfaces module');
  const hash = commitmentHasher(commitmentProfile);
  const encode = new TextEncoder();
  const text = value => bytes(encode.encode(value));
  const declarations = [
    ['InlineStatefulTransferRules', 'lotus/interface/inline-stateful-transfer-rules/1', true],
    ['LRC20TransferRules', 'lotus/interface/lrc20-transfer-rules/1', false],
    ['RoyaltyTransferRules', 'lotus/interface/royalty-transfer-rules/1', false],
  ];
  const digests = declarations.map(([name, id, inline]) => hash('package/interface-decl', concat(
    text(id), text(name), cs(1), text('transfer'), Uint8Array.of(Number(inline)), cs(0),
  )));
  assert.deepEqual(module.exports.map(({ name, digest }) => [name, digest]),
    declarations.map(([name], index) => [name, hex(digests[index])]));
  assert.equal(module.interfaceDigest, hex(hash('package/interface', concat(
    text('std'), text('interfaces'), cs(digests.length), ...digests,
  ))));
}

test('contract without implements omits artifact.implements for backwards compatibility', () => {
  const source = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract Simple<owner: PublicKey> {
      function spend(sig: Signature) {
        require(checksig(sig, owner));
      }
    }
  `;
  const artifact = compileContract(source, { contract: 'Simple', bindings: { Simple: { owner: PK } } });
  assert.equal('implements' in artifact, false);
  assert.equal(artifact.implements, undefined);
  verifyArtifactSource(artifact);
  assertContractArtifact(artifact);
});

test('single and multiple interfaces on contract emit deterministic implements metadata with zero consensus cost', () => {
  const bareSource = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    contract Vault<owner: PublicKey, next_rules: BranchRoot> {
      function transfer() {
        for output in tx.outputs {
          if output.token_id == this.coin.token_id {
            require(output.requires_branch(this.root));
          }
        }
      }
      function spend(sig: Signature, target: BranchRoot) {
        require(checksig(sig, owner));
        require(target == next_rules);
      }
      function extra_helper_entry(sig: Signature) {
        require(checksig(sig, owner));
      }
    }
  `;

  const withIfacesSource = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    /// @interface lotus/interface/lrc20-transfer-rules/1
    interface LRC20TransferRules {
      function transfer();
    }

    /// @id lotus/interface/vault-spend/1
    interface VaultSpend {
      function spend(authorization: Signature, destination: ContractRootHash);
    }

    interface LocalUnnamed {
      function transfer();
    }

    contract Vault<owner: PublicKey, next_rules: BranchRoot> implements VaultSpend, LRC20TransferRules, LocalUnnamed {
      function transfer() {
        for output in tx.outputs {
          if output.token_id == this.coin.token_id {
            require(output.requires_branch(this.root));
          }
        }
      }
      function spend(sig: Signature, target: BranchRoot) {
        require(checksig(sig, owner));
        require(target == next_rules);
      }
      function extra_helper_entry(sig: Signature) {
        require(checksig(sig, owner));
      }
    }
  `;

  const bindings = { Vault: { owner: PK, next_rules: HASH_A } };
  const bare = compileContract(bareSource, { contract: 'Vault', bindings });
  const impl = compileContract(withIfacesSource, { contract: 'Vault', bindings });

  // Zero consensus impact: policy.root, leaves, and scriptHex are byte-for-byte identical.
  assert.equal(impl.policy.root, bare.policy.root);
  assert.deepEqual(
    impl.methods.map(m => ({ name: m.name, leaf: m.leaf, scriptHex: m.scriptHex })),
    bare.methods.map(m => ({ name: m.name, leaf: m.leaf, scriptHex: m.scriptHex })),
  );

  // Sorted deterministically by (id, digest): "" < "lotus/interface/lrc20-transfer-rules/1" < "lotus/interface/vault-spend/1"
  assert.ok(Array.isArray(impl.implements));
  assert.equal(impl.implements.length, 3);
  assert.deepEqual(
    impl.implements.map(e => ({ id: e.id, name: e.name })),
    [
      { id: '', name: 'LocalUnnamed' },
      { id: 'lotus/interface/lrc20-transfer-rules/1', name: 'LRC20TransferRules' },
      { id: 'lotus/interface/vault-spend/1', name: 'VaultSpend' },
    ],
  );

  // Check digest formula matches independent BLAKE3("Lotus/v2/interface\0" || ...) computation
  for (const entry of impl.implements) {
    const expected = independentDigest(entry.id, 'contract', entry.methods);
    assert.equal(entry.digest, expected);
    assert.equal(entry.digest, computeInterfaceDigest(entry.id, 'contract', entry.methods));
  }

  verifyArtifactSource(impl);
  assertContractArtifact(impl);
});

test('token implements interface matches leading Amount mint-delta parameter as param 0', () => {
  const bareSource = `
    pragma edition "2026.2";
    pragma optimizer "v2";
    token GovToken<issuer: PublicKey> {
      function issue(delta: Amount, sig: Signature) {
        require(delta > 0);
        require(checksig(sig, issuer));
      }
    }
  `;
  const implSource = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    /// @interface lotus/interface/mint-issuer/1
    interface MintIssuer {
      function issue(amount: Amount, signature: Signature);
    }

    token GovToken<issuer: PublicKey> implements MintIssuer {
      function issue(delta: Amount, sig: Signature) {
        require(delta > 0);
        require(checksig(sig, issuer));
      }
    }
  `;

  const bindings = { GovToken: { issuer: PK } };
  const bare = compileContract(bareSource, { contract: 'GovToken', bindings });
  const impl = compileContract(implSource, { contract: 'GovToken', bindings });

  assert.equal(impl.policy.root, bare.policy.root);
  assert.equal(impl.methods[0].scriptHex, bare.methods[0].scriptHex);
  assert.equal(impl.implements.length, 1);
  assert.equal(impl.implements[0].id, 'lotus/interface/mint-issuer/1');
  assert.equal(impl.implements[0].name, 'MintIssuer');
  assert.deepEqual(impl.implements[0].methods, [
    {
      name: 'issue',
      params: [
        { name: 'delta', type: 'Amount' },
        { name: 'sig', type: 'Signature' },
      ],
    },
  ]);

  const tokenDigest = independentDigest('lotus/interface/mint-issuer/1', 'token', impl.implements[0].methods);
  const contractDigest = independentDigest('lotus/interface/mint-issuer/1', 'contract', impl.implements[0].methods);
  assert.equal(impl.implements[0].digest, tokenDigest);
  assert.notEqual(tokenDigest, contractDigest);

  verifyArtifactSource(impl);
  assertContractArtifact(impl);
});

test('deterministic digest is invariant to method order and local param names, but sensitive to nominal types', () => {
  const d1 = computeInterfaceDigest('lotus/interface/test/1', 'contract', [
    { name: 'zeta', params: [{ name: 'a', type: 'Int' }] },
    { name: 'alpha', params: [{ name: 'x', type: 'TxId' }] },
  ]);
  const d2 = computeInterfaceDigest('lotus/interface/test/1', 'contract', [
    { name: 'alpha', params: [{ name: 'renamed_x', type: 'TxId' }] },
    { name: 'zeta', params: [{ name: 'renamed_a', type: 'Int' }] },
  ]);
  const d3 = computeInterfaceDigest('lotus/interface/test/1', 'contract', [
    { name: 'alpha', params: [{ name: 'x', type: 'BranchRoot' }] },
    { name: 'zeta', params: [{ name: 'a', type: 'Int' }] },
  ]);
  assert.equal(d1, d2);
  assert.notEqual(d1, d3);
});

test('rejects missing method (E0422), wrong arity (E0423), and nominal type mismatches (E0424)', () => {
  // Missing method
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules {
        function transfer();
        function freeze(sig: Signature);
      }
      contract C<owner: PublicKey> implements Rules {
        function transfer() { require(true); }
      }
    `, { contract: 'C', bindings: { C: { owner: PK } } }),
    (err) => err.code === 'E0422',
  );

  // Wrong arity
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules {
        function transfer(x: Int);
      }
      contract C implements Rules {
        function transfer() { require(true); }
      }
    `, { contract: 'C', bindings: { C: {} } }),
    (err) => err.code === 'E0423',
  );

  // Nominal type mismatch: TxId vs BranchRoot
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules {
        function check(h: BranchRoot);
      }
      contract C<expected: TxId> implements Rules {
        function check(h: TxId) { require(h == expected); }
      }
    `, { contract: 'C', bindings: { C: { expected: HASH_A } } }),
    (err) => err.code === 'E0424',
  );

  // Nominal type mismatch: Bytes(32) vs BranchRoot
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules {
        function check(h: BranchRoot);
      }
      contract C<expected: Bytes(32)> implements Rules {
        function check(h: Bytes(32)) { require(h == expected); }
      }
    `, { contract: 'C', bindings: { C: { expected: HASH_A } } }),
    (err) => err.code === 'E0424',
  );

  // Nominal type mismatch: Int vs Amount
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules {
        function pay(amt: Amount);
      }
      contract C implements Rules {
        function pay(amt: Int) { require(amt > 0); }
      }
    `, { contract: 'C', bindings: { C: {} } }),
    (err) => err.code === 'E0424',
  );
});

test('rejects unresolved interface (E0306), non-interface target (E0306), and duplicates (E0210/E0211)', () => {
  // Unresolved interface
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      contract C implements DoesNotExist {
        function transfer() { require(true); }
      }
    `, { contract: 'C', bindings: { C: {} } }),
    (err) => err.code === 'E0306',
  );

  // Non-interface target (contract)
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      contract Other {
        function transfer() { require(true); }
      }
      contract C implements Other {
        function transfer() { require(true); }
      }
    `, { contract: 'C', bindings: { C: {}, Other: {} } }),
    (err) => err.code === 'E0306' && /not an interface/.test(err.message),
  );

  // Duplicate interface in implements clause
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules {
        function transfer();
      }
      contract C implements Rules, Rules {
        function transfer() { require(true); }
      }
    `, { contract: 'C', bindings: { C: {} } }),
    (err) => err.code === 'E0211',
  );

  // Duplicate interface declaration
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface Rules { function transfer(); }
      interface Rules { function transfer(); }
      contract C implements Rules {
        function transfer() { require(true); }
      }
    `, { contract: 'C', bindings: { C: {} } }),
    (err) => err.code === 'E0210',
  );
});

test('state inline stateBindings generation and rejection when missing or mismatched', () => {
  const validSource = `
    pragma edition "2026.2";
    pragma optimizer "v2";

    /// @interface lotus/interface/inline-stateful-transfer-rules/1
    interface InlineStatefulTransferRules {
      function transfer(state inline);
    }

    state inline TokenState {
      weight: Int,
      unlock_height: Int,
    }

    contract StatefulRules implements InlineStatefulTransferRules {
      function transfer(weight: Int, unlock_height: Int) {
        require(weight > 0);
        require(unlock_height >= 0);
        require(TokenState.verify(weight, unlock_height));
        for output in tx.outputs {
          if output.token_id == this.coin.token_id {
            require(output.requires_branch(this.root));
            require(!output.exclusive_branch(this.root));
            require(TokenState.matches(output, weight, unlock_height));
          }
        }
      }
    }
  `;

  const artifact = compileContract(validSource, { contract: 'StatefulRules', bindings: { StatefulRules: {} } });
  assert.equal(artifact.implements.length, 1);
  const entry = artifact.implements[0];
  assert.equal(entry.id, 'lotus/interface/inline-stateful-transfer-rules/1');
  assert.equal(entry.name, 'InlineStatefulTransferRules');
  assert.deepEqual(entry.methods, [
    {
      name: 'transfer',
      params: [
        { name: 'weight', type: 'Int' },
        { name: 'unlock_height', type: 'Int' },
      ],
    },
  ]);
  assert.deepEqual(entry.stateBindings, {
    transfer: [
      { param: 'weight', state: 'TokenState', field: 'weight', fieldIndex: 0, type: 'Int' },
      { param: 'unlock_height', state: 'TokenState', field: 'unlock_height', fieldIndex: 1, type: 'Int' },
    ],
  });
  verifyArtifactSource(artifact);
  assertContractArtifact(artifact);

  // Tampering with stateBindings must be rejected by verifyArtifactSource & assertContractArtifact
  const tampered = structuredClone(artifact);
  tampered.implements[0].stateBindings.transfer[0].fieldIndex = 99;
  assert.throws(() => verifyArtifactSource(tampered), /artifact does not match its source: implements/);
  assert.throws(() => assertContractArtifact(tampered), /artifact does not match its source: implements/);

  // Reject when no state inline is declared (state separate is insufficient)
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface InlineStatefulTransferRules {
        function transfer(state inline);
      }
      state separate TokenState {
        unlock_height: Int,
      }
      contract BadRules implements InlineStatefulTransferRules {
        function transfer(unlock_height: Int) {
          require(TokenState.verify(unlock_height));
        }
      }
    `, { contract: 'BadRules', bindings: { BadRules: {} } }),
    (err) => err.code === 'E0425',
  );

  // Reject when state inline is declared but not verified via S.verify(...)
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface InlineStatefulTransferRules {
        function transfer(state inline);
      }
      state inline TokenState {
        unlock_height: Int,
      }
      contract BadRules implements InlineStatefulTransferRules {
        function transfer(unlock_height: Int) {
          require(unlock_height >= 0);
        }
      }
    `, { contract: 'BadRules', bindings: { BadRules: {} } }),
    (err) => err.code === 'E0425',
  );

  // Reject when parameter type mismatches state inline field nominal type (Amount vs Int)
  assert.throws(
    () => compileContract(`
      pragma edition "2026.2";
      interface InlineStatefulTransferRules {
        function transfer(state inline);
      }
      state inline TokenState {
        unlock_height: Int,
      }
      contract BadRules implements InlineStatefulTransferRules {
        function transfer(unlock_height: Amount) {
          require(TokenState.verify(unlock_height));
        }
      }
    `, { contract: 'BadRules', bindings: { BadRules: {} } }),
    (err) => err.code === 'E0425',
  );
});

test('all 3 canonical std/interfaces import via std@0.2.0 package and produce canonical IDs and digests', async () => {
  assert.equal(STANDARD_INTERFACES.length, 3);
  assert.match(readStandardInterfacesSource(), /lotus\/interface\/lrc20-transfer-rules\/1/);
  assert.match(readStandardInterfacesSource(), /lotus\/interface\/inline-stateful-transfer-rules\/1/);
  assert.match(readStandardInterfacesSource(), /lotus\/interface\/royalty-transfer-rules\/1/);

  const dir = mkdtempSync(join(tmpdir(), 'lotus-std-interfaces-test-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'lotus.toml'),
      [
        '[package]',
        'name = "iface_app"',
        'version = "0.1.0"',
        'kind = "contract"',
        'source = "src"',
        'entry = "main"',
        'edition = "2026.2"',
        'optimizer = "v2"',
        'modules = ["main"]',
        '',
        '[dependencies]',
        'std = "std@0.2.0"',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'main.lotus'),
      [
        'pragma edition "2026.2";',
        'pragma optimizer "v2";',
        '',
        'import std::interfaces::{LRC20TransferRules, InlineStatefulTransferRules};',
        'import std::interfaces as ifaces;',
        '',
        'state inline LockState {',
        '    unlock_height: Int,',
        '}',
        '',
        'contract MyStandardRules implements LRC20TransferRules {',
        '    function transfer() {',
        '        for output in tx.outputs {',
        '            if output.token_id == this.coin.token_id {',
        '                require(output.requires_branch(this.root));',
        '                require(!output.exclusive_branch(this.root));',
        '            }',
        '        }',
        '    }',
        '}',
        '',
        'contract MyStatefulRules implements InlineStatefulTransferRules {',
        '    function transfer(unlock_height: Int) {',
        '        require(unlock_height >= 0);',
        '        require(LockState.verify(unlock_height));',
        '        for output in tx.outputs {',
        '            if output.token_id == this.coin.token_id {',
        '                require(output.requires_branch(this.root));',
        '                require(!output.exclusive_branch(this.root));',
        '                require(LockState.matches(output, unlock_height));',
        '            }',
        '        }',
        '    }',
        '}',
        '',
        'contract MyRoyaltyRules<creator: BranchRoot, min_royalty: Amount> implements ifaces::RoyaltyTransferRules {',
        '    function transfer() {',
        '        paid = 0;',
        '        for output in tx.outputs {',
        '            if output.token_id == this.coin.token_id {',
        '                require(output.requires_branch(this.root));',
        '                require(!output.exclusive_branch(this.root));',
        '            }',
        '            if output.exclusive_branch(creator) && output.value >= min_royalty {',
        '                paid += 1;',
        '            }',
        '        }',
        '        require(paid >= 1);',
        '    }',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );

    updateLock(dir);

    const stdRes = await compilePackage(dir, {
      contract: 'MyStandardRules',
      bindings: { MyStandardRules: {} },
    });
    assert.equal(stdRes.artifact.implements.length, 1);
    assert.equal(stdRes.artifact.implements[0].id, 'lotus/interface/lrc20-transfer-rules/1');
    assert.equal(stdRes.artifact.implements[0].name, 'LRC20TransferRules');
    verifyArtifactSource(stdRes.artifact);
    assertContractArtifact(stdRes.artifact);
    checkExportedInterfaceDigests(stdRes.artifact, 'commissioned');

    const statefulRes = await compilePackage(dir, {
      contract: 'MyStatefulRules',
      bindings: { MyStatefulRules: {} },
    });
    assert.equal(statefulRes.artifact.implements.length, 1);
    assert.equal(statefulRes.artifact.implements[0].id, 'lotus/interface/inline-stateful-transfer-rules/1');
    assert.equal(statefulRes.artifact.implements[0].name, 'InlineStatefulTransferRules');
    assert.deepEqual(statefulRes.artifact.implements[0].stateBindings, {
      transfer: [
        { param: 'unlock_height', state: 'LockState', field: 'unlock_height', fieldIndex: 0, type: 'Int' },
      ],
    });
    verifyArtifactSource(statefulRes.artifact);
    assertContractArtifact(statefulRes.artifact);

    const royaltyRes = await compilePackage(dir, {
      contract: 'MyRoyaltyRules',
      bindings: { MyRoyaltyRules: { creator: HASH_A, min_royalty: 1000n } },
    });
    assert.equal(royaltyRes.artifact.implements.length, 1);
    assert.equal(royaltyRes.artifact.implements[0].id, 'lotus/interface/royalty-transfer-rules/1');
    assert.equal(royaltyRes.artifact.implements[0].name, 'RoyaltyTransferRules');
    verifyArtifactSource(royaltyRes.artifact);
    assertContractArtifact(royaltyRes.artifact);

    updateLock(dir, { commitmentProfile: 'reset' });
    const { artifact: resetArtifact } = await compilePackage(dir, {
      contract: 'MyStandardRules',
      bindings: { MyStandardRules: {} },
      commitmentProfile: 'reset',
    });
    assert.deepEqual(resetArtifact.implements, stdRes.artifact.implements);
    checkExportedInterfaceDigests(resetArtifact, 'reset');
    assertContractArtifact(resetArtifact);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('concrete interface with explicit params also extracts stateBindings and enforces package visibility', async () => {
  const concreteSource = `
    pragma edition "2026.3";
    pragma optimizer "v2";

    /// @interface lotus/interface/custom-locked-transfer/1
    interface CustomLockedTransfer {
      function transfer(unlock_height: Int, sig: Signature);
    }

    state inline TokenState {
      unlock_height: Int,
    }

    contract LockedToken<owner: PublicKey> implements CustomLockedTransfer {
      function transfer(unlock_height: Int, sig: Signature) {
        require(checksig(sig, owner));
        require(TokenState.verify(unlock_height));
        require(check_lock(1, unlock_height));
        for output in tx.outputs {
          if output.token_id == this.coin.token_id {
            require(output.requires_branch(this.root));
            require(TokenState.matches(output, unlock_height));
          }
        }
      }
    }
  `;
  const artifact = compileContract(concreteSource, {
    contract: 'LockedToken',
    bindings: { LockedToken: { owner: PK } },
  });
  assert.equal(artifact.implements.length, 1);
  assert.deepEqual(artifact.implements[0].stateBindings, {
    transfer: [
      { param: 'unlock_height', state: 'TokenState', field: 'unlock_height', fieldIndex: 0, type: 'Int' },
    ],
  });
  verifyArtifactSource(artifact);
  assertContractArtifact(artifact);

  // Private interface in another module cannot be imported
  const dir = mkdtempSync(join(tmpdir(), 'lotus-iface-vis-test-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'lotus.toml'),
      [
        '[package]',
        'name = "vis_test"',
        'version = "0.1.0"',
        'kind = "contract"',
        'source = "src"',
        'entry = "main"',
        'edition = "2026.2"',
        'optimizer = "v2"',
        'modules = ["main", "priv"]',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'priv.lotus'),
      `pragma edition "2026.2";\npragma optimizer "v2";\ninterface SecretIface { function transfer(); }\n`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'main.lotus'),
      `pragma edition "2026.2";\npragma optimizer "v2";\nimport package::priv::{SecretIface};\ncontract C implements SecretIface { function transfer() { require(true); } }\n`,
      'utf8',
    );
    updateLock(dir);
    await assert.rejects(
      () => compilePackage(dir, { contract: 'C', bindings: { C: {} } }),
      /private to module/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

