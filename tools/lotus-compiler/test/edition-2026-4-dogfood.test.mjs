import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';
import { hex } from '../dist/compiler.js';
import {
  MockChain,
  TestWallet,
  assetOutputToVmOutput,
  computeBudgetReport,
  expectReject,
  expectSuccess,
  formatBudgetReport,
} from '../dist/testing.js';
import {
  EMPTY_SMT_ROOT,
  buildSmtProof,
  decodePackedStruct,
  decodeTransaction,
  encodePackedStruct,
  encodeSmallMap,
  reconstructMerkleMap,
  recoverOutputState,
  smtKeyHash,
  smtLeafHash,
  stateHash,
} from '../dist/vm.js';

const SMALLMAP_PATH = fileURLToPath(
  new URL('../examples/gallery/user-registry-smallmap.lotus', import.meta.url),
);
const MERKLEMAP_PATH = fileURLToPath(
  new URL('../examples/gallery/user-registry-merklemap.lotus', import.meta.url),
);

const UNCOMPRESSED_SMT_PROOF_BYTES = 256 * 32; // 8,192 B for uncompressed 256-level MERKLEROOT_INDEXED

function witnessArgumentBytes(wire, inputIndex = 0, witnessIndex = 0) {
  const tx = decodeTransaction(wire);
  const w = tx.inputs[inputIndex].witnesses[witnessIndex];
  const argBytes = w.arguments.reduce((acc, a) => acc + a.length, 0);
  const proofBytes = w.siblings.length * 32;
  return {
    scriptBytes: w.script.length,
    mastProofBytes: proofBytes,
    argBytes,
    totalWitnessPayloadBytes: w.script.length + proofBytes + argBytes,
    txWireBytes: wire.length,
  };
}

