import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COIN_RENEWAL_POLICY,
  coinExpiry,
  coinLifeBlocks,
  planCoinRenewal,
  renewalMarginBlocks,
} from '../dist/expiry.js';
import { keyhashPaymentFee } from '../dist/fees.js';
import { coinLifespanFromStatus } from '../dist/chronik.js';

// A network with a one-year minimum at 120-second blocks. The planner reads every figure from
// here; none of these numbers is written in the planner.
const MIN = 262_980;
const lifespan = (height) => ({
  height,
  targetBlockIntervalSeconds: 120,
  minBlocks: MIN,
  maxBlocks: 21_024_000,
  rentAtomsPerBlockQ32: 1n << 32n,
});
const RATES = { relayAtomsPerKcu: 14_800n, floorAtomsPerKcu: 3_700n, dustLimitAtoms: 10_000n };
const XPI = 1_000_000n;
let serial = 0;
const coin = (value, expiryHeight, extra = {}) => ({
  txid: (serial++).toString(16).padStart(64, '0'),
  outIdx: 0,
  value,
  ...(expiryHeight === undefined ? {} : { expiryHeight }),
  ...extra,
});

test('the margin is half the minimum lifespan and the states change at exact heights', () => {
  const at = lifespan(1_000_000);
  const margin = renewalMarginBlocks(at);
  assert.equal(margin, MIN / 2);
  const urgent = Math.floor(MIN / 24);
  // The next block is height + 1. A coin whose expiry height is that block can be taken in it.
  assert.equal(coinExpiry(1_000_001, at).state, 'expired');
  assert.equal(coinExpiry(1_000_000, at).state, 'expired');
  assert.equal(coinExpiry(1_000_002, at).state, 'urgent');
  assert.equal(coinExpiry(1_000_001 + urgent, at).state, 'urgent');
  assert.equal(coinExpiry(1_000_001 + urgent + 1, at).state, 'due');
  assert.equal(coinExpiry(1_000_001 + margin, at).state, 'due');
  assert.equal(coinExpiry(1_000_001 + margin + 1, at).state, 'safe');
  const safe = coinExpiry(1_000_001 + margin + 1, at);
  assert.equal(safe.blocksLeft, margin + 1);
  assert.equal(safe.secondsLeft, (margin + 1) * 120);
  // One block later it is due.
  assert.equal(safe.renewFromHeight, 1_000_001);
  assert.equal(coinExpiry(safe.expiryHeight, lifespan(safe.renewFromHeight)).state, 'due');
  assert.equal(coinExpiry(safe.expiryHeight, lifespan(safe.renewFromHeight - 1)).state, 'safe');
});

test('a fresh one-year coin is left alone and reports when it will need renewing', () => {
  const at = lifespan(500);
  const fresh = coin(100n * XPI, 500 + MIN);
  const plan = planCoinRenewal({ coins: [fresh, coin(5n * XPI, undefined)], lifespan: at, rates: RATES });
  assert.deepEqual(plan.due, []);
  assert.deepEqual(plan.transactions, []);
  assert.equal(plan.nextRenewalHeight, 500 + MIN - MIN / 2 - 1);
});

test('due coins are combined into one coin that lives the target when the value allows it', () => {
  const at = lifespan(700_000);
  const a = coin(40n * XPI, 700_000 + 50_000);
  const b = coin(30n * XPI, 700_000 + 9_000); // urgent
  const safe = coin(500n * XPI, 700_000 + 200_000);
  const rates = { ...RATES, relayAtomsPerKcu: 2n * RATES.relayAtomsPerKcu };
  const plan = planCoinRenewal({ coins: [a, safe, b], lifespan: at, rates });
  assert.deepEqual(plan.due.map((row) => row.coin), [b, a]);
  assert.equal(plan.transactions.length, 1);
  const [tx] = plan.transactions;
  assert.deepEqual(tx.inputs, [a, b]);
  assert.equal(tx.value, 70n * XPI);
  assert.equal(tx.requiredFee, keyhashPaymentFee(2, 1, rates));
  // Five years of 120-second blocks is 1,314,900; the minimum covers 262,980 of them.
  const targetBlocks = (5 * 31_557_600) / 120;
  assert.equal(targetBlocks, 1_314_900);
  assert.equal(tx.fee, BigInt(targetBlocks - MIN));
  assert.equal(tx.fee, 1_051_920n);
  assert.equal(tx.lifeBlocks, targetBlocks);
  assert.equal(tx.lifeSeconds, 5 * 31_557_600);
  assert.equal(tx.outputValue, 70n * XPI - 1_051_920n);
  assert.equal(tx.state, 'urgent');
  assert.equal(tx.earliestExpiryHeight, 709_000);
  assert.equal(plan.nextRenewalHeight, 900_000 - MIN / 2 - 1);
});

