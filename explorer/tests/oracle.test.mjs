import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blockPoints,
  compactBitsToTarget,
  expectedHashesPerBlock,
  difficultyFromBits,
  computeEnergyPriceSnapshot,
  computeEnergyPriceHistory,
  computeNetworkStatsSnapshot,
  computeNetworkStatsHistory,
  recentHashrate,
} from '../dist/oracle.js';
import { validateEnvelope, validateRoute, validateStatus } from '../dist/client.js';

const schedule = {
  efficiencySchedule:[{effectiveDate:'2026-01-01',effectiveUnix:1767225600,algorithm:'BLAKE3',hardwareProfile:'test scenario',efficiencyJPerGh:'45.45'}],
  electricitySchedule:[{effectiveDate:'2026-01-01',effectiveUnix:1767225600,rateSource:'synthetic',usdPerKwh:'0.0952'}],
};
const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);

function makeEnvelope(data, height = '144') {
  return {
    api_version: '1',
    snapshot_token: 'snap-' + height,
    snapshot: {
      chain_id: HEX_A,
      genesis: HEX_A,
      profile_id: HEX_B,
      tip: HEX_B,
      height,
      service_epoch: 'epoch-1',
      generation: '1',
    },
    coverage: {
      from_height: '0',
      through_height: height,
      complete: true,
      scope: 'canonical_confirmed',
    },
    data,
  };
}

function makeSyntheticChain(count, { bits = 0x1c00ffffn, startUnix = Date.UTC(2026, 9, 1, 0, 0, 0) / 1000 } = {}) {
  const blocks = [];
  for (let i = 0; i < count; i++) {
    blocks.push({
      height: BigInt(i + 1),
      time: startUnix + i * 120,
      bits,
      totalSubsidyAtoms: 10_000_000_000n, // 10,000 XPI
      minerRewardAtoms: 5_000_000_000n,   // 5,000 XPI miner share
      stakerRewardAtoms: 2_500_000_000n,
      treasuryRewardAtoms: 2_500_000_000n,
      burnedAtoms: 500_000n,              // 0.5 XPI burned per block
      nonCoinbaseTxCount: 3,
    });
  }
  return blocks;
}

test('expected hashes match the shared header history work vectors', () => {
  const path = new URL('../../tools/lotus-v2-reference/vectors/header_history_vectors.json', import.meta.url);
  const {leaves} = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(leaves.length > 0);
  for (const {bits, height, w} of leaves) {
    const expected = BigInt('0x' + Buffer.from(w, 'hex').reverse().toString('hex'));
    assert.equal(expectedHashesPerBlock(BigInt(bits)), expected, `work at height ${height}`);
  }
  assert.equal(difficultyFromBits(0x1d00ffffn), 1);
});

test('compact targets reject the node’s negative, zero, overflowing and noncanonical cases', () => {
  for (const bits of [0x1d80ffffn, 0x1d000000n, 0x22010000n, 0x03000001n]) {
    assert.equal(compactBitsToTarget(bits), 0n, `bits ${bits.toString(16)}`);
    assert.equal(expectedHashesPerBlock(bits), 0n);
  }
});

test('computeEnergyPriceSnapshot produces schema-valid AVU/XPI and USD/XPI with exact dimensional math', () => {
  const blocks = makeSyntheticChain(144);
  const price = computeEnergyPriceSnapshot(blocks, { ...schedule, windowBlocks: 144 });

  const env = validateEnvelope(makeEnvelope(price));
  validateRoute('/price', env.data);

  assert.equal(price.asset, 'XPI');
  assert.equal(price.kind, 'energy_spend_reference');
  assert.equal(price.methodology_version, 'pow-avu-v2');
  assert.equal(price.window_blocks, '144');
  assert.equal(price.avg_miner_reward_atoms, '5000000000');

  const avu = Number(price.avu_per_xpi);
  const usd = Number(price.usd_per_xpi);
  const rate = Number(price.assumptions.usd_per_kwh);
  assert.ok(avu > 0);
  assert.ok(Math.abs(usd - avu * rate) < 1e-7);
});

