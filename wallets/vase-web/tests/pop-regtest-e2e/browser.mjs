// E2E B (browser): the built extension in Chromium creates its own vault, is funded on a private
// regtest node, and buys and spends POP v2 tokens through its approval window against the real
// x402-lotus demo-api and against x402-pop-gateway fronting a header-logging upstream.
//
// Per target: navigate to the paid route -> approval window (with a grant) -> the vault pays ->
// tx_not_found until mined -> grant -> the extension reloads the tab with PAYMENT-POP -> page fetches
// spend until pop_exhausted -> the extension buys again silently within the grant -> page fetches
// succeed. Then: the token never reaches another origin (direct fetch, redirect hop) and the
// gateway's upstream never sees PAYMENT-POP.
//
// Run `npm run build` first. See README.md in this directory. Skips cleanly without lotusd or x402-lotus.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BURN_ADDRESS, cleanup, onCleanup, prerequisites, skip, sleep, startDemoApi, startGateway, startLotusRegtest, startOther,
  startUpstream,
} from './lab.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const extensionPath = join(root, 'artifacts/chromium');
const { bins, missing } = prerequisites();
if (!existsSync(join(extensionPath, 'manifest.json'))) missing.push('the built extension (npm run build)');
if (missing.length) skip(missing);
const { chromium } = await import('playwright');

const targets = (process.env.POP_E2E_TARGETS ?? 'demo-api,gateway').split(',');
const evidence = { targets: {} };

let node;
try {
  node = await startLotusRegtest(bins.lotusd);
} catch (error) {
  if (error.chronikMissing) skip([error.message]);
  throw error;
}

let mining = false;
async function miner() {
  for (;;) {
    if (mining) await node.mine(1, BURN_ADDRESS).catch(() => {});
    await sleep(2000);
  }
}