test('the fee never exceeds 2% of the value renewed, and buys less life instead', () => {
  const at = lifespan(700_000);
  const plan = planCoinRenewal({ coins: [coin(10n * XPI, 700_100)], lifespan: at, rates: RATES });
  const [tx] = plan.transactions;
  assert.equal(tx.fee, (10n * XPI) / COIN_RENEWAL_POLICY.maxFeeDivisor);
  assert.equal(tx.fee, 200_000n);
  assert.ok(tx.fee > tx.requiredFee);
  assert.equal(tx.lifeBlocks, MIN + 200_000);
  assert.equal(tx.lifeBlocks, coinLifeBlocks(tx.fee, 1, at));
  // At exactly the value where 2% is the target fee, the target is reached.
  // (With the node's own fee ceiling out of the way; it has its own test.)
  const policy = { ...COIN_RENEWAL_POLICY, maxFeeMultipleOfRequired: 1_000n };
  const exact = planCoinRenewal({ coins: [coin(1_051_920n * 50n, 700_100)], lifespan: at, rates: RATES, policy });
  assert.equal(exact.transactions[0].lifeBlocks, 1_314_900);
  const below = planCoinRenewal({ coins: [coin(1_051_920n * 50n - 50n, 700_100)], lifespan: at, rates: RATES, policy });
  assert.equal(below.transactions[0].lifeBlocks, 1_314_899);
});

test('the fee stays under what the node would refuse as far too high', () => {
  const at = lifespan(700_000);
  // One large coin: 2% would allow the five-year fee, but the node asks only a little for a
  // one-coin transaction and refuses fees far above what it asks.
  const lowRates = { ...RATES, relayAtomsPerKcu: 10_000n, floorAtomsPerKcu: 2_500n };
  const asked = keyhashPaymentFee(1, 1, lowRates);
  const [one] = planCoinRenewal({ coins: [coin(1_000n * XPI, 700_100)], lifespan: at, rates: lowRates }).transactions;
  assert.equal(one.fee, asked * 90n);
  assert.ok(one.fee < 1_051_920n);
  assert.equal(one.lifeBlocks, MIN + Number(asked * 90n));
  // The ceiling follows the published rate.
  const [dearer] = planCoinRenewal({ coins: [coin(1_000n * XPI, 700_100)], lifespan: at, rates: { ...lowRates, relayAtomsPerKcu: 2n * lowRates.relayAtomsPerKcu } }).transactions;
  assert.equal(dearer.fee, 1_051_920n);
  // The discount can lower the cap when a renewal removes a coin.
  const [two] = planCoinRenewal({
    coins: [coin(500n * XPI, 700_100), coin(500n * XPI, 700_200)], lifespan: at, rates: lowRates,
  }).transactions;
  assert.equal(two.fee, keyhashPaymentFee(2, 1, lowRates) * 90n);
});

test('coins too small to renew within the bound are reported and not spent', () => {
  const at = lifespan(700_000);
  const required = keyhashPaymentFee(1, 1, RATES);
  const enough = coin(required * 50n, 700_100);
  const short = coin(required * 50n - 1n, 700_100);
  const ok = planCoinRenewal({ coins: [enough], lifespan: at, rates: RATES });
  assert.equal(ok.transactions.length, 1);
  assert.equal(ok.transactions[0].fee, required);
  assert.equal(ok.transactions[0].lifeBlocks, MIN + Number(required));
  const small = planCoinRenewal({ coins: [short], lifespan: at, rates: RATES });
  assert.deepEqual(small.transactions, []);
  assert.deepEqual(small.tooSmall.map((row) => row.coin), [short]);
  assert.deepEqual(small.due.map((row) => row.coin), [short]);
  // A tiny coin rides along with a larger one.
  const dust = coin(600n, 700_050);
  const together = planCoinRenewal({ coins: [dust, coin(20n * XPI, 700_100)], lifespan: at, rates: RATES });
  assert.equal(together.transactions.length, 1);
  assert.equal(together.transactions[0].inputs.length, 2);
  assert.deepEqual(together.tooSmall, []);
});

