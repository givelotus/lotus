import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ChronikClient } from 'chronik-client';
import { LOTUS_V2_REGTEST, decodeLotusV2Transaction, lotusV2TransactionIdentities } from '@frank/nakamoto/lotus-v2';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { chromium } from 'playwright';
import { checkIdentity, chronikUrl, rpc } from '../scripts/lab-node.mjs';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

await checkIdentity();
const site = 'http://127.0.0.1:4181';
const chronik = new ChronikClient([chronikUrl]);
const browser = await chromium.launch({ executablePath: process.env.VASE_CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.error(error));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const waitText = (selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 30_000 });

  assert.equal((await fetch(`${site}/chronik/blockchain-info`)).status, 404);
  assert.equal((await fetch(`${site}/chronik/broadcast-tx`, { method: 'POST', body: 'invalid' })).status, 403);
  assert.equal((await fetch(`${site}/chronik/v2/status`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);

  await page.goto(site);
  await waitText('#live-balance', 'Spendable balance 0.00 XPI');
  const address = await page.getByLabel('Disposable funding address').inputValue();
  assert.match(address, /^rxpi1p/);
  execFileSync(process.execPath, ['scripts/fund-live.mjs', address], { stdio: 'inherit' });
  await button('Refresh balance').click();
  await button('Review 1 XPI payment').waitFor({ timeout: 30_000 });

  const mempool = await rpc('getrawmempool');
  await button('Review 1 XPI payment').click();
  await waitText('dd', '0.000287 XPI');
  await waitText('dd', '1.000287 XPI');
  await button('Cancel').click();
  assert.deepEqual(await rpc('getrawmempool'), mempool);

  await button('Review 1 XPI payment').click();
  await button('Send 1 XPI on regtest').click();
  await waitText('[role="status"]', 'Accepted in mempool');
  await waitText('dd', '0.000287 XPI');
  const txid = await page.getByLabel('Transaction ID').inputValue();
  assert.match(txid, /^[0-9a-f]{64}$/);
  const rpcTxid = bytesToHex(hexToBytes(txid).reverse());
  const raw = hexToBytes(await rpc('getrawtransaction', [rpcTxid]));
  assert.equal(raw.length, profile.observed_payment.bytes);
  const transaction = decodeLotusV2Transaction(LOTUS_V2_REGTEST, raw);
  assert.equal(bytesToHex(lotusV2TransactionIdentities(LOTUS_V2_REGTEST, transaction).txid), txid);
  assert.equal(transaction.outputs[0].value, 1_000_000n);
  const pending = await chronik.tx(rpcTxid);
  assert.equal(pending.block, undefined);
  const fee = pending.inputs.reduce((sum, input) => sum + input.sats, 0n)
    - pending.outputs.reduce((sum, output) => sum + output.sats, 0n);
  assert.equal(fee, 287n);
  assert.equal(pending.outputs[0].sats, 1_000_000n);

  await rpc('generatetoaddress', [1, address]);
  await button('Refresh receipt').click();
  await waitText('[role="status"]', 'Mined');
  const indexed = await chronik.tx(rpcTxid);
  assert.ok(indexed.block);
  assert.equal(await rpc('getrawtransaction', [rpcTxid, false, indexed.block.hash]), bytesToHex(raw));
  await page.reload();
  await waitText('[role="status"]', 'Mined');
  assert.equal(await page.getByLabel('Transaction ID').inputValue(), txid);
  assert.deepEqual(await rpc('getrawmempool'), mempool);
  console.log(JSON.stringify({ txid, rpcTxid, bytes: raw.length, feeAtoms: Number(fee),
    amountAtoms: 1_000_000, blockHeight: indexed.block.height, blockHash: indexed.block.hash }));
} finally {
  await browser.close();
}
