import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  createWalletEnvelope, unlockWalletEnvelope, deriveAccountWalletId, enrollWalletWrap,
} from '../src/account-wallet-envelope.js';
import {
  inspectAccountWallet, saveAccountWallet, accountWalletBackup, assertRemoteWalletRevision,
  archiveAccountWallet, recoverAccountWallet, recoverRemoteAccountWallet, unlockAccountWallet,
  finalizeInterruptedMigration, inspectPreviousAccountWallet, recoverPreviousAccountWallet, recoverAccountWalletFromRemote,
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
let failRemove = false;

beforeEach(() => {
  storage = new Map();
  failWrite = false;
  corruptWrite = false;
  failRemove = false;
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem(key, value) {
      if (key === activeKey && failWrite) throw new Error('synthetic full storage');
      storage.set(key, key === activeKey && corruptWrite ? 'corrupt' : value);
    },
    removeItem: key => {
      if (failRemove && key === 'vase-regtest-disposable-seed:' + cp) throw new Error('synthetic unavailable deletion');
      storage.delete(key);
    },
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


test('verified local unlock resumes interrupted plaintext migration without deleting mismatched or inaccessible keys', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, envelope, opaque));
  const prior = inspectAccountWallet(cp);
  const legacy = 'vase-regtest-disposable-seed:' + cp;
  const oldEncrypted = 'vase-vault:1:' + cp;
  storage.set(legacy, '2a'.repeat(32));
  storage.set(oldEncrypted, 'preserve ambiguous encrypted legacy');
  await assert.rejects(unlockAccountWallet(cp, { ...opaque, secret: new Uint8Array(64) }, prior), /Could not unlock/);
  assert.equal(storage.get(legacy), '2a'.repeat(32));
  await assert.rejects(finalizeInterruptedMigration(cp, new Uint8Array(32), prior), /storage changed/);
  failRemove = true;
  await assert.rejects(unlockAccountWallet(cp, opaque, prior), /finish removing the old plaintext/);
  assert.equal(storage.get(legacy), '2a'.repeat(32));
  assert.deepEqual(inspectAccountWallet(cp), prior);
  failRemove = false;
  storage.set(legacy, '2b'.repeat(32));
  await assert.rejects(unlockAccountWallet(cp, opaque, prior), /differs.*preserved/);
  assert.equal(storage.get(legacy), '2b'.repeat(32));
  storage.set(legacy, 'not a valid old key');
  await assert.rejects(unlockAccountWallet(cp, opaque, prior), /differs.*preserved/);
  assert.equal(storage.get(legacy), 'not a valid old key');
  storage.set(legacy, '2a'.repeat(32));
  const unlocked = await unlockAccountWallet(cp, opaque, prior);
  assert.deepEqual(unlocked.seed, seed);
  assert.ok(!storage.has(legacy));
  assert.equal(storage.get(oldEncrypted), 'preserve ambiguous encrypted legacy');
  clear(unlocked);
  clear(await unlockAccountWallet(cp, opaque, prior)); // idempotent after cleanup
});

test('corrupted or missing active write can be explicitly recovered after decrypting validated previous witness', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  const opened = await saveAccountWallet(scope, envelope, opaque, { revision: 4 });
  const prior = inspectAccountWallet(cp);
  const wrapped = await enrollWalletWrap(scope, envelope, opened, prf);
  corruptWrite = true;
  await assert.rejects(saveAccountWallet(scope, wrapped, prf, { expected: prior, revision: 4, synced: false }), /invalid or unsupported/);
  assert.throws(() => inspectAccountWallet(cp), /invalid or unsupported/);
  const witness = inspectPreviousAccountWallet(cp);
  assert.deepEqual(witness, prior);
  await assert.rejects(recoverPreviousAccountWallet(cp, witness, { ...opaque, secret: new Uint8Array(64) }), /Could not unlock/);
  assert.equal(storage.get(activeKey), 'corrupt');
  failWrite = true; corruptWrite = false;
  await assert.rejects(recoverPreviousAccountWallet(cp, witness, opaque), /full storage/);
  assert.deepEqual(inspectPreviousAccountWallet(cp), witness);
  failWrite = false;
  const recovered = await recoverPreviousAccountWallet(cp, witness, opaque);
  assert.deepEqual(recovered.seed, seed);
  assert.deepEqual(inspectAccountWallet(cp), prior);
  assert.equal(inspectPreviousAccountWallet(cp), null);
  clear(recovered);
  // A missing active key with a witness is not a fresh wallet.
  storage.set(previousKey, JSON.stringify(prior));
  storage.delete(activeKey);
  assert.throws(() => inspectAccountWallet(cp), /invalid or unsupported/);
  await assert.rejects(saveAccountWallet(scope, envelope, opaque), /invalid or unsupported/);
  const restored = await recoverPreviousAccountWallet(cp, inspectPreviousAccountWallet(cp), opaque);
  assert.deepEqual(restored.seed, seed);
  clear(restored);
  // A previous witness cannot be selected over an active valid wallet.
  storage.set(previousKey, JSON.stringify(prior));
  await assert.rejects(recoverPreviousAccountWallet(cp, prior, opaque), /structurally valid/);
  assert.deepEqual(inspectAccountWallet(cp), prior);
  clear(opened);
});


