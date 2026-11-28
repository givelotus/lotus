import { createApp } from 'vue';
import './style.css';

const screen = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE
  ? import('./TestnetStatus.vue') : import('./WalletAccess.vue');
void screen.then(({ default: view }) => createApp(view).mount('#app'));

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
