import { isUpdatableWalletPath } from './paths.ts';
import { DEFAULT_APPLY_MESSAGE, DEFAULT_RELEASE_MESSAGE } from './sw-shell.ts';

export const DEFAULT_UPDATE_STORAGE_KEY = 'lotus:pwa-update-from';
export const DEFAULT_RELEASE_TIMEOUT_MS = 1500;
export const DEFAULT_APPLY_TIMEOUT_MS = 8000;

const RELEASE_HEX_PATTERN = /^[0-9a-f]{64}$/;

export interface EventTargetLike {
  addEventListener(
    type: string,
    listener: (...args: unknown[]) => void,
    options?: { signal?: AbortSignal },
  ): void;
}

export interface MessagePortLike {
  onmessage: ((this: never, event: MessageEvent<unknown>) => unknown) | null;
  postMessage?(message: unknown): void;
  close(): void;
}

export interface MessageChannelLike {
  readonly port1: MessagePortLike;
  readonly port2: MessagePortLike;
}

export interface ServiceWorkerLike extends EventTargetLike {
  readonly state: string;
  postMessage(message: unknown, transfer?: unknown[]): void;
}

export interface ServiceWorkerRegistrationLike extends EventTargetLike {
  readonly installing: ServiceWorkerLike | null;
  readonly waiting: ServiceWorkerLike | null;
  readonly active: ServiceWorkerLike | null;
  update(): Promise<void>;
}

export interface ServiceWorkerContainerLike extends EventTargetLike {
  readonly controller: ServiceWorkerLike | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocationLike {
  readonly origin: string;
  readonly pathname: string;
  readonly search: string;
  reload(): void;
}

export interface DocumentLike extends EventTargetLike {
  readonly hidden: boolean;
}

export interface NavigatorLike {
  readonly onLine: boolean;
  readonly serviceWorker?: ServiceWorkerContainerLike;
}

export interface PwaUpdateEnvironment {
  window: EventTargetLike;
  document: DocumentLike;
  location: LocationLike;
  navigator: NavigatorLike;
  sessionStorage: StorageLike | null;
  createMessageChannel: () => MessageChannelLike;
  setTimeout: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout> | undefined) => void;
}

export interface PwaUpdateMessages {
  noUpdateReady: string;
  applyFailed: string;
  applyTimedOut: string;
}

export const DEFAULT_PWA_UPDATE_MESSAGES: Readonly<PwaUpdateMessages> = {
  noUpdateReady: 'No app update is ready yet.',
  applyFailed: 'Could not apply this update. Check again when you’re online.',
  applyTimedOut: 'The update hasn’t finished. Try again when you’re online.',
};

export interface PwaUpdateState {
  readonly updateReady: boolean;
  readonly applying: boolean;
  readonly online: boolean;
  readonly updateError: string;
  readonly updated: boolean;
}

export interface BeforeUpdateContext {
  /**
   * Verified 64-character SHA-256 release identifier of the target Service Worker,
   * or `null` if the worker did not report one.
   */
  readonly release: string | null;
  /**
   * True when a waiting worker will be promoted via `skipWaiting()`,
   * false when the controller was already replaced and only a reload is needed.
   */
  readonly hasWaitingWorker: boolean;
}

