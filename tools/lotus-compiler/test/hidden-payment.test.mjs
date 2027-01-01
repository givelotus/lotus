// A payment the payee's wallet cannot see. `exclusive_branch(payee)` alone accepts
// [payee, X] with the paths [[0], [0, 1]]: only the payee can spend it, but wallets show +0.
// These cases run on the compiler's own VM, so they need no node and run in CI. The node
// proofs of the same shapes are in std-regtest-orders-htlc.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileContract } from '../dist/generic.js';
import { compileStandardContract } from '../dist/std.js';
import { hex } from '../dist/compiler.js';
import { stateHash, vmNumber } from '../dist/vm.js';
import { sha256 } from '@noble/hashes/sha2';
import { MockChain, TestWallet, expectReject, expectSuccess } from '../dist/testing.js';

const NONE = '00'.repeat(32);
const TOKEN = '22'.repeat(32);
const TOKEN_B = '55'.repeat(32);
const JUNK = 'ab'.repeat(32);
const [payee, taker, oracle] = ['payee', 'taker', 'oracle'].map(name => TestWallet.fromSeed(`hidden payment ${name}`));
const P = payee.payoutRoot;
const std = (id, bindings) => compileStandardContract(id, bindings).artifact;
const gallery = (file, contract, bindings) => compileContract(
  readFileSync(new URL(`../examples/gallery/${file}.lotus`, import.meta.url), 'utf8'),
  { contract, bindings: { [contract]: bindings } },
);
const native = (root, value) => ({ flags: 0, value, branches: [root], paths: [[0]] });
const bare = (tokenId, root, value) => ({ flags: 1, value, tokenId, branches: [root], paths: [[0]] });
const refused = (result, message) => {
  assert.equal(result.ok, false, message);
  expectReject(result, /VERIFY/, message);
};
const hiddenShapes = payment => [
  ['extra path', { ...payment, branches: [P, JUNK], paths: [[0], [0, 1]] }],
  ['extra path, payee second', { ...payment, branches: [JUNK, P], paths: [[0, 1], [1]] }],
  ['unused branch', { ...payment, branches: [P, JUNK], paths: [[0]] }],
];

/** The plain payment to the payee is accepted; one to somebody else, a short one and each hidden shape of it are refused. */
function checkPayment(name, run, payment, short = payment.value - 1n) {
  expectSuccess(run(payment), `${name}: plain payment`);
  refused(run({ ...payment, branches: [taker.payoutRoot] }), `${name}: a payment to somebody else accepted`);
  refused(run({ ...payment, value: short }), `${name}: a short payment accepted`);
  for (const [shape, hidden] of hiddenShapes(payment)) {
    const result = run(hidden);
    assert.equal(result.ok, false, `${name}: hidden payment accepted (${shape})`);
    expectReject(result, /VERIFY/, `${name}: ${shape}`);
  }
}
/** One contract coin and a taker's fee coin on a fresh chain; `outputs(payment)` are the outputs. */
function runner(artifact, method, coin, args, outputs, { chainOptions, setup, ...extra } = {}) {
  return payment => {
    const chain = new MockChain(chainOptions);
    const utxo = chain.fund(coin);
    const { otherInputs, ...more } = setup?.(chain) ?? {};
    chain.fund(taker, 1_000_000_000n);
    if (more.reads) chain.advanceBlocks(1);
    return chain.call({ artifact, method, utxo, args, outputs: outputs(payment), payer: taker, otherInputs, ...extra, ...more });
  };
}

test('IndexedLimitOrder refuses a hidden payment to the maker in XPI and in a rule-less token', () => {
  const order = (quote_token, price_num) => std('std/defi/indexed-limit-order', {
    maker: payee.publicKeyHex, maker_payout: P, quote_token, quote_rules: NONE, price_num, price_den: 1n, min_fill: 1_000n,
  });
  const args = { fill_amount: 10_000n, payout_idx: 0n, remainder_idx: 1n };
  const sell = order(NONE, 100n);
  checkPayment('sell for XPI', runner(sell, 'fill', bare(TOKEN, sell.policy.root, 10_000n), args,
    payment => [payment, bare(TOKEN, taker.payoutRoot, 10_000n)]), native(P, 1_000_000n));
  const buy = order(TOKEN, 1n);
  checkPayment('buy with XPI', runner(buy, 'fill', native(buy.policy.root, 10_000n), args,
    payment => [payment], { setup: chain => ({ otherInputs: [taker.spendInput(chain.fund(bare(TOKEN, taker.payoutRoot, 10_000n)))] }) }),
  bare(TOKEN, P, 10_000n));
});

