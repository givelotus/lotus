import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  configFile: 'vite.live.config.js', server: { middlewareMode: true }, appType: 'custom',
});
const storage = new Map();
let failLegacyRemoval = false;
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => {
    if (failLegacyRemoval && key.startsWith('vase-regtest-disposable-seed:')) throw new Error('simulated interrupted plaintext cleanup');
    storage.delete(key);
  },
};
try {
  const { encodeRecoveryCode, decodeRecoveryCode, encodeRecoveryShares } = await server.ssrLoadModule('/src/recovery-code.js');
  const cryptoModule = await server.ssrLoadModule('/src/account-wallet-envelope.js');
  const account = await server.ssrLoadModule('/src/account-wallet-local.js');
  const { archiveVault, backup, openVault, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
  const seed = new Uint8Array(32).fill(42);
  const checkpoint = '23'.repeat(32);
  const code = encodeRecoveryCode(seed, checkpoint);
  assert.match(code, /^ms10vases/);
  assert.deepEqual(decodeRecoveryCode(code, checkpoint), seed);
  assert.throws(() => decodeRecoveryCode(code, '32'.repeat(32)), /different Lotus test network/);
  assert.throws(() => decodeRecoveryCode(code.slice(0, -1) + '!', checkpoint), /valid Vase recovery code/);
  const shares = encodeRecoveryShares(seed, checkpoint, 3, 5);
  assert.equal(shares.length, 5);
  assert.deepEqual(decodeRecoveryCode([shares[0], shares[2], shares[4]].join('\n'), checkpoint), seed);
  assert.throws(() => decodeRecoveryCode(shares.slice(0, 2).join('\n'), checkpoint), /valid Vase recovery code/);
  assert.throws(() => decodeRecoveryCode([shares[0], shares[0], shares[2]].join('\n'), checkpoint), /valid Vase recovery code/);
  assert.throws(() => decodeRecoveryCode(shares.slice(0, 3).join('\n'), '32'.repeat(32)), /different Lotus test network/);
  const password = 'Disposable test password';
  assert.deepEqual(await openVault(checkpoint, password, 'recover', code), seed);
  assert.equal(vaultStatus(checkpoint), 'unlock');
  assert.ok([...storage.values()].every(value => !value.includes(code) && !value.includes('2a'.repeat(32))));
  await assert.rejects(openVault(checkpoint, password, 'recover', code), /Wallet storage changed/);
  assert.deepEqual(await openVault(checkpoint, password, 'unlock'), seed);

  // Locked backup reads the encrypted ciphertext without unlocking.
  const lockedCiphertext = backup(checkpoint);
  assert.equal(lockedCiphertext, storage.get(`vase-vault:1:${checkpoint}`));
  assert.ok(!lockedCiphertext.includes('2a'.repeat(32)));

  // archiveVault preserves encrypted ciphertext under vase-vault-archived:1:... and resets active slot to 'create'.
  const archivedKey = archiveVault(checkpoint);
  assert.match(archivedKey, new RegExp(`^vase-vault-archived:1:${checkpoint}:\\d+$`));
  assert.equal(storage.get(archivedKey), lockedCiphertext);
  assert.equal(storage.get(`vase-vault:1:${checkpoint}`), undefined);
  assert.equal(vaultStatus(checkpoint), 'create');
  // Calling archiveVault when no active vault exists is a safe no-op.
  assert.equal(archiveVault(checkpoint), null);
  // Creating a fresh wallet after archiving succeeds and does not overwrite the archived ciphertext.
  const secondSeed = await openVault(checkpoint, 'Another strong test password', 'create');
  assert.equal(secondSeed.length, 32);
  assert.equal(vaultStatus(checkpoint), 'unlock');
  assert.equal(storage.get(archivedKey), lockedCiphertext);
  // Restoring from the archived ciphertext with the original password still recovers the original seed.
  const secondArchiveKey = archiveVault(checkpoint);
  assert.notEqual(secondArchiveKey, archivedKey);
  assert.equal(vaultStatus(checkpoint), 'create');
  assert.deepEqual(await openVault(checkpoint, password, 'restore', storage.get(archivedKey)), seed);

  // Account migration never invents replacement entropy, validates source and
  // scope, and archives the old encrypted file only after new readback.
  const network = { AccountID: '11111111-1111-4111-8111-111111111111', ProfileID: 'synthetic-testnet',
    ChainID: '11'.repeat(32), Genesis: '22'.repeat(32), Checkpoint: checkpoint };
  const scope = { ...network, WalletID: await cryptoModule.deriveAccountWalletId(network, seed) };
  const credential = { kind: 'opaque-export', credentialId: '22222222-2222-4222-8222-222222222222',
    keyEpoch: 1, secret: new Uint8Array(64).fill(25) };
  const old = backup(checkpoint);
  await assert.rejects(account.migrateAccountWallet(checkpoint, 'wrong password', scope, credential), /Incorrect password/);
  await assert.rejects(account.migrateAccountWallet(checkpoint, password, scope, credential, new Uint8Array(32)), /storage changed/);
  assert.equal(backup(checkpoint), old);
  assert.equal(account.inspectAccountWallet(checkpoint), null);
  const migrated = await account.migrateAccountWallet(checkpoint, password, scope, credential, seed);
  assert.deepEqual(migrated.seed, seed);
  assert.equal(account.inspectAccountWallet(checkpoint).revision, 0);
  assert.equal(storage.get(`vase-vault:1:${checkpoint}`), undefined);
  assert.ok([...storage.values()].includes(old));
  migrated.seed.fill(0); migrated.dek.fill(0);

  // Recovery from threshold shares proves identity even after loss/reset of the
  // old OPAQUE credential. The old valid encrypted local copy is archived.
  const reset = { ...credential, credentialId: '33333333-3333-4333-8333-333333333333',
    keyEpoch: 2, secret: new Uint8Array(64).fill(93) };
  const recoveredSeed = decodeRecoveryCode(shares.slice(0, 3).join(' '), checkpoint);
  const recovered = await account.recoverAccountWallet(scope, account.inspectAccountWallet(checkpoint), recoveredSeed, reset);
  assert.deepEqual(recovered.seed, seed);
  recoveredSeed.fill(0); recovered.seed.fill(0); recovered.dek.fill(0);
  // A pre-password legacy key is likewise preserved until verified account
  // storage exists, then removed rather than archived in plaintext.
  storage.clear();
  storage.set(`vase-regtest-disposable-seed:${checkpoint}`, '2a'.repeat(32));
  const plainMigrated = await account.migrateAccountWallet(checkpoint, password, scope, credential, seed);
  assert.deepEqual(plainMigrated.seed, seed);
  assert.ok([...storage.values()].every(value => !value.includes('2a'.repeat(32))));
  plainMigrated.seed.fill(0); plainMigrated.dek.fill(0);

  // Interrupt the actual migration after account ciphertext is durably
  // written and verified, but before legacy plaintext removal.
  storage.clear();
  const legacyKey = `vase-regtest-disposable-seed:${checkpoint}`;
  storage.set(legacyKey, '2a'.repeat(32));
  failLegacyRemoval = true;
  await assert.rejects(account.migrateAccountWallet(checkpoint, password, scope, credential, seed), /interrupted plaintext cleanup/);
  assert.equal(storage.get(legacyKey), '2a'.repeat(32));
  const migratedAfterInterrupt = account.inspectAccountWallet(checkpoint);
  assert.ok(migratedAfterInterrupt);
  failLegacyRemoval = false;
  const resumed = await account.unlockAccountWallet(checkpoint, credential, migratedAfterInterrupt);
  assert.deepEqual(resumed.seed, seed);
  assert.ok(!storage.has(legacyKey));
  assert.ok([...storage.values()].every(value => !value.includes('2a'.repeat(32))));
  resumed.seed.fill(0); resumed.dek.fill(0);

  console.log('Codex32 single and threshold recovery, network/checksum rejection, encrypted restore, non-destructive archive, and account wallet migration/recovery passed');
} finally {
  await server.close();
}
