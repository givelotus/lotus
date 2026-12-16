import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  DEFAULT_VAULT_SESSION_TTL_MS,
  VAULT_SESSION_STORAGE_KEY,
  clearExtensionVaultSession,
  getExtensionSessionStorage,
  isExtensionOriginProtocol,
  restoreExtensionVaultSession,
  saveExtensionVaultSession,
  subscribeExtensionVaultSessionCleared,
  touchExtensionVaultSession,
} from '../src/extension-vault-session.js';
import {
  SWEEP_ALARM_NAME,
  VAULT_SESSION_STORAGE_KEY as BG_VAULT_SESSION_STORAGE_KEY,
  createBackgroundController,
} from '../extension/background.js';

function createMockStorageArea() {
  const store = new Map();
  let getCalls = 0;
  let setCalls = 0;
  let removeCalls = 0;
  const accessLevelCalls = [];
  const listeners = [];

  function emitChange(changes, areaName = 'session') {
    for (const fn of [...listeners]) {
      fn(changes, areaName);
    }
  }

  const area = {
    async get(key) {
      getCalls += 1;
      if (typeof key === 'string') {
        return store.has(key) ? { [key]: store.get(key) } : {};
      }
      return Object.fromEntries(store.entries());
    },
    async set(obj) {
      setCalls += 1;
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        const oldValue = store.has(k) ? store.get(k) : undefined;
        store.set(k, v);
        changes[k] = { oldValue, newValue: v };
      }
      emitChange(changes);
    },
    async remove(keys) {
      removeCalls += 1;
      const changes = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (store.has(k)) {
          const oldValue = store.get(k);
          store.delete(k);
          changes[k] = { oldValue, newValue: undefined };
        }
      }
      if (Object.keys(changes).length > 0) emitChange(changes);
    },
    async setAccessLevel(opts) {
      accessLevelCalls.push(opts);
    },
  };

  const onChanged = {
    addListener(fn) {
      listeners.push(fn);
    },
    removeListener(fn) {
      const idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };

  return {
    store,
    area,
    onChanged,
    accessLevelCalls,
    counts: () => ({ getCalls, setCalls, removeCalls }),
  };
}

function makeSeed(fill = 0xab) {
  const seed = new Uint8Array(32);
  seed.fill(fill);
  seed[0] = 0x12;
  seed[31] = 0xef;
  return seed;
}

test('VAULT_SESSION_STORAGE_KEY matches between app and background service worker', () => {
  assert.equal(VAULT_SESSION_STORAGE_KEY, BG_VAULT_SESSION_STORAGE_KEY);
  assert.equal(DEFAULT_VAULT_SESSION_TTL_MS, 15 * 60 * 1000);
});

test('unlock -> popup close -> reopen restores unlocked session and slides expiresAt window', async () => {
  const sessionMock = createMockStorageArea();
  const localMock = createMockStorageArea();
  let clock = 1_700_000_000_000;
  const globalScope = {
    location: { protocol: 'chrome-extension:' },
    chrome: {
      storage: {
        session: sessionMock.area,
        local: localMock.area,
        onChanged: sessionMock.onChanged,
      },
    },
  };
  const seed = makeSeed(0x42);
  const checkpoint = '0'.repeat(64);
  const walletId = 'Vase wallet 112233-445566';

  const saved = await saveExtensionVaultSession({
    seed,
    checkpoint,
    walletId,
    now: () => clock,
    globalScope,
  });
  assert.equal(saved, true);
  assert.equal(sessionMock.store.has(VAULT_SESSION_STORAGE_KEY), true);
  assert.equal(localMock.store.size, 0, 'MUST NEVER write secrets to storage.local');
  assert.deepEqual(localMock.counts(), { getCalls: 0, setCalls: 0, removeCalls: 0 });

  // Simulate popup close (in-memory seed wiped) and reopen 5 minutes later.
  const initialExpiry = sessionMock.store.get(VAULT_SESSION_STORAGE_KEY).expiresAt;
  assert.equal(initialExpiry, clock + DEFAULT_VAULT_SESSION_TTL_MS);

  clock += 5 * 60 * 1000;
  const restored = await restoreExtensionVaultSession({
    checkpoint,
    walletId,
    now: () => clock,
    globalScope,
  });
  assert.ok(restored, 'reopen within TTL must restore unlocked session');
  assert.deepEqual(restored.seed, seed);
  assert.equal(restored.checkpoint, checkpoint);
  assert.equal(restored.walletId, walletId);
  assert.equal(restored.expiresAt, clock + DEFAULT_VAULT_SESSION_TTL_MS);
  assert.equal(
    sessionMock.store.get(VAULT_SESSION_STORAGE_KEY).expiresAt,
    clock + DEFAULT_VAULT_SESSION_TTL_MS,
    'reopen must refresh expiresAt sliding window',
  );
  assert.equal(localMock.store.size, 0);
});

