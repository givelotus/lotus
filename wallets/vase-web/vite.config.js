import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue()],
  build: {
    rollupOptions: { input: mode === 'site-demo' ? 'index.html' : { wallet: 'index.html', merchant: 'merchant.html' } },
  },
}));
