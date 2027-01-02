import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { DEFAULT_PRF_DOMAIN_TAG, walletPrfInput } from '../dist/index.js';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  createPasskeyPrfCredential,
  extractCredentialIdBytes,
  extractPrfBytes,
  getPasskeyPrfAssertion,
  mapWebAuthnError,
  PasskeyPrfError,
  supportsPasskeyPrf,
  toArrayBuffer,
} from '../dist/browser.js';

const require = createRequire(import.meta.url);

function sampleBytes(len, seed = 1) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) out[i] = (seed + i * 7) & 0xff;
  return out;
}

function makeCrossRealmArrayBuffer(bytes) {
  const buf = vm.runInNewContext(`new Uint8Array(${JSON.stringify(Array.from(bytes))}).buffer`);
  assert.equal(buf instanceof ArrayBuffer, false, 'must be a cross-realm ArrayBuffer');
  assert.equal(Object.prototype.toString.call(buf), '[object ArrayBuffer]');
  return buf;
}

function withGlobalOverrides(overrides, fn) {
  const prev = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (value === undefined) {
      delete globalThis[key];
    } else {
      Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
      });
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, descriptor] of prev.entries()) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    });
}

test('extractPrfBytes accepts ArrayBuffer, cross-realm ArrayBuffer, ArrayBufferView, and plain 32-number Array', () => {
  const expected = sampleBytes(32, 0x21);

  // 1. Standard ArrayBuffer
  const fromAb = extractPrfBytes(toArrayBuffer(expected));
  assert.deepEqual(fromAb, expected);

  // 2. Cross-realm ArrayBuffer
  const fromCrossRealm = extractPrfBytes(makeCrossRealmArrayBuffer(expected));
  assert.deepEqual(fromCrossRealm, expected);

  // 3. Subarray Uint8Array view (non-zero byteOffset)
  const padded = new Uint8Array(40);
  padded.set(expected, 5);
  const view = padded.subarray(5, 37);
  const fromView = extractPrfBytes(view);
  assert.deepEqual(fromView, expected);
  // Returned copy is independent of the source buffer
  view[0] ^= 0xff;
  assert.equal(fromView[0], expected[0]);

  // 4. Plain 32-number Array (returned by some third-party credential managers)
  const fromPlainArray = extractPrfBytes(Array.from(expected));
  assert.deepEqual(fromPlainArray, expected);

  // 5. Rejects malformed, wrong-length, sparse, and prototype-inherited inputs
  const sparse = new Array(32);
  const inherited = new Array(31).fill(1);
  inherited.length = 32;
  Object.setPrototypeOf(inherited, Object.assign(Object.create(Array.prototype), { 31: 1 }));

  for (const invalid of [
    undefined,
    null,
    'not-bytes',
    {},
    new ArrayBuffer(16),
    new Uint8Array(31),
    new Uint8Array(33),
    new Array(31).fill(0),
    new Array(33).fill(0),
    sparse,
    inherited,
    [...new Array(31).fill(0), -1],
    [...new Array(31).fill(0), 256],
    [...new Array(31).fill(0), 1.5],
    [...new Array(31).fill(0), '1'],
  ]) {
    assert.equal(extractPrfBytes(invalid), undefined);
  }
});

test('extractCredentialIdBytes handles ArrayBuffer, cross-realm ArrayBuffer, view, plain array, and base64url fallback', () => {
  const idBytes = sampleBytes(16, 0x42);
  const idB64 = bytesToBase64Url(idBytes);

  assert.deepEqual(extractCredentialIdBytes({ rawId: toArrayBuffer(idBytes) }), idBytes);
  assert.deepEqual(extractCredentialIdBytes({ rawId: makeCrossRealmArrayBuffer(idBytes) }), idBytes);
  assert.deepEqual(extractCredentialIdBytes({ rawId: new Uint8Array(idBytes) }), idBytes);
  assert.deepEqual(extractCredentialIdBytes({ rawId: Array.from(idBytes) }), idBytes);
  assert.deepEqual(extractCredentialIdBytes({ rawId: new ArrayBuffer(0), id: idB64 }), idBytes);
  assert.deepEqual(extractCredentialIdBytes({ id: idB64 }), idBytes);
  assert.deepEqual(base64UrlToBytes(idB64), idBytes);

  for (const invalid of [null, undefined, {}, { rawId: new ArrayBuffer(0), id: '' }, { id: 'not+valid/base64' }]) {
    assert.throws(
      () => extractCredentialIdBytes(invalid),
      (err) => err instanceof PasskeyPrfError && err.code === 'failed',
    );
  }
});

