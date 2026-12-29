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
const hiddenShapes = payment => [
  ['extra path', { ...payment, branches: [P, JUNK], paths: [[0], [0, 1]] }],
  ['extra path, payee second', { ...payment, branches: [JUNK, P], paths: [[0, 1], [1]] }],
  ['unused branch', { ...payment, branches: [P, JUNK], paths: [[0]] }],
];

/** The plain payment to the payee is accepted; each hidden shape of the same payment is refused. */
function checkPayment(name, run, payment) {
  expectSuccess(run(payment), `${name}: plain payment`);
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
  const move = (coins, royalty) => {
    const chain = new MockChain();
    const utxos = coins.map(coin => chain.fund(coin));
    chain.fund(taker, 1_000_000_000n);
    const spend = utxo => ({
      kind: 'spend', prevTxid: utxo.txid, prevIndex: utxo.vout, sequence: 0xffffffff, coin: utxo.output, pathIndex: 0,
      witnesses: [{ artifact: rules, methodName: 'transfer_with_royalty', args: {} }, holder],
    });
    return chain.call({
      artifact: rules, method: 'transfer_with_royalty', utxo: utxos[0], args: {}, companions: [holder],
      otherInputs: utxos.slice(1).map(spend), outputs: [...coins, native(P, royalty)], payer: taker,
    });
  };
  checkPayment('royalty', payment => {
    const chain = new MockChain();
    const utxo = chain.fund(nft(TOKEN));
    chain.fund(taker, 1_000_000_000n);
    return chain.call({ artifact: rules, method: 'transfer_with_royalty', utxo, args: {}, companions: [holder], outputs: [nft(TOKEN), payment], payer: taker });
  }, native(P, 100_000n));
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
    payment => [bare(TOKEN, partial.policy.root, 6_000n), bare(TOKEN, taker.payoutRoot, 4_000n), payment]), native(P, 40_000n));
  const allowance = gallery('stateful-allowance', 'StatefulAllowance', { spender: taker.publicKeyHex, recipient: P, per_call: 20_000n, expected_path: '0100' });
  const budget = (value, left) => ({ flags: 0, value, branches: [allowance.policy.root, hex(sha256(vmNumber(left, 16)))], paths: [[0]] });
  checkPayment('StatefulAllowance.spend', exact(allowance, 'spend', budget(100_000n, 50_000n), { budget: 50_000n, amount: 20_000n, signature: null },
    payment => [budget(80_000n, 30_000n), payment]), native(P, 20_000n));

  // The oracle's price coin is read, not spent.
  const priceCoin = { flags: 1, value: 1n, tokenId: TOKEN_B, branches: [oracle.payoutRoot, hex(stateHash([vmNumber(1_000_000n, 16)]))], paths: [[0]] };
  const setup = chain => ({ reads: [chain.fund(priceCoin)] });
  const option = gallery('oracle-price', 'PriceOption', { feed: TOKEN_B, strike: 100n, above: P, below: P });
  checkPayment('PriceOption.settle', runner(option, 'settle', native(option.policy.root, 1_000_000n), { price: 1_000_000n }, payment => [payment], { setup }), native(P, 1_000_000n));
  const loan = gallery('oracle-liquidation', 'Loan', { feed: TOKEN_B, debt: 1_000_000n, lender: P, borrower_key: taker.publicKeyHex });
  checkPayment('Loan.liquidate', runner(loan, 'liquidate', native(loan.policy.root, 1_000_000n), { price: 1_000_000n }, payment => [payment], { setup }), native(P, 1_000_000n));
  checkPayment('Loan.repay', runner(loan, 'repay', native(loan.policy.root, 1_000_000n), { signature: null }, payment => [payment], { signers: [taker] }), native(P, 1_000_000n));
});
