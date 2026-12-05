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
  const { encodeRecoveryCode, decodeRecoveryCode, encodeRecoveryShares, decodeRecoveryShares } = await server.ssrLoadModule('/src/recovery-code.js');
  const { archiveVault, backup, openVault, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
  const seed = new Uint8Array(32).fill(42);
  const password = 'Disposable test password';
  const checkpoint = '23'.repeat(32);
  const code = encodeRecoveryCode(seed, checkpoint);
  assert.match(code, /^ms10vases/);
  assert.deepEqual(decodeRecoveryCode(code, checkpoint), seed);
  assert.throws(() => decodeRecoveryCode(code, '32'.repeat(32)), /different Lotus test network/);
  assert.throws(() => decodeRecoveryCode(code.slice(0, -1) + '!', checkpoint), /valid Vase recovery code/);
  const shares = encodeRecoveryShares(seed, checkpoint, 2, 3, length => Uint8Array.from({ length }, (_, index) => (index * 7 + 13) & 255));
  assert.equal(shares.length, 3);
  assert.ok(shares.every(share => share.startsWith('ms12vase')));
  assert.deepEqual(decodeRecoveryShares(shares.slice(0, 2), checkpoint), seed);
  assert.throws(() => decodeRecoveryShares(shares.slice(0, 1), checkpoint), /at least 2 matching shares/);
  assert.throws(() => decodeRecoveryShares([shares[0], shares[0]], checkpoint), /invalid or inconsistent/);
  assert.throws(() => decodeRecoveryShares(shares.slice(0, 2), '32'.repeat(32)), /different Lotus test network/);
  const shareCheckpoint = '32'.repeat(32);
  const sharesForSecondNetwork = encodeRecoveryShares(seed, shareCheckpoint, 2, 3, length => Uint8Array.from({ length }, (_, index) => (index * 11 + 5) & 255));
  assert.deepEqual(await openVault(shareCheckpoint, password, 'recover-shares', sharesForSecondNetwork.slice(0, 2)), seed);
  assert.equal(vaultStatus(shareCheckpoint), 'unlock');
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

  console.log('Single-code and N-of-K Codex32 recovery, threshold and checkpoint rejection, encrypted restore, overwrite rejection and non-destructive archiveVault passed');
} finally {
  await server.close();
}
