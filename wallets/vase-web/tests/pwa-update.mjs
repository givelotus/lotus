import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium, webkit } from 'playwright';
import { formatXpi } from '../src/profile.js';

const previous = process.env.VASE_PREVIOUS_SHELL;
if (!previous) throw new Error('Set VASE_PREVIOUS_SHELL to the previous live build directory.');
const current = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');
const statusGateway = process.env.VASE_PWA_TESTNET_GATEWAY;
const walletGateway = process.env.VASE_PWA_REGTEST_GATEWAY;
const requireFastReopen = process.env.VASE_PWA_REQUIRE_FAST_REOPEN === '1';
const applyInWindow = process.env.VASE_PWA_APPLY_UPDATE === '1';
const keepPreviousShell = applyInWindow || process.env.VASE_PWA_EXPECT_PREVIOUS_SHELL === '1';
const broken = process.env.VASE_PWA_BROKEN_SHELL;
const explorerOrigin = process.env.VASE_TESTNET_EXPLORER_ORIGIN;
const previousExplorerOrigin = process.env.VASE_PREVIOUS_TESTNET_EXPLORER_ORIGIN ?? explorerOrigin;
assert.ok(!applyInWindow || (statusGateway && !requireFastReopen), 'Choose the installed status update journey.');
assert.ok(!(walletGateway && statusGateway), 'Choose one upgrade journey.');
const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 0);
function loopbackGateway(value) {
  const url = new URL(value);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
    && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Use the same explicit build port for both releases.');
  assert.notEqual(url.port, String(port), 'Use a separate upgrade origin.');
  return url;
}
const walletUpstream = walletGateway ? loopbackGateway(walletGateway) : null;
const walletNode = walletUpstream ? await import('../scripts/lab-node.mjs') : null;
if (walletNode) {
  assert.equal(walletNode.testnetProfileId, undefined, 'Use only an isolated regtest wallet gateway.');
  await walletNode.checkIdentity();
}
let profileUrl;
let expectedBlock;
if (statusGateway) {
  const upstream = loopbackGateway(statusGateway);
  profileUrl = new URL('/node-profile', upstream);
  assert.match(process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT ?? '', /^[a-f0-9]{64}$/);
  assert.match(process.env.VASE_TESTNET_EXPECTED_TIP ?? '', /^[a-f0-9]{64}$/);
  expectedBlock = Buffer.from(process.env.VASE_TESTNET_EXPECTED_TIP, 'hex').reverse().toString('hex');
}
const cacheName = async directory =>
  (await readFile(join(directory, 'sw.js'), 'utf8')).match(/"((?:vase-shell-)[a-f0-9]+)"/)[1];
const oldCache = await cacheName(previous);
const newCache = await cacheName(current);
assert.notEqual(oldCache, newCache, 'Choose two different releases');
async function readStatusBuild(directory) {
  const html = await readFile(join(directory, 'index.html'), 'utf8');
  const entry = html.match(/<script type="module"[^>]+src="\.\/(assets\/live-main-[^"]+\.js)"/)?.[1];
  const status = (await readdir(join(directory, 'assets'))).filter(name => /^TestnetStatus-.*\.js$/.test(name));
  assert.ok(entry && status.length === 1, 'Expected a sealed testnet status build with an entry and one status module');
  return { entry: '/' + entry, status: ['/assets/' + status[0]] };
}

const previousBuild = statusGateway ? await readStatusBuild(previous) : undefined;
const currentBuild = statusGateway ? await readStatusBuild(current) : undefined;
if (statusGateway) assert.notDeepEqual(previousBuild, currentBuild, 'Choose two distinguishable status builds');
async function walletModule(directory) {
  const entries = (await readdir(join(directory, 'assets'))).filter(name => /^WalletAccess-.+\.js$/.test(name));
  assert.equal(entries.length, 1, 'Expected one wallet access module');
  return '/assets/' + entries[0];
}
const oldWalletModule = walletUpstream ? await walletModule(previous) : null;
const newWalletModule = walletUpstream ? await walletModule(current) : null;
if (walletUpstream) assert.notEqual(oldWalletModule, newWalletModule, 'Choose two distinct wallet releases');

