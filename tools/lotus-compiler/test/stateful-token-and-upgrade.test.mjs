import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';
import { assertContractArtifact } from '../dist/call-runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GALLERY_DIR = path.resolve(__dirname, '../examples/gallery');

const ISSUER_PK = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const HOLDER_PK = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const GOV_PK = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';

test('stateful-token-merge.lotus compiles wallet, rules (transfer/split/merge), and mint tree', () => {
  const src = readFileSync(path.join(GALLERY_DIR, 'stateful-token-merge.lotus'), 'utf8');

  const wallet = compileContract(src, {
    contract: 'StatefulTokenWallet',
    bindings: { StatefulTokenWallet: { owner: HOLDER_PK } },
  });
  assert.equal(wallet.compiler.edition, '2026.2');
  assertContractArtifact(wallet);
  verifyArtifactSource(wallet);

  const rules = compileContract(src, {
    contract: 'StatefulTokenRules',
    bindings: {},
  });
  assert.equal(rules.compiler.edition, '2026.2');
  assertContractArtifact(rules);
  verifyArtifactSource(rules);
  assert.deepEqual(
    rules.methods.map((m) => m.name).sort(),
    ['merge', 'split', 'transfer'],
  );

  const mergeMethod = rules.methods.find((m) => m.name === 'merge');
  assert.ok(mergeMethod, 'merge method must exist');
  assert.deepEqual(
    mergeMethod.args.map((p) => p.name),
    ['weight_a', 'lock_a', 'weight_b', 'lock_b'],
  );

  const mint = compileContract(src, {
    contract: 'StatefulToken',
    bindings: { StatefulToken: { issuer: ISSUER_PK } },
  });
  assert.equal(mint.compiler.edition, '2026.2');
  assertContractArtifact(mint);
  verifyArtifactSource(mint);
  assert.deepEqual(
    mint.methods.map((m) => m.name),
    ['issue'],
  );
});

test('upgradable-token-rules.lotus compiles wallet, in-place upgradable rules, and mint tree', () => {
  const src = readFileSync(path.join(GALLERY_DIR, 'upgradable-token-rules.lotus'), 'utf8');

  const wallet = compileContract(src, {
    contract: 'UpgradableTokenWallet',
    bindings: { UpgradableTokenWallet: { owner: HOLDER_PK } },
  });
  assert.equal(wallet.compiler.edition, '2026.2');
  assertContractArtifact(wallet);
  verifyArtifactSource(wallet);

  const rules = compileContract(src, {
    contract: 'UpgradableRules',
    bindings: { UpgradableRules: { governance: GOV_PK } },
  });
  assert.equal(rules.compiler.edition, '2026.2');
  assertContractArtifact(rules);
  verifyArtifactSource(rules);
  assert.deepEqual(
    rules.methods.map((m) => m.name).sort(),
    ['transfer', 'upgrade_contract'],
  );

  const upgradeMethod = rules.methods.find((m) => m.name === 'upgrade_contract');
  assert.ok(upgradeMethod, 'upgrade_contract method must exist');
  assert.deepEqual(
    upgradeMethod.args.map((p) => p.name),
    ['new_rules', 'upgrade_version', 'gov_sig'],
  );

  const mint = compileContract(src, {
    contract: 'UpgradableToken',
    bindings: {
      UpgradableToken: {
        issuer: ISSUER_PK,
        initial_rules: rules.methods[0].root,
      },
    },
  });
  assert.equal(mint.compiler.edition, '2026.2');
  assertContractArtifact(mint);
  verifyArtifactSource(mint);
  assert.deepEqual(
    mint.methods.map((m) => m.name),
    ['issue'],
  );
});
