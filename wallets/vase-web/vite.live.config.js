import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { sharedAccountBuildMarker } from './scripts/shared-account-proxy.mjs';
import { lotusStdSourcesPlugin } from './scripts/vite-std-sources-plugin.mjs';
import { selectWalletAccountRealm } from './src/account-realm.js';
import { paymentReturnOrigins } from './src/payment-intent.js';
import { hostedPaymentBuildMarker, selectVaseTestnetProfile } from './src/testnet-review-profile.js';
import { configuredRegtestCapture } from './src/connect-check.js';

const resolve = relativePath => fileURLToPath(new URL(relativePath, import.meta.url));

paymentReturnOrigins(process.env.VITE_VASE_PAYMENT_RETURN_ORIGINS);
const profileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const testnetReview = Boolean(profileId);
const hostedTestnet = process.env.VITE_VASE_HOSTED_TESTNET === '1';
const extensionBuild = process.env.VASE_EXTENSION_BUILD === '1';
const desktopBuild = process.env.VASE_DESKTOP_BUILD === '1';
const miningEnabled = process.env.VITE_VASE_ENABLE_MINING !== '0';
const paymentMarker = hostedPaymentBuildMarker(process.env);
const accountMarker = sharedAccountBuildMarker(process.env);
if (accountMarker) {
  const config = process.env.VITE_LOTUS_ACCOUNT_REALMS;
  let origins = [];
  try {
    origins = Object.keys(JSON.parse(config ?? '{}'));
  } catch {
    // Invalid JSON and non-map values fail the same build check.
  }
  if (!origins.length || !origins.every(origin => selectWalletAccountRealm(config, origin))) {
    throw new Error('Set VITE_LOTUS_ACCOUNT_REALMS to a non-empty map of trusted HTTPS wallet origins and their account pins.');
  }
}
const regtestCapture = configuredRegtestCapture(process.env);
if (hostedTestnet || testnetReview) {
  selectVaseTestnetProfile(profileId, hostedTestnet);
}

export default defineConfig({
  base: (extensionBuild || desktopBuild) ? './' : '/',
  define: {
    __VASE_MINING_ENABLED__: JSON.stringify(miningEnabled),
    __VASE_REGTEST_CAPTURE__: JSON.stringify(regtestCapture),
  },
  worker: {
    format: 'es',
  },
  plugins: [vue(), lotusStdSourcesPlugin(), ...(!(extensionBuild || desktopBuild) ? [{
    name: 'vase-root-relative-shell-links',
    transformIndexHtml(html) {
      return html
        .replaceAll('href="./wallet.webmanifest"', 'href="/wallet.webmanifest"')
        .replaceAll('href="./icon-192.png"', 'href="/icon-192.png"')
        .replaceAll('href="./"', 'href="/"');
    },
  }, {
    // Its name has no hash, so that every server has it during an update.
    name: 'vase-startup',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'assets/startup.js', source: readFileSync(resolve('src/startup.js')) });
    },
    transformIndexHtml: (_html, { path }) => (path === '/connect.html' ? [] : [{ tag: 'script', attrs: { src: '/assets/startup.js' }, injectTo: 'head-prepend' }]),
  }] : []), ...(hostedTestnet ? [{
    name: 'vase-hosted-testnet-title',
    transformIndexHtml(html, { path }) {
      const payments = paymentMarker && path === '/index.html';
      const title = payments ? 'Vase · Testnet wallet' : 'Vase · Testnet status';
      const output = html.replace(/<title>Vase · Private (?:review|testnet status)<\/title>/, `<title>${title}</title>`);
      return payments ? output.replace('</head>', paymentMarker + (accountMarker ?? '') + '</head>') : output;
    },
  }] : [])],
  resolve: {
    // @givelotus/ui is consumed from source; keep one copy of vue/reka-ui (from this package).
    dedupe: ['vue', 'reka-ui'],
    alias: {
      '#frank-lotus-wallet': resolve('src/lotus-wallet'),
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
      '@givelotus/lotus-wallet': resolve('../../sdk/typescript/lotus-wallet/src/index.ts'),
      '@givelotus/open-handle': resolve('../../sdk/typescript/open-handle/src/index.ts'),
      '@givelotus/passkey-envelope/browser': resolve('../../sdk/typescript/passkey-envelope/src/browser.ts'),
      '@givelotus/passkey-envelope': resolve('../../sdk/typescript/passkey-envelope/src/index.ts'),
      '@givelotus/passwords': resolve('../../sdk/typescript/passwords/src/index.ts'),
      '@givelotus/recovery-code/vase': resolve('../../sdk/typescript/recovery-code/src/vase.ts'),
      '@givelotus/recovery-code': resolve('../../sdk/typescript/recovery-code/src/index.ts'),
      '@givelotus/sync-pairing': resolve('../../sdk/typescript/sync-pairing/src/index.ts'),
      '@givelotus/wallet-core': resolve('../../sdk/typescript/wallet-core/src/index.ts'),
      '@givelotus/compiler/transaction-runtime': resolve('../../tools/lotus-compiler/src/transaction-runtime.ts'),
      '@givelotus/compiler/template': resolve('../../tools/lotus-compiler/src/template.ts'),
      '@givelotus/compiler/gift-claim-template.json': resolve('../../tools/lotus-compiler/fixtures/gift-claim-template.json'),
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
  build: { outDir: process.env.VASE_LIVE_OUT_DIR ?? 'dist-live', copyPublicDir: desktopBuild,
    rollupOptions: { input: { wallet: 'index.html',
      ...(testnetReview && { status: 'testnet-status.html' }),
      ...(!testnetReview && !desktopBuild && { connect: 'connect.html' }) } } },
});
