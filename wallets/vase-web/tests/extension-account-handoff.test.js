import test from 'node:test';
import assert from 'node:assert/strict';
import { startVite } from './vite-server.mjs';
import {
  ACCOUNT_HANDOFF_CHANNEL,
  ACCOUNT_NONCE_TTL_MS,
  ACCOUNT_SESSION_STORAGE_KEY,
  ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY,
  NODE_PROFILE_CACHE_PREFIX,
  createBackgroundController,
} from '../extension/background.js';
import {
  completeExtensionAccountHandoff,
  decodeUnlockCredential,
  encodeUnlockCredential,
  readPendingExtAuthNonce,
  stripExtAuthFromUrl,
} from '../src/extension-account-handoff.js';
import { fixtureIdentity } from './connect-fixture.js';

function createMockExtensionApi({ runtimeId = 'vase-ext-test-id' } = {}) {
  const sessionStore = new Map();
  const localStore = new Map();
  const messageListeners = [];
  const installedListeners = [];
  const startupListeners = [];
  const alarmListeners = [];
  const createdTabs = [];
  const sentMessages = [];

  const api = {
    runtime: {
      id: runtimeId,
      getURL: (p = '') => `chrome-extension://${runtimeId}/${p}`,
      onConnect: { addListener() {} },
      onMessage: {
        addListener(fn) {
          messageListeners.push(fn);
        },
      },
      onInstalled: {
        addListener(fn) {
          installedListeners.push(fn);
        },
      },
      onStartup: {
        addListener(fn) {
          startupListeners.push(fn);
        },
      },
      sendMessage(msg) {
        sentMessages.push(msg);
        return Promise.resolve({ ok: true });
      },
    },
    tabs: {
      onRemoved: { addListener() {} },
      onReplaced: { addListener() {} },
      onUpdated: { addListener() {} },
      async create(opts) {
        createdTabs.push(opts);
        return { id: createdTabs.length, ...opts };
      },
      async query() {
        return [];
      },
    },
    alarms: {
      create() {},
      onAlarm: {
        addListener(fn) {
          alarmListeners.push(fn);
        },
      },
    },
    storage: {
      session: {
        async get(key) {
          if (typeof key === 'string') {
            return sessionStore.has(key) ? { [key]: sessionStore.get(key) } : {};
          }
          return Object.fromEntries(sessionStore.entries());
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) sessionStore.delete(k);
        },
      },
      local: {
        async get(key) {
          if (typeof key === 'string') {
            return localStore.has(key) ? { [key]: localStore.get(key) } : {};
          }
          return Object.fromEntries(localStore.entries());
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) localStore.set(k, v);
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) localStore.delete(k);
        },
      },
    },
  };

  async function dispatchMessage(message, sender) {
    return new Promise((resolve) => {
      let responded = false;
      const sendResponse = (res) => {
        if (responded) return;
        responded = true;
        resolve(res);
      };
      for (const listener of messageListeners) {
        const keepOpen = listener(message, sender, sendResponse);
        if (keepOpen === true) return;
        if (responded) return;
      }
      if (!responded) resolve(undefined);
    });
  }

  return {
    api,
    sessionStore,
    localStore,
    createdTabs,
    sentMessages,
    dispatchMessage,
    triggerInstalled: () => installedListeners.forEach((fn) => fn()),
  };
}

