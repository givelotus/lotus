import { isAllowedWalletClientUrl, walletPaths } from './paths.ts';
import { sha256Hex } from './sha256.ts';

export const DEFAULT_CACHE_PREFIX = 'lotus-shell-';
export const DEFAULT_ACTIVATION_CACHE = 'lotus-status-activation';
export const DEFAULT_ACTIVATION_RECORD = '.lotus-active-shell';
export const DEFAULT_RELEASE_MESSAGE = 'LOTUS_PWA_RELEASE';
export const DEFAULT_APPLY_MESSAGE = 'LOTUS_PWA_APPLY_UPDATE';
export const DEFAULT_ASSETS_PREFIX = 'assets/';

export interface ShellFileEntry {
  readonly path: string;
  readonly content: Uint8Array | string;
}

export interface ServiceWorkerProtocolConfig {
  /**
   * Prefix for versioned shell caches. Defaults to `'lotus-shell-'`.
   */
  cachePrefix?: string;
  /**
   * Metadata cache storing `{ active, predecessor }` for atomic upgrades.
   * Defaults to `'lotus-status-activation'`.
   */
  activationCache?: string;
  /**
   * Relative URL key inside `activationCache`. Defaults to `'.lotus-active-shell'`.
   */
  activationRecord?: string;
  /**
   * Message token requesting the waiting or active worker's release hash.
   * Defaults to `'LOTUS_PWA_RELEASE'`.
   */
  releaseMessage?: string;
  /**
   * Message token instructing a waiting worker to call `self.skipWaiting()`.
   * Defaults to `'LOTUS_PWA_APPLY_UPDATE'`.
   */
  applyMessage?: string;
  /**
   * Relative prefix for hashed build assets eligible for predecessor-cache fallback.
   * Defaults to `'assets/'`.
   */
  assetsPrefix?: string;
}

export interface GenerateServiceWorkerShellOptions extends ServiceWorkerProtocolConfig {
  /**
   * Ordered shell files whose contents determine the cache version hash.
   * The first entry represents the HTML shell document.
   */
  files: readonly ShellFileEntry[];
  /**
   * Navigation URL stored as `shell[0]` (for example `'./'` or `'index.html'`).
   * Defaults to `files[0].path`.
   */
  startUrl?: string;
  /**
   * Additional document aliases mapped to the same shell (for example `['live.html']`).
   */
  aliases?: readonly string[];
  /**
   * Enables deterministic release probing, controlled `skipWaiting()` promotion,
   * atomic install rollback, and predecessor-cache asset fallback.
   * Defaults to `false`.
   */
  statusUpdates?: boolean;
}

export interface GeneratedServiceWorkerShell {
  readonly script: string;
  readonly cacheName: string;
  readonly cacheHash: string;
  readonly release: string | null;
  readonly shellPaths: readonly string[];
}

export interface ShellFileSystem {
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: string): Promise<void>;
}

export interface WriteServiceWorkerShellOptions extends ServiceWorkerProtocolConfig {
  directory: string;
  entry: string;
  startUrl?: string;
  aliases?: readonly string[];
  statusUpdates?: boolean;
  /**
   * Static root files included immediately after `entry`.
   * Defaults to `['wallet.webmanifest', 'icon-192.png', 'icon-512.png']`.
   */
  staticFiles?: readonly string[];
  /**
   * Directory containing hashed assets relative to `directory`.
   * Set to `null` to skip asset directory scanning. Defaults to `'assets'`.
   */
  assetsDir?: string | null;
  /**
   * Filter applied to sorted filenames inside `assetsDir`.
   */
  includeAsset?: (filename: string) => boolean;
  /**
   * Output filename relative to `directory`. Defaults to `'sw.js'`.
   */
  outputFile?: string;
  fs: ShellFileSystem;
}

/**
 * Generates a standalone, zero-dependency, Safari-safe Service Worker script
 * with deterministic content-addressed cache versioning and optional waiting-worker
 * promotion (`statusUpdates: true`).
 */