test('RoyaltyTransferRules refuses a hidden royalty and one royalty for several tokens', () => {
  const rules = std('std/nft/royalty-transfer-rules', { creator: payee.publicKeyHex, creator_wallet: P, min_royalty_xpi: 100_000n });
  const RR = rules.policy.root;
  const nft = (tokenId, value = 1n) => ({ flags: 1, value, tokenId, branches: [RR, taker.payoutRoot], paths: [[0, 1]] });
  const holder = { artifact: taker.artifact, methodName: 'spend', args: { sig: null } };
  const move = (coins, royalty, asset = {}, moved = coins) => {
    const chain = new MockChain();
    const utxos = coins.map(coin => chain.fund(coin));
    chain.fund(taker, 1_000_000_000n);
    const spend = utxo => ({
      kind: 'spend', prevTxid: utxo.txid, prevIndex: utxo.vout, sequence: 0xffffffff, coin: utxo.output, pathIndex: 0,
      witnesses: [{ artifact: rules, methodName: 'transfer_with_royalty', args: {} }, holder],
    });
    return chain.call({
      artifact: rules, method: 'transfer_with_royalty', utxo: utxos[0], args: {}, companions: [holder],
      otherInputs: [...utxos.slice(1).map(spend), ...(asset.tokenId ? [taker.spendInput(chain.fund(bare(asset.tokenId, taker.payoutRoot, royalty)))] : [])], outputs: [...moved, { ...native(P, royalty), ...asset }], payer: taker,
    });
  };
  checkPayment('royalty', payment => {
    const chain = new MockChain();
    const utxo = chain.fund(nft(TOKEN));
    chain.fund(taker, 1_000_000_000n);
    return chain.call({ artifact: rules, method: 'transfer_with_royalty', utxo, args: {}, companions: [holder], outputs: [nft(TOKEN), payment], payer: taker });
  }, native(P, 100_000n));
  refused(move([nft(TOKEN)], 100_000n, { flags: 1, tokenId: JUNK }), 'a royalty in a worthless token');
  refused(move([nft(TOKEN)], 100_000n, {}, [bare(TOKEN, taker.payoutRoot, 1n)]), 'the token left its royalty rules');
  refused(move([nft(TOKEN)], 100_000n, {}, [bare(TOKEN, RR, 1n)]), 'the token went to nobody but its rules');
  // Two one-of-one NFTs of one creator have different token ids and the same rules: two royalties.
  for (const coins of [[nft(TOKEN), nft(TOKEN_B)], [nft(TOKEN), nft(TOKEN)]]) {
    const one = move(coins, 100_000n);
    assert.equal(one.ok, false, 'two inputs moved for one royalty');
    expectReject(one, /VERIFY/);
    assert.equal(move(coins, 199_999n).ok, false, 'two inputs moved for one atom less than two royalties');
    expectSuccess(move(coins, 200_000n), 'two inputs, two royalties');
  }
});

