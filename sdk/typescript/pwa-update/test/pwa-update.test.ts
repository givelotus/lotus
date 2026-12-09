import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';

import {
  DEFAULT_APPLY_MESSAGE,
  DEFAULT_RELEASE_MESSAGE,
  DEFAULT_UPDATE_STORAGE_KEY,
  createPwaUpdateController,
  createServiceWorkerShellController,
  generateServiceWorkerShell,
  isAllowedWalletClientUrl,
  isUpdatableWalletPath,
  readServiceWorkerRelease,
  updatableWalletPathnames,
  walletPaths,
  writeServiceWorkerShell,
  type MessageChannelLike,
  type PwaUpdateEnvironment,
  type ServiceWorkerContainerLike,
  type ServiceWorkerLike,
  type ServiceWorkerRegistrationLike,
  type StorageLike,
  type SwCacheLike,
  type SwCacheStorageLike,
  type SwGlobalScopeLike,
} from '../src/index.ts';
import { sha256Hex } from '../src/sha256.ts';

const RELEASE_A = 'a'.repeat(64);
const RELEASE_B = 'b'.repeat(64);

class FakeEventTarget {
  #listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  addEventListener(
    type: string,
    listener: (...args: unknown[]) => void,
    options?: { signal?: AbortSignal },
  ): void {
    if (options?.signal?.aborted) return;
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
    options?.signal?.addEventListener('abort', () => {
      set?.delete(listener);
    }, { once: true });
  }

  dispatch(type: string, event?: unknown): void {
    const set = this.#listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this.#listeners.get(type)?.size ?? 0;
  }
}

class FakeServiceWorker extends FakeEventTarget implements ServiceWorkerLike {
  state: string;
  posted: Array<{ message: unknown; transfer?: unknown[] }> = [];
  onPostMessage?: (message: unknown, transfer?: unknown[]) => void;

  constructor(state = 'activated', onPostMessage?: (message: unknown, transfer?: unknown[]) => void) {
    super();
    this.state = state;
    this.onPostMessage = onPostMessage;
  }

  postMessage(message: unknown, transfer?: unknown[]): void {
    this.posted.push({ message, transfer });
    this.onPostMessage?.(message, transfer);
  }

  setState(next: string): void {
    this.state = next;
    this.dispatch('statechange');
  }
}

class FakeRegistration extends FakeEventTarget implements ServiceWorkerRegistrationLike {
  installing: FakeServiceWorker | null = null;
  waiting: FakeServiceWorker | null = null;
  active: FakeServiceWorker | null = null;
  updateCalls = 0;
  updateError: Error | null = null;

  async update(): Promise<void> {
    this.updateCalls += 1;
    if (this.updateError) throw this.updateError;
  }
}

class FakeServiceWorkerContainer extends FakeEventTarget implements ServiceWorkerContainerLike {
  controller: FakeServiceWorker | null = null;
}

class FakeStorage implements StorageLike {
  #map = new Map<string, string>();
  throwOnSet = false;
  throwOnGet = false;

  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error('storage blocked');
    return this.#map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error('quota exceeded');
    this.#map.set(key, value);
  }

  removeItem(key: string): void {
    this.#map.delete(key);
  }
}

function createFakeMessageChannel(): MessageChannelLike & { closed: boolean } {
  const state = { closed: false };
  const port1 = {
    onmessage: null as ((this: never, event: MessageEvent<unknown>) => unknown) | null,
    close() {
      state.closed = true;
    },
  };
  const port2 = {
    onmessage: null,
    postMessage(data: unknown) {
      if (state.closed) return;
      (port1.onmessage as ((event: { data: unknown }) => void) | null)?.({ data });
    },
    close() {},
  };
  return {
    port1,
    port2,
    get closed() {
      return state.closed;
    },
  };
}