test('1. SmallMap<PublicKey, User, 16> UserRegistry: full multi-step MockChain lifecycle, loops, state recovery & budgets', (t) => {
  const chain = new MockChain({ height: 1000 });
  const admin = TestWallet.fromSeed('smallmap-registry-admin');
  const alice = TestWallet.fromSeed('user-alice');
  const bob = TestWallet.fromSeed('user-bob');
  const carol = TestWallet.fromSeed('user-carol');
  const dave = TestWallet.fromSeed('user-dave');
  const deposit = 10_000n;

  chain.fund(admin, 5_000_000n);
  chain.fund(bob, 1_000_000n);

  const src = readFileSync(SMALLMAP_PATH, 'utf8');
  const artifact = compileContract(
    src,
    {
      contract: 'SmallMapUserRegistry',
      bindings: {
        SmallMapUserRegistry: {
          admin_pk: admin.publicKeyHex,
          deposit,
        },
      },
    },
    'user-registry-smallmap.lotus',
  );
  verifyArtifactSource(artifact);
  assert.equal(artifact.compiler.edition, '2026.4');
  assert.deepEqual(artifact.types?.Role, {
    kind: 'enum',
    variants: ['Member', 'Moderator', 'Admin'],
  });
  assert.equal(artifact.types?.User?.kind, 'struct');
  assert.equal(artifact.types?.['SmallMap<PublicKey, User, 16>']?.kind, 'small_map');

  const budget = computeBudgetReport(artifact);
  assert.equal(budget.allWithinLimits, true);
  assert.equal(budget.methods.length, 4);
  const reportText = formatBudgetReport(artifact);
  assert.match(reportText, /Budget Report: SmallMapUserRegistry/);

  const encodeMap = (entries) =>
    encodeSmallMap('SmallMap<PublicKey, User, 16>', entries, artifact.types);
  const stateOutput = (mapBytes) => ({
    flags: 4,
    value: deposit,
    stateRoot: hex(stateHash([mapBytes])),
    branches: [artifact.policy.root],
    paths: [[0]],
  });

  // Seed initial empty registry UTXO
  const map0 = encodeMap([]);
  let regUtxo = chain.fund(stateOutput(map0));
  const metrics = [];

  const aliceUser = { name: 'Alice 🌸', age: 30n, active: true, role: 'Admin' };
  const bobUser = { name: 'Bob', age: 25n, active: true, role: 'Moderator' };
  const carolUser = { name: 'Carol', age: 40n, active: false, role: 'Admin' };
  const daveUser = { name: 'Dave', age: 35n, active: true, role: 'Admin' };

  // Step 1: Register Alice (active Admin)
  const map1 = encodeMap([{ key: alice.publicKey, value: aliceUser }]);
  const fee1 = chain.utxosOf(admin)[0];
  const regAlice = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: map0,
        user_pk: alice.publicKey,
        user: aliceUser,
      },
      outputs: [stateOutput(map1)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap register Alice',
  );
  metrics.push({ op: 'register (0->1)', ...witnessArgumentBytes(regAlice.wire), cu: regAlice.totalCostCu });

  const rec1 = recoverOutputState(
    artifact,
    regAlice.wire,
    chain.chainId,
    [assetOutputToVmOutput(regUtxo.output), assetOutputToVmOutput(fee1.output)],
    0,
  );
  assert.equal(rec1.kind, 'recovered');
  assert.equal(rec1.stateName, 'RegistryState');
  assert.equal(rec1.fields.users.kind, 'small_map');
  assert.equal(rec1.fields.users.entries.length, 1);
  assert.equal(rec1.fields.users.entries[0].value.name.text, 'Alice 🌸');
  assert.equal(rec1.fields.users.entries[0].value.name.validUtf8, true);
  assert.equal(rec1.fields.users.entries[0].value.age, 30n);
  assert.equal(rec1.fields.users.entries[0].value.active, true);
  assert.equal(rec1.fields.users.entries[0].value.role.variant, 'Admin');
  regUtxo = regAlice.createdUtxos[0];

  // Negative: duplicate register for Alice must fail
  expectReject(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: map1,
        user_pk: alice.publicKey,
        user: aliceUser,
      },
      outputs: [stateOutput(map1)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    /SmallMapUserRegistry\.register/,
    'duplicate register rejected',
  );

  // Negative: non-admin signer (Bob) must fail with sourceMap
  const wrongSignerRej = expectReject(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: map1,
        user_pk: bob.publicKey,
        user: bobUser,
      },
      outputs: [stateOutput(encodeMap([
        { key: alice.publicKey, value: aliceUser },
        { key: bob.publicKey, value: bobUser },
      ]))],
      payer: bob,
      signers: { admin_sig: bob },
    }),
    /SmallMapUserRegistry\.register/,
    'non-admin signer rejected',
  );
  assert.equal(wrongSignerRej.sourceLocation?.contract, 'SmallMapUserRegistry');
  assert.equal(wrongSignerRej.sourceLocation?.method, 'register');

  // Step 2-4: Register Bob (active Moderator), Carol (inactive Admin), Dave (active Admin)
  const map2 = encodeMap([
    { key: alice.publicKey, value: aliceUser },
    { key: bob.publicKey, value: bobUser },
  ]);
  const regBob = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: { admin_sig: null, users: map1, user_pk: bob.publicKey, user: bobUser },
      outputs: [stateOutput(map2)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap register Bob',
  );
  regUtxo = regBob.createdUtxos[0];

  const map3 = encodeMap([
    { key: alice.publicKey, value: aliceUser },
    { key: bob.publicKey, value: bobUser },
    { key: carol.publicKey, value: carolUser },
  ]);
  const regCarol = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: { admin_sig: null, users: map2, user_pk: carol.publicKey, user: carolUser },
      outputs: [stateOutput(map3)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap register Carol',
  );
  regUtxo = regCarol.createdUtxos[0];

  const map4 = encodeMap([
    { key: alice.publicKey, value: aliceUser },
    { key: bob.publicKey, value: bobUser },
    { key: carol.publicKey, value: carolUser },
    { key: dave.publicKey, value: daveUser },
  ]);
  const regDave = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: { admin_sig: null, users: map3, user_pk: dave.publicKey, user: daveUser },
      outputs: [stateOutput(map4)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap register Dave',
  );
  metrics.push({ op: 'register (3->4)', ...witnessArgumentBytes(regDave.wire), cu: regDave.totalCostCu });
  regUtxo = regDave.createdUtxos[0];

  // Step 5: increment_age on Alice (exercises `User { ..u, age: u.age + 1 }`)
  const aliceUpdated = { ...aliceUser, age: 31n };
  const map5 = encodeMap([
    { key: alice.publicKey, value: aliceUpdated },
    { key: bob.publicKey, value: bobUser },
    { key: carol.publicKey, value: carolUser },
    { key: dave.publicKey, value: daveUser },
  ]);
  const fee5 = chain.utxosOf(admin)[0];
  const incRes = expectSuccess(
    chain.call({
      artifact,
      method: 'increment_age',
      utxo: regUtxo,
      args: { admin_sig: null, users: map4, user_pk: alice.publicKey },
      outputs: [stateOutput(map5)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap increment_age Alice',
  );
  metrics.push({ op: 'increment_age (4)', ...witnessArgumentBytes(incRes.wire), cu: incRes.totalCostCu });

  const rec5 = recoverOutputState(
    artifact,
    incRes.wire,
    chain.chainId,
    [assetOutputToVmOutput(regUtxo.output), assetOutputToVmOutput(fee5.output)],
    0,
  );
  assert.equal(rec5.kind, 'recovered');
  const recoveredAlice = rec5.fields.users.entries.find((e) => hex(e.key) === alice.publicKeyHex);
  assert.ok(recoveredAlice, 'Alice present in recovered SmallMap');
  assert.equal(recoveredAlice.value.age, 31n);
  assert.equal(recoveredAlice.value.name.text, 'Alice 🌸');
  assert.equal(recoveredAlice.value.active, true);
  assert.equal(recoveredAlice.value.role.variant, 'Admin');
  regUtxo = incRes.createdUtxos[0];

  // Step 6: audit_admins (exercises both `for k in users.keys()` and `for (k, v) in users`)
  // 4 total users, 2 active admins (Alice + Dave; Carol is inactive Admin, Bob is active Moderator)
  const auditRes = expectSuccess(
    chain.call({
      artifact,
      method: 'audit_admins',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: map5,
        expected_total: 4n,
        expected_active_admins: 2n,
      },
      outputs: [stateOutput(map5)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap audit_admins (4 total, 2 active admins)',
  );
  metrics.push({ op: 'audit_admins (4)', ...witnessArgumentBytes(auditRes.wire), cu: auditRes.totalCostCu });
  regUtxo = auditRes.createdUtxos[0];

  // Negative: audit_admins with wrong active admin count rejects
  expectReject(
    chain.call({
      artifact,
      method: 'audit_admins',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: map5,
        expected_total: 4n,
        expected_active_admins: 3n,
      },
      outputs: [stateOutput(map5)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    /SmallMapUserRegistry\.audit_admins/,
    'wrong active admin count rejected',
  );

  // Step 7: remove Carol (exercises `users.delete`)
  const map6 = encodeMap([
    { key: alice.publicKey, value: aliceUpdated },
    { key: bob.publicKey, value: bobUser },
    { key: dave.publicKey, value: daveUser },
  ]);
  const fee7 = chain.utxosOf(admin)[0];
  const delRes = expectSuccess(
    chain.call({
      artifact,
      method: 'remove',
      utxo: regUtxo,
      args: { admin_sig: null, users: map5, user_pk: carol.publicKey },
      outputs: [stateOutput(map6)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'SmallMap remove Carol',
  );
  metrics.push({ op: 'remove (4->3)', ...witnessArgumentBytes(delRes.wire), cu: delRes.totalCostCu });

  const rec7 = recoverOutputState(
    artifact,
    delRes.wire,
    chain.chainId,
    [assetOutputToVmOutput(regUtxo.output), assetOutputToVmOutput(fee7.output)],
    0,
  );
  assert.equal(rec7.kind, 'recovered');
  assert.equal(rec7.fields.users.entries.length, 3);
  assert.equal(
    rec7.fields.users.entries.some((e) => hex(e.key) === carol.publicKeyHex),
    false,
  );
  regUtxo = delRes.createdUtxos[0];

  // Negative: removing absent key Carol again rejects
  expectReject(
    chain.call({
      artifact,
      method: 'remove',
      utxo: regUtxo,
      args: { admin_sig: null, users: map6, user_pk: carol.publicKey },
      outputs: [stateOutput(map6)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    /SmallMapUserRegistry\.remove/,
    'remove absent user rejected',
  );

  t.diagnostic(`SmallMapUserRegistry budgets:\n${reportText}`);
  for (const m of metrics) {
    t.diagnostic(
      `  ${m.op}: script=${m.scriptBytes}B arg=${m.argBytes}B witnessPayload=${m.totalWitnessPayloadBytes}B txWire=${m.txWireBytes}B chargedCu=${m.cu}`,
    );
  }
});

test('2. MerkleMap<PublicKey, User> UserRegistry: insert, update, verify, delete via MockChain + SMT_ROOT compression benchmarks', (t) => {
  const chain = new MockChain({ height: 2000 });
  const admin = TestWallet.fromSeed('merklemap-registry-admin');
  const alice = TestWallet.fromSeed('merkle-alice');
  const bob = TestWallet.fromSeed('merkle-bob');
  const carol = TestWallet.fromSeed('merkle-carol');
  const deposit = 10_000n;

  chain.fund(admin, 5_000_000n);

  const src = readFileSync(MERKLEMAP_PATH, 'utf8');
  const artifact = compileContract(
    src,
    {
      contract: 'MerkleMapUserRegistry',
      bindings: {
        MerkleMapUserRegistry: {
          admin_pk: admin.publicKeyHex,
          deposit,
        },
      },
    },
    'user-registry-merklemap.lotus',
  );
  verifyArtifactSource(artifact);
  assert.equal(artifact.compiler.edition, '2026.4');
  assert.deepEqual(artifact.types?.['MerkleMap<PublicKey, User>'], {
    kind: 'merkle_map',
    keyType: 'PublicKey',
    valueType: 'User',
  });

  const budget = computeBudgetReport(artifact);
  assert.equal(budget.allWithinLimits, true);
  assert.equal(budget.methods.length, 4);
  const reportText = formatBudgetReport(artifact);
  assert.match(reportText, /Budget Report: MerkleMapUserRegistry/);

  const packUser = (u) => encodePackedStruct('User', u, artifact.types);
  const stateOutput = (rootBytes) => ({
    flags: 4,
    value: deposit,
    stateRoot: hex(stateHash([rootBytes])),
    branches: [artifact.policy.root],
    paths: [[0]],
  });

  // Off-chain MerkleMap tracker
  const entries = new Map(); // pkHex -> { key: Uint8Array, value: Uint8Array }
  const currentTree = () => reconstructMerkleMap([...entries.values()]);

  // Seed empty MerkleMap UTXO
  let regUtxo = chain.fund(stateOutput(EMPTY_SMT_ROOT));
  const metrics = [];

  const aliceUser = { name: 'Alice 🌸', age: 30n, active: true, role: 'Admin' };
  const bobUser = { name: 'Bob', age: 25n, active: true, role: 'Member' };
  const carolUser = { name: 'Carol', age: 40n, active: true, role: 'Admin' };

  // Step 1: register Alice into empty MerkleMap
  const tree0 = currentTree();
  assert.equal(tree0.rootHex, hex(EMPTY_SMT_ROOT));
  const proofAliceAbsent = tree0.getProof(alice.publicKey);
  // Cross-check parity with standalone buildSmtProof
  const directProof0 = buildSmtProof([], smtKeyHash(alice.publicKey));
  assert.equal(hex(proofAliceAbsent.mask), hex(directProof0.mask));
  assert.equal(hex(proofAliceAbsent.siblings), hex(directProof0.siblings));

  entries.set(alice.publicKeyHex, { key: alice.publicKey, value: packUser(aliceUser) });
  const tree1 = currentTree();
  const fee1 = chain.utxosOf(admin)[0];
  const regAlice = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree0.root,
        user_pk: alice.publicKey,
        user: aliceUser,
        mask: proofAliceAbsent.mask,
        siblings: proofAliceAbsent.siblings,
      },
      outputs: [stateOutput(tree1.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'MerkleMap register Alice',
  );
  metrics.push({
    op: 'register (0->1)',
    smtProofBytes: proofAliceAbsent.mask.length + proofAliceAbsent.siblings.length,
    ...witnessArgumentBytes(regAlice.wire),
    cu: regAlice.totalCostCu,
  });

  const rec1 = recoverOutputState(
    artifact,
    regAlice.wire,
    chain.chainId,
    [assetOutputToVmOutput(regUtxo.output), assetOutputToVmOutput(fee1.output)],
    0,
  );
  assert.equal(rec1.kind, 'recovered');
  assert.equal(rec1.stateName, 'MerkleRegistryState');
  assert.equal(rec1.fields.users.kind, 'merkle_map');
  assert.equal(rec1.fields.users.rootHex, tree1.rootHex);
  // Verify off-chain reconstruction matches recovered on-chain root
  const verified1 = reconstructMerkleMap([...entries.values()], rec1.fields.users.root);
  assert.equal(verified1.rootHex, tree1.rootHex);
  regUtxo = regAlice.createdUtxos[0];

  // Step 2: register Bob (Member)
  const proofBobAbsent = tree1.getProof(bob.publicKey);
  entries.set(bob.publicKeyHex, { key: bob.publicKey, value: packUser(bobUser) });
  const tree2 = currentTree();
  const regBob = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree1.root,
        user_pk: bob.publicKey,
        user: bobUser,
        mask: proofBobAbsent.mask,
        siblings: proofBobAbsent.siblings,
      },
      outputs: [stateOutput(tree2.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'MerkleMap register Bob',
  );
  regUtxo = regBob.createdUtxos[0];

  // Step 3: register Carol (Admin)
  const proofCarolAbsent = tree2.getProof(carol.publicKey);
  entries.set(carol.publicKeyHex, { key: carol.publicKey, value: packUser(carolUser) });
  const tree3 = currentTree();
  const regCarol = expectSuccess(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree2.root,
        user_pk: carol.publicKey,
        user: carolUser,
        mask: proofCarolAbsent.mask,
        siblings: proofCarolAbsent.siblings,
      },
      outputs: [stateOutput(tree3.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'MerkleMap register Carol',
  );
  metrics.push({
    op: 'register (2->3)',
    smtProofBytes: proofCarolAbsent.mask.length + proofCarolAbsent.siblings.length,
    ...witnessArgumentBytes(regCarol.wire),
    cu: regCarol.totalCostCu,
  });
  regUtxo = regCarol.createdUtxos[0];

  // Negative: duplicate register for Alice must fail
  const proofAlicePresent3 = tree3.getProof(alice.publicKey);
  expectReject(
    chain.call({
      artifact,
      method: 'register',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree3.root,
        user_pk: alice.publicKey,
        user: aliceUser,
        mask: proofAlicePresent3.mask,
        siblings: proofAlicePresent3.siblings,
      },
      outputs: [stateOutput(tree3.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    /MerkleMapUserRegistry\.register/,
    'duplicate MerkleMap insert rejected',
  );

  // Negative: verify_admin for Bob (Member) must fail
  const proofBobPresent3 = tree3.getProof(bob.publicKey);
  expectReject(
    chain.call({
      artifact,
      method: 'verify_admin',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree3.root,
        user_pk: bob.publicKey,
        user: bobUser,
        mask: proofBobPresent3.mask,
        siblings: proofBobPresent3.siblings,
      },
      outputs: [stateOutput(tree3.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    /MerkleMapUserRegistry\.verify_admin/,
    'non-admin verify_admin rejected',
  );

  // Step 4: increment_age on Alice (exercises `User { ..old_user, age: old_user.age + 1 }` + `users.update`)
  const aliceUpdated = { ...aliceUser, age: 31n };
  entries.set(alice.publicKeyHex, { key: alice.publicKey, value: packUser(aliceUpdated) });
  const tree4 = currentTree();
  const fee4 = chain.utxosOf(admin)[0];
  const updRes = expectSuccess(
    chain.call({
      artifact,
      method: 'increment_age',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree3.root,
        user_pk: alice.publicKey,
        old_user: aliceUser,
        mask: proofAlicePresent3.mask,
        siblings: proofAlicePresent3.siblings,
      },
      outputs: [stateOutput(tree4.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'MerkleMap increment_age Alice',
  );
  metrics.push({
    op: 'increment_age (3)',
    smtProofBytes: proofAlicePresent3.mask.length + proofAlicePresent3.siblings.length,
    ...witnessArgumentBytes(updRes.wire),
    cu: updRes.totalCostCu,
  });

  const rec4 = recoverOutputState(
    artifact,
    updRes.wire,
    chain.chainId,
    [assetOutputToVmOutput(regUtxo.output), assetOutputToVmOutput(fee4.output)],
    0,
  );
  assert.equal(rec4.kind, 'recovered');
  assert.equal(rec4.fields.users.rootHex, tree4.rootHex);
  const verified4 = reconstructMerkleMap([...entries.values()], rec4.fields.users.root);
  const aliceEntry4 = verified4.entries.find((e) => hex(e.key) === alice.publicKeyHex);
  assert.ok(aliceEntry4, 'Alice present in reconstructed MerkleMap');
  assert.equal(decodePackedStruct('User', aliceEntry4.value, artifact.types).age, 31n);
  regUtxo = updRes.createdUtxos[0];

  // Negative: increment_age with stale old_user (age 30 instead of 31) must fail
  const proofAlicePresent4 = tree4.getProof(alice.publicKey);
  expectReject(
    chain.call({
      artifact,
      method: 'increment_age',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree4.root,
        user_pk: alice.publicKey,
        old_user: aliceUser,
        mask: proofAlicePresent4.mask,
        siblings: proofAlicePresent4.siblings,
      },
      outputs: [stateOutput(tree4.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    /MerkleMapUserRegistry\.increment_age/,
    'stale old_user update rejected',
  );

  // Step 5: verify_admin on Alice with updated age 31 (using buildSmtProof directly!)
  const smtEntries4 = [...entries.values()].map((e) => ({
    keyHash: smtKeyHash(e.key),
    leafHash: smtLeafHash(e.value),
  }));
  const directAliceProof4 = buildSmtProof(smtEntries4, smtKeyHash(alice.publicKey));
  assert.equal(directAliceProof4.rootHex, tree4.rootHex);
  const verifyRes = expectSuccess(
    chain.call({
      artifact,
      method: 'verify_admin',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree4.root,
        user_pk: alice.publicKey,
        user: aliceUpdated,
        mask: directAliceProof4.mask,
        siblings: directAliceProof4.siblings,
      },
      outputs: [stateOutput(tree4.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'MerkleMap verify_admin Alice (age 31)',
  );
  metrics.push({
    op: 'verify_admin (3)',
    smtProofBytes: directAliceProof4.mask.length + directAliceProof4.siblings.length,
    ...witnessArgumentBytes(verifyRes.wire),
    cu: verifyRes.totalCostCu,
  });
  regUtxo = verifyRes.createdUtxos[0];

  // Step 6: remove Bob (exercises `users.delete`)
  const proofBobPresent4 = tree4.getProof(bob.publicKey);
  entries.delete(bob.publicKeyHex);
  const tree5 = currentTree();
  const fee6 = chain.utxosOf(admin)[0];
  const delRes = expectSuccess(
    chain.call({
      artifact,
      method: 'remove',
      utxo: regUtxo,
      args: {
        admin_sig: null,
        users: tree4.root,
        user_pk: bob.publicKey,
        old_user: bobUser,
        mask: proofBobPresent4.mask,
        siblings: proofBobPresent4.siblings,
      },
      outputs: [stateOutput(tree5.root)],
      payer: admin,
      signers: { admin_sig: admin },
    }),
    'MerkleMap remove Bob',
  );
  metrics.push({
    op: 'remove (3->2)',
    smtProofBytes: proofBobPresent4.mask.length + proofBobPresent4.siblings.length,
    ...witnessArgumentBytes(delRes.wire),
    cu: delRes.totalCostCu,
  });

  const rec6 = recoverOutputState(
    artifact,
    delRes.wire,
    chain.chainId,
    [assetOutputToVmOutput(regUtxo.output), assetOutputToVmOutput(fee6.output)],
    0,
  );
  assert.equal(rec6.kind, 'recovered');
  assert.equal(rec6.fields.users.rootHex, tree5.rootHex);
  const verified5 = reconstructMerkleMap([...entries.values()], rec6.fields.users.root);
  assert.equal(
    verified5.entries.some((e) => hex(e.key) === bob.publicKeyHex),
    false,
  );
  assert.equal(verified5.entries.length, 2);

  // SMT_ROOT witness compression benchmark vs uncompressed 8,192 B MERKLEROOT_INDEXED
  const benchSizes = [1, 4, 16, 64, 256, 1024];
  const smtBench = [];
  for (const n of benchSizes) {
    const bulk = [];
    for (let i = 0; i < n; i++) {
      const k = new Uint8Array(32);
      k[0] = i & 0xff;
      k[1] = (i >> 8) & 0xff;
      k[31] = 0x42;
      const v = packUser({ name: `User-${i}`, age: BigInt(20 + (i % 50)), active: true, role: 'Member' });
      bulk.push({ key: k, value: v });
    }
    const mm = reconstructMerkleMap(bulk);
    let totalProofBytes = 0;
    let maxProofBytes = 0;
    const sampleCount = n >= 256 ? 4 : Math.min(n, 8);
    for (let i = 0; i < sampleCount; i++) {
      const p = mm.getProof(bulk[i].key);
      const sz = p.mask.length + p.siblings.length;
      totalProofBytes += sz;
      if (sz > maxProofBytes) maxProofBytes = sz;
    }
    const avgProofBytes = Math.round(totalProofBytes / sampleCount);
    const reductionPct = (((UNCOMPRESSED_SMT_PROOF_BYTES - avgProofBytes) / UNCOMPRESSED_SMT_PROOF_BYTES) * 100).toFixed(1);
    assert.ok(maxProofBytes < 1024, `expected compressed SMT proof < 1024 B for N=${n}, got ${maxProofBytes}`);
    smtBench.push({ n, avgProofBytes, maxProofBytes, reductionPct });
  }

  t.diagnostic(`MerkleMapUserRegistry budgets:\n${reportText}`);
  for (const m of metrics) {
    t.diagnostic(
      `  ${m.op}: script=${m.scriptBytes}B smtProof=${m.smtProofBytes}B arg=${m.argBytes}B witnessPayload=${m.totalWitnessPayloadBytes}B txWire=${m.txWireBytes}B chargedCu=${m.cu}`,
    );
  }
  t.diagnostic(`SMT_ROOT compressed proof vs uncompressed ${UNCOMPRESSED_SMT_PROOF_BYTES} B MERKLEROOT_INDEXED:`);
  for (const b of smtBench) {
    t.diagnostic(
      `  N=${b.n}: avg=${b.avgProofBytes}B max=${b.maxProofBytes}B (${b.reductionPct}% smaller than ${UNCOMPRESSED_SMT_PROOF_BYTES}B)`,
    );
  }
});
