// ENGINE=webkit or ENGINE=chromium runs one browser; the default is both, one after the other.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { LOTUS_REGTEST, decodeLotusAddress } from '@givelotus/nakamoto/lotus';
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
  serviceEpoch: Buffer.from('responsive000000', 'utf8'),
  generation: 1n,
};
const protoCoverage = { complete: true, scope: 'canonical_confirmed', fromHeight: 0n, throughHeight: 2n };
const protoMeta = { snapshotToken: 'responsive-view', snapshot: protoSnapshot, coverage: protoCoverage };
const protoReply = (response, bytes) =>
  response.writeHead(200, { 'content-type': PROTOBUF_CONTENT_TYPE }).end(Buffer.from(bytes));
const incomingAddress = 'rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v';
const password = 'Disposable responsive wallet fixture';
const shop = 'http://localhost:42733';
const receipt = shop + '/r/' + Buffer.alloc(32, 9).toString('base64url');
const checkout = origin + '/send?' + new URLSearchParams({ to: incomingAddress, amount: '2.5', return: receipt });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.otf': 'font/otf', '.svg': 'image/svg+xml', '.png': 'image/png' };
let fixture;

/** Waits until the wallet has sent the request that `fixture[name]` holds back. */
async function requested(name) {
  const what = { coins: 'coins', history: 'history', discovery: 'used addresses', nextPage: 'second page of coins' }[name];
  let timer;
  await Promise.race([
    fixture[name].started.promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The wallet did not ask for its ${what} within 30 seconds.`)), 30_000);
    }),
  ]).finally(() => clearTimeout(timer));
}

const json = (response, value) =>
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, origin);
  if (pathname === '/send') {
    const shell = await readFile(resolve(output, 'index.html'));
    return response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store',
      'referrer-policy': 'no-referrer' }).end(shell);
  }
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
  // The node answers this way when its index is busy; the wallet retries it quietly at first.
  const staleView = () => {
    fixture.refused += 1;
    return response.writeHead(409, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: { code: 'stale_snapshot', message: 'stale_snapshot' } }));
  };
  if (fixture.stale === 'open' && pathname.startsWith('/api/v1/chronik/explorer/')) return staleView();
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
  if (pathname === '/api/v1/chronik/status') {
    const anchor = { blockId: protoSnapshot.tip, height: protoSnapshot.height };
    return protoReply(response, LotusProto.LotusStatusResponse.encode({
      ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
      ready: true, reason: 'ready',
      binding: { chainId: protoSnapshot.chainId, genesis: protoSnapshot.genesis, profileId: protoSnapshot.profileId },
      indexedAnchor: anchor, authoritativeAnchor: anchor,
      serviceEpoch: protoSnapshot.serviceEpoch, generation: protoSnapshot.generation, coverage: protoCoverage,
      feeRate: { atomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, height: 2n, blockId: protoSnapshot.tip }, dustLimitAtoms: 546n,
    }).finish());
  }
  if (pathname === '/api/v1/chronik/broadcast-tx') {
    fixture.broadcasts += 1;
    return response.writeHead(405).end();
  }
  if (/^\/api\/v1\/chronik\/branches\/(utxos|outputs)$/.test(pathname)) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const req = LotusProto.BranchQueryRequest.decode(Buffer.concat(chunks));
    const roots = req.anyBranch.map(root => toHex(root));
    if (fixture.stale === 'one' && pathname.endsWith('/utxos')) {
      fixture.stale = undefined;
      return staleView();
    }
    if (fixture.stale === 'coins' && pathname.endsWith('/utxos')) return staleView();
    const cursor = req.cursor;
    // The wallet looks for used addresses in one read of a whole window of them; every
    // other read names only the few it already uses.
    if (pathname.endsWith('/outputs') && roots.length > 20) {
      if (fixture.discovery) {
        fixture.discovery.started.resolve();
        await fixture.discovery.release.promise;
      }
      return protoReply(response, LotusProto.BranchQueryResponse.encode({
        ...protoMeta, exhausted: true, items: [], unconfirmedItems: [], nextCursor: '', postingReads: 0n, work: 0n,
      }).finish());
    }
    const control = pathname.endsWith('/utxos') ? fixture.coins : fixture.history;
    // Fund the wallet's own address. The payment-code lookup reads outputs of a
    // root every wallet shares, and can arrive first.
    if (!fixture.root && pathname.endsWith('/utxos')) [fixture.root] = roots;
    control.started.resolve();
    await control.release.promise;
    const txidBytes = fromHex((cursor ? '35' : '24').repeat(32));
    const items = roots.includes(fixture.root) ? [{
      record: {
        txid: txidBytes, outIdx: 0, value: BigInt(fixture.coinValue ?? '3000000'), flags: 0,
        tokenId: new Uint8Array(32), hasToken: false, hasState: false, isBurn: false, isLegacy: false,
        txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
        stateRoot: new Uint8Array(32), legacyScript: new Uint8Array(0),
        branches: [fromHex(fixture.root)], paths: [{ indices: [0] }],
        creation: { height: 1n, blockId: fromHex(blockOne), txIndex: fixture.coinbase ? 0 : 1, txid: txidBytes, txhash: txidBytes },
      },
      matchingPositions: [0],
    }] : [];
    if (control.failed) return response.writeHead(400).end();
    if (cursor && pathname.endsWith('/utxos') && fixture.nextPage) {
      fixture.nextPage.started.resolve();
      await fixture.nextPage.release.promise;
    }
    const next = items.length && !cursor ? 'continued' : '';
    return protoReply(response, LotusProto.BranchQueryResponse.encode({
      ...protoMeta, exhausted: !next, nextCursor: next, items, unconfirmedItems: [], postingReads: 0n, work: 0n,
    }).finish());
  }
  // The wallet works without live events and a price, so neither is served.
  if (!['/api/v1/chronik/ws', '/api/v1/oracle/rates'].includes(pathname)) fixture.unexpected.push(pathname);
  response.writeHead(404).end();
}).listen(port, '127.0.0.1');
await once(server, 'listening');

try {
  for (const engine of process.env.ENGINE ? [{ chromium, webkit }[process.env.ENGINE]] : [webkit, chromium]) {
    const browser = await engine.launch();
    const phase = () => ({ started: Promise.withResolvers(), release: Promise.withResolvers() });
    fixture = { coins: phase(), history: phase(), broadcasts: 0, unexpected: [] };
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      const errors = [];
      page.on('pageerror', failure => errors.push(failure.message));
      await page.route('https://wallet.lotus.net/**', route => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } }));
      const button = name => page.getByRole('button', { name, exact: true });
      const heading = name => page.getByRole('heading', { name, exact: true });
      const pay = page.getByTestId('send-primary-btn');
      const payReady = () => page.locator('[data-testid="send-primary-btn"]:enabled').waitFor();
      const manual = '1.234567';
      await page.goto(checkout);
      await page.getByLabel('Wallet password', { exact: true }).fill(password);
      await page.getByLabel('Confirm password', { exact: true }).fill(password);
      await button('Create wallet').click();
      await heading('Spendable balance').waitFor();
      assert.equal(page.url(), origin + '/send');
      await requested('coins');
      assert.equal(await button('Send').isEnabled(), true, 'Send is available while the UTXO response is held');
      assert.equal(await button('Receive').isEnabled(), true, 'Receive is available while the UTXO response is held');
      await button('Receive').click();
      await heading('Receive').waitFor();
      await page.locator('.receive-mode-toggle').getByText('Address', { exact: true }).click();
      await page.getByRole('img', { name: 'QR code for your Lotus receiving address' }).waitFor();
      await button('Show full').click();
      const address = await page.getByLabel('Full receiving address').inputValue();
      const decoded = decodeLotusAddress(LOTUS_REGTEST, address);
      assert.ok(decoded.ok);
      assert.equal(Buffer.from(decoded.value.root).toString('hex'), fixture.root);
      await button('Back to balance').click();
      await button('Send').click();
      await heading('Send').waitFor();
      await page.getByLabel('Amount in XPI').fill(manual);
      await page.getByLabel('Recipient contact or address').fill(incomingAddress);
      assert.equal(await pay.isEnabled(), false);
      fixture.coins.release.resolve();
      await requested('history');
      assert.equal(await pay.isEnabled(), false);
      fixture.history.release.resolve();
      await payReady();
      assert.equal(await page.getByLabel('Amount in XPI').inputValue(), manual, 'Refresh cannot overwrite the manual draft');
      assert.equal(await page.getByLabel('Recipient contact or address').inputValue(), incomingAddress);
      assert.equal(await pay.isEnabled(), true);
      await pay.click();
      await heading('Review payment').waitFor();
      assert.equal(fixture.broadcasts, 0);
      assert.deepEqual(fixture.unexpected, []);
      assert.equal(await page.locator('.return-notice').count(), 0, 'A manual draft never retains the checkout return capability');
      await button('Cancel').click();
      await heading('Spendable balance').waitFor();
      // Reload the same unlocked wallet with a changed chain snapshot and held
      // network pages. The old balance must be available before they resolve.
      const persisted = await page.evaluate(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith('vase-confirmed-coins:1:'));
        return { key, rows: JSON.parse(localStorage.getItem(key)) };
      });
      assert.equal(persisted.rows.length, 2);
      assert.deepEqual(Object.keys(persisted.rows[0]).sort(), ['outIdx', 'txid', 'value']);
      fixture = { coins: phase(), history: phase(), discovery: phase(), nextPage: phase(),
        broadcasts: 0, unexpected: [], coinValue: '2000000' };
      await page.goto(origin + '/');
      await page.getByLabel('Wallet password', { exact: true }).fill(password);
      await button('Unlock wallet').click();
      await requested('discovery');
      await page.locator('#live-balance').waitFor();
      assert.equal(await page.locator('#live-balance').textContent(), '6 XPI');
      fixture.discovery.release.resolve();
      await requested('coins');
      assert.equal(await page.locator('#live-balance').textContent(), '6 XPI');
      await button('Send').click();
      await page.getByLabel('Amount in XPI').fill(manual);
      await page.getByLabel('Recipient contact or address').fill(incomingAddress);
      assert.equal(await pay.isEnabled(), false);
      assert.equal(await button('Max').isEnabled(), false);
      assert.match(await page.locator('.send-balance').textContent(), /Last known:.*6 XPI/);
      fixture.coins.release.resolve();
      await requested('nextPage');
      assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), persisted.key), persisted.rows);
      assert.match(await page.locator('.send-balance').textContent(), /Last known:.*6 XPI/);
      fixture.nextPage.release.resolve();
      await requested('history');
      assert.match(await page.locator('.send-balance').textContent(), /Last known:.*6 XPI/);
      fixture.history.release.resolve();
      await page.locator('.send-balance', { hasText: /Spendable:.*4 XPI/ }).waitFor();
      await payReady();
      await button('Cancel').click();
      await heading('Spendable balance').waitFor();
      assert.equal(await page.locator('#live-balance').textContent(), '4 XPI');
      const updatedRows = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), persisted.key);
      assert.equal(updatedRows.length, 2);
      assert.ok(updatedRows.every(row => row.value === '2000000'));
      fixture = { coins: phase(), history: phase(), broadcasts: 0, unexpected: [] };
      fixture.coins.failed = true;
      await button('Refresh balance').click();
      await button('Send').click();
      await page.getByLabel('Amount in XPI').fill(manual);
      await page.getByLabel('Recipient contact or address').fill(incomingAddress);
      await requested('coins');
      fixture.coins.release.resolve();
      const failure = page.getByRole('alert');
      await failure.waitFor();
      assert.match(await failure.textContent(), /HTTP 400/);
      assert.match(await page.locator('.send-balance').textContent(), /Spendable:.*4 XPI/);
      assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), persisted.key), updatedRows);
      assert.equal(await page.getByLabel('Amount in XPI').inputValue(), manual);
      assert.equal(fixture.broadcasts, 0);
      assert.deepEqual(fixture.unexpected, []);
      assert.deepEqual(errors, []);

      // The same storage profile can switch to another vault. Never show the
      // previous wallet's balance before unlock or during the new wallet's sync.
      await page.goto(origin + '/');
      await heading('Unlock your wallet').waitFor();
      assert.equal(await page.locator('#live-balance').count(), 0);
      await page.getByText('Switch or reset wallet in this browser', { exact: true }).click();
      await page.getByLabel('Type ERASE to confirm').fill('ERASE');
      await button('Reset active wallet').click();
      // The reset empties the password field when it is done, so type once the new form is there.
      await page.getByLabel('Confirm password', { exact: true }).waitFor();
      fixture = { coins: phase(), history: phase(), broadcasts: 0, unexpected: [] };
      await page.getByLabel('Wallet password', { exact: true }).fill(password);
      await page.getByLabel('Confirm password', { exact: true }).fill(password);
      await button('Create wallet').click();
      await requested('coins');
      assert.equal(await page.locator('#live-balance').count(), 0);
      assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), persisted.key), updatedRows);
      fixture.coins.release.resolve();
      fixture.history.release.resolve();
      await page.locator('#live-balance').waitFor();

      // Mining rewards. A refresh that cannot finish keeps the last amount, says so, and
      // catches up without the person doing anything.
      const maturing = text => page.locator('#live-immature-balance', { hasText: text }).waitFor({ timeout: 40_000 });
      const banner = page.getByTestId('indexer-offline-banner');
      const open = () => {
        fixture = { coins: phase(), history: phase(), broadcasts: 0, unexpected: [], refused: 0, coinbase: true };
        fixture.coins.release.resolve();
        fixture.history.release.resolve();
      };
      open();
      await button('Refresh balance').click();
      await maturing('6 XPI');
      // One refused lookup is retried without a word.
      fixture.coinValue = '4000000';
      fixture.stale = 'one';
      await button('Refresh balance').click();
      await maturing('8 XPI');
      assert.equal(fixture.refused, 1);
      assert.equal(await banner.count(), 0);
      // Every lookup is refused while the wallet is open.
      fixture.coinValue = '5000000';
      fixture.stale = 'coins';
      await button('Refresh balance').click();
      await banner.waitFor({ timeout: 40_000 });
      await maturing('8 XPI');
      fixture.stale = undefined;
      await maturing('10 XPI');
      await banner.waitFor({ state: 'detached' });
      // Every lookup is refused while the wallet is being opened.
      open();
      fixture.coinValue = '6000000';
      fixture.stale = 'open';
      await page.goto(origin + '/');
      await page.getByLabel('Wallet password', { exact: true }).fill(password);
      await button('Unlock wallet').click();
      await maturing('10 XPI');
      await banner.waitFor({ timeout: 40_000 });
      fixture.stale = undefined;
      await maturing('12 XPI');
      await banner.waitFor({ state: 'detached' });
      await page.close();

      fixture = { coins: phase(), history: phase(), broadcasts: 0, unexpected: [] };
      const untouched = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await untouched.route('https://wallet.lotus.net/**', route => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } }));
      await untouched.goto(checkout);
      await untouched.getByLabel('Wallet password', { exact: true }).fill(password);
      await untouched.getByLabel('Confirm password', { exact: true }).fill(password);
      await untouched.getByRole('button', { name: 'Create wallet', exact: true }).click();
      fixture.coins.release.resolve();
      fixture.history.release.resolve();
      await untouched.getByRole('heading', { name: 'Review payment', exact: true }).waitFor();
      assert.equal(await untouched.locator('.full-address').textContent(), incomingAddress);
      assert.equal(await untouched.getByRole('definition').filter({ hasText: /^2\.50 XPI$/ }).count(), 1);
      assert.match(await untouched.locator('.return-notice').textContent(), /http:\/\/localhost:42733/);
      assert.equal(fixture.broadcasts, 0);
      assert.deepEqual(fixture.unexpected, []);
      console.log(`${engine.name()}: Cached balance renders before discovery and stays unchanged through partial UTXO reads; Send and Receive open during refresh. Manual navigation safely drops the pending checkout. An untouched checkout retains explicit review and the return origin, with zero broadcasts. A refresh that keeps failing is shown and recovers by itself.`);
    } finally {
      fixture.coins.release.resolve();
      fixture.history.release.resolve();
      fixture.discovery?.release.resolve();
      fixture.nextPage?.release.resolve();
      await browser.close();
    }
  }
} finally {
  server.closeAllConnections();
  server.close();
}
