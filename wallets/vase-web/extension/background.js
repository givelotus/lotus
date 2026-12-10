import {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  CUSTOMER_INFO_FIELDS,
  WalletConnectError,
  createWalletConnectMessages,
  isWalletConnectProtocolErrorCode,
  normalizeOrigin,
  validateAuthRequest,
  validateCaip2ChainId,
  validateRequestedCustomerInfo,
} from '@givelotus/browser-connect/wallet';
import { createApprovalWindow } from './approval-window.js';
import { getRawExtensionApi } from './runtime-adapter.js';

export const PROTOCOL = BROWSER_CONNECT_PROTOCOL;
export const AUTH_TAG = BROWSER_CONNECT_AUTH_SCHEME;
export const SUPPORTED_METHODS = Object.freeze([
  'wallet_fulfillIntent',
  'wallet_authenticate',
  'wallet_disconnect',
]);
export { CUSTOMER_INFO_FIELDS };
export const SESSION_STORAGE_KEY = 'vase.browserConnect.pendingSessions.v1';
export const GRANT_KEY_PREFIX = 'vase.authGrant.v1:';
export const SWEEP_ALARM_NAME = 'vase-session-sweep';
export const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
export const DEFAULT_LIFETIME_MS = 90_000;

const VASE_MESSAGES = createWalletConnectMessages('Vase');

export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  try {
    normalizeOrigin(origin);
    return true;
  } catch {
    return false;
  }
}

/**
 * Derive browser-attested origin from extension `sender.origin` with `sender.url`
 * fallback for Safari/Firefox where `sender.origin` may be omitted (C5/C8).
 */
export function resolveSenderOrigin(sender) {
  if (!sender || typeof sender !== 'object') return null;
  if (typeof sender.origin === 'string' && sender.origin.length > 0) {
    return isAllowedOrigin(sender.origin) ? sender.origin : null;
  }
  if (typeof sender.url === 'string' && sender.url.length > 0) {
    try {
      const origin = new URL(sender.url).origin;
      return isAllowedOrigin(origin) ? origin : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Per-origin keyed `chrome.storage.local` grant store for MV3 Service Workers (C6/C8).
 * Each origin is stored under its own key (`vase.authGrant.v1:<origin>`) rather
 * than a shared array to prevent read-modify-write races across tabs/SW restarts.
 */
export function createExtensionGrantStore(api) {
  const local = api?.storage?.local;
  const keyFor = (origin) => `${GRANT_KEY_PREFIX}${normalizeOrigin(origin)}`;
  return {
    async get(origin) {
      if (!local?.get) return undefined;
      const key = keyFor(origin);
      const data = await local.get(key);
      const grant = data?.[key];
      return grant && typeof grant === 'object' ? grant : undefined;
    },
    async put(grant) {
      if (!local?.set) return;
      const key = keyFor(grant.origin);
      await local.set({ [key]: grant });
    },
    async delete(origin) {
      if (!local?.remove) return;
      const key = keyFor(origin);
      await local.remove(key);
    },
    async list() {
      if (!local?.get) return [];
      const all = await local.get(null);
      if (!all || typeof all !== 'object') return [];
      const grants = [];
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith(GRANT_KEY_PREFIX) && v && typeof v === 'object') {
          grants.push(v);
        }
      }
      return grants;
    },
  };
}

function toStructuredError(error, fallbackCode = 'invalid_request') {
  if (error instanceof WalletConnectError) {
    return { code: error.code, message: error.message };
  }
  if (error && typeof error === 'object') {
    const code = isWalletConnectProtocolErrorCode(error.code) ? error.code : fallbackCode;
    const message =
      typeof error.message === 'string' && error.message.trim()
        ? error.message
        : VASE_MESSAGES[code] ?? VASE_MESSAGES.invalid_request;
    return { code, message };
  }
  if (typeof error === 'string' && error.trim()) {
    return { code: fallbackCode, message: error };
  }
  return { code: fallbackCode, message: VASE_MESSAGES[fallbackCode] ?? VASE_MESSAGES.invalid_request };
}

export function validateBrowserConnectRequest(request, now = Date.now()) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    request.protocol !== PROTOCOL ||
    typeof request.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(request.id)
  ) {
    throw new WalletConnectError('invalid_request', 'Invalid request envelope.');
  }

  if (request.method === 'wallet_authenticate' || request.method === 'wallet_disconnect') {
    return validateAuthRequest(request, now);
  }

  if (request.method === 'wallet_fulfillIntent') {
    validateCaip2ChainId(request.caip2);
    const intent = request.intent;
    if (!intent || typeof intent !== 'object' || Array.isArray(intent)) {
      throw new WalletConnectError('invalid_request', 'Missing intent payload.');
    }
    if (intent.kind === 'payment') {
      if (typeof intent.recipient !== 'string' || !intent.recipient.trim()) {
        throw new WalletConnectError('invalid_request', 'Missing payment recipient.');
      }
      const atoms =
        typeof intent.amountAtoms === 'bigint'
          ? intent.amountAtoms
          : typeof intent.amountAtoms === 'number' && Number.isSafeInteger(intent.amountAtoms)
            ? BigInt(intent.amountAtoms)
            : typeof intent.amountAtoms === 'string' && /^\d+$/.test(intent.amountAtoms)
              ? BigInt(intent.amountAtoms)
              : null;
      if (atoms === null || atoms <= 0n) {
        throw new WalletConnectError('invalid_request', 'Invalid payment amountAtoms.');
      }
      if (intent.memo !== undefined && (typeof intent.memo !== 'string' || intent.memo.length > 140)) {
        throw new WalletConnectError(
          'invalid_request',
          'Payment memo must be a string of at most 140 characters.',
        );
      }
      if (intent.expiresAt !== undefined) {
        if (typeof intent.expiresAt !== 'number' || !Number.isFinite(intent.expiresAt)) {
          throw new WalletConnectError('invalid_request', 'Invalid payment expiresAt.');
        }
        if (intent.expiresAt <= now) {
          throw new WalletConnectError('expired', 'Payment quote has expired.');
        }
      }
    }
    const requestedCustomerInfo = validateRequestedCustomerInfo(request.requestedCustomerInfo);
    return {
      protocol: PROTOCOL,
      id: request.id,
      method: 'wallet_fulfillIntent',
      caip2: request.caip2,
      broadcast: request.broadcast !== false,
      intent,
      ...(requestedCustomerInfo ? { requestedCustomerInfo } : {}),
    };
  }

  throw new WalletConnectError('unsupported_method', VASE_MESSAGES.unsupported_method);
}

