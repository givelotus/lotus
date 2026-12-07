// Run against a fresh peer-disabled Vase lab and its pinned Explorer, bootstrapped to height 1.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ChronikClient } from 'chronik-client';
import { LOTUS_V2_REGTEST, decodeLotusV2Address, decodeLotusV2Transaction, lotusV2TransactionIdentities } from '@frank/nakamoto/lotus-v2';
import { chromium, devices } from 'playwright';
import { Client, PinnedView } from '../../../explorer/dist/client.js';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };
import { checkIdentity, chronikUrl, rpc } from '../scripts/lab-node.mjs';
import { formatXpi } from '../src/profile.js';
import { formatWholeXpi } from '../src/display-xpi.js';

const { VASE_CIRCULATION_BINARY: binary, VASE_CIRCULATION_EVIDENCE: evidence } = process.env;
const ports = ['VASE_RPC_PORT', 'VASE_CHRONIK_PORT', 'VITE_VASE_LIVE_PORT', 'VITE_VASE_EXPLORER_PORT']
  .map((key) => Number(process.env[key]));
assert.ok(binary && evidence, 'Set VASE_CIRCULATION_BINARY and VASE_CIRCULATION_EVIDENCE');
assert.equal(new Set(ports).size, ports.length, 'Use distinct disposable loopback services');
assert.ok(ports.every((port) => Number.isInteger(port) && port >= 1024 && port <= 65535));
assert.ok(ports.every((port) => ![4181, 4182, 4191, 4192, 42457, 42458, 42557, 42558].includes(port)),
  'Use fresh ports outside the private lab defaults and existing integrated review');