test('computeEnergyPriceHistory groups blocks into valid hourly and daily buckets', () => {
  // 720 blocks * 120s = 86,400s = 24 hours across 1 day / 24 hourly buckets
  const blocks = makeSyntheticChain(720);
  const hourly = computeEnergyPriceHistory(blocks, { ...schedule, interval: '1h' });
  const daily = computeEnergyPriceHistory(blocks, { ...schedule, interval: '1d' });

  assert.equal(hourly.length, 24);
  assert.equal(daily.length, 1);

  const env = validateEnvelope(makeEnvelope({ items: hourly, next_cursor: null, exhausted: true }, '720'));
  validateRoute('/price/history?interval=1h', env.data);
});

test('computeNetworkStatsSnapshot preserves null for unavailable supply/mempool/pool telemetry', () => {
  const blocks = makeSyntheticChain(10);
  const stats = computeNetworkStatsSnapshot(blocks, { windowBlocks: 10 });

  const env = validateEnvelope(makeEnvelope(stats, '10'));
  validateRoute('/stats', env.data);

  assert.equal(stats.supply.circulating_atoms, null);
  assert.equal(stats.supply.annualized_inflation_pct, null);
  assert.equal(stats.mempool, null);
  assert.equal(stats.mining_pool, null);
  assert.equal(stats.activity.non_coinbase_tx_count, '30');
});

test('computeNetworkStatsSnapshot computes annualized inflation when reconciled supply is provided', () => {
  const blocks = makeSyntheticChain(144);
  const stats = computeNetworkStatsSnapshot(blocks, {
    windowBlocks: 144,
    supply: {
      circulatingAtoms: 1_000_000_000_000_000n, // 1B XPI
      cumulativeBurnedAtoms: 72_000_000n,
      grossIssuanceAtoms: 1_440_000_000_000n,
    },
    mempool: { txCount: 12n, bytes: 4096n, minFeePerKbAtoms: 1000n },
    miningPool: {
      feeBps: 0n,
      activeWorkers: 4n,
      shareWindowSecs: 600n,
      blocksFound: 18n,
      payoutCount: 18n,
      observedAt: '2026-10-01T04:46:00Z',
    },
  });

  const env = validateEnvelope(makeEnvelope(stats));
  validateRoute('/stats', env.data);
  assert.ok(Number(stats.supply.annualized_inflation_pct) > 0);
  assert.equal(stats.mempool.tx_count, '12');
  assert.equal(stats.mining_pool.active_workers, '4');
});

test('computeNetworkStatsHistory produces schema-valid cumulative issuance and burn buckets', () => {
  const blocks = makeSyntheticChain(60); // 2 hours
  const items = computeNetworkStatsHistory(blocks, { interval: '1h' });
  assert.equal(items.length, 2);
  assert.equal(items[0].block_count, '30');
  assert.equal(items[1].cumulative_burned_atoms, null); // recent window is not genesis coverage

  const env = validateEnvelope(makeEnvelope({ items, next_cursor: null, exhausted: true }, '60'));
  validateRoute('/stats/history?interval=1h', env.data);
});

