import { getRawExtensionApi, sendRuntimeMessage } from '../extension/runtime-adapter.js';

export const ACCOUNT_HANDOFF_CHANNEL = 'vase-extension-account-handoff/1';
export const ACCOUNT_SESSION_STORAGE_KEY = 'vase.ext.accountSession';
export const EXT_AUTH_SCOPES = Object.freeze(['wallet-backup:read', 'wallet-backup:write']);

const NONCE_PATTERN = /^[0-9a-f]{64}$/;

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeUnlockCredential(auth) {
  if (!auth || typeof auth !== 'object') return null;
  const isOpaque = auth.exportKey instanceof Uint8Array && auth.exportKey.length === 64;
  const isPrf = !isOpaque && auth.prfKey instanceof Uint8Array && auth.prfKey.length === 32;
  if ((!isOpaque && !isPrf) || typeof auth.credentialId !== 'string' || !Number.isSafeInteger(auth.keyEpoch) || auth.keyEpoch < 1) {
    return null;
  }
  const secret = isOpaque ? auth.exportKey : auth.prfKey;
  if (!secret.some((b) => b !== 0)) {
    return null;
  }
  return {
    kind: isOpaque ? 'opaque-export' : 'webauthn-prf',
    credentialId: auth.credentialId,
    keyEpoch: auth.keyEpoch,
    secretB64: bytesToBase64(secret),
  };
}

export function decodeUnlockCredential(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if ((raw.kind !== 'opaque-export' && raw.kind !== 'webauthn-prf') || typeof raw.secretB64 !== 'string') return null;
  try {
    const secret = base64ToBytes(raw.secretB64);
    const expectedLen = raw.kind === 'opaque-export' ? 64 : 32;
    if (secret.length !== expectedLen || !secret.some((b) => b !== 0)) return null;
    return {
      kind: raw.kind,
      credentialId: raw.credentialId,
      keyEpoch: raw.keyEpoch,
      secret,
    };
  } catch {
    return null;
  }
}

export async function consumeExtensionUnlockCredential(scope = globalThis) {
  const res = await sendRuntimeMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'consume-unlock-credential',
    },
    scope,
  );
  return res?.ok && res.credential ? decodeUnlockCredential(res.credential) : null;
}

export function isValidExtAuthNonce(value) {
  return typeof value === 'string' && NONCE_PATTERN.test(value);
}

export async function startExtensionAccountLogin(scope = globalThis) {
  const res = await sendRuntimeMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'start-login',
    },
    scope,
  );
  if (!res?.ok) {
    throw new Error('Could not open Lotusia sign-in tab from the Vase extension.');
  }
  return { ok: true, nonce: res.nonce };
}

export async function getExtensionAccountSession(scope = globalThis) {
  const res = await sendRuntimeMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'get-session',
    },
    scope,
  );
  return res?.ok && res.session ? res.session : null;
}

export async function clearExtensionAccountSession(scope = globalThis) {
  const res = await sendRuntimeMessage(
    {
      channel: ACCOUNT_HANDOFF_CHANNEL,
      type: 'clear-session',
    },
    scope,
  );
  return Boolean(res?.ok);
}

export function onExtensionAccountSessionUpdated(callback, scope = globalThis) {
  const api = getRawExtensionApi(scope);
  if (!api?.runtime?.onMessage?.addListener || typeof callback !== 'function') {
    return () => {};
  }
  const listener = (message) => {
    if (
      message?.channel === ACCOUNT_HANDOFF_CHANNEL &&
      message?.type === 'session-updated'
    ) {
      callback();
    }
  };
  api.runtime.onMessage.addListener(listener);
  return () => {
    try {
      api.runtime.onMessage.removeListener?.(listener);
    } catch {
      // Ignore cleanup errors.
    }
  };
}

export function readPendingExtAuthNonce(loc = globalThis.location) {
  if (!loc || typeof loc.search !== 'string' || !loc.search) return '';
  try {
    const params = new URLSearchParams(loc.search);
    const nonce = params.get('extAuth') ?? '';
    return isValidExtAuthNonce(nonce) ? nonce : '';
  } catch {
    return '';
  }
}

export function stripExtAuthFromUrl(win = globalThis) {
  try {
    if (!win?.location || typeof win.history?.replaceState !== 'function') return;
    const params = new URLSearchParams(win.location.search ?? '');
    if (!params.has('extAuth')) return;
    params.delete('extAuth');
    const query = params.toString();
    const nextUrl = `${win.location.pathname}${query ? `?${query}` : ''}${win.location.hash ?? ''}`;
    win.history.replaceState(null, '', nextUrl);
  } catch {
    // Ignore history API restrictions.
  }
}

export async function completeExtensionAccountHandoff(
  authority,
  nonce,
  { win = globalThis, timeoutMs = 8_000, auth = null } = {},
) {
  if (!isValidExtAuthNonce(nonce)) {
    throw new Error('Invalid extension sign-in nonce.');
  }
  if (!authority || typeof authority.assertion !== 'function') {
    throw new Error('Lotus account session is unavailable.');
  }
  const targetOrigin = win?.location?.origin;
  if (!targetOrigin || targetOrigin === 'null') {
    throw new Error('Invalid wallet origin for extension handoff.');
  }
  // Snapshot the unlock credential synchronously BEFORE any await, because
  // AccountWalletPanel may finish unlocking and zero auth.exportKey/prfKey
  // while authority.assertion() is still in flight.
  const unlockCredential = encodeUnlockCredential(auth);
  const assertion = await authority.assertion([...EXT_AUTH_SCOPES]);
  const payload = {
    accountId: assertion?.accountId,
    sessionId: assertion?.sessionId,
    credentialEpoch: assertion?.credentialEpoch,
    token: assertion?.token,
    expiresAt: assertion?.expiresAt,
  };

  const result = await new Promise((resolve) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      win.removeEventListener?.('message', onMessage);
      resolve(outcome);
    };
    const onMessage = (event) => {
      if (
        event?.source !== win ||
        event?.origin !== targetOrigin ||
        event?.data?.channel !== ACCOUNT_HANDOFF_CHANNEL ||
        event?.data?.direction !== 'to-pwa' ||
        event?.data?.type !== 'complete-login-result'
      ) {
        return;
      }
      finish({ ok: Boolean(event.data.ok) });
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);
    win.addEventListener?.('message', onMessage);
    win.postMessage?.(
      {
        channel: ACCOUNT_HANDOFF_CHANNEL,
        direction: 'from-pwa',
        type: 'complete-login',
        nonce,
        assertion: payload,
        ...(unlockCredential ? { unlockCredential } : {}),
      },
      targetOrigin,
    );
  });

  stripExtAuthFromUrl(win);
  return { ...result, assertion: payload };
}