let serving = previous;
let verifiedReads = 0;
let failedPrecacheRequests = 0;
const types = {'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.otf': 'font/otf'};
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (request.headers.host !== new URL(origin).host) {
    response.writeHead(404).end();
    return;
  }
  if (walletUpstream && (path === '/node-profile' || path.startsWith('/api/v1/chronik/'))) {
    const headers = {};
    if (request.method === 'POST' && request.headers.origin === origin) {
      headers.origin = walletUpstream.origin;
      headers['content-type'] = request.headers['content-type'];
      headers['content-length'] = request.headers['content-length'];
    } else if (request.method !== 'GET') {
      response.writeHead(403).end();
      return;
    }
    headers['sec-fetch-site'] = request.headers['sec-fetch-site'] ?? 'none';
    try {
      const upstream = await fetch(walletUpstream.origin + path + url.search, {
        method: request.method, headers,
        ...(request.method === 'POST' ? { body: request, duplex: 'half' } : {}),
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      });
      response.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      }).end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
    }
    return;
  }
  if (request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }
  if (profileUrl && path === '/node-profile') {
    try {
      const upstream = await fetch(profileUrl, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
      const identity = await upstream.json();
      if (upstream.ok) {
        assert.equal(identity.profileId, process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
        assert.equal(identity.checkpoint.hash, process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT);
        assert.equal(identity.rpcAfter.bestblockhash, process.env.VASE_TESTNET_EXPECTED_TIP);
        assert.equal(identity.explorer.indexed_anchor.block_id, expectedBlock);
        assert.equal(identity.networkActive, true);
        assert.ok(identity.peerCount > 0);
        verifiedReads++;
      }
      response.writeHead(upstream.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(identity));
    } catch {
      response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
    }
    return;
  }
  if (!/^\/(?:assets\/)?[\w.-]+$/.test(path) || !types[extname(path)]) {
    response.writeHead(404).end();
    return;
  }
  const directory = serving;
  try {
    const content = await readFile(join(directory, path.slice(1)));
    response.writeHead(200, {'Content-Type': types[extname(path)], 'Cache-Control': 'no-store'}).end(content);
  } catch {
    if (directory === broken) failedPrecacheRequests++;
    response.writeHead(404).end();
  }
});
server.listen(statusGateway || walletUpstream ? port : 0, '127.0.0.1');
await once(server, 'listening');
const app = `http://127.0.0.1:${server.address().port}/`;
const profile = await mkdtemp(join(tmpdir(), 'vase-pwa-install-'));

async function assertPeerView(page, build, explorer = explorerOrigin) {
  await page.getByText('Connected to the private Lotus testnet.', { exact: true }).waitFor();
  const loaded = await page.evaluate(() => ({
    entry: new URL(document.querySelector('script[type="module"][src]').src).pathname,
    status: performance.getEntriesByType('resource').map(resource => new URL(resource.name).pathname)
      .filter(path => path.startsWith('/assets/TestnetStatus-') && path.endsWith('.js')),
  }));
  assert.deepEqual(loaded, build, 'The open page must actually have loaded this release.');
  const link = page.getByRole('link', { name: 'View this block in the explorer' });
  assert.equal(await link.getAttribute('href'),
    new URL('#/blocks/' + expectedBlock, explorer).href);
}

async function assertNewCache(page) {
  const expected = (keepPreviousShell ? [oldCache, newCache] : [newCache]).sort().join(',');
  await page.waitForFunction(async names => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === 'activated'
      && registration.active === navigator.serviceWorker.controller
      && (await caches.keys()).filter(key => key.startsWith('vase-shell-')).sort().join(',') === names;
  }, expected);
  assert.equal(await page.evaluate(() => localStorage.getItem('vase-upgrade-probe')), 'retained');
  const paths = await page.evaluate(async name =>
    (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname), newCache);
  assert.ok(paths.includes('/'));
  assert.ok(paths.every(path => !path.startsWith('/api/v1/chronik') && path !== '/node-profile'));
  return paths;
}

async function assertWalletModule(page, expected) {
  const modules = await page.evaluate(() => performance.getEntriesByType('resource')
    .map(item => new URL(item.name).pathname)
    .filter(path => /^\/assets\/WalletAccess-.+\.js$/.test(path)));
  assert.deepEqual(modules, [expected], 'The window must load the expected wallet module');
}

