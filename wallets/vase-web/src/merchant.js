import {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  WalletConnectClientError,
  connectWallet,
  formatUtcTimestamp,
  requestWalletAuth,
} from '@givelotus/browser-connect';
import { caip2 } from './protocol.js';
import { recipientAddress } from './profile.js';
import '@givelotus/ui/tokens.css';
import '@givelotus/ui/primitives.css';
import './style.css';

const buyButton = document.querySelector('#buy-with-vase');
const authButton = document.querySelector('#sign-in-with-vase');
const statusEl = document.querySelector('#status');
const receiptEl = document.querySelector('#receipt');

let busy = false;

function setBusy(nextBusy) {
  busy = nextBusy;
  if (buyButton) buyButton.disabled = nextBusy;
  if (authButton) authButton.disabled = nextBusy;
}

function showResult(message, details) {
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

function randomBase64Url(bytes = 32) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let binary = '';
  for (const b of buf) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

buyButton?.addEventListener('click', async () => {
  if (busy || !navigator.userActivation?.isActive) return;
  setBusy(true);
  showResult('Connecting to Vase extension…');
  let session;
  try {
    session = await connectWallet({
      timeoutMs: 3_000,
      requestTimeoutMs: 90_000,
      requestedChains: [caip2],
    });
    showResult('Review and approve the payment in Vase…');
    const result = await session.pay({
      caip2,
      to: recipientAddress,
      amount: 1_000_000n,
      memo: 'Lotus Storefront Demo Order #1001',
      orderId: 'order-1001',
      expiresAt: Date.now() + 5 * 60_000,
      broadcast: false,
      requestedCustomerInfo: {
        fields: ['name', 'email', 'shippingAddress'],
        required: ['name', 'email'],
      },
    });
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
    showResult(
      'Payment approved (broadcast: false). Merchant received signed rawTx and off-chain customerInfo.',
      summary,
    );
  } catch (error) {
    showResult(error instanceof Error ? error.message : 'Vase rejected the payment request.');
  } finally {
    session?.close();
    setBusy(false);
  }
});

authButton?.addEventListener('click', async () => {
  if (busy || !navigator.userActivation?.isActive) return;
  setBusy(true);
  showResult('Connecting to Vase extension…');
  try {
    const now = Math.floor(Date.now() / 1000) * 1000;
    const result = await requestWalletAuth({
      transport: 'extension',
      walletName: 'Vase',
      requestedChains: [caip2],
      challenge: {
        nonce: randomBase64Url(32),
        issuedAt: formatUtcTimestamp(now),
        expiresAt: formatUtcTimestamp(now + 5 * 60_000),
        action: 'login',
        statement: `Sign in to ${window.location.origin} with Vase (${BROWSER_CONNECT_AUTH_SCHEME})`,
      },
    });
    const summary = JSON.stringify(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        authTag: BROWSER_CONNECT_AUTH_SCHEME,
        origin: result.origin,
        pubkey: result.pubkey,
        signature: result.signature,
        nonce: result.nonce,
        issuedAt: result.issuedAt,
        expiresAt: result.expiresAt,
        action: result.action,
      },
      null,
      2,
    );
    showResult('Signed in with Vase (browser-connect-auth/1).', summary);
  } catch (error) {
    const message =
      error instanceof WalletConnectClientError && error.code === 'unavailable'
        ? 'Install or enable the Vase browser extension and try again.'
        : error instanceof Error
          ? error.message
          : 'Sign-in failed.';
    showResult(message);
  } finally {
    setBusy(false);
  }
});