export function generateServiceWorkerShell(
  options: GenerateServiceWorkerShellOptions,
): GeneratedServiceWorkerShell {
  if (options.files.length === 0) {
    throw new RangeError('generateServiceWorkerShell requires at least one shell file');
  }

  const startUrl = options.startUrl ?? options.files[0]!.path;
  const aliases = options.aliases ?? [];
  const statusUpdates = options.statusUpdates ?? false;
  const cachePrefix = options.cachePrefix ?? DEFAULT_CACHE_PREFIX;
  const activationCache = options.activationCache ?? DEFAULT_ACTIVATION_CACHE;
  const activationRecord = options.activationRecord ?? DEFAULT_ACTIVATION_RECORD;
  const releaseMessage = options.releaseMessage ?? DEFAULT_RELEASE_MESSAGE;
  const applyMessage = options.applyMessage ?? DEFAULT_APPLY_MESSAGE;
  const assetsPrefix = options.assetsPrefix ?? DEFAULT_ASSETS_PREFIX;

  const cacheHash = sha256Hex(options.files.map((file) => file.content)).slice(0, 16);
  const cacheName = `${cachePrefix}${cacheHash}`;
  const shellPaths = [startUrl, ...options.files.slice(1).map((file) => file.path)];

  const body = `const cacheName = ${JSON.stringify(cacheName)};
const shell = ${JSON.stringify(shellPaths)}.map((file) => new URL(file, self.registration.scope).href);
const walletPaths = [...new Set([self.registration.scope, shell[0], ...${JSON.stringify(aliases)}.map((file) => new URL(file, self.registration.scope).href)])];
${statusUpdates ? `
const activationCache = ${JSON.stringify(activationCache)};
const activationRecord = new URL(${JSON.stringify(activationRecord)}, self.registration.scope).href;

async function readActivation(metadata) {
  const entry = await metadata.match(activationRecord);
  return entry ? entry.json() : null;
}

async function findLegacyShell(previous) {
  // A legacy worker retains only its active shell when it activates.
  for (const key of previous) {
    const cache = await caches.open(key);
    for (const path of walletPaths) {
      if (await cache.match(path)) return key;
    }
  }
  return '';
}

self.addEventListener('message', (event) => {
  if (event.source?.type !== 'window' || !walletPaths.includes(event.source.url.split('#', 1)[0])) return;
  if (event.data === ${JSON.stringify(releaseMessage)}) event.ports[0]?.postMessage(release);
  if (event.data === ${JSON.stringify(applyMessage)}) event.waitUntil(self.skipWaiting());
});
` : ''}
self.addEventListener('install', (event) => {
  event.waitUntil(${statusUpdates ? `(async () => {
    const existed = await caches.has(cacheName);
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(shell);
    } catch (error) {
      if (!existed) await caches.delete(cacheName);
      throw error;
    }
  })()` : 'caches.open(cacheName).then((cache) => cache.addAll(shell))'});
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const previous = keys.filter((key) => key.startsWith(${JSON.stringify(cachePrefix)}) && key !== cacheName);
    ${statusUpdates ? `
    const metadata = await caches.open(activationCache);
    const saved = await readActivation(metadata);
    const predecessor = saved
      ? saved.active === cacheName ? saved.predecessor : saved.active
      : await findLegacyShell(previous);
    await metadata.put(activationRecord, new Response(JSON.stringify({ active: cacheName, predecessor })));
    const evicted = saved?.predecessor;
    // An unrecorded cache can belong to a newer worker still installing.
    if (evicted && evicted !== cacheName && evicted !== predecessor) await caches.delete(evicted);
    ` : `await Promise.all(previous.map((key) => caches.delete(key)));`}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate' && walletPaths.includes(request.url)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match(shell[0], { ignoreVary: true })));
  } else if (shell.includes(request.url)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match(request, { ignoreVary: true })));
  }${statusUpdates ? ` else if (request.url.startsWith(new URL(${JSON.stringify(assetsPrefix)}, self.registration.scope).href)) {
    // A window that began opening just before activation can still need an old hashed asset.
    event.respondWith((async () => {
      const saved = await readActivation(await caches.open(activationCache));
      const previous = saved?.active === cacheName && saved.predecessor;
      const cached = previous && await caches.has(previous) && await (await caches.open(previous)).match(request);
      return cached || fetch(request);
    })());
  }` : ''}
});
`;

  const release = statusUpdates ? sha256Hex([body]) : null;
  const script = release ? `${body}const release = ${JSON.stringify(release)};\n` : body;

  return {
    script,
    cacheName,
    cacheHash,
    release,
    shellPaths,
  };
}

