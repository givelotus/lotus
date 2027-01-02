// The other side can have more than one lock for the same secret, and two devices of the user can each know another one.
// Vase never forgets one of them: a claim that stays at the lowest fee is a lock that the other side takes back, and it has
// the coins of the user already. On a real lotusd and bitcoind. A theft only counts when it is mined.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin'] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const HOUR = 3600;
/** The servers refuse the list of an address with more than 50 coins, and give its history in pages. */
const refuseLists = (isOn) => {
  for (const { control } of f.bridges) Object.assign(control, isOn ? { utxoListLimit: 50, historyPageSize: 25 } : { utxoListLimit: Infinity, historyPageSize: Infinity });
};
const check = (name, fn) => test(name, { timeout: 200_000 }, async () => {
  refuseLists(false);
  await w.mineLotus(1);
  await w.alice.wallet.sync();
  await w.mallory.wallet.sync();
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 1], f.wallet);
  await f.mine(1);
  await fn();
});
const record = (swap, storage) => w.M.S.getSwapRecord(swap.swapId, { storage });
const notice = (storage) => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });
const isUnspent = async ({ txid, vout }) => (await f.node.rpc('gettxout', [txid, vout])) !== null;
const nextMs = () => new Promise((resolve) => { setTimeout(resolve, 5); }); // the copies of two devices differ in their time
const post = (answer) => async (url, init) => (init?.method === 'POST' ? answer() : fetch(url, init));
const connectionBreaks = post(() => { throw new TypeError('Failed to fetch'); });

/** A swap from before the update: 5,000,000 atoms of Alice for BTC of Mallory. */
async function oldSwap(storage, swapId, role = 'initiator', more = {}) {
  const isStarted = role === 'initiator';
  const { preimageHex, hashLockHex: hash } = w.M.S.deriveSwapSecret((isStarted ? w.alice : w.mallory).seed, swapId);
  const [soon, late] = [w.clock + 24 * HOUR, w.clock + 48 * HOUR];
  const [ours, theirs] = isStarted ? [late, soon] : [soon, late];
  const own = w.htlc({ chain: 'lotus', hash, refundTimeUnix: ours, sender: w.alice, recipient: w.mallory });
  const { txid } = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: own.root }], broadcast: true });
  await w.mineLotus(6);
  w.M.S.savePendingSwap({
    swapId, role, foreignChain: isStarted ? 'lotus' : 'bitcoin', lockChain: 'lotus', initiatorChain: isStarted ? 'lotus' : 'bitcoin', responderChain: isStarted ? 'bitcoin' : 'lotus',
    hashLockHex: hash, senderPubkeyHex: w.alice.pub('lotus'), recipientPubkeyHex: w.mallory.pub('lotus'), lotusHtlcRoot: own.root, lockTxid: txid, lockVout: 0, lockId: `${txid}:0`,
    amountAtoms: '5000000', initiatorRefundUnix: late, responderRefundUnix: soon, state: isStarted ? 'initiator_locked' : 'responder_locked', network: 'regtest', ...more,
  }, { storage });
  return { swapId, hash, preimageHex, tA: ours, tB: theirs, lockId: `${txid}:0`, amount: '5000000', theirChain: 'bitcoin' };
}

/** One lock of Mallory, 6 blocks deep. `claim` is the claim of it on the site. */
async function lockOf(swap, value, tB = swap.tB) {
  const terms = { chain: 'bitcoin', hashLockHex: swap.hash, amountAtoms: value, refundTimeUnix: tB, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin') };
  const lock = { ...(await w.malloryLocks({ ...swap, theirAmount: value, tB })), swap: { ...swap, tB }, terms };
  const ask = async (storage, rest) => {
    const { result, error } = await w.call('lotus_htlcClaim', {
      swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, counterparty: { ...terms, txid: lock.txid, vout: lock.vout }, ...(w.M.S.getSwapRecord(swap.swapId, { storage }).role === 'responder' ? { preimageHex: swap.preimageHex } : {}),
    }, { storage, ...rest });
    await nextMs();
    return { result, error };
  };
  const claim = async (storage, rest) => {
    const { result, error } = await ask(storage, rest);
    assert.ok(result?.txid, JSON.stringify(error));
    lock.claimTxid = result.txid;
  };
  return Object.assign(lock, { ask, claim });
}

/** Blocks ask for more than the first fee while Vase is open. Without a higher one the other side takes both coins. */
async function raisesTheClaim(storage, swap, lock, { isXpiTaken = false } = {}) {
  for (let i = 0; i < 4; i += 1) {
    await f.mineEmpty(2);
    w.clock += 1200;
    await w.check(storage);
  }
  const mempool = await f.node.rpc('getrawmempool');
  assert.ok(lock.claimTxid, 'the claim was sent');
  if (!mempool.includes(lock.claimTxid)) {
    await f.mine(1);
    assert.equal(await isUnspent(lock), false, `the lock of ${lock.value} sats is not claimed`);
    return;
  }
  await w.at(swap.tB + 7200, { empty: true });
  await w.check(storage);
  const refund = w.malloryRefunds(lock.swap, lock);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(1);
  assert.equal((await f.node.rpc('getrawtransaction', [refund.txid, true])).confirmations, 1);
  if (!isXpiTaken) await w.malloryTakesXpi(swap, swap.preimageHex);
  assert.fail(`THEFT: Vase forgot the lock of ${lock.value} sats while it was open, and the other side has both coins in blocks`);
}

check('L2 A3b: a newer copy of another device that knows another lock does not make Vase forget the first one', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await oldSwap(one, 'newer-copy');
  await w.pair(one, two);
  const big = await lockOf(swap, '200000'), small = await lockOf(swap, '3000');
  await big.claim(one);
  await small.claim(two);
  await w.pair(two, one);
  await raisesTheClaim(one, swap, big);
});

