import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { candidateConnectGenesis, checkConnectIdentity, liveConnectOrigin, liveConnectUrl } from '../src/connect-check.js';
import { profile } from '../src/profile.js';
import { caip2, chainId, protocol } from '../src/protocol.js';

const [node, chronik] = await Promise.all([
  fetch(`${liveConnectOrigin}/node-profile`).then(response => response.json()),
  fetch(`${liveConnectOrigin}/chronik/v2/status`).then(response => response.json()),
]);
assert.equal(node.genesis, profile.genesis_rpc_hex);
assert.equal(node.checkpoint.height, 1);
assert.match(node.checkpoint.hash, /^[0-9a-f]{64}$/);
assert.equal(chronik.snapshot.chain_id, chainId);
assert.equal(checkConnectIdentity(undefined).code, 'CHECKPOINT_UNAVAILABLE');
assert.equal(checkConnectIdentity({ ...node, signingChainId: chainId }).code, 'CHAIN_IDENTITY_MISMATCH');
assert.equal(checkConnectIdentity({ ...node, signingChainId: '1'.repeat(64) }).code, 'CHECKPOINT_UNAVAILABLE');

const data = await mkdtemp(resolve(tmpdir(), 'vase-live-connect-'));
const extension = resolve('artifacts/chromium');
let context;
try {
  context = await chromium.launchPersistentContext(data, {
    executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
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
  await page.getByText('Local diagnostic · CHAIN_IDENTITY_MISMATCH', { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#connect-candidate').textContent(), candidateConnectGenesis);
  const expected = checkConnectIdentity({ ...node, signingChainId: chainId });
  assert.equal(await page.locator('#connect-observed').textContent(), expected.observedGenesisWire);
  assert.ok(paths.includes('/node-profile'));
  assert.ok(paths.includes('/chronik/v2/status'));
  assert.ok(!paths.includes('/chronik/broadcast-tx'));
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
          broadcast: true, intent: { kind: 'lotus-v2-transaction-intent', chainId: signingChainId },
        });
      });
    }, { protocol, requestedChains, genesis: candidateConnectGenesis, signingChainId: chainId });
    await page.getByRole('button', { name: 'Native intent probe' }).click();
  }

  await launchProbe(liveConnectUrl);
  await page.waitForFunction(() => document.body.dataset.responses?.includes('CHAIN_IDENTITY_MISMATCH'));
  const responses = JSON.parse(await page.locator('body').getAttribute('data-responses'));
  assert.equal(responses[0].observedGenesisRpc, node.genesis);
  assert.ok(responses.every(response => response.type !== 'handshake-ack' && response.result === undefined));

  await launchProbe(liveConnectUrl, ['eip155:1']);
  await page.waitForFunction(() => document.body.dataset.responses?.includes('Unsupported network.'));
  await launchProbe(`${liveConnectUrl}?untrusted=1`);
  await page.waitForTimeout(400);
  assert.equal(await page.locator('body').getAttribute('data-responses'), null);
  assert.equal((await fetch('http://localhost:4181/connect.html')).status, 403);
  await launchProbe('http://localhost:4181/connect.html');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('body').getAttribute('data-responses'), null);
  assert.equal(context.pages().length, 1);
  assert.ok(!paths.includes('/chronik/broadcast-tx'));
  console.log('Chromium verified real gateway reads, genesis mismatch, absent gesture, forged claims, unsupported chain, exact origin and path, and no wallet grant or broadcast.');
} finally {
  await context?.close();
  await rm(data, { recursive: true, force: true });
}