class FakeCache implements SwCacheLike {
  entries = new Map<string, unknown>();
  matchCalls: Array<{ key: string; options?: { ignoreVary?: boolean } }> = [];
  failAddAll = false;

  async addAll(requests: readonly string[]): Promise<void> {
    if (this.failAddAll) throw new Error('network error');
    for (const req of requests) {
      this.entries.set(req, `cached:${req}`);
    }
  }

  async match(
    request: string | { url: string },
    options?: { ignoreVary?: boolean },
  ): Promise<unknown> {
    const key = typeof request === 'string' ? request : request.url;
    this.matchCalls.push({ key, options });
    const value = this.entries.get(key);
    return value instanceof Response ? value.clone() : value;
  }

  async put(request: string, response: unknown): Promise<void> {
    this.entries.set(request, response);
  }
}

class FakeCacheStorage implements SwCacheStorageLike {
  caches = new Map<string, FakeCache>();
  deleted: string[] = [];

  async has(name: string): Promise<boolean> {
    return this.caches.has(name);
  }

  async open(name: string): Promise<FakeCache> {
    let cache = this.caches.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.caches.set(name, cache);
    }
    return cache;
  }

  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }

  async delete(name: string): Promise<boolean> {
    this.deleted.push(name);
    return this.caches.delete(name);
  }
}