const password = 'Disposable PWA update password';
const press = (page, name) => page.getByRole('button', { name, exact: true }).and(page.locator(':enabled')).press('Enter');
async function enterPassword(page, confirm = false) {
  await page.getByLabel('Wallet password', { exact: true }).fill(password);
  if (confirm) await page.getByLabel('Confirm password', { exact: true }).fill(password);
}
async function receivingAddress(page) {
  await press(page, 'Receive');
  await press(page, 'Show full address');
  const address = await page.getByLabel('Full receiving address').inputValue();
  await press(page, 'Back to balance');
  return address;
}
async function assertWalletPayment(page, txid, label = /^Sent 1 XPI/, debit) {
  await press(page, 'All payments');
  await page.getByLabel('Find by transaction ID').fill(txid);
  await page.getByText('One matching payment.', { exact: true }).waitFor();
  await page.getByRole('button', { name: label }).press('Enter');
  await page.getByRole('status').filter({ hasText: 'Confirmed' }).waitFor();
  assert.equal(await page.getByLabel('Transaction ID').inputValue(), txid);
  if (debit !== undefined) {
    await page.getByText('Left this wallet ' + formatXpi(debit), { exact: true }).waitFor();
    const explorer = await page.getByRole('link', { name: 'Open in private explorer' }).getAttribute('href');
    assert.equal(new URL(explorer).hash, '#/transactions/by-id/' + txid);
  }
  await press(page, 'Back to balance');
}
async function fundWallet(page) {
  await page.getByRole('heading', { name: 'Create your wallet', exact: true }).waitFor();
  await assertWalletModule(page, oldWalletModule);
  await enterPassword(page, true);
  await press(page, 'Create wallet');
  await page.locator('#live-balance').filter({ hasText: '0 XPI' }).waitFor();
  const address = await receivingAddress(page);
  const firstFundingHeight = (await walletNode.rpc('getblockcount')) + 1;
  execFileSync(process.execPath, ['scripts/fund-live.mjs', address]);
  const firstFundingBlock = await walletNode.rpc('getblockhash', [firstFundingHeight]);
  const firstFundingCoinbase = (await walletNode.rpc('getblock', [firstFundingBlock])).tx[0];
  const fundingTxid = Buffer.from(firstFundingCoinbase, 'hex').reverse().toString('hex');
  await press(page, 'Refresh balance');
  const { encodeTyped } = await import('../../node-pwa/src/lib/xpiaddr.js');
  const recipient = encodeTyped('rxpi', new Uint8Array(32).fill(42), 1);
  await press(page, 'Send');
  await page.getByLabel('Recipient address').fill(recipient);
  await page.getByLabel('Amount in XPI').fill('1.234567');
  await press(page, 'Review payment');
  await page.getByRole('button', { name: /^(?:Send payment|Pay .+ XPI)$/ }).and(page.locator(':enabled')).press('Enter');
  await page.getByRole('status').filter({ hasText: 'Sent · Waiting for confirmation' }).waitFor();
  const txid = await page.getByLabel('Transaction ID').inputValue();
  assert.match(txid, /^[0-9a-f]{64}$/);
  const rpcId = Buffer.from(txid, 'hex').reverse().toString('hex');
  assert.ok((await walletNode.rpc('getrawmempool')).includes(rpcId));
  const [rpcBlock] = await walletNode.rpc('generatetoaddress', [1, recipient]);
  assert.ok((await walletNode.rpc('getblock', [rpcBlock])).tx.includes(rpcId));
  await press(page, 'Back to balance');
  await press(page, 'Refresh balance');
  await assertWalletPayment(page, txid);
  const response = await fetch(walletNode.chronikUrl + '/explorer/transactions/by-id/' + txid, { headers: { Accept: 'application/json' } });
  assert.equal(response.ok, true);
  const { data } = await response.json();
  assert.equal(data.location.block_id, Buffer.from(rpcBlock, 'hex').reverse().toString('hex'));
  const { ChronikClient } = await import('chronik-client');
  const indexed = await new ChronikClient([walletNode.chronikUrl]).tx(rpcId);
  const fee = indexed.inputs.reduce((sum, input) => sum + input.sats, 0n)
    - indexed.outputs.reduce((sum, output) => sum + output.sats, 0n);
  assert.equal(indexed.outputs[0].sats, 1_234_567n);
  const balance = await page.locator('#live-balance').textContent();
  assert.match(balance, /[1-9].*XPI/);
  const currentAddress = await receivingAddress(page);
  await page.getByText('Settings', { exact: true }).press('Enter');
  await press(page, 'Show recovery code');
  const recoveryCode = await page.getByLabel('Vase recovery code').inputValue();
  assert.match(recoveryCode, /^ms10vases/);
  await press(page, 'Hide recovery code');
  await press(page, 'Lock wallet');
  return { address: currentAddress, txid, fundingTxid, rpcBlock, balance, recoveryCode,
    debit: indexed.outputs[0].sats + fee };
}
async function assertFundedWallet(page, proof, restored = false) {
  if (restored) {
    await assertWalletPayment(page, proof.fundingTxid, /^Received /);
    await assertWalletPayment(page, proof.txid, /^Left this wallet 1.23/, proof.debit);
  }
  else await assertWalletPayment(page, proof.txid);
  assert.equal(await page.locator('#live-balance').textContent(), proof.balance);
  assert.equal(await receivingAddress(page), proof.address);
}

