import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { webkit } from 'playwright';
import { testnetStatusEntry } from '../src/testnet-review-profile.js';

const profile = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const checkpoint = process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
assert.ok(profile);
assert.ok(process.env.VASE_SAFARI_EXTENSION_RESOURCES, 'Set the built extension resources directory.');
const resources = resolve(process.env.VASE_SAFARI_EXTENSION_RESOURCES);
const port = process.env.VITE_VASE_LIVE_PORT ?? '6891';
const origin = new URL(process.env.VASE_TESTNET_STATUS_ORIGIN ?? 'http://127.0.0.1:' + port);
const explorer = new URL(process.env.VASE_TESTNET_EXPLORER_ORIGIN ?? 'http://127.0.0.1:5092');
for (const target of [origin, explorer]) {
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.protocol, 'http:');
  assert.ok(!target.username && !target.password);
}
const expected = new URL(testnetStatusEntry(profile, checkpoint), origin);
const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8'));
assert.deepEqual(Object.keys(manifest).sort(), ['action', 'description', 'icons', 'manifest_version', 'name', 'version']);
assert.equal(manifest.action.default_popup, 'index.html');

const browser = await webkit.launch();
try {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const popup = await context.newPage();
  // Open the built resource in WebKit. Safari's extension host is qualified separately.
  await popup.goto(pathToFileURL(join(resources, manifest.action.default_popup)).href);
  await popup.getByText('Private testnet · Read-only status', { exact: true }).waitFor();
  const launch = popup.getByRole('link', { name: 'Open Vase testnet status' });
  assert.equal(await launch.getAttribute('href'), expected.href);
  await launch.focus();
  assert.ok(await launch.evaluate(link => link === document.activeElement));
  await popup.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const target = await launch.boundingBox();
  assert.ok(target && target.height >= 44 && target.width >= 44, 'The launcher needs a 44 px tap target.');
  assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'The popup must fit when text is enlarged.');
  const profileResponse = context.waitForEvent('response', response => (
    response.url() === new URL('/node-profile', origin).href && response.ok()
  ));
  const [status] = await Promise.all([popup.waitForEvent('popup'), launch.click()]);
  await status.waitForURL(expected.href);
  const observed = await (await profileResponse).json();
  assert.equal(observed.profileId, profile);
  assert.equal(observed.checkpoint.hash, checkpoint);
  await status.getByText('Connected to the private Lotus V2 testnet.').waitFor();
  await status.getByText('Wallet setup and payments require separate approval.', { exact: false }).waitFor();
  assert.equal(await status.locator('input[type=password]').count(), 0);
  const block = status.getByRole('link', { name: 'View this block in the explorer' });
  const blockId = observed.explorer.authoritative_anchor.block_id;
  assert.match(blockId, /^[a-f0-9]{64}$/);
  const blockUrl = new URL('#/blocks/' + blockId, explorer).href;
  assert.equal(await block.getAttribute('href'), blockUrl);
  await block.click();
  await status.waitForURL(blockUrl);
  await status.getByRole('heading', { name: 'Block', exact: true }).waitFor();
  await status.locator('#results').getByText(blockId, { exact: true }).first().waitFor();
  console.log(JSON.stringify({ profile, checkpoint, blockId, status: 'built Safari resources passed in WebKit' }));
} finally {
  await browser.close();
}