test('a second failed write preserves the original usable witness; explicit archive keeps both ciphertext records', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  const opened = await saveAccountWallet(scope, envelope, opaque, { revision: 4 });
  const original = inspectAccountWallet(cp);
  const wrapped = await enrollWalletWrap(scope, envelope, opened, prf);
  // Simulate an interrupted previous write with valid JSON but tampered seed
  // ciphertext in active storage; don't displace the authenticated old copy.
  storage.set(previousKey, JSON.stringify(original));
  const damaged = JSON.parse(JSON.stringify(original));
  const cipher = Buffer.from(damaged.envelope.SeedCiphertext, 'base64');
  cipher[0] ^= 1;
  damaged.envelope.SeedCiphertext = cipher.toString('base64');
  storage.set(activeKey, JSON.stringify(damaged));
  failWrite = true;
  await assert.rejects(saveAccountWallet(scope, wrapped, prf, {
    expected: inspectAccountWallet(cp), revision: 4, synced: false,
  }), /full storage/);
  assert.deepEqual(inspectPreviousAccountWallet(cp), original);
  failWrite = false;
  const current = inspectAccountWallet(cp);
  archiveAccountWallet(cp, current);
  assert.equal(inspectAccountWallet(cp), null);
  const archives = [...storage.entries()].filter(([key]) => key.includes('archived')).map(([, value]) => JSON.parse(value));
  assert.ok(archives.some(item => JSON.stringify(item) === JSON.stringify(original)));
  assert.ok(archives.some(item => JSON.stringify(item) === JSON.stringify(current)));
  clear(await unlockWalletEnvelope(original.scope, original.envelope, opaque));
  clear(opened);
});


test('post-reset stale-local recovery adopts trusted latest remote revision only after scoped seed verification', async () => {
  const original = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, original, opaque, { revision: 2 }));
  const stale = inspectAccountWallet(cp);
  const oldRemote = await createWalletEnvelope(scope, seed, opaque);
  const archiveCount = () => [...storage.keys()].filter(k => k.includes('archived')).length;
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, oldRemote, 3, new Uint8Array(32), next), /Invalid or unsupported/);
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, oldRemote, 1, seed, next), /conflicts/);
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, oldRemote, 2, seed, next), /conflicts/);
  const otherScope = { ...scope, AccountID: '12345678-1234-4123-8123-123456789abc' };
  await assert.rejects(recoverAccountWalletFromRemote(otherScope, stale, oldRemote, 3, seed, next), /conflicts/);
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, null, 3, seed, next), /Invalid or unsupported/);
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, oldRemote, 3, seed, next, { deleted: true }), /invalid or unsupported/);
  assert.deepEqual(inspectAccountWallet(cp), stale);
  assert.equal(archiveCount(), 0);

  const restored = await recoverAccountWalletFromRemote(scope, stale, oldRemote, 3, seed, next);
  assert.deepEqual(restored.seed, seed);
  clear(restored);
  const current = inspectAccountWallet(cp);
  assert.equal(current.revision, 3); // current service revision, not stale local 2 or uncommitted 4
  assert.notEqual(current.remoteDigest, stale.remoteDigest);
  assert.equal(current.deleted, false);
  assert.notEqual(current.envelope.SeedCiphertext, oldRemote.SeedCiphertext);
  assert.equal(await assertRemoteWalletRevision(current, scope, oldRemote, 3), current.remoteDigest);
  await assert.rejects(assertRemoteWalletRevision(current, scope, current.envelope, 3), /conflicts/);
  assert.equal(archiveCount(), 2);
  const archived = [...storage.entries()].filter(([key]) => key.includes('archived')).map(([, value]) => JSON.parse(value));
  assert.ok(archived.some(r => r.revision === 2 && JSON.stringify(r.envelope) === JSON.stringify(stale.envelope)));
  assert.ok(archived.some(r => r.revision === 3 && JSON.stringify(r.envelope) === JSON.stringify(oldRemote)));
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, oldRemote, 3, seed, next), /storage changed/);
});