test('idle expiry locks and immediately wipes storage.session', async () => {
  const sessionMock = createMockStorageArea();
  let clock = 1_700_000_000_000;
  const globalScope = {
    location: { protocol: 'chrome-extension:' },
    chrome: {
      storage: {
        session: sessionMock.area,
        onChanged: sessionMock.onChanged,
      },
    },
  };
  const checkpoint = 'a'.repeat(64);

  await saveExtensionVaultSession({
    seed: makeSeed(0x77),
    checkpoint,
    now: () => clock,
    globalScope,
  });
  assert.equal(sessionMock.store.has(VAULT_SESSION_STORAGE_KEY), true);

  // Advance exactly to expiresAt (15 minutes).
  clock += DEFAULT_VAULT_SESSION_TTL_MS;
  const restored = await restoreExtensionVaultSession({
    checkpoint,
    now: () => clock,
    globalScope,
  });
  assert.equal(restored, null, 'expired session must NOT restore');
  assert.equal(
    sessionMock.store.has(VAULT_SESSION_STORAGE_KEY),
    false,
    'expired session must be wiped from storage.session',
  );
});

test('explicit Lock wipes storage.session and notifies other open extension views', async () => {
  const sessionMock = createMockStorageArea();
  const clock = 1_700_000_000_000;
  const globalScope = {
    location: { protocol: 'chrome-extension:' },
    chrome: {
      storage: {
        session: sessionMock.area,
        onChanged: sessionMock.onChanged,
      },
    },
  };

  let clearedNotifications = 0;
  const unsubscribe = subscribeExtensionVaultSessionCleared(
    () => {
      clearedNotifications += 1;
    },
    { globalScope },
  );

  await saveExtensionVaultSession({
    seed: makeSeed(0x99),
    checkpoint: 'b'.repeat(64),
    now: () => clock,
    globalScope,
  });
  assert.equal(sessionMock.store.has(VAULT_SESSION_STORAGE_KEY), true);

  const cleared = await clearExtensionVaultSession({ globalScope });
  assert.equal(cleared, true);
  assert.equal(sessionMock.store.has(VAULT_SESSION_STORAGE_KEY), false);
  assert.equal(clearedNotifications, 1);

  const afterClear = await restoreExtensionVaultSession({
    checkpoint: 'b'.repeat(64),
    now: () => clock + 1000,
    globalScope,
  });
  assert.equal(afterClear, null);
  unsubscribe();
});

test('cross-browser compatibility: Firefox browser.storage.session, Chrome chrome.storage.session, and Safari', async () => {
  const cases = [
    {
      name: 'Firefox (moz-extension + browser.storage.session)',
      protocol: 'moz-extension:',
      attach: (sessionArea, localArea) => ({
        browser: { storage: { session: sessionArea, local: localArea } },
      }),
    },
    {
      name: 'Chrome (chrome-extension + chrome.storage.session)',
      protocol: 'chrome-extension:',
      attach: (sessionArea, localArea) => ({
        chrome: { storage: { session: sessionArea, local: localArea } },
      }),
    },
    {
      name: 'Safari (safari-web-extension + browser.storage.session)',
      protocol: 'safari-web-extension:',
      attach: (sessionArea, localArea) => ({
        browser: { storage: { session: sessionArea, local: localArea } },
      }),
    },
    {
      name: 'Safari fallback (safari-web-extension + chrome.storage.session)',
      protocol: 'safari-web-extension:',
      attach: (sessionArea, localArea) => ({
        chrome: { storage: { session: sessionArea, local: localArea } },
      }),
    },
  ];

  for (const tc of cases) {
    const sessionMock = createMockStorageArea();
    const localMock = createMockStorageArea();
    const clock = 1_700_000_000_000;
    const globalScope = {
      location: { protocol: tc.protocol },
      ...tc.attach(sessionMock.area, localMock.area),
    };
    const seed = makeSeed(0x33);
    const checkpoint = 'c'.repeat(64);

    assert.equal(isExtensionOriginProtocol(tc.protocol), true, tc.name);
    assert.ok(getExtensionSessionStorage(globalScope), tc.name);
    assert.equal(
      await saveExtensionVaultSession({ seed, checkpoint, now: () => clock, globalScope }),
      true,
      tc.name,
    );
    const restored = await restoreExtensionVaultSession({
      checkpoint,
      now: () => clock + 60_000,
      globalScope,
    });
    assert.ok(restored, tc.name);
    assert.deepEqual(restored.seed, seed, tc.name);
    assert.equal(localMock.store.size, 0, `${tc.name} must never touch storage.local`);
  }
});