export interface PwaUpdateControllerOptions {
  /**
   * Promise resolving to the Service Worker registration (or null/undefined if unavailable).
   */
  registrationReady: Promise<ServiceWorkerRegistrationLike | null | undefined> | null | undefined;
  /**
   * Expected application origin (for example `'https://wallet.lotus.net'`).
   */
  origin: string;
  /**
   * Scope base pathname. Defaults to `'/'`.
   */
  basePath?: string;
  /**
   * Updatable alias pathnames. Defaults to `['/live.html']`.
   */
  aliases?: readonly string[];
  /**
   * Whether `basePath` itself is updatable. Defaults to `true`.
   */
  includeRoot?: boolean;
  /**
   * `sessionStorage` key used to confirm the release hash after reload.
   * Defaults to `'lotus:pwa-update-from'`.
   */
  storageKey?: string;
  /**
   * Message token sent to probe a Service Worker's release hash.
   * Defaults to `'LOTUS_PWA_RELEASE'`.
   */
  releaseMessage?: string;
  /**
   * Message token sent to instruct a waiting Service Worker to call `skipWaiting()`.
   * Defaults to `'LOTUS_PWA_APPLY_UPDATE'`.
   */
  applyMessage?: string;
  /**
   * Timeout in milliseconds when probing a worker's release hash. Defaults to `1500`.
   */
  releaseTimeoutMs?: number;
  /**
   * Timeout in milliseconds waiting for a promoted worker to activate. Defaults to `8000`.
   */
  applyTimeoutMs?: number;
  /**
   * Optional user-facing message overrides.
   */
  messages?: Partial<PwaUpdateMessages>;
  /**
   * Optional hook invoked right before promoting the waiting worker and reloading
   * (for example, auto-locking an unlocked wallet or flushing local state).
   * Returning `false` cancels the update cleanly without setting an error.
   */
  beforeUpdate?: (context: BeforeUpdateContext) => void | boolean | Promise<void | boolean>;
  /**
   * Optional initial subscriber notified whenever state changes.
   */
  onStateChange?: (state: PwaUpdateState) => void;
  /**
   * Optional runtime environment overrides (primarily for testing or custom shells).
   */
  env?: Partial<PwaUpdateEnvironment>;
}

export interface ReadReleaseOptions {
  releaseMessage?: string;
  timeoutMs?: number;
  createMessageChannel?: () => MessageChannelLike;
  setTimeout?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (id: ReturnType<typeof setTimeout> | undefined) => void;
}

export interface PwaUpdateController {
  getState(): PwaUpdateState;
  subscribe(listener: (state: PwaUpdateState) => void): () => void;
  start(): Promise<void>;
  stop(): void;
  checkForUpdate(): Promise<void>;
  applyUpdate(): Promise<boolean>;
  retryUpdateCheck(): Promise<void>;
}

/**
 * Probes a Service Worker for its 64-character hex release digest over a
 * dedicated `MessageChannel`, closing the port cleanly on reply or timeout.
 */
export function readServiceWorkerRelease(
  worker: ServiceWorkerLike | null | undefined,
  options: ReadReleaseOptions = {},
): Promise<string | null> {
  if (!worker) return Promise.resolve(null);
  const releaseMessage = options.releaseMessage ?? DEFAULT_RELEASE_MESSAGE;
  const timeoutMs = options.timeoutMs ?? DEFAULT_RELEASE_TIMEOUT_MS;
  const createChannel = options.createMessageChannel ?? (() => new MessageChannel());
  const schedule = options.setTimeout ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
  const cancel = options.clearTimeout ?? ((id) => globalThis.clearTimeout(id));

  return new Promise((resolve) => {
    const { port1, port2 } = createChannel();
    let settled = false;
    const timer = schedule(() => finish(null), timeoutMs);

    function finish(value: unknown): void {
      if (settled) return;
      settled = true;
      cancel(timer);
      try {
        port1.close();
      } catch {
        // Ignore port close failures on torn-down contexts.
      }
      resolve(typeof value === 'string' && RELEASE_HEX_PATTERN.test(value) ? value : null);
    }

    port1.onmessage = (event: { data: unknown }) => finish(event.data);
    try {
      worker.postMessage(releaseMessage, [port2]);
    } catch {
      finish(null);
    }
  });
}

function defaultEnvironment(): PwaUpdateEnvironment {
  let storage: StorageLike | null = null;
  try {
    storage = globalThis.sessionStorage ?? null;
  } catch {
    storage = null;
  }
  return {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
    navigator: globalThis.navigator,
    sessionStorage: storage,
    createMessageChannel: () => new MessageChannel(),
    setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
  };
}

/**
 * Creates a framework-agnostic, Safari/iOS/Chromium-safe PWA update controller
 * with one-click waiting-worker promotion, optional `beforeUpdate` hook (such as
 * auto-locking a wallet), and post-reload release confirmation.
 */