const [, , vasePort, explorerPort] = ports;
const vaseOrigin = `http://127.0.0.1:${vasePort}`;
const explorerOrigin = `http://127.0.0.1:${explorerPort}`;
const password = 'Disposable circulation test password';
const chronik = new ChronikClient([chronikUrl]);
const explorer = new Client(explorerOrigin);
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const rpcOrder = (wireId) => Buffer.from(wireId, 'hex').reverse().toString('hex');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const waitText = (page, selector, hasText) => page.locator(selector).filter({ hasText }).waitFor({ timeout: 30_000 });
const archive = (file, value) => writeFile(join(evidence, file), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

const binaryHash = createHash('sha256').update(await readFile(binary)).digest('hex');
assert.equal(binaryHash, profile.observed_lotusd_sha256, 'Expected the retained regtest daemon binary');
const identity = await checkIdentity();
assert.equal(identity.rpcGenesis, profile.genesis_rpc_hex);
assert.equal(identity.chain.chainid, profile.signing_chain_id_hex);
assert.equal(identity.rpcAfter.blocks, 1, 'Start from a fresh chain after mining only the lab checkpoint');
assert.deepEqual(await rpc('getrawmempool'), []);

const browser = await chromium.launch({ executablePath: process.env.VASE_CHROMIUM_PATH || undefined });

async function newWallet() {
  const context = await browser.newContext(devices['iPhone SE']);
  const page = await context.newPage();
  await page.goto(`${vaseOrigin}/live.html`);
  await page.getByLabel('Wallet password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await button(page, 'Create wallet').click();
  await waitText(page, '#live-balance', /^0 XPI$/);
  await button(page, 'Receive').click();
  await button(page, 'Show full address').click();
  const address = await page.getByLabel('Full receiving address').inputValue();
  const decoded = decodeLotusV2Address(LOTUS_V2_REGTEST, address);
  assert.equal(decoded.ok && decoded.value.type, 1);
  await button(page, 'Back to balance').click();
  return { page, address, root: decoded.value.root };
}

async function received(wallet, payment, screenshot) {
  await button(wallet.page, 'Refresh balance').click();
  await waitText(wallet.page, '#live-balance', formatXpi(BigInt(payment.amount_atoms)));
  await button(wallet.page, 'All payments').click();
  await wallet.page.getByRole('button', { name: new RegExp(`^Received ${formatWholeXpi(BigInt(payment.amount_atoms))}`) }).click();
  await waitText(wallet.page, '[role="status"]', /^Confirmed$/);
  assert.equal(await wallet.page.getByLabel('Transaction ID').inputValue(), payment.txid);
  await wallet.page.screenshot({ path: join(evidence, screenshot), fullPage: true });
}

async function pay(sender, recipient, value, minerAddress, label) {
  const { page } = sender;
  await button(page, 'Send').click();
  await page.getByLabel('Recipient address').fill(recipient.address);
  await page.getByLabel('Amount in XPI').fill(formatXpi(value).split(' ')[0]);
  await button(page, 'Review payment').click();
  await page.getByRole('heading', { name: 'Review payment' }).waitFor();
  const feeQuote = await page.getByRole('definition').nth(3).textContent();
  await page.getByRole('button', { name: /^Pay .+ XPI$/ }).click();
  await waitText(page, '[role="status"]', 'Sent · Waiting for confirmation');
  const txid = await page.getByLabel('Transaction ID').inputValue();
  assert.match(txid, /^[0-9a-f]{64}$/);
  const rpcId = rpcOrder(txid);
  const wire = await rpc('getrawtransaction', [rpcId]);
  const bytes = Uint8Array.from(Buffer.from(wire, 'hex'));
  const tx = decodeLotusV2Transaction(LOTUS_V2_REGTEST, bytes);
  assert.equal(hex(lotusV2TransactionIdentities(LOTUS_V2_REGTEST, tx).txid), txid);
  const matchingOutputs = tx.outputs.flatMap((out, index) =>
    out.value === value && hex(out.branches[0]) === hex(recipient.root) ? [index] : []);
  assert.equal(matchingOutputs.length, 1, 'Locate the unique output with the recipient commitment and exact amount');
  const [vout] = matchingOutputs;
  assert.deepEqual(await rpc('getrawmempool'), [rpcId]);
  const pending = await chronik.tx(rpcId);
  assert.equal(pending.block, undefined);
  assert.equal(pending.outputs[vout].sats, value);
  const fee = pending.inputs.reduce((sum, input) => sum + input.sats, 0n)
    - pending.outputs.reduce((sum, out) => sum + out.sats, 0n);
  assert.equal(fee, BigInt(bytes.length));
  assert.equal(feeQuote, formatXpi(fee));

  const [minedBlock] = await rpc('generatetoaddress', [1, minerAddress]);
  await button(page, 'Refresh receipt').click();
  await waitText(page, '[role="status"]', /^Confirmed$/);
  assert.equal(await page.getByRole('link', { name: 'Open in private explorer' }).getAttribute('href'),
    `${explorerOrigin}/#/transactions/by-id/${txid}`);
  const indexed = await chronik.tx(rpcId);
  assert.equal(indexed.block?.hash, minedBlock);
  assert.equal(indexed.outputs[vout].sats, value);
  assert.equal(await rpc('getblockhash', [indexed.block.height]), minedBlock);
  const confirmed = await rpc('getrawtransaction', [rpcId, true, minedBlock]);
  assert.equal(confirmed.txid, rpcId);
  assert.equal(confirmed.hex, wire);
  assert.ok(confirmed.confirmations >= 1);
  await page.screenshot({ path: join(evidence, `${label}-mined.png`), fullPage: true });
  return {
    payment: { txid, rpc_txid: rpcId, vout, amount_atoms: Number(value), fee_atoms: Number(fee), bytes: bytes.length,
      height: indexed.block.height, block_rpc: minedBlock },
    confirmed,
  };
}

try {
  const a = await newWallet();
  const b = await newWallet();
  const c = await newWallet();
  assert.equal(new Set([a.address, b.address, c.address]).size, 3);
  const funded = await rpc('generatetoaddress', [profile.coinbase_maturity_blocks + 1, a.address]);
  assert.equal(funded.length, profile.coinbase_maturity_blocks + 1);
  await button(a.page, 'Refresh balance').click();
  await waitText(a.page, '#live-balance', /^(?!0 XPI$).+ XPI$/);
  for (const wallet of [b, c]) {
    await button(wallet.page, 'Refresh balance').click();
    await waitText(wallet.page, '#live-balance', /^0 XPI$/);
  }

  const { payment: ab, confirmed: rpcAb } = await pay(a, b, 12_500_000n, a.address, 'a-to-b');
  await received(b, ab, 'b-received.png');
  const rpcAvailable = await rpc('gettxout', [ab.rpc_txid, ab.vout, false]);
  assert.ok(rpcAvailable?.confirmations >= 1);
  assert.equal((await chronik.tx(ab.rpc_txid)).outputs[ab.vout].spentBy, undefined);
  const outpointRoute = `/outputs/${ab.txid}/${ab.vout}`;
  const unspent = await explorer.request(outpointRoute, AbortSignal.timeout(10_000));
  assert.equal(unspent.data.value, String(ab.amount_atoms));
  assert.equal(unspent.data.spend, null);
  assert.equal(unspent.data.creation.block_id, rpcOrder(ab.block_rpc));

  await button(b.page, 'Back to balance').click();
  const { payment: bc, confirmed: rpcBc } = await pay(b, c, 5_000_000n, a.address, 'b-to-c');
  await received(c, bc, 'c-received.png');
  assert.equal(rpcBc.vin.length, 1);
  assert.deepEqual([rpcBc.vin[0].txid, rpcBc.vin[0].vout], [ab.rpc_txid, ab.vout]);
  assert.equal(await rpc('gettxout', [ab.rpc_txid, ab.vout, false]), null);
  const chronikAb = await chronik.tx(ab.rpc_txid);
  const chronikBc = await chronik.tx(bc.rpc_txid);
  assert.deepEqual(chronikAb.outputs[ab.vout].spentBy, { txid: bc.rpc_txid, outIdx: 0 });
  assert.equal(chronikBc.inputs.length, 1);
  assert.deepEqual(chronikBc.inputs[0].prevOut, { txid: ab.rpc_txid, outIdx: ab.vout });
  assert.equal(chronikBc.inputs[0].sats, BigInt(ab.amount_atoms));

  const snapshot = new PinnedView(explorer, AbortSignal.timeout(15_000));
  const abView = await snapshot.get(`/transactions/by-id/${ab.txid}`);
  const bcView = await snapshot.get(`/transactions/by-id/${bc.txid}`);
  for (const [view, payment] of [[abView, ab], [bcView, bc]]) {
    assert.equal(view.data.location.height, String(payment.height));
    assert.equal(view.data.location.block_id, rpcOrder(payment.block_rpc));
  }
  const spent = await snapshot.get(outpointRoute);
  assert.equal(spent.data.spend.input_index, '0');
  assert.equal(spent.data.spend.transaction.txid, bc.txid);
  assert.equal(spent.data.spend.transaction.block_id, bcView.data.location.block_id);
  const inputs = await snapshot.get(`/transactions/by-id/${bc.txid}/inputs`);
  assert.equal(inputs.data.items.length, 1);
  const [{ prev_txid, prev_index, resolved_coin }] = inputs.data.items;
  assert.deepEqual([prev_txid, prev_index], [ab.txid, String(ab.vout)]);
  assert.equal(resolved_coin.output.value, String(ab.amount_atoms));
  assert.equal(abView.snapshot.tip, rpcOrder(await rpc('getbestblockhash')));
  assert.deepEqual(await rpc('getrawmempool'), []);

  const explorerPage = await browser.newPage();
  await explorerPage.goto(`${explorerOrigin}/#${outpointRoute}`);
  const spendLink = explorerPage.getByRole('link', { name: `Spending transaction ${bc.txid}` });
  await spendLink.waitFor({ timeout: 30_000 });
  assert.equal(await spendLink.getAttribute('href'), `#/transactions/by-id/${bc.txid}`);
  await explorerPage.screenshot({ path: join(evidence, 'explorer-spend-edge.png'), fullPage: true });

  await archive('rpc-transactions.json', { a_to_b: rpcAb, b_to_c: rpcBc, available_before: rpcAvailable, available_after: null });
  await archive('explorer-transactions.json', { a_to_b: abView, b_to_c: bcView, unspent, spent, b_to_c_inputs: inputs });
  await archive('chronik-spend.json', {
    a_to_b: { block: chronikAb.block, spent_by: chronikAb.outputs[ab.vout].spentBy },
    b_to_c: { block: chronikBc.block, input: chronikBc.inputs[0].prevOut, input_atoms: Number(chronikBc.inputs[0].sats) },
  });
  const receipt = {
    status: 'passed', browser: browser.version(),
    source_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    daemon: { commit: profile.daemon, tree: profile.daemon_tree, sha256: binaryHash },
    network: { name: identity.rpcAfter.chain, wallet_fixture: profile.profile, genesis: identity.rpcGenesis,
      signing_chain_id: identity.chain.chainid,
      checkpoint: identity.checkpoint, index_profile: identity.snapshot.snapshot.profile_id, peer_networking: identity.networkActive },
    ports: { rpc: ports[0], chronik: ports[1], vase: vasePort, explorer: explorerPort },
    wallets: { a: a.address, b: b.address, c: c.address },
    a_to_b: ab, b_to_c: bc, spend_edge: { txid: ab.txid, vout: ab.vout, spent_by: bc.txid, input: 0 },
  };
  await archive('receipt.json', receipt);
  console.log(JSON.stringify(receipt));
} finally {
  await browser.close();
}
