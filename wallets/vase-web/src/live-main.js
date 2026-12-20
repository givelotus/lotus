import { createApp } from 'vue';
import { paymentReturnOrigins } from './payment-intent.js';
import { parseAuthEntry, parsePairEntry, parseSendEntry } from './entry-handoffs.js';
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

const allowLoopback = location.hostname === 'localhost' || location.hostname === '127.0.0.1';

let relayEntry;
if (connectEntry) {
  relayEntry = consumeRelayPairingFromLocation(location, history, {
    allowInsecureLocalhost: allowLoopback,
  });
}

let paymentEntry;
if (!testnetStatus && !extRequestFlow && location.pathname === '/send') {
  paymentEntry = parseSendEntry(location, history, {
    returnOrigins: paymentReturnOrigins(import.meta.env.VITE_VASE_PAYMENT_RETURN_ORIGINS),
    allowLoopback,
  });
}

let pairEntry;
if (!testnetStatus && !extRequestFlow && location.pathname === '/pair') {
  pairEntry = parsePairEntry(location, { allowLoopback });
}

let authEntry;
if (!testnetStatus && !extRequestFlow && location.pathname === '/auth') {
  authEntry = parseAuthEntry(location, history, { allowLoopback });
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
        pairEntry,
        authEntry,
        claimEntry,
        connectEntry,
        relayEntry,
        extApproval,
        extSilent,
      },
).mount('#app'));