test('token coins are never renewed automatically and are reported', () => {
  const at = lifespan(700_000);
  const token = coin(1_000n, 700_100, { tokenId: 'ab'.repeat(32) });
  const safeToken = coin(1_000n, 990_000, { tokenId: 'cd'.repeat(32) });
  const native = coin(20n * XPI, 700_100);
  const plan = planCoinRenewal({ coins: [token, safeToken, native], lifespan: at, rates: RATES });
  assert.deepEqual(plan.tokens.map((row) => row.coin), [token]);
  assert.deepEqual(plan.transactions.map((tx) => tx.inputs), [[native]]);
  assert.deepEqual(plan.due.map((row) => row.coin), [native]);
});

test('a coin of value 0 never needs renewing and sets no date', () => {
  const at = lifespan(700_000);
  const copies = [700_100, 700_001, 699_000, 990_000].map((height) => coin(0n, height, { tokenId: 'ab'.repeat(32) }));
  const fresh = coin(20n * XPI, 995_000);
  const plan = planCoinRenewal({ coins: [...copies, fresh], lifespan: at, rates: RATES });
  assert.deepEqual(plan.tokens, [], 'a 0-value copy of a token is reported as a token that expires');
  assert.equal(plan.nextRenewalHeight, planCoinRenewal({ coins: [fresh], lifespan: at, rates: RATES }).nextRenewalHeight);
});

test('many due coins take several transactions of at most fifty coins, most pressing first', () => {
  const at = lifespan(700_000);
  // 120 coins; the largest expire last, so value order and expiry order disagree.
  const coins = Array.from({ length: 120 }, (_, i) => coin(BigInt(i + 1) * XPI, 700_010 + i * 100));
  const plan = planCoinRenewal({ coins, lifespan: at, rates: RATES });
  assert.equal(plan.due.length, 120);
  assert.deepEqual(plan.transactions.map((tx) => tx.inputs.length), [20, 50, 50]);
  const spent = plan.transactions.flatMap((tx) => tx.inputs);
  assert.equal(new Set(spent).size, 120);
  assert.equal(plan.transactions[0].earliestExpiryHeight, 700_010);
  assert.equal(plan.transactions[0].state, 'urgent');
  for (const tx of plan.transactions) {
    assert.equal(tx.requiredFee, keyhashPaymentFee(tx.inputs.length, 1, RATES));
    assert.ok(tx.fee >= tx.requiredFee && tx.fee <= tx.value / 50n);
    assert.equal(tx.outputValue, tx.value - tx.fee);
  }
  assert.deepEqual(plan.tooSmall, []);
});

test('a coin past its expiry height is still renewed, first', () => {
  const at = lifespan(700_000);
  const late = coin(5n * XPI, 699_000);
  const due = coin(900n * XPI, 700_000 + 100_000);
  const plan = planCoinRenewal({
    coins: [due, late],
    lifespan: at,
    rates: RATES,
    policy: { ...COIN_RENEWAL_POLICY, maxInputs: 1 },
  });
  assert.equal(plan.due[0].expiry.state, 'expired');
  assert.ok(plan.due[0].expiry.blocksLeft < 0);
  assert.deepEqual(plan.transactions.map((tx) => tx.state), ['expired', 'due']);
  assert.deepEqual(plan.transactions[0].inputs, [late]);
});

test('the rule follows the published parameters, here a short test network', () => {
  const short = { height: 400, targetBlockIntervalSeconds: 120, minBlocks: 1_000, maxBlocks: 21_024_000, rentAtomsPerBlockQ32: 1n << 32n };
  assert.equal(renewalMarginBlocks(short), 500);
  const plan = planCoinRenewal({ coins: [coin(100n * XPI, 900), coin(100n * XPI, 902)], lifespan: short, rates: RATES });
  // 900 - 401 = 499 blocks left: due. 902 - 401 = 501: not yet.
  assert.equal(plan.transactions.length, 1);
  assert.equal(plan.transactions[0].inputs.length, 1);
  assert.equal(plan.transactions[0].lifeBlocks, 1_000 + Number(keyhashPaymentFee(1, 1, RATES) * 90n));
  assert.equal(plan.nextRenewalHeight, 401);
  assert.equal(coinLifeBlocks(12_296n, 2, short), 1_000 + 6_148);
  assert.equal(coinLifeBlocks(10n ** 12n, 1, short), 21_024_000);
});