test('supportsPasskeyPrf checks secure context, PublicKeyCredential, navigator.credentials, and Web Crypto', async () => {
  const fullEnv = {
    isSecureContext: true,
    PublicKeyCredential: function PublicKeyCredential() {},
    navigator: {
      credentials: {
        create: async () => null,
        get: async () => null,
      },
    },
  };

  await withGlobalOverrides(fullEnv, () => {
    assert.equal(supportsPasskeyPrf(), true);
  });

  await withGlobalOverrides({ ...fullEnv, isSecureContext: false }, () => {
    assert.equal(supportsPasskeyPrf(), false);
  });

  await withGlobalOverrides({ ...fullEnv, PublicKeyCredential: undefined }, () => {
    assert.equal(supportsPasskeyPrf(), false);
  });

  await withGlobalOverrides({ ...fullEnv, navigator: { credentials: { get: async () => null } } }, () => {
    assert.equal(supportsPasskeyPrf(), false);
  });
});

test('createPasskeyPrfCredential passes PRF salt/domainTag, excludeCredentialIds, and extracts plain-array PRF output', async () => {
  const rawId = sampleBytes(16, 0x10);
  const excludeId = sampleBytes(16, 0x90);
  const prfOut = sampleBytes(32, 0x77);
  const userId = sampleBytes(32, 0x05);
  let capturedOpts;

  const credentials = {
    async create(opts) {
      capturedOpts = opts;
      return {
        id: bytesToBase64Url(rawId),
        rawId: Array.from(rawId),
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { enabled: true, results: { first: Array.from(prfOut) } },
        }),
      };
    },
  };

  const created = await createPasskeyPrfCredential({
    rp: { id: 'wallet.lotus.net', name: 'Vase' },
    user: { id: userId, name: 'alice', displayName: 'Alice' },
    excludeCredentialIds: [excludeId],
    residentKey: 'preferred',
    timeout: 60_000,
    credentials,
  });

  assert.deepEqual(created.credentialId, rawId);
  assert.equal(created.prfEnabled, true);
  assert.deepEqual(created.prfOutput, prfOut);
  assert.equal(capturedOpts.publicKey.rp.id, 'wallet.lotus.net');
  assert.equal(capturedOpts.publicKey.authenticatorSelection.residentKey, 'preferred');
  assert.equal(capturedOpts.publicKey.authenticatorSelection.userVerification, 'required');
  assert.equal(capturedOpts.publicKey.timeout, 60_000);
  assert.equal(capturedOpts.publicKey.excludeCredentials.length, 1);
  assert.deepEqual(new Uint8Array(capturedOpts.publicKey.excludeCredentials[0].id), excludeId);

  const expectedSalt = await walletPrfInput(DEFAULT_PRF_DOMAIN_TAG);
  assert.deepEqual(new Uint8Array(capturedOpts.publicKey.extensions.prf.eval.first), expectedSalt);
});

