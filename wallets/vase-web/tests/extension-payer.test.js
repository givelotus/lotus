import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeLotusV2Transaction, encodeLotusV2Output, LOTUS_V2_REGTEST } from '@frank/nakamoto/lotus-v2';
import { lotusCommitmentOutput } from '#frank-lotus-commitment';
import { selectPayer } from '../extension/pop/payer.js';
import { quoteCommitment, selectLotusAccept } from '../extension/pop/wire.js';
import { fromHex, toHex, transactionSize } from '../extension/wallet/lotus.js';
import { payWithVault, vaultBalance } from '../extension/wallet/pay.js';
import { extensionVault } from '../extension/wallet/vault.js';
import { fakeChronik, memoryArea } from './extension-wallet-fixture.js';
import { b64json, keyhashPayTo, keyhashPayToRoot, lotusAccept, makeQuote } from './pop-fixture.js';

const chronikUrl = 'http://127.0.0.1:42458';
const password = 'correct horse battery';

async function setup() {
  const chronik = fakeChronik({ url: chronikUrl });
  const vault = extensionVault({ local: memoryArea(), session: memoryArea(), checkpointOf: () => chronik.checkpoint() });
  await vault.create({ password, chronikUrl });
  const wallet = { vault, chronik: () => chronik, pay: payWithVault };
  return { chronik, vault, wallet, record: await vault.publicRecord() };
}

/** x402-lotus C-20 step 9 over the decoded transaction (as in Frank's commitment test). */
function x402Accepts(outputs, vout, { pay, amt, commitment }) {
  const paid = outputs[vout];
  if (!paid || paid.burn || paid.tokenId || paid.stateRoot || paid.branches.length !== 1 || paid.paths.length !== 1) return 'not_native';
  if (toHex(paid.branches[0]) !== pay) return 'wrong_payee';
  if (paid.value < amt) return 'insufficient_amount';
  const words = outputs.filter(o => o.burn).flatMap(o => o.branches.map(toHex));
  return words.length === 1 && words[0] === commitment ? true : 'missing_commitment';
}

function challenge(amount = '1500') {
  const quote = makeQuote({ res: 'GET /api/fortune', amt: amount, pay: keyhashPayToRoot });
  const required = { x402Version: 2, error: 'payment_required', accepts: [lotusAccept({ quote, amount, to: keyhashPayTo })] };
  return selectLotusAccept(JSON.parse(Buffer.from(b64json(required), 'base64').toString()), { res: 'GET /api/fortune' });
}

test('Vase payer: ready only while the vault is unlocked', async () => {
  const { vault, wallet } = await setup();
  assert.equal((await selectPayer({}, fetch, wallet)).ready, true);
  await vault.lock();
  const locked = await selectPayer({}, fetch, wallet);
  assert.equal(locked.ready, false);
  assert.match(locked.reason, /locked/);
  assert.equal((await selectPayer({ demoPayer: true }, fetch, wallet)).id, 'demo-loopback');
});

test('Vase payer: builds payee, commitment and change outputs with the right amount and payee; x402 accepts it', async () => {
  const { chronik, wallet, record } = await setup();
  chronik.fund(record.receive.root, 10_000_000n);
  const choice = challenge();
  const payer = await selectPayer({}, fetch, wallet);
  const outpoint = await payer.pay({
    origin: 'http://127.0.0.1:8402', accepted: choice.accepted, payTo: choice.payTo, quote: choice.quote, network: choice.network,
    amountAtoms: choice.amountAtoms, commitment: choice.commitment,
  });
  assert.equal(outpoint.vout, 0);
  const sent = chronik.mempool.get(outpoint.txid);
  assert.ok(sent, 'broadcast under the TxID the payer returned');
  const [paid, burn, change] = sent.tx.outputs;
  assert.equal(sent.tx.outputs.length, 3);
  assert.equal(paid.value, 1500n);
  assert.equal(toHex(paid.branches[0]), keyhashPayToRoot);
  assert.deepEqual(paid.paths, [[0]]);
  assert.equal(burn.burn, true);
  assert.equal(burn.value, 0n);
  assert.deepEqual(burn.paths, []);
  assert.deepEqual(burn.branches.map(toHex), [quoteCommitment(choice.quote)]);
  // The commitment output is Frank's (#frank-lotus-commitment), byte for byte.
  assert.deepEqual(
    encodeLotusV2Output(burn),
    encodeLotusV2Output({ value: 0n, burn: true, branches: lotusCommitmentOutput(fromHex(choice.commitment, 32)).branches.map(b => fromHex(b, 32)), paths: [] }),
  );
  assert.equal(toHex(change.branches[0]), record.change.root);
  // Fee = inputs - outputs = the exact signed size at 1 atom/byte.
  const raw = fromHex(sent.raw);
  assert.equal(10_000_000n - 1500n - change.value, BigInt(raw.length));
  assert.equal(raw.length, transactionSize(1, [
    { kind: 'spendable', value: 0n, root: '00'.repeat(32) }, { kind: 'burn', value: 0n, branches: ['00'.repeat(32)] },
    { kind: 'spendable', value: 0n, root: '00'.repeat(32) },
  ]));
  assert.equal(x402Accepts(sent.tx.outputs, outpoint.vout, { pay: keyhashPayToRoot, amt: 1500n, commitment: choice.commitment }), true);
  assert.deepEqual(decodeLotusV2Transaction(LOTUS_V2_REGTEST, raw).outputs.length, 3);
});

