import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, webkit } from 'playwright';

const vase = new URL('/live.html', process.env.VASE_TESTNET_STATUS_ORIGIN ?? 'http://127.0.0.1:5091');
const explorer = new URL(process.env.VASE_TESTNET_EXPLORER_ORIGIN ?? 'http://127.0.0.1:5092');
const checkpoint = process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
const build = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const tip = process.env.VASE_TESTNET_EXPECTED_TIP;
assert.match(checkpoint ?? '', /^[0-9a-f]{64}$/);
assert.match(tip ?? '', /^[0-9a-f]{64}$/);
const wireTip = Buffer.from(tip, 'hex').reverse().toString('hex');
const profileUrl = new URL('/node-profile', vase).href;
const connected = (page) => page.getByText('Connected to the private Lotus V2 testnet.', { exact: true });
const offline = 'You’re offline. Vase will check the testnet when your connection returns.';

async function checkOfflineRecovery(page) {
  await connected(page).waitFor();
  const link = page.getByRole('link', { name: 'View this block in the explorer' });
  const refresh = page.getByRole('button', { name: 'Check connection' });
  await link.focus();
  await page.context().setOffline(true);
  await page.getByRole('alert').filter({ hasText: offline }).waitFor({ timeout: 5000 });
  assert.equal(await connected(page).count(), 0);
  assert.equal(await link.count(), 0);
  assert.ok(await refresh.evaluate(button => document.activeElement === button));
  await page.context().setOffline(false);
  await connected(page).waitFor({ timeout: 10000 });
  assert.ok(await refresh.evaluate(button => document.activeElement === button));
}

