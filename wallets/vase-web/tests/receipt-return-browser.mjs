import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { chromium, webkit } from 'playwright';
import { fixtureIdentity } from './connect-fixture.js';

const engine = process.env.VASE_TEST_BROWSER ?? 'chromium';
const browserType = { chromium, webkit }[engine];
assert.ok(browserType, 'Choose chromium or webkit.');
const width = Number(process.env.VASE_TEST_WIDTH ?? 1440);
const viewport = { width, height: width < 832 ? 640 : 900 };
const origin = 'http://127.0.0.1:' + (process.env.VITE_VASE_LIVE_PORT ?? 4181);
const bundle = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');
const forward = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
const backward = engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab';

const identity = fixtureIdentity();
const checkpointId = Buffer.from(identity.checkpoint.hash, 'hex').reverse().toString('hex');
const tip = identity.explorer.indexed_anchor.block_id;
const observation = {
  api_version: '1',
  snapshot_token: 'receipt-return-fixture',
  snapshot: { ...identity.explorer.binding, tip, height: '2', service_epoch: 'fixture', generation: '1' },
  coverage: { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '2' },
};
const payments = [
  { txid: 'ef'.repeat(32), value: '8000000', index: '1', name: /Received 8\.00 XPI Mined/ },
  { txid: 'ab'.repeat(32), value: '500000', index: '2', name: /Received 0\.50 XPI Mined/ },
];
const [a, b] = payments;
const hidden = new Set();
let fundedRoot;
const api = '/chronik/v2/explorer/v1';
const mime = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.otf': 'font/otf',
  '.webmanifest': 'application/manifest+json',
};
const unexpected = [];
const respond = (route, data) => route.fulfill({ json: { ...observation, data } });

async function routeFixture(route) {
  const request = route.request();
  const method = request.method();
  const url = new URL(request.url());
  const path = url.pathname;
  if (url.origin === origin) {
    if (method === 'GET' && path === '/node-profile') return route.fulfill({ json: identity });
    if (method === 'GET' && path === api + '/blocks/by-height/1') {
      return respond(route, { height: '1', block_id: checkpointId, status: 'confirmed' });
    }
    const payment = payments.find(({ txid }) => path === api + '/transactions/by-id/' + txid);
    if (method === 'GET' && payment) return respond(route, {
      txid: payment.txid, status: 'confirmed', location: { block_id: tip, height: '2', tx_index: payment.index },
    });
    if (method === 'POST' && [api + '/branches/outputs', api + '/branches/utxos'].includes(path)) {
      const root = request.postDataJSON()?.any_branch?.[0];
      assert.match(root, /^[0-9a-f]{64}$/);
      fundedRoot ??= root;
      const items = root !== fundedRoot ? [] : payments.filter(({ txid }) => !hidden.has(txid)).map(({ txid, value, index }) => ({
        record: {
          txid, value, out_idx: '0', flags: '0', has_token: false, has_state: false, is_burn: false, spend: null,
          token_id: '00'.repeat(32), branches: [root], paths: [['0']], creation: { height: '2', tx_index: index },
        },
      }));
      return respond(route, { items, next_cursor: null, exhausted: true });
    }
    if (method === 'GET' && path === '/icon-192.png') {
      return route.fulfill({ contentType: 'image/png', body: await readFile(resolve(bundle, 'icon-192.png')) });
    }
    const file = path === '/' ? '/live.html' : path;
    if (method === 'GET' && /^\/(?:assets\/)?[\w.-]+$/.test(file) && mime[extname(file)]) {
      return route.fulfill({ contentType: mime[extname(file)], body: await readFile(resolve(bundle, file.slice(1))) });
    }
  }
  unexpected.push(method + ' ' + url.origin + path);
  return route.abort('blockedbyclient');
}

