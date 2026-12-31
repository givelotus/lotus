import {test} from 'node:test';
import assert from 'node:assert/strict';
import {estimateMiningCost, miningDefaults} from '../dist/mining-cost.js';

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

test('mining defaults use the published hashrate and the payouts it earns at the current difficulty', () => {
  // Mainnet block 134: 71.79 GH/s in /stats, 7,981,194 XPI to the miner.
  const bits = 453134472, miner = '7981194297416';
  const defaults = miningDefaults(bits, '71788792093', miner);
  assert.equal(defaults.networkGigahashes, 71.79);
  const {expectedXpiPerHour} = estimateMiningCost(defaults);
  assert.ok(expectedXpiPerHour > 0);
  // What the example miner earns depends on the difficulty, not on the estimate of the network's hashrate.
  const doubled = miningDefaults(bits, '143577584186', miner);
  assert.equal(doubled.networkGigahashes, 143.6);
  assert.ok(Math.abs(estimateMiningCost(doubled).expectedXpiPerHour / expectedXpiPerHour - 1) < 1e-4);
  // On a test network slower than the example miner, the miner joins it.
  const small = miningDefaults(0x1e7fffff, '283900', miner);
  assert.equal(small.networkGigahashes, 2.2);
  assert.ok(estimateMiningCost(small).dollarsPerXpi > 0);
  assert.equal(miningDefaults(bits, 'null', miner), undefined);
  assert.equal(miningDefaults(bits, '71788792093', 'null'), undefined);
  assert.equal(miningDefaults(0x1effffff, '71788792093', miner), undefined);
});
