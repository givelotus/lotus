import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  clearLocalPasskeys,
  dismissPasskeyPrompt,
  enrollLocalPasskey,
  hasLocalPasskeys,
  isExtensionOriginProtocol,
  isPasskeyPromptDismissed,
  listLocalPasskeys,
  localPasskeyStorageKey,
  passkeyPromptDismissedKey,
  removeLocalPasskey,
  supportsPasskey,
  unlockWithLocalPasskey,
} from '../src/local-passkey.js';

const CHECKPOINT = 'a'.repeat(64);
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
    _map: map,
  };
}

function makePrfOutput(seedByte, saltBytes) {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = (seedByte ^ saltBytes[i] ^ (i * 17)) & 0xff;
  }
  return out;
}

function toBase64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

function withMockBrowser({ credentials, storage, hostname = 'wallet.lotus.net' }, fn) {
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const prevCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

  Object.defineProperty(globalThis, 'navigator', {
    value: { credentials },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'location', {
    value: { hostname },
    configurable: true,
    writable: true,
  });
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
      writable: true,
    });
  }

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
      else delete globalThis.navigator;
      if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
      else delete globalThis.localStorage;
      if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
      else delete globalThis.location;
      if (prevCrypto) Object.defineProperty(globalThis, 'crypto', prevCrypto);
    });
}

test('enrollLocalPasskey -> unlockWithLocalPasskey roundtrip preserves password vault', async () => {
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) seed[i] = i + 1;

  const rawId = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const credId = toBase64url(rawId);
  const storage = createMemoryStorage({ [VAULT_KEY]: '{"encrypted":"password-vault-intact"}' });

  let capturedCreateOpts;
  let capturedGetOpts;
  let resultAsByteArray = false;

  const credentials = {
    async create(opts) {
      capturedCreateOpts = opts;
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { enabled: true, results: { first: makePrfOutput(0x5a, salt).buffer } },
        }),
      };
    },
    async get(opts) {
      capturedGetOpts = opts;
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      const result = makePrfOutput(0x5a, salt);
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: resultAsByteArray ? Array.from(result) : result.buffer } },
        }),
      };
    },
  };

  await withMockBrowser({ credentials, storage, hostname: 'wallet.lotus.net' }, async () => {
    const enrolled = await enrollLocalPasskey(CHECKPOINT, seed, {
      label: 'MacBook Touch ID',
      walletName: 'Vase wallet abc123-def456',
    });

    assert.equal(enrolled.credentialId, credId);
    assert.equal(enrolled.label, 'MacBook Touch ID');
    assert.ok(Date.parse(enrolled.createdAt) > 0);

    // Verify WebAuthn create options
    assert.equal(capturedCreateOpts.publicKey.rp.id, 'wallet.lotus.net');
    assert.deepEqual(capturedCreateOpts.publicKey.authenticatorSelection, {
      residentKey: 'preferred',
      userVerification: 'required',
    });
    assert.equal(capturedCreateOpts.publicKey.extensions.prf.eval.first.byteLength, 32);

    // Password vault must remain completely untouched
    assert.equal(storage.getItem(VAULT_KEY), '{"encrypted":"password-vault-intact"}');

    // Stored record has required fields
    const stored = JSON.parse(storage.getItem(localPasskeyStorageKey(CHECKPOINT)));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].credentialId, credId);
    assert.equal(typeof stored[0].salt, 'string');
    assert.equal(typeof stored[0].iv, 'string');
    assert.equal(typeof stored[0].ciphertext, 'string');
    assert.equal(stored[0].label, 'MacBook Touch ID');
    assert.equal(stored[0].createdAt, enrolled.createdAt);

    assert.equal(hasLocalPasskeys(CHECKPOINT), true);
    assert.deepEqual(listLocalPasskeys(CHECKPOINT), [enrolled]);

    // Unlock roundtrip
    const unlocked = await unlockWithLocalPasskey(CHECKPOINT);
    assert.ok(unlocked instanceof Uint8Array);
    assert.equal(unlocked.byteLength, 32);
    assert.deepEqual(unlocked, seed);

    // Verify WebAuthn get options
    assert.equal(capturedGetOpts.publicKey.rpId, 'wallet.lotus.net');
    assert.equal(capturedGetOpts.publicKey.allowCredentials.length, 1);
    assert.equal(capturedGetOpts.publicKey.allowCredentials[0].type, 'public-key');
    assert.equal(toBase64url(capturedGetOpts.publicKey.allowCredentials[0].id), credId);
    assert.equal(toBase64url(capturedGetOpts.publicKey.extensions.prf.eval.first), stored[0].salt);

    // A password manager may return the same bytes as a plain array on unlock.
    resultAsByteArray = true;
    assert.deepEqual(await unlockWithLocalPasskey(CHECKPOINT), seed);
    assert.deepEqual(JSON.parse(storage.getItem(localPasskeyStorageKey(CHECKPOINT))), stored);
    assert.equal(storage.getItem(VAULT_KEY), '{"encrypted":"password-vault-intact"}');
  });
});

