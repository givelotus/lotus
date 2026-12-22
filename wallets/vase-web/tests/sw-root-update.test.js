import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { writeShell } from '../scripts/offline-shell.mjs';
import { isUpdatableWalletPath } from '../src/testnet-app-update.js';

test('isUpdatableWalletPath accepts / and /live.html and rejects other paths', () => {
  assert.equal(isUpdatableWalletPath('/'), true);
  assert.equal(isUpdatableWalletPath('/live.html'), true);
  assert.equal(isUpdatableWalletPath('/testnet-status.html'), false);
  assert.equal(isUpdatableWalletPath('/connect.html'), false);
  assert.equal(isUpdatableWalletPath('/live.html/'), false);
});

test('offline shell service worker accepts status release and update messages from / and /live.html', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vase-sw-root-'));
  try {
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeFile(join(dir, 'index.html'), '<!doctype html><script type="module" src="./assets/live-main-abc.js"></script>');
    await writeFile(join(dir, 'wallet.webmanifest'), '{}');
    await writeFile(join(dir, 'icon-192.png'), 'png192');
    await writeFile(join(dir, 'icon-512.png'), 'png512');
    await writeFile(join(dir, 'assets', 'live-main-abc.js'), 'console.log("ok");');

    await writeShell(dir, 'index.html', './', { statusUpdates: true, aliases: ['live.html'] });
    const swSource = await readFile(join(dir, 'sw.js'), 'utf8');

    const listeners = new Map();
    let skipWaitingCalls = 0;
    const selfMock = {
      registration: { scope: 'https://wallet.lotus.net/' },
      addEventListener(name, handler) {
        listeners.set(name, handler);
      },
      skipWaiting() {
        skipWaitingCalls += 1;
        return Promise.resolve();
      },
    };

    vm.runInNewContext(swSource, { self: selfMock, URL });
    const onMessage = listeners.get('message');
    assert.equal(typeof onMessage, 'function');
    const onPush = listeners.get('push');
    assert.equal(typeof onPush, 'function');
    const onNotificationClick = listeners.get('notificationclick');
    assert.equal(typeof onNotificationClick, 'function');

    const shown = [];
    selfMock.registration.showNotification = async (title, options) => {
      shown.push({ title, options });
    };
    const pushPromises = [];
    onPush({
      data: {
        json: () => ({
          v: 1,
          event: 'fortune',
          kind: 'fortune',
          title: 'Lotus Fortune',
          body: 'No mud, no lotus.',
          url: 'https://wallet.lotus.net/',
        }),
      },
      waitUntil: (p) => pushPromises.push(p),
    });
    await Promise.all(pushPromises);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].title, 'Lotus Fortune');
    assert.equal(shown[0].options.body, 'No mud, no lotus.');
    assert.equal(shown[0].options.tag, 'lotus-fortune');

    function sendRelease(url, type = 'window') {
      const received = [];
      onMessage({
        source: { type, url },
        data: 'VASE_STATUS_RELEASE',
        ports: [{ postMessage: (msg) => received.push(msg) }],
      });
      return received[0] ?? null;
    }

    function sendApply(url, type = 'window') {
      const promises = [];
      onMessage({
        source: { type, url },
        data: 'VASE_APPLY_STATUS_UPDATE',
        ports: [],
        waitUntil: (p) => promises.push(p),
      });
      return promises.length;
    }

    const rootRelease = sendRelease('https://wallet.lotus.net/');
    const rootHashRelease = sendRelease('https://wallet.lotus.net/#payments');
    const rootQueryRelease = sendRelease('https://wallet.lotus.net/?v=1797296722076');
    const liveRelease = sendRelease('https://wallet.lotus.net/live.html');
    const liveHashRelease = sendRelease('https://wallet.lotus.net/live.html#payments=1234');
    const liveQueryRelease = sendRelease('https://wallet.lotus.net/live.html?foo=1');
    const spaPairRelease = sendRelease('https://wallet.lotus.net/pair?v=1');
    const spaClaimRelease = sendRelease('https://wallet.lotus.net/claim/abc123def');

    assert.match(rootRelease, /^[0-9a-f]{64}$/);
    assert.equal(rootHashRelease, rootRelease);
    assert.equal(rootQueryRelease, rootRelease);
    assert.equal(liveRelease, rootRelease);
    assert.equal(liveHashRelease, rootRelease);
    assert.equal(liveQueryRelease, rootRelease);
    assert.equal(spaPairRelease, rootRelease);
    assert.equal(spaClaimRelease, rootRelease);

    assert.equal(sendApply('https://wallet.lotus.net/'), 1);
    assert.equal(sendApply('https://wallet.lotus.net/?v=1797296722076'), 1);
    assert.equal(sendApply('https://wallet.lotus.net/live.html'), 1);
    assert.equal(sendApply('https://wallet.lotus.net/pair'), 1);
    assert.equal(skipWaitingCalls, 4);

    // Launcher, non-wallet paths, foreign origins, and non-window documents must still be rejected
    assert.equal(sendRelease('https://wallet.lotus.net/testnet-status.html?profile=test'), null);
    assert.equal(sendRelease('https://wallet.lotus.net/connect.html'), null);
    assert.equal(sendRelease('https://wallet.lotus.net/live.html/'), null);
    assert.equal(sendRelease('https://evil.example/'), null);
    assert.equal(sendRelease('https://wallet.lotus.net/', 'worker'), null);
    assert.equal(sendApply('https://wallet.lotus.net/testnet-status.html'), 0);
    assert.equal(skipWaitingCalls, 4);

    // Fetch handler serves the cached root shell for both / and /live.html navigations
    const onFetch = listeners.get('fetch');
    assert.equal(typeof onFetch, 'function');
    const cacheHits = [];
    const cachesMock = {
      async open() {
        return {
          async match(key) {
            cacheHits.push(key);
            return `cached:${key}`;
          },
        };
      },
    };
    const fetchListeners = new Map();
    vm.runInNewContext(swSource, {
      self: {
        registration: { scope: 'https://wallet.lotus.net/' },
        addEventListener: (name, handler) => fetchListeners.set(name, handler),
      },
      URL,
      caches: cachesMock,
    });
    const fetchHandler = fetchListeners.get('fetch');
    for (const url of ['https://wallet.lotus.net/', 'https://wallet.lotus.net/live.html']) {
      let responsePromise = null;
      fetchHandler({
        request: { method: 'GET', mode: 'navigate', url },
        respondWith: (p) => { responsePromise = p; },
      });
      assert.ok(responsePromise, `expected navigate fetch to ${url} to be handled`);
      assert.equal(await responsePromise, 'cached:https://wallet.lotus.net/');
    }
    assert.deepEqual(cacheHits, ['https://wallet.lotus.net/', 'https://wallet.lotus.net/']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
