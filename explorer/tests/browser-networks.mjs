// Read-only browser check of the network selector against one Explorer that
// serves mainnet by default and testnet beside it (EXPLORER_NETWORKS).
//
//   LOTUS_EXPLORER_URL=http://127.0.0.1:4188 node tests/browser-networks.mjs
//
// PLAYWRIGHT_ENTRY names a Playwright install; the default is Vase Web's.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {encodeTyped} from '../../wallets/node-pwa/src/lib/xpiaddr.js';

const origin = new URL(process.env.LOTUS_EXPLORER_URL ?? 'https://explorer.lotus.net');
const entry = process.env.PLAYWRIGHT_ENTRY;
const {chromium} = await import(entry ? pathToFileURL(entry).href
  : new URL('../../wallets/vase-web/node_modules/playwright/index.mjs', import.meta.url));
const json = async path => {
  // A read that meets a new block answers 503 once; the page retries it too.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(new URL(path, origin));
    if (response.status === 503 && attempt < 3) { await new Promise(resolve => setTimeout(resolve, 1500)); continue; }
    assert.equal(response.status, 200, path);
    return response.json();
  }
};
const mainnet = await json('/api/v1/explorer/status');
const testnet = await json('/testnet/api/v1/explorer/status');
assert.notEqual(mainnet.binding.genesis, testnet.binding.genesis, 'the two paths serve two chains');
const testnetBlock = (await json('/testnet/api/v1/explorer/blocks/by-height/1')).data.block_id;
const mainnetGenesis = (await json('/api/v1/explorer/blocks/by-height/0')).data.block_id;

// Cloudflare adds its analytics script to the pages of lotus.net's hosts, and the
// Explorer's policy blocks it. The owner decided on 2026-12-31 to keep both, so
// this one refusal, as Chromium and as WebKit word it, is no error.
const cloudflareScriptBlocked = /^(Loading the script 'https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/[^']+' violates the following Content Security Policy directive: "script-src |Refused to load https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/\S+ because it does not appear in the script-src directive of the Content Security Policy\.$)/;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 900}});
  const failures = [];
  const requests = [];
  page.on('pageerror', error => failures.push('page error: ' + error.message));
  page.on('console', message => { if (message.type() === 'error' && !cloudflareScriptBlocked.test(message.text())) failures.push('console: ' + message.text()); });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === origin.origin && url.pathname.includes('/api/')) requests.push(url.pathname);
  });
  const selector = page.getByTestId('network-selector');
  const current = () => selector.locator('[aria-current="true"]').innerText();
  const settle = async () => { await page.waitForLoadState('networkidle'); };
  const onlyNetwork = (prefix, when) => {
    const stray = requests.filter(path => path.startsWith('/testnet/') !== (prefix === '/testnet'));
    assert.deepEqual(stray, [], when + ': every request stays on its network');
    assert.ok(requests.length > 0, when + ': the page read its network');
    requests.length = 0;
  };

  // Mainnet is the default and renders with only its genesis block.
  await page.goto(new URL('/', origin).href);
  await selector.waitFor();
  assert.equal(await current(), 'Mainnet');
  assert.deepEqual(await selector.getByRole('link').allInnerTexts(), ['Mainnet', 'Testnet']);
  assert.equal(await page.getByTestId('network-label').innerText(), 'LOTUS');
  await settle();
  onlyNetwork('', 'mainnet home');
  await page.goto(new URL('/blocks', origin).href);
  await page.locator(`a[href$="${mainnetGenesis}"]`).first().waitFor();
  await settle();
  assert.equal(await page.getByTestId('explorer-notice').count(), 0, 'mainnet blocks show no error');
  onlyNetwork('', 'mainnet blocks');

  // Switching to testnet keeps the view and shows testnet blocks.
  await selector.getByRole('link', {name: 'Testnet'}).click();
  await page.waitForURL(new URL('/testnet/blocks', origin).href);
  await selector.waitFor();
  assert.equal(await current(), 'Testnet');
  assert.match(await page.getByTestId('network-label').innerText(), /TESTNET · LOTUS$/);
  await page.locator('.explorer-main a[href*="/block/"], .explorer-main a[href*="#/blocks/"]').first().waitFor();
  assert.equal(await page.locator(`a[href$="${mainnetGenesis}"]`).count(), 0, 'no mainnet block on testnet');
  await settle();
  onlyNetwork('/testnet', 'testnet blocks');

  // Navigation inside testnet stays under its path, and a deep link survives a reload.
  await page.getByRole('navigation', {name: 'Primary'}).getByRole('link', {name: 'Transactions'}).click();
  await page.waitForURL(new URL('/testnet/transactions', origin).href);
  await page.goto(new URL('/testnet/block/' + testnetBlock, origin).href);
  await page.getByText(testnetBlock).first().waitFor();
  assert.equal(await current(), 'Testnet');
  await page.reload();
  await page.getByText(testnetBlock).first().waitFor();
  await settle();
  onlyNetwork('/testnet', 'testnet block');

  // Switching back from one record lands on mainnet's list of such records.
  await selector.getByRole('link', {name: 'Mainnet'}).click();
  await page.waitForURL(new URL('/blocks', origin).href);
  await selector.waitFor();
  assert.equal(await current(), 'Mainnet');
  await page.locator(`a[href$="${mainnetGenesis}"]`).first().waitFor();
  await settle();
  onlyNetwork('', 'back on mainnet');

  // A testnet block link from before mainnet shared the host opens on mainnet,
  // is not found there, and offers testnet.
  await page.goto(new URL('/block/' + testnetBlock, origin).href);
  await page.getByRole('button', {name: 'Look on Testnet'}).click();
  await page.waitForURL(new URL('/testnet/block/' + testnetBlock, origin).href);
  await page.getByText(testnetBlock).first().waitFor();
  assert.equal(await current(), 'Testnet');

  // Mainnet offers address watches for its own addresses, kept apart from testnet's.
  const watched = encodeTyped('xpi', new Uint8Array(32).fill(7), 1);
  await page.goto(new URL('/watches', origin).href);
  await page.getByLabel('Vase receiving address').fill(watched);
  await page.getByRole('button', {name: 'Watch address'}).click();
  await page.locator('.watch-list').getByText(watched).first().waitFor();
  await page.goto(new URL('/testnet/watches', origin).href);
  await page.getByLabel('Vase receiving address').waitFor();
  assert.equal(await page.locator('.watch-list').getByText(watched).count(), 0, 'a mainnet watch is not listed on testnet');
  await page.getByLabel('Vase receiving address').fill(watched);
  await page.getByRole('button', {name: 'Watch address'}).click();
  await page.getByText('Enter a native wallet receiving address for this network.').waitFor();
  requests.length = 0;

  // An address names its network by its prefix, so the server redirects it.
  await page.goto(new URL('/address/txpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsqxv7p9', origin).href);
  assert.ok(new URL(page.url()).pathname.startsWith('/testnet/address/txpi1'), page.url());

  const unexpected = failures.filter(text => !/404|Failed to load resource/.test(text));
  assert.deepEqual(unexpected, [], 'no page errors');
  console.log('network selector: mainnet default, testnet and back, deep link, old links and address watches verified at ' + origin.origin);
} finally {
  await browser.close();
}
