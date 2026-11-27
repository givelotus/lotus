import { createApp } from 'vue';
import WalletAccess from './WalletAccess.vue';
import './style.css';

createApp(WalletAccess).mount('#app');

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
