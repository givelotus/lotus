// Payments from several wallets together, on real wallets over a small in-memory chain: real
// keys, coins, signatures, stored records and history rows.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { readActivity } from '../src/activity.js';
import { attachImmatureBalanceTracker } from '../src/immature-balance.js';
import { mergeWalletHistories, sweepWallet } from '../src/multi-wallet.js';

const XPI = 1_000_000n;
const CHECKPOINT = { height: 0, hash: '11'.repeat(32) };
const feeRefusal = required => `indexed-fee-too-low required=${required} paid=1 rate=1`;
const hex = bytes => (typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('hex'));
let server, wallets, network, chronik, sdk;
before(async () => {
  server = await startVite({ logLevel: 'error' });
  wallets = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
  network = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
  chronik = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
  sdk = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
});
after(() => server.close());

/** A chain with a mempool. Refuses unknown or already spent inputs. */
function testChain() {
  const chain = {
    tip: 200, epoch: 0, outputs: [], pool: new Map(), mined: new Map(), stores: new Map(), broadcasts: [],
    rate: { relayAtomsPerKcu: 52_952n, floorAtomsPerKcu: 13_239n, dustLimitAtoms: 546n },
    offline: new Set(), intercept: undefined,
  };
  let minted = 0;
  const root = wallet => network.lotusAddressRoot('regtest', wallet.localReceiveAddress().raw);
  const mint = (wallet, value, extra) => {
    minted += 1;
    chain.epoch += 1;
    chain.outputs.push({ txid: minted.toString(16).padStart(64, '0'), outIdx: 0, value, root: root(wallet), ...extra });
  };
  chain.fund = (wallet, ...values) => {
    const at = root(wallet);
    for (const value of values) mint(wallet, value, { root: at, height: 5, coinbase: false });
  };
  chain.mature = (wallet, value) => mint(wallet, value, { height: chain.tip - 10, coinbase: true });
  chain.mine = () => {
    chain.tip += 1;
    for (const txid of chain.pool.keys()) {
      chain.mined.set(txid, chain.tip);
      for (const output of chain.outputs) {
        if (output.txid === txid) output.height = chain.tip;
        if (output.spender === txid) output.spentHeight = chain.tip;
      }
    }
    chain.pool.clear();
  };
  /** The mined payments leave the chain and the mempool, and their coins are unspent again. */
  chain.reorg = () => {
    chain.tip += 1;
    chain.epoch += 1;
    chain.outputs = chain.outputs.filter(output => !chain.mined.has(output.txid));
    for (const output of chain.outputs) {
      if (!chain.mined.has(output.spender)) continue;
      delete output.spender;
      delete output.spentHeight;
    }
    chain.mined.clear();
  };
  const state = txid => (chain.mined.has(txid) ? 'confirmed' : chain.pool.has(txid) ? 'pending' : 'unknown');
  const coin = ({ txid, outIdx, value, height, coinbase, spender, spentHeight }) => ({
    txid, outIdx, value,
    ...(height === undefined ? { txStatus: 'unconfirmed' } : { height, coinbase: Boolean(coinbase) }),
    ...(spentHeight !== undefined ? { spentBy: { txid: spender, height: spentHeight } }
      : spender ? { unconfirmedSpend: { txid: spender, txStatus: 'unconfirmed' } } : {}),
  });
  const at = root => chain.outputs.filter(output => output.root === root);
  const reader = () => ({
    snapshotIdentity: `${chain.tip}:${chain.epoch}`,
    listUnspent: async root => at(root).filter(o => !o.spender && o.height !== undefined).map(coin),
    listAvailable: async root => at(root).filter(o => !o.spender).map(coin),
    listOutputs: async root => at(root).filter(o => o.height !== undefined).map(coin),
    listObservedOutputs: async root => at(root).map(coin),
    hasHistory: async root => at(root).some(o => o.height !== undefined),
    transactionState: async txid => state(txid),
    transactionStatus: async txid => (state(txid) === 'pending' ? 'unconfirmed' : state(txid)),
    blockHash: async () => CHECKPOINT.hash,
    tipHeight: async () => chain.tip,
    readFeeRate: async () => ({ ...chain.rate, height: chain.tip }),
    close() {},
  });
  const broadcast = async (raw, txid) => {
    chain.intercept?.(txid);
    if (state(txid) !== 'unknown') return;
    const tx = sdk.decodeLotusTransaction(sdk.LOTUS_REGTEST, Uint8Array.from(Buffer.from(raw, 'hex')));
    const inputs = tx.inputs.map(input => chain.outputs.find(o => o.txid === hex(input.prevTxid) && o.outIdx === input.prevIndex));
    if (inputs.some(input => !input || input.spender)) throw new chronik.LotusBroadcastRefused('txn-mempool-conflict');
    for (const input of inputs) input.spender = txid;
    tx.outputs.forEach((output, outIdx) => chain.outputs.push({ txid, outIdx, value: output.value, root: hex(output.branches[0]) }));
    chain.pool.set(txid, tx);
    chain.epoch += 1;
    chain.broadcasts.push({
      txid, inputs: inputs.length,
      fee: inputs.reduce((sum, i) => sum + i.value, 0n) - tx.outputs.reduce((sum, o) => sum + o.value, 0n),
    });
  };
  const store = address => ({
    load: () => chain.stores.get(address), save: text => { chain.stores.set(address, text); }, peer: store,
  });
  chain.open = async (fill) => {
    const online = () => { if (chain.offline.has(fill)) throw new Error('The node did not answer.'); };
    return wallets.LotusWallet.create({
      chainIdentifier: 'lotus-regtest', seed: new Uint8Array(32).fill(fill), checkpoint: CHECKPOINT, storeFor: store,
      indexer: {
        ...reader(), snapshotIdentity: undefined, feeRate: async () => chain.rate,
        readSnapshot: async () => { online(); return reader(); },
        broadcast: async (raw, txid) => { online(); return broadcast(raw, txid); },
      },
    });
  };
  return chain;
}

