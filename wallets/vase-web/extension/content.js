import { CROSS_CHAIN_RPC_METHODS } from '@givelotus/browser-connect/wallet';
import { deserializeRuntimePayload, serializeRuntimePayload } from './runtime-adapter.js';

export const EXTENSION_RELOADED_MESSAGE =
  'Vase extension was updated or reloaded — please refresh this page.';
export const EXTENSION_UNAVAILABLE_MESSAGE =
  'Vase extension background is unavailable.';

export function formatConnectUnavailableMessage(err, api) {
  const errMessage =
    typeof err === 'string'
      ? err
      : typeof err?.message === 'string'
        ? err.message
        : '';
  let hasRuntimeId;
  try {
    hasRuntimeId = Boolean(api?.runtime?.id);
  } catch {
    hasRuntimeId = false;
  }
  if (!hasRuntimeId || /Extension context invalidated/i.test(errMessage)) {
    return EXTENSION_RELOADED_MESSAGE;
  }
  return EXTENSION_UNAVAILABLE_MESSAGE;
}

(() => {
  const PROTOCOL = 'browser-connect/1';
  const PORT_NAME = 'vase-browser-connect';
  const PAIR_NAV_CHANNEL = 'vase-extension-pair/1';
  const ACCOUNT_HANDOFF_CHANNEL = 'vase-extension-account-handoff/1';
  const WALLET_ID = 'vase-extension';
  const WALLET_NAME = 'Vase';
  const localOrigin = typeof __VASE_EXTENSION_LOCAL_ORIGIN__ === 'string' ? __VASE_EXTENSION_LOCAL_ORIGIN__ : null;
  const expectedWalletOrigin =
    typeof __VASE_EXTENSION_WALLET_ORIGIN__ === 'string' && __VASE_EXTENSION_WALLET_ORIGIN__
      ? __VASE_EXTENSION_WALLET_ORIGIN__
      : (localOrigin || 'https://wallet.lotus.net');
  const SUPPORTED_METHODS = [
    'wallet_authenticate',
    'wallet_disconnect',
    'wallet_signMessage',
    'wallet_deriveAppSecret',
    'wallet_signDataSig',
    ...Object.values(CROSS_CHAIN_RPC_METHODS),
  ];
  if (!localOrigin) {
    SUPPORTED_METHODS.unshift(
      'wallet_fulfillIntent',
      'wallet_getFundingOutpoint',
      'wallet_requestSessionAllowance',
      'wallet_revokeSessionAllowance',
      'wallet_getSessionAllowanceStatus',
    );
  }
  const INSTALL_GUARD = '__vaseBrowserConnectInstalled_v1';

  if (typeof window === 'undefined' || window.top !== window) return;
  if (localOrigin && window.location.origin !== localOrigin) return;
  if (window[INSTALL_GUARD]) return;
  try {
    Object.defineProperty(window, INSTALL_GUARD, {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch {
    window[INSTALL_GUARD] = true;
  }

  const api =
    typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime?.connect
      ? globalThis.browser
      : typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.runtime?.connect
        ? globalThis.chrome
        : null;

  if (!api) return;

  // Navigation-only hint from the Vase extension popup asking wallet.lotus.net
  // to open its Pair / Add Device screen. Never carries or requests secrets.
  if (api.runtime?.onMessage?.addListener) {
    api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (
        message?.channel !== PAIR_NAV_CHANNEL ||
        message.type !== 'open-pairing-ui'
      ) {
        return undefined;
      }
      const origin = window.location.origin;
      const isVaseOrigin =
        origin === 'https://wallet.lotus.net' ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (!isVaseOrigin) {
        sendResponse?.({ ok: false });
        return false;
      }
      window.postMessage(
        {
          channel: PAIR_NAV_CHANNEL,
          direction: 'to-pwa',
          type: 'open-pairing-ui',
        },
        origin,
      );
      sendResponse?.({ ok: true });
      return false;
    });
  }

  // Click-only, zero-passive-fingerprint cancelable DOM probe (C5).
  // Explicitly does NOT check event.isTrusted because pages dispatch `new Event('browser-connect:probe', { cancelable: true })`,
  // while strictly gating on `navigator.userActivation?.isActive` and `window.top === window`.
  window.addEventListener('browser-connect:probe', (event) => {
    if (window.top !== window) return;
    if (!navigator.userActivation?.isActive) return;
    if (event.cancelable) event.preventDefault();
  });

  window.addEventListener('message', (event) => {
    if (event.isTrusted !== true) return;
    const message = event?.data;
    if (
      message?.channel === ACCOUNT_HANDOFF_CHANNEL &&
      message?.direction === 'from-pwa' &&
      message?.type === 'complete-login'
    ) {
      if (
        window.top !== window ||
        event.source !== window ||
        event.origin !== expectedWalletOrigin ||
        window.location.origin !== expectedWalletOrigin
      ) {
        return;
      }
      let replied = false;
      const postResult = (ok) => {
        if (replied) return;
        replied = true;
        window.postMessage(
          {
            channel: ACCOUNT_HANDOFF_CHANNEL,
            direction: 'to-pwa',
            type: 'complete-login-result',
            ok: Boolean(ok),
          },
          expectedWalletOrigin,
        );
      };
      const payload = {
        channel: ACCOUNT_HANDOFF_CHANNEL,
        type: 'complete-login',
        nonce: message.nonce,
        assertion: message.assertion,
        ...(message.unlockCredential ? { unlockCredential: message.unlockCredential } : {}),
      };
      try {
        const maybePromise = api.runtime.sendMessage(payload, (res) => {
          if (api.runtime?.lastError) {
            postResult(false);
            return;
          }
          postResult(res?.ok);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then((res) => postResult(res?.ok)).catch(() => postResult(false));
        }
      } catch {
        postResult(false);
      }
      return;
    }

    if (
      window.top !== window ||
      event.source !== window ||
      event.origin !== window.location.origin ||
      message?.protocol !== PROTOCOL ||
      !navigator.userActivation?.isActive
    ) {
      return;
    }

    // Co-installed extension disambiguation: reply to handshake-discover with
    // handshake-offer without touching any MessagePort.
    if (message.type === 'handshake-discover') {
      if (
        typeof message.discoveryId !== 'string' ||
        message.discoveryId.length === 0 ||
        message.discoveryId.length > 128
      ) {
        return;
      }
      window.postMessage(
        {
          protocol: PROTOCOL,
          type: 'handshake-offer',
          discoveryId: message.discoveryId,
          walletId: WALLET_ID,
          name: WALLET_NAME,
          methods: [...SUPPORTED_METHODS],
        },
        window.location.origin,
      );
      return;
    }

    if (
      message.type !== 'handshake-init' ||
      !Array.isArray(event.ports) ||
      event.ports.length !== 1
    ) {
      return;
    }

    // Ignore targeted handshakes addressed to a different co-installed extension.
    if (
      typeof message.targetWalletId === 'string' &&
      message.targetWalletId.length > 0 &&
      message.targetWalletId !== WALLET_ID
    ) {
      return;
    }

    const pagePort = event.ports[0];
    const requestedChains = Array.isArray(message.requestedChains) ? message.requestedChains : [];
    const handshakeInitPayload = {
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: window.location.origin,
      href: window.location.href,
      isTopFrame: window.top === window,
      requestedChains,
    };

    let background = null;
    let disconnected = false;
    let handshakeSettled = false;
    let retryTimer = null;
    let attempts = 0;
    const MAX_HANDSHAKE_ATTEMPTS = 2;
    const navEvents = ['pagehide', 'popstate', 'hashchange'];

    const teardown = ({ notifyPage = true } = {}) => {
      if (disconnected) return;
      disconnected = true;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      for (const evt of navEvents) {
        window.removeEventListener(evt, onNavAbort);
      }
      if (notifyPage) {
        try {
          pagePort.postMessage({ protocol: PROTOCOL, type: 'connection-closed' });
        } catch {
          // Port already closed by page.
        }
      }
      try {
        pagePort.close();
      } catch {
        // Port already closed.
      }
      try {
        background?.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
      background = null;
    };
    const onNavAbort = () => teardown();
    for (const evt of navEvents) {
      window.addEventListener(evt, onNavAbort, { once: true });
    }

    pagePort.onmessage = (portEvent) => {
      if (disconnected || portEvent.isTrusted !== true) return;
      if (
        portEvent.data?.protocol === PROTOCOL &&
        portEvent.data?.type === 'connection-closed'
      ) {
        teardown({ notifyPage: false });
        return;
      }
      if (!background) return;
      try {
        background.postMessage(serializeRuntimePayload({ type: 'request', request: portEvent.data }));
      } catch {
        teardown();
      }
    };
    pagePort.onmessageerror = () => teardown();
    pagePort.start?.();

    const connectToBackground = () => {
      if (disconnected) return;
      attempts += 1;
      let nextBg;
      try {
        nextBg = api.runtime.connect({ name: PORT_NAME });
      } catch (err) {
        handshakeSettled = true;
        try {
          pagePort.postMessage({
            protocol: PROTOCOL,
            type: 'handshake-error',
            error: {
              code: 'unavailable',
              message: formatConnectUnavailableMessage(err, api),
            },
          });
        } catch {
          // Port closed before error delivery.
        }
        teardown({ notifyPage: false });
        return;
      }

      background = nextBg;
      nextBg.onMessage.addListener((response) => {
        if (disconnected || background !== nextBg) return;
        const payload = deserializeRuntimePayload(response);
        if (payload?.type === 'handshake-ack' || payload?.type === 'handshake-error') {
          handshakeSettled = true;
        }
        pagePort.postMessage(payload);
      });
      nextBg.onDisconnect.addListener(() => {
        if (disconnected || background !== nextBg) return;
        let hasRuntimeId;
        try {
          hasRuntimeId = Boolean(api?.runtime?.id);
        } catch {
          hasRuntimeId = false;
        }
        // MV3 Service Worker cold-wake / mid-termination race: if the port
        // drops before handshake-ack/handshake-error and the extension is still
        // alive, retry once after a short backoff before failing the handshake.
        if (!handshakeSettled && hasRuntimeId && attempts < MAX_HANDSHAKE_ATTEMPTS) {
          background = null;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            connectToBackground();
          }, 60);
          return;
        }
        teardown();
      });

      try {
        nextBg.postMessage(handshakeInitPayload);
      } catch {
        if (!handshakeSettled && attempts < MAX_HANDSHAKE_ATTEMPTS) {
          background = null;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            connectToBackground();
          }, 60);
          return;
        }
        teardown();
      }
    };

    connectToBackground();
  });
})();
