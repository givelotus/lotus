import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { CoreProto, LotusProto, PROTOBUF_CONTENT_TYPE, fromHex, toHex } from '@givelotus/chronik-client';
import { chromium, webkit } from 'playwright';
import { fixtureIdentity } from './connect-fixture.js';

const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 4181);
const origin = `http://127.0.0.1:${port}`;
const output = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');
const identity = fixtureIdentity();
const blockOne = Buffer.from(identity.checkpoint.hash, 'hex').reverse().toString('hex');
const protoSnapshot = {
  chainId: fromHex(identity.explorer.binding.chain_id),
  genesis: fromHex(identity.explorer.binding.genesis),
  profileId: fromHex(identity.explorer.binding.profile_id),
  tip: fromHex(identity.snapshot.snapshot.tip),
  height: 2n,
  serviceEpoch: Buffer.from('polish0000000000', 'utf8'),
  generation: 1n,
};
const protoCoverage = { complete: true, scope: 'canonical_confirmed', fromHeight: 0n, throughHeight: 2n };
const protoMeta = { snapshotToken: 'polish-view', snapshot: protoSnapshot, coverage: protoCoverage };
const protoReply = (response, bytes) =>
  response.writeHead(200, { 'content-type': PROTOBUF_CONTENT_TYPE }).end(Buffer.from(bytes));
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webmanifest': 'application/manifest+json',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const json = (response, value) =>
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, origin);
  if (pathname === '/' || pathname === '/live.html') {
    const shell = await readFile(resolve(output, 'index.html'));
    return response.writeHead(200, { 'content-type': 'text/html' }).end(shell);
  }
  if (/^\/(?:index\.html|sw\.js|lotus-icon\.png|(?:assets|icons)\/[\w.-]+|[\w-]+\.webmanifest)$/.test(pathname)) {
    const file = await readFile(resolve(output, '.' + pathname)).catch(() => null);
    if (!file) return response.writeHead(404).end();
    return response.writeHead(200, { 'content-type': types[extname(pathname)] ?? 'application/octet-stream' }).end(file);
  }
  if (pathname === '/node-profile') return json(response, identity);
  if (pathname === '/api/v1/chronik/explorer/blocks/by-height/1') {
    return protoReply(response, LotusProto.LotusBlockResponse.encode({
      ...protoMeta,
      block: {
        summary: {
          blockId: fromHex(blockOne), prevId: new Uint8Array(32), height: 1n,
          time: 0n, size: 0n, txCount: 1, status: 'confirmed', confirmations: 2n,
        },
        headerWire: new Uint8Array(0), bodyAvailability: 'complete', finality: 'none',
      },
    }).finish());
  }
  if (/^\/api\/v1\/chronik\/branches\/(utxos|outputs)$/.test(pathname)) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const req = LotusProto.BranchQueryRequest.decode(Buffer.concat(chunks));
    const root = toHex(req.anyBranch[0]);
    if (req.pageSize === 1) {
      return protoReply(response, LotusProto.BranchQueryResponse.encode({
        ...protoMeta, exhausted: true, items: [], unconfirmedItems: [], nextCursor: '', postingReads: 0n, work: 0n,
      }).finish());
    }
    const txidBytes = fromHex('24'.repeat(32));
    return protoReply(response, LotusProto.BranchQueryResponse.encode({
      ...protoMeta,
      exhausted: true,
      nextCursor: '',
      postingReads: 0n,
      work: 0n,
      unconfirmedItems: [],
      items: [{
        record: {
          txid: txidBytes,
          outIdx: 0,
          value: 50000000n,
          flags: 0,
          tokenId: new Uint8Array(32),
          hasToken: false,
          hasState: false,
          isBurn: false,
          isLegacy: false,
          txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
          stateRoot: new Uint8Array(32),
          legacyScript: new Uint8Array(0),
          branches: [fromHex(root)],
          paths: [{ indices: [0] }],
          creation: { height: 1n, blockId: fromHex(blockOne), txIndex: 1, txid: txidBytes, txhash: txidBytes },
        },
        matchingPositions: [0],
      }],
    }).finish());
  }
  response.writeHead(404).end();
}).listen(port, '127.0.0.1');
await once(server, 'listening');