check('L2 A3b: a third device that gets both copies claims the lock that only the older one knows', async () => {
  const one = memoryStorage(), two = memoryStorage(), three = memoryStorage();
  const swap = await oldSwap(one, 'older-copy');
  await w.pair(one, two);
  const big = await lockOf(swap, '200000'), small = await lockOf(swap, '3000');
  await big.claim(two);
  await small.claim(one);
  await w.pair(two, one);
  await w.pair(one, three);
  await raisesTheClaim(three, swap, big);
});

check('L2 A3b: a device that knows one lock and calls the swap finished does not stop the claim of the other one', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await oldSwap(one, 'finished-too-early');
  await w.pair(one, two);
  const big = await lockOf(swap, '200000'), small = await lockOf(swap, '3000');
  await small.claim(two);
  await f.mine(1);
  await big.claim(one);
  await w.malloryTakesXpi(swap, swap.preimageHex);
  await f.mineEmpty(8);
  await w.mineLotus(10);
  await w.check(two);
  await w.check(two);
  assert.equal(record(swap, two).legacySettledDeep, true, 'for this device all is done');
  await w.pair(two, one);
  await raisesTheClaim(one, swap, big, { isXpiTaken: true });
});

check('L2 A3b: a payment in two parts is claimed in full when each device claimed another part of an answered swap', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await oldSwap(one, 'answered-in-parts', 'responder');
  await w.pair(one, two);
  const first = await lockOf(swap, '200000'), second = await lockOf(swap, '90000');
  await w.malloryTakesXpi(swap, swap.preimageHex);
  await second.claim(two);
  await first.claim(one);
  await w.pair(two, one);
  await raisesTheClaim(one, swap, second, { isXpiTaken: true });
  for (const { txid, vout } of [first, second]) {
    const { result } = await w.call('lotus_htlcGetStatus', { swapId: swap.swapId, chain: 'bitcoin', lockId: `${txid}:${vout}` }, { storage: one });
    assert.equal(result?.state, 'claimed', 'the site asks for each part by its id');
  }
});

check('L2 A3b: that the secret may be out is not undone by another device on which nothing was sent', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await oldSwap(one, 'offline-device');
  await w.pair(one, two);
  const lock = await lockOf(swap, '200000');
  assert.ok((await lock.ask(one, { fetchImpl: connectionBreaks })).error); // a server can have it
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try {
    assert.ok((await lock.ask(two, { fetchImpl: connectionBreaks })).error); // nothing left that device
  } finally {
    if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
    else delete globalThis.navigator;
  }
  await w.pair(two, one);
  assert.equal((await w.check(one)).claimed.length, 1, 'a server can have the secret of the user, and Vase does not send the claim any more');
  await f.mine(1);
  assert.equal(await isUnspent(lock), false);
});

check('L2 A3b: a full browser does not make Vase forget the lock that the user claims on the site', async () => {
  const storage = memoryStorage();
  const swap = await oldSwap(storage, 'full-browser');
  const lock = await lockOf(swap, '200000');
  const full = { ...storage, setItem: () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } };
  await lock.claim(full);
  await raisesTheClaim(full, swap, lock);
});

check('L2 A3b: one lock is taken back while the claim of the other one waits, and Vase says to keep it open', async () => {
  const storage = memoryStorage();
  const swap = await oldSwap(storage, 'one-taken-back');
  const early = await lockOf(swap, '100001', swap.tB - 6 * HOUR), big = await lockOf(swap, '200000');
  await early.claim(storage);
  await big.claim(storage);
  await w.at(swap.tB - 5 * HOUR, { empty: true });
  await f.node.rpc('generateblock', [f.miner, [w.malloryRefunds(early.swap, early).rawTxHex]], f.wallet);
  await w.check(storage);
  await w.check(storage);
  assert.match(notice(storage), /finishing it automatically\. Keep it open/, 'the claim of 200,000 sats waits for a block');
  await f.mine(1);
  assert.equal(await isUnspent(big), false);
});

