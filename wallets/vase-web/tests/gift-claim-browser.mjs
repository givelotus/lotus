// What the claim page says about a short payment link. Its sender typed the amount in it, and can name a
// token coin, a copy of value 0 or a smaller coin there. The coins come from a list in this process.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { schnorr } from '@noble/curves/secp256k1';
import { startVite } from './vite-server.mjs';

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const key = (n) => new Uint8Array(32).fill(n);
const refundHeight = 5000n;
const txid = 'ab'.repeat(32);
const tokenId = 'cd'.repeat(32);
const coins = [
  { value: '1000000000000' },
  { value: '1000000000000', tokenId },
  { value: '0', tokenId },
  { value: '1000000' },
].map((coin, outIdx) => ({ txid, outIdx, height: 100, ...coin }));

const script = `
import { createApp, h } from 'vue';
import GiftClaimView from '/src/GiftClaimView.vue';
import { consumeClaimHashFromLocation } from '/src/gift-claim.js';
import { LOTUS_REGTEST as chain } from '@givelotus/nakamoto/lotus';
window.openLink = ({ url, root, coins, withWallet }) => {
  const indexer = {
    listAvailable: async (asked) => (asked === root ? coins : []).map((coin) => ({ ...coin, value: BigInt(coin.value) })),
    transactionState: async () => 'confirmed',
  };
  const currentFeeRate = async () => ({ relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 1000n, dustLimitAtoms: 1000n });
  createApp(() => h(GiftClaimView, {
    open: true, mode: 'claim', chain, payreqServerOrigin: location.origin,
    wallet: withWallet ? { indexer, currentFeeRate } : null,
    parsedClaim: consumeClaimHashFromLocation(new URL(url), null, null),
  })).mount('#app');
};`;
const server = await startVite({
  plugins: [{
    name: 'claim-page',
    resolveId: (id) => (id === '/claim-script.js' ? id : null),
    load: (id) => (id === '/claim-script.js' ? script : null),
    configureServer: ({ middlewares }) => {
      middlewares.use('/claim-page', (_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><div id="app"></div><script type="module" src="/claim-script.js"></script>');
      });
    },
  }],
  server: { middlewareMode: false, host: '127.0.0.1', port: 0 },
});
await server.listen();
const { buildGiftClaimArtifact, buildShortGiftClaimUrl, encryptTwoLayerClaimBlob } = await server.ssrLoadModule('/src/gift-claim.js');
const { policy: { root } } = buildGiftClaimArtifact({
  claimKeyHex: hex(schnorr.getPublicKey(key(9))), refundKeyHex: hex(schnorr.getPublicKey(key(8))), refundHeight,
});
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch();
const urlSecretBytes = new Uint8Array(16).fill(7);

/** What the page says about a link that names output `vout`, and says 1,000,000 XPI. */
async function open(vout, { pin = '', withWallet = true } = {}) {
  const blob = await encryptTwoLayerClaimBlob({
    urlSecretBytes, pin,
    outerPayload: { theme: 'lotus', senderName: 'Mallory', amountAtoms: 1_000_000_000_000n },
    innerPayload: { network: 'regtest', claimSecretBytes: key(9), refundPubkeyBytes: schnorr.getPublicKey(key(8)), refundHeight, txid, vout },
  });
  const page = await browser.newPage();
  try {
    await page.route('**/api/v1/claims/**', (route) => route.fulfill({ json: { blob } }));
    await page.goto(`${origin}/claim-page`);
    await page.waitForFunction(() => window.openLink);
    await page.evaluate((link) => window.openLink(link), { url: buildShortGiftClaimUrl({ id: 'ShortId99', urlSecretBytes }), root, coins, withWallet });
    const button = page.getByTestId('gift-claim-btn');
    // The page is done when it offers the claim, or says why it does not.
    await page.locator('[data-testid="gift-claim-error"], [data-testid="gift-claim-btn"]:not(:text-matches("Opening|Creating"))').first().waitFor();
    return { text: (await page.locator('.envelope-card').innerText()).replace(/\s+/g, ' '), button: await button.count() ? await button.innerText() : null };
  } finally {
    await page.close();
  }
}

try {
  const honest = await open(0);
  assert.match(honest.text, /You receive \+1,000,000\.00 XPI/i);
  assert.doesNotMatch(honest.text, /not checked/);
  assert.equal(honest.button, 'Open & Claim 1,000,000.00 XPI');

  for (const [vout, what] of [[1, 'a token coin'], [2, 'a copy of value 0']]) {
    const { text, button } = await open(vout);
    assert.doesNotMatch(text, /1,000,000/, `${what}: the page says ${text}`);
    assert.match(text, /This payment link holds no XPI\./);
    assert.equal(button, null);
  }

  const smaller = await open(3);
  assert.doesNotMatch(smaller.text, /1,000,000/, `a coin of 1 XPI: the page says ${smaller.text}`);
  assert.match(smaller.text, /You receive \+1\.00 XPI/i);
  assert.equal(smaller.button, 'Open & Claim 1.00 XPI');

  // Without the PIN or a wallet nobody can look at the coin. The page says whose number it shows.
  for (const [what, options] of [['a link with a PIN', { pin: '1234' }], ['no wallet yet', { withWallet: false }]]) {
    const { text, button } = await open(2, options);
    assert.match(text, /1,000,000\.00 XPI Mallory wrote this amount\. Vase has not checked it yet\./, `${what}: the page says ${text}`);
    assert.doesNotMatch(text, /claim balance impact/i);
    assert.match(text, /if the amount is right/i);
    assert.ok(button);
  }
  console.log('PASS the claim page shows what the coin holds, not what the sender typed');
} finally {
  await browser.close();
  await server.close();
}
