import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { checkConnectIdentity, configuredRegtestCapture, liveConnectOrigin, liveConnectUrl, regtestProfile } from '../src/connect-check.js';
import { fixtureIdentity } from './connect-fixture.js';

const alternateHost = liveConnectOrigin.replace('127.0.0.1', 'localhost');
const fixtureGateway = process.argv.includes('--fixture-gateway');
const capture = configuredRegtestCapture(process.env);
const profile = capture?.profile ?? regtestProfile;
const output = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');
const node = fixtureGateway ? fixtureIdentity(capture)
  : await fetch(`${liveConnectOrigin}/node-profile`).then(async response => {
    assert(response.ok, 'The reconciled gateway must be running on its owned origin');
    return response.json();
  });
assert.equal(checkConnectIdentity(node, capture).code, 'NATIVE_INTENT_UNAVAILABLE');
const wrongProfile = capture ? fixtureIdentity() : structuredClone(node);
if (!capture) wrongProfile.explorer.binding.genesis = regtestProfile.genesis_rpc_hex;
assert.equal(checkConnectIdentity(wrongProfile, capture).code, 'CHAIN_IDENTITY_MISMATCH');

const data = await mkdtemp(resolve('artifacts', 'vase-live-connect-'));
const extension = resolve('artifacts/chromium');
let context;
try {
  context = await chromium.launchPersistentContext(data, {
    executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  let presentedIdentity;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === liveConnectOrigin && url.pathname === '/node-profile' && (fixtureGateway || presentedIdentity !== undefined)) {
      return route.fulfill({ json: presentedIdentity === undefined ? node : presentedIdentity });
    }
    if (!fixtureGateway) return route.continue();
    if (url.origin === alternateHost && url.pathname === '/connect.html') {
      return route.fulfill({ status: 403, body: 'Forbidden' });
    }
    const asset = /^\/assets\/[A-Za-z0-9_.-]+\.(?:js|css|otf)$/.test(url.pathname);
    if (url.origin !== liveConnectOrigin || !(asset || url.pathname === '/connect.html')) return route.abort();
    const path = resolve(output, url.pathname.slice(1));
    return route.fulfill({ path, body: await readFile(path) });
  });
  const page = context.pages()[0];
  const paths = [];
  // Record all requests initiated in the actual browser, including the isolated content script.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', ({ request }) => paths.push(new URL(request.url).pathname));
  await page.goto(liveConnectUrl);
  const idle = await cdp.send('Runtime.evaluate', {
    expression: `new Promise((resolve) => {
      if (navigator.userActivation.isActive) return resolve('unexpected activation');
      document.querySelector('#connect').click();
      setTimeout(() => resolve(document.querySelector('#connect-status').textContent), 300);
    })`,
    awaitPromise: true,
    userGesture: false,
  });
  assert.equal(idle.result.value, '');
  assert.ok(!paths.includes('/node-profile'));

  const button = page.getByRole('button', { name: 'Check wallet connection' });
  const diagnostic = (code) => page.getByText(`Local diagnostic · ${code}`, { exact: true });
  await button.click();
  await diagnostic('NATIVE_INTENT_UNAVAILABLE').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#connect-identities').isVisible(), false);
  assert.ok(paths.includes('/node-profile'));
  assert.ok(!paths.includes('/api/v1/chronik/broadcast-tx'));
  assert.equal(context.pages().length, 1, 'Rejected connection never opens wallet or approval UI');

  presentedIdentity = wrongProfile;
  await button.click();
  await diagnostic('CHAIN_IDENTITY_MISMATCH').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#connect-candidate').textContent(), profile.genesis_chronik_hex);

  if (capture) {
    const checkpoint = { height: 1, hash: 'ab'.repeat(31) + '91' };
    presentedIdentity = fixtureIdentity({ ...capture, checkpoint });
    await button.click();
    await diagnostic('CHAIN_IDENTITY_MISMATCH').waitFor({ timeout: 10_000 });
    assert.equal(await page.locator('#connect-candidate').textContent(), profile.genesis_chronik_hex);
    assert.equal(await page.locator('#connect-observed').textContent(), profile.genesis_chronik_hex);
  }

  presentedIdentity = null;
  await button.click();
  await diagnostic('CHECKPOINT_UNAVAILABLE').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#connect-identities').isVisible(), false);

  const alternate = await page.goto(alternateHost + '/connect.html');
  assert.equal(alternate.status(), 403);
  assert.equal(context.pages().length, 1);
  assert.ok(!paths.includes('/api/v1/chronik/broadcast-tx'));
  console.log(`Chromium verified the ${capture ? 'captured ' : ''}${fixtureGateway ? 'synthetic' : 'real'} gateway, identity mismatch, unavailable status, and the click and loopback origin checks.`);
} finally {
  await context?.close();
  await rm(data, { recursive: true, force: true });
}