const spendable = async wallet => (await wallet.balance()).spendable;
const activity = async wallet => readActivity(await wallet.getNativeTransfers({ recoverConfirmedSends: true }));
async function mergedHistory(named) {
  return mergeWalletHistories(await Promise.all(Object.entries(named).map(async ([name, wallet]) => ({
    walletId: name, walletLabel: name, items: await activity(wallet),
  }))));
}
const pay = async (from, change, recipient, value) => {
  const { fee } = await wallets.LotusWallet.quoteMultiSeed(from, change, { recipient, value });
  const { txid } = await wallets.LotusWallet.sendMultiSeed(from, change, { recipient, value, expectedFee: fee });
  return { txid, fee };
};

/** `rig` holds 35 + 35, `main` holds 40, and `shop` is somebody else. */
async function twoWallets() {
  const chain = testChain();
  const [rig, main, shop] = [await chain.open(1), await chain.open(2), await chain.open(3)];
  chain.fund(rig, 35n * XPI, 35n * XPI);
  chain.fund(main, 40n * XPI);
  return { chain, rig, main, shop, recipient: shop.localReceiveAddress() };
}

test('wallets of 70 and 40 can send 100, and the most they can send together is 110 less the fee', async () => {
  const { chain, rig, main, shop, recipient } = await twoWallets();
  const max = await wallets.LotusWallet.planMaxMultiSeed([rig, main]);
  assert.equal(max.value + max.fee, 110n * XPI);
  assert.ok(max.fee > 0n);
  const { fee } = await pay([rig, main], main, recipient, 100n * XPI);
  assert.equal(await spendable(rig) + await spendable(main), 10n * XPI - fee);
  chain.mine();
  assert.equal(await spendable(shop), 100n * XPI);
});

test('the most two wallets can send together goes through, and more does not', async () => {
  const { chain, rig, main, shop, recipient } = await twoWallets();
  chain.fund(rig, 1_000n); // Costs more to spend than it is worth.
  const max = await wallets.LotusWallet.planMaxMultiSeed([rig, main]);
  await assert.rejects(pay([rig, main], main, recipient, max.value + 1n), wallets.LotusInsufficientFundsError);
  assert.equal(chain.broadcasts.length, 0);
  assert.equal((await pay([rig, main], main, recipient, max.value)).fee, max.fee);
  chain.mine();
  assert.equal(await spendable(shop), max.value);
  assert.equal(await spendable(rig) + await spendable(main), 1_000n);
});

