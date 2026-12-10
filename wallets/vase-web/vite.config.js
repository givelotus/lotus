import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: {
      '@givelotus/nakamoto/lotus-v2': resolve('../../sdk/typescript/nakamoto/src/lotus-v2.ts'),
      '@givelotus/nakamoto': resolve('../../sdk/typescript/nakamoto/src/index.ts'),
      '@givelotus/browser-connect/client': resolve('../../sdk/typescript/browser-connect/src/client.ts'),
      '@givelotus/browser-connect/wallet': resolve('../../sdk/typescript/browser-connect/src/wallet-entry.ts'),
      '@givelotus/browser-connect/server': resolve('../../sdk/typescript/browser-connect/src/server.ts'),
      '@givelotus/browser-connect/verify': resolve('../../sdk/typescript/browser-connect/src/verify.ts'),
      '@givelotus/browser-connect': resolve('../../sdk/typescript/browser-connect/src/index.ts'),
      '@noble/ciphers': resolve('node_modules/@noble/ciphers/esm'),
      '@noble/hashes': resolve('node_modules/@noble/hashes/esm'),
      '@noble/curves': resolve('node_modules/@noble/curves/esm'),
    },
  },
  build: {
    rollupOptions: { input: mode === 'site-demo' ? 'preview.html' : { wallet: 'preview.html', merchant: 'merchant.html' } },
  },
}));
