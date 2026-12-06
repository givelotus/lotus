import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  createWalletEnvelope, unlockWalletEnvelope, deriveAccountWalletId, enrollWalletWrap,
} from '../src/account-wallet-envelope.js';
import {
  inspectAccountWallet, saveAccountWallet, accountWalletBackup, assertRemoteWalletRevision,
  archiveAccountWallet, recoverAccountWallet, recoverRemoteAccountWallet,
} from '../src/account-wallet-local.js';

const network = { AccountID: '11111111-1111-4111-8111-111111111111', ProfileID: 'lotus-devnet',
  ChainID: '11'.repeat(32), Genesis: '22'.repeat(32), Checkpoint: '33'.repeat(32) };
const seed = new Uint8Array(32).fill(42); // Synthetic fixture.
const scope = { ...network, WalletID: await deriveAccountWalletId(network, seed) };
const opaque = { kind: 'opaque-export', credentialId: '22222222-2222-4222-8222-222222222222',
  keyEpoch: 1, secret: new Uint8Array(64).fill(25) };
const prf = { kind: 'webauthn-prf', credentialId: '33333333-3333-4333-8333-333333333333',
  keyEpoch: 1, secret: new Uint8Array(32).fill(26) };
const next = { ...opaque, credentialId: '44444444-4444-4444-8444-444444444444',
  secret: new Uint8Array(64).fill(91), keyEpoch: 2 };
const mapping = { credentialId: prf.credentialId, publicCredentialId: Buffer.from('synthetic').toString('base64url') };
const clear = unlocked => { unlocked.seed.fill(0); unlocked.dek.fill(0); };
const cp = scope.Checkpoint;
const activeKey = 'vase-account-vault:1:' + cp;
const previousKey = 'vase-account-vault-previous:1:' + cp;
let storage;
let failWrite = false;
let corruptWrite = false;

beforeEach(() => {
  storage = new Map();
  failWrite = false;
  corruptWrite = false;
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem(key, value) {
      if (key === activeKey && failWrite) throw new Error('synthetic full storage');
      storage.set(key, key === activeKey && corruptWrite ? 'corrupt' : value);
    },
    removeItem: key => storage.delete(key),
  };
});

test('local create, confirmed revision, independent passkey and second clean device restore', async () => {
  assert.equal(inspectAccountWallet(cp), null);
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  const unlocked = await saveAccountWallet(scope, envelope, opaque);
  assert.deepEqual(unlocked.seed, seed);
  const original = inspectAccountWallet(cp);
  assert.equal(original.revision, 0);
  assert.equal(original.remoteDigest, null);
  await assert.rejects(saveAccountWallet(scope, envelope, opaque), /storage changed/);
  clear(await saveAccountWallet(scope, envelope, opaque, { expected: original, revision: 1 }));
  const firstUploaded = inspectAccountWallet(cp);
  assert.equal(firstUploaded.revision, 1);
  const wrapped = await enrollWalletWrap(scope, envelope, unlocked, prf);
  clear(await saveAccountWallet(scope, wrapped, prf, { expected: firstUploaded, revision: 1, synced: false,
    passkeyCredentials: [mapping] }));
  const localDirty = inspectAccountWallet(cp);
  assert.equal(localDirty.revision, 1);
  assert.equal(localDirty.remoteDigest, firstUploaded.remoteDigest);
  assert.deepEqual(localDirty.passkeyCredentials, [mapping]);
  assert.ok(await assertRemoteWalletRevision(localDirty, scope, envelope, 1));
  await assert.rejects(assertRemoteWalletRevision(localDirty, scope, wrapped, 1), /conflicts/);
  const copy = JSON.parse(accountWalletBackup(cp));
  assert.deepEqual(copy.envelope, wrapped);
  assert.deepEqual(copy.scope, scope);
  assert.ok(!JSON.stringify(copy).includes(Buffer.from(seed).toString('base64')));
  clear(await saveAccountWallet(scope, wrapped, opaque, { expected: localDirty, revision: 2 }));
  const uploaded = inspectAccountWallet(cp);
  storage.clear(); // Independent empty device storage.
  const restored = await saveAccountWallet(scope, uploaded.envelope, opaque, { revision: uploaded.revision });
  assert.deepEqual(restored.seed, seed);
  assert.deepEqual(inspectAccountWallet(cp).passkeyCredentials, []); // raw local credential IDs aren't sync data.
  clear(restored); clear(unlocked);
});

test('missing, corrupt and unavailable slots are distinct; old wallet cannot be overwritten by normal restore', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  storage.set('vase-vault:1:' + cp, 'existing encrypted wallet');
  await assert.rejects(saveAccountWallet(scope, envelope, opaque), /storage changed/);
  assert.equal(storage.get('vase-vault:1:' + cp), 'existing encrypted wallet');
  storage.clear();
  storage.set('vase-regtest-disposable-seed:' + cp, '2a'.repeat(32));
  await assert.rejects(saveAccountWallet(scope, envelope, opaque), /storage changed/);
  assert.equal(storage.get('vase-regtest-disposable-seed:' + cp), '2a'.repeat(32));
  storage.clear();
  storage.set(activeKey, 'corrupt');
  assert.throws(() => inspectAccountWallet(cp), /invalid or unsupported/);
  await assert.rejects(saveAccountWallet(scope, envelope, opaque), /invalid or unsupported/);
  storage.clear();
  globalThis.localStorage.getItem = () => { throw new Error('storage unavailable'); };
  assert.throws(() => inspectAccountWallet(cp), /storage unavailable/);
  await assert.rejects(saveAccountWallet(scope, envelope, opaque), /storage unavailable/);
});

