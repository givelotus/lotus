import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, decodeLotusV2Transaction, encodeLotusV2KeyhashAddress, lotusV2Keyhash,
} from '@frank/nakamoto/lotus-v2';
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes } from '@noble/hashes/utils';
import { chromium } from 'playwright';
import { checkIdentity, rpc } from '../scripts/lab-node.mjs';

await checkIdentity();
const vase = new URL(`http://127.0.0.1:${Number(process.env.VITE_VASE_LIVE_PORT ?? 4181)}`);
const shopPort = Number(process.env.VASE_INTENT_RETURN_PORT ?? 4187);
const shop = new URL(`http://localhost:${shopPort}`);
const shopReceipt = new URL('/r/' + Buffer.alloc(32, 19).toString('base64url'), shop).href;
const unavailableReceipt = new URL('/r/' + Buffer.alloc(32, 52).toString('base64url'), shop).href;
const password = 'Disposable wallet intent browser password';
const secret = new Uint8Array(32);
secret[31] = 51;
const recipient = encodeLotusV2KeyhashAddress(LOTUS_V2_REGTEST, lotusV2Keyhash(schnorr.getPublicKey(secret)));
const toRequest = (to = recipient, amount = '1.234567', returnTo = shopReceipt) => {
  const url = new URL('/send', vase);
  url.search = new URLSearchParams({ to, amount, return: returnTo });
  return url.href;
};
const receipts = [];
const checkout = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  if (request.url === '/checkout' || request.url === '/checkout-unavailable') {
    const receipt = request.url === '/checkout' ? shopReceipt : unavailableReceipt;
    response.end(`<a href="${toRequest(recipient, '1.234567', receipt).replaceAll('&', '&amp;')}">Pay in Web Vase</a>`);
  } else if (request.url === new URL(shopReceipt).pathname) {
    receipts.push(request.headers.referer);
    response.end('<h1>Checkout receipt</h1>');
  } else if (request.url === new URL(unavailableReceipt).pathname) {
    receipts.push(request.headers.referer);
    response.writeHead(503).end('<h1>Checkout temporarily unavailable</h1>');
  } else {
    response.writeHead(404).end();
  }
});
await new Promise((resolve, reject) => {
  checkout.once('error', reject);
  checkout.listen(shopPort, '127.0.0.1', resolve);
});
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.VASE_CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const page = await context.newPage();
  const browserErrors = [];
  let broadcasts = 0;
  page.on('pageerror', failure => browserErrors.push(failure.message));
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/chronik/broadcast-tx') broadcasts++;
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const heading = name => page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 30_000 });
  const passwordField = () => page.getByLabel('Wallet password', { exact: true });
  async function unlock() {
    await passwordField().fill(password);
    await button('Unlock wallet').click();
  }
  async function openCheckout(pagePath = '/checkout', receipt = shopReceipt) {
    await page.goto(new URL(pagePath, shop).href);
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/send'),
      page.getByRole('link', { name: 'Pay in Web Vase' }).click(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['referrer-policy'], 'no-referrer');
    assert.equal(response.headers()['cache-control'], 'no-store');
    assert.equal(response.headers()['x-robots-tag'], 'noindex');
    assert.equal(response.fromServiceWorker(), false);
    await heading('Unlock your wallet');
    assert.equal(page.url(), new URL('/send', vase).href);
    await unlock();
    await heading('Review payment');
    assert.match(await page.locator('.return-notice').textContent(), /^\s*After sending.*http:\/\/localhost:/s);
    assert.equal(await page.locator('.full-address').textContent(), recipient);
    assert.equal(await page.getByRole('definition').nth(2).textContent(), '1.234567 XPI');
    assert.equal(await button('Edit payment').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const keys = await page.evaluate(async () => (await Promise.all((await caches.keys())
      .map(async key => (await (await caches.open(key)).keys()).map(request => request.url)))).flat());
    assert.ok(!keys.some(url => new URL(url).pathname === '/send'));
    assert.ok(await page.evaluate(token => !Object.values(localStorage).concat(Object.values(sessionStorage))
      .some(value => value.includes(token)), new URL(receipt).pathname.split('/').at(-1)));
  }

  async function paste(uri) {
    await page.getByLabel('Recipient address').evaluate((element, text) => {
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', text);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, cancelable: true }));
    }, uri);
  }

  await page.goto(new URL('/live.html', vase).href);
  await passwordField().fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await button('Create wallet').click();
  await page.getByText('0.00 XPI', { exact: true }).waitFor({ timeout: 30_000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller != null);
  await button('Receive').click();
  await button('Show full address').click();
  const fundingAddress = await page.getByLabel('Full receiving address').inputValue();
  execFileSync(process.execPath, ['scripts/fund-live.mjs', fundingAddress], { stdio: 'inherit' });
  const baseline = await rpc('getrawmempool');

  const subscriptions = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/send') subscriptions.push(request);
  });
  await openCheckout();
  assert.equal(await subscriptions.at(-1).headerValue('sec-fetch-site'), 'cross-site');
  await page.getByRole('button', { name: /^Pay .+ XPI$/ }).evaluate(element => element.click());
  await button('Cancel').click();
  await heading('Spendable balance');
  assert.equal(broadcasts, 0);
  assert.equal(receipts.length, 0);
  assert.deepEqual(await rpc('getrawmempool'), baseline);

  await button('Send').click();
  await paste(`lotus:${recipient}?amount=2.345678`);
  assert.equal(await page.getByLabel('Recipient address').inputValue(), recipient);
  assert.equal(await page.getByLabel('Amount in XPI').inputValue(), '2.345678');
  await paste(`lotus:${recipient}`);
  assert.equal(await page.getByLabel('Recipient address').inputValue(), recipient);
  assert.equal(await page.getByLabel('Amount in XPI').inputValue(), '');
  assert.equal(await button('Review payment').isEnabled(), false);
  await paste(`lotus:${recipient}?amount=2.345678`);
  await button('Review payment').click();
  await heading('Review payment');
  await button('Cancel').click();

  for (const returnTo of ['javascript:alert(1)', 'https://evil.example/r/abcdef1234567890abcdef1234']) {
    await page.goto(toRequest(recipient, '1.25', returnTo));
    await heading('Payment link unavailable');
    assert.match(await page.getByRole('alert').textContent(), /receipt site.*trusted/);
    assert.equal(await page.getByRole('button', { name: /^Pay .+ XPI$/ }).count(), 0);
  }
  for (const amount of ['-1', 'NaN']) {
    await page.goto(toRequest(recipient, amount));
    await heading('Payment link unavailable');
  }
  await page.goto(toRequest(recipient, '0.000001'));
  await unlock();
  await heading('Checkout payment');
  assert.match(await page.getByRole('alert').textContent(), /below the minimum/);
  assert.equal(broadcasts, 0);

  await openCheckout();
  await Promise.all([
    page.waitForURL(shopReceipt),
    page.getByRole('button', { name: /^Pay .+ XPI$/ }).click(),
  ]);
  await heading('Checkout receipt');
  assert.equal(broadcasts, 1);
  assert.deepEqual(receipts, [undefined]);
  const transactionIds = (await rpc('getrawmempool')).filter(txid => !baseline.includes(txid));
  assert.equal(transactionIds.length, 1);
  const raw = hexToBytes(await rpc('getrawtransaction', [transactionIds[0]]));
  const payment = decodeLotusV2Transaction(LOTUS_V2_REGTEST, raw);
  assert.equal(payment.outputs[0].value, 1_234_567n);
  assert.deepEqual(payment.outputs[0].branches[0], decodeLotusV2Address(LOTUS_V2_REGTEST, recipient).value.root);

  await page.reload();
  await heading('Checkout receipt');
  await page.goto(new URL('/send', vase).href);
  await heading('Payment link unavailable');
  assert.equal(broadcasts, 1);
  await rpc('generatetoaddress', [1, fundingAddress]);

  const beforeFailure = await rpc('getrawmempool');
  await openCheckout('/checkout-unavailable', unavailableReceipt);
  const [failure] = await Promise.all([
    page.waitForResponse(response => response.url() === unavailableReceipt),
    page.getByRole('button', { name: /^Pay .+ XPI$/ }).click(),
  ]);
  assert.equal(failure.status(), 503);
  await heading('Checkout temporarily unavailable');
  assert.equal(broadcasts, 2);
  assert.equal(receipts.at(-1), undefined);
  const afterFailure = (await rpc('getrawmempool')).filter(txid => !beforeFailure.includes(txid));
  assert.equal(afterFailure.length, 1);
  const txid = Buffer.from(afterFailure[0], 'hex').reverse().toString('hex');

  await page.goBack();
  assert.equal(page.url(), new URL(`/live.html#payments=${txid}`, vase).href);
  await page.route('**/node-profile', route => route.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Payment submitted' }).waitFor();
  assert.equal(await page.getByLabel('Submitted transaction ID').inputValue(), txid);
  assert.equal(broadcasts, 2);
  await page.unroute('**/node-profile');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await unlock();
  await heading('Payments');
  await page.getByRole('button', { name: /^Sent 1\.234567 XPI/ }).click();
  await heading('Payment receipt');
  assert.equal(await page.getByLabel('Transaction ID').inputValue(), txid);
  assert.equal(broadcasts, 2);
  assert.deepEqual(browserErrors, []);
  await rpc('generatetoaddress', [1, fundingAddress]);

  // A fresh or interrupted shell install must retain the local receipt after acceptance.
  await openCheckout();
  await page.evaluate(async () => {
    for (const key of await caches.keys()) await caches.delete(key);
  });
  await page.getByRole('button', { name: /^Pay .+ XPI$/ }).click();
  await heading('Payment receipt');
  const manualReturn = page.getByRole('link', { name: 'Open checkout receipt' });
  await manualReturn.waitFor();
  assert.equal(await manualReturn.getAttribute('href'), shopReceipt);
  assert.equal(new URL(page.url()).origin, vase.origin);
  assert.equal(broadcasts, 3);
  await rpc('generatetoaddress', [1, fundingAddress]);
  console.log('Payment intent confirmed on isolated regtest, with exact output and private receipt handoff.');
} finally {
  await browser?.close();
  await new Promise(resolve => checkout.close(resolve));
}