test('post-reset recovery uses exact newer deletion tombstone without inventing remote ciphertext or resetting revision', async () => {
  const original = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, original, opaque, { revision: 2 }));
  const stale = inspectAccountWallet(cp);
  const restored = await recoverAccountWalletFromRemote(scope, stale, null, 5, seed, next, { deleted: true });
  assert.deepEqual(restored.seed, seed);
  const local = inspectAccountWallet(cp);
  assert.equal(local.revision, 5);
  assert.equal(local.deleted, true);
  assert.equal(local.remoteDigest, null);
  assert.equal(await assertRemoteWalletRevision(local, scope, null, 5, { deleted: true }), null);
  await assert.rejects(assertRemoteWalletRevision(local, scope, original, 5), /conflicts/);
  // Verified local encryption remains usable; remote CAS must use revision 5.
  clear(await unlockAccountWallet(cp, next, local));
  clear(restored);
  storage.clear();
  const cleanDevice = await recoverAccountWalletFromRemote(scope, null, null, 5, seed, next, { deleted: true });
  assert.deepEqual(cleanDevice.seed, seed);
  assert.equal(inspectAccountWallet(cp).revision, 5);
  assert.equal(inspectAccountWallet(cp).deleted, true);
  assert.equal([...storage.keys()].filter(k => k.includes('archived')).length, 0);
  clear(cleanDevice);
});

test('remote malformed record cannot mutate local recovery state; structurally valid but corrupt ciphertext is archived explicitly', async () => {
  const original = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, original, opaque, { revision: 2 }));
  const stale = inspectAccountWallet(cp);
  await assert.rejects(recoverAccountWalletFromRemote(scope, stale, { ...original, SeedCiphertext: 'not ciphertext' }, 3, seed, next), /Invalid or unsupported/);
  assert.deepEqual(inspectAccountWallet(cp), stale);
  assert.ok(![...storage.keys()].some(k => k.includes('archived')));
  const corrupt = JSON.parse(JSON.stringify(original));
  const cipher = Buffer.from(corrupt.SeedCiphertext, 'base64');
  cipher[0] ^= 1;
  corrupt.SeedCiphertext = cipher.toString('base64');
  // Reset lost old credential; a user-confirmed, typed remote record can
  // itself have corrupted ciphertext. Independent seed identity is required,
  // not a false claim that the replacement encrypted/decrypted old bytes.
  const restored = await recoverAccountWalletFromRemote(scope, stale, corrupt, 3, seed, next);
  assert.deepEqual(restored.seed, seed);
  const current = inspectAccountWallet(cp);
  assert.equal(current.revision, 3);
  assert.equal(await assertRemoteWalletRevision(current, scope, corrupt, 3), current.remoteDigest);
  const archives = [...storage.entries()].filter(([key]) => key.includes('archived')).map(([, value]) => JSON.parse(value));
  assert.ok(archives.some(record => JSON.stringify(record.envelope) === JSON.stringify(corrupt)));
  clear(restored);
});


