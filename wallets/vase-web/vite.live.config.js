import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: {
      '#frank-codex32': resolve('node_modules/.vase-frank-lab/packages/codex32/src/bip93-codex32.ts'),
      '#frank-lotus-wallet': resolve('node_modules/.vase-frank-lab/packages/wallet/lotus-v2'),
    },
  },
  build: { outDir: process.env.VASE_LIVE_OUT_DIR ?? 'dist-live', copyPublicDir: false, rollupOptions: { input: { wallet: 'live.html', connect: 'connect.html' } } },
});