for (const change of ['main', 'rig']) {
  test(`a payment from two wallets reads as sent, with its amount and fee, when the change goes to ${change}`, async () => {
    const all = await twoWallets();
    const { chain, rig, main, recipient } = all;
    const { txid, fee } = await pay([rig, main], all[change], recipient, 60n * XPI);
    const expected = { direction: 'sent', value: 60n * XPI, fee, recipient: recipient.raw };
    for (const state of ['pending', 'confirmed']) {
      const rows = await mergedHistory({ rig, main });
      const row = rows.find(record => record.txid === txid);
      assert.deepEqual({ direction: row.direction, value: row.value, fee: row.fee, recipient: row.recipient }, expected);
      assert.equal(row.state, state);
      assert.equal(row.purpose, undefined);
      assert.deepEqual(row.walletLabels.toSorted(), ['main', 'rig']);
      assert.equal(rows.filter(record => record.direction === 'received').length, 3, 'only the three deposits are income');
      // Each wallet alone says the same, so nobody thinks the payment never happened.
      for (const wallet of [rig, main]) {
        const own = (await activity(wallet)).find(record => record.txid === txid);
        assert.deepEqual({ direction: own.direction, value: own.value, fee: own.fee, recipient: own.recipient }, expected);
        assert.equal(own.state, state);
        if (state === 'confirmed') assert.equal(own.height, chain.tip);
      }
      if (state === 'pending') chain.mine();
    }
  });
}

test('a device that did not make the payment still shows it as sent, never as income', async () => {
  const { chain, rig, main, recipient } = await twoWallets();
  const { txid, fee } = await pay([rig, main], main, recipient, 60n * XPI);
  chain.stores.clear();
  for (const state of ['pending', 'confirmed']) {
    const row = (await mergedHistory({ rig: await chain.open(1), main: await chain.open(2) }))
      .find(record => record.txid === txid);
    assert.deepEqual({ direction: row.direction, value: row.value, state: row.state },
      { direction: 'sent', value: 60n * XPI + fee, state });
    if (state === 'pending') chain.mine();
  }
});

test('change that goes to a wallet that paid nothing is not counted as spent on another device', async () => {
  const { chain, rig, main, recipient } = await twoWallets();
  const { txid, fee } = await pay([rig, main, await chain.open(4)], await chain.open(4), recipient, 50n * XPI);
  chain.stores.clear();
  for (const state of ['pending', 'confirmed']) {
    const rows = await mergedHistory({ rig: await chain.open(1), main: await chain.open(2), third: await chain.open(4) });
    assert.deepEqual(rows.filter(row => row.txid === txid).map(({ direction, value }) => ({ direction, value })),
      [{ direction: 'sent', value: 50n * XPI + fee }], state);
    if (state === 'pending') chain.mine();
  }
});

test('a second payment before the first confirms uses other coins and the change, and both arrive', async () => {
  const { chain, rig, main, shop, recipient } = await twoWallets();
  const first = await pay([rig, main], main, recipient, 60n * XPI);
  assert.equal(await spendable(rig) + await spendable(main), 50n * XPI - first.fee);
  const second = await pay([rig, main], main, recipient, 45n * XPI);
  assert.equal(chain.broadcasts.length, 2);
  const sent = (await mergedHistory({ rig, main })).filter(row => row.direction === 'sent');
  assert.deepEqual(new Map(sent.map(row => [row.txid, [row.value, row.fee, row.state]])), new Map([
    [first.txid, [60n * XPI, first.fee, 'pending']], [second.txid, [45n * XPI, second.fee, 'pending']],
  ]));
  chain.mine();
  assert.equal(await spendable(shop), 105n * XPI);
  assert.equal(await spendable(rig) + await spendable(main), 5n * XPI - first.fee - second.fee);
});

