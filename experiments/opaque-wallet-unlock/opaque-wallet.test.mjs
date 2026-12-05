import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import {
  OpaqueAccountService,
  unwrapWalletSeed,
  walletContext,
  wrapWalletSeed,
} from './opaque-wallet.mjs';

const user = 'alice';
const password = 'correct horse battery staple';
const context = walletContext(user, '11'.repeat(32), '22'.repeat(32));

test('OPAQUE login derives the client export key and unwraps the local random seed', async () => {
  const service = await OpaqueAccountService.create();
  const seed = randomBytes(32);
  const registration = await service.register(user, password);
  const localEnvelope = await wrapWalletSeed(registration.exportKey, seed, context);

  const login = await service.login(user, password, registration.pinnedServerKey);
  assert.deepEqual(Buffer.from(await unwrapWalletSeed(login.exportKey, localEnvelope, context)), seed);
  assert.equal(login.exportKey, registration.exportKey);
  assert.equal(service.publicAccountRecord(user).userIdentifier, user);
  assert.equal(JSON.stringify(service.publicAccountRecord(user)).includes(seed.toString('hex')), false);
});

test('server-visible OPAQUE data cannot decrypt a local wallet envelope', async () => {
  const service = await OpaqueAccountService.create();
  const seed = randomBytes(32);
  const registration = await service.register(user, password);
  const envelope = await wrapWalletSeed(registration.exportKey, seed, context);
  const serverRecord = service.publicAccountRecord(user);

  assert.deepEqual(Object.keys(serverRecord).sort(), ['registrationRecord', 'userIdentifier']);
  assert.equal(JSON.stringify(serverRecord).includes(envelope.ciphertext), false);
  await assert.rejects(
    unwrapWalletSeed(serverRecord.registrationRecord, envelope, context),
  );
});

test('wrong password is rejected before a wallet seed can be unwrapped', async () => {
  const service = await OpaqueAccountService.create();
  const seed = randomBytes(32);
  const registration = await service.register(user, password);
  const envelope = await wrapWalletSeed(registration.exportKey, seed, context);

  await assert.rejects(service.login(user, 'wrong password'), /authentication failed/);
  await assert.rejects(unwrapWalletSeed('not-an-export-key', envelope, context));
});

test('credential reset cannot rotate the wallet seed; recovery seed rewraps it independently', async () => {
  const service = await OpaqueAccountService.create();
  const recoverySeed = randomBytes(32); // Represents the seed reconstructed by Codex32 shares.
  const oldRegistration = await service.register(user, password);
  const oldEnvelope = await wrapWalletSeed(oldRegistration.exportKey, recoverySeed, context);

  const newRegistration = await service.replaceCredentialAfterRecovery(user, 'new high entropy password');
  const newLogin = await service.login(
    user,
    'new high entropy password',
    oldRegistration.pinnedServerKey,
  );
  await assert.rejects(unwrapWalletSeed(newLogin.exportKey, oldEnvelope, context));

  const recoveredLocalEnvelope = await wrapWalletSeed(newRegistration.exportKey, recoverySeed, context);
  assert.deepEqual(
    Buffer.from(await unwrapWalletSeed(newLogin.exportKey, recoveredLocalEnvelope, context)),
    recoverySeed,
  );
});

test('wallet wrapping key is bound to account and Lotus network identity', async () => {
  const service = await OpaqueAccountService.create();
  const seed = randomBytes(32);
  const registration = await service.register(user, password);
  const envelope = await wrapWalletSeed(registration.exportKey, seed, context);

  await assert.rejects(unwrapWalletSeed(
    registration.exportKey,
    envelope,
    walletContext(user, '33'.repeat(32), '22'.repeat(32)),
  ));
  await assert.rejects(unwrapWalletSeed(
    registration.exportKey,
    envelope,
    walletContext('bob', '11'.repeat(32), '22'.repeat(32)),
  ));
});
