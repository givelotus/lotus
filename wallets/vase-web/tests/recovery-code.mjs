import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  configFile: 'vite.live.config.js', server: { middlewareMode: true }, appType: 'custom',
});
const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
try {
  const { encodeRecoveryCode, decodeRecoveryCode } = await server.ssrLoadModule('/src/recovery-code.js');
  const { archiveVault, backup, openVault, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
  const seed = new Uint8Array(32).fill(42);
  const checkpoint = '23'.repeat(32);
  const code = encodeRecoveryCode(seed, checkpoint);
  assert.match(code, /^ms10vases/);
  assert.deepEqual(decodeRecoveryCode(code, checkpoint), seed);
  assert.throws(() => decodeRecoveryCode(code, '32'.repeat(32)), /different Lotus test network/);
  assert.throws(() => decodeRecoveryCode(code.slice(0, -1) + '!', checkpoint), /valid Vase recovery code/);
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

  console.log('Codex32 round trip, checkpoint and checksum rejection, encrypted restore, overwrite rejection and non-destructive archiveVault passed');
} finally {
  await server.close();
}