async function verifyWebKitUpgrade() {
  serving = previous;
  const browser = await webkit.launch();
  try {
    const webkitContext = await browser.newContext({ viewport: { width: 320, height: 568 } });
    webkitContext.setDefaultTimeout(15000);
    if (applyInWindow) {
      // Exercise the activation event fallback even on runs that deliver controllerchange.
      await webkitContext.addInitScript(() => {
        const serviceWorker = navigator.serviceWorker;
        const listen = serviceWorker.addEventListener.bind(serviceWorker);
        serviceWorker.addEventListener = (name, ...args) => {
          if (name !== 'controllerchange') listen(name, ...args);
        };
      });
    }
    const anchor = await webkitContext.newPage();
    const page = await webkitContext.newPage();
    await page.goto(app);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await assertPeerView(page, previousBuild, previousExplorerOrigin);
    assert.deepEqual(await page.evaluate(async () => (await caches.keys()).filter(key => key.startsWith('vase-shell-'))), [oldCache]);
    await page.evaluate(() => localStorage.setItem('vase-upgrade-probe', 'retained'));
    if (applyInWindow) {
      await anchor.goto(app);
      await assertPeerView(anchor, previousBuild, previousExplorerOrigin);
    }
    serving = current;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed');
    await assertPeerView(page, previousBuild, previousExplorerOrigin);
    if (applyInWindow) {
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      const target = await page.getByRole('button', { name: 'Update Vase', exact: true }).boundingBox();
      assert.ok(target && target.height >= 44);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await updateStatusApp(page);
      await assertNewCache(page);
      await assertPeerView(page, currentBuild);
      await assertPeerView(anchor, previousBuild, previousExplorerOrigin);
      await updateStatusApp(anchor);
      await assertPeerView(anchor, currentBuild);
    } else {
      await page.close();
      await anchor.goto(app);
      await assertNewCache(anchor);
      // This navigation can begin before the waiting worker takes over.
      await anchor.reload();
      await assertPeerView(anchor, currentBuild);
    }
    console.log(JSON.stringify({ engine: 'webkit', oldCache, newCache, peerVerified: true, retainedOriginStorage: true, applyInWindow }));
  } finally {
    await browser.close();
  }
}
async function updateStatusApp(page) {
  const update = page.getByRole('button', { name: 'Update Vase', exact: true });
  await update.waitFor();
  await update.focus();
  await Promise.all([
    page.waitForEvent('framenavigated', frame => frame === page.mainFrame()),
    page.keyboard.press('Enter'),
  ]);
  await page.getByRole('status').filter({ hasText: 'Vase has updated.' }).waitFor();
}

