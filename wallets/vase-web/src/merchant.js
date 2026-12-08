import { caip2 } from './protocol.js';
import { recipientAddress } from './profile.js';
import './style.css';

const PROTOCOL = 'browser-connect/1';
const AUTH_TAG = 'browser-connect-auth/1';
const HANDSHAKE_TIMEOUT_MS = 3_000;
const REQUEST_TIMEOUT_MS = 90_000;

const buyButton = document.querySelector('#buy-with-vase');
const authButton = document.querySelector('#sign-in-with-vase');
const statusEl = document.querySelector('#status');
const receiptEl = document.querySelector('#receipt');

let activeSession = null;

function setBusy(busy) {
  if (buyButton) buyButton.disabled = busy;
  if (authButton) authButton.disabled = busy;
}

function finish(session, message, details) {
  if (activeSession !== session) return;
  clearTimeout(session.timer);
  try {
    session.port.close();
  } catch {
    // Ignore already closed port.
  }
  activeSession = null;
  setBusy(false);
  if (statusEl) statusEl.textContent = message;
  if (receiptEl) {
    if (details) {
      receiptEl.textContent = details;
      receiptEl.hidden = false;
    } else {
      receiptEl.hidden = true;
    }
  }
}

function randomHex(bytes = 16) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function startBrowserConnectSession(buildRequest, onResult) {
  if (activeSession || !navigator.userActivation?.isActive) return;
  const channel = new MessageChannel();
  const session = { port: channel.port1, ready: false, id: null, timer: null };
  activeSession = session;
  setBusy(true);
  if (receiptEl) receiptEl.hidden = true;
  if (statusEl) statusEl.textContent = 'Connecting to Vase extension…';

  session.timer = setTimeout(
    () => finish(session, 'Install or enable the Vase browser extension and try again.'),
    HANDSHAKE_TIMEOUT_MS,
  );

  session.port.onmessage = ({ data }) => {
    if (activeSession !== session || data?.protocol !== PROTOCOL) return;
    if (data.type === 'handshake-ack' && !session.ready) {
      session.ready = true;
      clearTimeout(session.timer);
      session.timer = setTimeout(
        () => finish(session, 'Request expired. Try again.'),
        REQUEST_TIMEOUT_MS,
      );
      const request = buildRequest();
      session.id = request.id;
      if (statusEl) statusEl.textContent = 'Review and approve the request in Vase…';
      session.port.postMessage(request);
      return;
    }
    if (data.type === 'handshake-error') {
      finish(session, data.error || 'Vase rejected the connection.');
      return;
    }
    if (data.type === 'connection-closed') {
      finish(session, 'Vase closed the connection.');
      return;
    }
    if (session.id && data.id === session.id) {
      if (data.error) {
        finish(session, data.error);
        return;
      }
      onResult(session, data.result);
    }
  };

  window.postMessage(
    { protocol: PROTOCOL, type: 'handshake-init', requestedChains: [caip2] },
    window.location.origin,
    [channel.port2],
  );
}

buyButton?.addEventListener('click', () => {
  startBrowserConnectSession(
    () => ({
      protocol: PROTOCOL,
      id: crypto.randomUUID(),
      method: 'wallet_fulfillIntent',
      caip2,
      broadcast: false,
      intent: {
        kind: 'payment',
        recipient: recipientAddress,
        amountAtoms: '1000000',
        memo: 'Lotus Storefront Demo Order #1001',
        orderId: 'order-1001',
        expiresAt: Date.now() + 5 * 60_000,
      },
      requestedCustomerInfo: {
        fields: ['name', 'email', 'shippingAddress'],
        required: ['name', 'email'],
      },
    }),
    (session, result) => {
      const rawTxBytes =
        result?.rawTx instanceof Uint8Array
          ? result.rawTx.byteLength
          : typeof result?.rawTx === 'string'
            ? result.rawTx.length / 2
            : 0;
      const summary = JSON.stringify(
        {
          txid: result?.txid ?? null,
          rawTxBytes,
          broadcast: result?.broadcast ?? false,
          customerInfo: result?.customerInfo ?? null,
        },
        null,
        2,
      );
      finish(session, 'Payment approved (broadcast: false). Merchant received signed rawTx and off-chain customerInfo.', summary);
    },
  );
});

authButton?.addEventListener('click', () => {
  const now = Date.now();
  startBrowserConnectSession(
    () => ({
      protocol: PROTOCOL,
      id: crypto.randomUUID(),
      method: 'wallet_authenticate',
      nonce: randomHex(16),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 5 * 60_000).toISOString(),
      action: 'login',
      statement: `Sign in to ${window.location.origin} with Vase (${AUTH_TAG})`,
      requestedChains: [caip2],
    }),
    (session, result) => {
      const summary = JSON.stringify(
        {
          authTag: AUTH_TAG,
          origin: result?.origin ?? window.location.origin,
          pubkey: result?.pubkey ?? null,
          signature: result?.signature ?? null,
          nonce: result?.nonce ?? null,
        },
        null,
        2,
      );
      finish(session, 'Signed in with Vase (browser-connect-auth/1).', summary);
    },
  );
});
