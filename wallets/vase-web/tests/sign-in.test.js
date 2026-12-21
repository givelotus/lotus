import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  WalletConnectError,
  deriveSlip13Identity,
  formatUtcTimestamp,
  signAuthChallenge,
  verifyAuthSignature,
} from '@givelotus/browser-connect';
import { createAuthChallenge, verifyAuth } from '@givelotus/browser-connect/server';
import {
  clearSignInGrants,
  createSeedKeyAccess,
  createSignInGrantStore,
} from '../src/sign-in.js';
import {
  startExtensionApprovalSession,
  startOpenerAuthSession,
} from '../src/connect-session.js';

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function waitUntil(predicate, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('vase-web reproduces BOTH canonical 64-byte BIP-39 and 32-byte root32 golden vectors via @givelotus/browser-connect', () => {
  const vectors = [
    {
      seed: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f',
      origin: 'https://lotus.net',
      pubkey: '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
      nonce: '0123456789abcdef0123456789abcdef',
      signature:
        'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f',
    },
    {
      seed: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
      origin: 'https://example.org',
      pubkey: 'afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e',
      nonce: 'r0ot32_Test-Nonce_0123456789abcdef012345678',
      signature:
        'b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3',
    },
  ];
  for (const v of vectors) {
    const seed = fromHex(v.seed);
    const id = deriveSlip13Identity(seed, v.origin, 0);
    assert.equal(id.pubkey, v.pubkey);
    id.dispose();
    const signed = signAuthChallenge({
      seed,
      origin: v.origin,
      nonce: v.nonce,
      issuedAt: '2026-12-08T00:00:00Z',
      expiresAt: '2026-12-08T00:05:00Z',
      action: 'login',
      aux: new Uint8Array(32),
    });
    assert.equal(signed.scheme, BROWSER_CONNECT_AUTH_SCHEME);
    assert.equal(signed.signature, v.signature);
    assert.equal(verifyAuthSignature(signed), true);
  }
});

test('startOpenerAuthSession enforces #origin hint, isTrusted: true, async isUnlocked(), busy error, and keepWindowOpen on account_unsupported', async () => {
  const origin = 'https://app.example';
  const seed = new Uint8Array(32).fill(0x33);
  const storage = makeMemoryStorage();
  let unlocked = false;
  let closeInfo = null;
  let unsupportedErr = null;
  let state = '';
  const openerPosted = [];
  const listeners = new Set();

  const opener = {
    closed: false,
    postMessage: (msg, targetOrigin) => openerPosted.push({ msg, targetOrigin }),
  };
  const win = {
    opener,
    location: { hash: `#origin=${encodeURIComponent(origin)}` },
    addEventListener: (type, fn) => { if (type === 'message') listeners.add(fn); },
    removeEventListener: (type, fn) => { if (type === 'message') listeners.delete(fn); },
  };
  win.top = win;

  let approveResolve = null;
  const session = startOpenerAuthSession({
    win,
    getOptions: () => ({
      grants: createSignInGrantStore('a'.repeat(64), 'wallet-1', storage),
      keys: createSeedKeyAccess(() => (unlocked ? seed : null)),
      approve: () => new Promise((resolve) => { approveResolve = resolve; }),
    }),
    onState: (s) => { state = s; },
    onAccountUnsupported: (err) => { unsupportedErr = err; },
    onClose: (info) => { closeInfo = info; },
  });

  // wallet-ready sent ONLY to hintOrigin (never '*')
  assert.equal(openerPosted.length, 1);
  assert.equal(openerPosted[0].targetOrigin, origin);

  const ch = new MessageChannel();
  const received = [];
  ch.port1.start();
  ch.port1.onmessage = ({ data }) => received.push(data);

  // Untrusted isTrusted: false handshake-init MUST be ignored
  for (const fn of [...listeners]) {
    fn({
      isTrusted: false,
      source: opener,
      origin,
      ports: [ch.port2],
      data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
    });
  }
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(received.length, 0);

  // Trusted isTrusted: true handshake-init succeeds
  for (const fn of [...listeners]) {
    fn({
      isTrusted: true,
      source: opener,
      origin,
      ports: [ch.port2],
      data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
    });
  }
  await waitUntil(() => received[0]?.type === 'handshake-ack', 'handshake-ack');
  assert.equal(received[0]?.type, 'handshake-ack');

  // Locked wallet -> port.onmessage awaits async isUnlocked() and enters 'locked' state
  const challenge = createAuthChallenge({ origin });
  ch.port1.postMessage({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req-1',
    method: 'wallet_authenticate',
    nonce: challenge.nonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    action: challenge.action,
  });
  await waitUntil(() => state === 'locked', 'locked state');
  assert.equal(state, 'locked');

  // Concurrent second message while pending receives explicit 'busy' error
  ch.port1.postMessage({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req-busy',
    method: 'wallet_authenticate',
    nonce: challenge.nonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    action: challenge.action,
  });
  await waitUntil(() => received.some((m) => m.id === 'req-busy'), 'busy response');
  const busyMsg = received.find((m) => m.id === 'req-busy');
  assert.equal(busyMsg?.error?.code, 'busy');

  // Unlock and approve
  unlocked = true;
  session.notifyUnlocked();
  await waitUntil(() => approveResolve !== null, 'approve prompt');
  assert.ok(approveResolve);
  approveResolve({ approved: true, rememberOrigin: true });
  await waitUntil(
    () => received.some((m) => m.id === 'req-1') && closeInfo !== null,
    'auth response and session close',
  );

  const authMsg = received.find((m) => m.id === 'req-1');
  assert.ok(authMsg?.result);
  const verified = verifyAuth({ result: authMsg.result, challenge, origin });
  assert.equal(verified.pubkey, authMsg.result.pubkey);
  assert.equal(closeInfo?.keepWindowOpen, false);
  assert.equal(unsupportedErr, null);
  ch.port1.close();

  // Clear grants helper
  await clearSignInGrants('a'.repeat(64), 'wallet-1', storage);
  assert.equal((await createSignInGrantStore('a'.repeat(64), 'wallet-1', storage).list()).length, 0);
});

test('startOpenerAuthSession & startExtensionApprovalSession keep window open on account_unsupported', async () => {
  const origin = 'https://app.example';
  const listeners = new Set();
  const opener = { closed: false, postMessage: () => {} };
  const win = {
    opener,
    location: { hash: `#origin=${encodeURIComponent(origin)}` },
    addEventListener: (t, fn) => { if (t === 'message') listeners.add(fn); },
    removeEventListener: (t, fn) => { if (t === 'message') listeners.delete(fn); },
  };
  win.top = win;

  let closeInfo = null;
  let unsupportedErr = null;
  startOpenerAuthSession({
    win,
    getOptions: () => ({
      grants: createSignInGrantStore('b'.repeat(64), 'w1', makeMemoryStorage()),
      keys: {
        isUnlocked: async () => true,
        signChallenge: async () => {
          throw new WalletConnectError('account_unsupported', 'Recover Vase account.');
        },
      },
      approve: async () => ({ approved: true }),
    }),
    onAccountUnsupported: (err) => { unsupportedErr = err; },
    onClose: (info) => { closeInfo = info; },
  });

  const ch = new MessageChannel();
  const received = [];
  ch.port1.start();
  ch.port1.onmessage = ({ data }) => received.push(data);
  for (const fn of [...listeners]) {
    fn({
      isTrusted: true,
      source: opener,
      origin,
      ports: [ch.port2],
      data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
    });
  }
  await waitUntil(() => received[0]?.type === 'handshake-ack', 'handshake-ack');
  const challenge = createAuthChallenge({ origin });
  ch.port1.postMessage({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req-unsupported',
    method: 'wallet_authenticate',
    nonce: challenge.nonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    action: 'login',
  });
  await waitUntil(
    () => received.some((m) => m.id === 'req-unsupported') && closeInfo !== null,
    'account_unsupported response and close',
  );
  const errMsg = received.find((m) => m.id === 'req-unsupported');
  assert.equal(errMsg?.error?.code, 'account_unsupported');
  assert.equal(unsupportedErr?.code, 'account_unsupported');
  assert.equal(closeInfo?.keepWindowOpen, true);
  ch.port1.close();

  // Extension approval session connects to 'vase-approval' and propagates keepWindowOpen
  const runtimeSent = [];
  const runtimeListeners = [];
  const mockApi = {
    runtime: {
      connect: ({ name }) => {
        assert.equal(name, 'vase-approval');
        return {
          postMessage: (m) => runtimeSent.push(m),
          disconnect: () => {},
          onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
          onDisconnect: { addListener: () => {} },
        };
      },
    },
  };
  let extClose = null;
  startExtensionApprovalSession({
    api: mockApi,
    getOptions: () => ({
      grants: createSignInGrantStore('b'.repeat(64), 'w1', makeMemoryStorage()),
      keys: {
        isUnlocked: async () => true,
        signChallenge: async () => {
          throw new WalletConnectError('account_unsupported', 'Recover Vase account.');
        },
      },
      approve: async () => ({ approved: true }),
    }),
    onClose: (info) => { extClose = info; },
  });
  const now = Date.now();
  await runtimeListeners[0]({
    type: 'pending-requests',
    requests: [{
      id: 'ext-1',
      origin,
      request: {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'ext-1',
        method: 'wallet_authenticate',
        nonce: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345',
        issuedAt: formatUtcTimestamp(now),
        expiresAt: formatUtcTimestamp(now + 60_000),
        action: 'login',
      },
    }],
  });
  await waitUntil(() => runtimeSent.length > 0 && extClose !== null, 'extension approval close');
  assert.equal(runtimeSent[0]?.id, 'ext-1');
  assert.equal(runtimeSent[0]?.approved, false);
  assert.equal(runtimeSent[0]?.error?.code, 'account_unsupported');
  assert.equal(runtimeSent[0]?.keepWindowOpen, true);
  assert.equal(extClose?.keepWindowOpen, true);
});