describe('internal zero-dependency SHA-256', () => {
  test('matches node:crypto across empty, boundary, multi-chunk, and binary inputs', () => {
    const cases: Array<readonly (Uint8Array | string)[]> = [
      [''],
      ['abc'],
      ['a'.repeat(55)],
      ['a'.repeat(56)],
      ['a'.repeat(63)],
      ['a'.repeat(64)],
      ['a'.repeat(128)],
      ['hello ', 'lotus ', new Uint8Array([0, 1, 2, 254, 255])],
      [new Uint8Array(Array.from({ length: 1024 }, (_, i) => (i * 31) & 0xff))],
    ];

    for (const chunks of cases) {
      const hash = createHash('sha256');
      for (const chunk of chunks) {
        hash.update(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      }
      assert.equal(sha256Hex(chunks), hash.digest('hex'));
    }
  });
});

describe('root and alias path handling', () => {
  test('isUpdatableWalletPath accepts / and /live.html by default and rejects other paths', () => {
    assert.equal(isUpdatableWalletPath('/'), true);
    assert.equal(isUpdatableWalletPath('/live.html'), true);
    assert.equal(isUpdatableWalletPath('/status.html'), false);
    assert.equal(isUpdatableWalletPath('/connect.html'), false);
    assert.equal(isUpdatableWalletPath('/live.html/'), false);
    assert.equal(isUpdatableWalletPath('/?profile=test'), false);
    assert.equal(isUpdatableWalletPath('/#payments'), false);
    assert.equal(isUpdatableWalletPath(''), false);
  });

  test('updatableWalletPathnames supports custom basePath, aliases, and includeRoot', () => {
    assert.deepEqual(
      updatableWalletPathnames({ basePath: '/wallet', aliases: ['live.html', '/wallet/live.html', 'app.html'] }),
      ['/wallet/', '/wallet/live.html', '/wallet/app.html'],
    );
    assert.equal(
      isUpdatableWalletPath('/wallet/app.html', { basePath: '/wallet/', aliases: ['app.html'] }),
      true,
    );
    assert.equal(
      isUpdatableWalletPath('/wallet/', { basePath: '/wallet/', aliases: ['app.html'], includeRoot: false }),
      false,
    );
  });

  test('walletPaths deduplicates scope, startUrl, and aliases', () => {
    assert.deepEqual(
      walletPaths('https://wallet.lotus.net/', './', ['live.html', './']),
      ['https://wallet.lotus.net/', 'https://wallet.lotus.net/live.html'],
    );
    assert.deepEqual(
      walletPaths('https://wallet.lotus.net/', 'index.html', ['live.html']),
      [
        'https://wallet.lotus.net/',
        'https://wallet.lotus.net/index.html',
        'https://wallet.lotus.net/live.html',
      ],
    );
  });

  test('isAllowedWalletClientUrl ignores #hash fragments and rejects ?query strings', () => {
    const allowed = walletPaths('https://wallet.lotus.net/', './', ['live.html']);
    assert.equal(isAllowedWalletClientUrl('https://wallet.lotus.net/', allowed), true);
    assert.equal(isAllowedWalletClientUrl('https://wallet.lotus.net/#payments', allowed), true);
    assert.equal(isAllowedWalletClientUrl('https://wallet.lotus.net/live.html#send=1', allowed), true);
    assert.equal(isAllowedWalletClientUrl('https://wallet.lotus.net/live.html?foo=1', allowed), false);
    assert.equal(isAllowedWalletClientUrl('https://wallet.lotus.net/connect.html', allowed), false);
  });
});

describe('generateServiceWorkerShell and writeServiceWorkerShell', () => {
  test('generates deterministic cacheName and release hash and rejects empty file list', () => {
    assert.throws(() => generateServiceWorkerShell({ files: [] }), RangeError);

    const files = [
      { path: 'index.html', content: '<!doctype html><script type="module" src="./assets/main.js"></script>' },
      { path: 'wallet.webmanifest', content: '{}' },
      { path: 'assets/main.js', content: 'console.log("lotus");' },
    ];
    const first = generateServiceWorkerShell({ files, startUrl: './', aliases: ['live.html'], statusUpdates: true });
    const second = generateServiceWorkerShell({ files, startUrl: './', aliases: ['live.html'], statusUpdates: true });

    assert.equal(first.cacheName, second.cacheName);
    assert.equal(first.release, second.release);
    assert.equal(first.script, second.script);
    assert.match(first.cacheName, /^lotus-shell-[0-9a-f]{16}$/);
    assert.match(first.release!, /^[0-9a-f]{64}$/);
    assert.deepEqual(first.shellPaths, ['./', 'wallet.webmanifest', 'assets/main.js']);

    const withoutStatus = generateServiceWorkerShell({ files, startUrl: './', statusUpdates: false });
    assert.equal(withoutStatus.release, null);
    assert.equal(withoutStatus.cacheHash, first.cacheHash);
  });

  test('writeServiceWorkerShell produces a Safari-safe sw.js executable in a Service Worker context', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'lotus-pwa-sw-'));
    try {
      await fs.mkdir(join(dir, 'assets'), { recursive: true });
      await fs.writeFile(join(dir, 'index.html'), '<!doctype html><script type="module" src="./assets/app-abc.js"></script>');
      await fs.writeFile(join(dir, 'wallet.webmanifest'), '{}');
      await fs.writeFile(join(dir, 'icon-192.png'), 'png192');
      await fs.writeFile(join(dir, 'icon-512.png'), 'png512');
      await fs.writeFile(join(dir, 'assets', 'app-abc.js'), 'console.log("ok");');
      await fs.writeFile(join(dir, 'assets', 'merchant-skip.js'), 'console.log("skip");');

      const generated = await writeServiceWorkerShell({
        directory: dir,
        entry: 'index.html',
        startUrl: './',
        aliases: ['live.html'],
        statusUpdates: true,
        includeAsset: (name) => !name.startsWith('merchant-'),
        fs,
      });

      assert.equal(generated.shellPaths.includes('assets/merchant-skip.js'), false);
      assert.equal(generated.shellPaths.includes('assets/app-abc.js'), true);

      const swSource = await fs.readFile(join(dir, 'sw.js'), 'utf8');
      assert.equal(swSource, generated.script);

      const listeners = new Map<string, (event: unknown) => void>();
      let skipWaitingCalls = 0;
      let claimCalls = 0;
      const cacheStorage = new FakeCacheStorage();
      const fetchedUrls: string[] = [];

      const selfMock = {
        registration: { scope: 'https://wallet.lotus.net/' },
        clients: {
          async claim() {
            claimCalls += 1;
          },
        },
        addEventListener(name: string, handler: (event: unknown) => void) {
          listeners.set(name, handler);
        },
        skipWaiting() {
          skipWaitingCalls += 1;
          return Promise.resolve();
        },
      };

      vm.runInNewContext(swSource, {
        self: selfMock,
        URL,
        caches: cacheStorage,
        Response: class {
          #body: string;
          constructor(body: string) {
            this.#body = body;
          }
          async json() {
            return JSON.parse(this.#body);
          }
        },
        fetch: async (req: { url: string }) => {
          fetchedUrls.push(req.url);
          return `network:${req.url}`;
        },
      });

      // Install populates the versioned cache
      const installPromises: Promise<unknown>[] = [];
      listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => installPromises.push(p) });
      await Promise.all(installPromises);
      assert.equal(await cacheStorage.has(generated.cacheName), true);

      // Activate records metadata and claims clients
      const activatePromises: Promise<unknown>[] = [];
      listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => activatePromises.push(p) });
      await Promise.all(activatePromises);
      assert.equal(claimCalls, 1);

      // Message handler accepts / and /live.html (including #fragments) and rejects others
      const onMessage = listeners.get('message')!;
      function sendRelease(url: string, type = 'window'): unknown {
        const received: unknown[] = [];
        onMessage({
          source: { type, url },
          data: DEFAULT_RELEASE_MESSAGE,
          ports: [{ postMessage: (msg: unknown) => received.push(msg) }],
        });
        return received[0] ?? null;
      }
      function sendApply(url: string, type = 'window'): number {
        const promises: Promise<unknown>[] = [];
        onMessage({
          source: { type, url },
          data: DEFAULT_APPLY_MESSAGE,
          ports: [],
          waitUntil: (p: Promise<unknown>) => promises.push(p),
        });
        return promises.length;
      }

      assert.equal(sendRelease('https://wallet.lotus.net/'), generated.release);
      assert.equal(sendRelease('https://wallet.lotus.net/#payments'), generated.release);
      assert.equal(sendRelease('https://wallet.lotus.net/live.html'), generated.release);
      assert.equal(sendRelease('https://wallet.lotus.net/live.html#send=1'), generated.release);
      assert.equal(sendRelease('https://wallet.lotus.net/live.html?foo=1'), null);
      assert.equal(sendRelease('https://wallet.lotus.net/connect.html'), null);
      assert.equal(sendRelease('https://wallet.lotus.net/', 'worker'), null);

      assert.equal(sendApply('https://wallet.lotus.net/'), 1);
      assert.equal(sendApply('https://wallet.lotus.net/live.html'), 1);
      assert.equal(sendApply('https://wallet.lotus.net/connect.html'), 0);
      assert.equal(skipWaitingCalls, 2);

      // Fetch serves cached shell[0] with ignoreVary: true for both / and /live.html
      const onFetch = listeners.get('fetch')!;
      for (const url of ['https://wallet.lotus.net/', 'https://wallet.lotus.net/live.html']) {
        let response: Promise<unknown> | null = null;
        onFetch({
          request: { method: 'GET', mode: 'navigate', url },
          respondWith: (p: Promise<unknown>) => { response = p; },
        });
        assert.ok(response);
        assert.equal(await response, 'cached:https://wallet.lotus.net/');
      }
      const activeCache = await cacheStorage.open(generated.cacheName);
      assert.deepEqual(
        activeCache.matchCalls.slice(0, 2).map((call) => call.options?.ignoreVary),
        [true, true],
      );

      // Unknown hashed asset falls back to network fetch when no predecessor has it
      let assetResponse: Promise<unknown> | null = null;
      onFetch({
        request: { method: 'GET', mode: 'cors', url: 'https://wallet.lotus.net/assets/old-chunk.js' },
        respondWith: (p: Promise<unknown>) => { assetResponse = p; },
      });
      assert.ok(assetResponse);
      assert.equal(await assetResponse, 'network:https://wallet.lotus.net/assets/old-chunk.js');
      assert.deepEqual(fetchedUrls, ['https://wallet.lotus.net/assets/old-chunk.js']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('createServiceWorkerShellController', () => {
  test('rolls back fresh cache on install failure but preserves pre-existing cache', async () => {
    const cachesApi = new FakeCacheStorage();
    const controller = createServiceWorkerShellController({
      cacheName: 'lotus-shell-new',
      shellPaths: ['./', 'assets/a.js'],
      statusUpdates: true,
      release: RELEASE_A,
    });

    const scope: SwGlobalScopeLike = {
      registration: { scope: 'https://wallet.lotus.net/' },
      clients: { async claim() {} },
      async skipWaiting() {},
      addEventListener() {},
      caches: cachesApi,
    };

    // Pre-create failing cache only inside open() -> simulate fresh cache that fails addAll
    const originalOpen = cachesApi.open.bind(cachesApi);
    cachesApi.open = async (name: string) => {
      const cache = await originalOpen(name);
      cache.failAddAll = true;
      return cache;
    };

    let installPromise: Promise<unknown> | undefined;
    controller.handleInstall(scope, { waitUntil: (p) => { installPromise = p; } });
    await assert.rejects(installPromise!, /network error/);
    assert.equal(await cachesApi.has('lotus-shell-new'), false);

    // Now test pre-existing cache is NOT deleted on failure
    const existing = await originalOpen('lotus-shell-new');
    existing.failAddAll = true;
    controller.handleInstall(scope, { waitUntil: (p) => { installPromise = p; } });
    await assert.rejects(installPromise!, /network error/);
    assert.equal(await cachesApi.has('lotus-shell-new'), true);
  });

  test('preserves predecessor cache for in-flight asset fetches and evicts only superseded predecessor', async () => {
    const cachesApi = new FakeCacheStorage();
    const oldCache = await cachesApi.open('lotus-shell-old');
    await oldCache.put('https://wallet.lotus.net/', 'old-index');
    await oldCache.put('https://wallet.lotus.net/assets/old-chunk.js', 'old-chunk-body');

    // Simulate an unrecorded cache belonging to a newer installing worker
    await cachesApi.open('lotus-shell-future');

    const controller = createServiceWorkerShellController({
      cacheName: 'lotus-shell-current',
      shellPaths: ['./', 'assets/new-chunk.js'],
      aliases: ['live.html'],
      statusUpdates: true,
      release: RELEASE_A,
    });

    const scope: SwGlobalScopeLike = {
      registration: { scope: 'https://wallet.lotus.net/' },
      clients: { async claim() {} },
      async skipWaiting() {},
      addEventListener() {},
      caches: cachesApi,
      fetch: async () => 'network',
    };

    let p: Promise<unknown> | undefined;
    controller.handleInstall(scope, { waitUntil: (pr) => { p = pr; } });
    await p;
    controller.handleActivate(scope, { waitUntil: (pr) => { p = pr; } });
    await p;

    // Both predecessor (lotus-shell-old) and unrecorded (lotus-shell-future) are kept
    assert.equal(await cachesApi.has('lotus-shell-old'), true);
    assert.equal(await cachesApi.has('lotus-shell-future'), true);

    // Fetch for old hashed asset serves from predecessor cache
    let assetPromise: Promise<unknown> | undefined;
    controller.handleFetch(scope, {
      request: { method: 'GET', mode: 'cors', url: 'https://wallet.lotus.net/assets/old-chunk.js' },
      respondWith: (pr) => { assetPromise = pr; },
    });
    assert.equal(await assetPromise, 'old-chunk-body');

    // Next release activates and evicts lotus-shell-old while preserving lotus-shell-current
    const nextController = createServiceWorkerShellController({
      cacheName: 'lotus-shell-future',
      shellPaths: ['./', 'assets/future-chunk.js'],
      aliases: ['live.html'],
      statusUpdates: true,
      release: RELEASE_B,
    });
    nextController.handleActivate(scope, { waitUntil: (pr) => { p = pr; } });
    await p;

    assert.equal(await cachesApi.has('lotus-shell-old'), false);
    assert.equal(await cachesApi.has('lotus-shell-current'), true);
    assert.equal(await cachesApi.has('lotus-shell-future'), true);
  });
});

describe('readServiceWorkerRelease and createPwaUpdateController', () => {
  test('readServiceWorkerRelease validates 64-hex replies, handles timeouts and throws', async () => {
    assert.equal(await readServiceWorkerRelease(null), null);

    let lastChannel: ReturnType<typeof createFakeMessageChannel> | null = null;
    const worker = new FakeServiceWorker('waiting', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_A);
      }
    });
    const rel = await readServiceWorkerRelease(worker, {
      createMessageChannel: () => {
        lastChannel = createFakeMessageChannel();
        return lastChannel;
      },
    });
    assert.equal(rel, RELEASE_A);
    assert.equal(lastChannel!.closed, true);

    const invalidWorker = new FakeServiceWorker('waiting', (_msg, transfer) => {
      (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage('not-a-sha256');
    });
    assert.equal(
      await readServiceWorkerRelease(invalidWorker, { createMessageChannel: createFakeMessageChannel }),
      null,
    );

    const silentWorker = new FakeServiceWorker('waiting');
    assert.equal(
      await readServiceWorkerRelease(silentWorker, {
        timeoutMs: 10,
        createMessageChannel: createFakeMessageChannel,
      }),
      null,
    );

    const throwingWorker = new FakeServiceWorker('waiting', () => {
      throw new Error('detached');
    });
    assert.equal(
      await readServiceWorkerRelease(throwingWorker, { createMessageChannel: createFakeMessageChannel }),
      null,
    );
  });

  function createTestHarness(overrides: {
    origin?: string;
    pathname?: string;
    search?: string;
    onLine?: boolean;
    hidden?: boolean;
  } = {}) {
    const win = new FakeEventTarget();
    const doc = Object.assign(new FakeEventTarget(), { hidden: overrides.hidden ?? false });
    const swContainer = new FakeServiceWorkerContainer();
    const registration = new FakeRegistration();
    const storage = new FakeStorage();
    let reloadCount = 0;
    let markerAtReload: string | null = null;

    const nav = {
      onLine: overrides.onLine ?? true,
      serviceWorker: swContainer,
    };

    const env: PwaUpdateEnvironment = {
      window: win,
      document: doc,
      location: {
        origin: overrides.origin ?? 'https://wallet.lotus.net',
        pathname: overrides.pathname ?? '/',
        search: overrides.search ?? '',
        reload() {
          reloadCount += 1;
          try {
            markerAtReload = storage.getItem(DEFAULT_UPDATE_STORAGE_KEY);
          } catch {
            markerAtReload = null;
          }
        },
      },
      navigator: nav,
      sessionStorage: storage,
      createMessageChannel: createFakeMessageChannel,
      setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
      clearTimeout: (id) => globalThis.clearTimeout(id),
    };

    return {
      win,
      doc,
      nav,
      swContainer,
      registration,
      storage,
      env,
      get reloadCount() {
        return reloadCount;
      },
      get markerAtReload() {
        return markerAtReload;
      },
    };
  }

  test('ignores non-matching origin, non-wallet paths, and query-string URLs', async () => {
    for (const overrides of [
      { origin: 'https://other.example' },
      { pathname: '/connect.html' },
      { pathname: '/', search: '?profile=test' },
    ]) {
      const h = createTestHarness(overrides);
      h.swContainer.controller = new FakeServiceWorker('activated');
      h.registration.waiting = new FakeServiceWorker('waiting');

      const ctrl = createPwaUpdateController({
        registrationReady: Promise.resolve(h.registration),
        origin: 'https://wallet.lotus.net',
        env: h.env,
      });
      await ctrl.start();
      assert.equal(ctrl.getState().updateReady, false);
      assert.equal(h.registration.updateCalls, 0);
      ctrl.stop();
    }
  });

  test('detects waiting worker, runs beforeUpdate hook, promotes via skipWaiting, and reloads', async () => {
    const h = createTestHarness({ pathname: '/live.html' });
    const oldController = new FakeServiceWorker('activated');
    const waitingWorker = new FakeServiceWorker('waiting', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_B);
      } else if (msg === DEFAULT_APPLY_MESSAGE) {
        queueMicrotask(() => {
          h.swContainer.controller = waitingWorker;
          waitingWorker.setState('activated');
          h.swContainer.dispatch('controllerchange');
        });
      }
    });

    h.swContainer.controller = oldController;
    h.registration.active = oldController;
    h.registration.waiting = waitingWorker;

    const events: string[] = [];
    const ctrl = createPwaUpdateController({
      registrationReady: Promise.resolve(h.registration),
      origin: 'https://wallet.lotus.net',
      env: h.env,
      async beforeUpdate(ctx) {
        events.push(`lock:${ctx.release}:${ctx.hasWaitingWorker}`);
      },
    });

    const states: boolean[] = [];
    const unsubscribe = ctrl.subscribe((s) => states.push(s.updateReady));
    await ctrl.start();

    assert.equal(ctrl.getState().updateReady, true);
    assert.equal(h.registration.updateCalls, 1);

    const applied = await ctrl.applyUpdate();
    assert.equal(applied, true);
    assert.deepEqual(events, [`lock:${RELEASE_B}:true`]);
    assert.equal(h.reloadCount, 1);
    assert.equal(h.markerAtReload, RELEASE_B);
    assert.equal(ctrl.getState().applying, false);
    assert.ok(states.includes(true));

    unsubscribe();
    ctrl.stop();
    assert.equal(h.win.listenerCount('online'), 0);
  });

  test('cancels cleanly when beforeUpdate returns false and reports error when it throws', async () => {
    const h = createTestHarness();
    const oldController = new FakeServiceWorker('activated');
    const waitingWorker = new FakeServiceWorker('waiting', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_B);
      }
    });
    h.swContainer.controller = oldController;
    h.registration.waiting = waitingWorker;

    let shouldThrow = false;
    const ctrl = createPwaUpdateController({
      registrationReady: Promise.resolve(h.registration),
      origin: 'https://wallet.lotus.net',
      env: h.env,
      async beforeUpdate() {
        if (shouldThrow) throw new Error('lock failed');
        return false;
      },
    });
    await ctrl.start();

    assert.equal(await ctrl.applyUpdate(), false);
    assert.equal(h.reloadCount, 0);
    assert.equal(ctrl.getState().updateError, '');
    assert.equal(ctrl.getState().updateReady, true);
    assert.equal(waitingWorker.posted.some((p) => p.message === DEFAULT_APPLY_MESSAGE), false);

    shouldThrow = true;
    assert.equal(await ctrl.applyUpdate(), false);
    assert.equal(h.reloadCount, 0);
    assert.match(ctrl.getState().updateError, /Could not apply this update/);
    ctrl.stop();
  });

  test('handles Safari controller replacement without waiting worker and private-mode storage failure', async () => {
    const h = createTestHarness();
    h.storage.throwOnSet = true;
    const oldController = new FakeServiceWorker('activated');
    const newActive = new FakeServiceWorker('activated', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_B);
      }
    });
    h.swContainer.controller = oldController;
    h.registration.active = oldController;

    const ctrl = createPwaUpdateController({
      registrationReady: Promise.resolve(h.registration),
      origin: 'https://wallet.lotus.net',
      env: h.env,
    });
    await ctrl.start();
    assert.equal(ctrl.getState().updateReady, false);

    // Safari activates new worker in another tab before controllerchange fires
    h.registration.active = newActive;
    h.swContainer.dispatch('controllerchange');
    assert.equal(ctrl.getState().updateReady, true);

    assert.equal(await ctrl.applyUpdate(), true);
    assert.equal(h.reloadCount, 1);
    assert.equal(newActive.posted.some((p) => p.message === DEFAULT_APPLY_MESSAGE), false);
    ctrl.stop();
  });

  test('handles redundant worker, activation timeout, and post-reload update confirmation', async () => {
    // 1. Redundant worker
    const h1 = createTestHarness();
    h1.swContainer.controller = new FakeServiceWorker('activated');
    const redundantWorker = new FakeServiceWorker('waiting', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_B);
      } else if (msg === DEFAULT_APPLY_MESSAGE) {
        queueMicrotask(() => redundantWorker.setState('redundant'));
      }
    });
    h1.registration.waiting = redundantWorker;

    const c1 = createPwaUpdateController({
      registrationReady: Promise.resolve(h1.registration),
      origin: 'https://wallet.lotus.net',
      env: h1.env,
    });
    await c1.start();
    assert.equal(await c1.applyUpdate(), false);
    assert.match(c1.getState().updateError, /Could not apply this update/);
    c1.stop();

    // 2. Activation timeout
    const h2 = createTestHarness();
    h2.swContainer.controller = new FakeServiceWorker('activated');
    const stuckWorker = new FakeServiceWorker('waiting', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_B);
      }
    });
    h2.registration.waiting = stuckWorker;

    const c2 = createPwaUpdateController({
      registrationReady: Promise.resolve(h2.registration),
      origin: 'https://wallet.lotus.net',
      applyTimeoutMs: 20,
      env: h2.env,
    });
    await c2.start();
    assert.equal(await c2.applyUpdate(), false);
    assert.match(c2.getState().updateError, /hasn’t finished/);
    c2.stop();

    // 3. Post-reload confirmation
    const h3 = createTestHarness();
    h3.storage.setItem(DEFAULT_UPDATE_STORAGE_KEY, RELEASE_B);
    h3.swContainer.controller = new FakeServiceWorker('activated', (msg, transfer) => {
      if (msg === DEFAULT_RELEASE_MESSAGE) {
        (transfer?.[0] as { postMessage(v: unknown): void })?.postMessage(RELEASE_B);
      }
    });
    const c3 = createPwaUpdateController({
      registrationReady: Promise.resolve(h3.registration),
      origin: 'https://wallet.lotus.net',
      env: h3.env,
    });
    await c3.start();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(c3.getState().updated, true);
    assert.equal(h3.storage.getItem(DEFAULT_UPDATE_STORAGE_KEY), null);
    c3.stop();
  });

  test('tracks offline/online state and reports noUpdateReady on retryUpdateCheck', async () => {
    const h = createTestHarness();
    h.swContainer.controller = new FakeServiceWorker('activated');
    const ctrl = createPwaUpdateController({
      registrationReady: Promise.resolve(h.registration),
      origin: 'https://wallet.lotus.net',
      env: h.env,
    });
    await ctrl.start();
    assert.equal(ctrl.getState().online, true);

    h.nav.onLine = false;
    h.win.dispatch('offline');
    assert.equal(ctrl.getState().online, false);

    await ctrl.retryUpdateCheck();
    assert.equal(ctrl.getState().updateError, 'No app update is ready yet.');

    h.nav.onLine = true;
    h.win.dispatch('online');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ctrl.getState().online, true);
    ctrl.stop();
  });
});