test('the example contracts refuse a hidden payment', () => {
  const sale = gallery('fixed-price-sale', 'FixedPriceSale', { owner: payee.publicKeyHex, seller: P, price_num: 100n, price_den: 1n });
  checkPayment('FixedPriceSale.buy', runner(sale, 'buy', bare(TOKEN, sale.policy.root, 10_000n), { tokens: 10_000n },
    payment => [payment, bare(TOKEN, taker.payoutRoot, 10_000n)]), native(P, 1_000_000n));

  const quoteCoin = chain => ({ otherInputs: [taker.spendInput(chain.fund(bare(TOKEN, taker.payoutRoot, 30_000n)))] });
  const full = gallery('limit-order', 'LimitOrder', { quote: TOKEN, price: 30_000n, settlement: P });
  checkPayment('LimitOrder.fill', runner(full, 'fill', native(full.policy.root, 1_000_000n), {}, payment => [payment], { setup: quoteCoin }), bare(TOKEN, P, 30_000n));

  const vesting = gallery('vesting', 'LinearVesting', { beneficiary: P, total: 2_000_000n, start: 1n, end: 50n });
  checkPayment('LinearVesting.claim', runner(vesting, 'claim', native(vesting.policy.root, 2_000_000n), { height: 60n },
    payment => [payment], { chainOptions: { height: 100 }, lock: (60n << 8n) | 1n }), native(P, 2_000_000n));

  // These two allow no change output, so the fee coin is spent whole.
  const exact = (artifact, method, coin, args, outputs) => payment => {
    const chain = new MockChain();
    const utxo = chain.fund(coin);
    const otherInputs = [taker.spendInput(chain.fund(taker, 300_000n))];
    return chain.call({ artifact, method, utxo, args, outputs: outputs(payment), otherInputs, signers: [taker] });
  };
  const partial = gallery('limit-order', 'PartialLimitOrder', { quote: NONE, price: 10n, seller: P });
  checkPayment('PartialLimitOrder.fill', exact(partial, 'fill', bare(TOKEN, partial.policy.root, 10_000n), { sold: 4_000n, buyer: taker.payoutRootBytes },
    payment => [payment, bare(TOKEN, partial.policy.root, 6_000n), bare(TOKEN, taker.payoutRoot, 4_000n)]), native(P, 40_000n));
  const allowance = gallery('stateful-allowance', 'StatefulAllowance', { spender: taker.publicKeyHex, recipient: P, per_call: 20_000n, expected_path: '0100' });
  const budget = (value, left) => ({ flags: 0, value, branches: [allowance.policy.root, hex(sha256(vmNumber(left, 16)))], paths: [[0]] });
  checkPayment('StatefulAllowance.spend', exact(allowance, 'spend', budget(100_000n, 50_000n), { budget: 50_000n, amount: 20_000n, signature: null },
    payment => [budget(80_000n, 30_000n), payment]), native(P, 20_000n));

  // The oracle's price coin is read, not spent.
  const priceCoin = { flags: 1, value: 1n, tokenId: TOKEN_B, branches: [oracle.payoutRoot, hex(stateHash([vmNumber(1_000_000n, 16)]))], paths: [[0]] };
  const setup = chain => ({ reads: [chain.fund(priceCoin)] });
  const option = gallery('oracle-price', 'PriceOption', { feed: TOKEN_B, strike: 100n, above: P, below: P });
  checkPayment('PriceOption.settle', runner(option, 'settle', native(option.policy.root, 1_000_000n), { price: 1_000_000n }, payment => [payment], { setup }), native(P, 1_000_000n), 989_999n);
  const lost = gallery('oracle-price', 'PriceOption', { feed: TOKEN_B, strike: 2_000_000n, above: taker.payoutRoot, below: P });
  checkPayment('PriceOption.settle below the strike', runner(lost, 'settle', native(lost.policy.root, 1_000_000n), { price: 1_000_000n }, payment => [payment], { setup }), native(P, 1_000_000n), 989_999n);
  const loan = gallery('oracle-liquidation', 'Loan', { feed: TOKEN_B, debt: 1_000_000n, lender: P, borrower_key: taker.publicKeyHex });
  checkPayment('Loan.liquidate', runner(loan, 'liquidate', native(loan.policy.root, 1_000_000n), { price: 1_000_000n }, payment => [payment], { setup }), native(P, 1_000_000n), 989_999n);
  checkPayment('Loan.repay', runner(loan, 'repay', native(loan.policy.root, 1_000_000n), { signature: null }, payment => [payment], { signers: [taker] }), native(P, 1_000_000n));
});

// Below: payments that are visible but are not what the payee is owed.
const spendOf = (utxo, artifact, methodName, args = {}, ...companions) => ({
  kind: 'spend', prevTxid: utxo.txid, prevIndex: utxo.vout, sequence: 0xffffffff, coin: utxo.output, pathIndex: 0,
  witnesses: [{ artifact, methodName, args }, ...companions],
});
/** Run `contracts` ([artifact, method, args, coin]) as inputs 0, 1, ... of one transaction, then the taker's `coins`. */
function together(contracts, coins, outputs, { height = 100, reads = [], lock, ...more } = {}) {
  const chain = new MockChain({ height });
  const utxos = contracts.map(([, , , coin]) => chain.fund(coin));
  const otherInputs = [
    ...contracts.slice(1).map(([artifact, method, args], i) => spendOf(utxos[i + 1], artifact, method, args)),
    ...coins.map(coin => (coin.artifact ? spendOf(chain.fund(coin.coin), coin.artifact, coin.method, coin.args) : taker.spendInput(chain.fund(coin)))),
  ];
  const readCoins = reads.map(coin => chain.fund(coin));
  chain.fund(taker, 1_000_000_000n);
  chain.advanceBlocks(1);
  const [artifact, method, args] = contracts[0];
  return chain.call({ artifact, method, utxo: utxos[0], args, outputs, otherInputs, reads: readCoins, payer: taker, ...(lock && { lock }), ...more });
}
const PRICE = { flags: 1, value: 1n, tokenId: TOKEN_B, branches: [oracle.payoutRoot, hex(stateHash([vmNumber(1_000_000n, 16)]))], paths: [[0]] };
const optionOf = strike => gallery('oracle-price', 'PriceOption', { feed: TOKEN_B, strike, above: P, below: P });
const loanOf = debt => gallery('oracle-liquidation', 'Loan', { feed: TOKEN_B, debt, lender: P, borrower_key: taker.publicKeyHex });
const vestingOf = start => gallery('vesting', 'LinearVesting', { beneficiary: P, total: 2_000_000n, start, end: 50n });
const saleOf = price_num => gallery('fixed-price-sale', 'FixedPriceSale', { owner: payee.publicKeyHex, seller: P, price_num, price_den: 1n });
const holding = (artifact, value) => native(artifact.policy.root, value);
/** A coin anyone can spend; it authorizes `root` as the state of any output, which consensus otherwise refuses. */
const STAMP = compileContract(`pragma edition "2026.2";
contract Stamp<tag: Int> { function stamp(root: Bytes32) {
  require(tag == 7);
  let a: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
  let t: Bytes(8192) = cat(cat(a, num2bin(1, 2)), root);
  require(enforce_output(t, 0));
} }`, { contract: 'Stamp', bindings: { Stamp: { tag: 7n } } });
const stamperOf = root => ({ artifact: STAMP, method: 'stamp', args: { root }, coin: holding(STAMP, 1_000_000n) });
const LOCK_60 = (60n << 8n) | 1n;

