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

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { profileId, checkpoint: observed, rpcAfter } = await (await page.request.get(new URL('/node-profile', vase).href)).json();
    assert.equal(profileId, build);
    assert.equal(observed.hash, checkpoint);
    assert.equal(rpcAfter.bestblockhash, tip);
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
    const refresh = page.getByRole('button', { name: 'Check connection' });
    await page.context().setOffline(true);
    await refresh.click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByText('Connected to the private Lotus V2 testnet.').count(), 0);
    await page.context().setOffline(false);
    await refresh.click();
    await page.getByText('Connected to the private Lotus V2 testnet.').waitFor();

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
