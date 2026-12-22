import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ChronikClient } from 'chronik-client';
import {
  LOTUS_REGTEST, decodeLotusAddress, decodeLotusTransaction, encodeLotusKeyhashAddress,
  lotusKeyhash, lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { chromium, devices } from 'playwright';
import QRCode from 'qrcode';
import { checkIdentity, chronikUrl, rpc } from '../scripts/lab-node.mjs';
import { formatXpi } from '../src/profile.js';

const identity = await checkIdentity();
const rpcOrder = identity.rpcGenesis === identity.chronikGenesis ? 'native' : 'reverse-native';
const site = `http://127.0.0.1:${Number(process.env.VITE_VASE_LIVE_PORT ?? 4181)}`;
const password = 'Disposable browser test password';
const chronik = new ChronikClient([chronikUrl]);
const launcher = process.env.VASE_TEST_LAUNCHER_DIR;
const browserOptions = { executablePath: process.env.VASE_CHROMIUM_PATH || undefined };
const deviceOptions = { ...devices['iPhone SE'], permissions: ['clipboard-read', 'clipboard-write'] };
const userData = launcher ? await mkdtemp(join(tmpdir(), 'vase-live-extension-')) : undefined;
const browser = launcher ? undefined : await chromium.launch(browserOptions);
let context;

async function openWallet() {
  if (!launcher) return context.newPage();
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const popup = await context.newPage();
  await popup.goto(worker.url().replace(/worker\.js$/, 'index.html'));
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    popup.getByRole('link', { name: 'Open Vase network wallet' }).click(),
  ]);
  await tab.waitForURL(new URL('/', site).href);
  await popup.close();
  return tab;
}

function destination(scalar) {
  const key = new Uint8Array(32);
  key[31] = scalar;
  const keyhash = lotusKeyhash(schnorr.getPublicKey(key));
  return { address: encodeLotusKeyhashAddress(LOTUS_REGTEST, keyhash) };
}

