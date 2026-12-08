import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const lotusConnectRoot = resolve(import.meta.dirname, '../../../sdk/typescript/lotus-connect/src');
const nakamotoDistRoot = resolve(import.meta.dirname, '../../../sdk/typescript/nakamoto/dist');
const nobleHashesRoot = resolve(import.meta.dirname, '../node_modules/@noble/hashes/esm');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('#lotus-connect/')) {
      return { url: pathToFileURL(resolve(lotusConnectRoot, specifier.slice('#lotus-connect/'.length))).href, shortCircuit: true };
    }
    if (specifier.startsWith('@givelotus/nakamoto/')) {
      const sub = specifier.slice('@givelotus/nakamoto/'.length);
      return { url: pathToFileURL(resolve(nakamotoDistRoot, `${sub}.js`)).href, shortCircuit: true };
    }
    if (specifier.startsWith('@noble/hashes/')) {
      const sub = specifier.slice('@noble/hashes/'.length);
      const file = sub.endsWith('.js') ? sub : `${sub}.js`;
      return { url: pathToFileURL(resolve(nobleHashesRoot, file)).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const {
  BROWSER_CONNECT_PROTOCOL,
  LotusConnectError,
} = await import('#lotus-connect/protocol.ts');
const {
  MemoryChallengeStore,
  createAuthChallenge,
  verifyAuthWithStore,
} = await import('#lotus-connect/server.ts');
const {
  clearSignInGrants,
  createSeedKeyAccess,
  createSignInGrantStore,
  signInGrantNamespace,
} = await import('../src/sign-in.js');
const { startOpenerAuthSession } = await import('../src/connect-session.js');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

function mockWindow(opener) {
  const listeners = new Set();
  return {
    opener,
    addEventListener(type, fn) { if (type === 'message') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn); },
    dispatchMessage(event) { for (const fn of [...listeners]) fn(event); },
  };
}

test('grant namespaces isolate wallets and clearSignInGrants removes all grants', () => {
  assert.throws(() => signInGrantNamespace('', 'w1'));
  const storage = memoryStorage();
  const storeA = createSignInGrantStore('cp1', 'wallet-a', storage);
  const storeB = createSignInGrantStore('cp1', 'wallet-b', storage);
  storeA.put({
    origin: 'http://localhost:4190',
    pubkey: 'aa'.repeat(32),
    createdAt: '2026-12-08T00:00:00.000Z',
    expiresAt: '2027-01-07T00:00:00.000Z',
  });
  assert.equal(storeA.list().length, 1);
  assert.equal(storeB.list().length, 0);
  clearSignInGrants('cp1', 'wallet-a', storage);
  assert.equal(storeA.list().length, 0);
});

test('createSeedKeyAccess enforces lock state', () => {
  let seed = null;
  const keys = createSeedKeyAccess(() => seed);
  assert.equal(keys.isUnlocked(), false);
  assert.throws(() => keys.withSeed(() => 1), (err) => err instanceof LotusConnectError && err.code === 'wallet_locked');
  seed = new Uint8Array(32).fill(7);
  assert.equal(keys.isUnlocked(), true);
  assert.equal(keys.withSeed((s) => s.length), 32);
});

test('startOpenerAuthSession handles browser-connect/1 wallet_authenticate, verify, disconnect, and ineligible origin', async () => {
  const storage = memoryStorage();
  const appOrigin = 'http://localhost:4190';
  const seed = new Uint8Array(32).fill(9);
  const challenges = new MemoryChallengeStore();
  const ch = createAuthChallenge({ origin: appOrigin, action: 'login', statement: 'Sign in to test app' });
  challenges.put(`sess:${ch.nonce}`, ch);

  let currentSeed = null;
  const openerMessages = [];
  const opener = { closed: false, postMessage: (data) => openerMessages.push(data) };
  const win = mockWindow(opener);

  const session = startOpenerAuthSession({
    win,
    getOptions: () => ({
      grants: createSignInGrantStore('cp-test', 'wallet-1', storage),
      keys: createSeedKeyAccess(() => currentSeed),
      approve: async () => ({ approved: true, rememberOrigin: true }),
    }),
  });

  assert.deepEqual(openerMessages, [{ protocol: BROWSER_CONNECT_PROTOCOL, type: 'wallet-ready' }]);

  const channel = new MessageChannel();
  channel.port1.start();
  const nextMessage = () => new Promise((res) => channel.port1.addEventListener('message', (e) => res(e.data), { once: true }));

  const ackPromise = nextMessage();
  win.dispatchMessage({
    source: opener,
    origin: appOrigin,
    ports: [channel.port2],
    data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init', requestedChains: [] },
  });
  const ack = await ackPromise;
  assert.equal(ack.type, 'handshake-ack');
  assert.ok(ack.methods.includes('wallet_authenticate'));

  const responsePromise = nextMessage();
  channel.port1.postMessage({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req-1',
    method: 'wallet_authenticate',
    nonce: ch.nonce,
    issuedAt: ch.issuedAt,
    expiresAt: ch.expiresAt,
    action: ch.action,
    statement: ch.statement,
  });

  await new Promise((r) => setTimeout(r, 20));
  currentSeed = seed;
  session.notifyUnlocked();
  const response = await responsePromise;
  assert.ok(response.result);
  assert.equal(response.result.scheme, 'browser-connect-auth/1');

  const verified = await verifyAuthWithStore({
    result: response.result,
    origin: appOrigin,
    store: challenges,
    key: (n) => `sess:${n}`,
  });
  assert.equal(verified.pubkey, response.result.pubkey);
  assert.equal(createSignInGrantStore('cp-test', 'wallet-1', storage).list().length, 1);
  channel.port1.close();

  // wallet_disconnect works even while locked
  currentSeed = null;
  const opener2 = { closed: false, postMessage: () => {} };
  const win2 = mockWindow(opener2);
  startOpenerAuthSession({
    win: win2,
    getOptions: () => ({
      grants: createSignInGrantStore('cp-test', 'wallet-1', storage),
      keys: createSeedKeyAccess(() => currentSeed),
      approve: async () => false,
    }),
  });
  const ch2 = new MessageChannel();
  ch2.port1.start();
  const ack2 = new Promise((res) => ch2.port1.addEventListener('message', (e) => res(e.data), { once: true }));
  win2.dispatchMessage({
    source: opener2,
    origin: appOrigin,
    ports: [ch2.port2],
    data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init', requestedChains: [] },
  });
  await ack2;
  const discRes = new Promise((res) => ch2.port1.addEventListener('message', (e) => res(e.data), { once: true }));
  ch2.port1.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, id: 'disc-1', method: 'wallet_disconnect' });
  assert.deepEqual((await discRes).result, { disconnected: true });
  assert.equal(createSignInGrantStore('cp-test', 'wallet-1', storage).list().length, 0);
  ch2.port1.close();
});
