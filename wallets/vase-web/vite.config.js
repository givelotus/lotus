import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue(), {
    name: 'lotus-compiler-std-sources',
    resolveId(id) {
      if (id === '@givelotus/compiler/std-sources') return '\0lotus-compiler-std-sources';
      return null;
    },
    load(id) {
      if (id !== '\0lotus-compiler-std-sources') return null;
      const htlcSource = readFileSync(resolve('../../tools/lotus-compiler/std/custody/htlc.lotus'), 'utf8');
      return `export const HTLC_CONTRACT_SOURCE = ${JSON.stringify(htlcSource)};\nexport const STD_CONTRACT_SOURCES = Object.freeze({ 'std/custody/htlc': HTLC_CONTRACT_SOURCE });\n`;
    },
  }],
  resolve: {
    // @givelotus/ui is consumed from source; keep one copy of vue/reka-ui (from this package).
    dedupe: ['vue', 'reka-ui'],
    alias: {
      '@givelotus/ui/lotus': resolve('../../web/lotus-ui/src/lotus.ts'),
      '@givelotus/ui/tokens.css': resolve('../../web/lotus-ui/tokens.css'),
      '@givelotus/ui/primitives.css': resolve('../../web/lotus-ui/primitives.css'),
      '@givelotus/ui': resolve('../../web/lotus-ui/src/index.ts'),
      '@givelotus/nakamoto/lotus': resolve('../../sdk/typescript/nakamoto/src/lotus.ts'),
      '@givelotus/nakamoto': resolve('../../sdk/typescript/nakamoto/src/index.ts'),
      '@givelotus/browser-connect/client': resolve('../../sdk/typescript/browser-connect/src/client.ts'),
      '@givelotus/browser-connect/wallet': resolve('../../sdk/typescript/browser-connect/src/wallet-entry.ts'),
      '@givelotus/browser-connect/server': resolve('../../sdk/typescript/browser-connect/src/server.ts'),
      '@givelotus/browser-connect/verify': resolve('../../sdk/typescript/browser-connect/src/verify.ts'),
      '@givelotus/browser-connect': resolve('../../sdk/typescript/browser-connect/src/index.ts'),
      '@givelotus/compiler/transaction-runtime': resolve('../../tools/lotus-compiler/src/transaction-runtime.ts'),
      '@givelotus/compiler/template': resolve('../../tools/lotus-compiler/src/template.ts'),
      '@givelotus/compiler/generic': resolve('../../tools/lotus-compiler/src/generic.ts'),
      '@givelotus/compiler/call-runtime': resolve('../../tools/lotus-compiler/src/call-runtime.ts'),
      '@givelotus/compiler/client': resolve('../../tools/lotus-compiler/src/client.ts'),
      '@givelotus/compiler/vm': resolve('../../tools/lotus-compiler/src/vm.ts'),
      '@givelotus/compiler/browser': resolve('../../tools/lotus-compiler/src/browser.ts'),
      '@givelotus/compiler/fees': resolve('../../tools/lotus-compiler/src/fees.ts'),
      '@givelotus/compiler/runtime': resolve('../../tools/lotus-compiler/src/runtime.ts'),
      '@noble/ciphers': resolve('node_modules/@noble/ciphers/esm'),
      '@noble/hashes': resolve('node_modules/@noble/hashes/esm'),
      '@noble/curves': resolve('node_modules/@noble/curves/esm'),
    },
  },
  build: {
    rollupOptions: { input: mode === 'site-demo' ? 'preview.html' : { wallet: 'preview.html', merchant: 'merchant.html' } },
  },
}));