check('L2 A3b: a second lock in XPI is claimed in a swap of two other chains', async () => {
  const storage = memoryStorage();
  const swapId = 'third-chain';
  const { hashLockHex: hash } = w.M.S.deriveSwapSecret(w.alice.seed, swapId);
  const tB = w.clock + 24 * HOUR, tA = w.clock + 48 * HOUR;
  const own = w.htlc({ chain: 'bitcoin', hash, refundTimeUnix: tA, sender: w.alice, recipient: w.mallory });
  const txid = await w.payMany('bitcoin', own, ['170000']);
  await f.mine(6);
  w.M.S.savePendingSwap({
    swapId, role: 'initiator', foreignChain: 'bitcoin', lockChain: 'bitcoin', initiatorChain: 'bitcoin', responderChain: 'bitcoin', hashLockHex: hash, senderPubkeyHex: w.alice.pub('bitcoin'),
    recipientPubkeyHex: w.mallory.pub('bitcoin'), htlcAddress: own.address, redeemScriptHex: own.redeemScriptHex, lockTxid: txid, lockVout: 0, amountAtoms: '170000',
    initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'initiator_locked', network: 'regtest',
  }, { storage });
  await (await lockOf({ swapId, hash, tB, theirChain: 'bitcoin' }, '3000')).claim(storage);
  const theirs = w.htlc({ chain: 'lotus', hash, refundTimeUnix: tB, sender: w.mallory, recipient: w.alice });
  const sent = await w.mallory.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 4_000_000n, root: theirs.root }], broadcast: true });
  await w.mineLotus(6);
  const busy = new Proxy(w.lotus.chronik, { get: (chronik, name) => (name === 'broadcastTx' ? async () => { throw new Error('503 busy'); } : typeof chronik[name] === 'function' ? chronik[name].bind(chronik) : chronik[name]) });
  const { error } = await w.call('lotus_htlcClaim', { swapId, chain: 'lotus', hashLockHex: hash, counterparty: {
    chain: 'lotus', hashLockHex: hash, amountAtoms: '4000000', refundTimeUnix: tB, senderPubkeyHex: w.mallory.pub('lotus'), recipientPubkeyHex: w.alice.pub('lotus'), txid: sent.txid, vout: 0,
  } }, { storage, lotusChronik: busy });
  assert.ok(error);
  // As in OpenSwaps.vue: it opens the Lotus wallet for a pair with XPI only.
  const onlyPair = w.M.O.swapPair(w.M.S.getSwapRecord(swapId, { storage }));
  const isWithLotus = onlyPair.split('|').includes('lotus');
  await w.check(storage, { onlyPair, getWallet: async () => (isWithLotus ? w.alice.wallet : null), lotusChronik: isWithLotus ? w.lotus.chronik : null });
  await w.mineLotus(1);
  assert.ok((await w.lotus.chronik.output(sent.txid, 0)).output.spend, 'the open Vase never claims the XPI of the user');
});

check('L2 A3b: a user who has the other coins hears when to open Vase again, and not to keep it open', async () => {
  const storage = memoryStorage();
  const swap = await oldSwap(storage, 'nobody-comes');
  await (await lockOf(swap, '200000')).claim(storage);
  await f.mine(8);
  await w.check(storage);
  await w.check(storage);
  assert.match(notice(storage), /You have the coins of your swap\. .* there is nothing to do\. If they are still there then, open Vase/, 'for two days there is nothing to do');
  await w.at(swap.tA + 600);
  assert.equal((await w.check(storage)).refunded.length, 1, 'nobody came, and the user gets the own coins back');
});

check('L2 A3a: two equal locks between 120 dust coins, claimed on two devices, are both claimed', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await oldSwap(one, 'equal-locks');
  await w.pair(one, two);
  const a = await lockOf(swap, '200000');
  await w.payMany('bitcoin', a.contract, Array(60).fill('700'));
  await f.mine(1);
  const b = await lockOf(swap, '200000');
  await w.payMany('bitcoin', a.contract, Array(60).fill('700'));
  await f.mine(1);
  refuseLists(true);
  await a.claim(one);
  await b.claim(two);
  await w.pair(two, one);
  await raisesTheClaim(one, swap, a);
  assert.equal(await isUnspent(b), false);
});

check('L2 A3a: a small lock that the site names does not make Vase forget the hidden one without an id', async () => {
  const storage = memoryStorage();
  const swap = await oldSwap(storage, 'hidden-without-id', 'responder');
  const big = await lockOf(swap, '200000');
  w.M.S.savePendingSwap({ ...record(swap, storage), counterparty: big.terms }, { storage });
  await w.payMany('bitcoin', big.contract, Array(120).fill('700'));
  await f.mine(1);
  const small = await lockOf(swap, '3000');
  refuseLists(true);
  await w.malloryTakesXpi(swap, swap.preimageHex);
  await small.claim(storage);
  await w.check(storage);
  await f.mine(1);
  assert.equal(await isUnspent(small), false);
  if (!(await isUnspent(big))) return;
  await w.at(swap.tB + 7200, { empty: true });
  await w.check(storage);
  const refund = w.malloryRefunds(big.swap, big);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(1);
  assert.fail('THEFT: Vase forgot the lock of 200000 sats while it was open, and the other side has both coins in blocks');
});
