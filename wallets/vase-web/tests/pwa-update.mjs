import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium, webkit } from 'playwright';

const previous = process.env.VASE_PREVIOUS_SHELL;
if (!previous) throw new Error('Set VASE_PREVIOUS_SHELL to the previous live build directory.');
const current = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');
const statusGateway = process.env.VASE_PWA_TESTNET_GATEWAY;
const requireFastReopen = process.env.VASE_PWA_REQUIRE_FAST_REOPEN === '1';
const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 0);
let profileUrl;
let expectedBlock;
if (statusGateway) {
  const upstream = new URL(statusGateway);
  assert.ok(upstream.protocol === 'http:' && upstream.hostname === '127.0.0.1' && upstream.port
    && !upstream.username && !upstream.password && upstream.pathname === '/' && !upstream.search && !upstream.hash,
  'Use the private read-only loopback gateway.');
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Use the same explicit build port for both testnet builds.');
  assert.ok(upstream.port !== String(port), 'Use a separate upgrade origin.');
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
  const html = await readFile(join(directory, 'live.html'), 'utf8');
  const entry = html.match(/<script type="module"[^>]+src="\.\/(assets\/live-main-[^"]+\.js)"/)?.[1];
  const status = (await readdir(join(directory, 'assets'))).filter(name => /^TestnetStatus-.*\.js$/.test(name));
  assert.ok(entry && status.length === 1, 'Expected a sealed testnet status build with an entry and one status module');
  return { entry: '/' + entry, status: ['/assets/' + status[0]] };
}

const previousBuild = statusGateway ? await readStatusBuild(previous) : undefined;
const currentBuild = statusGateway ? await readStatusBuild(current) : undefined;
if (statusGateway) assert.notDeepEqual(previousBuild, currentBuild, 'Choose two distinguishable status builds');

let serving = previous;
let verifiedReads = 0;
const types = {'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.otf': 'font/otf'};
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (request.method !== 'GET' || request.headers.host !== `127.0.0.1:${server.address().port}`) {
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
  try {
    const content = await readFile(join(serving, path.slice(1)));
    response.writeHead(200, {'Content-Type': types[extname(path)], 'Cache-Control': 'no-store'}).end(content);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(statusGateway ? port : 0, '127.0.0.1');
await once(server, 'listening');
const app = `http://127.0.0.1:${server.address().port}/live.html`;
const profile = await mkdtemp(join(tmpdir(), 'vase-pwa-install-'));

async function assertPeerView(page, build) {
  await page.getByText('Connected to the private Lotus V2 testnet.', { exact: true }).waitFor();
  const loaded = await page.evaluate(() => ({
    entry: new URL(document.querySelector('script[type="module"][src]').src).pathname,
    status: performance.getEntriesByType('resource').map(resource => new URL(resource.name).pathname)
      .filter(path => path.startsWith('/assets/TestnetStatus-') && path.endsWith('.js')),
  }));
  assert.deepEqual(loaded, build, 'The open page must actually have loaded this release.');
  const link = page.getByRole('link', { name: 'View this block in the explorer' });
  assert.equal(await link.getAttribute('href'),
    new URL('#/blocks/' + expectedBlock, process.env.VASE_TESTNET_EXPLORER_ORIGIN).href);
}

async function assertNewCache(page) {
  await page.waitForFunction(async name => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === 'activated'
      && registration.active === navigator.serviceWorker.controller
      && (await caches.keys()).join(',') === name;
  }, newCache);
  assert.equal(await page.evaluate(() => localStorage.getItem('vase-upgrade-probe')), 'retained');
  const paths = await page.evaluate(async name =>
    (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname), newCache);
  assert.ok(paths.includes('/live.html'));
  assert.ok(paths.every(path => !path.startsWith('/chronik') && path !== '/node-profile'));
  return paths;
}

async function verifyWebKitUpgrade() {
  serving = previous;
  const browser = await webkit.launch();
  try {
    const webkitContext = await browser.newContext();
    webkitContext.setDefaultTimeout(15000);
    const anchor = await webkitContext.newPage();
    const page = await webkitContext.newPage();
    await page.goto(app);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await assertPeerView(page, previousBuild);
    assert.deepEqual(await page.evaluate(() => caches.keys()), [oldCache]);
    await page.evaluate(() => localStorage.setItem('vase-upgrade-probe', 'retained'));
    serving = current;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed');
    await assertPeerView(page, previousBuild);
    await page.close();
    await anchor.goto(app);
    await assertNewCache(anchor);
    // This navigation can begin before the waiting worker takes over.
    await anchor.reload();
    await assertPeerView(anchor, currentBuild);
    console.log(JSON.stringify({ engine: 'webkit', oldCache, newCache, peerVerified: true, retainedOriginStorage: true }));
  } finally {
    await browser.close();
  }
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
  assert.deepEqual(await initial.evaluate(() => caches.keys()), [oldCache]);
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
  if (statusGateway) await assertPeerView(oldApp, previousBuild);
  await oldApp.evaluate(() => localStorage.setItem('vase-upgrade-probe', 'retained'));
  serving = current;
  await oldApp.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await oldApp.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed');
  if (statusGateway) await assertPeerView(oldApp, previousBuild);
  await initial.close();
  await oldApp.close();
  if (statusGateway && !requireFastReopen) {
    cdp = undefined;
    await context.close();
    context = undefined;
    await openChromiumProfile();
  }
  const updated = await launch();
  const paths = await assertNewCache(updated);
  if (statusGateway) {
    await assertPeerView(updated, currentBuild);
    await context.setOffline(true);
    await updated.reload();
    await updated.getByRole('alert').filter({ hasText: 'You’re offline.' }).waitFor();
    assert.equal(await updated.getByRole('link', { name: 'View this block in the explorer' }).count(), 0);
    const beforeReconnect = verifiedReads;
    await context.setOffline(false);
    await assertPeerView(updated, currentBuild);
    assert.ok(verifiedReads > beforeReconnect, 'Reconnecting must use a fresh live identity read');
    const unavailable = await fetch(new URL('/connect.html', app));
    const broadcast = await fetch(new URL('/chronik/broadcast-tx', app), { method: 'POST' });
    assert.equal(unavailable.status, 404);
    assert.equal(broadcast.status, 404);
  } else {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await assert.rejects(fetch(app), /fetch failed/);
    await updated.reload();
    await updated.getByRole('button', {name: 'Retry'}).waitFor();
    assert.match(await updated.getByRole('alert').textContent(), /Cannot reach the local wallet/);
    assert.equal(await updated.locator('#live-balance').count(), 0);
  }
  console.log(JSON.stringify({ engine: 'chromium', installed: true, launchedStandalone: true, oldCache, newCache,
    offlineWalletShell: true, retainedOriginStorage: true, shellFiles: paths.length, peerVerified: Boolean(statusGateway),
    restartedBrowser: Boolean(statusGateway && !requireFastReopen) }));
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