test('getPasskeyPrfAssertion supports allowCredentialIds, omitAllowCredentials, prfEvalByCredential, and requirePrfOutput', async () => {
  const cred1 = sampleBytes(16, 0x31);
  const cred2 = sampleBytes(16, 0x32);
  const salt1 = sampleBytes(32, 0x41);
  const salt2 = sampleBytes(32, 0x42);
  const prfOut = sampleBytes(32, 0x88);
  const calls = [];

  const credentials = {
    async get(opts) {
      calls.push(opts);
      return {
        id: bytesToBase64Url(cred2),
        rawId: makeCrossRealmArrayBuffer(cred2),
        type: 'public-key',
        getClientExtensionResults: () => ({
          prf: { results: { first: makeCrossRealmArrayBuffer(prfOut) } },
        }),
      };
    },
  };

  // 1. With allowCredentialIds + prfEvalByCredential
  const res1 = await getPasskeyPrfAssertion({
    rpId: 'wallet.lotus.net',
    prfSalt: salt1,
    prfEvalByCredential: {
      [bytesToBase64Url(cred1)]: salt1,
      [bytesToBase64Url(cred2)]: salt2,
    },
    allowCredentialIds: [cred1, cred2],
    requirePrfOutput: true,
    credentials,
  });

  assert.deepEqual(res1.credentialId, cred2);
  assert.deepEqual(res1.prfOutput, prfOut);
  assert.equal(calls[0].publicKey.allowCredentials.length, 2);
  assert.deepEqual(
    new Uint8Array(calls[0].publicKey.extensions.prf.evalByCredential[bytesToBase64Url(cred2)].first),
    salt2,
  );

  // 2. With omitAllowCredentials: true (omits allowCredentials even when allowCredentialIds is supplied)
  await getPasskeyPrfAssertion({
    rpId: 'wallet.lotus.net',
    domainTag: 'custom.prf.domain:v2',
    allowCredentialIds: [cred1],
    omitAllowCredentials: true,
    credentials,
  });

  assert.equal(calls[1].publicKey.allowCredentials, undefined);
  assert.deepEqual(
    new Uint8Array(calls[1].publicKey.extensions.prf.eval.first),
    await walletPrfInput('custom.prf.domain:v2'),
  );

  // 3. requirePrfOutput throws PasskeyPrfError('prf') when PRF output is absent
  await assert.rejects(
    () =>
      getPasskeyPrfAssertion({
        rpId: 'wallet.lotus.net',
        requirePrfOutput: true,
        credentials: {
          async get() {
            return {
              id: bytesToBase64Url(cred1),
              rawId: toArrayBuffer(cred1),
              type: 'public-key',
              getClientExtensionResults: () => ({ prf: { enabled: false } }),
            };
          },
        },
      }),
    (err) => err instanceof PasskeyPrfError && err.code === 'prf',
  );
});

test('mapWebAuthnError and credential calls map cancellation, unsupported, and generic errors', async () => {
  assert.equal(mapWebAuthnError(new DOMException('aborted', 'NotAllowedError')).code, 'cancelled');
  assert.equal(mapWebAuthnError(new DOMException('aborted', 'AbortError')).code, 'cancelled');
  assert.equal(
    mapWebAuthnError({ cause: { name: 'NotAllowedError' } }).code,
    'cancelled',
  );
  assert.equal(mapWebAuthnError(new DOMException('sec', 'SecurityError')).code, 'unsupported');
  assert.equal(mapWebAuthnError(new DOMException('unsup', 'NotSupportedError')).code, 'unsupported');
  assert.equal(mapWebAuthnError(new Error('unexpected')).code, 'failed');

  await assert.rejects(
    () =>
      getPasskeyPrfAssertion({
        rpId: 'wallet.lotus.net',
        credentials: { async get() { return null; } },
      }),
    (err) => err instanceof PasskeyPrfError && err.code === 'cancelled',
  );

  await assert.rejects(
    () =>
      createPasskeyPrfCredential({
        rp: { id: 'wallet.lotus.net', name: 'Vase' },
        user: { id: sampleBytes(16, 1), name: 'a', displayName: 'A' },
        credentials: {
          async create() {
            throw new DOMException('cancelled', 'NotAllowedError');
          },
        },
      }),
    (err) => err instanceof PasskeyPrfError && err.code === 'cancelled',
  );
});

test('CJS browser build exports the same public helpers', () => {
  const cjs = require('../dist/cjs/browser.js');
  assert.equal(typeof cjs.supportsPasskeyPrf, 'function');
  assert.equal(typeof cjs.extractPrfBytes, 'function');
  assert.equal(typeof cjs.extractCredentialIdBytes, 'function');
  assert.equal(typeof cjs.createPasskeyPrfCredential, 'function');
  assert.equal(typeof cjs.getPasskeyPrfAssertion, 'function');
  assert.equal(typeof cjs.toArrayBuffer, 'function');
  assert.equal(typeof cjs.PasskeyPrfError, 'function');
});
