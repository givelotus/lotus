// Extension-level x402 / POP v2 test. Loads the built unpacked extension in Chromium and runs
// it against a loopback mock of a POP v2 issuer, verifier and the x402-lotus demo wallet.
// Run `npm run build` first. Set VASE_CHROMIUM_PATH to use an existing Chromium.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { b64json, lotusAccept, makeGrant, makeQuote, popOffer, popPurchase, purchaseAccept, purchaseQuote } from './pop-fixture.js';

const UNITS = 3;
const seen = [];
const paidQuotes = new Map();
const tokens = new Map();
const purchases = [];
const records = new Map();

function listen(handler) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => handler(request, response, body));
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)));
}

const html = (response, status, text, headers = {}) => {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', ...headers });
  response.end(`<!doctype html><title>${text}</title><h1>${text}</h1>`);
};
const json = (response, status, value, headers = {}) => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store', ...headers });
  response.end(JSON.stringify(value));
};

const main = await listen((request, response, body) => {
  const origin = `http://${request.headers.host}`;
  const path = new URL(request.url, origin).pathname;
  seen.push({ method: request.method, path, pop: request.headers['payment-pop'], signature: request.headers['payment-signature'] });
  const challenge = (resource, error = '', pop = true) => {
    const quote = makeQuote({ res: `${request.method} ${resource}` });
    const required = {
      x402Version: 2, error: 'payment_required', accepts: [lotusAccept({ quote })],
      ...(pop ? { extensions: popOffer({ audience: origin, purchaseUrl: `${origin}/x402/pop/purchase/p10`, units: String(UNITS), error }) } : {}),
    };
    return { 'payment-required': b64json(required) };
  };
  const burn = () => {
    const token = request.headers['payment-pop'];
    if (!token) return { ok: false, error: '' };
    if (!tokens.has(token)) return { ok: false, error: 'pop_invalid' };
    const remaining = tokens.get(token);
    if (remaining < 1) return { ok: false, error: 'pop_exhausted' };
    tokens.set(token, remaining - 1);
    return { ok: true, remaining: remaining - 1 };
  };

  if (path === '/page') return html(response, 200, 'Fortune page');
  if (path === '/paid' || path === '/api/fortune') {
    const result = burn();
    if (!result.ok) {
      return path === '/paid' ? html(response, 402, 'Payment required', challenge(path, result.error))
        : json(response, 402, { error: 'payment_required' }, challenge(path, result.error));
    }
    const headers = { 'payment-pop-remaining': String(result.remaining) };
    return path === '/paid' ? html(response, 200, 'Paid page', headers) : json(response, 200, { fortune: 'paid' }, headers);
  }
  if (path === '/report') {
    const header = request.headers['payment-signature'];
    if (header) {
      const payload = JSON.parse(Buffer.from(header, 'base64'));
      if (paidQuotes.get(payload.payload.quote) === payload.payload.txid) return html(response, 200, 'Paid report');
    }
    return html(response, 402, 'Report payment required', challenge(path, '', false));
  }
  if (path === '/demo/wallet/pay' && request.method === 'POST') {
    const { quote } = JSON.parse(body);
    const txid = randomBytes(32).toString('hex');
    paidQuotes.set(quote, txid);
    return json(response, 200, { txid, vout: 0, amountAtoms: '1500', mode: 'valid' });
  }
  if (path === '/x402/pop/purchase/p10' && request.method === 'POST') {
    const purchase = () => {
      const quote = purchaseQuote({ res: `POST ${path}`, amt: '1500', units: String(UNITS) });
      return { 'payment-required': b64json({ x402Version: 2, error: 'payment_required', accepts: [purchaseAccept({ quote, amount: '1500' })], extensions: popPurchase({ aud: origin, units: String(UNITS) }) }) };
    };
    const header = request.headers['payment-signature'];
    if (!header) return json(response, 402, { error: 'payment_required' }, purchase());
    const payload = JSON.parse(Buffer.from(header, 'base64'));
    const info = payload.extensions?.pop?.info ?? {};
    purchases.push(info);
    if (!info.claimHash || paidQuotes.get(payload.payload.quote) !== payload.payload.txid) {
      return json(response, 402, { error: 'purchase_unverified' }, purchase());
    }
    const prior = records.get(payload.payload.txid);
    if (prior) {
      const secret = info.claimSecret && createHash('sha256').update(Buffer.from(info.claimSecret, 'base64')).digest('base64');
      return secret === prior.claimHash ? json(response, 200, prior.grant) : json(response, 402, { error: 'payment_already_used' }, purchase());
    }
    const grant = makeGrant({ aud: origin, units: UNITS });
    tokens.set(grant.token, UNITS);
    records.set(payload.payload.txid, { claimHash: info.claimHash, grant });
    return json(response, 200, grant, { 'payment-response': b64json({ success: true, transaction: payload.payload.txid, vout: 0, extensions: { pop: grant } }) });
  }
  response.writeHead(404).end();
});
const other = await listen((request, response) => {
  seen.push({ other: true, path: request.url, pop: request.headers['payment-pop'] });
  response.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/plain' }).end('ok');
});
const origin = `http://127.0.0.1:${main.address().port}`;
const otherOrigin = `http://127.0.0.1:${other.address().port}`;