/** Auto-lock, passkey unlock and the wallet password are under Account & Security, also without an account service. */
async function checkSecuritySettings(engine, width) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`${origin}/`);
    await page.getByLabel('Wallet password', { exact: true }).fill('Vase nav polish test pass');
    await page.getByLabel('Confirm password', { exact: true }).fill('Vase nav polish test pass');
    await page.getByRole('button', { name: 'Create wallet', exact: true }).click();
    await page.getByRole('heading', { name: 'Spendable balance', exact: true }).waitFor();
    const heading = (name) => page.getByRole('heading', { name, exact: true });
    const backToMore = async () => {
      await page.getByRole('button', { name: 'Back to More', exact: true }).click();
      await heading('More').waitFor();
    };
    const open = async (name) => {
      await page.locator('.more-row', { hasText: name }).click();
      await heading(name).waitFor();
    };

    await page.getByRole('button', { name: 'More', exact: true }).click();
    const row = page.locator('.more-row', { hasText: 'Account & Security' });
    assert.match(await row.locator('.more-row-subtitle').innerText(), /^Auto-lock\b.*password$/);
    await open('Account & Security');
    assert.equal(await page.getByTestId('lotus-wallet-record').count(), 0);
    if (process.env.VASE_NAV_SHOTS) await page.screenshot({ path: resolve(process.env.VASE_NAV_SHOTS, `security-${engine.name()}-${width}.png`), fullPage: true });
    const minutes = (value) => page.getByTestId(`auto-lock-${value}m`);
    const selected = async () => {
      for (const value of [5, 15, 30]) if ((await minutes(value).getAttribute('aria-checked') ?? await minutes(value).getAttribute('aria-selected') ?? await minutes(value).getAttribute('aria-pressed')) === 'true') return value;
      return null;
    };
    assert.equal(await selected(), 15);
    await minutes(5).click();
    assert.equal(await selected(), 5);
    if (await page.evaluate(() => 'credentials' in navigator && 'PublicKeyCredential' in window)) await heading('Passkey unlock').waitFor();

    // What was typed is gone once the screen is left, by its back button or by a tab.
    const password = page.getByLabel('Current wallet password', { exact: true });
    const openForm = () => page.getByText('Change local wallet password', { exact: true }).click();
    for (const leave of [backToMore, async () => {
      await page.getByRole('button', { name: 'History', exact: true }).click();
      await page.getByRole('button', { name: 'More', exact: true }).click();
    }]) {
      await openForm();
      await password.fill('not for later');
      await page.getByLabel(/^New wallet password/).fill('neither is this one');
      await page.getByLabel('Confirm new wallet password', { exact: true }).fill('nor this one here');
      await leave();
      await open('Account & Security');
      await openForm();
      assert.equal(await password.inputValue(), '');
      assert.equal(await page.getByLabel(/^New wallet password/).inputValue(), '');
      assert.equal(await page.getByLabel('Confirm new wallet password', { exact: true }).inputValue(), '');
      await openForm();
    }
    assert.equal(await selected(), 5);

    await openForm();
    await password.fill('Vase nav polish test pass');
    await page.getByLabel(/^New wallet password/).fill('Vase nav polish next pass');
    await page.getByLabel('Confirm new wallet password', { exact: true }).fill('Vase nav polish next pass');
    await page.getByTestId('local-pw-submit').click();
    await page.getByTestId('local-pw-status').filter({ hasText: 'password updated' }).waitFor();

    await backToMore();
    await open('Recovery & Backup');
    await heading('Back up this wallet').waitFor();
    await heading('Restore a wallet').waitFor();
    for (const name of ['Auto-lock', 'Passkey unlock', 'Wallet password']) assert.equal(await heading(name).count(), 0, `${name} moved to Account & Security`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    console.log(`${engine.name()} ${width}: security settings verified.`);
  } finally {
    await browser.close();
  }
}

