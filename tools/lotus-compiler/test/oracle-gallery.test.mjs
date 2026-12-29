// Gallery: an oracle's price coin read without spending it (read inputs), a
// price option settled on it, and a loan liquidated on it. A superseded
// (spent) price coin cannot be read, so a stale price is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileContract } from '../dist/generic.js';
import { hex } from '../dist/compiler.js';
import { stateHash, vmNumber } from '../dist/vm.js';
import { contractMintIntent, finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { MockChain, TestWallet, expectReject, expectSuccess } from '../dist/testing.js';

const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}`, import.meta.url), 'utf8');
const fixture = JSON.parse(readFileSync(new URL('./fixtures/read-inputs-gallery.json', import.meta.url), 'utf8'));

const oracle = TestWallet.fromSeed('gallery oracle');
const alice = TestWallet.fromSeed('gallery alice');
const bob = TestWallet.fromSeed('gallery bob');
const carol = TestWallet.fromSeed('gallery carol');
const mallory = TestWallet.fromSeed('gallery mallory');

const feedToken = (key = oracle) =>
  compileContract(gallery('oracle-price.lotus'), { contract: 'PriceFeed', bindings: { PriceFeed: { oracle: key.publicKeyHex } } });
const FEED = feedToken();
const FEED_ID = FEED.policy.root;
const option = () => compileContract(gallery('oracle-price.lotus'), {
  contract: 'PriceOption',
  bindings: { PriceOption: { feed: FEED_ID, strike: 100n, above: alice.payoutRoot, below: bob.payoutRoot } },
});
const loan = () => compileContract(gallery('oracle-liquidation.lotus'), {
  contract: 'Loan',
  bindings: { Loan: { feed: FEED_ID, debt: 1_000_000n, lender: carol.payoutRoot, borrower_key: alice.publicKeyHex } },
});

// The price commitment the contracts compute: bytes32(state_hash(num2bin(price, 16))).
const commitment = (price) => hex(stateHash([vmNumber(price, 16)]));
const priceCoin = (price, tokenId = FEED_ID, flags = 1) => ({
  flags,
  value: flags & 1 ? 1n : 1_000_000n,
  ...(flags & 1 ? { tokenId } : {}),
  branches: [oracle.payoutRoot, commitment(price)],
  paths: [[0]],
});
const contractCoin = (artifact, value) => ({ flags: 0, value, branches: [artifact.policy.root], paths: [[0]] });

/** The oracle mints the one feed coin, carrying its first price. */
function publishFirst(chain, price) {
  const [funding] = chain.utxosOf(oracle);
  const intent = contractMintIntent(FEED, 'publish', {
    chainId: chain.chainId,
    inputs: [oracle.spendInput(funding)],
    outputs: [priceCoin(price)],
    change: { output: { flags: 0, branches: [oracle.payoutRoot], paths: [[0]] } },
    fee: { parameters: chain.feeParameters },
  }, { signature: null });
  const plan = prepareTransactionCall(intent);
  const result = expectSuccess(chain.submit(finalizeTransactionCall(plan, oracle.signPlan(plan)), { artifacts: [FEED, oracle.artifact] }), 'publish');
  return result.createdUtxos.find((u) => u.output.tokenId === FEED_ID);
}

/** The oracle replaces its price coin: the old one is spent. */
function republish(chain, coin, price) {
  const result = expectSuccess(chain.call({
    artifact: oracle.artifact, method: 'spend', utxo: coin, args: { sig: null },
    outputs: [priceCoin(price)], payer: oracle,
  }), 'republish');
  return result.createdUtxos.find((u) => u.output.tokenId === FEED_ID);
}

function setup() {
  const chain = new MockChain({ height: 100 });
  chain.fund(oracle, 10_000_000n);
  chain.fund(alice, 10_000_000n);
  chain.fund(carol, 10_000_000n);
  chain.fund(mallory, 10_000_000n);
  chain.advanceBlocks(1);
  return chain;
}

test('the oracle gallery compiles to its fixture bytes', () => {
  const compiled = { PriceFeed: FEED, PriceOption: option(), Loan: loan() };
  for (const [name, artifact] of Object.entries(compiled)) {
    const pinned = fixture.contracts[name];
    assert.equal(artifact.policy.root, pinned.root, name);
    assert.deepEqual(artifact.methods.map((m) => [m.name, m.scriptHex, m.leaf]), pinned.methods, name);
  }
  // READCOIN (0x86) with a literal field before it; TXREADCOUNT is not needed.
  const settle = compiled.PriceOption.methods[0];
  assert.ok(settle.sourceMap.some((x) => x.op === 'READCOIN'));
  assert.match(settle.scriptHex, /004f86/); // read 0, field 2 (token id): 00 4f 86
  assert.match(settle.scriptHex, /005386/); // read 0, field 6 (branch 1): 00 53 86
});

test('a price option settles on the oracle\'s current price coin', () => {
  const chain = setup();
  const feed = publishFirst(chain, 120n);
  const artifact = option();
  const coin = chain.fund(contractCoin(artifact, 1_000_000n));
  chain.advanceBlocks(1);
  const snap = chain.snapshot();
  const settle = (price, to, reads = [feed]) => chain.call({
    artifact, method: 'settle', utxo: coin, args: { price }, outputs: [to.output(995_000n)], payer: alice, reads,
  });
  const paid = expectSuccess(settle(120n, alice), 'settle at the current price');
  // The read coin stays: it is neither spent nor moved.
  assert.ok(chain.getUtxo(feed.txid, feed.vout));
  assert.ok(paid.wire.length > 0);
  chain.restore(snap);
  // The settler cannot pick the price: a price other than the coin's fails,
  // and paying the losing side fails.
  expectReject(settle(90n, bob), /PriceOption\.settle \(<source>:40:/); // the price check
  chain.restore(snap);
  expectReject(settle(120n, bob), /PriceOption\.settle \(<source>:47:/); // the payout
  chain.restore(snap);
  // Without a read there is no price.
  expectReject(settle(120n, alice, []), /read index out of range/);
});

test('a forged price coin is refused by its token id', () => {
  const chain = setup();
  publishFirst(chain, 120n);
  const artifact = option();
  const coin = chain.fund(contractCoin(artifact, 1_000_000n));
  // Mallory copies the price coin's branches with her own price, as a native
  // coin, as a coin of a token she issues herself, and as a 0-value copy of the real feed token.
  const nativeForgery = chain.fund(priceCoin(50n, undefined, 0));
  const otherToken = feedToken(mallory).policy.root;
  const tokenForgery = chain.fund(priceCoin(50n, otherToken));
  const zeroValueForgery = chain.fund({ ...priceCoin(50n, FEED_ID, 1), value: 0n });
  chain.advanceBlocks(1);
  for (const forged of [nativeForgery, tokenForgery, zeroValueForgery]) {
    const snap = chain.snapshot();
    expectReject(chain.call({
      artifact, method: 'settle', utxo: coin, args: { price: 50n }, outputs: [bob.output(995_000n)], payer: mallory, reads: [forged],
    }), /PriceOption\.settle \(<source>:39:/); // the token id and positive value check
    chain.restore(snap);
  }
  // Nor can she mint the oracle's feed token.
  const [funding] = chain.utxosOf(mallory);
  const intent = contractMintIntent(FEED, 'publish', {
    chainId: chain.chainId, inputs: [mallory.spendInput(funding)], outputs: [priceCoin(50n)],
    change: { output: { flags: 0, branches: [mallory.payoutRoot], paths: [[0]] } }, fee: { parameters: chain.feeParameters },
  }, { signature: null });
  const plan = prepareTransactionCall(intent);
  expectReject(chain.submit(finalizeTransactionCall(plan, mallory.signPlan(plan))), /CHECKSIGVERIFY false/);
});

test('a superseded price coin cannot be read: the stale price is refused', () => {
  const chain = setup();
  const old = publishFirst(chain, 120n);
  const artifact = option();
  const coin = chain.fund(contractCoin(artifact, 1_000_000n));
  chain.advanceBlocks(1);
  const current = republish(chain, old, 80n);
  // Still the same block as the update: the new coin is not yet readable.
  expectReject(chain.call({
    artifact, method: 'settle', utxo: coin, args: { price: 80n }, outputs: [bob.output(995_000n)], payer: alice, reads: [current],
  }), /read coin missing/);
  chain.advanceBlocks(1);
  const snap = chain.snapshot();
  // The old price (120, which would pay alice) is gone with its coin.
  expectReject(chain.call({
    artifact, method: 'settle', utxo: coin, args: { price: 120n }, outputs: [alice.output(995_000n)], payer: alice, reads: [old],
  }), /read coin missing/);
  chain.restore(snap);
  expectSuccess(chain.call({
    artifact, method: 'settle', utxo: coin, args: { price: 80n }, outputs: [bob.output(995_000n)], payer: alice, reads: [current],
  }), 'settle at the new price');
});

test('loan liquidation reads the current price, and a stale price is refused', () => {
  const chain = setup();
  const artifact = loan();
  const coin = chain.fund(contractCoin(artifact, 1_000_000n));
  // Collateral 1,000,000 atoms against debt 1,000,000: liquidation needs a
  // price below 1,500,000 (atoms * price / 1e6 < 1.5 * debt).
  const old = publishFirst(chain, 1_000_000n);
  chain.advanceBlocks(1);
  const liquidate = (price, reads) => chain.call({
    artifact, method: 'liquidate', utxo: coin, args: { price }, outputs: [carol.output(995_000n)], payer: carol, reads,
  });
  let snap = chain.snapshot();
  expectSuccess(liquidate(1_000_000n, [old]), 'liquidate at a low current price');
  chain.restore(snap);
  // The market recovers: the oracle publishes 2,000,000 and its old coin is spent.
  const current = republish(chain, old, 2_000_000n);
  chain.advanceBlocks(1);
  snap = chain.snapshot();
  // The day-old low price cannot be replayed: its coin is spent.
  expectReject(liquidate(1_000_000n, [old]), /read coin missing/);
  chain.restore(snap);
  // At the current price the loan is healthy.
  expectReject(liquidate(2_000_000n, [current]), /Loan\.liquidate \(<source>:29:/);
  chain.restore(snap);
  // Nor can the liquidator claim the low price against the current coin.
  expectReject(liquidate(1_000_000n, [current]), /Loan\.liquidate \(<source>:27:/);
  chain.restore(snap);
  // The borrower may still repay.
  expectSuccess(chain.call({
    artifact, method: 'repay', utxo: coin, args: { signature: null }, outputs: [carol.output(1_000_000n)], payer: alice,
    signers: { signature: alice },
  }), 'repay');
});