test('non-extension web pages NEVER touch storage.session or storage.local (fail closed)', async () => {
  for (const protocol of ['https:', 'http:', 'file:', undefined]) {
    const sessionMock = createMockStorageArea();
    const localMock = createMockStorageArea();
    const globalScope = {
      location: protocol ? { protocol } : {},
      browser: { storage: { session: sessionMock.area, local: localMock.area } },
      chrome: { storage: { session: sessionMock.area, local: localMock.area } },
    };

    assert.equal(getExtensionSessionStorage(globalScope), null);
    assert.equal(
      await saveExtensionVaultSession({
        seed: makeSeed(0x55),
        checkpoint: 'd'.repeat(64),
        globalScope,
      }),
      false,
    );
    assert.equal(
      await restoreExtensionVaultSession({ checkpoint: 'd'.repeat(64), globalScope }),
      null,
    );
    assert.equal(await touchExtensionVaultSession({ globalScope }), false);
    assert.equal(await clearExtensionVaultSession({ globalScope }), false);

    assert.deepEqual(sessionMock.counts(), { getCalls: 0, setCalls: 0, removeCalls: 0 });
    assert.deepEqual(localMock.counts(), { getCalls: 0, setCalls: 0, removeCalls: 0 });
  }
});

test('missing storage.session in extension fails closed and NEVER falls back to storage.local', async () => {
  const localMock = createMockStorageArea();
  const globalScope = {
    location: { protocol: 'chrome-extension:' },
    chrome: { storage: { local: localMock.area } },
  };
  assert.equal(getExtensionSessionStorage(globalScope), null);
  assert.equal(
    await saveExtensionVaultSession({ seed: makeSeed(0x11), checkpoint: 'e'.repeat(64), globalScope }),
    false,
  );
  assert.deepEqual(localMock.counts(), { getCalls: 0, setCalls: 0, removeCalls: 0 });
});

test('touchExtensionVaultSession slides expiresAt and updates checkpoint on network switch', async () => {
  const sessionMock = createMockStorageArea();
  let clock = 1_700_000_000_000;
  const globalScope = {
    location: { protocol: 'moz-extension:' },
    browser: { storage: { session: sessionMock.area } },
  };
  const cp1 = '1'.repeat(64);
  const cp2 = '2'.repeat(64);

  await saveExtensionVaultSession({
    seed: makeSeed(0x21),
    checkpoint: cp1,
    walletId: 'Vase wallet aaaaaa-bbbbbb',
    now: () => clock,
    globalScope,
  });

  clock += 10 * 60 * 1000;
  const touched = await touchExtensionVaultSession({
    checkpoint: cp2,
    walletId: 'Vase wallet cccccc-dddddd',
    now: () => clock,
    globalScope,
  });
  assert.equal(touched, true);
  assert.equal(sessionMock.store.get(VAULT_SESSION_STORAGE_KEY).expiresAt, clock + DEFAULT_VAULT_SESSION_TTL_MS);
  assert.equal(sessionMock.store.get(VAULT_SESSION_STORAGE_KEY).checkpoint, cp2);

  // Old checkpoint must not match; new checkpoint must restore.
  assert.equal(await restoreExtensionVaultSession({ checkpoint: cp1, now: () => clock + 1000, globalScope }), null);
  const restored = await restoreExtensionVaultSession({
    checkpoint: cp2,
    walletId: 'Vase wallet cccccc-dddddd',
    now: () => clock + 1000,
    globalScope,
  });
  assert.ok(restored);
  assert.equal(restored.checkpoint, cp2);
});

