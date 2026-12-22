import { createApp } from 'vue';
import App from './App.vue';
import '@givelotus/ui/tokens.css';
import '@givelotus/ui/primitives.css';
import './style.css';

createApp(App).mount('#app');

if (import.meta.env.PROD && location.protocol !== 'chrome-extension:' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