test('the oracle examples refuse a payment in a worthless token', () => {
  const junk = bare(JUNK, P, 1_000_000n);
  const attackerCoins = [bare(JUNK, taker.payoutRoot, 1_000_000n)];
  const loan = loanOf(1_000_000n);
  const cases = [
    ['PriceOption.settle', optionOf(100n), 'settle', { price: 1_000_000n }],
    ['Loan.liquidate', loan, 'liquidate', { price: 1_000_000n }],
    ['Loan.repay', loan, 'repay', { signature: null }],
  ];
  for (const [name, artifact, method, args] of cases) {
    const pay = out => together([[artifact, method, args, holding(artifact, 1_000_000n)]], attackerCoins, [out], { reads: [PRICE] });
    refused(pay(junk), `${name}: a worthless token was taken as payment`);
    expectSuccess(pay(native(P, 1_000_000n)), `${name}: XPI`);
  }
});

test('a sale and a vesting coin refuse a worthless payment, and keep the rest', () => {
  const sale = saleOf(100n);
  const vesting = gallery('vesting', 'LinearVesting', { beneficiary: P, total: 2_000_000n, start: 0n, end: 120n });
  const got = bare(TOKEN, taker.payoutRoot, 4_000n);
  const cases = [
    ['FixedPriceSale.buy', [sale, 'buy', { tokens: 4_000n }, bare(TOKEN, sale.policy.root, 10_000n)], native(P, 400_000n), bare(TOKEN, sale.policy.root, 6_000n), [got], {}],
    ['LinearVesting.claim', [vesting, 'claim', { height: 60n }, holding(vesting, 2_000_000n)], native(P, 1_000_000n), holding(vesting, 1_000_000n), [], { lock: LOCK_60 }],
  ];
  for (const [name, contract, payment, kept, more, options] of cases) {
    const junk = bare(JUNK, taker.payoutRoot, 3_000_000n);
    const pay = (first, second) => together([contract], [junk, bare(TOKEN, taker.payoutRoot, 1n)], [first, second, ...more], options);
    expectSuccess(pay(payment, kept), `${name}: paid and kept`);
    refused(pay({ ...payment, flags: 1, tokenId: JUNK }, kept), `${name}: a worthless token taken as payment`);
    refused(pay(payment, { ...kept, value: kept.value - 1n }), `${name}: one unit of the rest is missing`);
    refused(pay(payment, { ...kept, branches: [taker.payoutRoot] }), `${name}: the taker keeps the rest`);
    refused(pay(payment, { ...kept, flags: 1, tokenId: JUNK }), `${name}: the rest swapped for a worthless token`);
  }
});