let context;
let cdp;
let installed = false;
async function openChromiumProfile() {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', executablePath: process.env.VASE_CHROMIUM_PATH, headless: false, viewport: null,
  });
  context.setDefaultTimeout(15_000);
  const launcher = context.pages()[0];
  // A separate debugging session survives closing the app windows between versions.
  cdp = await context.newCDPSession(launcher);
}
try {
  await openChromiumProfile();
  const initial = await context.newPage();
  await initial.goto(app);
  await initial.evaluate(() => navigator.serviceWorker.ready);
  await initial.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.deepEqual(await initial.evaluate(async () => (await caches.keys()).filter(key => key.startsWith('vase-shell-'))), [oldCache]);
  await cdp.send('PWA.install', {manifestId: app, installUrlOrBundleUrl: app});
  installed = true;
  await cdp.send('PWA.getOsAppState', {manifestId: app});
  await cdp.send('PWA.changeAppUserSettings', {manifestId: app, displayMode: 'standalone'});
  async function launch() {
    const opened = context.waitForEvent('page');
    await cdp.send('PWA.launch', {manifestId: app});
    const page = await opened;
    await page.waitForURL(app);
    await page.waitForFunction(() => matchMedia('(display-mode: standalone)').matches);
    return page;
  }
  const oldApp = await launch();
  await oldApp.waitForFunction(() => !!navigator.serviceWorker.controller);
  if (statusGateway) await assertPeerView(oldApp, previousBuild, previousExplorerOrigin);
  const funded = walletUpstream ? await fundWallet(oldApp) : null;
  if (applyInWindow) assert.equal(await oldApp.getByRole('button', { name: 'Update Vase', exact: true }).count(), 0);
  await oldApp.evaluate(() => localStorage.setItem('vase-upgrade-probe', 'retained'));
  if (applyInWindow && broken) {
    serving = broken;
    await oldApp.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update().catch(() => {});
    });
    await oldApp.waitForFunction(async name => {
      const registration = await navigator.serviceWorker.getRegistration();
      const shells = (await caches.keys()).filter(key => key.startsWith('vase-shell-'));
      return !registration.installing && !registration.waiting && shells.length === 1 && shells[0] === name;
    }, oldCache);
    assert.ok(failedPrecacheRequests > 0, 'The incomplete shell must actually fail an asset request');
    await assertPeerView(oldApp, previousBuild, previousExplorerOrigin);
  }
  if (applyInWindow) {
    await context.setOffline(true);
    await oldApp.getByRole('alert').filter({ hasText: 'You’re offline.' }).waitFor();
    serving = current;
    await context.setOffline(false);
  } else {
    serving = current;
    await oldApp.evaluate(async () => (await navigator.serviceWorker.ready).update());
  }
  await oldApp.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed');
  if (statusGateway) await assertPeerView(oldApp, previousBuild, previousExplorerOrigin);
  let updated;
  if (applyInWindow) {
    const launcherPage = await context.newPage();
    const pinnedLauncher = new URL('/testnet-status.html', app);
    pinnedLauncher.searchParams.set('profile', process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
    pinnedLauncher.searchParams.set('checkpoint', process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT);
    await launcherPage.goto(pinnedLauncher.href);
    await launcherPage.getByText('Connected to the private Lotus testnet.', { exact: true }).waitFor();
    assert.equal(await launcherPage.getByRole('button', { name: 'Update Vase', exact: true }).count(), 0);
    const launcherCanReadRelease = await launcherPage.evaluate(async () => {
      const worker = (await navigator.serviceWorker.ready).active;
      const { port1, port2 } = new MessageChannel();
      return new Promise(resolve => {
        const timer = setTimeout(() => finish(false), 500);
        function finish(received) {
          clearTimeout(timer);
          port1.close();
          resolve(received);
        }
        port1.onmessage = () => finish(true);
        worker.postMessage('VASE_STATUS_RELEASE', [port2]);
      });
    });
    assert.equal(launcherCanReadRelease, false, 'The worker accepts commands only from the installable status document');
    await oldApp.context().setOffline(true);
    const update = oldApp.getByRole('button', { name: 'Update Vase', exact: true });
    await oldApp.getByText('Reconnect to update Vase.', { exact: true }).waitFor();
    assert.equal(await update.getAttribute('aria-disabled'), 'true');
    await oldApp.context().setOffline(false);
    await oldApp.getByText('An update is ready.', { exact: true }).waitFor();
    assert.equal(await oldApp.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration()).waiting?.state), 'installed',
    'A launcher document cannot activate the installed status worker.');
    await launcherPage.close();

    await oldApp.evaluate(() => {
      const post = ServiceWorker.prototype.postMessage;
      ServiceWorker.prototype.postMessage = function (...args) {
        if (args[0] !== 'VASE_APPLY_STATUS_UPDATE') return post.apply(this, args);
        ServiceWorker.prototype.postMessage = post;
      };
    });
    await update.focus();
    await oldApp.keyboard.press('Enter');
    await oldApp.getByRole('alert').filter({ hasText: 'The update hasn’t finished.' }).waitFor();
    assert.ok(await update.evaluate(button => document.activeElement === button));
    // An installing worker can have opened its cache before this activation.
    const installingCache = 'vase-shell-in-progress-test';
    await oldApp.evaluate(name => caches.open(name), installingCache);
    await updateStatusApp(oldApp);
    updated = oldApp;
    assert.equal(await updated.evaluate(name => caches.has(name), installingCache), true);
    await updated.evaluate(name => caches.delete(name), installingCache);
    await assertPeerView(initial, previousBuild, previousExplorerOrigin);
    await updateStatusApp(initial);
    await assertPeerView(initial, currentBuild);
    await initial.close();
  } else {
    await initial.close();
    await oldApp.close();
    if ((statusGateway && !requireFastReopen) || funded) {
      cdp = undefined;
      await context.close();
      context = undefined;
      await openChromiumProfile();
    }
    updated = await launch();
  }
  const paths = await assertNewCache(updated);
  if (statusGateway) {
    await assertPeerView(updated, currentBuild);
    if (keepPreviousShell) {
      for (const path of [previousBuild.entry, ...previousBuild.status]) {
        const result = await updated.evaluate(async url => (await fetch(url, { cache: 'reload' })).status, path);
        assert.equal(result, 200, 'The previous status shell must still be able to fetch its hashed assets.');
      }
    }
    await context.setOffline(true);
    await updated.reload();
    await updated.getByRole('alert').filter({ hasText: 'You’re offline.' }).waitFor();
    assert.equal(await updated.getByRole('link', { name: 'View this block in the explorer' }).count(), 0);
    const beforeReconnect = verifiedReads;
    await context.setOffline(false);
    await assertPeerView(updated, currentBuild);
    assert.ok(verifiedReads > beforeReconnect, 'Reconnecting must use a fresh live identity read');
    const unavailable = await fetch(new URL('/connect.html', app));
    const broadcast = await fetch(new URL('/api/v1/chronik/broadcast-tx', app), { method: 'POST' });
    assert.equal(unavailable.status, 404);
    assert.equal(broadcast.status, 404);
    if (applyInWindow && broken) {
      serving = previous;
      await updated.evaluate(async () => (await navigator.serviceWorker.ready).update());
      await updateStatusApp(updated);
      await assertPeerView(updated, previousBuild, previousExplorerOrigin);
      for (const path of [currentBuild.entry, ...currentBuild.status]) {
        assert.equal(await updated.evaluate(async url => (await fetch(url, { cache: 'reload' })).status, path), 200,
          'A rollback must retain the release that was active before it.');
      }
      console.log('Installed Chromium rolled back and retained the previously active bundle');
    }
  } else if (funded) {
    await updated.getByRole('heading', { name: 'Unlock your wallet', exact: true }).waitFor();
    await assertWalletModule(updated, newWalletModule);
    await enterPassword(updated);
    await press(updated, 'Unlock wallet');
    await assertFundedWallet(updated, funded);
    const recoveryEngines = [];
    for (const engine of [chromium, webkit]) {
      const clean = await engine.launch(engine === chromium ? { executablePath: process.env.VASE_CHROMIUM_PATH } : {});
      try {
        const restored = await clean.newPage({ viewport: { width: 320, height: 568 } });
        await restored.goto(app);
        await press(restored, 'Use a recovery code');
        await restored.getByText('Restoring brings back your balance and confirmed payments.', { exact: false }).waitFor();
        await restored.getByLabel('Vase recovery code').fill(funded.recoveryCode);
        await enterPassword(restored, true);
        await press(restored, 'Restore from code');
        await assertFundedWallet(restored, funded, true);
        recoveryEngines.push(engine.name());
      } finally {
        await clean.close();
      }
    }
    await context.setOffline(true);
    await updated.reload();
    await updated.getByRole('alert').filter({ hasText: 'Cannot reach the wallet or its storage.' }).waitFor();
    assert.equal(await updated.locator('#live-balance').count(), 0);
    console.log(JSON.stringify({ fundedWalletRetained: true, recoveryEngines,
      paymentTxId: funded.txid, recoveredIncomingTxId: funded.fundingTxid, rpcBlock: funded.rpcBlock }));
  } else {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await assert.rejects(fetch(app), /fetch failed/);
    await updated.reload();
    await updated.getByRole('button', {name: 'Retry'}).waitFor();
    assert.match(await updated.getByRole('alert').textContent(), /Cannot reach the (?:local )?wallet/);
    assert.equal(await updated.locator('#live-balance').count(), 0);
  }
  console.log(JSON.stringify({ engine: 'chromium', installed: true, launchedStandalone: true, oldCache, newCache,
    offlineWalletShell: true, retainedOriginStorage: true, shellFiles: paths.length, peerVerified: Boolean(statusGateway),
    restartedBrowser: Boolean(funded || (statusGateway && !requireFastReopen && !applyInWindow)), applyInWindow }));
  if (statusGateway) await verifyWebKitUpgrade();
} finally {
  try {
    if (installed) await cdp?.send('PWA.uninstall', {manifestId: app});
  } finally {
    try {
      await context?.close();
    } finally {
      server.closeAllConnections();
      if (server.listening) await new Promise(done => server.close(done));
      await rm(profile, {recursive: true, force: true});
    }
  }
}