test('published lifespans no chain could have are refused', () => {
  const good = { height: 5n, targetBlockIntervalSeconds: 120, minBlocks: 10n, maxBlocks: 20n, rentAtomsPerBlockQ32: 1n << 32n };
  assert.deepEqual(coinLifespanFromStatus(good, '4294967296'), {
    height: 5, targetBlockIntervalSeconds: 120, minBlocks: 10, maxBlocks: 20, rentAtomsPerBlockQ32: 1n << 32n,
  });
  assert.equal(coinLifespanFromStatus(undefined), undefined);
  assert.equal(coinLifespanFromStatus({ ...good, minBlocks: 0n }, '4294967296'), undefined);
  assert.equal(coinLifespanFromStatus({ ...good, maxBlocks: 9n }, '4294967296'), undefined);
  assert.equal(coinLifespanFromStatus(good, '0'), undefined);
  assert.equal(coinLifespanFromStatus({ ...good, targetBlockIntervalSeconds: 0 }, '4294967296'), undefined);
});

function sharedFeeVectors() {
  const vectors = JSON.parse(readFileSync(
    new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url),
    'utf8',
  ));
  assert.equal(vectors.schema, 'lotus/fee-vectors/11');
  return vectors;
}

test('fractional indexed rent rounds the fee share before buying whole blocks', () => {
  const vectors = sharedFeeVectors();
  const row = vectors.vectors.find(({ name }) => name === 'keyhash-payment-1in-2out@I=2');
  const at = { ...lifespan(1), rentAtomsPerBlockQ32: BigInt(row.inputs.rent_per_block_q32) };
  const fee = BigInt(row.fee_paid_atoms);
  const count = row.coins_created;
  assert.equal(fee % BigInt(count), 1n);
  const blocks = coinLifeBlocks(fee, count, at);
  assert.equal(blocks, coinLifeBlocks(fee - 1n, count, at));
  assert.equal(blocks + 1, coinLifeBlocks(fee + 1n, count, at));
});

test('renewal groups may reach the native input limit and split one atom above it', () => {
  const { rate_vectors } = sharedFeeVectors();
  const quote = rate_vectors.find(({ name }) => name === 'regtest-launch-genesis');
  const rates = {
    relayAtomsPerKcu: BigInt(quote.rate_per_kcu),
    floorAtomsPerKcu: BigInt(quote.floor_rate_per_kcu),
    dustLimitAtoms: BigInt(quote.dust_limit_atoms),
  };
  const at = { ...lifespan(700_000), rentAtomsPerBlockQ32: BigInt(quote.rent_per_block_q32) };
  const cap = 1n << 62n;
  const large = coin(cap - 2n * XPI, at.height + 500);
  const exact = coin(2n * XPI, at.height + 600);
  const above = coin(exact.value + 1n, exact.expiryHeight);

  const one = planCoinRenewal({ coins: [large, exact], lifespan: at, rates });
  assert.deepEqual(one.transactions.map(({ value }) => value), [cap]);
  assert.deepEqual(one.transactions[0].inputs, [large, exact]);

  const split = planCoinRenewal({ coins: [large, above], lifespan: at, rates });
  assert.deepEqual(split.transactions.map(({ inputs }) => inputs), [[large], [above]]);
  assert.deepEqual(split.tooSmall, []);
  for (const { value, fee, outputValue, requiredFee } of split.transactions) {
    assert.equal(requiredFee, keyhashPaymentFee(1, 1, rates));
    assert.equal(outputValue + fee, value);
    assert.ok(value <= cap && outputValue <= cap);
  }
  const oversized = coin(cap + 1n, large.expiryHeight);
  assert.throws(() => planCoinRenewal({ coins: [oversized], lifespan: at, rates }), /outside the consensus amount range/);
});

test('a larger renewal policy still splits at the consensus input count', () => {
  const at = lifespan(700_000);
  const coins = Array.from({ length: 257 }, (_, index) => coin(2n * XPI, at.height + 100 + index));
  const plan = planCoinRenewal({
    coins, lifespan: at, rates: RATES,
    policy: { ...COIN_RENEWAL_POLICY, maxInputs: 300 },
  });
  assert.deepEqual(plan.transactions.map(({ inputs }) => inputs.length), [256, 1]);
  assert.deepEqual(plan.transactions.flatMap(({ inputs }) => inputs), coins);
});