test('validateStatus accepts optional stats, pool_telemetry, and price_oracle capabilities', () => {
  const status = {
    api_version: '1',
    ready: true,
    reason: 'ready',
    indexed_anchor: { block_id: HEX_B, height: '144' },
    authoritative_anchor: { block_id: HEX_B, height: '144' },
    service_epoch: 'epoch-1',
    generation: '1',
    binding: { chain_id: HEX_A, genesis: HEX_A, profile_id: HEX_B },
    coverage: { from_height: '0', through_height: '144', complete: true, scope: 'canonical_confirmed' },
    capabilities: {
      blocks: true, transactions: true, transaction_wire: true, outputs: true,
      assets: true, asset_events: true, branches: true,
      accepted_pool: false, detached_history: false, finality: false,
      stats: true, pool_telemetry: false, price_oracle: true,
    },
    limits: {
      request_bytes: '32768', response_bytes: '262144', page_size: '100',
      cursor_bytes: '2048', wire_chunk_bytes: '32768', examined_records: '1024', key_reads: '4096',
    },
  };
  assert.equal(validateStatus(status).capabilities.price_oracle, true);
  assert.throws(() => validateStatus({ ...status, capabilities: { ...status.capabilities, price_oracle: 'yes' } }));
});

test('public testnet coinbase payout reference preserves unknown accounting and tiny positive prices', () => {
  const blocks = makeSyntheticChain(2, {bits: 0x1e7fffffn}).map(block => ({
    ...block, totalSubsidyAtoms: null, minerRewardAtoms: null,
    stakerRewardAtoms: null, treasuryRewardAtoms: null, burnedAtoms: null,
    coinbasePayoutAtoms: 5_000_000_000n,
  }));
  const stats = computeNetworkStatsSnapshot(blocks);
  assert.equal(stats.rewards.coinbase_payout_atoms, '5000000000');
  assert.equal(stats.rewards.total_subsidy_atoms, null);
  assert.equal(stats.rewards.burned_fees_atoms, null);
  validateRoute('/stats', stats);
  const history = computeNetworkStatsHistory(blocks, {interval: '1d'});
  assert.equal(history[0].cumulative_issuance_atoms, null);
  assert.equal(history[0].burned_atoms, null);

  const configured = {...schedule,rewardBasis: 'native_coinbase_payout_share'};
  assert.equal(computeEnergyPriceSnapshot(blocks).usd_per_xpi, null);
  const price = computeEnergyPriceSnapshot(blocks, configured);
  assert.equal(price.avg_miner_reward_atoms, null);
  assert.equal(price.avg_coinbase_payout_atoms, '5000000000');
  assert.equal(price.assumptions.reward_basis, 'native_coinbase_payout_share');
  assert.deepEqual(price.assumptions.reward_share, {numerator: '1', denominator: '2'});
  assert.ok(Number(price.usd_per_xpi) > 0);
  validateRoute('/price', price);
  const buckets = computeEnergyPriceHistory(blocks, {...configured, interval: '1d'});
  assert.equal(buckets[0].reward_basis, configured.rewardBasis);
  assert.equal(buckets[0].usd_per_xpi, price.usd_per_xpi);

  const incomplete = [{...blocks[0], coinbasePayoutAtoms: null}, blocks[1]];
  assert.equal(computeEnergyPriceSnapshot(incomplete, configured).usd_per_xpi, null);
});

test('observed interval and hashrate are unknown without a positive timestamp span', () => {
  const blocks = makeSyntheticChain(2);
  for (const window of [[blocks[0]], [blocks[0], {...blocks[1], time: blocks[0].time}],
    [blocks[0], {...blocks[1], time: blocks[0].time - 1}]]) {
    const stats = computeNetworkStatsSnapshot(window);
    assert.equal(stats.avg_block_interval_secs, null);
    assert.equal(stats.hashrate_hs, null);
    validateRoute('/stats', stats);
    const price = computeEnergyPriceSnapshot(window,schedule);
    assert.equal(price.hashrate_hs, null);
    assert.ok(Number(price.usd_per_xpi) > 0);
    validateRoute('/price', price);
    assert.ok(computeNetworkStatsHistory(window, {interval: '1d'}).every(bucket => bucket.hashrate_hs === null));
  }
});

