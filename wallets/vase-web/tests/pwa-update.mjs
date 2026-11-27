import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const previous = process.env.VASE_PREVIOUS_SHELL;
if (!previous) throw new Error('Set VASE_PREVIOUS_SHELL to the previous live build directory.');
const current = resolve('dist-live');
const cacheName = async directory =>
  (await readFile(join(directory, 'sw.js'), 'utf8')).match(/"((?:vase-shell-)[a-f0-9]+)"/)[1];
const oldCache = await cacheName(previous);
const newCache = await cacheName(current);
assert.notEqual(oldCache, newCache, 'Choose two different releases');
let serving = previous;
const types = {'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.otf': 'font/otf'};
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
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
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const app = `http://127.0.0.1:${server.address().port}/live.html`;
const profile = await mkdtemp(join(tmpdir(), 'vase-pwa-install-'));
let context;
let cdp;
let installed = false;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', executablePath: process.env.VASE_CHROMIUM_PATH, headless: false, viewport: null,
  });
  context.setDefaultTimeout(15_000);
  const launcher = context.pages()[0];
  // A separate debugging session survives closing the app windows between versions.
  cdp = await context.newCDPSession(launcher);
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
  await oldApp.evaluate(() => localStorage.setItem('vase-upgrade-probe', 'retained'));
  serving = current;
  await oldApp.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await oldApp.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()).waiting);
  await initial.close();
  await oldApp.close();
  const updated = await launch();
  await updated.waitForFunction(async name => (await caches.keys()).join(',') === name, newCache);
  assert.equal(await updated.evaluate(() => localStorage.getItem('vase-upgrade-probe')), 'retained');
  const paths = await updated.evaluate(async name =>
    (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname), newCache);
  assert.ok(paths.every(path => !path.startsWith('/chronik') && path !== '/node-profile'));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await assert.rejects(fetch(app), /fetch failed/);
  await updated.reload();
  await updated.getByRole('button', {name: 'Retry'}).waitFor();
  assert.match(await updated.getByRole('alert').textContent(), /Cannot reach the local wallet/);
  assert.equal(await updated.locator('#live-balance').count(), 0);
  console.log(JSON.stringify({installed: true, launchedStandalone: true, oldCache, newCache,
    offlineWalletShell: true, retainedOriginStorage: true, shellFiles: paths.length}));
} finally {
  try {
    if (installed) await cdp.send('PWA.uninstall', {manifestId: app});
  } finally {
    await context?.close();
    await rm(profile, {recursive: true, force: true});
    server.closeAllConnections();
    if (server.listening) await new Promise(done => server.close(done));
  }
}