test('background handoff accepts valid walletOrigin + single-use nonce and rejects wrong origin, replay, expired nonce, and non-extension get-session', async () => {
  let clock = 1_700_000_000_000;
  const walletOrigin = 'https://wallet.lotus.net';
  const mock = createMockExtensionApi();
  let byteFill = 1;
  createBackgroundController(mock.api, {
    walletOrigin,
    now: () => clock,
    randomBytes: (len) => new Uint8Array(len).fill(byteFill++),
  });

  const popupSender = { id: mock.api.runtime.id, url: `chrome-extension://${mock.api.runtime.id}/index.html` };
  const walletTabSender = {
    id: mock.api.runtime.id,
    frameId: 0,
    origin: walletOrigin,
    url: `${walletOrigin}/?extAuth=abc`,
    tab: { id: 10 },
  };
  const evilTabSender = {
    id: mock.api.runtime.id,
    frameId: 0,
    origin: 'https://evil.example',
    url: 'https://evil.example/',
    tab: { id: 11 },
  };
  const validAssertion = {
    accountId: '11111111-1111-4111-8111-111111111111',
    sessionId: '22222222-2222-4222-8222-222222222222',
    credentialEpoch: 1,
    token: 'bearer-token-valid-abc123',
    expiresAt: new Date(clock + 300_000).toISOString(),
  };

  // 1. start-login from content script is rejected
  const unauthStart = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'start-login' },
    walletTabSender,
  );
  assert.equal(unauthStart.ok, false);

  // 2. start-login from popup generates nonce and opens walletOrigin/?extAuth=<nonce>
  const started = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'start-login' },
    popupSender,
  );
  assert.equal(started.ok, true);
  assert.match(started.nonce, /^[0-9a-f]{64}$/);
  assert.equal(mock.createdTabs.length, 1);
  assert.equal(mock.createdTabs[0].url, `${walletOrigin}/?extAuth=${started.nonce}`);

  // 3. complete-login from wrong origin is rejected (and does not consume the nonce)
  const wrongOriginRes = await mock.dispatchMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'complete-login',
      nonce: started.nonce,
      assertion: validAssertion,
    },
    evilTabSender,
  );
  assert.equal(wrongOriginRes.ok, false);

  // 4. complete-login from subframe (frameId !== 0) is rejected
  const subframeRes = await mock.dispatchMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'complete-login',
      nonce: started.nonce,
      assertion: validAssertion,
    },
    { ...walletTabSender, frameId: 2 },
  );
  assert.equal(subframeRes.ok, false);

  // 5. complete-login from valid walletOrigin with matching nonce succeeds
  const completed = await mock.dispatchMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'complete-login',
      nonce: started.nonce,
      assertion: validAssertion,
    },
    walletTabSender,
  );
  assert.equal(completed.ok, true);
  assert.deepEqual(mock.sessionStore.get(ACCOUNT_SESSION_STORAGE_KEY), validAssertion);
  assert.equal(mock.localStore.size, 0, 'session assertion must NEVER be persisted to storage.local');
  assert.ok(
    mock.sentMessages.some(
      (m) => m?.channel === ACCOUNT_HANDOFF_CHANNEL && m?.type === 'session-updated',
    ),
  );

  // 6. Replaying the same nonce is rejected (single-use!)
  const replayed = await mock.dispatchMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'complete-login',
      nonce: started.nonce,
      assertion: validAssertion,
    },
    walletTabSender,
  );
  assert.equal(replayed.ok, false);

  // 7. get-session from content script is rejected
  const contentGet = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'get-session' },
    walletTabSender,
  );
  assert.equal(contentGet.ok, false);

  // 8. get-session from popup returns the stored assertion
  const popupGet = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'get-session' },
    popupSender,
  );
  assert.equal(popupGet.ok, true);
  assert.deepEqual(popupGet.session, validAssertion);

  // 9. clear-session from content script is rejected; from popup succeeds
  const contentClear = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'clear-session' },
    walletTabSender,
  );
  assert.equal(contentClear.ok, false);
  const popupClear = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'clear-session' },
    popupSender,
  );
  assert.equal(popupClear.ok, true);
  assert.equal(mock.sessionStore.has(ACCOUNT_SESSION_STORAGE_KEY), false);

  // 10. Expired nonce (> 5 min TTL) is rejected
  const started2 = await mock.dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'start-login' },
    popupSender,
  );
  assert.equal(started2.ok, true);
  clock += ACCOUNT_NONCE_TTL_MS + 1_000;
  const expiredRes = await mock.dispatchMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'complete-login',
      nonce: started2.nonce,
      assertion: { ...validAssertion, expiresAt: new Date(clock + 300_000).toISOString() },
    },
    walletTabSender,
  );
  assert.equal(expiredRes.ok, false);
});