test('one payment never settles two example contracts of one payee', () => {
  const [saleA, saleB] = [saleOf(100n), saleOf(90n)];
  const sales = [
    [saleA, 'buy', { tokens: 10_000n }, bare(TOKEN, saleA.policy.root, 10_000n)],
    [saleB, 'buy', { tokens: 10_000n }, bare(TOKEN_B, saleB.policy.root, 10_000n)],
  ];
  const got = id => bare(id, taker.payoutRoot, 10_000n);
  refused(together(sales, [], [native(P, 1_000_000n), got(TOKEN), got(TOKEN_B)]), 'two sales settled by one payment');
  expectSuccess(together(sales, [], [native(P, 1_000_000n), got(TOKEN), native(P, 900_000n), got(TOKEN_B)]), 'two sales, two payments');

  const order = gallery('limit-order', 'LimitOrder', { quote: TOKEN, price: 30_000n, settlement: P });
  const orders = [1, 2].map(() => [order, 'fill', {}, holding(order, 1_000_000n)]);
  const paid = bare(TOKEN, P, 30_000n);
  const filler = native(taker.payoutRoot, 100_000n);
  refused(together(orders, [bare(TOKEN, taker.payoutRoot, 30_000n)], [paid, filler, filler]), 'two limit orders settled by one payment');
  // A fee coin may stand first: the payment moves with the order.
  const late = new MockChain();
  const [feeCoin, orderCoin, quoteCoin] = [native(taker.payoutRoot, 5_000_000n), holding(order, 1_000_000n), bare(TOKEN, taker.payoutRoot, 30_000n)].map(coin => late.fund(coin));
  expectSuccess(late.call({ artifact: taker.artifact, method: 'spend', utxo: feeCoin, args: { sig: null }, payer: taker, outputs: [filler, filler, paid],
    otherInputs: [spendOf(orderCoin, order, 'fill'), taker.spendInput(quoteCoin)] }), 'order at input 1, payment at output 2');

  const [early, later] = [vestingOf(1n), vestingOf(2n)];
  const claims = [early, later].map(v => [v, 'claim', { height: 60n }, holding(v, 2_000_000n)]);
  refused(together(claims, [], [native(P, 2_000_000n), filler, filler], { lock: LOCK_60 }), 'two vesting coins settled by one payment');
  expectSuccess(together(claims, [], [native(P, 2_000_000n), filler, native(P, 2_000_000n)], { lock: LOCK_60 }), 'two vesting coins, two payments');

  const [low, high] = [optionOf(100n), optionOf(200n)];
  const loans = [loanOf(1_000_000n), loanOf(1_100_000n)];
  for (const [name, contracts] of [
    ['options', [low, high].map(o => [o, 'settle', { price: 1_000_000n }, holding(o, 1_000_000n)])],
    ['liquidated loans', loans.map(l => [l, 'liquidate', { price: 1_000_000n }, holding(l, 1_000_000n)])],
    ['repaid loans', loans.map(l => [l, 'repay', { signature: null }, holding(l, 1_000_000n)])],
  ]) {
    const pay = native(P, 1_100_000n);
    refused(together(contracts, [], [pay, filler, filler], { reads: [PRICE] }), `two ${name} settled by one payment`);
    expectSuccess(together(contracts, [], [pay, filler, pay], { reads: [PRICE] }), `two ${name}, two payments`);
  }
});

// Three coins of the payee that anyone may pay out to them: none is a payment by the taker.
// The contracts paid below allow no change output, so the fee coin is spent whole.
const whole = { payer: undefined, signers: [taker] };
const feeCoin = native(taker.payoutRoot, 500_000n);
const payeesOwnCoins = value => {
  const [vesting, option, loan] = [vestingOf(1n), optionOf(100n), loanOf(2_000_000n)];
  return [
    ['vested coin', [vesting, 'claim', { height: 60n }, holding(vesting, value)], { lock: LOCK_60, ...whole }],
    ['option payout', [option, 'settle', { price: 1_000_000n }, holding(option, value)], { reads: [PRICE], ...whole }],
    ['loan collateral', [loan, 'liquidate', { price: 1_000_000n }, holding(loan, value)], { reads: [PRICE], ...whole }],
  ];
};

test("PartialLimitOrder is not paid with the seller's own money", () => {
  const partial = gallery('limit-order', 'PartialLimitOrder', { quote: NONE, price: 500n, seller: P });
  const order = [partial, 'fill', { sold: 4_000n, buyer: taker.payoutRootBytes }, bare(TOKEN, partial.policy.root, 10_000n)];
  const [paid, ...rest] = [native(P, 2_000_000n), bare(TOKEN, partial.policy.root, 6_000n), bare(TOKEN, taker.payoutRoot, 4_000n)];
  for (const [name, contract, options] of payeesOwnCoins(2_000_000n)) {
    refused(together([contract, order], [feeCoin], [paid, ...rest], options), `order paid with the seller's own ${name}`);
  }
  const money = native(taker.payoutRoot, 2_500_000n);
  expectSuccess(together([order], [money], [paid, ...rest], whole), 'order at input 0, payment at output 0');
  expectSuccess(together([order], [money], [rest[0], paid, rest[1]], whole), 'order at input 0, payment at output 1');
});

test("StatefulAllowance is not paid with the recipient's own money", () => {
  const allowance = gallery('stateful-allowance', 'StatefulAllowance', { spender: taker.publicKeyHex, recipient: P, per_call: 200_000n, expected_path: '0100' });
  const budget = (value, left) => ({ flags: 0, value, branches: [allowance.policy.root, hex(sha256(vmNumber(left, 16)))], paths: [[0]] });
  const spend = [allowance, 'spend', { budget: 500_000n, amount: 200_000n, signature: null }, budget(900_000n, 500_000n)];
  const [paid, left] = [native(P, 200_000n), budget(700_000n, 300_000n)];
  for (const [name, contract, options] of payeesOwnCoins(200_000n)) {
    refused(together([contract, spend], [feeCoin], [paid, left], options), `allowance paid with the recipient's own ${name}`);
  }
  expectSuccess(together([spend], [feeCoin], [left, paid], whole), 'allowance, payment at output 1');
  expectSuccess(together([spend], [feeCoin], [paid, left], whole), 'allowance, payment at output 0');
});