test('coins a waiting payment holds stay held in every wallet while its fate is unknown', async () => {
  const { chain, rig, main, shop, recipient } = await twoWallets();
  chain.intercept = () => { throw new Error('connection lost'); };
  await assert.rejects(pay([rig, main], main, recipient, 60n * XPI), { name: 'NativeTransactionSubmissionError' });
  // Neither wallet alone nor both together may offer those coins again.
  assert.equal(await spendable(main), 0n);
  assert.equal(await spendable(rig), 35n * XPI);
  await assert.rejects(pay([rig, main], main, recipient, 60n * XPI), wallets.LotusInsufficientFundsError);
  for (const wallet of [rig, main]) {
    assert.equal((await activity(wallet)).find(row => row.direction === 'sent').value, 60n * XPI);
  }
  // Any of the wallets, opened later, finishes the same payment, once.
  chain.intercept = undefined;
  await chain.open(1);
  await chain.open(2);
  assert.equal(chain.broadcasts.length, 1);
  chain.mine();
  assert.equal(await spendable(shop), 60n * XPI);
});

test('a payment the network turns down is forgotten by every wallet and never sent later', async () => {
  const { chain, rig, main, recipient } = await twoWallets();
  chain.intercept = () => { throw new chronik.LotusBroadcastRefused(feeRefusal(999_999n)); };
  await assert.rejects(pay([rig, main], main, recipient, 60n * XPI),
    failure => failure instanceof wallets.LotusFeeChangedError && failure.actualFee === 999_999n);
  chain.intercept = undefined;
  for (const fill of [1, 2]) {
    const wallet = await chain.open(fill);
    assert.equal((await activity(wallet)).filter(row => row.direction === 'sent').length, 0);
  }
  assert.equal(chain.broadcasts.length, 0);
  assert.equal(await spendable(rig) + await spendable(main), 110n * XPI);
});

test('a mined payment that a reorg takes back is sent again once, by any of the wallets that paid it', async () => {
  const { chain, rig, main, shop, recipient } = await twoWallets();
  const { txid } = await pay([rig, main], main, recipient, 60n * XPI);
  chain.mine();
  await spendable(rig);
  await spendable(main);
  chain.reorg();
  for (const wallet of [rig, main]) await spendable(wallet);
  await chain.open(1);
  await chain.open(2);
  assert.deepEqual(chain.broadcasts.map(sent => sent.txid), [txid, txid]);
  chain.mine();
  assert.equal(await spendable(shop), 60n * XPI);
});

test('a payment that a reorg takes back and the network then turns down is forgotten by every wallet', async () => {
  const { chain, rig, main, recipient } = await twoWallets();
  await pay([rig, main], main, recipient, 60n * XPI);
  chain.mine();
  for (const fill of [1, 2]) await spendable(await chain.open(fill));
  chain.reorg();
  // Only this wallet looks while the network turns the payment down. The other still has it as mined.
  chain.intercept = () => { throw new chronik.LotusBroadcastRefused(feeRefusal(999_999n)); };
  await spendable(rig);
  await chain.open(1);
  chain.intercept = undefined;
  for (const fill of [2, 1, 2]) await spendable(await chain.open(fill));
  assert.equal(chain.broadcasts.length, 1, 'the payment was sent again after it was off');
  assert.equal(await spendable(await chain.open(1)) + await spendable(await chain.open(2)), 110n * XPI);
});

test('when one wallet cannot store the payment, no wallet keeps it and nothing is sent', async () => {
  const { chain, rig, main, recipient } = await twoWallets();
  let writes = 0;
  const set = chain.stores.set.bind(chain.stores);
  chain.stores.set = (key, text) => {
    if (JSON.parse(text).pending.length && ++writes === 2) throw new Error('quota exceeded');
    return set(key, text);
  };
  await assert.rejects(pay([rig, main], main, recipient, 100n * XPI), /quota/);
  assert.equal(writes, 2);
  await chain.open(1);
  await chain.open(2);
  assert.equal(chain.broadcasts.length, 0);
  assert.equal(await spendable(rig) + await spendable(main), 110n * XPI);
});

