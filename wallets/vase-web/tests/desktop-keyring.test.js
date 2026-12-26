import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import { fixtureIdentity } from './connect-fixture.js';
import {
  deleteDesktopKek,
  desktopKeyringSlot,
  getDesktopKek,
  getOrCreateDesktopKek,
  isDesktopKeyringAvailable,
  isTauriOrigin,
  isValidDesktopKeyringSlot,
} from '../src/desktop-keyring.js';
import {
  enrollLocalPasskey,
  hasLocalPasskeys,
  listLocalPasskeys,
  localPasskeyStorageKey,
  supportsPasskey,
  unlockWithLocalPasskey,
} from '../src/local-passkey.js';

const CHECKPOINT = 'b'.repeat(64);
const VAULT_KEY = `vase-vault:1:${CHECKPOINT}`;

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createMockTauriKeyring({ available = true } = {}) {
  const store = new Map();
  const calls = [];
  const invoke = async (cmd, args = {}) => {
    calls.push({ cmd, args });
    if (cmd === 'keyring_is_available') return available;
    if (!available) throw new Error('OS keyring is unavailable');
    if (cmd === 'keyring_get_or_create_kek') {
      assert.ok(isValidDesktopKeyringSlot(args.slot), `invalid slot: ${args.slot}`);
      if (!store.has(args.slot)) {
        const kek = webcrypto.getRandomValues(new Uint8Array(32));
        store.set(args.slot, Buffer.from(kek).toString('base64url'));
      }
      return store.get(args.slot);
    }
    if (cmd === 'keyring_get_kek') {
      assert.ok(isValidDesktopKeyringSlot(args.slot), `invalid slot: ${args.slot}`);
      return store.has(args.slot) ? store.get(args.slot) : null;
    }
    if (cmd === 'keyring_delete_kek') {
      assert.ok(isValidDesktopKeyringSlot(args.slot), `invalid slot: ${args.slot}`);
      return store.delete(args.slot);
    }
    throw new Error(`Unexpected command: ${cmd}`);
  };
  return { invoke, store, calls };
}

function withTauriGlobals({ location, tauriInvoke, credentials }, fn) {
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const prevTauri = Object.getOwnPropertyDescriptor(globalThis, '__TAURI_INTERNALS__');
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  Object.defineProperty(globalThis, 'location', {
    value: location,
    configurable: true,
    writable: true,
  });
  if (tauriInvoke !== undefined) {
    Object.defineProperty(globalThis, '__TAURI_INTERNALS__', {
      value: tauriInvoke ? { invoke: tauriInvoke } : undefined,
      configurable: true,
      writable: true,
    });
  } else {
    delete globalThis.__TAURI_INTERNALS__;
  }
  if (credentials !== undefined) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { credentials },
      configurable: true,
      writable: true,
    });
  }

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
      else delete globalThis.location;
      if (prevTauri) Object.defineProperty(globalThis, '__TAURI_INTERNALS__', prevTauri);
      else delete globalThis.__TAURI_INTERNALS__;
      if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
      else delete globalThis.navigator;
    });
}

test('isTauriOrigin detects tauri: protocol, tauri.localhost host, and __TAURI_INTERNALS__', () => {
  assert.equal(isTauriOrigin({ protocol: 'tauri:', hostname: 'localhost' }, {}), true);
  assert.equal(isTauriOrigin({ protocol: 'http:', hostname: 'tauri.localhost' }, {}), true);
  assert.equal(isTauriOrigin({ protocol: 'https:', hostname: 'tauri.localhost' }, {}), true);
  assert.equal(isTauriOrigin({ protocol: 'https:', hostname: 'wallet.lotus.net' }, { __TAURI_INTERNALS__: { invoke: () => {} } }), true);
  assert.equal(isTauriOrigin({ protocol: 'https:', hostname: 'wallet.lotus.net' }, {}), false);
});

test('desktopKeyringSlot always produces a strict allowlisted device-kek slot', async () => {
  const hexSlot = await desktopKeyringSlot(CHECKPOINT, webcrypto);
  assert.equal(hexSlot, `device-kek:${CHECKPOINT}`);
  assert.equal(isValidDesktopKeyringSlot(hexSlot), true);

  const nonHexSlot = await desktopKeyringSlot('regtest-custom-checkpoint', webcrypto);
  assert.equal(isValidDesktopKeyringSlot(nonHexSlot), true);
  assert.match(nonHexSlot, /^device-kek:[a-f0-9]{64}$/);

  assert.equal(isValidDesktopKeyringSlot('device-kek:../bad'), false);
  assert.equal(isValidDesktopKeyringSlot('arbitrary-key'), false);
});

test('supportsPasskey on Tauri origins uses IPC presence instead of WebAuthn', async () => {
  const mock = createMockTauriKeyring({ available: true });
  await withTauriGlobals(
    { location: { protocol: 'tauri:', hostname: 'localhost' }, tauriInvoke: mock.invoke },
    () => {
      assert.equal(supportsPasskey(), true);
    },
  );
  await withTauriGlobals(
    { location: { protocol: 'http:', hostname: 'tauri.localhost' }, tauriInvoke: null },
    () => {
      assert.equal(supportsPasskey(), false);
    },
  );
});

