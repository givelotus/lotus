import { createApp } from 'vue';
import { parseSendEntryLocation, paymentReturnOrigins } from './payment-intent.js';
import { consumeClaimHashFromLocation, redactGiftSecret } from './gift-claim.js';
import { consumeRelayPairingFromLocation } from './relay-pairing.js';
import { isDesktopOrigin, isExtensionOrigin } from './wallet-profile.js';
import '@givelotus/ui/tokens.css';
import '@givelotus/ui/primitives.css';
import './style.css';

const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
const extMode = isExtensionOrigin ? new URLSearchParams(location.search).get('extMode') : null;
const extApproval = extMode === 'approval';
const extSilent = extMode === 'silent';
const extRequestFlow = extApproval || extSilent;
const testnetStatus = !extRequestFlow && import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE
  && (!hostedPayments || location.pathname === '/testnet-status.html');
const connectEntry = !testnetStatus && !extRequestFlow && /^\/connect(?:\.html)?\/?$/.test(location.pathname);

let relayEntry;
if (connectEntry) {
  const allowInsecureLocalhost =
    location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  relayEntry = consumeRelayPairingFromLocation(location, history, { allowInsecureLocalhost });
}

let paymentEntry;
if (!testnetStatus && !extRequestFlow && location.pathname === '/send') {
  const { search, href, hostname } = location;
  try {
    const request = parseSendEntryLocation(
      { href, search, hostname },
      {
        returnOrigins: paymentReturnOrigins(import.meta.env.VITE_VASE_PAYMENT_RETURN_ORIGINS),
        allowLoopback: hostname === 'localhost' || hostname === '127.0.0.1',
      },
    );
    paymentEntry = { request };
    // Keep one-time checkout handoffs in memory only. Simple recipient-only
    // links (?to=...) stay in the URL until unlocked so a service-worker update
    // or tab reload while locked does not discard the recipient.
    const isOneTimeCheckout = request.source === 'intent'
      || Boolean(request.returnTo || request.callback || request.amount);
    if (isOneTimeCheckout) {
      history.replaceState(null, '', '/send');
    }
  } catch (error) {
    history.replaceState(null, '', '/send');
    paymentEntry = { error: error.message };
  }
}
let claimEntry;
if (!testnetStatus && !extRequestFlow && /^\/(?:c|claim)(?:\/[A-Za-z0-9_-]{6,32})?\/?$/.test(location.pathname)) {
  try {
    const parsed = consumeClaimHashFromLocation(location, history);
    if (parsed) {
      claimEntry = { parsed };
    } else {
      claimEntry = { error: 'Missing gift claim payload in link.' };
    }
  } catch (error) {
    claimEntry = { error: redactGiftSecret(error?.message || 'Invalid gift claim link.') };
  }
}
const isStandaloneOrigin = isExtensionOrigin || isDesktopOrigin;
const registration = import.meta.env.PROD && !isStandaloneOrigin && 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => null)
  : null;
const screen = testnetStatus ? import('./TestnetStatus.vue') : import('./WalletAccess.vue');
void screen.then(({ default: view }) => createApp(
  view,
  testnetStatus
    ? { registration }
    : {
        registration: hostedPayments && !isStandaloneOrigin ? registration : null,
        paymentEntry,
        claimEntry,
        connectEntry,
        relayEntry,
        extApproval,
        extSilent,
      },
).mount('#app'));
