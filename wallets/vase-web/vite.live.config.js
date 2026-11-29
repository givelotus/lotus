import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { selectVaseTestnetProfile } from './src/testnet-review-profile.js';

const profileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const testnetReview = Boolean(profileId);
const hostedTestnet = process.env.VITE_VASE_HOSTED_TESTNET === '1';
if (hostedTestnet || testnetReview) {
  selectVaseTestnetProfile(profileId, hostedTestnet, process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT);
}
if (testnetReview && !/^[a-f0-9]{64}$/.test(process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT ?? '')) {
  throw new Error('Set the checkpoint recorded for this private testnet preview.');
}

export default defineConfig({
  base: './',
  plugins: [vue(), ...(hostedTestnet ? [{
    name: 'vase-hosted-testnet-title',
    transformIndexHtml: html => html.replace(/<title>Vase · Private (?:review|testnet status)<\/title>/,
      '<title>Vase · Testnet status</title>'),
  }] : [])],
  resolve: {
    alias: {
      '#frank-codex32': resolve('node_modules/.vase-frank-lab/packages/codex32/src/bip93-codex32.ts'),
      '#frank-lotus-wallet': resolve('node_modules/.vase-frank-lab/packages/wallet/lotus-v2'),
    },
  },
  build: { outDir: process.env.VASE_LIVE_OUT_DIR ?? 'dist-live', copyPublicDir: false,
    rollupOptions: { input: { wallet: 'live.html',
      ...(testnetReview ? { status: 'testnet-status.html' } : { connect: 'connect.html' }) } } },
});
