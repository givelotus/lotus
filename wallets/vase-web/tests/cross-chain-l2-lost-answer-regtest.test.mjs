// The lock of a swap when its servers refuse it, are busy or do not answer. Vase has saved the swap by then and goes on
// sending the lock, so a site that hears "failed" makes the user lock twice. And what starting a swap costs a user with
// many small coins: the public servers answer some 100 questions an hour. On real nodes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin', 'bitcoincash', 'dogecoin'], loadExtra: [['pace', '/src/server-pace.js']] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const check = (name, fn) => test(name, { timeout: 200_000 }, fn);
const MAY_BE_SENT = /may already be sent, or may still be sent/;

/** The message of a site that asks for a lock. `press()` sends the same one again, as the button of the page does. */
async function askLock(storage, { chain = 'bitcoin', amount = '200000', theirChain = 'lotus', theirAmount = '5000000' } = {}) {
  const { result } = await w.call('lotus_htlcPrepareSecret', { chain }, { storage });
  const tA = w.clock + 48 * 3600, tB = w.clock + 24 * 3600;
  const terms = {
    swapId: result.swapId, chain, hashLockHex: result.hashLockHex, amountAtoms: amount, recipientPubkeyHex: w.mallory.pub(chain), refundTimeUnix: tA,
    responderChain: theirChain, responderRefundTimeUnix: tB, counterpartyAmountAtoms: theirAmount, counterpartySenderPubkeyHex: w.mallory.pub(theirChain),
  };
  return {
    terms,
    saved: () => w.M.S.getSwapRecord(result.hashLockHex, { storage }),
    press: (rest = {}, more = {}) => w.call('lotus_htlcCreateLock', { terms: { ...terms, ...more } }, { storage, ...rest }),
  };
}

const btcDepth = async (txid) => (await f.node.rpc('getrawtransaction', [txid, true]).catch(() => ({}))).confirmations ?? 0;
const xpiHeight = async (txid) => (await w.lotus.chronik.output(txid, 0).catch(() => null))?.output?.creation?.height ?? 0;
/** The servers get the transaction, and their answer never arrives. */
const loseAnswer = async (input, init) => {
  const res = await fetch(input, init);
  if (init?.method === 'POST') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  return res;
};

for (const [what, status] of [['refuse it', 400], ['are busy', 503]]) {
  check(`L2 A3b: a lock that the servers do not take because they ${what} is never called failed`, async () => {
    const storage = memoryStorage();
    await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 1], f.wallet);
    await f.mine(1);
    const swap = await askLock(storage);
    for (const { control } of f.bridges) control.failBroadcast = status;
    const first = await swap.press();
    const second = await swap.press();
    for (const { control } of f.bridges) control.failBroadcast = null;
    await w.check(storage); // the open Vase, a minute later
    await f.mine(1);
    assert.equal(await btcDepth(swap.saved().lockTxid), 1, 'the open Vase sends the saved lock');
    for (const { error } of [first, second]) {
      assert.match(error.message, MAY_BE_SENT, `the site hears "${error.message}", and the lock went into a block`);
      assert.equal(error.code, 'disconnected');
    }
    const third = await swap.press();
    assert.deepEqual([third.result?.txid, third.result?.broadcasted], [swap.saved().lockTxid, true], 'who asks again gets that lock');
  });
}

check('L2 A3b: a lock that the servers got is given to the site, also when their answer is lost', async () => {
  const storage = memoryStorage();
  const swap = await askLock(storage);
  const lost = await swap.press({ fetchImpl: loseAnswer });
  await f.mine(1);
  assert.equal(await btcDepth(swap.saved().lockTxid), 1);
  assert.ok(lost.result?.broadcasted, `the lock is in a block, and the site hears "${lost.error?.message}"`);
  assert.equal(lost.result.txid, swap.saved().lockTxid);
});

check('L2 A3b: who presses lock again gets the same lock, without a second approval or a second transaction', async () => {
  const storage = memoryStorage();
  const swap = await askLock(storage);
  const first = await swap.press({ fetchImpl: loseAnswer });
  w.approvals.length = 0;
  const pool = await f.node.rpc('getrawmempool');
  const again = await swap.press();
  assert.ok(again.result, `the lock is sent, and the site hears "${again.error?.message}"`);
  assert.equal(again.result.lockId, `${swap.saved().lockTxid}:${swap.saved().lockVout}`);
  if (first.result) assert.deepEqual(again.result, first.result);
  assert.equal(w.approvals.length, 0);
  assert.deepEqual(await f.node.rpc('getrawmempool'), pool);
  for (const other of [{ amountAtoms: '200001' }, { recipientPubkeyHex: w.alice.pub('bitcoin') }, { refundTimeUnix: swap.terms.refundTimeUnix + 1 }, { swapId: 'another-swap' }]) {
    const { error } = await swap.press({}, other);
    assert.match(error.message, /already been used/, 'another lock with this hash is refused');
    assert.doesNotMatch(error.message, /fresh swap/, 'the coins are locked, and Vase sends the user to lock again');
  }
});