test('unlockWithLocalPasskey rejects wrong PRF output', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const rawId = webcrypto.getRandomValues(new Uint8Array(16));
  const credId = toBase64url(rawId);
  const storage = createMemoryStorage();

  const credentials = {
    async create(opts) {
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makePrfOutput(0x11, salt).buffer } },
        }),
      };
    },
    async get(opts) {
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      // Different PRF secret than enrollment
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makePrfOutput(0x99, salt).buffer } },
        }),
      };
    },
  };

  await withMockBrowser({ credentials, storage }, async () => {
    await enrollLocalPasskey(CHECKPOINT, seed, { label: 'YubiKey' });
    await assert.rejects(
      () => unlockWithLocalPasskey(CHECKPOINT),
      /Could not unlock wallet with this passkey/,
    );
  });
});

test('local passkeys reject missing or invalid PRF output', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const rawId = webcrypto.getRandomValues(new Uint8Array(16));
  const credId = toBase64url(rawId);
  const storage = createMemoryStorage();

  // 1. Missing PRF on create
  const noPrfCreate = {
    async create() {
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({}),
      };
    },
    async get() {
      throw new Error('should not be called');
    },
  };

  await withMockBrowser({ credentials: noPrfCreate, storage }, async () => {
    await assert.rejects(
      () => enrollLocalPasskey(CHECKPOINT, seed, { label: 'No PRF Key' }),
      /does not support WebAuthn PRF/,
    );
    assert.equal(hasLocalPasskeys(CHECKPOINT), false);
  });

  // 2. Valid create, then an absent or invalid byte array on get.
  let result;
  const invalidPrfOnGet = {
    async create(opts) {
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makePrfOutput(0x42, salt).buffer } },
        }),
      };
    },
    async get() {
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({ prf: result === undefined ? {} : { results: { first: result } } }),
      };
    },
  };

  await withMockBrowser({ credentials: invalidPrfOnGet, storage }, async () => {
    await enrollLocalPasskey(CHECKPOINT, seed, { label: 'Flaky Key' });
    const inheritedByte = new Array(31).fill(0);
    inheritedByte.length = 32;
    Object.setPrototypeOf(inheritedByte, Object.assign(Object.create(Array.prototype), { 31: 0 }));
    const malformed = [-1, 256, 0.5, '0'].map(byte => [...new Array(31).fill(0), byte]);
    for (const invalidResult of [undefined, new Array(31).fill(0), new Array(32), inheritedByte, ...malformed]) {
      result = invalidResult;
      await assert.rejects(
        () => unlockWithLocalPasskey(CHECKPOINT),
        /did not return the required PRF encryption key/,
      );
    }
  });
});

test('removeLocalPasskey and clearLocalPasskeys remove stored passkeys cleanly', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const rawId1 = webcrypto.getRandomValues(new Uint8Array(16));
  const rawId2 = webcrypto.getRandomValues(new Uint8Array(16));
  const credId1 = toBase64url(rawId1);
  const credId2 = toBase64url(rawId2);
  const storage = createMemoryStorage({ [VAULT_KEY]: '{"encrypted":"keep-me"}' });

  let createCall = 0;
  const credentials = {
    async create(opts) {
      createCall += 1;
      const rawId = createCall === 1 ? rawId1 : rawId2;
      const credId = createCall === 1 ? credId1 : credId2;
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makePrfOutput(createCall === 1 ? 0x21 : 0x22, salt).buffer } },
        }),
      };
    },
    async get(opts) {
      // Simulate user selecting the second passkey via evalByCredential
      const salt = new Uint8Array(opts.publicKey.extensions.prf.evalByCredential[credId2].first);
      return {
        id: credId2,
        rawId: rawId2.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makePrfOutput(0x22, salt).buffer } },
        }),
      };
    },
  };

  await withMockBrowser({ credentials, storage }, async () => {
    await enrollLocalPasskey(CHECKPOINT, seed, { label: 'Laptop' });
    await enrollLocalPasskey(CHECKPOINT, seed, { label: 'Security Key' });

    assert.equal(listLocalPasskeys(CHECKPOINT).length, 2);

    // Multi-passkey unlock picks credId2 via evalByCredential
    const unlocked = await unlockWithLocalPasskey(CHECKPOINT);
    assert.deepEqual(unlocked, seed);

    // Remove first passkey
    assert.equal(removeLocalPasskey(CHECKPOINT, credId1), true);
    assert.equal(removeLocalPasskey(CHECKPOINT, 'nonexistent'), false);
    const remaining = listLocalPasskeys(CHECKPOINT);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].credentialId, credId2);

    // Clear all passkeys
    clearLocalPasskeys(CHECKPOINT);
    assert.equal(hasLocalPasskeys(CHECKPOINT), false);
    assert.equal(storage.getItem(localPasskeyStorageKey(CHECKPOINT)), null);
    // Password vault is still untouched
    assert.equal(storage.getItem(VAULT_KEY), '{"encrypted":"keep-me"}');

    await assert.rejects(
      () => unlockWithLocalPasskey(CHECKPOINT),
      /No local passkey is enrolled/,
    );
  });
});