const extensionPath = resolve('artifacts/chromium');
const userData = await mkdtemp(resolve(tmpdir(), 'vase-pop-'));
let context;
try {
  context = await chromium.launchPersistentContext(userData, {
    executablePath: process.env.VASE_CHROMIUM_PATH || undefined, channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 5_000 });
  const extensionOrigin = worker.url().replace(/\/background\.js$/, '');
  const page = context.pages()[0];
  // Wait until the service worker has run its top level and registered its listeners.
  await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  if (process.env.POP_DEBUG) {
    await worker.evaluate(() => {
      const warn = console.warn;
      globalThis.vaseWarnings = [];
      console.warn = (...args) => { globalThis.vaseWarnings.push(args.join(' ')); warn(...args); };
    });
    setInterval(async () => console.log('[sw]', JSON.stringify(await worker.evaluate(() => globalThis.vaseWarnings)
      .catch(error => error.message))), 3000).unref();
  }
  // The popup target appears before it navigates to the approval page.
  const approvalWindow = async () => {
    const popup = await context.waitForEvent('page', { timeout: 10_000 });
    await popup.waitForFunction(prefix => location.href.startsWith(prefix), `${extensionOrigin}/pop-approval.html`, { polling: 100, timeout: 5_000 });
    return popup;
  };

  // 1. Without a vault the Vase payer cannot sign: the approval explains it and cannot approve.
  let opened = approvalWindow();
  await page.goto(`${origin}/paid`);
  let approval = await opened;
  await approval.locator('#review').waitFor();
  assert.deepEqual(await approval.locator('dd').allTextContents(), [
    origin, origin, '0.0015 XPI', 'Lotus regtest (lab)', '3 units (this request uses 1), valid 1 h', 'Vase wallet',
  ]);
  assert.match(await approval.locator('#payer-reason').textContent(), /Create a Vase vault/);
  await approval.waitForTimeout(700);
  assert.equal(await approval.locator('#approve').isDisabled(), true);
  await approval.locator('#decline').click().catch(() => {});
  await page.waitForTimeout(300);
  assert.equal(purchases.length, 0);
  assert.equal(paidQuotes.size, 0);

  // 2. Opt in to the loopback demo wallet from the settings view.
  const settings = await context.newPage();
  await settings.goto(`${extensionOrigin}/pop-settings.html`);
  await settings.locator('#demo-payer').check();
  await settings.getByText('No grants.').waitFor();

  // 3. Buy a token after approval with a grant; the extension reloads once with PAYMENT-POP.
  opened = approvalWindow();
  await page.goto(`${origin}/paid`);
  approval = await opened;
  await approval.locator('#review').waitFor();
  assert.equal(await approval.locator('#decline').isDisabled(), true, 'controls start inert');
  await approval.waitForTimeout(600);
  await approval.locator('#grant').check();
  await approval.locator('#total').fill('0.003');
  // Regaining focus makes the controls inert again.
  await approval.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await approval.locator('#decline').isDisabled(), true);
  await approval.waitForTimeout(600);
  await approval.locator('#approve').click().catch(() => {});
  await page.getByRole('heading', { name: 'Paid page' }).waitFor({ timeout: 10_000 });
  assert.equal(purchases.length, 1);
  assert.equal(typeof purchases[0].claimHash, 'string');
  assert.equal(purchases[0].claimSecret, undefined, 'first presentation carries only claimHash');
  const paidLoads = seen.filter(entry => entry.path === '/paid');
  assert.ok(paidLoads.at(-1).pop?.startsWith('pop.'), 'the reload carried the token');
  assert.ok(paidLoads.slice(0, -1).every(entry => !entry.pop), 'only the extension reload carried it');

  // 4. Page fetches to the audience get the token; other origins never do.
  await page.goto(`${origin}/page`);
  assert.equal(seen.at(-1).pop, undefined, 'a user navigation carries no token');
  const fetched = await page.evaluate(async other => {
    const own = await fetch('/api/fortune').then(r => r.status);
    await fetch(`${other}/echo`, { headers: {} });
    return own;
  }, otherOrigin);
  assert.equal(fetched, 200);
  assert.ok(seen.findLast(entry => entry.path === '/api/fortune').pop?.startsWith('pop.'));
  assert.equal(seen.findLast(entry => entry.other).pop, undefined);

  // 5. Exhaustion: the grant covers one more purchase, bought silently with no approval window.
  let popups = 0;
  const countPopups = p => { if (p.url().includes('pop-approval')) popups += 1; };
  context.on('page', countPopups);
  // Three units: the reloaded page, the fetch above and this one; the next fetch is refused.
  assert.equal(await page.evaluate(async () => (await fetch('/api/fortune')).status), 200);
  assert.equal(await page.evaluate(async () => (await fetch('/api/fortune')).status), 402);
  for (let i = 0; i < 50 && purchases.length < 2; i += 1) await page.waitForTimeout(100);
  assert.equal(purchases.length, 2, 'bought again within the grant');
  assert.equal(await page.evaluate(async () => (await fetch('/api/fortune')).status), 200);
  assert.equal(popups, 0, 'no approval inside the grant');

  // 6. Plain x402 (no POP offer): one approved payment replayed as the tab's own reload.
  opened = approvalWindow();
  await page.goto(`${origin}/report`);
  approval = await opened;
  await approval.locator('#review').waitFor();
  assert.equal(await approval.locator('#grant-section').isHidden(), true, 'no grant for per-request payments');
  await approval.waitForTimeout(600);
  await approval.locator('#approve').click().catch(() => {});
  await page.getByRole('heading', { name: 'Paid report' }).waitFor({ timeout: 10_000 });
  context.off('page', countPopups);

  // 7. The settings view lists the grant and can revoke it.
  await settings.reload();
  await settings.getByRole('button', { name: `Revoke ${origin} ${origin}` }).click();
  await settings.getByText('No grants.').waitFor();

  // 8. A page on another loopback port is the same DNR "site" (127.0.0.1) but another origin: its
  //    request to the audience carries no token and spends nothing; it may only ask for its own purchase.
  const before = tokens.size;
  const remainingBefore = [...tokens.values()];
  const probe = await context.newPage();
  await probe.goto(`${otherOrigin}/page`);
  opened = approvalWindow();
  await probe.evaluate(async url => { await fetch(url, { mode: 'no-cors' }).catch(() => {}); }, `${origin}/api/fortune`);
  assert.equal(seen.findLast(entry => entry.path === '/api/fortune').pop, undefined, 'no PAYMENT-POP from an other-port tab');
  assert.deepEqual([...tokens.values()], remainingBefore, 'no units spent');
  approval = await opened;
  await approval.locator('#review').waitFor();
  assert.equal((await approval.locator('dd').allTextContents())[0], otherOrigin, 'a purchase for the other page is its own, approved separately');
  await approval.waitForTimeout(700);
  await approval.locator('#decline').click().catch(() => {});
  await probe.waitForTimeout(300);
  assert.equal(tokens.size, before);
  await probe.close();
  // The same-origin tab still attaches its token.
  assert.equal(await page.evaluate(async () => (await fetch('/api/fortune')).status), 200);
  assert.ok(seen.findLast(entry => entry.path === '/api/fortune').pop?.startsWith('pop.'));

  const rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  assert.equal(rules[0].priority, 1);
  assert.equal(rules[0].action.requestHeaders[0].operation, 'remove');
  assert.ok(rules.every(rule => !rule.condition.topDomains), 'attach rules are tab-bound');
  assert.ok(rules.filter(rule => rule.priority === 100).every(rule => Array.isArray(rule.condition.tabIds)));
  console.log(`Chromium verified POP v2 approval, inert controls, purchase with claimHash, one-shot reload, `
    + 'aud-only, tab-bound attachment (no token from an other-port tab), silent re-buy within a grant, '
    + 'per-request x402 via approval, and grant revocation.');
} finally {
  await context?.close();
  await rm(userData, { recursive: true, force: true });
  main.close();
  other.close();
}