test('Tauri enroll -> unlock roundtrip uses native keyring KEK without touching WebAuthn or password vault', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const storage = createMemoryStorage({ [VAULT_KEY]: '{"encrypted":"password-vault-intact"}' });
  const mock = createMockTauriKeyring({ available: true });
  let webAuthnTouched = false;
  const credentials = {
    async create() {
      webAuthnTouched = true;
      throw new Error('WebAuthn must not be called on Tauri origins');
    },
    async get() {
      webAuthnTouched = true;
      throw new Error('WebAuthn must not be called on Tauri origins');
    },
  };

  await withTauriGlobals(
    {
      location: { protocol: 'tauri:', hostname: 'localhost' },
      tauriInvoke: mock.invoke,
      credentials,
    },
    async () => {
      const enrolled = await enrollLocalPasskey(CHECKPOINT, seed, {
        label: 'macOS Keychain',
        storage,
        cryptoImpl: webcrypto,
      });
      assert.equal(webAuthnTouched, false);
      assert.equal(enrolled.label, 'macOS Keychain');
      assert.match(enrolled.credentialId, /^desktop-keyring-[a-f0-9]{16}$/);
      assert.equal(hasLocalPasskeys(CHECKPOINT, { storage }), true);
      assert.equal(listLocalPasskeys(CHECKPOINT, { storage }).length, 1);

      // Stored envelope contains ciphertext, not raw seed, and password vault is untouched.
      const stored = JSON.parse(storage.getItem(localPasskeyStorageKey(CHECKPOINT)));
      assert.equal(stored[0].kind, 'desktop-keyring');
      assert.equal(stored[0].slot, `device-kek:${CHECKPOINT}`);
      assert.equal(storage.getItem(VAULT_KEY), '{"encrypted":"password-vault-intact"}');

      const unlocked = await unlockWithLocalPasskey(CHECKPOINT, {
        storage,
        cryptoImpl: webcrypto,
      });
      assert.equal(webAuthnTouched, false);
      assert.deepEqual(unlocked, seed);

      // Tampering with KEK in OS keyring fails AES-GCM decryption cleanly.
      mock.store.set(
        `device-kek:${CHECKPOINT}`,
        Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
      );
      await assert.rejects(
        () => unlockWithLocalPasskey(CHECKPOINT, { storage, cryptoImpl: webcrypto }),
        /Could not unlock wallet with the OS keychain\. Use your wallet password instead\./,
      );
    },
  );
});

test('unavailable OS keyring falls back cleanly to password unlock messaging', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const storage = createMemoryStorage();
  const unavailable = createMockTauriKeyring({ available: false });

  await withTauriGlobals(
    { location: { protocol: 'http:', hostname: 'tauri.localhost' }, tauriInvoke: unavailable.invoke },
    async () => {
      assert.equal(await isDesktopKeyringAvailable(), false);
      await assert.rejects(
        () => enrollLocalPasskey(CHECKPOINT, seed, { storage, cryptoImpl: webcrypto }),
        /OS keychain unlock is unavailable on this system\. Your wallet password still works\./,
      );
      await assert.rejects(
        () => unlockWithLocalPasskey(CHECKPOINT, { storage, cryptoImpl: webcrypto }),
        /OS keychain unlock is unavailable on this system\. Use your wallet password instead\./,
      );
    },
  );
});

test('low-level desktop keyring helpers roundtrip and delete KEK', async () => {
  const mock = createMockTauriKeyring({ available: true });
  const slot = 'device-kek:0123456789abcdef';
  assert.equal(await isDesktopKeyringAvailable({ tauriInvoke: mock.invoke }), true);
  assert.equal(await getDesktopKek(slot, { tauriInvoke: mock.invoke }), null);

  const created = await getOrCreateDesktopKek(slot, { tauriInvoke: mock.invoke });
  assert.equal(created.byteLength, 32);
  const fetched = await getDesktopKek(slot, { tauriInvoke: mock.invoke });
  assert.deepEqual(fetched, created);

  assert.equal(await deleteDesktopKek(slot, { tauriInvoke: mock.invoke }), true);
  assert.equal(await getDesktopKek(slot, { tauriInvoke: mock.invoke }), null);
});

test('walletOrigin and walletCheckpoint work cleanly on tauri://localhost and http://tauri.localhost', async () => {
  const identity = fixtureIdentity();
  for (const originUrl of ['tauri://localhost/index.html', 'http://tauri.localhost/index.html']) {
    const prevWalletOrigin = process.env.VITE_VASE_WALLET_ORIGIN;
    process.env.VITE_VASE_WALLET_ORIGIN = 'https://wallet.lotus.net';
    const vite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true },
      server: { middlewareMode: true, hmr: false, watch: null },
      define: { __VASE_REGTEST_CAPTURE__: 'null' },
    });
    try {
      await withTauriGlobals(
        { location: new URL(originUrl), tauriInvoke: null },
        async () => {
          const mod = await vite.ssrLoadModule('/src/wallet-profile.js');
          assert.equal(mod.isDesktopOrigin, true, `expected isDesktopOrigin=true for ${originUrl}`);
          assert.equal(mod.isExtensionOrigin, false);
          assert.equal(mod.isStandaloneOrigin, true);
          assert.equal(mod.sharedAccountWallet, false);
          assert.equal(mod.walletOrigin, 'https://wallet.lotus.net');

          const fetched = [];
          const checkpoint = await mod.walletCheckpoint({
            fetchImpl: async (url, init) => {
              fetched.push({ url, init });
              return Response.json(identity);
            },
          });
          assert.equal(checkpoint.hash, identity.checkpoint.hash);
          assert.deepEqual(
            fetched.map(req => req.url),
            ['https://wallet.lotus.net/node-profile'],
          );
        },
      );
    } finally {
      await vite.close();
      if (prevWalletOrigin === undefined) delete process.env.VITE_VASE_WALLET_ORIGIN;
      else process.env.VITE_VASE_WALLET_ORIGIN = prevWalletOrigin;
    }
  }
});