/**
 * Reads shell files from a build output directory using the provided filesystem
 * adapter (such as `node:fs/promises`), generates the Service Worker script,
 * and writes it to disk.
 */
export async function writeServiceWorkerShell(
  options: WriteServiceWorkerShellOptions,
): Promise<GeneratedServiceWorkerShell> {
  const {
    directory,
    entry,
    startUrl = entry,
    aliases = [],
    statusUpdates = false,
    staticFiles = ['wallet.webmanifest', 'icon-192.png', 'icon-512.png'],
    assetsDir = 'assets',
    includeAsset = () => true,
    outputFile = 'sw.js',
    fs,
    cachePrefix,
    activationCache,
    activationRecord,
    releaseMessage,
    applyMessage,
    assetsPrefix,
  } = options;

  const baseDir = directory.endsWith('/') ? directory.slice(0, -1) : directory;
  const filePaths: string[] = [entry, ...staticFiles];

  if (assetsDir !== null) {
    const assets = (await fs.readdir(`${baseDir}/${assetsDir}`)).sort();
    for (const asset of assets) {
      if (includeAsset(asset)) {
        filePaths.push(`${assetsDir}/${asset}`);
      }
    }
  }

  const files: ShellFileEntry[] = [];
  for (const filePath of filePaths) {
    files.push({
      path: filePath,
      content: await fs.readFile(`${baseDir}/${filePath}`),
    });
  }

  const generated = generateServiceWorkerShell({
    files,
    startUrl,
    aliases,
    statusUpdates,
    cachePrefix,
    activationCache,
    activationRecord,
    releaseMessage,
    applyMessage,
    assetsPrefix,
  });

  await fs.writeFile(`${baseDir}/${outputFile}`, generated.script);
  return generated;
}

export interface ActivationMetadata {
  active: string;
  predecessor: string;
}

export interface SwCacheLike {
  addAll(requests: readonly string[]): Promise<void>;
  match(request: string | { url: string }, options?: { ignoreVary?: boolean }): Promise<unknown>;
  put(request: string, response: unknown): Promise<void>;
}

export interface SwCacheStorageLike {
  has(cacheName: string): Promise<boolean>;
  open(cacheName: string): Promise<SwCacheLike>;
  keys(): Promise<string[]>;
  delete(cacheName: string): Promise<boolean>;
}

export interface SwMessageEventLike {
  source?: { type?: string; url?: string } | null;
  data: unknown;
  ports?: readonly { postMessage(message: unknown): void }[];
  waitUntil?(promise: Promise<unknown>): void;
}

export interface SwExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface SwFetchEventLike {
  request: {
    method: string;
    mode?: string;
    url: string;
  };
  respondWith(response: Promise<unknown>): void;
}

export interface SwGlobalScopeLike {
  registration: { scope: string };
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, listener: (event: never) => void): void;
  caches?: SwCacheStorageLike;
  fetch?: (request: unknown) => Promise<unknown>;
  Response?: new (body: string) => unknown;
}

export interface ServiceWorkerShellControllerOptions extends ServiceWorkerProtocolConfig {
  cacheName: string;
  shellPaths: readonly string[];
  aliases?: readonly string[];
  statusUpdates?: boolean;
  release?: string;
}