export function createBackgroundController(api, options = {}) {
  const lifetimeMs = options.lifetimeMs ?? DEFAULT_LIFETIME_MS;
  const now = options.now ?? (() => Date.now());
  const grants = options.grants ?? createExtensionGrantStore(api);
  const activeByTab = new Map();
  const pendingById = new Map();
  let approvalPort = null;
  let offscreenPromise = null;

  async function persistPending() {
    if (!api?.storage?.session?.set) return;
    const summary = [...pendingById.values()].map((item) => ({
      id: item.id,
      origin: item.origin,
      method: item.request.method,
      createdAt: item.createdAt,
    }));
    try {
      await api.storage.session.set({ [SESSION_STORAGE_KEY]: summary });
    } catch {
      // Ignore storage quota or transient SW errors.
    }
  }

  const restored = (async () => {
    if (!api?.storage?.session?.get) return;
    try {
      const stored = await api.storage.session.get(SESSION_STORAGE_KEY);
      const list = Array.isArray(stored?.[SESSION_STORAGE_KEY]) ? stored[SESSION_STORAGE_KEY] : [];
      const cutoff = now() - lifetimeMs;
      const fresh = list.filter((entry) => typeof entry?.createdAt === 'number' && entry.createdAt > cutoff);
      if (fresh.length !== list.length && api.storage.session.set) {
        await api.storage.session.set({ [SESSION_STORAGE_KEY]: fresh });
      }
    } catch {
      // Ignore restore errors on fresh install.
    }
  })();

  async function ensureOffscreenWarmup() {
    if (typeof api?.offscreen?.createDocument !== 'function') return false;
    if (offscreenPromise) return offscreenPromise;
    offscreenPromise = (async () => {
      try {
        if (typeof api.offscreen.hasDocument === 'function') {
          const exists = await api.offscreen.hasDocument();
          if (exists) return true;
        }
        await api.offscreen.createDocument({
          url: OFFSCREEN_DOCUMENT_PATH,
          reasons: ['BLOBS'],
          justification: 'Warm up Vase wallet assets and V8 bytecode for fast popup boot.',
        });
        return true;
      } catch {
        return false;
      } finally {
        offscreenPromise = null;
      }
    })();
    return offscreenPromise;
  }

  function finishSession(session, error, result, { keepWindowOpen = false } = {}) {
    if (session.finished) return;
    session.finished = true;
    activeByTab.delete(session.tabId);
    if (session.id) {
      pendingById.delete(session.id);
    }
    if (session.timer) clearTimeout(session.timer);
    if (!session.disconnected && session.id) {
      try {
        session.port.postMessage({
          protocol: PROTOCOL,
          id: session.id,
          ...(error ? { error: toStructuredError(error) } : { result }),
        });
      } catch {
        // Port already closed.
      }
    }
    if (!session.disconnected) {
      try {
        session.port.disconnect();
      } catch {
        // Ignore.
      }
    }
    void persistPending();
    // C5/C6/C8: on 'account_unsupported' (keepWindowOpen: true), resolve the RP port
    // immediately while leaving the approval window open until the user closes it.
    if (pendingById.size === 0 && !keepWindowOpen) {
      void approvalWindow.close();
    }
  }

  function cancelTabSession(tabId, reason = { code: 'disconnected', message: VASE_MESSAGES.disconnected }) {
    const session = activeByTab.get(tabId);
    if (session && !session.finished) {
      finishSession(session, reason);
    }
  }

  function rejectAllPending(error) {
    for (const item of [...pendingById.values()]) {
      finishSession(item.session, error);
    }
  }

  const approvalWindow = createApprovalWindow({
    api,
    onClosedByUser: () => rejectAllPending({ code: 'user_rejected', message: VASE_MESSAGES.user_rejected }),
  });

  // Cancel any in-flight request if the originating tab navigates, closes, or is replaced (C5/C8).
  api?.tabs?.onRemoved?.addListener?.((tabId) => cancelTabSession(tabId));
  api?.tabs?.onReplaced?.addListener?.((_addedTabId, removedTabId) => cancelTabSession(removedTabId));
  api?.tabs?.onUpdated?.addListener?.((tabId, changeInfo) => {
    if (changeInfo?.url || changeInfo?.status === 'loading') {
      cancelTabSession(tabId);
    }
  });

  function sweepExpired() {
    const current = now();
    for (const item of [...pendingById.values()]) {
      if (current - item.createdAt >= lifetimeMs) {
        finishSession(item.session, { code: 'expired', message: VASE_MESSAGES.expired });
      }
    }
  }

  function notifyApprovalPort() {
    if (!approvalPort) return;
    const requests = [...pendingById.values()].map((item) => ({
      id: item.id,
      origin: item.origin,
      request: item.request,
      createdAt: item.createdAt,
    }));
    try {
      approvalPort.postMessage({ type: 'pending-requests', requests });
    } catch {
      approvalPort = null;
    }
  }

  async function bindPagePort(port) {
    await restored;
    const sender = port?.sender;
    const runtimeId = api?.runtime?.id;
    const verifiedOrigin = resolveSenderOrigin(sender);
    const lifecycleOk =
      sender?.documentLifecycle === undefined || sender.documentLifecycle === 'active';
    if (
      !sender ||
      (runtimeId && sender.id !== runtimeId) ||
      !verifiedOrigin ||
      sender.frameId !== 0 ||
      !lifecycleOk ||
      typeof sender.tab?.id !== 'number' ||
      activeByTab.has(sender.tab.id)
    ) {
      port.disconnect();
      return;
    }

    const session = {
      port,
      tabId: sender.tab.id,
      origin: verifiedOrigin,
      createdAt: now(),
      ready: false,
      finished: false,
      disconnected: false,
    };
    session.timer = setTimeout(
      () => finishSession(session, { code: 'expired', message: VASE_MESSAGES.expired }),
      lifetimeMs,
    );
    activeByTab.set(session.tabId, session);

    port.onDisconnect.addListener(() => {
      session.disconnected = true;
      finishSession(session);
    });

    port.onMessage.addListener((message) => {
      if (session.finished) return;
      if (!session.ready) {
        if (
          message?.type !== 'handshake-init' ||
          message.protocol !== PROTOCOL ||
          message.origin !== verifiedOrigin ||
          message.isTopFrame !== true
        ) {
          finishSession(session);
          return;
        }
        session.ready = true;
        port.postMessage({
          protocol: PROTOCOL,
          type: 'handshake-ack',
          methods: [...SUPPORTED_METHODS],
          authTag: AUTH_TAG,
          walletId: 'vase-extension',
          name: 'Vase',
        });
        return;
      }

      if (message?.type !== 'request') return;
      if (session.id) {
        const dupId = typeof message.request?.id === 'string' ? message.request.id.slice(0, 80) : '';
        try {
          port.postMessage({
            protocol: PROTOCOL,
            id: dupId,
            error: { code: 'busy', message: VASE_MESSAGES.busy },
          });
        } catch {}
        return;
      }

      let validated;
      try {
        if (now() - session.createdAt >= lifetimeMs) {
          throw new WalletConnectError('expired', VASE_MESSAGES.expired);
        }
        validated = validateBrowserConnectRequest(message.request, now());
      } catch (err) {
        session.id = typeof message.request?.id === 'string' ? message.request.id.slice(0, 80) : '';
        finishSession(session, toStructuredError(err, 'invalid_request'));
        return;
      }

      session.id = validated.id;

      // Handle wallet_disconnect directly against per-origin chrome.storage.local grants.
      if (validated.method === 'wallet_disconnect') {
        void grants
          .delete(verifiedOrigin)
          .then(() => finishSession(session, undefined, { disconnected: true }))
          .catch(() => finishSession(session, { code: 'invalid_request', message: VASE_MESSAGES.invalid_request }));
        return;
      }

      // Global single-pending-approval mutex across all tabs (C5/C8).
      if (pendingById.size > 0) {
        finishSession(session, { code: 'busy', message: VASE_MESSAGES.busy });
        return;
      }

      pendingById.set(validated.id, {
        id: validated.id,
        origin: verifiedOrigin,
        request: validated,
        createdAt: now(),
        session,
      });
      void persistPending();
      notifyApprovalPort();
      approvalWindow.show().catch(() =>
        finishSession(session, { code: 'unavailable', message: 'Could not open the approval window.' }),
      );
    });
  }

  async function bindApprovalPort(port) {
    await restored;
    const sender = port?.sender;
    const runtimeId = api?.runtime?.id;
    if (
      !sender ||
      (runtimeId && sender.id !== runtimeId) ||
      sender.frameId !== 0 ||
      !approvalWindow.owns(sender.tab)
    ) {
      port.disconnect();
      return;
    }
    approvalPort = port;
    notifyApprovalPort();

    port.onDisconnect.addListener(() => {
      if (approvalPort === port) approvalPort = null;
    });

    port.onMessage.addListener((decision) => {
      const item = pendingById.get(decision?.id);
      if (!item || item.session.finished) return;
      if (now() - item.createdAt >= lifetimeMs) {
        finishSession(item.session, { code: 'expired', message: VASE_MESSAGES.expired });
        return;
      }
      if (decision.approved !== true) {
        const structured = toStructuredError(decision.error, 'user_rejected');
        const keepWindowOpen =
          decision.keepWindowOpen === true || structured.code === 'account_unsupported';
        finishSession(item.session, structured, undefined, { keepWindowOpen });
        return;
      }
      finishSession(item.session, undefined, decision.result);
    });
  }

  api?.runtime?.onConnect?.addListener?.((port) => {
    if (port.name === 'vase-browser-connect') {
      void bindPagePort(port);
    } else if (port.name === 'vase-approval') {
      void bindApprovalPort(port);
    } else {
      port.disconnect();
    }
  });

  // Navigation-only pairing hint: focus an existing wallet.lotus.net tab and ask
  // it to open Pair / Add Device, or open https://wallet.lotus.net/?pair=1.
  // Never reads, relays, or mutates any wallet secret.
  api?.runtime?.onMessage?.addListener?.((message, sender, sendResponse) => {
    if (
      message?.channel !== 'vase-extension-pair/1' ||
      message.type !== 'open-web-pairing' ||
      sender?.id !== api.runtime?.id
    ) {
      return undefined;
    }
    (async () => {
      try {
        const tabs =
          typeof api.tabs?.query === 'function'
            ? await api.tabs.query({ url: 'https://wallet.lotus.net/*' })
            : [];
        const existing = Array.isArray(tabs) ? tabs.find((t) => typeof t?.id === 'number') : null;
        if (existing) {
          if (typeof api.tabs?.update === 'function') {
            await api.tabs.update(existing.id, { active: true }).catch(() => {});
          }
          if (typeof existing.windowId === 'number' && typeof api.windows?.update === 'function') {
            await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
          }
          if (typeof api.tabs?.sendMessage === 'function') {
            await api.tabs
              .sendMessage(existing.id, {
                channel: 'vase-extension-pair/1',
                type: 'open-pairing-ui',
              })
              .catch(() => {});
          }
          sendResponse?.({ ok: true, reusedTab: true });
          return;
        }
        if (typeof api.tabs?.create === 'function') {
          await api.tabs.create({ url: 'https://wallet.lotus.net/?pair=1', active: true });
          sendResponse?.({ ok: true, reusedTab: false });
          return;
        }
        sendResponse?.({ ok: false });
      } catch {
        sendResponse?.({ ok: false });
      }
    })();
    return true;
  });

  api?.alarms?.create?.(SWEEP_ALARM_NAME, { periodInMinutes: 1 });
  api?.alarms?.onAlarm?.addListener?.((alarm) => {
    if (alarm?.name === SWEEP_ALARM_NAME) {
      void restored.then(() => sweepExpired());
    }
  });

  api?.runtime?.onInstalled?.addListener?.(() => {
    void ensureOffscreenWarmup();
  });
  api?.runtime?.onStartup?.addListener?.(() => {
    void ensureOffscreenWarmup();
  });

  return {
    restored,
    grants,
    ensureOffscreenWarmup,
    sweepExpired,
    getPendingRequests: () => [...pendingById.values()].map(({ id, origin, request, createdAt }) => ({
      id,
      origin,
      request,
      createdAt,
    })),
  };
}

const runtimeApi = getRawExtensionApi();
if (runtimeApi) {
  createBackgroundController(runtimeApi);
}