const profiles = await Promise.all(Array.from({ length: 4 }, () => fetch(profileUrl)));
for (const response of profiles) {
  assert.equal(response.status, 200, 'Concurrent readers must be able to verify the same testnet');
  const identity = await response.json();
  assert.equal(identity.checkpoint.hash, checkpoint);
  assert.equal(identity.rpcAfter.bestblockhash, tip);
}
console.log('Four concurrent readers verified the pinned peer testnet');

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { profileId, checkpoint: observed, rpcAfter } = await (await page.request.get(profileUrl)).json();
    assert.equal(profileId, build);
    assert.equal(observed.hash, checkpoint);
    assert.equal(rpcAfter.bestblockhash, tip);
    if (engine === chromium) await page.clock.install();
    await page.goto(vase.href);
    await page.getByText('Connected to the private Lotus V2 testnet.').waitFor();
    await page.getByText('Wallet setup and payments require separate approval.', { exact: false }).waitFor();
    assert.equal(await page.getByLabel('Wallet password', { exact: true }).count(), 0);
    const link = page.getByRole('link', { name: 'View this block in the explorer' });
    const target = await link.boundingBox();
    assert.ok(target && target.height >= 44 && target.width >= 44, 'The explorer link must have a 44 px touch target.');
    await page.evaluate(() => {
      document.documentElement.style.setProperty('font-size', '200%', 'important');
    });
    const details = page.getByText('Network details', { exact: true });
    await details.focus();
    await page.keyboard.press('Enter');
    await page.getByText(checkpoint, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await checkOfflineRecovery(page);
    await page.getByText(checkpoint, { exact: true }).waitFor();
    // WebKit does not reliably route this injected response through a controlled page.
    if (engine === chromium) {
      const refresh = page.getByRole('button', { name: 'Check connection' });
      await page.route(profileUrl, route => route.fulfill({ status: 503 }), { times: 1 });
      await link.focus();
      await page.clock.fastForward(20_100);
      await page.getByRole('alert').filter({ hasText: 'The testnet connection could not be verified.' }).waitFor();
      assert.equal(await link.count(), 0);
      assert.ok(await refresh.evaluate(button => document.activeElement === button));
      await page.keyboard.press('Enter');
      await connected(page).waitFor();
    }

    assert.equal(await link.getAttribute('href'), new URL('#/blocks/' + wireTip, explorer).href);
    await link.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Block', exact: true }).waitFor();
    await page.locator('#results').getByText(wireTip, { exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    console.log(engine.name() + ': checkpoint, peer status, explorer link and narrow keyboard journey passed');
  } finally {
    await browser.close();
  }
}

const { status } = await fetch(new URL('/connect.html', vase));
assert.equal(status, 404);
const blocked = await fetch(new URL('/chronik/broadcast-tx', vase), {
  method: 'POST', headers: { Origin: vase.origin, 'Content-Type': 'application/x-protobuf' }, body: new Uint8Array(),
});
assert.equal(blocked.status, 404);
console.log('Testnet gateway rejected Browser Connect and broadcast routes');

if (process.env.VASE_TESTNET_INSTALLED_PWA === '1') {
  const home = await mkdtemp(join(tmpdir(), 'vase-testnet-pwa-'));
  let context;
  let cdp;
  let installed = false;
  try {
    context = await chromium.launchPersistentContext(home, {
      channel: 'chromium', executablePath: process.env.VASE_CHROMIUM_PATH, headless: false, viewport: null,
    });
    const launcher = context.pages()[0];
    cdp = await context.newCDPSession(launcher);
    const tab = await context.newPage();
    await tab.goto(vase.href);
    await connected(tab).waitFor();
    await tab.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await cdp.send('PWA.install', { manifestId: vase.href, installUrlOrBundleUrl: vase.href });
    installed = true;
    await cdp.send('PWA.changeAppUserSettings', { manifestId: vase.href, displayMode: 'standalone' });
    const opened = context.waitForEvent('page');
    await cdp.send('PWA.launch', { manifestId: vase.href });
    const app = await opened;
    await app.waitForURL(vase.href);
    await app.waitForFunction(() => matchMedia('(display-mode: standalone)').matches);
    await checkOfflineRecovery(app);
    await context.setOffline(true);
    await app.reload();
    await app.getByRole('alert').filter({ hasText: offline }).waitFor();
    assert.equal(await connected(app).count(), 0);
    const cachedPaths = await app.evaluate(async () => (await Promise.all((await caches.keys()).map(async key =>
      (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname)))).flat());
    assert.ok(cachedPaths.includes('/live.html'));
    assert.ok(cachedPaths.every(path => path !== '/node-profile' && !path.startsWith('/chronik')));
    await context.setOffline(false);
    await connected(app).waitFor({ timeout: 10000 });
    const link = app.getByRole('link', { name: 'View this block in the explorer' });
    assert.equal(await link.getAttribute('href'), new URL('#/blocks/' + wireTip, explorer).href);
    console.log('Installed Chromium PWA recovered the exact private testnet after offline use and reload');
  } finally {
    try {
      if (installed) await cdp.send('PWA.uninstall', { manifestId: vase.href });
    } finally {
      await context?.close();
      await rm(home, { recursive: true, force: true });
    }
  }
}

if (process.env.VASE_TESTNET_LAUNCHER_DIR) {
  const launcher = resolve(process.env.VASE_TESTNET_LAUNCHER_DIR);
  const manifest = JSON.parse(await readFile(join(launcher, 'manifest.json'), 'utf8'));
  assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  const home = await mkdtemp(join(tmpdir(), 'vase-testnet-extension-'));
  const context = await chromium.launchPersistentContext(home, {
    channel: 'chromium',
    args: ['--disable-extensions-except=' + launcher, '--load-extension=' + launcher],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const popup = await context.newPage();
    await popup.goto(new URL('index.html', worker.url()).href);
    const [page] = await Promise.all([
      context.waitForEvent('page'), popup.getByRole('link', { name: 'Open Vase testnet status' }).click(),
    ]);
    await page.waitForURL(vase.href);
    await page.getByText('Connected to the private Lotus V2 testnet.').waitFor();
    console.log('Chromium extension launched the same read-only checkpoint with no host permissions');
  } finally {
    await context.close();
    await rm(home, { recursive: true, force: true });
  }
}