test('background prefetchNodeProfile caches /node-profile payload into storage.session', async () => {
  const clock = 1_700_000_000_000;
  const walletOrigin = 'https://wallet.lotus.net';
  const mock = createMockExtensionApi();
  const sampleIdentity = fixtureIdentity();
  const fetchedUrls = [];
  const controller = createBackgroundController(mock.api, {
    walletOrigin,
    now: () => clock,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      return Response.json(sampleIdentity);
    },
  });

  const ok = await controller.prefetchNodeProfile();
  assert.equal(ok, true);
  assert.deepEqual(fetchedUrls, [`${walletOrigin}/node-profile`]);
  const cached = mock.sessionStore.get(`${NODE_PROFILE_CACHE_PREFIX}${walletOrigin}/node-profile`);
  assert.deepEqual(cached, { identity: sampleIdentity, cachedAt: clock });
});

test('walletCheckpoint in extension mode serves fresh cached /node-profile immediately and revalidates in background', async (t) => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  t.after(() => {
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
  });
  Object.defineProperty(globalThis, 'location', {
    value: new URL('chrome-extension://abcdefghijklmnopabcdefghijklmnop/index.html'),
    configurable: true,
  });

  const vite = await startVite({ configFile: false, logLevel: 'silent', define: { __VASE_REGTEST_CAPTURE__: 'null' } });
  t.after(() => vite.close());

  const { walletCheckpoint, walletOrigin, nodeProfileCacheKey, NODE_PROFILE_CACHE_TTL_MS } =
    await vite.ssrLoadModule('/src/wallet-profile.js');

  const identity = fixtureIdentity();
  const cacheKey = nodeProfileCacheKey(walletOrigin, '/node-profile');
  let clock = 1_700_000_000_000;
  const mock = createMockExtensionApi();
  await mock.api.storage.session.set({
    [cacheKey]: { identity, cachedAt: clock - 5_000 },
  });

  let liveFetchCount = 0;
  let resolveLiveFetch;
  const liveFetchGate = new Promise((resolve) => {
    resolveLiveFetch = resolve;
  });

  // 1. Fresh cache hit returns immediately WITHOUT waiting for liveFetchGate!
  const cachedCheckpoint = await walletCheckpoint({
    extensionApi: mock.api,
    now: () => clock,
    fetchImpl: async () => {
      liveFetchCount++;
      await liveFetchGate;
      return Response.json(identity);
    },
  });
  assert.equal(cachedCheckpoint.hash, identity.checkpoint.hash);
  assert.equal(liveFetchCount, 1, 'background revalidation fetch should have started');
  resolveLiveFetch();
  await new Promise((r) => setTimeout(r, 10));

  // 2. Stale cache (> TTL) performs a live fetch and refreshes storage.session
  clock += NODE_PROFILE_CACHE_TTL_MS + 10_000;
  let liveCalledForStale = 0;
  const refreshedCheckpoint = await walletCheckpoint({
    extensionApi: mock.api,
    now: () => clock,
    fetchImpl: async () => {
      liveCalledForStale++;
      return Response.json(identity);
    },
  });
  assert.equal(refreshedCheckpoint.hash, identity.checkpoint.hash);
  assert.equal(liveCalledForStale, 1);
  assert.equal(mock.sessionStore.get(cacheKey).cachedAt, clock);

  // 3. Corrupted/mismatched cached identity fails validation and falls back to live fetch
  await mock.api.storage.session.set({
    [cacheKey]: { identity: { bogus: true }, cachedAt: clock },
  });
  let fallbackCalls = 0;
  const fallbackCheckpoint = await walletCheckpoint({
    extensionApi: mock.api,
    now: () => clock,
    fetchImpl: async () => {
      fallbackCalls++;
      return Response.json(identity);
    },
  });
  assert.equal(fallbackCheckpoint.hash, identity.checkpoint.hash);
  assert.equal(fallbackCalls, 1);
});

