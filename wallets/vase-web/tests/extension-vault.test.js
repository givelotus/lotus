import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeRecoveryCode } from '../src/recovery-code.js';
import { vaultKeys } from '../extension/wallet/lotus.js';
import { AUTO_LOCK_MS, extensionVault } from '../extension/wallet/vault.js';
import { memoryArea } from './extension-wallet-fixture.js';

const checkpoint = 'ab'.repeat(32);
const chronikUrl = 'http://127.0.0.1:42458';
const password = 'correct horse battery';

function setup() {
  const local = memoryArea();
  const session = memoryArea();
  let clock = 1_000_000;
  const vault = extensionVault({
    local, session, checkpointOf: async url => { assert.equal(url, chronikUrl); return checkpoint; }, now: () => clock,
  });
  return { local, session, vault, advance: ms => { clock += ms; } };
}

test('vault: the seed is sealed at rest, round-trips under the password and the backup phrase restores it', async () => {
  const { local, session, vault } = setup();
  assert.deepEqual(await vault.state(), { status: 'none' });
  await assert.rejects(vault.create({ password: 'short', chronikUrl }), /at least 12/);
  const { recoveryCode } = await vault.create({ password, chronikUrl });
  assert.match(recoveryCode, /^ms10vases/);

  // At rest: an encrypted envelope only; no seed or recovery material in local storage.
  const stored = local.data.get('vault.record');
  const seed = decodeRecoveryCode(recoveryCode, checkpoint);
  const seedHex = Buffer.from(seed).toString('hex');
  assert.ok(!stored.includes(seedHex));
  const record = JSON.parse(stored);
  assert.equal(JSON.parse(record.sealed).keyMetadata.params.iterations, 900000);
  assert.equal(record.receive.address, vaultKeys(seed).receive.address);
  assert.equal(record.backupConfirmed, false);

  // Unlocked right after creation; the session copy lives only in session storage.
  assert.equal((await vault.state()).status, 'unlocked');
  assert.equal(JSON.parse(session.data.get('vault.session')).seed, seedHex);

  await vault.lock();
  assert.equal((await vault.state()).status, 'locked');
  assert.equal(session.data.size, 0);
  await assert.rejects(vault.withKeys(async () => 'x'), /locked/);
  await assert.rejects(vault.unlock({ password: 'wrong password!!' }), /Incorrect password/);
  await vault.unlock({ password });
  const address = await vault.withKeys(async keys => keys.receive.address);
  assert.equal(address, record.receive.address);
});

test('vault: auto-locks at its deadline', async () => {
  const { vault, advance, session } = setup();
  await vault.create({ password, chronikUrl });
  const { lockAt } = await vault.state();
  advance(AUTO_LOCK_MS - 1);
  assert.equal(await vault.enforceLock(), true);
  advance(1);
  assert.equal(await vault.enforceLock(), false);
  assert.equal((await vault.state()).status, 'locked');
  assert.equal(session.data.size, 0);
  assert.ok(lockAt > 0);
});

test('vault: backup is confirmed by its last eight characters; showing it again needs the password', async () => {
  const { vault } = setup();
  const { recoveryCode } = await vault.create({ password, chronikUrl });
  await assert.rejects(vault.confirmBackup({ suffix: 'qqqqqqqq' }), /last eight/);
  await vault.confirmBackup({ suffix: recoveryCode.slice(-8).toUpperCase() });
  assert.equal((await vault.state()).backupConfirmed, true);
  await vault.lock();
  await assert.rejects(vault.revealBackup({ password: 'not the password' }), /Incorrect password/);
  assert.deepEqual(await vault.revealBackup({ password }), { recoveryCode });
});

test('vault: one vault at a time; reset needs RESET and removes sealed seed, claims and session', async () => {
  const { vault, local, session } = setup();
  await vault.create({ password, chronikUrl });
  await assert.rejects(vault.create({ password, chronikUrl }), /already exists/);
  await vault.setClaims([{ txid: '00'.repeat(32), raw: '', inputs: [] }]);
  await assert.rejects(vault.reset({ confirm: 'yes' }), /RESET/);
  await vault.reset({ confirm: 'RESET' });
  assert.deepEqual(await vault.state(), { status: 'none' });
  assert.equal(local.data.size, 0);
  assert.equal(session.data.size, 0);
});
