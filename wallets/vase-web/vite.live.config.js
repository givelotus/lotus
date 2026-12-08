import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { sharedAccountBuildMarker } from './scripts/shared-account-proxy.mjs';
import { paymentReturnOrigins } from './src/payment-intent.js';
import { hostedPaymentBuildMarker, selectVaseTestnetProfile } from './src/testnet-review-profile.js';

paymentReturnOrigins(process.env.VITE_VASE_PAYMENT_RETURN_ORIGINS);
const profileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const testnetReview = Boolean(profileId);
const hostedTestnet = process.env.VITE_VASE_HOSTED_TESTNET === '1';
const miningEnabled = process.env.VITE_VASE_ENABLE_MINING !== '0';
const paymentMarker = hostedPaymentBuildMarker(process.env);
const accountMarker = sharedAccountBuildMarker(process.env);
if (hostedTestnet || testnetReview) {
  selectVaseTestnetProfile(profileId, hostedTestnet, process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT);
}
if (testnetReview && !/^[a-f0-9]{64}$/.test(process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT ?? '')) {
  throw new Error('Set the checkpoint recorded for this private testnet preview.');
}

export default defineConfig({
  base: './',
  define: {
    __VASE_MINING_ENABLED__: JSON.stringify(miningEnabled),
  },
  worker: {
    format: 'es',
  },
  plugins: [vue(), ...(hostedTestnet ? [{
    name: 'vase-hosted-testnet-title',
    transformIndexHtml(html, { path }) {
      const payments = paymentMarker && path === '/index.html';
      const title = payments ? 'Vase · Testnet wallet' : 'Vase · Testnet status';
      const output = html.replace(/<title>Vase · Private (?:review|testnet status)<\/title>/, `<title>${title}</title>`);
      return payments ? output.replace('</head>', paymentMarker + (accountMarker ?? '') + '</head>') : output;
    },
  }] : [])],
  resolve: {
    alias: {
      '#frank-codex32': resolve('node_modules/.vase-frank-lab/packages/codex32/src/bip93-codex32.ts'),
      '#frank-lotus-wallet': resolve('src/lotus-wallet'),
      '#lotus-sdk': resolve('../../sdk/typescript/nakamoto/src'),
      '#lotus-connect': resolve('../../sdk/typescript/lotus-connect/src'),
      '@givelotus/nakamoto/constructors': resolve('../../sdk/typescript/nakamoto/dist/constructors.js'),
      '@givelotus/nakamoto/curve': resolve('../../sdk/typescript/nakamoto/dist/curve.js'),
      '@givelotus/nakamoto/hd': resolve('../../sdk/typescript/nakamoto/dist/hd.js'),
      '@givelotus/nakamoto/lotus-v2': resolve('../../sdk/typescript/nakamoto/dist/lotus-v2.js'),
      '@givelotus/nakamoto': resolve('../../sdk/typescript/nakamoto/dist'),
      '@noble/hashes': resolve('node_modules/@noble/hashes/esm'),
      '@noble/curves': resolve('node_modules/@noble/curves/esm'),
    },
  },
  build: { outDir: process.env.VASE_LIVE_OUT_DIR ?? 'dist-live', copyPublicDir: false,
    rollupOptions: { input: { wallet: 'index.html',
      ...(testnetReview ? { status: 'testnet-status.html' } : { connect: 'connect.html' }) } } },
});