test('web-tab handoff helpers parse nonce, post assertion to same origin, and strip extAuth from URL', async () => {
  const validNonce = 'a'.repeat(64);
  assert.equal(readPendingExtAuthNonce({ search: `?extAuth=${validNonce}` }), validNonce);
  assert.equal(readPendingExtAuthNonce({ search: '?extAuth=not-valid' }), '');

  const listeners = new Set();
  const replaced = [];
  const win = {
    location: { origin: 'https://wallet.lotus.net', pathname: '/', search: `?extAuth=${validNonce}&foo=1`, hash: '' },
    history: {
      replaceState(_state, _title, url) {
        replaced.push(url);
      },
    },
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
    postMessage(data, targetOrigin) {
      assert.equal(targetOrigin, 'https://wallet.lotus.net');
      assert.equal(data.channel, ACCOUNT_HANDOFF_CHANNEL);
      assert.equal(data.direction, 'from-pwa');
      assert.equal(data.type, 'complete-login');
      assert.equal(data.nonce, validNonce);
      for (const fn of listeners) {
        fn({
          source: win,
          origin: 'https://wallet.lotus.net',
          data: {
            channel: ACCOUNT_HANDOFF_CHANNEL,
            direction: 'to-pwa',
            type: 'complete-login-result',
            ok: true,
          },
        });
      }
    },
  };

  const authority = {
    async assertion(scopes) {
      assert.deepEqual(scopes, ['wallet-backup:read', 'wallet-backup:write']);
      return {
        accountId: '11111111-1111-4111-8111-111111111111',
        sessionId: '22222222-2222-4222-8222-222222222222',
        credentialEpoch: 1,
        token: 'tok-123',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
  };

  const res = await completeExtensionAccountHandoff(authority, validNonce, { win });
  assert.equal(res.ok, true);
  assert.deepEqual(replaced, ['/?foo=1']);

  const replaced2 = [];
  stripExtAuthFromUrl({
    location: { pathname: '/', search: `?extAuth=${validNonce}`, hash: '#top' },
    history: { replaceState: (_s, _t, u) => replaced2.push(u) },
  });
  assert.deepEqual(replaced2, ['/#top']);
});

test('extension account handoff stores unlockCredential in memory-only session storage and consumes it once', async () => {
  const { api, dispatchMessage, sessionStore, localStore } = createMockExtensionApi();
  createBackgroundController(api, {
    expectedWalletOrigin: 'https://wallet.lotus.net',
    now: () => 1_700_000_000_000,
    randomBytes: (len) => new Uint8Array(len).fill(0xcd),
  });

  const extSender = {
    id: api.runtime.id,
    url: `chrome-extension://${api.runtime.id}/index.html`,
  };
  const webSender = {
    id: api.runtime.id,
    tab: { id: 1 },
    frameId: 0,
    url: 'https://wallet.lotus.net/?extAuth=' + 'cd'.repeat(32),
  };

  const started = await dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'start-login' },
    extSender,
  );
  assert.equal(started.ok, true);

  const exportKey = new Uint8Array(64).map((_, idx) => idx);
  const encoded = encodeUnlockCredential({
    exportKey,
    credentialId: '33333333-3333-4333-8333-333333333333',
    keyEpoch: 2,
  });
  assert.ok(encoded);
  assert.equal(encoded.kind, 'opaque-export');

  const completed = await dispatchMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'complete-login',
      nonce: started.nonce,
      assertion: {
        accountId: '11111111-1111-4111-8111-111111111111',
        sessionId: '22222222-2222-4222-8222-222222222222',
        credentialEpoch: 2,
        token: 'tok-ext-backup',
        expiresAt: new Date(1_700_000_000_000 + 60_000).toISOString(),
      },
      unlockCredential: encoded,
    },
    webSender,
  );
  assert.equal(completed.ok, true);
  assert.equal(sessionStore.has(ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY), true);
  assert.equal(localStore.size, 0);

  // Non-extension sender must not be allowed to consume the unlock credential.
  const denied = await dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'consume-unlock-credential' },
    webSender,
  );
  assert.equal(denied.ok, false);
  assert.equal(sessionStore.has(ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY), true);

  // Extension page consumes it once, and it is immediately deleted from session storage.
  const consumed = await dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'consume-unlock-credential' },
    extSender,
  );
  assert.equal(consumed.ok, true);
  const decoded = decodeUnlockCredential(consumed.credential);
  assert.ok(decoded);
  assert.equal(decoded.kind, 'opaque-export');
  assert.deepEqual(decoded.secret, exportKey);
  assert.equal(sessionStore.has(ACCOUNT_UNLOCK_CREDENTIAL_STORAGE_KEY), false);

  const secondConsume = await dispatchMessage(
    { channel: ACCOUNT_HANDOFF_CHANNEL, type: 'consume-unlock-credential' },
    extSender,
  );
  assert.equal(secondConsume.ok, true);
  assert.equal(secondConsume.credential, null);
});