test('user cancellation produces clear fallback errors', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const rawId = webcrypto.getRandomValues(new Uint8Array(16));
  const credId = toBase64url(rawId);
  const storage = createMemoryStorage();

  const cancelOnCreate = {
    async create() {
      throw new DOMException('The operation was aborted.', 'NotAllowedError');
    },
  };

  await withMockBrowser({ credentials: cancelOnCreate, storage }, async () => {
    await assert.rejects(
      () => enrollLocalPasskey(CHECKPOINT, seed, { label: 'Cancelled' }),
      /cancelled/,
    );
  });

  const cancelOnGet = {
    async create(opts) {
      const salt = new Uint8Array(opts.publicKey.extensions.prf.eval.first);
      return {
        id: credId,
        rawId: rawId.buffer,
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makePrfOutput(0x77, salt).buffer } },
        }),
      };
    },
    async get() {
      throw new DOMException('User cancelled', 'NotAllowedError');
    },
  };

  await withMockBrowser({ credentials: cancelOnGet, storage }, async () => {
    await enrollLocalPasskey(CHECKPOINT, seed, { label: 'Touch ID' });
    await assert.rejects(
      () => unlockWithLocalPasskey(CHECKPOINT),
      /Passkey unlock was cancelled/,
    );
  });
});

test('passkey prompt dismissal persists per checkpoint in localStorage', () => {
  const storage = createMemoryStorage();
  assert.equal(isPasskeyPromptDismissed(CHECKPOINT, storage), false);
  dismissPasskeyPrompt(CHECKPOINT, storage);
  assert.equal(isPasskeyPromptDismissed(CHECKPOINT, storage), true);
  assert.equal(storage.getItem(passkeyPromptDismissedKey(CHECKPOINT)), '1');
  assert.equal(isPasskeyPromptDismissed('other-checkpoint', storage), false);
});

test('local passkeys are disabled on browser extension origins', async () => {
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const storage = createMemoryStorage();
  const prevPkc = Object.getOwnPropertyDescriptor(globalThis, 'PublicKeyCredential');
  Object.defineProperty(globalThis, 'PublicKeyCredential', {
    value: function PublicKeyCredential() {},
    configurable: true,
    writable: true,
  });

  try {
    for (const protocol of ['moz-extension:', 'chrome-extension:', 'safari-web-extension:']) {
      assert.equal(isExtensionOriginProtocol(protocol), true);
      const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
      const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'location', {
        value: { protocol, hostname: 'extension-id' },
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'navigator', {
        value: { credentials: { create: async () => {}, get: async () => {} } },
        configurable: true,
        writable: true,
      });
      try {
        assert.equal(supportsPasskey(), false);
        await assert.rejects(
          () => enrollLocalPasskey(CHECKPOINT, seed, { storage }),
          /not supported in browser extensions/,
        );
        await assert.rejects(
          () => unlockWithLocalPasskey(CHECKPOINT, { storage }),
          /not supported in browser extensions/,
        );
      } finally {
        if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
        else delete globalThis.location;
        if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
        else delete globalThis.navigator;
      }
    }

    assert.equal(isExtensionOriginProtocol('https:'), false);
    assert.equal(isExtensionOriginProtocol('http:'), false);
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const prevSecureContext = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'https:', hostname: 'wallet.lotus.net' },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: { credentials: { create: async () => {}, get: async () => {} } },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'isSecureContext', {
      value: true,
      configurable: true,
      writable: true,
    });
    try {
      assert.equal(supportsPasskey(), true);
      Object.defineProperty(globalThis, 'isSecureContext', {
        value: false,
        configurable: true,
        writable: true,
      });
      assert.equal(supportsPasskey(), false);
    } finally {
      if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
      else delete globalThis.location;
      if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
      else delete globalThis.navigator;
      if (prevSecureContext) Object.defineProperty(globalThis, 'isSecureContext', prevSecureContext);
      else delete globalThis.isSecureContext;
    }
  } finally {
    if (prevPkc) Object.defineProperty(globalThis, 'PublicKeyCredential', prevPkc);
    else delete globalThis.PublicKeyCredential;
  }
});
