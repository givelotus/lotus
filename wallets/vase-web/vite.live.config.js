import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: {
      '#frank-lotus-wallet': resolve('node_modules/.vase-frank-lab/packages/wallet/lotus-v2'),
    },
  },
  build: { outDir: 'dist-live', copyPublicDir: false, rollupOptions: { input: { wallet: 'live.html', connect: 'connect.html' } } },
});