try {
  context = launcher ? await chromium.launchPersistentContext(userData, {
    ...browserOptions, ...deviceOptions, channel: 'chromium',
    args: [`--disable-extensions-except=${resolve(launcher)}`, `--load-extension=${resolve(launcher)}`],
  }) : await browser.newContext(deviceOptions);
  const page = await openWallet();
  page.on('pageerror', (error) => console.error(error));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const waitText = (selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 30_000 });

  assert.equal((await fetch(`${site}/api/v1/chronik/blockchain-info`)).status, 404);
  assert.equal((await fetch(`${site}/api/v1/chronik/broadcast-tx`, { method: 'POST', body: 'invalid' })).status, 403);
  assert.equal((await fetch(`${site}/api/v1/chronik/status`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);

  if (!launcher) await page.goto(site);
  await page.getByLabel('Wallet password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await button('Create wallet').click();
  await waitText('#live-balance', '0 XPI');
  await page.getByRole('heading', { name: 'Recent payments' }).waitFor();
  await page.getByText('No payments yet.', { exact: true }).waitFor();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await button('Receive').click();
  const compact = page.locator('.compact-address');
  await compact.waitFor();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const compactLayout = await compact.evaluate(row => {
    const middle = row.querySelector('.address-middle');
    const suffix = row.querySelector('.address-end');
    const bounds = row.getBoundingClientRect();
    return {
      middleClipped: middle.clientWidth > 16 && middle.clientWidth < middle.scrollWidth,
      ellipsis: getComputedStyle(middle).textOverflow,
      suffixVisible: suffix.getBoundingClientRect().right <= bounds.right + 1,
      suffix: suffix.textContent,
    };
  });
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await button('Show full address').click();
  const address = await page.getByLabel('Full receiving address').inputValue();
  assert.match(address, /^rxpi1p/);
  const receiveGeometry = async () => {
    const actionButtons = await page.locator('.receive-address .actions button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value));
      }));
    const qr = await page.locator('.qr-frame').boundingBox();
    return { actionButtons, qr: qr && [qr.x, qr.y, qr.width, qr.height].map((value) => Math.round(value)) };
  };
  const beforeCopy = await receiveGeometry();
  assert.deepEqual(compactLayout, {
    middleClipped: true, ellipsis: 'ellipsis', suffixVisible: true, suffix: address.slice(-8),
  });
  await page.getByRole('img', { name: 'QR code for the regtest receive address' }).waitFor();
  assert.equal(await button('Show QR code').count(), 0);
  await button('Copy address').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address);
  await page.getByRole('status').filter({ hasText: 'Address copied.' }).waitFor();
  assert.deepEqual(await receiveGeometry(), beforeCopy, 'copy feedback must not move Receive controls or QR');
  await button('Show shortened address').click();
  assert.deepEqual(await receiveGeometry(), beforeCopy, 'address disclosure must keep controls and QR in place');
  await button('Show full address').click();
  execFileSync(process.execPath, ['scripts/fund-live.mjs', address], { stdio: 'inherit' });
  await button('Back to balance').click();
  await button('Refresh balance').click();
  await button('Send').waitFor({ timeout: 30_000 });

  const initialMempool = await rpc('getrawmempool');
  const first = destination(15);
  const second = destination(23);
  await button('Send').click();
  await page.getByLabel('Recipient address').fill(first.address);
  await page.getByLabel('Amount in XPI').fill('1.2345678');
  await button('Review payment').click();
  await waitText('[role="alert"]', 'up to six decimal places');
  await page.getByLabel('Amount in XPI').fill('1.234567');
  await button('Review payment').click();
  await waitText('dd', formatXpi(1_234_567n));
  await button('Edit payment').click();
  assert.equal(await page.getByLabel('Recipient address').inputValue(), first.address);
  await page.getByLabel('Amount in XPI').fill('1.765432');
  await button('Review payment').click();
  await waitText('dd', formatXpi(1_765_432n));
  await button('Cancel').click();
  assert.deepEqual(await rpc('getrawmempool'), initialMempool);

  // A bare Lotus receive URI passes through the real browser QR pipeline.
  await page.evaluate(async (dataUrl) => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext('2d');
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = canvas.captureStream(12);
      const track = stream.getVideoTracks()[0];
      const draw = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(draw);
        else ctx.drawImage(image, 0, 0, 320, 320);
      }, 80);
      return stream;
    };
  }, await QRCode.toDataURL(`lotus:${first.address.toUpperCase()}`, { width: 320 }));
  await button('Scan a QR code').click();
  await page.getByRole('heading', { name: 'Send', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Recipient address').inputValue(), first.address);
  assert.equal(await page.getByLabel('Amount in XPI').inputValue(), '');

  async function sendAndMine(destination, amountXpi, value) {
    await page.getByLabel('Recipient address').fill(destination.address);
    await page.getByLabel('Amount in XPI').fill(amountXpi);
    await button('Review payment').click();
    await page.getByRole('heading', { name: 'Review payment' }).waitFor();
    assert.equal(await page.getByRole('definition').first().textContent(), 'Local Lotus regtest');
    assert.equal(await page.getByRole('definition').nth(1).textContent(), destination.address);
    const quotedFee = await page.getByRole('definition').nth(3).textContent();
    await page.getByRole('button', { name: /^Pay .+ XPI$/ }).click();
    await waitText('[role="status"]', 'Sent · Waiting for confirmation');
    const txid = await page.getByLabel('Transaction ID').inputValue();
    assert.match(txid, /^[0-9a-f]{64}$/);
    const rpcTxid = txid;
    const raw = hexToBytes(await rpc('getrawtransaction', [rpcTxid]));
    const transaction = decodeLotusTransaction(LOTUS_REGTEST, raw);
    const digest = lotusTransactionIdentities(LOTUS_REGTEST, transaction).txid;
    assert.equal(bytesToHex(rpcOrder === 'native' ? digest : digest.slice().reverse()), txid);
    assert.equal(transaction.outputs[0].value, value);
    const decoded = decodeLotusAddress(LOTUS_REGTEST, destination.address);
    assert.deepEqual(transaction.outputs[0].branches[0], decoded.value.root);
    const pending = await chronik.tx(rpcTxid);
    assert.equal(pending.block, undefined);
    const fee = pending.inputs.reduce((sum, input) => sum + input.sats, 0n)
      - pending.outputs.reduce((sum, output) => sum + output.sats, 0n);
    assert.equal(formatXpi(fee), quotedFee);
    assert.equal(fee, BigInt(raw.length));
    assert.equal(pending.outputs[0].sats, value);
    await waitText('dd', formatXpi(fee));

    await rpc('generatetoaddress', [1, address]);
    await button('Refresh payment status').click();
    await waitText('[role="status"]', 'Confirmed');
    assert.equal(await page.getByRole('definition').first().textContent(), 'Local Lotus regtest');
    assert.equal(await page.getByRole('link', { name: 'Open in private explorer' }).getAttribute('href'),
      `http://127.0.0.1:${Number(process.env.VITE_VASE_EXPLORER_PORT ?? 4182)}/#/transactions/by-id/${txid}`);
    await button('Copy explorer link').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
      await page.getByRole('link', { name: 'Open in private explorer' }).getAttribute('href'));
    const indexed = await chronik.tx(rpcTxid);
    assert.ok(indexed.block);
    assert.equal(await rpc('getrawtransaction', [rpcTxid, false, indexed.block.hash]), bytesToHex(raw));
    return { txid, bytes: raw.length, feeAtoms: Number(fee), amountAtoms: Number(value), blockHeight: indexed.block.height };
  }

  const receiptOne = await sendAndMine(first, '1.234567', 1_234_567n);
  await button('Back to balance').click();
  await button('Send').click();
  const receiptTwo = await sendAndMine(second, '2.345678', 2_345_678n);
  assert.notEqual(receiptOne.txid, receiptTwo.txid);

  await page.reload();
  await page.getByLabel('Wallet password', { exact: true }).fill(password);
  await button('Unlock wallet').click();
  await page.getByRole('region', { name: 'Recent payments' }).getByRole('button', { name: /^Sent 1 XPI/ }).waitFor();
  await button('All payments').click();
  await page.getByRole('heading', { name: 'Payments', exact: true }).waitFor();
  await page.getByRole('button', { name: /^Sent 1 XPI/ }).click();
  await waitText('[role="status"]', 'Confirmed');
  assert.equal(await page.getByLabel('Transaction ID').inputValue(), receiptOne.txid);
  assert.equal(await page.getByRole('definition').nth(1).textContent(), first.address);
  assert.equal(await page.getByRole('definition').nth(2).textContent(), '1.234567 XPI');
  await button('Back to payments').click();
  const heldReads = [];
  const holdReads = route => { heldReads.push(route); };
  await page.route('**/api/v1/chronik/**', holdReads);
  await button('Refresh payments').click();
  await waitText('[role="status"]', 'Refreshing payments… Showing the last loaded history.');
  const savedRow = page.getByRole('button', { name: /^Sent 1 XPI/ });
  assert.equal(await savedRow.isEnabled(), true);
  await savedRow.click();
  await page.getByRole('heading', { name: 'Payment details' }).waitFor();
  await button('Back to payments').click();
  await button('Back to balance').click();
  await button('Settings').click();
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  await Promise.all(heldReads.map(route => route.abort().catch(() => {})));
  await page.unroute('**/api/v1/chronik/**', holdReads);
  await button('Back to balance').click();
  await waitText('[role="status"]', 'Showing the last loaded payments.');
  assert.deepEqual(await rpc('getrawmempool'), initialMempool);
  console.log(JSON.stringify([receiptOne, receiptTwo]));
} finally {
  await context?.close();
  await browser?.close();
  if (userData) await rm(userData, { recursive: true, force: true });
}