test('the oracle examples pay a coin of tokens in full', () => {
  // 10,000 atoms of an XPI coin may go to the fee. A token pays no fee: what the payee misses, the settler keeps.
  const [option, loan] = [optionOf(100n), loanOf(1_000_000n)];
  for (const [name, artifact, method] of [['PriceOption.settle', option, 'settle'], ['Loan.liquidate', loan, 'liquidate']]) {
    const pay = value => together([[artifact, method, { price: 1_000_000n }, bare(TOKEN, artifact.policy.root, 10_000n)]], [],
      [bare(TOKEN, P, value), ...(value < 10_000n ? [bare(TOKEN, taker.payoutRoot, 10_000n - value)] : [])], { reads: [PRICE] });
    for (const value of [0n, 1n, 9_999n]) refused(pay(value), `${name}: ${value} of 10,000 tokens paid`);
    expectSuccess(pay(10_000n), `${name}: 10,000 of 10,000 tokens`);
  }
});

test('the std limit order refuses a payment in another token or stamped with state', () => {
  const order = std('std/defi/indexed-limit-order', { maker: payee.publicKeyHex, maker_payout: P, quote_token: TOKEN, quote_rules: NONE, price_num: 1n, price_den: 1n, min_fill: 1_000n });
  const root = stateHash([vmNumber(1n, 16)]);
  const fill = [order, 'fill', { fill_amount: 10_000n, payout_idx: 0n, remainder_idx: 1n }, holding(order, 10_000n)];
  const pay = (output, ...more) => together([fill], [bare(output.tokenId, taker.payoutRoot, 10_000n), ...more], [output]);
  expectSuccess(pay(bare(TOKEN, P, 10_000n)), 'the quote token');
  refused(pay(bare(JUNK, P, 10_000n)), 'a worthless token taken as payment');
  refused(pay({ ...bare(TOKEN, P, 10_000n), flags: 5, stateRoot: hex(root) }, stamperOf(root)), 'a stamped payment accepted');

  // Under transfer rules the payment is exactly [rules, maker] on the path [0, 1].
  const rules = std('std/tokens/standard-transfer-rules');
  const R = rules.policy.root;
  const ruled = std('std/defi/indexed-limit-order', { maker: payee.publicKeyHex, maker_payout: P, quote_token: TOKEN, quote_rules: R, price_num: 1n, price_den: 1n, min_fill: 1_000n });
  const quote = (branches, paths = [[0, 1]]) => ({ flags: 1, value: 10_000n, tokenId: TOKEN, branches, paths });
  const settle = output => {
    const chain = new MockChain();
    const [orderCoin, quoteCoin] = [holding(ruled, 10_000n), quote([R, taker.payoutRoot])].map(coin => chain.fund(coin));
    chain.fund(taker, 1_000_000_000n);
    return chain.call({ artifact: ruled, method: 'fill', args: fill[2], utxo: orderCoin, payer: taker, outputs: [output],
      otherInputs: [spendOf(quoteCoin, rules, 'transfer', {}, { artifact: taker.artifact, methodName: 'spend', args: { sig: null } })] });
  };
  expectSuccess(settle(quote([R, P])), 'the ruled quote token');
  for (const [name, output] of [['somebody else', quote([R, taker.payoutRoot])], ['a third branch', quote([R, P, JUNK])], ['a third branch on the path', quote([R, P, JUNK], [[0, 1, 2]])],
    ['the branches swapped', quote([P, R])], ['the rules only', quote([R], [[0]])]]) refused(settle(output), `ruled payment: ${name}`);
});

