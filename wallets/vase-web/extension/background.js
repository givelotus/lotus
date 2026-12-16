import {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  CUSTOMER_INFO_FIELDS,
  WalletConnectError,
  createWalletConnectMessages,
  isWalletConnectProtocolErrorCode,
  normalizeOrigin,
  validateAuthRequest,
  validateFulfillIntentRequest,
  validateSessionAllowanceControlRequest,
  validateSessionAllowanceRequest,
} from '@givelotus/browser-connect/wallet';
import { createApprovalWindow } from './approval-window.js';
import {
  deserializeRuntimePayload,
  getRawExtensionApi,
  serializeRuntimePayload,
} from './runtime-adapter.js';

export const PROTOCOL = BROWSER_CONNECT_PROTOCOL;
export const AUTH_TAG = BROWSER_CONNECT_AUTH_SCHEME;
const localOrigin = typeof __VASE_EXTENSION_LOCAL_ORIGIN__ === 'string' ? __VASE_EXTENSION_LOCAL_ORIGIN__ : null;
const configuredWalletOrigin =
  typeof __VASE_EXTENSION_WALLET_ORIGIN__ === 'string' && __VASE_EXTENSION_WALLET_ORIGIN__
    ? __VASE_EXTENSION_WALLET_ORIGIN__
    : (localOrigin || 'https://wallet.lotus.net');
export const SUPPORTED_METHODS = Object.freeze([
  ...(!localOrigin ? [
    'wallet_fulfillIntent',
    'wallet_requestSessionAllowance',
    'wallet_revokeSessionAllowance',
    'wallet_getSessionAllowanceStatus',
  ] : []),
  'wallet_authenticate',
  'wallet_disconnect',
]);
export { CUSTOMER_INFO_FIELDS };
export const SESSION_STORAGE_KEY = 'vase.browserConnect.pendingSessions.v1';
export const GRANT_KEY_PREFIX = 'vase.authGrant.v1:';
export const SWEEP_ALARM_NAME = 'vase-session-sweep';
export const DEFAULT_LIFETIME_MS = 90_000;
export const ACCOUNT_HANDOFF_CHANNEL = 'vase-extension-account-handoff/1';
export const ACCOUNT_SESSION_STORAGE_KEY = 'vase.ext.accountSession';
export const ACCOUNT_NONCE_STORAGE_KEY = 'vase.ext.pendingLoginNonce';
export const ACCOUNT_NONCE_TTL_MS = 5 * 60 * 1000;
export const VAULT_SESSION_STORAGE_KEY = 'vase.ext.unlockedVaultSession.v1';
export const NODE_PROFILE_CACHE_PREFIX = 'vase.nodeProfile.v1:';

const VASE_MESSAGES = createWalletConnectMessages('Vase');

export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin || (localOrigin && origin !== localOrigin)) return false;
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
  if (!SUPPORTED_METHODS.includes(request.method)) {
    throw new WalletConnectError('unsupported_method', VASE_MESSAGES.unsupported_method);
  }

  if (request.method === 'wallet_authenticate' || request.method === 'wallet_disconnect') {
    return validateAuthRequest(request, now);
  }

  if (request.method === 'wallet_fulfillIntent') {
    return validateFulfillIntentRequest(request, now);
  }

  if (request.method === 'wallet_requestSessionAllowance') {
    return validateSessionAllowanceRequest(request, now);
  }

  if (
    request.method === 'wallet_revokeSessionAllowance' ||
    request.method === 'wallet_getSessionAllowanceStatus'
  ) {
    return validateSessionAllowanceControlRequest(request);
  }

  throw new WalletConnectError('unsupported_method', VASE_MESSAGES.unsupported_method);
}