test('Vase payer: refuses a commitment that is not the quote\'s, a non-regtest network and a locked vault', async () => {
  const { chronik, vault, wallet, record } = await setup();
  chronik.fund(record.receive.root, 10_000_000n);
  const choice = challenge();
  const payer = await selectPayer({}, fetch, wallet);
  const base = { accepted: choice.accepted, payTo: choice.payTo, quote: choice.quote, network: choice.network, amountAtoms: choice.amountAtoms };
  await assert.rejects(payer.pay({ ...base, commitment: '00'.repeat(32) }), /not the commitment/);
  await assert.rejects(payer.pay({ ...base, network: 'lotus:mainnet', commitment: choice.commitment }), /only on lotus:regtest/);
  // assetTransferMethod (alias paymentFlow) must be commitment, and the payer needs the entry to check it.
  const extra = choice.accepted.extra;
  await assert.rejects(payer.pay({ ...base, accepted: { ...choice.accepted, extra: { ...extra, assetTransferMethod: 'permit2' } }, commitment: choice.commitment }), /settles only by commitment/);
  await assert.rejects(payer.pay({ ...base, accepted: { ...choice.accepted, extra: { ...extra, paymentFlow: 'deferred' } }, commitment: choice.commitment }), /settles only by commitment/);
  await assert.rejects(payer.pay({ ...base, accepted: undefined, commitment: choice.commitment }), /needs the accepted/);
  await vault.lock();
  await assert.rejects(payer.pay({ ...base, commitment: choice.commitment }), /locked/);
  assert.equal(chronik.mempool.size, 0);
});

test('vault payments: claimed coins are not chosen twice; an unknown broadcast is resent, a refusal frees the coin', async () => {
  const { chronik, vault, record } = await setup();
  chronik.fund(record.receive.root, 5_000_000n);
  chronik.fund(record.receive.root, 4_000_000n);
  const pay = commitment => payWithVault({ vault, chronik, payeeRoot: keyhashPayToRoot, amountAtoms: 1500n, commitment });
  assert.deepEqual(await vaultBalance(vault, chronik), { balance: 9_000_000n, pending: 0 });

  const first = await pay('11'.repeat(32));
  // The transport fails: the bytes stay claimed and are not replaced by a new payment.
  chronik.failNext = true;
  await assert.rejects(pay('22'.repeat(32)), /outcome is unknown/);
  const claims = await vault.claims();
  assert.equal(claims.length, 2);
  const lost = claims[1].txid;
  assert.equal(chronik.mempool.has(lost), false);
  // Both coins are claimed now: nothing is left to pay with.
  await assert.rejects(pay('33'.repeat(32)), /Insufficient funds/);
  // That attempt reconciled first: the lost bytes were resent unchanged under their TxID.
  assert.equal(chronik.mempool.has(lost), true);
  assert.equal(chronik.mempool.has(first.txid), true);
  assert.deepEqual(await vaultBalance(vault, chronik), { balance: 0n, pending: 2 });

  // A refusal of bytes the node does not know frees their coin.
  const fresh = await setup();
  fresh.chronik.fund(fresh.record.receive.root, 5_000_000n);
  fresh.chronik.refuseNext = 'bad-txns-inputs-missingorspent';
  await assert.rejects(
    payWithVault({ vault: fresh.vault, chronik: fresh.chronik, payeeRoot: keyhashPayToRoot, amountAtoms: 1500n, commitment: '44'.repeat(32) }),
    /refused/,
  );
  assert.deepEqual(await fresh.vault.claims(), []);
});

test('Vase payer: pays entries naming assetTransferMethod "commitment" or the legacy paymentFlow alias', async () => {
  const { chronik, wallet, record } = await setup();
  chronik.fund(record.receive.root, 10_000_000n);
  chronik.fund(record.receive.root, 10_000_000n);
  const payer = await selectPayer({}, fetch, wallet);
  for (const alias of [{ assetTransferMethod: 'commitment' }, { paymentFlow: 'upfront' }]) {
    const choice = challenge();
    const accepted = { ...choice.accepted, extra: { ...choice.accepted.extra, ...alias } };
    const outpoint = await payer.pay({
      accepted, payTo: choice.payTo, quote: choice.quote, network: choice.network,
      amountAtoms: choice.amountAtoms, commitment: choice.commitment,
    });
    assert.ok(chronik.mempool.get(outpoint.txid), JSON.stringify(alias));
  }
});
