import { createApp } from 'vue';
import './style.css';

const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
const testnetStatus = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE
  && (!hostedPayments || location.pathname === '/testnet-status.html');
const registration = import.meta.env.PROD && 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => null) : null;
const screen = testnetStatus ? import('./TestnetStatus.vue') : import('./WalletAccess.vue');
void screen.then(({ default: view }) => createApp(view, testnetStatus || hostedPayments ? { registration } : null).mount('#app'));