export function createBackgroundController(api, options = {}) {
  const lifetimeMs = options.lifetimeMs ?? DEFAULT_LIFETIME_MS;
  const now = options.now ?? (() => Date.now());
  const expectedWalletOrigin = options.walletOrigin ?? configuredWalletOrigin;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const randomBytes =
    options.randomBytes ?? ((len) => globalThis.crypto.getRandomValues(new Uint8Array(len)));
  const grants = options.grants ?? createExtensionGrantStore(api);
  const activeByTab = new Map();
  const pendingById = new Map();
  let approvalPort = null;
  let pendingLoginNonce = null;

  function enforceTrustedSessionStorageAccess() {
    try {
      const result = api?.storage?.session?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Ignore browsers where storage.session.setAccessLevel is unsupported.
    }
  }

  enforceTrustedSessionStorageAccess();

  async function sweepExpiredVaultSession() {
    if (!api?.storage?.session?.get || !api?.storage?.session?.remove) return false;
    try {
      const stored = await api.storage.session.get(VAULT_SESSION_STORAGE_KEY);
      const entry = stored?.[VAULT_SESSION_STORAGE_KEY];
      if (entry === undefined || entry === null) return false;
      const expired =
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        typeof entry.expiresAt !== 'number' ||
        !Number.isFinite(entry.expiresAt) ||
        now() >= entry.expiresAt;
      if (expired) {
        await api.storage.session.remove(VAULT_SESSION_STORAGE_KEY);
        return true;
      }
    } catch {
      // Ignore transient storage errors during background sweep.
    }
    return false;
  }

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
    await sweepExpiredVaultSession();
  })();

  function finishSession(session, error, result, { keepWindowOpen = false } = {}) {
    if (session.finished) return;
    session.finished = true;
    if (activeByTab.get(session.tabId) === session) {
      activeByTab.delete(session.tabId);
    }
    if (session.id) {
      pendingById.delete(session.id);
    }
    if (session.timer) clearTimeout(session.timer);
    if (!session.disconnected && session.id) {
      try {
        session.port.postMessage(
          serializeRuntimePayload({
            protocol: PROTOCOL,
            id: session.id,
            ...(error ? { error: toStructuredError(error) } : { result }),
          }),
        );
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
    void sweepExpiredVaultSession();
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
      approvalPort.postMessage(serializeRuntimePayload({ type: 'pending-requests', requests }));
    } catch {
      approvalPort = null;
    }
  }

  function bindPagePort(port) {
    // Attach port listeners synchronously in onConnect so messages sent right
    // after MV3 Service Worker cold-wake (like handshake-init) are never lost
    // while `restored` awaits chrome.storage.session.
    const queuedMessages = [];
    let portDisconnected = false;
    let handler = null;

    port.onDisconnect.addListener(() => {
      portDisconnected = true;
      queuedMessages.length = 0;
      if (handler?.onDisconnect) {
        handler.onDisconnect();
      }
    });

    port.onMessage.addListener((rawMessage) => {
      if (portDisconnected) return;
      if (handler?.onMessage) {
        handler.onMessage(rawMessage);
      } else {
        queuedMessages.push(rawMessage);
      }
    });

    void (async () => {
      await restored;
      if (portDisconnected) return;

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
        typeof sender.tab?.id !== 'number'
      ) {
        try {
          port.disconnect();
        } catch {}
        return;
      }

      const existing = activeByTab.get(sender.tab.id);
      if (existing && !existing.finished) {
        if (!existing.id) {
          // Idle/abandoned handshake with no in-flight request: replace cleanly.
          finishSession(existing, { code: 'disconnected', message: VASE_MESSAGES.disconnected });
        } else {
          // Active in-flight approval on this tab: return structured busy error
          // instead of silently dropping the port during handshake.
          try {
            port.postMessage({
              protocol: PROTOCOL,
              type: 'handshake-error',
              error: { code: 'busy', message: VASE_MESSAGES.busy },
            });
          } catch {}
          try {
            port.disconnect();
          } catch {}
          return;
        }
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

      const handlePortMessage = (rawMessage) => {
        const message = deserializeRuntimePayload(rawMessage);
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
      };

      handler = {
        onMessage: handlePortMessage,
        onDisconnect: () => {
          session.disconnected = true;
          finishSession(session);
        },
      };

      // Flush any messages that arrived while awaiting `restored`.
      while (queuedMessages.length > 0 && !session.finished && !portDisconnected) {
        handlePortMessage(queuedMessages.shift());
      }
    })();
  }

  function bindApprovalPort(port) {
    const queuedDecisions = [];
    let portDisconnected = false;
    let handler = null;

    port.onDisconnect.addListener(() => {
      portDisconnected = true;
      queuedDecisions.length = 0;
      if (handler?.onDisconnect) {
        handler.onDisconnect();
      }
    });

    port.onMessage.addListener((rawDecision) => {
      if (portDisconnected) return;
      if (handler?.onMessage) {
        handler.onMessage(rawDecision);
      } else {
        queuedDecisions.push(rawDecision);
      }
    });

    void (async () => {
      await restored;
      if (portDisconnected) return;
      const sender = port?.sender;
      const runtimeId = api?.runtime?.id;
      if (
        !sender ||
        (runtimeId && sender.id !== runtimeId) ||
        sender.frameId !== 0 ||
        !approvalWindow.owns(sender.tab)
      ) {
        try {
          port.disconnect();
        } catch {}
        return;
      }
      approvalPort = port;
      notifyApprovalPort();

      const handleDecision = (rawDecision) => {
        const decision = deserializeRuntimePayload(rawDecision);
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
      };

      handler = {
        onMessage: handleDecision,
        onDisconnect: () => {
          if (approvalPort === port) approvalPort = null;
        },
      };

      while (queuedDecisions.length > 0 && !portDisconnected) {
        handleDecision(queuedDecisions.shift());
      }
    })();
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

  function isExtensionPageSender(sender) {
    const runtimeId = api?.runtime?.id;
    if (!sender || (runtimeId && sender.id !== runtimeId)) return false;
    if (!sender.tab) return true;
    const runtimeBase = typeof api?.runtime?.getURL === 'function' ? String(api.runtime.getURL('')) : '';
    if (runtimeBase && typeof sender.url === 'string' && sender.url.startsWith(runtimeBase)) {
      return true;
    }
    return typeof sender.url === 'string' && /^(?:chrome-extension|moz-extension|safari-web-extension):\/\//i.test(sender.url);
  }

  function normalizeAccountAssertion(assertion, currentMs) {
    if (!assertion || typeof assertion !== 'object' || Array.isArray(assertion)) return null;
    const { accountId, sessionId, credentialEpoch, token, expiresAt } = assertion;
    if (
      typeof accountId !== 'string' || !accountId.trim() ||
      typeof sessionId !== 'string' || !sessionId.trim() ||
      !Number.isSafeInteger(credentialEpoch) || credentialEpoch < 1 ||
      typeof token !== 'string' || !/^[A-Za-z0-9._~-]{1,4096}$/.test(token)
    ) {
      return null;
    }
    const expiresMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(String(expiresAt ?? ''));
    if (!Number.isFinite(expiresMs) || expiresMs <= currentMs) return null;
    return {
      accountId,
      sessionId,
      credentialEpoch,
      token,
      expiresAt: typeof expiresAt === 'string' ? expiresAt : new Date(expiresMs).toISOString(),
    };
  }

  function broadcastAccountSessionUpdated() {
    try {
      const result = api?.runtime?.sendMessage?.({
        channel: ACCOUNT_HANDOFF_CHANNEL,
        type: 'session-updated',
      });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // No open extension views listening.
    }
  }

  async function prefetchNodeProfile() {
    if (!expectedWalletOrigin || !api?.storage?.session?.set || typeof fetchImpl !== 'function') {
      return false;
    }
    const url = `${expectedWalletOrigin}/node-profile`;
    try {
      const response = await fetchImpl(url, { cache: 'no-store' });
      if (!response?.ok) return false;
      const identity = await response.json();
      if (!identity || typeof identity !== 'object') return false;
      await api.storage.session.set({
        [`${NODE_PROFILE_CACHE_PREFIX}${url}`]: { identity, cachedAt: now() },
      });
      return true;
    } catch {
      return false;
    }
  }

  // Origin-locked, nonce-bound Web-Tab login handoff (`vase-extension-account-handoff/1`)
  // and navigation-only pairing hint (`vase-extension-pair/1`).
  api?.runtime?.onMessage?.addListener?.((message, sender, sendResponse) => {
    if (message?.channel === ACCOUNT_HANDOFF_CHANNEL) {
      const runtimeId = api?.runtime?.id;
      if (runtimeId && sender?.id !== runtimeId) {
        sendResponse?.({ ok: false, error: 'unauthorized' });
        return false;
      }

      if (message.type === 'start-login') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            const bytes = randomBytes(32);
            const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
            const entry = { nonce, createdAt: now() };
            pendingLoginNonce = entry;
            if (api?.storage?.session?.set) {
              try {
                await api.storage.session.set({ [ACCOUNT_NONCE_STORAGE_KEY]: entry });
              } catch {
                // In-memory nonce still active.
              }
            }
            if (typeof api?.tabs?.create !== 'function') {
              sendResponse?.({ ok: false, error: 'tabs_unavailable' });
              return;
            }
            await api.tabs.create({
              url: `${expectedWalletOrigin}/?extAuth=${nonce}`,
              active: true,
            });
            sendResponse?.({ ok: true, nonce });
          } catch {
            sendResponse?.({ ok: false, error: 'start_failed' });
          }
        })();
        return true;
      }

      if (message.type === 'complete-login') {
        const senderOrigin = resolveSenderOrigin(sender);
        if (
          sender?.frameId !== 0 ||
          senderOrigin !== expectedWalletOrigin ||
          typeof message.nonce !== 'string' ||
          !/^[0-9a-f]{64}$/.test(message.nonce)
        ) {
          sendResponse?.({ ok: false, error: 'invalid_origin_or_nonce' });
          return false;
        }
        (async () => {
          try {
            let pending = pendingLoginNonce;
            if (!pending && api?.storage?.session?.get) {
              try {
                const stored = await api.storage.session.get(ACCOUNT_NONCE_STORAGE_KEY);
                pending = stored?.[ACCOUNT_NONCE_STORAGE_KEY] ?? null;
              } catch {
                pending = null;
              }
            }
            const current = now();
            if (
              !pending ||
              typeof pending.nonce !== 'string' ||
              typeof pending.createdAt !== 'number' ||
              pending.nonce !== message.nonce ||
              current - pending.createdAt < 0 ||
              current - pending.createdAt >= ACCOUNT_NONCE_TTL_MS
            ) {
              if (pending && current - pending.createdAt >= ACCOUNT_NONCE_TTL_MS) {
                pendingLoginNonce = null;
                await api?.storage?.session?.remove?.(ACCOUNT_NONCE_STORAGE_KEY).catch?.(() => {});
              }
              sendResponse?.({ ok: false, error: 'invalid_or_expired_nonce' });
              return;
            }
            // Consume immediately so the nonce is strictly single-use.
            pendingLoginNonce = null;
            if (api?.storage?.session?.remove) {
              try {
                await api.storage.session.remove(ACCOUNT_NONCE_STORAGE_KEY);
              } catch {}
            }
            const assertion = normalizeAccountAssertion(message.assertion, current);
            if (!assertion) {
              sendResponse?.({ ok: false, error: 'invalid_assertion' });
              return;
            }
            if (!api?.storage?.session?.set) {
              sendResponse?.({ ok: false, error: 'session_storage_unavailable' });
              return;
            }
            await api.storage.session.set({ [ACCOUNT_SESSION_STORAGE_KEY]: assertion });
            broadcastAccountSessionUpdated();
            sendResponse?.({ ok: true });
          } catch {
            sendResponse?.({ ok: false, error: 'complete_failed' });
          }
        })();
        return true;
      }

      if (message.type === 'get-session') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            const stored = await api?.storage?.session?.get?.(ACCOUNT_SESSION_STORAGE_KEY);
            const raw = stored?.[ACCOUNT_SESSION_STORAGE_KEY] ?? null;
            const session = normalizeAccountAssertion(raw, now());
            if (raw && !session) {
              await api?.storage?.session?.remove?.(ACCOUNT_SESSION_STORAGE_KEY).catch?.(() => {});
            }
            sendResponse?.({ ok: true, session });
          } catch {
            sendResponse?.({ ok: true, session: null });
          }
        })();
        return true;
      }

      if (message.type === 'clear-session') {
        if (!isExtensionPageSender(sender)) {
          sendResponse?.({ ok: false, error: 'unauthorized' });
          return false;
        }
        (async () => {
          try {
            pendingLoginNonce = null;
            if (api?.storage?.session?.remove) {
              await api.storage.session.remove([ACCOUNT_SESSION_STORAGE_KEY, ACCOUNT_NONCE_STORAGE_KEY]);
            }
            broadcastAccountSessionUpdated();
            sendResponse?.({ ok: true });
          } catch {
            sendResponse?.({ ok: false });
          }
        })();
        return true;
      }

      return undefined;
    }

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
            ? await api.tabs.query({ url: `${expectedWalletOrigin}/*` })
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
          await api.tabs.create({ url: `${expectedWalletOrigin}/?pair=1`, active: true });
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

  api?.runtime?.onInstalled?.addListener?.(() => {
    enforceTrustedSessionStorageAccess();
    void prefetchNodeProfile();
  });
  api?.runtime?.onStartup?.addListener?.(() => {
    enforceTrustedSessionStorageAccess();
    void prefetchNodeProfile();
  });

  api?.alarms?.create?.(SWEEP_ALARM_NAME, { periodInMinutes: 1 });
  api?.alarms?.onAlarm?.addListener?.((alarm) => {
    if (alarm?.name === SWEEP_ALARM_NAME) {
      void restored.then(() => sweepExpired());
      void prefetchNodeProfile();
    }
  });

  return {
    restored,
    grants,
    sweepExpired,
    sweepExpiredVaultSession,
    prefetchNodeProfile,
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