test('hashrate covers the last day and falls while no block arrives', () => {
  const bits = 0x1c00ffffn, day = 86_400, work = expectedHashesPerBlock(bits);
  // An old burst of blocks, then one every six hours.
  const blocks = [0, 10, 20, ...[1, 2, 3, 4].map(i => 20 + i * day / 4)].map(time => ({time, bits}));
  const tip = blocks.at(-1).time;
  const want = (n, span) => ((2n * work * BigInt(n) + BigInt(span)) / (2n * BigInt(span))).toString();
  assert.equal(recentHashrate(blocks, tip), want(4, day));
  assert.equal(recentHashrate(blocks, tip + day / 4 + 1), want(3, day + 1));
  assert.equal(recentHashrate(blocks, tip + 2 * day), want(1, day / 4 + 2 * day), 'it still covers the last block');
  assert.equal(recentHashrate(blocks.slice(0, 1), tip), null);
});

// The same cases as TestBlockPoints in stats/nodes_test.go.
test('block points sit at real block times and use the current hashrate method', () => {
  const bits = 0x1c00ffffn, day = 86_400, work = expectedHashesPerBlock(bits);
  const chain = (...times) => times.map((time, i) => ({height: BigInt(i), time, bits}));
  const rate = (n, span) => ((2n * work * BigInt(n) + BigInt(span)) / (2n * BigInt(span))).toString();
  const brief = points => points.map(p => [p.time, p.hashrate_hs, p.avg_block_interval_secs]);

  // The chain's first day, then an hour with one block and two blocks 37 seconds apart.
  assert.deepEqual(brief(blockPoints(chain(0, 1848, day, day + 7200, day + 7237))), [
    ['0', null, null], ['1848', null, '1848'], ['86400', rate(2, day), '84552'], ['93600', rate(2, day + 5352), '7200'], ['93637', rate(3, day + 5389), '37']]);
  // A timestamp that goes backwards.
  assert.deepEqual(brief(blockPoints(chain(0, day + 100, day)))[2], ['86400', rate(2, day), '-100']);
  // A range keeps the blocks before it for the day and the interval.
  const spaced = chain(0, day / 2, day, 3 * day / 2, 2 * day);
  assert.deepEqual(brief(blockPoints(spaced, 3 * day / 2, 2 * day)), [[String(3 * day / 2), rate(2, day), '43200']]);
  assert.deepEqual(blockPoints(spaced, 3 * day, 4 * day), []);
  assert.equal(blockPoints(spaced).at(-1).hashrate_hs, recentHashrate(spaced, 2 * day), 'the end agrees with the current figure');
  // Hour and day buckets carry the figure of their last block, not one of their own.
  const close = chain(0, day / 2, day, day + 7200, day + 7237);
  const points5 = blockPoints(close);
  for (const compute of [computeNetworkStatsHistory, computeEnergyPriceHistory]) {
    const blocks = close.map(b => ({...b, minerRewardAtoms: null, totalSubsidyAtoms: null}));
    assert.deepEqual(compute(blocks, {interval: '1h'}).map(b => b.hashrate_hs), [null, null, points5[2].hashrate_hs, points5[4].hashrate_hs]);
    assert.deepEqual(compute(blocks, {interval: '1d'}).map(b => b.hashrate_hs), [null, points5[4].hashrate_hs]);
  }
  // More blocks than points: runs of the same length, at the last block of each.
  const many = chain(...Array.from({length: 7201}, (_, i) => i * 120)), points = blockPoints(many);
  assert.equal(points.length, 655);
  assert.deepEqual([points[0].from_height, points[0].block_count], ['0', '7']);
  assert.deepEqual({...points.at(-1), avg_difficulty: null}, {time: String(7200 * 120), from_height: '7190', through_height: '7200', block_count: '11',
    avg_difficulty: null, hashrate_hs: rate(719, 719 * 120), avg_block_interval_secs: '120',
    avg_issuance_atoms: null, avg_miner_atoms: null, avg_treasury_atoms: null});
  validateRoute('/stats/history?interval=block', {items: points, exhausted: true, next_cursor: null});
});
