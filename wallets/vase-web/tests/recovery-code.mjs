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
  const { openVault, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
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
  console.log('Codex32 round trip, checkpoint and checksum rejection, encrypted restore and overwrite rejection passed');
} finally {
  await server.close();
}