try {
  for (const engine of [chromium, webkit]) for (const width of [390, 1280]) await checkSecuritySettings(engine, width);
} catch (error) {
  server.closeAllConnections();
  server.close();
  throw error;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(`${origin}/`);
  await page.getByLabel('Wallet password', { exact: true }).fill('Vase nav polish test pass');
  await page.getByLabel('Confirm password', { exact: true }).fill('Vase nav polish test pass');
  await page.getByRole('button', { name: 'Create wallet', exact: true }).click();
  await page.getByRole('heading', { name: 'Spendable balance', exact: true }).waitFor();

  // 1. Pinned top header
  const headerPos = await page.locator('.wallet-header').evaluate((el) => {
    const style = getComputedStyle(el);
    return { position: style.position, top: style.top };
  });
  assert.equal(headerPos.position, 'sticky');
  assert.equal(headerPos.top, '0px');

  // 2. Single-row 5-item bottom tab bar with compact square buttons
  const navButtons = page.locator('.vase-nav .nav-item');
  assert.equal(await navButtons.count(), 5);
  const labels = await navButtons.locator('.nav-label').allTextContents();
  assert.deepEqual(labels, ['History', 'Send', 'Receive', 'Contacts', 'More']);
  const boxes = await navButtons.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  }));
  const firstY = boxes[0].y;
  for (const box of boxes) {
    assert.ok(Math.abs(box.y - firstY) <= 1, `All 5 bottom nav tabs must share one row (got ${JSON.stringify(boxes)})`);
    assert.ok(box.width <= 64 && box.height <= 56, `Tab button should be compact/square (got ${JSON.stringify(box)})`);
  }

  // 3. Grouped More menu & sub-screens with Back -> More
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('heading', { name: 'More', exact: true }).waitFor();
  assert.ok((await page.locator('.more-group').count()) >= 3);

  const subChecks = [
    { row: /Browser extensions/, heading: 'Browser extensions' },
    { row: /Shipping & Contact/, heading: 'Shipping & Contact' },
    { row: /Account & Security/, heading: 'Account & Security' },
    { row: /Recovery & Backup/, heading: 'Recovery & Backup' },
    { row: /Network & Server/, heading: 'Network & Server' },
  ];
  for (const { row, heading } of subChecks) {
    await page.locator('.more-row', { hasText: row }).click();
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Back to More', exact: true }).click();
    await page.getByRole('heading', { name: 'More', exact: true }).waitFor();
  }

  // 4. Upfront App installation instructions when beforeinstallprompt is absent (no dead button)
  await page.locator('.more-row', { hasText: /App installation/ }).click();
  await page.getByRole('heading', { name: 'App installation', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Install app', exact: true }).count(), 0);
  const installText = await page.locator('.install-instructions-inline').textContent();
  assert.ok(installText && installText.trim().length > 10, 'Install instructions should render upfront');
  await page.getByRole('button', { name: 'Back to More', exact: true }).click();

  // 5. Mining component stays mounted across tab switches (background persistence)
  await page.locator('.more-row', { hasText: /Mine/ }).click();
  await page.getByRole('heading', { name: 'Mine', exact: true }).waitFor();
  await page.locator('.wallet-mining').waitFor();
  await page.locator('.wallet-mining').evaluate((el) => { el.dataset.persistToken = 'alive-across-tabs'; });
  await page.getByRole('button', { name: 'Back to More', exact: true }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  await page.getByRole('button', { name: 'Contacts', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('.more-row', { hasText: /Mine/ }).click();
  const persistedToken = await page.locator('.wallet-mining').evaluate((el) => el.dataset.persistToken);
  assert.equal(persistedToken, 'alive-across-tabs', 'WalletMining must remain mounted across tab switches');

  // 6. Receive: QR code visible near top above address and above bottom nav
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  await page.getByRole('heading', { name: 'Receive', exact: true }).waitFor();
  await page.locator('img.qr').waitFor();
  const [qrBox, addrBox, railBox] = await Promise.all([
    page.locator('img.qr').boundingBox(),
    page.locator('.address-value').boundingBox(),
    page.locator('.vase-rail').boundingBox(),
  ]);
  assert.ok(qrBox.y < addrBox.y, 'QR code must appear above the receiving address');
  assert.ok(qrBox.y + qrBox.height <= railBox.y, 'QR code must be visible above the bottom tab bar');

  // 7. Send: borderless amount input and full keypad + Review payment clear of bottom nav
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('heading', { name: 'Send', exact: true }).waitFor();
  const amountBorder = await page.locator('#live-amount').evaluate((el) => getComputedStyle(el).borderTopWidth);
  assert.equal(amountBorder, '0px', 'Send amount input must be borderless');
  const payBtn = page.getByTestId('send-primary-btn');
  await payBtn.scrollIntoViewIfNeeded();
  const payBox = await payBtn.boundingBox();
  assert.ok(payBox.y + payBox.height <= railBox.y, 'The Send screen action must clear the bottom tab bar');

  assert.deepEqual(errors, []);
  console.log('chromium: Pinned header, 5-tab compact bottom bar, grouped More menu & sub-screens, upfront install instructions, persistent mining mount, Receive QR above fold, and Send layout verified.');
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