check('L2 A3b: an XPI lock without an answer of the node is never called failed', async () => {
  const storage = memoryStorage();
  await w.mineLotus(1);
  await w.alice.wallet.sync();
  const swap = await askLock(storage, { chain: 'lotus', amount: '5000000', theirChain: 'bitcoin', theirAmount: '200000' });
  const { indexer } = w.alice.wallet;
  const real = indexer.broadcast;
  indexer.broadcast = async () => { throw new Error('fetch failed'); };
  const { error } = await swap.press();
  indexer.broadcast = real;
  await w.check(storage);
  await w.mineLotus(1);
  assert.ok(await xpiHeight(swap.saved().lockTxid), 'the open Vase sends the saved lock');
  assert.match(error.message, MAY_BE_SENT, `the site hears "${error.message}", and the lock went into a block`);
  assert.equal(error.code, 'disconnected');
  const again = await swap.press();
  assert.deepEqual([again.result?.txid, again.result?.broadcasted], [swap.saved().lockTxid, true]);
});

check('L2 A3b: with a key of the wrong length the approval does not say that Vase claims by itself', async () => {
  const storage = memoryStorage();
  await w.alice.wallet.sync();
  w.approvals.length = 0;
  const swap = await askLock(storage, { chain: 'lotus', amount: '5000000', theirChain: 'bitcoin', theirAmount: '200000' });
  const { result } = await swap.press({}, { counterpartySenderPubkeyHex: w.mallory.pub('bitcoin').slice(2) });
  assert.ok(result?.broadcasted);
  assert.equal(w.approvals[0].claimsByItself, false, 'Vase says that it claims by itself, and cannot: a lock on Bitcoin needs the 33 bytes');
  assert.deepEqual((await w.check(storage)).errors, []);
});

check('L2 A3b: a Bitcoin Cash coin with a token pays no lock, whether the list of coins shows the token or not', async () => {
  const chain = 'bitcoincash';
  const n = w.foreign[chain];
  const { secretKey: senderSecretKey, address } = w.mallory.keys[chain];
  const pay = async (coin, htlcContract, amountSats) => {
    const tx = w.M.U.buildAndSignHtlcLockTx({ chain, network: 'regtest', utxos: [coin], htlcContract, amountSats, senderSecretKey, changeAddress: address, feeSats: 2000n });
    await n.node.rpc('sendrawtransaction', [tx.rawTxHex]);
    return tx.txid;
  };
  const deposit = await n.node.rpc('sendtoaddress', [address, 10], n.wallet);
  const { n: vout } = (await n.node.rpc('getrawtransaction', [deposit, true])).vout.find((out) => out.value === 10);
  const coin = await pay({ txid: deposit, vout, valueSats: 1_000_000_000n }, w.M.U.p2pkhContractOf({ chain, network: 'regtest', address }), 900_000_000n);
  const category = coin.match(/../g).reverse().join(''); // output 0 of a transaction can make a token: 100 units of it
  const own = w.M.U.p2pkhContractOf({ chain, network: 'regtest', address: w.alice.keys[chain].address });
  const withToken = await pay({ txid: coin, vout: 0, valueSats: 900_000_000n }, { ...own, lockingScript: Uint8Array.from([...Buffer.from(`ef${category}1064`, 'hex'), ...own.lockingScript]) }, 800_000_000n);
  await n.mine(1);
  const hideToken = async (url, init) => {
    const res = await fetch(url, init);
    return /\/unspent\?/.test(String(url)) ? Response.json((await res.json()).map(({ pkscript: _script, token: _token, ...coin }) => coin)) : res;
  };
  for (const fetchImpl of [fetch, hideToken]) {
    const swap = await askLock(memoryStorage(), { chain, amount: '50000000' });
    const { result, error } = await swap.press({ fetchImpl });
    assert.ok(result?.broadcasted, error?.message);
    assert.ok(swap.saved().lockInputs.every(({ txid }) => txid !== withToken), 'the lock spends a coin with a token');
    await n.mine(1);
  }
});

for (const [chain, each, amount, age] of [
  ['dogecoin', '1000000000', '160000000000', 300], ['dogecoin', '1000000000', '125000000000', 7], ['bitcoincash', '100000000', '11000000000', 110], ['bitcoincash', '100000000', '11000000000', 2],
]) {
  check(`L2 A3b: a user with 120 small coins, ${age} blocks old, starts a swap within what the servers of ${chain} answer for free`, async () => {
    const n = w.foreign[chain];
    const storage = memoryStorage();
    const { scriptPubKey: lockingScriptHex } = await n.node.rpc('validateaddress', [w.alice.keys[chain].address]);
    for (let i = 0; i < 120; i += 1) { await w.payMany(chain, { lockingScriptHex }, [each]); if (i % 20 === 19) await n.mine(1); }
    await n.mine(age);
    w.clock += 3600;
    const pace = w.M.pace.createServerPace({ now: w.now, wait: async () => {} });
    for (const { control } of n.bridges) { control.requests.length = 0; control.requestsLeft = 100; }
    const { result, error } = await (await askLock(storage, { chain, amount })).press({ pace });
    const asked = n.bridges.map(({ control }) => control.requests.length);
    for (const { control } of n.bridges) control.requestsLeft = Infinity;
    assert.ok(result?.broadcasted, `this user cannot start a swap after ${asked} questions: ${error?.message}`);
    await n.mine(1);
  });
}
