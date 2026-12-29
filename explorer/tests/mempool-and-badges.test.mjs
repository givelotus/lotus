import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Client } from '../dist/client.js';
import { networkAnalytics } from '../dist/analytics.js';
import {
  formatFeeRate,
  mempoolOverviewCard,
  mempoolStripCard,
  outputBadges,
  parseMempool,
  recentBlockActivity,
  setStripMempool,
  transactionFinalityBadge,
} from '../dist/records.js';
import { block, envelope, price, stats } from './analytics-fixtures.mjs';

const h = '12'.repeat(32);
const x = '34'.repeat(32);
const spendTxid = '56'.repeat(32);
const token = '78'.repeat(32);
const rootA = 'aa'.repeat(32);
const rootB = 'bb'.repeat(32);
const rootC = 'cc'.repeat(32);

function setupDom() {
  const win = new Window({ url: 'http://127.0.0.1:9090/#/network' });
  win.document.body.innerHTML = '<p class="network-label">TESTNET · LOTUS</p><main></main>';
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.location = win.location;
  return win;
}

const wait = async (predicate) => {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(predicate(), 'Timed out waiting for condition');
};

test('parseMempool and formatFeeRate validate wire strings and format drops/kB or XPI/kB', () => {
  assert.equal(parseMempool(null), null);
  assert.equal(parseMempool(undefined), null);
  assert.equal(parseMempool([]), null);
  assert.equal(parseMempool({ tx_count: '-1', bytes: '10', min_fee_per_kb_atoms: '1000' }), null);
  assert.deepEqual(
    parseMempool({ tx_count: '14', bytes: '43520', min_fee_per_kb_atoms: '1000' }),
    { tx_count: '14', bytes: '43520', min_fee_per_kb_atoms: '1000' },
  );

  assert.equal(formatFeeRate('0'), '0 drops/kB');
  assert.equal(formatFeeRate('1000'), '1,000 drops/kB');
  assert.equal(formatFeeRate('250000'), '250,000 drops/kB');
  assert.equal(formatFeeRate('1000000'), '1 XPI/kB');
  assert.equal(formatFeeRate('1250000'), '1.25 XPI/kB');
  assert.equal(formatFeeRate('2500000000'), '2,500 XPI/kB');
});