test('the example contracts refuse a payment stamped with contract state', () => {
  const root = stateHash([vmNumber(1n, 16)]);
  const stamper = stamperOf(root);
  const stamped = output => ({ ...output, flags: output.flags | 4, stateRoot: hex(root) });
  const order = gallery('limit-order', 'LimitOrder', { quote: TOKEN, price: 30_000n, settlement: P });
  const [vesting, option, loan] = [vestingOf(1n), optionOf(100n), loanOf(1_000_000n)];
  const cases = [
    ['LimitOrder.fill', [order, 'fill', {}, holding(order, 1_000_000n)], bare(TOKEN, P, 30_000n), [bare(TOKEN, taker.payoutRoot, 30_000n)]],
    ['LinearVesting.claim', [vesting, 'claim', { height: 60n }, holding(vesting, 2_000_000n)], native(P, 2_000_000n), [], { lock: LOCK_60 }],
    ['PriceOption.settle', [option, 'settle', { price: 1_000_000n }, holding(option, 1_000_000n)], native(P, 1_000_000n), [], { reads: [PRICE] }],
    ['Loan.liquidate', [loan, 'liquidate', { price: 1_000_000n }, holding(loan, 1_000_000n)], native(P, 1_000_000n), [], { reads: [PRICE] }],
    ['Loan.repay', [loan, 'repay', { signature: null }, holding(loan, 1_000_000n)], native(P, 1_000_000n), []],
  ];
  for (const [name, contract, payment, coins, options] of cases) {
    refused(together([contract], [...coins, stamper], [stamped(payment)], options), `${name}: stamped payment accepted`);
    expectSuccess(together([contract], coins, [payment], options), `${name}: plain payment`);
  }
});

test('RoyaltyTransferRules: one output is never the royalty of two collections or the price of an order', () => {
  const rulesOf = min => std('std/nft/royalty-transfer-rules', { creator: payee.publicKeyHex, creator_wallet: P, min_royalty_xpi: min });
  const [A, B] = [rulesOf(300_000n), rulesOf(200_000n)];
  const holder = { artifact: taker.artifact, methodName: 'spend', args: { sig: null } };
  const nft = (rules, tokenId, owner = taker.payoutRoot) => ({ flags: 1, value: 1n, tokenId, branches: [rules.policy.root, owner], paths: [[0, 1]] });
  const move = (rules, utxo) => spendOf(utxo, rules, 'transfer_with_royalty', {}, holder);
  /** Inputs from `build(chain)`, then one fee coin of the taker; the change goes last. */
  const run = (build, outputs) => {
    const chain = new MockChain();
    const [first, ...rest] = build(chain);
    const fee = taker.spendInput(chain.fund(taker, 1_000_000_000n));
    const [main, ...companions] = first.witnesses;
    return chain.call({ artifact: main.artifact, method: main.methodName, args: main.args, companions, utxo: { txid: first.prevTxid, vout: first.prevIndex, output: first.coin },
      otherInputs: [...rest, fee], outputs, signers: [taker], payer: taker });
  };
  const both = chain => [move(A, chain.fund(nft(A, TOKEN))), move(B, chain.fund(nft(B, TOKEN_B)))];
  const [a, b] = [nft(A, TOKEN), nft(B, TOKEN_B)];
  refused(run(both, [a, b, native(P, 300_000n)]), 'two collections moved for one royalty');
  refused(run(both, [a, native(P, 300_000n), b, native(P, 199_999n)]), 'second collection one atom short');
  expectSuccess(run(both, [a, native(P, 300_000n), b, native(P, 200_000n)]), 'each collection paid beside its own input');
  // Past the outputs of all three inputs, output 6 + i belongs to input i.
  const filler = native(taker.payoutRoot, 100_000n);
  const past = (x, y) => [a, b, filler, filler, filler, filler, native(P, x), native(P, y)];
  expectSuccess(run(both, past(300_000n, 200_000n)), 'each collection paid after the paired outputs');
  refused(run(both, past(200_000n, 300_000n)), 'royalties of two collections swapped');

  // The creator sells a rule-less token at input 0; the taker moves an NFT of theirs at input 1.
  const order = std('std/defi/indexed-limit-order', {
    maker: payee.publicKeyHex, maker_payout: P, quote_token: NONE, quote_rules: NONE, price_num: 100n, price_den: 1n, min_fill: 1_000n,
  });
  const buyAndMove = chain => [
    spendOf(chain.fund(bare(TOKEN_B, order.policy.root, 10_000n)), order, 'fill', { fill_amount: 10_000n, payout_idx: 0n, remainder_idx: 1n }),
    move(A, chain.fund(nft(A, TOKEN))),
  ];
  const bought = bare(TOKEN_B, taker.payoutRoot, 10_000n);
  refused(run(buyAndMove, [native(P, 1_000_000n), bought, a]), 'the price of an order counted as a royalty');
  expectSuccess(run(buyAndMove, [native(P, 1_000_000n), bought, a, native(P, 300_000n)]), 'price and royalty paid');

  // A partial fill of a royalty-bearing token still works: the royalty follows the paired outputs.
  const seller = TestWallet.fromSeed('hidden payment seller');
  const ruledOrder = std('std/defi/indexed-limit-order', {
    maker: seller.publicKeyHex, maker_payout: seller.payoutRoot, quote_token: NONE, quote_rules: NONE, price_num: 100n, price_den: 1n, min_fill: 1_000n,
  });
  const lot = (owner, value) => ({ ...nft(A, TOKEN, owner), value });
  const fillRuled = chain => [spendOf(chain.fund(lot(ruledOrder.policy.root, 10_000n)), A, 'transfer_with_royalty', {},
    { artifact: ruledOrder, methodName: 'fill', args: { fill_amount: 4_000n, payout_idx: 0n, remainder_idx: 1n } })];
  const partial = royalty => [native(seller.payoutRoot, 400_000n), lot(ruledOrder.policy.root, 6_000n), lot(taker.payoutRoot, 4_000n), filler, native(P, royalty)];
  expectSuccess(run(fillRuled, partial(300_000n)), 'partial fill of a royalty-bearing token');
  refused(run(fillRuled, partial(299_999n)), 'partial fill one atom short of the royalty');
});