try {
  await node.mine(1, BURN_ADDRESS);
  const other = await startOther();
  const userData = await mkdtemp(join(tmpdir(), 'vase-pop-e2e-chromium-'));
  onCleanup(() => rm(userData, { recursive: true, force: true }));
  const context = await chromium.launchPersistentContext(userData, {
    executablePath: process.env.VASE_CHROMIUM_PATH || undefined, channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  onCleanup(() => context.close());
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 10_000 });
  const extensionOrigin = worker.url().replace(/\/background\.js$/, '');
  await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  // Record the service worker's own purchase requests (statuses and refusal codes).
  await worker.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.e2eFetches = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input);
      const response = await original(input, init);
      if (url.includes('/x402/pop/purchase/')) {
        const required = response.headers.get('payment-required');
        let code = '';
        try { const pr = JSON.parse(atob(required)); code = pr.extensions?.pop?.info?.error || pr.error; } catch { /* none */ }
        const signed = Boolean(new Headers(init.headers).get('payment-signature'));
        globalThis.e2eFetches.push(`${init.method ?? 'GET'} ${new URL(url).pathname}${signed ? ' +SIG' : ''} -> ${response.status}${code ? ` ${code}` : ''}${response.headers.get('retry-after') ? ` retry-after=${response.headers.get('retry-after')}` : ''}`);
      }
      return response;
    };
  });

  // 1. Create, back up and fund the extension's vault through its settings page.
  const settings = await context.newPage();
  await settings.goto(`${extensionOrigin}/pop-settings.html`);
  await settings.getByText('No wallet yet.').waitFor();
  await settings.locator('#create-chronik').fill(node.chronikUrl);
  await settings.locator('#create-password').fill('browser e2e password');
  await settings.getByRole('button', { name: 'Create wallet' }).click();
  await settings.locator('#backup-phrase').filter({ hasText: 'ms10vases' }).waitFor({ timeout: 30_000 });
  const phrase = await settings.locator('#backup-phrase').textContent();
  await settings.locator('#backup-suffix').fill(phrase.slice(-8));
  await settings.getByRole('button', { name: 'I saved it' }).click();
  await settings.locator('#vault-backup').waitFor({ state: 'hidden' });
  const address = await settings.locator('#vault-address').textContent();
  await node.mine(3, address);
  await node.mine(101, BURN_ADDRESS);
  await settings.reload();
  await settings.locator('#vault-balance').filter({ hasText: 'XPI' }).waitFor();
  evidence.vault = { address, fundedBalance: await settings.locator('#vault-balance').textContent() };
  console.log(`vault ${address}: ${evidence.vault.fundedBalance}`);

  let popups = 0;
  context.on('page', p => { p.waitForURL(/pop-approval/, { timeout: 10_000 }).then(() => { popups += 1; }, () => {}); });
  miner();

  for (const name of targets) {
    let server;
    let upstream;
    if (name === 'demo-api') server = await startDemoApi(bins.demoApi, { chronikUrl: node.chronikUrl });
    else if (name === 'gateway') {
      upstream = await startUpstream();
      server = await startGateway(bins.gateway, { chronikUrl: node.chronikUrl, upstream, payTo: BURN_ADDRESS });
    } else throw new Error(`unknown target ${name}`);
    console.log(`\n== ${name} at ${server.origin}`);
    evidence.targets[name] = await runTarget({ name, server, upstream });
  }
  evidence.purchaseRequests = await worker.evaluate(() => globalThis.e2eFetches);
  await settings.reload();
  await settings.locator('#vault-balance').filter({ hasText: 'XPI' }).waitFor();
  evidence.vault.finalBalance = await settings.locator('#vault-balance').textContent();
  console.log('\nEVIDENCE', JSON.stringify(evidence, null, 2));
  console.log('\nE2E B OK');

  async function runTarget({ name, server, upstream }) {
    const { origin, paidPath } = server;
    const page = await context.newPage();
    const navigations = [];
    page.on('response', response => {
      if (response.request().isNavigationRequest() && response.url().startsWith(origin)) {
        navigations.push(`${new URL(response.url()).pathname} -> ${response.status()}${response.headers()['payment-pop-remaining'] ? ` remaining=${response.headers()['payment-pop-remaining']}` : ''}`);
      }
    });
    const popupsBefore = popups;

    // 2. The paid route: the extension asks for approval in its own window.
    const opened = context.waitForEvent('page', { timeout: 15_000 });
    await page.goto(`${origin}${paidPath}`);
    const approval = await opened;
    await approval.waitForURL(/pop-approval/);
    await approval.locator('#review').waitFor();
    const review = await approval.locator('dd').allTextContents();
    assert.deepEqual(review.slice(0, 5), [origin, origin, '0.015 XPI', 'Lotus regtest (lab)', '10 units (this request uses 1), valid 1 h']);
    assert.equal(await approval.locator('#approve').isDisabled(), true, 'controls start inert');
    await approval.waitForTimeout(700);
    await approval.locator('#grant').check();
    await approval.locator('#total').fill('0.03');
    await approval.waitForTimeout(100);
    mining = true;
    await approval.locator('#approve').click().catch(() => {});

    // 3. Paid, mined, granted: the extension reloads the tab once with PAYMENT-POP.
    const granted = await page.waitForResponse(r => r.url() === `${origin}${paidPath}` && r.request().isNavigationRequest() && r.status() === 200, { timeout: 120_000 });
    assert.equal(granted.headers()['payment-pop-remaining'], '9');
    await page.waitForLoadState('load');
    await sleep(1000);

    // 4. Page fetches carry the token until it is exhausted.
    const spend = () => page.evaluate(async path => {
      const response = await fetch(path);
      const required = response.headers.get('payment-required');
      let code = '';
      try { const pr = JSON.parse(atob(required)); code = pr.extensions?.pop?.info?.error || pr.error; } catch { /* none */ }
      return { status: response.status, remaining: response.headers.get('payment-pop-remaining'), code };
    }, paidPath);
    const fetches = [];
    for (let i = 0; i < 12; i += 1) {
      const result = await spend();
      fetches.push(result);
      if (result.status !== 200) break;
    }
    assert.deepEqual(fetches.map(f => f.remaining ?? f.code), ['8', '7', '6', '5', '4', '3', '2', '1', '0', 'pop_exhausted']);

    // 5. The extension saw pop_exhausted and buys again inside the grant, with no approval window.
    let rebuy;
    const polls = [];
    for (let i = 0; i < 60; i += 1) {
      await sleep(2000);
      rebuy = await spend();
      polls.push(rebuy.status === 200 ? `200 remaining=${rebuy.remaining}` : `${rebuy.status} ${rebuy.code}`);
      if (rebuy.status === 200) break;
    }
    mining = false;
    assert.equal(rebuy.status, 200, 'bought again within the grant');
    assert.equal(rebuy.remaining, '9');
    assert.equal(popups - popupsBefore, 1, 'only the first purchase opened the approval window');

    // 6. The token never reaches another origin: not on a direct fetch, not on a redirect hop.
    const otherBefore = other.seen.length;
    await page.evaluate(async url => { await fetch(url, { headers: { 'x-e2e': 'direct' } }); }, `${other.origin}/direct`);
    if (upstream) {
      // A free gateway route that redirects to the other origin: the first hop goes to the aud.
      await page.evaluate(async url => { await fetch(url).catch(() => {}); }, `/redirect?to=${encodeURIComponent(`${other.origin}/after-redirect`)}`);
    }
    const otherHits = other.seen.slice(otherBefore);
    assert.ok(otherHits.length >= (upstream ? 2 : 1), 'the other origin was reached');
    assert.ok(otherHits.every(r => !r.headers['payment-pop']), 'no PAYMENT-POP at another origin');

    const purchases = (await worker.evaluate(() => chrome.storage.local.get('pop.purchases')))['pop.purchases']
      .filter(record => record.aud === origin)
      .map(record => ({ state: record.state, txid: record.txid, amountAtoms: record.amountAtoms, attempts: record.attempts, error: record.error ?? '', jti: record.jti, hasClaimSecret: Boolean(record.claimSecret) }));
    assert.equal(purchases.length, 2);
    assert.ok(purchases.every(p => p.state === 'granted' && !p.hasClaimSecret), 'both granted, secrets dropped');
    const outputs = {};
    for (const p of purchases) outputs[p.txid] = await node.outputs(p.txid);

    const result = { origin, review, navigations, fetches: fetches.map(f => `${f.status}${f.remaining ? ` remaining=${f.remaining}` : ` ${f.code}`}`), rebuyPolls: polls, purchases, outputs, otherOriginRequests: otherHits.map(r => `${r.method} ${r.path} payment-pop=${r.headers['payment-pop'] ? 'PRESENT' : 'absent'}`) };
    if (upstream) {
      const leaked = upstream.seen.filter(r => r.headers['payment-pop'] || r.headers['payment-signature'] || r.headers['x-payment']);
      assert.equal(leaked.length, 0, 'the upstream never sees PAYMENT-POP');
      const redirect = upstream.seen.find(r => r.path === '/redirect');
      assert.ok(redirect, 'the redirect went through the gateway');
      result.upstream = {
        requests: upstream.seen.length, withPaymentPop: leaked.length,
        burnsForwarded: upstream.seen.filter(r => r.headers['x-pop-jti']).map(r => r.headers['x-pop-remaining']),
      };
      // A page on another loopback port is the same site (127.0.0.1) to the DNR topDomains/
      // initiatorDomains conditions. The extension binds tokens to the tab that bought them, so its
      // no-cors request to the aud must not carry the token (nothing burned upstream).
      const probe = await context.newPage();
      await probe.goto(`${other.origin}/page`);
      const before = upstream.seen.filter(r => r.headers['x-pop-jti']).length;
      await probe.evaluate(async url => { await fetch(url, { mode: 'no-cors' }).catch(() => {}); }, `${origin}${paidPath}`);
      await sleep(500);
      result.sameSiteOtherPortBurned = upstream.seen.filter(r => r.headers['x-pop-jti']).length > before;
      await probe.close();
      assert.equal(result.sameSiteOtherPortBurned, false, 'a same-site page on another port must not spend the token (tab binding)');
    }
    console.log(`  approval: ${review.join(' | ')}`);
    console.log(`  navigations: ${navigations.join(', ')}`);
    console.log(`  page fetches: ${result.fetches.join(', ')}`);
    console.log(`  silent re-buy polls: ${polls.join(', ')}`);
    for (const p of purchases) console.log(`  purchase ${p.txid} ${p.state} after ${p.attempts} retries, jti ${p.jti}`);
    if (result.upstream) console.log(`  upstream: ${JSON.stringify(result.upstream)}; same-site other-port no-cors burned: ${result.sameSiteOtherPortBurned}`);
    await page.close();
    return result;
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  mining = false;
  await cleanup();
  process.exit(process.exitCode ?? 0);
}
