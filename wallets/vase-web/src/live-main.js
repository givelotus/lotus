import { createApp } from 'vue';
import './style.css';

const testnetStatus = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const registration = import.meta.env.PROD && 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('./sw.js').catch(() => null) : null;
const screen = testnetStatus ? import('./TestnetStatus.vue') : import('./WalletAccess.vue');
void screen.then(({ default: view }) => createApp(view, testnetStatus ? { registration } : null).mount('#app'));
