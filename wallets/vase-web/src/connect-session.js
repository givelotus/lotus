import {
  BROWSER_CONNECT_PROTOCOL,
  normalizeOrigin,
  originDomain,
} from '#lotus-connect/protocol.ts';
import { handleAuthRequest } from '#lotus-connect/wallet.ts';
import { acceptOpenerHandshake, handshakeAck } from '#lotus-connect/wallet-transport.ts';

/**
 * Coordinates one hosted Web Vase `/connect` popup session for `browser-connect/1`
 * `wallet_authenticate` and `wallet_disconnect`.
 */
export function startOpenerAuthSession({
  win = window,
  getOptions,
  onOrigin,
  onState,
  onClose,
}) {
  const controller = new AbortController();
  let closed = false;
  let activePort = null;
  let openerWatch = null;
  let pendingRequest = null;
  let pendingOrigin = '';
  let processing = false;

  const stopHandshake = acceptOpenerHandshake(win, ({ origin, port }) => {
    if (closed) {
      try { port.close(); } catch {}
      return;
    }
    activePort = port;
    let verifiedOrigin;
    try {
      verifiedOrigin = normalizeOrigin(origin);
    } catch {
      port.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-error',
        error: { code: 'origin_mismatch', message: 'This website cannot use Sign in with Vase.' },
      });
      closeSoon();
      return;
    }

    pendingOrigin = verifiedOrigin;
    onOrigin?.({ origin: verifiedOrigin, domain: originDomain(verifiedOrigin) });

    port.onmessage = ({ data }) => {
      if (closed || processing || pendingRequest !== null) return;
      pendingRequest = data;
      const options = getOptions();
      if (data?.method === 'wallet_disconnect' || options.keys.isUnlocked()) {
        void processPending();
      } else {
        onState?.('locked');
      }
    };
    port.onmessageerror = () => close();
    port.start();
    port.postMessage(handshakeAck());
  });

  function close() {
    if (closed) return;
    closed = true;
    stopHandshake();
    if (openerWatch !== null) {
      clearInterval(openerWatch);
      openerWatch = null;
    }
    controller.abort();
    if (activePort) {
      try { activePort.close(); } catch {}
      activePort = null;
    }
    onClose?.();
  }

  function closeSoon() {
    if (closed) return;
    setTimeout(() => close(), 40);
  }

  async function processPending() {
    if (closed || processing || pendingRequest === null || !activePort) return;
    processing = true;
    onState?.('processing');
    const request = pendingRequest;
    const port = activePort;
    try {
      const response = await handleAuthRequest(
        request,
        { verifiedOrigin: pendingOrigin, signal: controller.signal },
        getOptions(),
      );
      if (!closed) {
        port.postMessage(response);
      }
    } finally {
      processing = false;
      closeSoon();
    }
  }

  if (win.opener) {
    openerWatch = setInterval(() => {
      try {
        if (!win.opener || win.opener.closed) close();
      } catch {
        close();
      }
    }, 300);
  }

  return {
    notifyUnlocked() {
      if (!closed && pendingRequest !== null && !processing) {
        void processPending();
      }
    },
    rejectLocked() {
      if (!closed && pendingRequest !== null && !processing) {
        void processPending();
      } else {
        close();
      }
    },
    close,
  };
}
