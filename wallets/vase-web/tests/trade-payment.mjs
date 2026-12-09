import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ChronikClient } from 'chronik-client';
import { LOTUS_V2_REGTEST, decodeLotusV2Address, decodeLotusV2Transaction, lotusV2TransactionIdentities } from '@givelotus/nakamoto/lotus-v2';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };
import { parseLiveAmount } from '../src/live-payment.js';
import { formatXpi } from '../src/profile.js';

const PORT_KEYS = ['VASE_RPC_PORT', 'VASE_CHRONIK_PORT', 'VITE_VASE_LIVE_PORT', 'VITE_VASE_EXPLORER_PORT'];
const DEFAULT_LAB_PORTS = new Set([4181, 4182, 4191, 4192, 42457, 42458, 42557, 42558]);
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const reversed = (id) => Buffer.from(id, 'hex').reverse().toString('hex');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const status = (page, text) => page.getByRole('status').filter({ hasText: text });

export async function openTradePaymentProof() {
  const { VASE_CIRCULATION_BINARY: binary, LOTUS_TRADE_PAYMENT_EVIDENCE: evidence } = process.env;
  assert.ok(binary && evidence, 'Set VASE_CIRCULATION_BINARY and LOTUS_TRADE_PAYMENT_EVIDENCE');
  assert.ok(!process.env.VITE_VASE_TESTNET_REVIEW_PROFILE, 'Use the private regtest profile');
  const ports = PORT_KEYS.map((key) => Number(process.env[key]));
  assert.equal(new Set(ports).size, ports.length, 'Use distinct disposable loopback services');
  assert.ok(ports.every((port) => Number.isInteger(port) && port >= 1024 && port <= 65535 && !DEFAULT_LAB_PORTS.has(port)),
    'Use explicit ports outside the existing review labs');
  const binaryHash = createHash('sha256').update(await readFile(binary)).digest('hex');
  assert.equal(binaryHash, profile.observed_lotusd_sha256, 'Expected the retained regtest daemon binary');
  const { checkIdentity, chronikUrl, rpc } = await import('../scripts/lab-node.mjs');
  const { Client } = await import('../../../explorer/dist/client.js');
  const [, , vasePort, explorerPort] = ports;
  const vase = `http://127.0.0.1:${vasePort}/`;
  const explorerOrigin = `http://127.0.0.1:${explorerPort}`;
  const explorer = new Client(explorerOrigin);
  const chronik = new ChronikClient([chronikUrl]);

  async function freshChain() {
    const identity = await checkIdentity();
    assert.equal(identity.networkActive, false);
    assert.equal(identity.peerCount, 0);
    assert.deepEqual(await rpc('getpeerinfo'), []);
    assert.equal(identity.rpcGenesis, profile.genesis_rpc_hex);
    assert.equal(identity.chain.chainid, profile.signing_chain_id_hex);
    assert.equal(identity.rpcAfter.chain, 'regtest');
    assert.equal(identity.rpcAfter.blocks, 1, 'Use a fresh node with only the instance checkpoint mined');
    assert.deepEqual(await rpc('getrawmempool'), []);
    return identity;
  }

  async function requireVaseIdentity(identity) {
    const response = await fetch(new URL('/node-profile', vase), {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    assert.ok(response.ok, 'Expected the admitted Vase gateway');
    const observed = await response.json();
    assert.deepEqual(observed.checkpoint, identity.checkpoint, 'Vase gateway must match the disposable chain checkpoint');
    assert.deepEqual(observed.rpcAfter, identity.rpcAfter);
    assert.equal(observed.rpcGenesis, identity.rpcGenesis);
    assert.equal(observed.chain.chainid, identity.chain.chainid);
    assert.equal(observed.networkActive, false);
    assert.equal(observed.peerCount, 0);
  }

  const initial = await freshChain();
  await requireVaseIdentity(initial);
  const explorerBefore = await explorer.status(AbortSignal.timeout(10_000));
  assert.equal(explorerBefore.ready, true);
  assert.equal(explorerBefore.authoritative_anchor.block_id, reversed(initial.checkpoint.hash));
  assert.equal(explorerBefore.binding.profile_id, initial.snapshot.snapshot.profile_id);
  await mkdir(evidence, { recursive: true, mode: 0o700 });

  async function setupWallet(page) {
    if (page.url() !== vase) await page.goto(vase);
    const password = randomUUID();
    await page.getByLabel('Wallet password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);
    await button(page, 'Create wallet').click();
    await page.locator('#live-balance').filter({ hasText: /^0\.00 XPI$/ }).waitFor();
    await button(page, 'Receive').click();
    await button(page, 'Show full address').click();
    const address = await page.getByLabel('Full receiving address').inputValue();
    const decoded = decodeLotusV2Address(LOTUS_V2_REGTEST, address);
    assert.equal(decoded.ok && decoded.value.type, 1);
    await button(page, 'Back to balance').click();
    return { page, password, address, root: decoded.value.root };
  }

  async function sendFromVase(page, recipient, displayAmount, amountAtoms) {
    await button(page, 'Refresh balance').click();
    await page.locator('#live-balance').filter({ hasText: /^(?!0\.00 XPI$).+ XPI$/ }).waitFor();
    await button(page, 'Send').click();
    await page.getByLabel('Recipient address').fill(recipient);
    await page.getByLabel('Amount in XPI').fill(displayAmount);
    await button(page, 'Review payment').click();
    await page.getByRole('heading', { name: 'Review payment' }).waitFor();
    const definitions = page.getByRole('definition');
    assert.equal(await definitions.nth(2).textContent(), formatXpi(amountAtoms));
    const quotedFee = await definitions.nth(3).textContent();
    await page.getByRole('button', { name: /^Pay .+ XPI$/ }).click();
    await status(page, 'Sent · Waiting for confirmation').waitFor();
    const txid = await page.getByLabel('Transaction ID').inputValue();
    assert.match(txid, /^[a-f0-9]{64}$/);
    return { txid, quotedFee };
  }

  async function verifyPurchase({ buyerPage, seller, recipientAddress, amount, openSellerPayments, shareTradeReference, openReportedPayment }) {
    await buyerPage.waitForURL(vase);
    assert.equal(buyerPage.url(), vase, 'Expected the Vase popup opened from the board');
    assert.notEqual(buyerPage.context(), seller.page.context(), 'Seller and buyer require distinct wallets');
    assert.equal(recipientAddress, seller.address, 'Board payment address must belong to the seller wallet');
    const displayAmount = String(amount).trim().replace(/^Price ·\s+/u, '').replace(/\s+(?:test\s+)?XPI$/u, '');
    const amountAtoms = parseLiveAmount(displayAmount);
    const buyer = await setupWallet(buyerPage);
    assert.notEqual(buyer.address, seller.address);
    let sellerPage = await openSellerPayments();
    await sellerPage.getByText('No payments yet.', { exact: true }).waitFor();
    const identity = await freshChain();
    assert.equal(identity.checkpoint.hash, initial.checkpoint.hash);
    await requireVaseIdentity(identity);
    const funded = await rpc('generatetoaddress', [profile.coinbase_maturity_blocks + 1, buyer.address]);
    assert.equal(funded.length, profile.coinbase_maturity_blocks + 1);
    const { txid, quotedFee } = await sendFromVase(buyerPage, recipientAddress, displayAmount, amountAtoms);
    const rpcTxid = reversed(txid);
    const wire = await rpc('getrawtransaction', [rpcTxid]);
    const bytes = Uint8Array.from(Buffer.from(wire, 'hex'));
    const decoded = decodeLotusV2Transaction(LOTUS_V2_REGTEST, bytes);
    assert.equal(hex(lotusV2TransactionIdentities(LOTUS_V2_REGTEST, decoded).txid), txid);
    const outputs = decoded.outputs.flatMap((out, index) =>
      out.value === amountAtoms && hex(out.branches[0]) === hex(seller.root) ? [index] : []);
    assert.equal(outputs.length, 1, 'Expected one output with the seller’s native commitment and board amount');
    const [vout] = outputs;
    assert.deepEqual(await rpc('getrawmempool'), [rpcTxid]);
    const pending = await chronik.tx(rpcTxid);
    assert.equal(pending.block, undefined);
    assert.equal(pending.outputs[vout].sats, amountAtoms);
    const fee = pending.inputs.reduce((sum, input) => sum + input.sats, 0n)
      - pending.outputs.reduce((sum, out) => sum + out.sats, 0n);
    assert.equal(fee, BigInt(bytes.length));
    assert.equal(quotedFee, formatXpi(fee));

    const received = `Received ${formatXpi(amountAtoms)}`;
    await button(sellerPage, 'Refresh payments').click();
    await sellerPage.getByText('Incoming payments appear here after the network confirms them.', { exact: true }).waitFor();
    await status(sellerPage, 'Payment history is up to date.').waitFor();
    await sellerPage.getByText('No payments yet.', { exact: true }).waitFor();
    assert.equal(await sellerPage.getByRole('button').filter({ hasText: received }).count(), 0);

    let filter = sellerPage.getByRole('searchbox', { name: 'Find by transaction ID', exact: true });
    await filter.fill(txid);
    await status(sellerPage, 'No payment in this wallet matches that ID.').waitFor();

    const [block] = await rpc('generatetoaddress', [1, buyer.address]);
    const indexed = await chronik.tx(rpcTxid);
    assert.equal(indexed.block?.hash, block);
    assert.equal(indexed.outputs[vout].sats, amountAtoms);
    assert.equal(await rpc('getblockhash', [indexed.block.height]), block);
    const confirmed = await rpc('getrawtransaction', [rpcTxid, true, block]);
    assert.equal(confirmed.txid, rpcTxid);
    assert.equal(confirmed.hex, wire);
    assert.ok(confirmed.confirmations >= 1);
    assert.deepEqual(await rpc('getrawmempool'), []);
    await button(buyerPage, 'Refresh receipt').click();
    await status(buyerPage, /^Confirmed$/).waitFor();
    await buyerPage.screenshot({ path: join(evidence, 'buyer-mined.png'), fullPage: true });

    const refresh = button(sellerPage, 'Refresh payments');
    let incoming = sellerPage.getByRole('button').filter({ hasText: received });
    await refresh.click();
    await incoming.waitFor();
    await status(sellerPage, 'One matching payment.').waitFor();
    assert.equal(await filter.inputValue(), txid);

    const release = Promise.withResolvers();
    await sellerPage.route('**/api/v1/chronik/**', async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await refresh.focus();
      await Promise.all([
        sellerPage.waitForRequest('**/api/v1/chronik/**', { timeout: 5000 }),
        sellerPage.keyboard.press('Enter'),
      ]);
      await status(sellerPage, 'Checking for payments…').waitFor();
      assert.equal(await incoming.isDisabled(), true);
      // A queued activation must also be ignored even after reaching the event handler.
      await incoming.dispatchEvent('click');
      await sellerPage.getByRole('heading', { name: 'Payments', exact: true }).waitFor();
    } finally {
      release.resolve();
    }
    await status(sellerPage, 'Payment history is up to date.').waitFor();
    assert.ok(await refresh.evaluate(element => element === document.activeElement));
    await incoming.click();
    await status(sellerPage, /^Confirmed$/).waitFor();
    assert.equal(await sellerPage.getByLabel('Transaction ID').inputValue(), txid);
    await sellerPage.screenshot({ path: join(evidence, 'seller-received.png'), fullPage: true });

    const route = `/transactions/by-id/${txid}`;
    const record = await explorer.request(route, AbortSignal.timeout(10_000));
    assert.equal(record.data.location.block_id, reversed(block));
    assert.equal(record.data.location.height, String(indexed.block.height));
    const outpoint = await explorer.request(`/outputs/${txid}/${vout}`, AbortSignal.timeout(10_000), record.snapshot_token);
    assert.equal(outpoint.snapshot_token, record.snapshot_token);
    assert.equal(outpoint.data.creation.block_id, reversed(block));
    assert.equal(outpoint.data.value, String(amountAtoms));
    assert.equal(outpoint.data.branches[0], hex(seller.root));
    assert.equal(outpoint.data.spend, null);
    const explorerLink = sellerPage.getByRole('link', { name: 'Open in private explorer' });
    const explorerUrl = `${explorerOrigin}/#${route}`;
    assert.equal(await explorerLink.getAttribute('href'), explorerUrl);
    const [explorerPage] = await Promise.all([sellerPage.context().waitForEvent('page'), explorerLink.click()]);
    await explorerPage.waitForURL(explorerUrl);
    await explorerPage.getByRole('link', { name: `Transaction ID ${txid}` }).waitFor();
    await explorerPage.screenshot({ path: join(evidence, 'explorer-confirmed.png'), fullPage: true });

    const otherContext = await buyerPage.context().browser().newContext();
    let otherTxid;
    try {
      const otherBuyer = await setupWallet(await otherContext.newPage());
      assert.notEqual(otherBuyer.address, buyer.address);
      const funding = await rpc('generatetoaddress', [profile.coinbase_maturity_blocks + 1, otherBuyer.address]);
      assert.equal(funding.length, profile.coinbase_maturity_blocks + 1);
      ({ txid: otherTxid } = await sendFromVase(otherBuyer.page, recipientAddress, displayAmount, amountAtoms));
      assert.notEqual(otherTxid, txid);
      const [otherBlock] = await rpc('generatetoaddress', [1, otherBuyer.address]);
      const otherRecord = await chronik.tx(reversed(otherTxid));
      assert.equal(otherRecord.block?.hash, otherBlock);
      const otherWire = await rpc('getrawtransaction', [reversed(otherTxid), false, otherBlock]);
      const otherDecoded = decodeLotusV2Transaction(LOTUS_V2_REGTEST, Uint8Array.from(Buffer.from(otherWire, 'hex')));
      const otherIndex = otherDecoded.outputs.findIndex(({ value, branches }) =>
        value === amountAtoms && hex(branches[0]) === hex(seller.root));
      assert.notEqual(otherIndex, -1);
      assert.equal(otherRecord.outputs[otherIndex].sats, amountAtoms);
    } finally {
      await otherContext.close();
    }

    await button(sellerPage, 'Back to balance').click();
    await button(sellerPage, 'Refresh balance').click();
    await button(sellerPage, 'All payments').click();
    await filter.fill('');
    await incoming.nth(1).waitFor();
    assert.equal(await incoming.count(), 2);
    await sellerPage.screenshot({ path: join(evidence, 'same-price-history.png'), fullPage: true });

    const copyId = button(buyerPage, 'Copy transaction ID');
    // Exercise both browser clipboard responses without relying on host permissions.
    await buyerPage.evaluate(() => {
      navigator.clipboard.writeText = async value => { window.copiedTransactionId = value; };
    });
    await copyId.click({ timeout: 5000 });
    await status(buyerPage, 'Transaction ID copied.').waitFor();
    assert.equal(await buyerPage.evaluate(() => window.copiedTransactionId), txid);

    await buyerPage.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new Error('Clipboard permission denied'); };
    });
    await copyId.focus();
    await buyerPage.keyboard.press('Enter');
    await status(buyerPage, 'Transaction ID selected. Copy it to share.').waitFor();
    const suppliedId = await buyerPage.getByLabel('Transaction ID', { exact: true }).evaluate(field =>
      field.value.slice(field.selectionStart, field.selectionEnd));
    assert.equal(suppliedId, txid);
    assert.ok(await buyerPage.getByLabel('Transaction ID', { exact: true }).evaluate(field => document.activeElement === field));

    const reportedId = await shareTradeReference(suppliedId);
    assert.equal(reportedId, txid);
    if (openReportedPayment) {
      await sellerPage.getByText('Settings', { exact: true }).click();
      await button(sellerPage, 'Lock wallet').click();
      await sellerPage.close();
      sellerPage = await openReportedPayment(reportedId);
      filter = sellerPage.getByRole('searchbox', { name: 'Find by transaction ID', exact: true });
      await status(sellerPage, 'One matching payment.').waitFor();
      assert.equal(await filter.inputValue(), reportedId);
      incoming = sellerPage.getByRole('button').filter({ hasText: received });
      assert.equal(await incoming.count(), 1);
    }
    await filter.fill(reportedId.slice(0, 8));
    await status(sellerPage, 'Enter all 64 characters of the transaction ID.').waitFor();
    assert.equal(await incoming.count(), 0);
    await filter.fill('1'.repeat(64));
    await status(sellerPage, 'No payment in this wallet matches that ID.').waitFor();
    assert.equal(await incoming.count(), 0);
    await filter.fill(' ' + reportedId.toUpperCase() + ' ');
    await status(sellerPage, 'One matching payment.').waitFor();
    assert.equal(await incoming.count(), 1);
    await sellerPage.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    assert.equal(await sellerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const headingBox = await sellerPage.getByRole('heading', { name: 'Payments', exact: true }).boundingBox();
    const backBox = await button(sellerPage, 'Back to balance').boundingBox();
    assert.ok(backBox.x + backBox.width <= headingBox.x, 'Back control must leave room for the enlarged heading');
    await sellerPage.screenshot({ path: join(evidence, 'exact-payment.png'), fullPage: true });
    await incoming.focus();
    await sellerPage.keyboard.press('Enter');
    await status(sellerPage, /^Confirmed$/).waitFor();
    assert.equal(await sellerPage.getByLabel('Transaction ID', { exact: true }).inputValue(), suppliedId);
    await button(sellerPage, 'Back to balance').click();
    await button(sellerPage, 'All payments').click();
    await filter.fill('');
    await status(sellerPage, 'Showing all payments.').waitFor();
    assert.equal(await incoming.count(), 2);
    await filter.fill(otherTxid);
    await incoming.click();
    await status(sellerPage, /^Confirmed$/).waitFor();
    assert.equal(await sellerPage.getByLabel('Transaction ID', { exact: true }).inputValue(), otherTxid);

    const receipt = {
      status: 'passed',
      source_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      browser: { engine: buyerPage.context().browser().browserType().name(), version: buyerPage.context().browser().version() },
      daemon: { commit: profile.daemon, tree: profile.daemon_tree, sha256: binaryHash },
      network: { profile: profile.profile, index_profile: record.snapshot.profile_id, genesis: identity.rpcGenesis,
        signing_chain_id: identity.chain.chainid, checkpoint: identity.checkpoint.hash, peer_networking: identity.networkActive },
      payment: { recipient: recipientAddress, amount_atoms: Number(amountAtoms), fee_atoms: Number(fee), bytes: bytes.length,
        txid, rpc_txid: rpcTxid, vout, height: indexed.block.height, block_rpc: block },
      same_price_payment: { txid: otherTxid, amount_atoms: Number(amountAtoms) },
      rpc: { txid: confirmed.txid, block: confirmed.blockhash, confirmations: confirmed.confirmations, wire },
      chronik: { txid: indexed.txid, block: indexed.block, amount_atoms: Number(indexed.outputs[vout].sats) },
      explorer: { transaction: record.data, output: outpoint.data },
    };
    await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return receipt;
  }

  return { vase, setupWallet, sendFromVase, verifyPurchase };
}
