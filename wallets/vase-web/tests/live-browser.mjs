import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ChronikClient } from 'chronik-client';
import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, decodeLotusV2Transaction, encodeLotusV2KeyhashAddress,
  lotusV2Keyhash, lotusV2TransactionIdentities,
} from '@frank/nakamoto/lotus-v2';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { chromium, devices } from 'playwright';
import QRCode from 'qrcode';
import { checkIdentity, chronikUrl, rpc } from '../scripts/lab-node.mjs';
import { formatXpi } from '../src/profile.js';

await checkIdentity();
const site = `http://127.0.0.1:${Number(process.env.VITE_VASE_LIVE_PORT ?? 4181)}`;
const password = 'Disposable browser test password';
const chronik = new ChronikClient([chronikUrl]);
const browser = await chromium.launch({ executablePath: process.env.VASE_CHROMIUM_PATH || undefined });

function destination(scalar) {
  const key = new Uint8Array(32);
  key[31] = scalar;
  const keyhash = lotusV2Keyhash(schnorr.getPublicKey(key));
  return { address: encodeLotusV2KeyhashAddress(LOTUS_V2_REGTEST, keyhash) };
}

try {
  const context = await browser.newContext({ ...devices['iPhone SE'], permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(error));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const waitText = (selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 30_000 });

  assert.equal((await fetch(`${site}/chronik/blockchain-info`)).status, 404);
  assert.equal((await fetch(`${site}/chronik/broadcast-tx`, { method: 'POST', body: 'invalid' })).status, 403);
  assert.equal((await fetch(`${site}/chronik/v2/status`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);

  await page.goto(site);
  await page.getByLabel('Wallet password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await button('Create wallet').click();
  await waitText('#live-balance', '0.00 XPI');
  await button('Receive').click();
  const address = await page.getByLabel('Disposable funding address').inputValue();
  assert.match(address, /^rxpi1p/);
  await page.getByRole('img', { name: 'QR code for the regtest receive address' }).waitFor();
  await button('Copy address').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address);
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

  // An uppercase nonfixture address passes through the same real browser QR pipeline.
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
  }, await QRCode.toDataURL(first.address.toUpperCase(), { width: 320 }));
  await button('Scan a QR code').click();
  await page.getByRole('heading', { name: 'Send', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Recipient address').inputValue(), first.address);

  async function sendAndMine(destination, amountXpi, value) {
    await page.getByLabel('Recipient address').fill(destination.address);
    await page.getByLabel('Amount in XPI').fill(amountXpi);
    await button('Review payment').click();
    await page.getByRole('heading', { name: 'Review payment' }).waitFor();
    assert.equal(await page.getByRole('definition').nth(1).textContent(), destination.address);
    const quotedFee = await page.getByRole('definition').nth(3).textContent();
    await button('Send payment').click();
    await waitText('[role="status"]', 'Accepted in mempool');
    const txid = await page.getByLabel('Transaction ID').inputValue();
    assert.match(txid, /^[0-9a-f]{64}$/);
    const rpcTxid = bytesToHex(hexToBytes(txid).reverse());
    const raw = hexToBytes(await rpc('getrawtransaction', [rpcTxid]));
    const transaction = decodeLotusV2Transaction(LOTUS_V2_REGTEST, raw);
    assert.equal(bytesToHex(lotusV2TransactionIdentities(LOTUS_V2_REGTEST, transaction).txid), txid);
    assert.equal(transaction.outputs[0].value, value);
    const decoded = decodeLotusV2Address(LOTUS_V2_REGTEST, destination.address);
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
    await button('Refresh receipt').click();
    await waitText('[role="status"]', 'Mined');
    assert.equal(await page.getByRole('link', { name: 'Open in private explorer' }).getAttribute('href'),
      `http://127.0.0.1:${Number(process.env.VITE_VASE_EXPLORER_PORT ?? 4182)}/#/transactions/by-id/${txid}`);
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
  await button('Payments').click();
  await page.getByRole('button', { name: new RegExp(first.address) }).click();
  await waitText('[role="status"]', 'Mined');
  assert.equal(await page.getByLabel('Transaction ID').inputValue(), receiptOne.txid);
  assert.equal(await page.getByRole('definition').nth(1).textContent(), first.address);
  assert.equal(await page.getByRole('definition').nth(2).textContent(), '1.234567 XPI');
  assert.deepEqual(await rpc('getrawmempool'), initialMempool);
  console.log(JSON.stringify([receiptOne, receiptTwo]));
} finally {
  await browser.close();
}