test('completeExtensionAccountHandoff snapshots unlockCredential before async assertion so caller zeroing auth.exportKey cannot corrupt handoff', async () => {
  const validNonce = 'b'.repeat(64);
  const originalExportKey = new Uint8Array(64).map((_, idx) => (idx * 7 + 13) & 0xff);
  const liveAuth = {
    exportKey: new Uint8Array(originalExportKey),
    credentialId: '44444444-4444-4444-8444-444444444444',
    keyEpoch: 1,
  };

  // Defense-in-depth: all-zero keys are rejected by both encode and decode.
  assert.equal(
    encodeUnlockCredential({
      exportKey: new Uint8Array(64),
      credentialId: liveAuth.credentialId,
      keyEpoch: 1,
    }),
    null,
  );
  assert.equal(
    decodeUnlockCredential({
      kind: 'opaque-export',
      credentialId: liveAuth.credentialId,
      keyEpoch: 1,
      secretB64: Buffer.from(new Uint8Array(64)).toString('base64'),
    }),
    null,
  );

  const listeners = new Set();
  let postedMessage = null;
  const win = {
    location: { origin: 'https://wallet.lotus.net', pathname: '/', search: `?extAuth=${validNonce}`, hash: '' },
    history: { replaceState() {} },
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
    postMessage(data) {
      postedMessage = data;
      for (const fn of listeners) {
        fn({
          source: win,
          origin: 'https://wallet.lotus.net',
          data: {
            channel: ACCOUNT_HANDOFF_CHANNEL,
            direction: 'to-pwa',
            type: 'complete-login-result',
            ok: true,
          },
        });
      }
    },
  };

  const authority = {
    async assertion() {
      // Simulate AccountWalletPanel.dispose() -> clearAuthMaterial(auth)
      // zeroing auth.exportKey while the assertion RPC is still in flight.
      liveAuth.exportKey.fill(0);
      return {
        accountId: '11111111-1111-4111-8111-111111111111',
        sessionId: '22222222-2222-4222-8222-222222222222',
        credentialEpoch: 1,
        token: 'tok-race-test',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
  };

  const res = await completeExtensionAccountHandoff(authority, validNonce, { win, auth: liveAuth });
  assert.equal(res.ok, true);
  assert.ok(postedMessage?.unlockCredential, 'unlockCredential must be included in handoff message');
  const decoded = decodeUnlockCredential(postedMessage.unlockCredential);
  assert.ok(decoded, 'decoded unlockCredential must be valid and non-zero');
  assert.equal(decoded.kind, 'opaque-export');
  assert.deepEqual(decoded.secret, originalExportKey);
});
