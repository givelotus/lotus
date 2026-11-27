import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    rollupOptions: { input: { wallet: 'index.html', merchant: 'merchant.html' } },
  },
});