test('remote recovery retains an existing distinct previous-write witness as well as local and remote ciphertext', async () => {
  const original = await createWalletEnvelope(scope, seed, opaque);
  clear(await saveAccountWallet(scope, original, opaque, { revision: 2 }));
  const prior = inspectAccountWallet(cp);
  const previousEnvelope = await createWalletEnvelope(scope, seed, opaque);
  const previous = { ...prior, envelope: previousEnvelope, revision: 1, remoteDigest: 'aa'.repeat(32) };
  storage.set(previousKey, JSON.stringify(previous));
  const remote = await createWalletEnvelope(scope, seed, opaque);
  clear(await recoverAccountWalletFromRemote(scope, prior, remote, 3, seed, next));
  const archives = [...storage.entries()].filter(([key]) => key.includes('archived')).map(([, value]) => JSON.parse(value));
  assert.equal(archives.length, 3);
  assert.ok(archives.some(record => JSON.stringify(record) === JSON.stringify(previous)));
  assert.ok(archives.some(record => JSON.stringify(record) === JSON.stringify(prior)));
  assert.ok(archives.some(record => JSON.stringify(record.envelope) === JSON.stringify(remote)));
  assert.equal(inspectPreviousAccountWallet(cp), null);
  assert.equal(inspectAccountWallet(cp).revision, 3);
});

// A backup bound to the network, not to one chain instance. The local copy
// still lives in the slot of the chain this browser is on.
const anyChain = '0'.repeat(64);
const networkBinding = { ...network, ProfileID: 'lotus-testnet', Genesis: anyChain, Checkpoint: anyChain };
const networkScope = { ...networkBinding, WalletID: await deriveAccountWalletId(networkBinding, seed) };
const beforeReset = '55'.repeat(32);
const afterReset = '66'.repeat(32);

test('a network-bound wallet restores into a reset chain and leaves the old chain copy stored', async () => {
  const envelope = await createWalletEnvelope(networkScope, seed, opaque);
  clear(await saveAccountWallet(networkScope, envelope, opaque, { slot: beforeReset }));
  const old = inspectAccountWallet(beforeReset);
  assert.deepEqual(old.scope, networkScope);
  const remoteDigest = await assertRemoteWalletRevision(old, networkScope, envelope, 1);
  clear(await saveAccountWallet(networkScope, envelope, opaque, { expected: old, revision: 1, synced: true, slot: beforeReset }));
  const oldRaw = storage.get('vase-account-vault:1:' + beforeReset);

  // After the reset this browser is on a new chain. Nothing from the old
  // chain is shown as current.
  assert.equal(inspectAccountWallet(afterReset), null);
  // The same server backup restores the same wallet; no service change.
  const restored = await saveAccountWallet(networkScope, envelope, opaque, { expected: null, revision: 1, synced: true, slot: afterReset });
  assert.deepEqual(restored.seed, seed);
  clear(restored);
  assert.equal(inspectAccountWallet(afterReset).remoteDigest, remoteDigest);
  assert.equal(inspectAccountWallet(afterReset).scope.WalletID, networkScope.WalletID);
  const unlocked = await unlockAccountWallet(afterReset, opaque, inspectAccountWallet(afterReset));
  assert.deepEqual(unlocked.seed, seed);
  clear(unlocked);
  // The old chain's copy is untouched, not destroyed.
  assert.equal(storage.get('vase-account-vault:1:' + beforeReset), oldRaw);
});

test('a network-bound wallet is never stored without naming the chain slot', async () => {
  const envelope = await createWalletEnvelope(networkScope, seed, opaque);
  await assert.rejects(saveAccountWallet(networkScope, envelope, opaque), /invalid or unsupported/);
  await assert.rejects(saveAccountWallet(networkScope, envelope, opaque, { slot: anyChain }), /invalid or unsupported/);
  assert.throws(() => inspectAccountWallet(anyChain), /invalid or unsupported/);
  assert.equal(storage.size, 0);
});

test('a chain-bound wallet still cannot be stored in another chain slot', async () => {
  const envelope = await createWalletEnvelope(scope, seed, opaque);
  await assert.rejects(saveAccountWallet(scope, envelope, opaque, { slot: afterReset }), /invalid or unsupported/);
  storage.set('vase-account-vault:1:' + afterReset, JSON.stringify({ version: 1, scope, envelope, revision: 0,
    remoteDigest: null, deleted: false, passkeyCredentials: [] }));
  assert.throws(() => inspectAccountWallet(afterReset), /invalid or unsupported/);
});