test('nobody can add their own branch to the coins of the example pool and vault', () => {
  const rules = std('std/tokens/standard-transfer-rules');
  const R = rules.policy.root;
  const transfer = { artifact: rules, methodName: 'transfer', args: {} };
  const holder = { artifact: taker.artifact, methodName: 'spend', args: { sig: null } };
  const mine = (tokenId, value) => ({ flags: 1, value, tokenId, branches: [R, taker.payoutRoot], paths: [[0, 1]] });
  const ransom = coin => ({ ...coin, branches: [...coin.branches, taker.payoutRoot], paths: [[0, 1, 2]] });

  const pool = gallery('atomic-dex-swap', 'AtomicDexPool', { token_a: TOKEN, token_b: TOKEN_B, rules_a: R, rules_b: R, fee_bps: 30n });
  const reserve = (tokenId, value) => ({ flags: 1, value, tokenId, branches: [pool.policy.root, R], paths: [[0, 1]] });
  const swap = (method, x, y, change) => {
    const chain = new MockChain();
    const [first, second, paid] = [reserve(TOKEN, 1_000_000n), reserve(TOKEN_B, 1_000_000n), mine(x, 1_000n)].map(coin => chain.fund(coin));
    chain.fund(taker, 1_000_000_000n);
    const [inX, outY] = change([reserve(x, 1_001_000n), reserve(y, 999_100n)]);
    return chain.call({ artifact: pool, method, args: { min_out: 1n }, companions: [transfer], utxo: first, payer: taker, outputs: [inX, outY, mine(y, 900n)],
      otherInputs: [spendOf(second, pool, method, { min_out: 1n }, transfer), spendOf(paid, rules, 'transfer', {}, holder)] });
  };
  for (const [method, x, y] of [['swap_a_for_b', TOKEN, TOKEN_B], ['swap_b_for_a', TOKEN_B, TOKEN]]) {
    refused(swap(method, x, y, ([p, q]) => [ransom(p), q]), `${method}: the reserve paid in took an extra branch`);
    refused(swap(method, x, y, ([p, q]) => [p, ransom(q)]), `${method}: the reserve paid out took an extra branch`);
    expectSuccess(swap(method, x, y, same => same), method);
  }

  const vault = gallery('wrapped-token-vault', 'WrappedVault', { underlying_token: TOKEN, underlying_rules: R });
  const wrapped = gallery('wrapped-token-vault', 'WrappedToken', { underlying_token: TOKEN, vault_branch: vault.policy.root, underlying_rules: R, wrapped_rules: R });
  const W = wrapped.policy.root;
  const state = stateHash([Uint8Array.from(Buffer.from(W, 'hex'))]);
  const kept = value => ({ flags: 5, value, tokenId: TOKEN, stateRoot: hex(state), branches: [vault.policy.root, R], paths: [[0, 1]] });
  const withdraw = change => {
    const chain = new MockChain();
    const stamper = stamperOf(state);
    const [vaultCoin, receipt, stampCoin] = [kept(1_000n), mine(W, 1_000n), stamper.coin].map(coin => chain.fund(coin));
    chain.fund(taker, 1_000_000_000n);
    return chain.call({ artifact: vault, method: 'withdraw', args: { wrapped_token: Uint8Array.from(Buffer.from(W, 'hex')), withdraw_amount: 1n }, companions: [transfer],
      utxo: vaultCoin, payer: taker, otherInputs: [spendOf(receipt, rules, 'transfer', {}, holder), spendOf(stampCoin, STAMP, 'stamp', stamper.args)], outputs: [change(kept(999n)), mine(TOKEN, 1n), mine(W, 999n)] });
  };
  refused(withdraw(ransom), 'withdraw: the vault coin took an extra branch');
  expectSuccess(withdraw(coin => coin), 'withdraw');
});
