import { createApp } from 'vue';
import { paymentReturnOrigins } from './payment-intent.js';
import { readOneTimeLinks } from './entry-handoffs.js';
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

// The screen before the link: a link can be read only once, and startup.js
// reloads the page when the screen does not load.
void (testnetStatus ? import('./TestnetStatus.vue') : import('./WalletAccess.vue')).then(({ default: view }) => {
  let relayEntry;
  if (connectEntry) {
    relayEntry = consumeRelayPairingFromLocation(location, history, {
      allowInsecureLocalhost: allowLoopback,
    });
  }

  const { paymentEntry, pairEntry, authEntry, claimEntry } = testnetStatus || extRequestFlow ? {} : readOneTimeLinks(location, history, {
    returnOrigins: paymentReturnOrigins(import.meta.env.VITE_VASE_PAYMENT_RETURN_ORIGINS),
    allowLoopback,
    claim: { consume: consumeClaimHashFromLocation, redact: redactGiftSecret },
  });
  const isStandaloneOrigin = isExtensionOrigin || isDesktopOrigin;
  const registration = import.meta.env.PROD && !isStandaloneOrigin && 'serviceWorker' in navigator
    ? navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => null)
    : null;
  createApp(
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
  ).mount('#app');
  dispatchEvent(new Event('vase:started'));
});