test('recentBlockActivity prepends dashed Next block (Mempool) card when present and omits when null', async (t) => {
  const win = setupDom();
  t.after(() => win.happyDOM.close());

  const mempool = { tx_count: '14', bytes: '256000', min_fee_per_kb_atoms: '1200' };
  const [, stripWithMempool] = recentBlockActivity([block], mempool);
  const firstChild = stripWithMempool.firstElementChild;
  assert.ok(firstChild?.classList.contains('block-strip-mempool'));
  assert.match(firstChild.textContent, /Next block/);
  assert.equal(firstChild.getAttribute('href'), '#/live');
  assert.match(firstChild.textContent, /Mempool/);
  assert.match(firstChild.textContent, /14 txs/);
  assert.match(firstChild.textContent, /256\.0 kB/);
  assert.match(firstChild.textContent, /Min 1,200 drops\/kB/);
  const bar = firstChild.querySelector('[role="progressbar"]');
  assert.ok(bar);
  assert.equal(bar.getAttribute('aria-valuenow'), '26');

  // High fee rate formats as XPI/kB; an unknown size shows an empty bar
  const highFeeCard = mempoolStripCard({ tx_count: '1', bytes: '0', min_fee_per_kb_atoms: '1500000' });
  assert.match(highFeeCard.textContent, /1 tx/);
  assert.match(highFeeCard.textContent, /Min 1\.5 XPI\/kB/);
  assert.equal(highFeeCard.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'), '0');

  // Null mempool renders no mempool card and does not invent numbers
  const [, stripWithoutMempool] = recentBlockActivity([block], null);
  assert.equal(stripWithoutMempool.querySelector('.block-strip-mempool'), null);
  assert.ok(stripWithoutMempool.firstElementChild?.classList.contains('is-latest'));

  // setStripMempool dynamically updates and clears cleanly without duplicates
  setStripMempool(stripWithoutMempool, mempool);
  setStripMempool(stripWithoutMempool, mempool);
  assert.equal(stripWithoutMempool.querySelectorAll('.block-strip-mempool').length, 1);
  setStripMempool(stripWithoutMempool, null);
  assert.equal(stripWithoutMempool.querySelector('.block-strip-mempool'), null);
});

test('networkAnalytics renders live Next block (Mempool) overview card when /stats includes mempool and handles null gracefully', async (t) => {
  const win = setupDom();
  t.after(() => win.happyDOM.close());

  const makeClient = (statsPayload) =>
    new Client(
      'http://127.0.0.1:9090',
      async (url) => {
        const path = new URL(url).pathname.replace('/api/v1/explorer', '');
        if (path === '/price') return Response.json(envelope(price));
        if (path === '/stats') return Response.json(envelope(statsPayload));
        throw new Error('Unexpected path ' + path);
      },
      { backoffMs: [] },
    );

  // Case 1: Live mempool present
  const liveMempool = { tx_count: '27', bytes: '420000', min_fee_per_kb_atoms: '1000' };
  const ctrl1 = new AbortController();
  let observedMempool;
  const view1 = networkAnalytics(
    makeClient({ ...stats, mempool: liveMempool }),
    ctrl1.signal,
    (m) => { observedMempool = m; },
  );
  const main = win.document.querySelector('main');
  main.replaceChildren(...view1.elements);
  view1.start();
  await wait(() => main.querySelector('[data-mempool-overview="true"]'));
  const card = main.querySelector('[data-mempool-overview="true"]');
  assert.equal(card.getAttribute('href'), '#/live');
  assert.match(card.textContent, /Next block \(Mempool\)/);
  assert.match(card.textContent, /27 txs · 420\.0 kB/);
  assert.match(card.textContent, /Min fee 1,000 drops\/kB/);
  assert.equal(card.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'), '42');
  assert.deepEqual(observedMempool, liveMempool);
  ctrl1.abort();

  // Case 2: mempool === null
  const ctrl2 = new AbortController();
  let observedNull = 'unset';
  const view2 = networkAnalytics(
    makeClient({ ...stats, mempool: null }),
    ctrl2.signal,
    (m) => { observedNull = m; },
  );
  main.replaceChildren(...view2.elements);
  view2.start();
  await wait(() => main.querySelector('a[href="#/stats?metric=supply&range=7d"]'));
  assert.equal(main.querySelector('[data-mempool-overview="true"]'), null);
  assert.equal(observedNull, null);
  ctrl2.abort();

  // Standalone overview card check
  const standalone = mempoolOverviewCard({ tx_count: '1', bytes: '512', min_fee_per_kb_atoms: '1000000' });
  assert.match(standalone.textContent, /1 tx · 512 B/);
  assert.match(standalone.textContent, /Min fee 1 XPI\/kB/);
});

test('outputBadges renders Unspent/Spent badges and deterministic structural labels', async (t) => {
  const win = setupDom();
  t.after(() => win.happyDOM.close());

  const baseOutput = {
    txid: h,
    out_idx: '0',
    flags: '0',
    value: '50000000',
    has_token: false,
    token_id: '00'.repeat(32),
    is_burn: false,
    branches: [rootA],
    paths: [['0']],
    creation: { block_id: h, height: '100', tx_index: '1', txid: h, txhash: x },
    spend: null,
  };

  const badgesOf = (record, listed) => {
    const host = win.document.createElement('div');
    host.append(...outputBadges(record, listed));
    return host;
  };

  // Unspent standard pay
  const standardCard = badgesOf(baseOutput);
  assert.equal(standardCard.querySelector('.tx-badge-unspent')?.textContent, 'Unspent');
  assert.equal(standardCard.querySelector('.tx-badge-standard')?.textContent, 'Standard pay');
  assert.equal(standardCard.querySelector('.tx-badge-spent'), null);
  assert.equal(standardCard.querySelector('.tx-badge-coinbase'), null);
  assert.equal(standardCard.querySelector('.tx-badge-covenant'), null);

  // Spent output with link to spending transaction
  const spentCard = badgesOf({
      ...baseOutput,
      spend: {
        transaction: { block_id: h, height: '101', tx_index: '2', txid: spendTxid, txhash: x },
        input_index: '0',
      },
    });
  const spentBadge = spentCard.querySelector('a.tx-badge-spent');
  assert.ok(spentBadge);
  assert.equal(spentBadge.textContent, 'Spent');
  assert.equal(spentBadge.getAttribute('href'), '#/transactions/by-id/' + spendTxid);
  assert.equal(spentCard.querySelector('.tx-badge-unspent'), null);

  // Pending spend output links to pending spending tx
  const pendingSpendCard = badgesOf({
      ...baseOutput,
      unconfirmed_spend: { txid: spendTxid, input_index: '0', tx_status: 'frozen' },
    });
  const pendingBadge = pendingSpendCard.querySelector('a.tx-badge-spent');
  assert.equal(pendingBadge?.textContent, 'Spent (pending)');
  assert.equal(pendingBadge?.getAttribute('href'), '#/transactions/by-id/' + spendTxid);

  // Multi-branch MAST covenant (3 branches)
  const mastCard = badgesOf({
      ...baseOutput,
      branches: [rootA, rootB, rootC],
      paths: [['0'], ['1'], ['2']],
    });
  assert.equal(mastCard.querySelector('.tx-badge-covenant')?.textContent, 'MAST covenant (3 branches)');
  assert.equal(mastCard.querySelector('.tx-badge-standard'), null);
  assert.equal(mastCard.querySelector('.tx-badge-unspent')?.textContent, 'Unspent');

  // Coinbase output (tx_index === '0')
  const coinbaseOut = badgesOf({
      ...baseOutput,
      creation: { ...baseOutput.creation, tx_index: '0' },
    });
  assert.equal(coinbaseOut.querySelector('.tx-badge-coinbase')?.textContent, 'Coinbase');
  assert.equal(coinbaseOut.querySelector('.tx-badge-standard')?.textContent, 'Standard pay');

  // A list leaves out the ordinary kind; one transaction's list also the coinbase.
  const coinbaseRecord = { ...baseOutput, creation: { ...baseOutput.creation, tx_index: '0' } };
  assert.equal(badgesOf(coinbaseRecord, 'list').textContent, 'UnspentCoinbase');
  assert.equal(badgesOf(coinbaseRecord, 'transaction').textContent, 'Unspent');

  // Burn + Token output does not get Unspent or Standard pay
  const burnTokenOut = badgesOf({
      ...baseOutput,
      is_burn: true,
      has_token: true,
      token_id: token,
    });
  assert.equal(burnTokenOut.querySelector('.tx-badge-burn')?.textContent, 'Burn');
  assert.equal(burnTokenOut.querySelector('.tx-badge-token')?.textContent, 'Token');
  assert.equal(burnTokenOut.querySelector('.tx-badge-unspent'), null);
  assert.equal(burnTokenOut.querySelector('.tx-badge-standard'), null);
});

test('transactionFinalityBadge surfaces live finality and confirmation badges cleanly', async (t) => {
  const win = setupDom();
  t.after(() => win.happyDOM.close());

  const baseTx = {
    txid: h,
    txhash: x,
    location: { block_id: h, height: '42', tx_index: '1' },
    status: 'confirmed',
    confirmations: '12',
    input_count: '1',
    output_count: '2',
    wire_size: '250',
    lock: '0',
    finality: 'unknown',
  };

  const confirmedBadge = transactionFinalityBadge(baseTx);
  assert.equal(confirmedBadge.className, 'tx-badge tx-badge-confirmed');
  assert.equal(confirmedBadge.textContent, 'Confirmed · 12 blocks');

  const singleBlockBadge = transactionFinalityBadge({ ...baseTx, confirmations: '1' });
  assert.equal(singleBlockBadge.textContent, 'Confirmed · 1 block');

  assert.equal(transactionFinalityBadge({ ...baseTx, finality: 'finalized' }).textContent, 'Finalized');

  const frozenBadge = transactionFinalityBadge({ ...baseTx, tx_status: 'frozen' });
  assert.equal(frozenBadge.className, 'tx-badge tx-badge-frozen');
  assert.equal(frozenBadge.textContent, 'Frozen by Snowstorm');

  const unconfirmedBadge = transactionFinalityBadge({ ...baseTx, tx_status: 'unconfirmed' });
  assert.equal(unconfirmedBadge.className, 'tx-badge tx-badge-unconfirmed');
  assert.equal(unconfirmedBadge.textContent, 'Unconfirmed');
});

test('a mempool figure without a minimum fee rate shows count and size only', () => {
  setupDom();
  const mempool = parseMempool({ tx_count: '2', bytes: '500', min_fee_per_kb_atoms: null });
  assert.deepEqual(mempool, { tx_count: '2', bytes: '500', min_fee_per_kb_atoms: null });
  const overview = mempoolOverviewCard(mempool);
  assert.match(overview.querySelector('.analytics-card-value').textContent, /^2 txs · 500 B$/);
  assert.equal(overview.querySelector('.analytics-card-detail'), null);
  const strip = mempoolStripCard(mempool);
  assert.equal(strip.querySelector('.mempool-fee'), null);
  assert.equal(parseMempool({ tx_count: '2', bytes: '500', min_fee_per_kb_atoms: 7 }), null);
});
