import test from 'node:test';
import assert from 'node:assert/strict';
import {oracleRead} from '../oracle-api.mjs';
import {validateRoute} from '../dist/client.js';

const tip = 'a'.repeat(64);
const hash = 'b'.repeat(64);
const snapshot = {chain_id: hash, genesis: hash, profile_id: hash, service_epoch: 'test',
  generation: '7', height: '4', tip};
const coverage = {from_height: '0', through_height: '4', complete: true, scope: 'canonical_confirmed'};
const verified = {generation: '7', service_epoch: 'test', indexed_anchor: {block_id: tip, height: '4'},
  authoritative_anchor: {block_id: tip, height: '4'}};
const calls = [];
let sourceToken = 'pinned';
const source = {
  async collect({windowBlocks}) {
    calls.push(windowBlocks);
    return {snapshot, coverage, snapshot_token: sourceToken,
      blocksAsc: [1n, 2n, 3n, 4n].map((height, i) => ({
        height, time: 1796420000 + i * 86400, bits: 0x1e7fffffn, nonCoinbaseTxCount: 1,
        singleNativeCoinbasePayout: true, grossNativeCoinbasePayoutAtoms: 5_000_000_000n,
      })).slice(-windowBlocks)};
  },
};
async function request(route, query = '', state = verified, reference = true) {
  const {status, bytes} = await oracleRead(source, route, new URLSearchParams(query),
    state, new AbortController().signal, reference);
  return {status, body: JSON.parse(bytes)};
}

test('current oracle routes bind verified snapshot and distinguish qualified payout references', async () => {
  const price = await request('/price', 'window_blocks=2');
  assert.equal(price.status, 200);
  assert.equal(price.body.snapshot_token, 'pinned');
  assert.equal(calls.at(-1), 2);
  assert.equal(price.body.data.window_blocks, '2');
  assert.ok(Number(price.body.data.usd_per_xpi) > 0);
  assert.equal(price.body.data.assumptions.reward_basis, 'native_coinbase_payout');
  validateRoute('/price', price.body.data);
  const other = await request('/price', '', verified, false);
  assert.equal(other.body.data.usd_per_xpi, null);

  const stats = await request('/stats', 'window_blocks=2');
  assert.equal(stats.body.data.activity.non_coinbase_tx_count, '2');
  assert.equal(stats.body.data.rewards.total_subsidy_atoms, null);
  assert.equal(stats.body.data.rewards.coinbase_payout_atoms, '5000000000');
  validateRoute('/stats', stats.body.data);
});

test('oracle refuses changed publication, stale tokens and malformed or unsupported query parameters', async () => {
  assert.equal((await request('/price', '', {...verified, generation: '8'})).status, 503);
  assert.equal((await request('/price', 'snapshot_token=old')).status, 409);
  for (const query of ['window_blocks=-1', 'window_blocks=0', 'window_blocks=721',
    'window_blocks=2&window_blocks=2', 'window_blocks=1e2', 'other=true']) {
    assert.equal((await request('/price', query)).status, 400);
  }
  assert.equal((await request('/stats/history', 'interval=invalid')).status, 400);
});

test('bounded history uses a pinned cursor rather than dropping older buckets', async () => {
  const page = await request('/stats/history', 'interval=1d&page_size=2');
  assert.equal(page.status, 200);
  assert.equal(page.body.data.items.length, 2);
  assert.equal(page.body.data.exhausted, false);
  assert.equal(page.body.data.items[0].issuance_atoms, null);
  assert.equal(calls.at(-1), 720);
  validateRoute('/stats/history', page.body.data);
  const next = page.body.data.next_cursor;
  assert.equal((await request('/stats/history', 'cursor=' + next)).status, 400);
  sourceToken = 'new-valid-token';
  try {
    const current = await request('/stats/history', 'snapshot_token=new-valid-token');
    assert.equal(current.status, 200);
    assert.equal((await request('/stats/history', 'interval=1d&page_size=2&cursor=' + next + '&snapshot_token=new-valid-token')).status, 400);
  } finally { sourceToken = 'pinned'; }
  assert.equal((await request('/stats/history', 'interval=1h&cursor=' + next + '&snapshot_token=pinned')).status, 400);
  const second = await request('/stats/history', 'interval=1d&page_size=2&cursor=' + next + '&snapshot_token=pinned');
  assert.equal(second.status, 200);
  assert.equal(second.body.data.exhausted, true);
  assert.equal(second.body.data.next_cursor, null);
  assert.notEqual(second.body.data.items[0].bucket_start, page.body.data.items[0].bucket_start);
  const prices = await request('/price/history');
  assert.equal(prices.status, 200);
  validateRoute('/price/history', prices.body.data);
});
