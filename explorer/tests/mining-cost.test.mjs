import {test} from 'node:test';
import assert from 'node:assert/strict';
import {estimateMiningCost, exampleMiner, networkFigures, networkPayout} from '../dist/mining-cost.js';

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

test('the network figures are the published hashrate and what it earns at the current difficulty', () => {
  // Mainnet block 134: 71.79 GH/s in /stats, 7,981,194 XPI to the miner.
  const bits = 453134472, miner = '7981194297416';
  const earned = (figures, networkGigahashes = figures.networkGigahashes) => estimateMiningCost({
    ...exampleMiner, networkGigahashes, networkPayoutPerHour: networkPayout(networkGigahashes, figures)}).expectedXpiPerHour;
  const now = networkFigures(bits, '71788792093', miner);
  assert.equal(now.networkGigahashes, 71.79);
  assert.ok(earned(now) > 0);
  // The payouts follow the hashrate, so what the example miner earns depends on the difficulty alone.
  assert.ok(Math.abs(networkPayout(143.58, now) / networkPayout(71.79, now) - 2) < 1e-4);
  assert.ok(Math.abs(earned(now, 143.6) / earned(now) - 1) < 1e-4);
  assert.equal(networkFigures(bits, '143577584186', miner).networkGigahashes, 143.6);
  // On a test network slower than the example miner, the miner joins it.
  const small = networkFigures(0x1e7fffff, '283900', miner);
  assert.equal(small.networkGigahashes, 2.2);
  assert.ok(earned(small) > 0);
  assert.equal(networkFigures(bits, 'null', miner), undefined);
  assert.equal(networkFigures(bits, '71788792093', 'null'), undefined);
  assert.equal(networkFigures(0x1effffff, '71788792093', miner), undefined);
});
