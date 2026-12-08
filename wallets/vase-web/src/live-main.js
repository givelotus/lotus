import { createApp } from 'vue';
import { parseSendPaymentIntent, paymentReturnOrigins } from './payment-intent.js';
import './style.css';

const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
const testnetStatus = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE
  && (!hostedPayments || location.pathname === '/testnet-status.html');
let paymentEntry;
const connectEntry = !testnetStatus && location.pathname === '/connect';
if (!testnetStatus && location.pathname === '/send') {
  const { search, href } = location;
  // Keep the handoff in memory only. Reloading this path requires a new checkout link.
  history.replaceState(null, '', '/send');
  try {
    paymentEntry = { request: parseSendPaymentIntent(search, href.includes('#'),
      paymentReturnOrigins(import.meta.env.VITE_VASE_PAYMENT_RETURN_ORIGINS)) };
  } catch (error) {
    paymentEntry = { error: error.message };
  }
}
const registration = import.meta.env.PROD && 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => null) : null;
const screen = testnetStatus ? import('./TestnetStatus.vue') : import('./WalletAccess.vue');
void screen.then(({ default: view }) => createApp(view,
  testnetStatus ? { registration } : { registration: hostedPayments ? registration : null, paymentEntry, connectEntry }).mount('#app'));