test('background controller enforces TRUSTED_CONTEXTS access level and alarm sweeps expired vault sessions', async () => {
  const sessionMock = createMockStorageArea();
  const localMock = createMockStorageArea();
  const alarmListeners = [];
  const installedListeners = [];
  const startupListeners = [];
  let clock = 1_700_000_000_000;

  const api = {
    runtime: {
      id: 'vase-ext-id',
      onConnect: { addListener() {} },
      onMessage: { addListener() {} },
      onInstalled: { addListener: (fn) => installedListeners.push(fn) },
      onStartup: { addListener: (fn) => startupListeners.push(fn) },
    },
    tabs: {
      onRemoved: { addListener() {} },
      onReplaced: { addListener() {} },
      onUpdated: { addListener() {} },
    },
    alarms: {
      create() {},
      onAlarm: { addListener: (fn) => alarmListeners.push(fn) },
    },
    storage: {
      session: sessionMock.area,
      local: localMock.area,
    },
  };

  // Seed an active unlocked vault session in storage.session
  sessionMock.store.set(VAULT_SESSION_STORAGE_KEY, {
    version: 1,
    seedHex: 'ab'.repeat(32),
    checkpoint: 'f'.repeat(64),
    expiresAt: clock + DEFAULT_VAULT_SESSION_TTL_MS,
  });

  const controller = createBackgroundController(api, { now: () => clock });
  await controller.restored;

  // 1. setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }) called on startup
  assert.deepEqual(sessionMock.accessLevelCalls, [{ accessLevel: 'TRUSTED_CONTEXTS' }]);
  installedListeners.forEach((fn) => fn());
  startupListeners.forEach((fn) => fn());
  assert.equal(sessionMock.accessLevelCalls.length, 3);

  // 2. Unexpired session survives alarm sweep
  for (const fn of alarmListeners) fn({ name: SWEEP_ALARM_NAME });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sessionMock.store.has(VAULT_SESSION_STORAGE_KEY), true);

  // 3. Once expired, alarm sweep clears storage.session even with no popup open
  clock += DEFAULT_VAULT_SESSION_TTL_MS + 1;
  for (const fn of alarmListeners) fn({ name: SWEEP_ALARM_NAME });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    sessionMock.store.has(VAULT_SESSION_STORAGE_KEY),
    false,
    'background alarm sweep must clear expired vault session',
  );
});

test('WalletAccess guards extension pop-open with synchronous restoringSession placeholder to prevent unlock-form flash', async () => {
  const source = await readFile(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');

  // 1. Synchronously initialized from isExtensionOrigin (true in extension, false on web pages).
  assert.match(
    source,
    /const\s+restoringSession\s*=\s*ref\(isExtensionOrigin\);/,
    'restoringSession must be synchronously initialized from isExtensionOrigin',
  );

  // 2. init() awaits tryRestoreExtensionVaultSession() and clears restoringSession in finally.
  const initMatch = source.match(/async function init\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(initMatch, 'WalletAccess.vue must define async function init()');
  const initBody = initMatch[0];
  assert.match(initBody, /await\s+tryRestoreExtensionVaultSession\(\)/);
  assert.match(
    initBody,
    /finally\s*\{\s*restoringSession\.value\s*=\s*false;\s*\}/,
    'init() must clear restoringSession.value = false in finally',
  );

  // 3. Template renders restoringSession placeholder after seed views and before locked form.
  const seedBranchIdx = source.indexOf('<div v-else-if="seed"');
  const restoringBranchIdx = source.indexOf('v-else-if="restoringSession"');
  const lockedFormIdx = source.indexOf('<main v-else class="wallet panel wallet-access">');
  assert.ok(seedBranchIdx >= 0, 'seed branch must exist');
  assert.ok(restoringBranchIdx > seedBranchIdx, 'restoringSession placeholder must follow unlocked seed branch');
  assert.ok(
    lockedFormIdx > restoringBranchIdx,
    'locked password form must follow restoringSession placeholder so it never flashes during restore',
  );
  assert.match(source, /data-testid="extension-session-restoring"/);
});