export interface ServiceWorkerShellController {
  readonly cacheName: string;
  readonly release: string | null;
  resolveShellUrls(scope: string): string[];
  resolveWalletPaths(scope: string): string[];
  handleInstall(scope: SwGlobalScopeLike, event: SwExtendableEventLike): void;
  handleActivate(scope: SwGlobalScopeLike, event: SwExtendableEventLike): void;
  handleMessage(scope: SwGlobalScopeLike, event: SwMessageEventLike): void;
  handleFetch(scope: SwGlobalScopeLike, event: SwFetchEventLike): void;
  attach(scope: SwGlobalScopeLike): void;
}

/**
 * Creates a reusable TypeScript Service Worker lifecycle controller matching
 * the exact Safari-safe install, activate, message, and fetch behavior of
 * `generateServiceWorkerShell`.
 */
export function createServiceWorkerShellController(
  options: ServiceWorkerShellControllerOptions,
): ServiceWorkerShellController {
  if (options.shellPaths.length === 0) {
    throw new RangeError('createServiceWorkerShellController requires at least one shell path');
  }

  const cacheName = options.cacheName;
  const aliases = options.aliases ?? [];
  const statusUpdates = options.statusUpdates ?? false;
  const cachePrefix = options.cachePrefix ?? DEFAULT_CACHE_PREFIX;
  const activationCache = options.activationCache ?? DEFAULT_ACTIVATION_CACHE;
  const activationRecord = options.activationRecord ?? DEFAULT_ACTIVATION_RECORD;
  const releaseMessage = options.releaseMessage ?? DEFAULT_RELEASE_MESSAGE;
  const applyMessage = options.applyMessage ?? DEFAULT_APPLY_MESSAGE;
  const assetsPrefix = options.assetsPrefix ?? DEFAULT_ASSETS_PREFIX;
  const release = statusUpdates ? (options.release ?? null) : null;

  function resolveShellUrls(scope: string): string[] {
    return options.shellPaths.map((file) => new URL(file, scope).href);
  }

  function resolveWalletPaths(scope: string): string[] {
    return walletPaths(scope, options.shellPaths[0]!, aliases);
  }

  function getCaches(scope: SwGlobalScopeLike): SwCacheStorageLike {
    const store = scope.caches ?? (globalThis as unknown as { caches?: SwCacheStorageLike }).caches;
    if (!store) throw new Error('CacheStorage is unavailable in this Service Worker environment');
    return store;
  }

  function createJsonResponse(scope: SwGlobalScopeLike, value: ActivationMetadata): unknown {
    const ResponseCtor = scope.Response ?? (globalThis as unknown as { Response?: new (body: string) => unknown }).Response;
    if (ResponseCtor) {
      return new ResponseCtor(JSON.stringify(value));
    }
    return {
      async json() {
        return value;
      },
    };
  }

  async function readActivation(
    metadata: SwCacheLike,
    recordUrl: string,
  ): Promise<ActivationMetadata | null> {
    const entry = (await metadata.match(recordUrl)) as { json?: () => Promise<ActivationMetadata> } | null | undefined;
    return entry && typeof entry.json === 'function' ? entry.json() : null;
  }

  async function findLegacyShell(
    cachesApi: SwCacheStorageLike,
    previous: readonly string[],
    allowedPaths: readonly string[],
  ): Promise<string> {
    for (const key of previous) {
      const cache = await cachesApi.open(key);
      for (const path of allowedPaths) {
        if (await cache.match(path)) return key;
      }
    }
    return '';
  }

  function handleInstall(scope: SwGlobalScopeLike, event: SwExtendableEventLike): void {
    const cachesApi = getCaches(scope);
    const shellUrls = resolveShellUrls(scope.registration.scope);
    if (statusUpdates) {
      event.waitUntil((async () => {
        const existed = await cachesApi.has(cacheName);
        const cache = await cachesApi.open(cacheName);
        try {
          await cache.addAll(shellUrls);
        } catch (error) {
          if (!existed) await cachesApi.delete(cacheName);
          throw error;
        }
      })());
    } else {
      event.waitUntil(cachesApi.open(cacheName).then((cache) => cache.addAll(shellUrls)));
    }
  }

  function handleActivate(scope: SwGlobalScopeLike, event: SwExtendableEventLike): void {
    const cachesApi = getCaches(scope);
    const allowedPaths = resolveWalletPaths(scope.registration.scope);
    const recordUrl = new URL(activationRecord, scope.registration.scope).href;

    event.waitUntil((async () => {
      const keys = await cachesApi.keys();
      const previous = keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName);
      if (statusUpdates) {
        const metadata = await cachesApi.open(activationCache);
        const saved = await readActivation(metadata, recordUrl);
        const predecessor = saved
          ? (saved.active === cacheName ? saved.predecessor : saved.active)
          : await findLegacyShell(cachesApi, previous, allowedPaths);
        await metadata.put(recordUrl, createJsonResponse(scope, { active: cacheName, predecessor }));
        const evicted = saved?.predecessor;
        if (evicted && evicted !== cacheName && evicted !== predecessor) {
          await cachesApi.delete(evicted);
        }
      } else {
        await Promise.all(previous.map((key) => cachesApi.delete(key)));
      }
      await scope.clients.claim();
    })());
  }

  function handleMessage(scope: SwGlobalScopeLike, event: SwMessageEventLike): void {
    if (!statusUpdates) return;
    if (event.source?.type !== 'window' || !event.source.url) return;
    const allowedPaths = resolveWalletPaths(scope.registration.scope);
    if (!isAllowedWalletClientUrl(event.source.url, allowedPaths)) return;

    if (event.data === releaseMessage) {
      event.ports?.[0]?.postMessage(release);
    }
    if (event.data === applyMessage) {
      const promotion = scope.skipWaiting();
      event.waitUntil?.(promotion);
    }
  }

  function handleFetch(scope: SwGlobalScopeLike, event: SwFetchEventLike): void {
    const { request } = event;
    if (request.method !== 'GET') return;

    const cachesApi = getCaches(scope);
    const shellUrls = resolveShellUrls(scope.registration.scope);
    const allowedPaths = resolveWalletPaths(scope.registration.scope);
    const assetsUrlPrefix = new URL(assetsPrefix, scope.registration.scope).href;
    const recordUrl = new URL(activationRecord, scope.registration.scope).href;

    if (request.mode === 'navigate' && allowedPaths.includes(request.url)) {
      event.respondWith(
        cachesApi.open(cacheName).then((cache) => cache.match(shellUrls[0]!, { ignoreVary: true })),
      );
    } else if (shellUrls.includes(request.url)) {
      event.respondWith(
        cachesApi.open(cacheName).then((cache) => cache.match(request, { ignoreVary: true })),
      );
    } else if (statusUpdates && request.url.startsWith(assetsUrlPrefix)) {
      const fetchFn = scope.fetch ?? globalThis.fetch;
      event.respondWith((async () => {
        const saved = await readActivation(await cachesApi.open(activationCache), recordUrl);
        const previous = saved?.active === cacheName ? saved.predecessor : '';
        const cached = previous && (await cachesApi.has(previous))
          ? await (await cachesApi.open(previous)).match(request)
          : undefined;
        return cached || fetchFn(request as unknown as Request);
      })());
    }
  }

  function attach(scope: SwGlobalScopeLike): void {
    if (statusUpdates) {
      scope.addEventListener('message', (event: SwMessageEventLike) => handleMessage(scope, event));
    }
    scope.addEventListener('install', (event: SwExtendableEventLike) => handleInstall(scope, event));
    scope.addEventListener('activate', (event: SwExtendableEventLike) => handleActivate(scope, event));
    scope.addEventListener('fetch', (event: SwFetchEventLike) => handleFetch(scope, event));
  }

  return {
    cacheName,
    release,
    resolveShellUrls,
    resolveWalletPaths,
    handleInstall,
    handleActivate,
    handleMessage,
    handleFetch,
    attach,
  };
}