export function createPwaUpdateController(
  options: PwaUpdateControllerOptions,
): PwaUpdateController {
  const env: PwaUpdateEnvironment = {
    ...defaultEnvironment(),
    ...options.env,
  };
  const storageKey = options.storageKey ?? DEFAULT_UPDATE_STORAGE_KEY;
  const releaseMessage = options.releaseMessage ?? DEFAULT_RELEASE_MESSAGE;
  const applyMessage = options.applyMessage ?? DEFAULT_APPLY_MESSAGE;
  const releaseTimeoutMs = options.releaseTimeoutMs ?? DEFAULT_RELEASE_TIMEOUT_MS;
  const applyTimeoutMs = options.applyTimeoutMs ?? DEFAULT_APPLY_TIMEOUT_MS;
  const messages: PwaUpdateMessages = {
    ...DEFAULT_PWA_UPDATE_MESSAGES,
    ...options.messages,
  };
  const pathOptions = {
    basePath: options.basePath,
    aliases: options.aliases,
    includeRoot: options.includeRoot,
  };

  let state: PwaUpdateState = {
    updateReady: false,
    applying: false,
    online: Boolean(env.navigator?.onLine),
    updateError: '',
    updated: false,
  };

  const listeners = new Set<(next: PwaUpdateState) => void>();
  if (options.onStateChange) {
    listeners.add(options.onStateChange);
  }

  let lifetime: AbortController | null = null;
  let started = false;
  let registration: ServiceWorkerRegistrationLike | null = null;
  let checking = false;
  let applyTimer: ReturnType<typeof setTimeout> | undefined;
  let controller: ServiceWorkerLike | null = null;
  let observedWorker: ServiceWorkerLike | null = null;
  let activation: AbortController | null = null;

  function setState(patch: Partial<PwaUpdateState>): void {
    const next: PwaUpdateState = { ...state, ...patch };
    if (
      next.updateReady === state.updateReady
      && next.applying === state.applying
      && next.online === state.online
      && next.updateError === state.updateError
      && next.updated === state.updated
    ) {
      return;
    }
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
  }

  function readRelease(worker: ServiceWorkerLike | null | undefined): Promise<string | null> {
    return readServiceWorkerRelease(worker, {
      releaseMessage,
      timeoutMs: releaseTimeoutMs,
      createMessageChannel: env.createMessageChannel,
      setTimeout: env.setTimeout,
      clearTimeout: env.clearTimeout,
    });
  }

  function controllerWasReplaced(): boolean {
    const sw = env.navigator.serviceWorker;
    if (!sw || !registration || !controller) return false;
    const current = sw.controller;
    const active = registration.active;
    return Boolean(
      (current && current !== controller)
      || (active?.state === 'activated' && active !== controller),
    );
  }

  function showWaitingUpdate(): void {
    const sw = env.navigator.serviceWorker;
    if (!sw || !registration) return;
    controller ??= sw.controller;
    setState({
      updateReady: Boolean(controller && (registration.waiting || controllerWasReplaced())),
    });
  }

  function watchInstallation(): void {
    if (!registration || !lifetime) return;
    const worker = registration.installing ?? registration.waiting;
    if (worker && worker !== observedWorker) {
      observedWorker = worker;
      worker.addEventListener('statechange', showWaitingUpdate, { signal: lifetime.signal });
    }
    showWaitingUpdate();
  }

  async function checkForUpdate(): Promise<void> {
    const online = Boolean(env.navigator.onLine);
    setState({ online });
    if (!online || !registration || checking || state.applying || env.document.hidden) return;
    checking = true;
    try {
      await registration.update();
    } catch {
      // Keep serving the installed app when the server cannot be reached.
    } finally {
      checking = false;
      if (lifetime && !lifetime.signal.aborted) {
        watchInstallation();
      }
    }
  }

  function stopApplying(): void {
    env.clearTimeout(applyTimer);
    applyTimer = undefined;
    activation?.abort();
    activation = null;
    setState({ applying: false });
  }

  async function retryUpdateCheck(): Promise<void> {
    await checkForUpdate();
    setState({ updateError: state.updateReady ? '' : messages.noUpdateReady });
  }

  function reloadForUpdate(release: string | null): void {
    if (release && env.sessionStorage) {
      try {
        env.sessionStorage.setItem(storageKey, release);
      } catch {
        // Updates still run cleanly when storage is unavailable (e.g. Safari private mode).
      }
    }
    env.location.reload();
  }

  async function confirmUpdate(): Promise<void> {
    const sw = env.navigator.serviceWorker;
    if (!sw || !env.sessionStorage || !lifetime) return;
    try {
      const expected = env.sessionStorage.getItem(storageKey);
      if (expected && expected === await readRelease(sw.controller) && !lifetime.signal.aborted) {
        env.sessionStorage.removeItem(storageKey);
        setState({ updated: true });
      }
    } catch {
      // The update action still works when storage is unavailable.
    }
  }

  async function applyUpdate(): Promise<boolean> {
    const sw = env.navigator.serviceWorker;
    if (state.applying || !env.navigator.onLine || !registration || !sw) return false;

    const waiting = registration.waiting;
    const worker = waiting ?? (controllerWasReplaced() ? registration.active : null);
    if (!worker) {
      showWaitingUpdate();
      return false;
    }

    setState({ applying: true, updateError: '' });
    const release = await readRelease(worker);
    if (lifetime?.signal.aborted) {
      stopApplying();
      return false;
    }

    if (options.beforeUpdate) {
      try {
        const proceed = await options.beforeUpdate({
          release,
          hasWaitingWorker: Boolean(waiting),
        });
        if (lifetime?.signal.aborted) {
          stopApplying();
          return false;
        }
        if (proceed === false) {
          stopApplying();
          showWaitingUpdate();
          return false;
        }
      } catch {
        stopApplying();
        showWaitingUpdate();
        setState({ updateError: messages.applyFailed });
        return false;
      }
    }

    if (!waiting) {
      stopApplying();
      reloadForUpdate(release);
      return true;
    }

    return new Promise<boolean>((resolve) => {
      activation = new AbortController();
      const current = activation.signal;
      let resolved = false;

      function settle(value: boolean): void {
        if (resolved) return;
        resolved = true;
        resolve(value);
      }

      if (lifetime) {
        lifetime.signal.addEventListener('abort', () => settle(false), { once: true });
      }

      function finish(): void {
        if (current.aborted) return;
        if (sw!.controller === worker || worker!.state === 'activated') {
          stopApplying();
          reloadForUpdate(release);
          settle(true);
        } else if (worker!.state === 'redundant') {
          stopApplying();
          showWaitingUpdate();
          setState({ updateError: messages.applyFailed });
          settle(false);
        }
      }

      sw.addEventListener('controllerchange', finish, { signal: current });
      worker.addEventListener('statechange', finish, { signal: current });
      applyTimer = env.setTimeout(() => {
        stopApplying();
        showWaitingUpdate();
        setState({ updateError: messages.applyTimedOut });
        settle(false);
      }, applyTimeoutMs);

      try {
        worker.postMessage(applyMessage);
        finish();
      } catch {
        stopApplying();
        showWaitingUpdate();
        setState({ updateError: messages.applyFailed });
        settle(false);
      }
    });
  }

  async function start(): Promise<void> {
    if (started) return;
    started = true;
    lifetime = new AbortController();
    const { signal } = lifetime;

    const sw = env.navigator.serviceWorker;
    if (
      !options.registrationReady
      || !sw
      || env.location.origin !== options.origin
      || !isUpdatableWalletPath(env.location.pathname, pathOptions)
      || env.location.search
    ) {
      return;
    }

    const resolved = await options.registrationReady;
    if (!resolved || signal.aborted) return;
    registration = resolved;

    registration.addEventListener('updatefound', watchInstallation, { signal });
    controller = sw.controller;
    sw.addEventListener('controllerchange', () => {
      showWaitingUpdate();
      void confirmUpdate();
    }, { signal });

    void confirmUpdate();
    env.window.addEventListener('offline', () => setState({ online: false }), { signal });
    env.window.addEventListener('online', () => { void checkForUpdate(); }, { signal });
    env.window.addEventListener('focus', () => { void checkForUpdate(); }, { signal });
    env.document.addEventListener('visibilitychange', () => { void checkForUpdate(); }, { signal });

    watchInstallation();
    await checkForUpdate();
  }

  function stop(): void {
    lifetime?.abort();
    lifetime = null;
    started = false;
    observedWorker = null;
    stopApplying();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    stop,
    checkForUpdate,
    applyUpdate,
    retryUpdateCheck,
  };
}
