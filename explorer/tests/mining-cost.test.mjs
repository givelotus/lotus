import {test} from 'node:test';
import assert from 'node:assert/strict';
import {estimateMiningCost, recentMiningDefaults} from '../dist/mining-cost.js';

const scenario = {
  wallWatts: 100,
  minerGigahashes: 1,
  networkGigahashes: 10,
  networkPayoutPerHour: 1000,
  electricityDollarsPerKwh: 0.12,
};

test('mining cost uses wall power and the miner’s expected share of hourly payouts', () => {
  assert.deepEqual(estimateMiningCost(scenario), {
    expectedXpiPerHour: 100,
    kwhPerXpi: 0.001,
    dollarsPerXpi: 0.00012,
  });
  assert.equal(estimateMiningCost({...scenario, networkGigahashes: 20}).dollarsPerXpi, 0.00024);
  assert.equal(estimateMiningCost({...scenario, electricityDollarsPerKwh: 0}).dollarsPerXpi, 0);
});

test('mining cost rejects impossible hashrates, empty payouts and unbounded arithmetic', () => {
  assert.throws(() => estimateMiningCost({...scenario, minerGigahashes: 11}), /network total/);
  assert.throws(() => estimateMiningCost({...scenario, networkPayoutPerHour: 0}), /positive/);
  assert.throws(() => estimateMiningCost({...scenario, electricityDollarsPerKwh: -1}), /zero or more/);
  assert.throws(() => estimateMiningCost({...scenario, wallWatts: NaN}), /positive/);
  assert.throws(() => estimateMiningCost({...scenario, networkPayoutPerHour: Number.MIN_VALUE}), /range/);
});

test('mining defaults use the compact target, measured block pace, and an explicit example miner', () => {
  const defaults = recentMiningDefaults(0x1e7fffff, 11, 512, '11270000000000');
  assert.ok(defaults.networkGigahashes > defaults.minerGigahashes);
  assert.equal(defaults.networkPayoutPerHour, 653748000);
  assert.ok(estimateMiningCost(defaults).dollarsPerXpi > 0);
  assert.equal(recentMiningDefaults(0x1e7fffff, 11, 0, '1'), undefined);
  assert.equal(recentMiningDefaults(0x1e7fffff, 11, 512, 'null'), undefined);
  assert.equal(recentMiningDefaults(0x1effffff, 11, 512, '1'), undefined);
});