test('a wallet that stops answering stops only the payments that need it', async () => {
  const { chain, rig, main, recipient } = await twoWallets();
  const from = [rig, main];
  const { fee } = await wallets.LotusWallet.quoteMultiSeed(from, rig, { recipient, value: 100n * XPI });
  chain.offline.add(2);
  await assert.rejects(
    wallets.LotusWallet.sendMultiSeed(from, rig, { recipient, value: 100n * XPI, expectedFee: fee }), /did not answer/);
  await assert.rejects(wallets.LotusWallet.planMaxMultiSeed(from), /did not answer/);
  assert.equal(chain.broadcasts.length, 0);
  await pay(from, rig, recipient, 50n * XPI);
  assert.equal(chain.broadcasts.length, 1);
});

test('two wallets pay a payment code together', async () => {
  const { chain, rig, main, shop } = await twoWallets();
  const { fee } = await pay([rig, main], main, shop.getPaymentCodeAddress(), 100n * XPI);
  assert.equal(chain.broadcasts[0].fee, fee);
  assert.equal(await spendable(rig) + await spendable(main), 10n * XPI - fee);
});

test('a sweep sends everything less the fee, leaves maturing coins, and reads as a move between wallets', async () => {
  const { chain, rig, main } = await twoWallets();
  chain.mature(rig, 260n * XPI);
  const tracker = attachImmatureBalanceTracker(rig);
  assert.equal(await spendable(rig), 70n * XPI);
  const swept = await sweepWallet(rig, main.localReceiveAddress().raw);
  assert.equal(chain.broadcasts.length, 1);
  const [{ txid, fee }] = chain.broadcasts;
  assert.equal(swept + fee, 70n * XPI);
  assert.equal(await spendable(rig), 0n);
  assert.equal(tracker.getImmatureBalance(), 260n * XPI);
  for (const state of ['pending', 'confirmed']) {
    const row = (await mergedHistory({ rig, main })).find(record => record.txid === txid);
    assert.deepEqual(
      { direction: row.direction, value: row.value, moved: row.moved, purpose: row.purpose, state: row.state },
      { direction: 'sent', value: fee, moved: swept, purpose: 'wallet-transfer', state });
    if (state === 'pending') chain.mine();
  }
  assert.equal(await spendable(main), 40n * XPI + swept);
});

test('a sweep empties a wallet of 300 small coins in as many payments as that needs', async () => {
  const chain = testChain();
  const [rig, main] = [await chain.open(1), await chain.open(2)];
  chain.fund(rig, ...Array(300).fill(XPI), 1_000n);
  const heard = [];
  const swept = await sweepWallet(rig, main.localReceiveAddress().raw, soFar => heard.push(soFar));
  assert.deepEqual(chain.broadcasts.map(sent => sent.inputs), [256, 44]);
  assert.equal(swept + chain.broadcasts.reduce((sum, sent) => sum + sent.fee, 0n), 300n * XPI);
  assert.equal(heard.at(-1), swept);
  assert.equal(await spendable(rig), 1_000n, 'a coin worth less than its own fee stays');
  assert.equal(await sweepWallet(rig, main.localReceiveAddress().raw), 0n);
});

test('a sweep is planned again when the fee rises before it is sent, and stops when its fate is unknown', async () => {
  const { chain, rig, main } = await twoWallets();
  let refusals = 1;
  chain.intercept = () => {
    if (refusals-- > 0) {
      chain.rate = { ...chain.rate, relayAtomsPerKcu: 60_000n };
      throw new chronik.LotusBroadcastRefused(feeRefusal(1n));
    }
  };
  const swept = await sweepWallet(rig, main.localReceiveAddress().raw);
  assert.equal(swept + chain.broadcasts[0].fee, 70n * XPI);
  chain.fund(rig, 5n * XPI);
  chain.intercept = () => { throw new Error('connection lost'); };
  await assert.rejects(sweepWallet(rig, main.localReceiveAddress().raw), { name: 'NativeTransactionSubmissionError' });
  assert.equal(chain.broadcasts.length, 1);
});
