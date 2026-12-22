import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'vite';

function makeLocalStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(index) { return [...map.keys()][index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); },
  };
}

test('changeVaultPassword re-encrypts local vault in place and preserves exact seed', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeLocalStorage();
  const vite = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: new URL('../vite.live.config.js', import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false },
    logLevel: 'silent',
  });
  try {
    const vault = await vite.ssrLoadModule('/src/vault.js');
    const checkpoint = 'a'.repeat(64);
    const oldPw = 'initial-strong-password-1234';
    const newPw = 'rotated-strong-password-5678';

    const createdSeed = await vault.openVault(checkpoint, oldPw, 'create');
    const expectedHex = Buffer.from(createdSeed).toString('hex');

    // Wrong current password must fail without modifying stored ciphertext.
    const before = vault.backup(checkpoint);
    await assert.rejects(
      () => vault.changeVaultPassword(checkpoint, 'wrong-current-password', newPw),
      /Incorrect password/,
    );
    assert.equal(vault.backup(checkpoint), before);

    // Short new password must fail.
    await assert.rejects(
      () => vault.changeVaultPassword(checkpoint, oldPw, 'short'),
      /at least 12 characters/,
    );

    // Valid password change updates ciphertext and unlocks the exact same seed.
    await vault.changeVaultPassword(checkpoint, oldPw, newPw);
    assert.notEqual(vault.backup(checkpoint), before);

    await assert.rejects(
      () => vault.openVault(checkpoint, oldPw, 'unlock'),
      /Incorrect password/,
    );
    const unlockedSeed = await vault.openVault(checkpoint, newPw, 'unlock');
    assert.equal(Buffer.from(unlockedSeed).toString('hex'), expectedHex);
  } finally {
    await vite.close();
    globalThis.localStorage = prevStorage;
  }
});

test('AccountWalletPanel and WalletAccess expose Forgot password, reset warning, and local password change', () => {
  const panelSource = fs.readFileSync(new URL('../src/AccountWalletPanel.vue', import.meta.url), 'utf8');
  assert.match(panelSource, /lotus-account-forgot-password/);
  assert.match(panelSource, /requestPasswordReset/);
  assert.match(panelSource, /wallet will be lost unless you have your Recovery Code/i);

  const accessSource = fs.readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(accessSource, /changeVaultPassword/);
  assert.match(accessSource, /Change local wallet password/);
  assert.match(accessSource, /local-pw-submit/);

  const accountSdkSource = fs.readFileSync(new URL('../../../sdk/typescript/lotus-account/index.mjs', import.meta.url), 'utf8');
  assert.match(accountSdkSource, /requestPasswordReset:\s*email\s*=>\s*request\('request-password-reset'/);
});
