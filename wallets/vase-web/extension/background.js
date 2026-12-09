import { createApprovalWindow } from './approval-window.js';
import { getRawExtensionApi } from './runtime-adapter.js';

export const PROTOCOL = 'browser-connect/1';
export const AUTH_TAG = 'browser-connect-auth/1';
export const SUPPORTED_METHODS = Object.freeze([
  'wallet_fulfillIntent',
  'wallet_authenticate',
]);
export const CUSTOMER_INFO_FIELDS = Object.freeze([
  'name',
  'email',
  'phone',
  'shippingAddress',
]);
export const SESSION_STORAGE_KEY = 'vase.browserConnect.pendingSessions.v1';
export const SWEEP_ALARM_NAME = 'vase-session-sweep';
export const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
export const DEFAULT_LIFETIME_MS = 90_000;

export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function validateRequestedCustomerInfo(requested) {
  if (requested === undefined) return undefined;
  if (!requested || typeof requested !== 'object' || !Array.isArray(requested.fields)) {
    throw new Error('Invalid requestedCustomerInfo.');
  }
  for (const field of requested.fields) {
    if (!CUSTOMER_INFO_FIELDS.includes(field)) {
      throw new Error(`Unsupported customer info field: ${String(field)}`);
    }
  }
  if (requested.required !== undefined) {
    if (!Array.isArray(requested.required)) {
      throw new Error('Invalid requestedCustomerInfo.required.');
    }
    for (const field of requested.required) {
      if (!requested.fields.includes(field)) {
        throw new Error(`Required field not in requested fields: ${String(field)}`);
      }
    }
  }
  return {
    fields: [...requested.fields],
    ...(requested.required ? { required: [...requested.required] } : {}),
  };
}

export function validateBrowserConnectRequest(request, now = Date.now()) {
  if (
    !request ||
    request.protocol !== PROTOCOL ||
    typeof request.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(request.id)
  ) {
    throw new Error('Invalid request envelope.');
  }

  if (request.method === 'wallet_fulfillIntent') {
    if (typeof request.caip2 !== 'string' || !request.caip2.trim()) {
      throw new Error('Missing caip2 chain identifier.');
    }
    const intent = request.intent;
    if (!intent || typeof intent !== 'object') {
      throw new Error('Missing intent payload.');
    }
    if (intent.kind === 'payment') {
      if (typeof intent.recipient !== 'string' || !intent.recipient.trim()) {
        throw new Error('Missing payment recipient.');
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
        throw new Error('Invalid payment amountAtoms.');
      }
      if (intent.memo !== undefined && (typeof intent.memo !== 'string' || intent.memo.length > 140)) {
        throw new Error('Payment memo must be a string of at most 140 characters.');
      }
      if (intent.expiresAt !== undefined) {
        if (typeof intent.expiresAt !== 'number' || !Number.isFinite(intent.expiresAt)) {
          throw new Error('Invalid payment expiresAt.');
        }
        if (intent.expiresAt <= now) {
          throw new Error('Payment quote has expired.');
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

  if (request.method === 'wallet_authenticate') {
    if (typeof request.nonce !== 'string' || request.nonce.length < 16 || request.nonce.length > 256) {
      throw new Error('Invalid authentication nonce.');
    }
    const issuedMs = Date.parse(request.issuedAt);
    const expiresMs = Date.parse(request.expiresAt);
    if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
      throw new Error('Invalid authentication timestamps.');
    }
    if (expiresMs <= now) {
      throw new Error('Authentication challenge has expired.');
    }
    if (expiresMs <= issuedMs) {
      throw new Error('Authentication expiresAt must be after issuedAt.');
    }
    if (request.action !== undefined && !['login', 'signup', 'link'].includes(request.action)) {
      throw new Error('Invalid authentication action.');
    }
    const requestedCustomerInfo = validateRequestedCustomerInfo(request.requestedCustomerInfo);
    return {
      protocol: PROTOCOL,
      id: request.id,
      method: 'wallet_authenticate',
      nonce: request.nonce,
      issuedAt: request.issuedAt,
      expiresAt: request.expiresAt,
      ...(request.action ? { action: request.action } : {}),
      ...(typeof request.statement === 'string' ? { statement: request.statement.slice(0, 280) } : {}),
      ...(Array.isArray(request.requestedChains) ? { requestedChains: request.requestedChains } : {}),
      ...(requestedCustomerInfo ? { requestedCustomerInfo } : {}),
    };
  }

  throw new Error('Unsupported method.');
}

export function createBackgroundController(api, options = {}) {
  const lifetimeMs = options.lifetimeMs ?? DEFAULT_LIFETIME_MS;
  const now = options.now ?? (() => Date.now());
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

  function finishSession(session, error, result) {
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
          ...(error ? { error } : { result }),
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
    if (pendingById.size === 0) {
      void approvalWindow.close();
    }
  }

  function rejectAllPending(reason) {
    for (const item of [...pendingById.values()]) {
      finishSession(item.session, reason);
    }
  }

  const approvalWindow = createApprovalWindow({
    api,
    onClosedByUser: () => rejectAllPending('Request cancelled.'),
  });

  function sweepExpired() {
    const current = now();
    for (const item of [...pendingById.values()]) {
      if (current - item.createdAt >= lifetimeMs) {
        finishSession(item.session, 'Request expired.');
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
    if (
      !sender ||
      !isAllowedOrigin(sender.origin) ||
      sender.frameId !== 0 ||
      typeof sender.tab?.id !== 'number' ||
      activeByTab.has(sender.tab.id)
    ) {
      port.disconnect();
      return;
    }

    const session = {
      port,
      tabId: sender.tab.id,
      origin: sender.origin,
      createdAt: now(),
      ready: false,
      finished: false,
      disconnected: false,
    };
    session.timer = setTimeout(() => finishSession(session, 'Request expired.'), lifetimeMs);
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
          message.origin !== sender.origin ||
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
        });
        return;
      }

      if (message?.type !== 'request' || session.id) return;
      let validated;
      try {
        if (now() - session.createdAt >= lifetimeMs) {
          throw new Error('Request expired.');
        }
        validated = validateBrowserConnectRequest(message.request, now());
      } catch (err) {
        session.id = typeof message.request?.id === 'string' ? message.request.id.slice(0, 80) : '';
        finishSession(session, err instanceof Error ? err.message : 'Invalid request.');
        return;
      }

      session.id = validated.id;
      pendingById.set(validated.id, {
        id: validated.id,
        origin: sender.origin,
        request: validated,
        createdAt: now(),
        session,
      });
      void persistPending();
      notifyApprovalPort();
      approvalWindow.show().catch(() => finishSession(session, 'Could not open the approval window.'));
    });
  }

  async function bindApprovalPort(port) {
    await restored;
    const sender = port?.sender;
    if (!sender || sender.frameId !== 0 || !approvalWindow.owns(sender.tab)) {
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
        finishSession(item.session, 'Request expired.');
        return;
      }
      if (decision.approved !== true) {
        finishSession(item.session, decision.error || 'Request declined.');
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
