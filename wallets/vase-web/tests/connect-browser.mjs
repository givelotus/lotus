import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { checkConnectIdentity, liveConnectOrigin, liveConnectUrl, regtestProfile } from '../src/connect-check.js';
import { caip2, chainId, merchantUrl, origin, protocol } from '../src/protocol.js';
import { fixtureIdentity } from './connect-fixture.js';

const alternateHost = liveConnectOrigin.replace('127.0.0.1', 'localhost');
const fixtureGateway = process.argv.includes('--fixture-gateway');
const rejectedMixedCaip2 = 'bip122:b585aa892e1c53863bcb5810074a187f';
const node = fixtureGateway ? fixtureIdentity()
  : await fetch(`${liveConnectOrigin}/node-profile`).then(async response => {
    assert(response.ok, 'The reconciled gateway must be running on its owned origin');
    return response.json();
  });
assert.equal(checkConnectIdentity(node).code, 'NATIVE_INTENT_UNAVAILABLE');
const wrongProfile = structuredClone(node);
wrongProfile.explorer.binding.genesis = regtestProfile.genesis_rpc_hex;
assert.equal(checkConnectIdentity(wrongProfile).code, 'CHAIN_IDENTITY_MISMATCH');

const data = await mkdtemp(resolve('artifacts', 'vase-live-connect-'));
const extension = resolve('artifacts/chromium');
let context;
try {
  context = await chromium.launchPersistentContext(data, {
    executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
  });
  let presentedIdentity = node;
  let overrideIdentity = false;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === liveConnectOrigin && url.pathname === '/node-profile' && (fixtureGateway || overrideIdentity)) {
      return route.fulfill({ json: presentedIdentity });
    }
    if (!fixtureGateway) return route.continue();
    if (url.origin === alternateHost && url.pathname === '/connect.html') {
      return route.fulfill({ status: 403, body: 'Forbidden' });
    }
    const live = url.origin === liveConnectOrigin;
    const fixture = url.origin === origin;
    const asset = /^\/assets\/[A-Za-z0-9_.-]+\.(?:js|css|otf)$/.test(url.pathname);
    if (!(live && (asset || url.pathname === '/connect.html'))
        && !(fixture && (asset || url.pathname === '/merchant.html'))) return route.abort();
    const path = resolve(live ? 'dist-live' : 'dist', url.pathname.slice(1));
    return route.fulfill({ path, body: await readFile(path) });
  });
  const page = context.pages()[0];
  const paths = [];
  // Record all requests initiated in the actual browser, including the isolated content script.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', ({ request }) => paths.push(new URL(request.url).pathname));
  await page.goto(liveConnectUrl);
  const handshake = { protocol, type: 'handshake-init', requestedChains: [caip2] };
  const idle = await cdp.send('Runtime.evaluate', {
    expression: `new Promise((resolve) => {
      if (navigator.userActivation.isActive) return resolve('unexpected activation');
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve('unexpected response');
      window.postMessage(${JSON.stringify(handshake)}, location.origin, [channel.port2]);
      setTimeout(() => { channel.port1.close(); resolve('silent'); }, 300);
    })`,
    awaitPromise: true,
    userGesture: false,
  });
  assert.equal(idle.result.value, 'silent');
  assert.ok(!paths.includes('/node-profile'));

  await page.getByRole('button', { name: 'Check wallet connection' }).click();
  await page.getByText('Local diagnostic · NATIVE_INTENT_UNAVAILABLE', { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#connect-identities').isVisible(), false);
  assert.ok(paths.includes('/node-profile'));
  assert.ok(!paths.includes('/api/v1/chronik/broadcast-tx'));
  assert.equal(context.pages().length, 1, 'Rejected connection never opens wallet or approval UI');

  async function launchProbe(url, requestedChains = [caip2]) {
    await page.goto(url);
    await page.evaluate(({ protocol, requestedChains, genesis, signingChainId }) => {
      const button = document.createElement('button');
      button.textContent = 'Native intent probe';
      document.body.append(button);
      button.addEventListener('click', () => {
        const channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => {
          const prior = JSON.parse(document.body.dataset.responses ?? '[]');
          document.body.dataset.responses = JSON.stringify([...prior, data]);
        };
        window.postMessage({
          protocol, type: 'handshake-init', requestedChains,
          origin: location.origin, identity: { genesis, signingChainId, checkpoint: { height: 1, hash: genesis } },
        }, location.origin, [channel.port2]);
        channel.port1.postMessage({
          protocol, id: 'unapproved', method: 'wallet_fulfillIntent', caip2: requestedChains[0],
          broadcast: true, intent: { kind: 'lotus-transaction-intent', chainId: signingChainId },
        });
      });
    }, { protocol, requestedChains, genesis: regtestProfile.genesis_chronik_hex, signingChainId: chainId });
    await page.getByRole('button', { name: 'Native intent probe' }).click();
  }

  await launchProbe(liveConnectUrl);
  await page.waitForFunction(() => document.body.dataset.responses?.includes('NATIVE_INTENT_UNAVAILABLE'));
  const responses = JSON.parse(await page.locator('body').getAttribute('data-responses'));
  assert.ok(responses.every(response => response.type !== 'handshake-ack' && response.result === undefined));

  overrideIdentity = true;
  presentedIdentity = wrongProfile;
  await launchProbe(liveConnectUrl);
  await page.waitForFunction(() => document.body.dataset.responses?.includes('CHAIN_IDENTITY_MISMATCH'));
  const refused = JSON.parse(await page.locator('body').getAttribute('data-responses'));
  assert.ok(refused.every(response => response.type !== 'handshake-ack' && response.result === undefined));
  overrideIdentity = false;
  presentedIdentity = node;

  const profileReads = paths.filter(path => path === '/node-profile').length;
  await launchProbe(liveConnectUrl, [rejectedMixedCaip2]);
  await page.waitForFunction(() => document.body.dataset.responses?.includes('Unsupported network.'));
  await launchProbe(liveConnectUrl, ['eip155:1']);
  await page.waitForFunction(() => document.body.dataset.responses?.includes('Unsupported network.'));
  assert.equal(paths.filter(path => path === '/node-profile').length, profileReads);
  await launchProbe(`${liveConnectUrl}?untrusted=1`);
  await page.waitForTimeout(400);
  assert.equal(await page.locator('body').getAttribute('data-responses'), null);
  if (!fixtureGateway) assert.equal((await fetch(alternateHost + '/connect.html')).status, 403);
  await launchProbe(alternateHost + '/connect.html');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('body').getAttribute('data-responses'), null);
  if (fixtureGateway) {
    await launchProbe(merchantUrl);
    await page.waitForFunction(() => document.body.dataset.responses?.includes('Only the pinned fixture payment'));
    const fixtureResponses = JSON.parse(await page.locator('body').getAttribute('data-responses'));
    assert.deepEqual(fixtureResponses[0].supportedChains, [caip2]);
    assert.equal(fixtureResponses[0].fixtureOnly, true);
    assert.ok(fixtureResponses.every(response => response.result === undefined));
    await launchProbe(merchantUrl, [rejectedMixedCaip2]);
    await page.waitForFunction(() => document.body.dataset.responses?.includes('Unsupported network.'));
    const refusedFixture = JSON.parse(await page.locator('body').getAttribute('data-responses'));
    assert.ok(refusedFixture.every(response => response.type !== 'handshake-ack'));
  }
  assert.equal(context.pages().length, 1);
  assert.ok(!paths.includes('/api/v1/chronik/broadcast-tx'));
  console.log(`Chromium verified ${fixtureGateway ? 'synthetic gateway' : 'real gateway'} identity match, injected mismatch, absent gesture, forged claims, unsupported chains, exact origin and path, and no wallet grant or broadcast.`);
} finally {
  await context?.close();
  await rm(data, { recursive: true, force: true });
}