const browser = await browserType.launch();
try {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await context.addInitScript(() => {
    window.receiptClipboard = [];
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: text => new Promise((resolve, reject) => {
        window.receiptClipboard.push({ text, resolve, reject });
      }),
    } });
  });
  await context.route('**/*', routeFixture);
  const page = await context.newPage();
  const button = name => page.getByRole('button', { name, exact: true });
  const heading = name => page.getByRole('heading', { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const row = ({ name }) => page.getByRole('button', { name });
  const focused = locator => locator.evaluate(el => document.activeElement === el);
  const search = field('Find by transaction ID');
  async function visit(locator, key = forward) {
    await locator.waitFor({ timeout: 8000 });
    for (let step = 0; step < 16 && !(await focused(locator)); step++) await page.keyboard.press(key);
    assert.ok(await focused(locator), 'Unable to reach ' + locator.toString() + ' using ' + key);
  }
  async function press(locator, key) {
    await locator.and(page.locator(':enabled')).waitFor({ timeout: 8000 });
    await visit(locator, key);
    await page.keyboard.press('Enter');
  }
  async function view(payment) {
    await press(row(payment));
    await heading('Chronik receipt').waitFor();
    assert.equal(await field('Transaction ID').inputValue(), payment.txid);
    await page.getByText('Mined', { exact: true }).waitFor();
  }
  async function back(name) {
    await press(button(name));
  }

  // The hash handoff uses full Payments and its existing transaction filter.
  await page.goto(origin + '/#payments=' + a.txid);
  for (const name of ['Wallet password', 'Confirm password']) {
    await visit(field(name));
    await page.keyboard.type('Disposable receipt test password');
  }
  await press(button('Create wallet'));
  await view(a);
  const copyId = button('Copy transaction ID');
  const copyLink = button('Copy explorer link');
  const receiptStatus = page.locator('.wallet .inline-status');
  const clipboardTexts = () => page.evaluate(() => window.receiptClipboard.map(({ text }) => text));
  const settleCopy = (index, method) => page.evaluate(({ index, method }) => {
    window.receiptClipboard[index][method]();
  }, { index, method });

  await press(copyId);
  await copyId.evaluate(control => control.click());
  await copyLink.evaluate(control => control.click());
  assert.deepEqual(await clipboardTexts(), [a.txid], 'Only one receipt copy may start before the first settles');
  assert.ok(await focused(copyId));
  await settleCopy(0, 'reject');
  await receiptStatus.getByText('Transaction ID selected. Copy it to share.').waitFor();
  const receiptId = field('Transaction ID');
  assert.ok(await focused(receiptId));
  assert.deepEqual(await receiptId.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, 64]);
  await press(copyId);
  await settleCopy(1, 'resolve');
  await receiptStatus.getByText('Transaction ID copied.').waitFor();

  const explorerHref = await page.getByRole('link', { name: 'Open in private explorer' }).getAttribute('href');
  await press(copyLink);
  await back('Back to payments');
  await view(a);
  await copyId.evaluate(control => control.click());
  assert.deepEqual(await clipboardTexts(), [a.txid, a.txid, explorerHref], 'Leaving a receipt must not release the pending write');
  await settleCopy(2, 'resolve');
  await copyId.and(page.locator('[aria-disabled="false"]')).waitFor();
  assert.equal(await receiptStatus.textContent(), '', 'An old write must not report after reopening its receipt');
  await press(copyLink);
  await settleCopy(3, 'reject');
  await receiptStatus.getByText('Open the explorer and copy the link from the address bar.').waitFor();
  assert.deepEqual(await clipboardTexts(), [a.txid, a.txid, explorerHref, explorerHref]);

  await press(copyId);
  await back('Back to payments');
  await press(button('Back to balance'), backward);
  await press(button('Settings'));
  await press(button('Lock wallet'));
  await visit(field('Wallet password'));
  await page.keyboard.type('Disposable receipt test password');
  await press(button('Unlock wallet'));
  await view(a);
  await copyLink.evaluate(control => control.click());
  assert.deepEqual(await clipboardTexts(), [a.txid, a.txid, explorerHref, explorerHref, a.txid],
    'Locking and unlocking must not release the pending write');
  await settleCopy(4, 'resolve');
  await copyLink.and(page.locator('[aria-disabled="false"]')).waitFor();
  assert.equal(await receiptStatus.textContent(), '', 'An old write must not report after unlocking');
  await press(copyLink);
  assert.equal((await clipboardTexts()).at(-1), explorerHref);
  await settleCopy(5, 'resolve');
  await receiptStatus.getByText('Explorer link copied.').waitFor();

  await back('Back to payments');
  await heading('Payments').waitFor();
  const historyReturn = { filterRetained: (await search.inputValue()) === a.txid, rowFocused: await focused(row(a)) };

  await press(button('Back to balance'), backward);
  await heading('Spendable balance').waitFor();
  assert.ok(await focused(heading('Spendable balance')));
  await view(b);
  const recentBack = button('Back to recent payments');
  const recentLabel = await recentBack.isVisible();
  await back(recentLabel ? 'Back to recent payments' : 'Back to payments');
  const recent = heading('Recent payments');
  await recent.or(heading('Payments')).waitFor();
  const recentReturn = {
    correctLabel: recentLabel,
    returnedToRecent: await recent.isVisible(),
    rowFocused: await row(b).isVisible() && await focused(row(b)),
  };
  console.log(JSON.stringify({ engine, browser: browser.version(), viewport, historyReturn, recentReturn }));
  assert.deepEqual({ historyReturn, recentReturn }, {
    historyReturn: { filterRetained: true, rowFocused: true },
    recentReturn: { correctLabel: true, returnedToRecent: true, rowFocused: true },
  });
  assert.ok(await row(b).evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.matches(':focus-visible') && box.top >= 0 && box.bottom <= innerHeight &&
      document.documentElement.scrollWidth <= innerWidth;
  }));

  // A refreshed receipt can outlive the row that opened it.
  await view(b);
  hidden.add(b.txid);
  await press(button('Refresh receipt'));
  await back('Back to recent payments');
  await recent.waitFor();
  assert.ok(await focused(recent));
  assert.equal(await row(b).count(), 0);
  await press(button('Payments'));
  assert.equal(await search.inputValue(), a.txid);
  await view(a);
  hidden.add(a.txid);
  await press(button('Refresh receipt'));
  await back('Back to payments');
  await heading('Payments').waitFor();
  assert.ok(await focused(heading('Payments')));
  assert.equal(await search.inputValue(), a.txid);
  assert.equal(await row(a).count(), 0);
  assert.deepEqual(unexpected, []);
  console.log('Missing rows focused the destination headings. The exact Payments filter survived.');
} finally {
  await browser.close();
}