test('credential mapping validation, stale local updates and remote rollback/equivocation', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  const opened = await saveAccountWallet(scope, envelope, opaque, { revision: 4 });
  const prior = inspectAccountWallet(cp);
  await assert.rejects(assertRemoteWalletRevision(prior, scope, envelope, 3), /conflicts/);
  await assert.rejects(assertRemoteWalletRevision(prior, { ...scope, Genesis: 'ff'.repeat(32) }, envelope, 4), /conflicts/);
  await assert.rejects(saveAccountWallet(scope, envelope, opaque, { expected: prior, revision: 5, synced: false }), /conflicts/);
  const wrapped = await enrollWalletWrap(scope, envelope, opened, prf);
  for (const passkeyCredentials of [
    [{ ...mapping, publicCredentialId: 'x=y' }], [{ ...mapping, publicCredentialId: 'a' }],
    [{ ...mapping, credentialId: opaque.credentialId }], [mapping, mapping],
  ]) {
    await assert.rejects(saveAccountWallet(scope, wrapped, prf, { expected: prior, revision: 4, synced: false,
      passkeyCredentials }), /invalid or unsupported/i);
  }
  clear(await saveAccountWallet(scope, wrapped, prf, { expected: prior, revision: 4, synced: false,
    passkeyCredentials: [mapping] }));
  await assert.rejects(saveAccountWallet(scope, envelope, opaque, { expected: prior, revision: 4 }), /storage changed/);
  await assert.rejects(assertRemoteWalletRevision(inspectAccountWallet(cp), scope, wrapped, 4), /conflicts/);
  clear(opened);
});

test('deletion records monotonic server tombstone without deleting local wallet', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, envelope, opaque, { revision: 4 }));
  const prior = inspectAccountWallet(cp);
  clear(await saveAccountWallet(scope, envelope, opaque, { expected: prior, revision: 5, deleted: true }));
  const deleted = inspectAccountWallet(cp);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.remoteDigest, null);
  assert.equal(deleted.revision, 5);
  assert.deepEqual(deleted.envelope, envelope);
  await assert.rejects(assertRemoteWalletRevision(deleted, scope, envelope, 4), /conflicts/);
  await assert.rejects(assertRemoteWalletRevision(deleted, scope, envelope, 5), /conflicts/);
  assert.equal(await assertRemoteWalletRevision(deleted, scope, null, 5, { deleted: true }), null);
  clear(await saveAccountWallet(scope, envelope, opaque, { expected: deleted, revision: 6 }));
  assert.equal(inspectAccountWallet(cp).deleted, false);
});

test('storage write or readback failure preserves at least the previously valid ciphertext', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  const opened = await saveAccountWallet(scope, envelope, opaque, { revision: 4 });
  const prior = inspectAccountWallet(cp);
  const wrapped = await enrollWalletWrap(scope, envelope, opened, prf);
  failWrite = true;
  await assert.rejects(saveAccountWallet(scope, wrapped, prf, { expected: prior, revision: 4, synced: false }), /full storage/);
  assert.deepEqual(inspectAccountWallet(cp), prior);
  failWrite = false;
  corruptWrite = true;
  await assert.rejects(saveAccountWallet(scope, wrapped, prf, { expected: prior, revision: 4, synced: false }), /invalid or unsupported/);
  assert.throws(() => inspectAccountWallet(cp), /invalid or unsupported/);
  const previous = JSON.parse(storage.get(previousKey));
  assert.deepEqual(previous, prior);
  clear(await unlockWalletEnvelope(previous.scope, previous.envelope, opaque));
  clear(opened);
});

test('account reset can recover identical seed via scoped identity commitment without old credential', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, envelope, opaque, { revision: 2 }));
  const prior = inspectAccountWallet(cp);
  await assert.rejects(recoverAccountWallet(scope, prior, new Uint8Array(32), next), /Invalid or unsupported/);
  assert.deepEqual(inspectAccountWallet(cp), prior);
  assert.ok(![...storage.keys()].some(k => k.includes('archived')));
  const recovered = await recoverAccountWallet(scope, prior, seed, next);
  const now = inspectAccountWallet(cp);
  assert.deepEqual(recovered.seed, seed);
  assert.equal(now.revision, prior.revision);
  assert.equal(now.remoteDigest, prior.remoteDigest); // untouched remote CAS witness.
  assert.notEqual(now.envelope.SeedCiphertext, prior.envelope.SeedCiphertext);
  const archive = [...storage.entries()].find(([k]) => k.includes('archived'));
  assert.deepEqual(JSON.parse(archive[1]), prior);
  await assert.rejects(unlockWalletEnvelope(scope, now.envelope, opaque), /Could not unlock/);
  clear(recovered);
  storage.clear();
  const fromRemote = await recoverRemoteAccountWallet(scope, envelope, 2, seed, next);
  assert.deepEqual(fromRemote.seed, seed);
  assert.equal(inspectAccountWallet(cp).remoteDigest, prior.remoteDigest);
  clear(fromRemote);
});

test('explicit local switch archives verified record before clearing active slot', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, envelope, opaque));
  const prior = inspectAccountWallet(cp);
  assert.throws(() => archiveAccountWallet(cp, null), /storage changed/);
  const archive = archiveAccountWallet(cp, prior);
  assert.equal(inspectAccountWallet(cp), null);
  assert.deepEqual(JSON.parse(storage.get(archive)), prior);
  assert.equal(archiveAccountWallet(cp, null), null);
});
