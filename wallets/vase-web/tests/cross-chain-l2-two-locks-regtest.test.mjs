// New swaps with more than one lock of the other side, two devices that each know another lock,
// a full browser, a reorg of a hidden lock among dust, and pre-update records left untouched
// (owner's decision, 2027-01-02). On a real lotusd, bitcoind, and bitcoincash node.
// A theft only counts when it is mined in a block.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractSecretFromHex, memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin', 'bitcoincash'] });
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
const record = (swap, storage) => w.M.S.getSwapRecord(swap.hash, { storage });
const notice = (storage) => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });
const isUnspent = async ({ txid, vout }) => (await f.node.rpc('gettxout', [txid, vout])) !== null;
const nextMs = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const post = (answer) => async (url, init) => (init?.method === 'POST' ? answer() : fetch(url, init));
const connectionBreaks = post(() => { throw new TypeError('Failed to fetch'); });

/** Extract the 32-byte secret of a new swap from a signed claim stored in `storage`. */
function secretOf(swap, storage) {
  const rec = record(swap, storage);
  for (const tx of rec?.claimTxs ?? []) {
    const s = extractSecretFromHex(tx.rawTxHex, swap.hash);
    if (s) return s;
  }
  return null;
}

/** One lock of Mallory on Bitcoin, 6 blocks deep. `claim` is the claim of it on the site. */
async function lockOf(swap, value, tB = swap.tB) {
  const terms = {
    chain: 'bitcoin', hashLockHex: swap.hash, amountAtoms: value, refundTimeUnix: tB,
    senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin'),
  };
  const lock = { ...(await w.malloryLocks({ ...swap, theirChain: 'bitcoin', theirAmount: value, tB })), swap: { ...swap, theirChain: 'bitcoin', tB }, terms };
  const ask = async (storage, rest) => {
    const { result, error } = await w.call('lotus_htlcClaim', {
      swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash,
      counterparty: { ...terms, txid: lock.txid, vout: lock.vout },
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
async function raisesTheClaim(storage, swap, lock, { isXpiTaken = false, secret = null } = {}) {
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
  await w.at(swap.tB + 7200, { empty: true, only: ['lotus', 'bitcoin'] });
  await w.check(storage);
  const refund = w.malloryRefunds(lock.swap, lock);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(1);
  assert.equal((await f.node.rpc('getrawtransaction', [refund.txid, true])).confirmations, 1);
  if (!isXpiTaken) {
    const s = secret ?? secretOf(swap, storage);
    if (s) await w.malloryTakesXpi(swap, s);
  }
  assert.fail(`THEFT: Vase forgot the lock of ${lock.value} sats while it was open, and the other side has both coins in blocks`);
}

check('L2 A3b: a newer copy of another device that knows another lock does not make Vase forget the first one', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await w.aliceLocks({ storage: one, theirAmount: '200000' });
  await w.pair(one, two);
  const big = await lockOf(swap, '200000'), small = await lockOf(swap, '3000');
  await big.claim(one);
  await w.malloryTakesXpi(swap, secretOf(swap, one));
  await small.claim(two);
  await w.pair(two, one);
  await raisesTheClaim(one, swap, big, { isXpiTaken: true });
  assert.equal(await isUnspent(small), false);
});

check('L2 A3b: a third device that gets both copies claims the lock that only the older one knows', async () => {
  const one = memoryStorage(), three = memoryStorage();
  const swap = await w.aliceLocks({ storage: one, theirAmount: '200000' });
  const two = memoryStorage(one.dump());
  const big = await lockOf(swap, '200000'), small = await lockOf(swap, '3000');
  await big.claim(two);
  await w.malloryTakesXpi(swap, secretOf(swap, two));
  await small.claim(one);
  await w.pair(two, one);
  await w.pair(one, three);
  await raisesTheClaim(three, swap, big, { isXpiTaken: true });
  assert.equal(await isUnspent(small), false);
});

check('L2 A3b: a device that knows one lock and calls the swap finished does not stop the claim of the other one', async () => {
  const one = memoryStorage();
  const swap = await w.aliceLocks({ storage: one, theirAmount: '200000' });
  const two = memoryStorage(one.dump());
  const first = await lockOf(swap, '200000'), second = await lockOf(swap, '210000');
  await first.claim(two);
  await f.mine(1);
  await w.malloryTakesXpi(swap, secretOf(swap, two));
  await second.claim(one);
  await f.mineEmpty(8);
  await w.mineLotus(10);
  await w.check(two);
  await w.check(two);
  assert.ok(record(swap, two).settledAtMs, 'for this device all is done');
  await w.pair(two, one);
  await raisesTheClaim(one, swap, second, { isXpiTaken: true });
});

check('L2 A3b: a payment in two parts is claimed in full when each device claimed another part of a new swap', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await w.aliceLocks({ storage: one, theirAmount: '200000' });
  await w.pair(one, two);
  const first = await lockOf(swap, '200000'), second = await lockOf(swap, '90000');
  await first.claim(one);
  await w.malloryTakesXpi(swap, secretOf(swap, one));
  await second.claim(two);
  await w.pair(two, one);
  await raisesTheClaim(one, swap, second, { isXpiTaken: true });
  for (const { txid, vout } of [first, second]) {
    const { result } = await w.call('lotus_htlcGetStatus', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, lockId: `${txid}:${vout}` }, { storage: one });
    assert.equal(result?.state, 'claimed', 'the site asks for each part by its id');
  }
});

check('L2 A3b: that the secret may be out is not undone by another device on which nothing was sent', async () => {
  const one = memoryStorage();
  const swap = await w.aliceLocks({ storage: one, theirAmount: '200000' });
  const two = memoryStorage(one.dump());
  const lock = await lockOf(swap, '200000');
  assert.ok((await lock.ask(one, { fetchImpl: connectionBreaks })).error); // a server can have it
  assert.ok(record(swap, one).secretLeftAtMs, 'one knows the secret may have left');
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try {
    assert.ok((await lock.ask(two, { fetchImpl: connectionBreaks })).error); // nothing left that device
  } finally {
    if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
    else delete globalThis.navigator;
  }
  await w.pair(two, one);
  await w.at(swap.tB - 5 * HOUR, { empty: true, only: ['lotus', 'bitcoin'] });
  assert.equal((await w.check(one)).claimed.length, 1, 'a server can have the secret of the user, and Vase does not send the claim any more');
  await f.mine(1);
  assert.equal(await isUnspent(lock), false);
});

check('L2 A3b: a full browser does not make Vase forget a lock that the user claims on the site', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '200000' });
  const first = await lockOf(swap, '200000'), second = await lockOf(swap, '210000');
  await first.claim(storage);
  const secret = secretOf(swap, storage);
  const full = { ...storage, setItem: () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } };
  await second.claim(full);
  await raisesTheClaim(full, swap, second, { secret });
});

check('L2 A3b: one lock is taken back while the claim of the other one waits, and Vase says to keep it open', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '200000' });
  const big = await lockOf(swap, '200000'), early = await lockOf(swap, '100001', swap.tB - 6 * HOUR);
  await big.claim(storage);
  await early.claim(storage);
  assert.notEqual(early.claimTxid, big.claimTxid, 'the second lock gets its own claim instead of returning the first one');
  await w.at(swap.tB - 5 * HOUR, { empty: true, only: ['lotus', 'bitcoin'] });
  await f.node.rpc('generateblock', [f.miner, [w.malloryRefunds(early.swap, early).rawTxHex]], f.wallet);
  await f.mineEmpty(7);
  await w.check(storage);
  await w.check(storage);
  assert.match(notice(storage), /Keep it open/, 'the claim of 200,000 sats waits for a block');
  await f.mine(1);
  assert.equal(await isUnspent(big), false);
});

check('L2 A3b: a second lock in XPI is claimed in a new swap of two other chains', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '170000', theirChain: 'bitcoincash', theirAmount: '100000' });
  await w.malloryLocks(swap);
  const firstClaim = await w.check(storage);
  assert.equal(firstClaim.claimed.length, 1, 'BCH lock claimed so secret is out');
  await w.foreign.bitcoincash.mine(1);

  const theirs = w.htlc({ chain: 'lotus', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  const sent = await w.mallory.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 4_000_000n, root: theirs.root }], broadcast: true });
  await w.mineLotus(6);
  const busy = new Proxy(w.lotus.chronik, { get: (chronik, name) => (name === 'broadcastTx' ? async () => { throw new Error('503 busy'); } : typeof chronik[name] === 'function' ? chronik[name].bind(chronik) : chronik[name]) });
  const { error } = await w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'lotus', hashLockHex: swap.hash, counterparty: {
    chain: 'lotus', hashLockHex: swap.hash, amountAtoms: '4000000', refundTimeUnix: swap.tB, senderPubkeyHex: w.mallory.pub('lotus'), recipientPubkeyHex: w.alice.pub('lotus'), txid: sent.txid, vout: 0,
  } }, { storage, lotusChronik: busy });
  assert.ok(error, 'Vase must attempt to claim the second lock in XPI instead of returning the earlier BCH claim');
  // As in OpenSwaps.vue: it opens the Lotus wallet for a pair with XPI only.
  const onlyPair = w.M.O.swapPair(record(swap, storage));
  const isWithLotus = onlyPair.split('|').includes('lotus');
  await w.check(storage, { onlyPair, getWallet: async () => (isWithLotus ? w.alice.wallet : null), lotusChronik: isWithLotus ? w.lotus.chronik : null });
  await w.mineLotus(1);
  assert.ok((await w.lotus.chronik.output(sent.txid, 0)).output.spend, 'the open Vase never claims the XPI of the user');
});

check('L2 A3b: with two locks, Vase says to keep it open until both claims are deep, then says when to open again', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '200000' });
  const first = await lockOf(swap, '200000'), second = await lockOf(swap, '150000');
  await first.claim(storage);
  await f.mine(1);
  await second.claim(storage);
  await f.mineEmpty(8);
  await w.check(storage);
  assert.match(notice(storage), /Keep it open/, 'second claim still waits for a block');
  await f.mine(8);
  await w.check(storage);
  await w.check(storage);
  assert.match(notice(storage), /You have the coins of your swap\. .* there is nothing to do\. If they are still there then, open Vase/, 'for two days there is nothing to do');
  await w.at(swap.tA + 600, { only: ['lotus', 'bitcoin'] });
  assert.equal((await w.check(storage)).refunded.length, 1, 'nobody came, and the user gets the own coins back');
});

check('L2 A3a: two equal locks between 120 dust coins, claimed on two devices, are both claimed', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await w.aliceLocks({ storage: one, theirAmount: '200000' });
  await w.pair(one, two);
  const a = await lockOf(swap, '200000');
  await w.payMany('bitcoin', a.contract, Array(60).fill('700'));
  await f.mine(1);
  const b = await lockOf(swap, '200000');
  await w.payMany('bitcoin', a.contract, Array(60).fill('700'));
  await f.mine(1);
  refuseLists(true);
  await a.claim(one);
  await w.malloryTakesXpi(swap, secretOf(swap, one));
  await b.claim(two);
  await w.pair(two, one);
  await raisesTheClaim(one, swap, a, { isXpiTaken: true });
  assert.equal(await isUnspent(b), false);
});

check('L2 A3a: a small lock that the site names does not make Vase forget the hidden lock without an id', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '200000' });
  const big = await lockOf(swap, '200000');
  await w.payMany('bitcoin', big.contract, Array(120).fill('700'));
  await f.mine(1);
  const small = await lockOf(swap, '3000');
  // Extract the swap secret from a disposable copy without sending, then let Mallory claim Alice's XPI on chain.
  const probe = memoryStorage(storage.dump());
  await w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, broadcast: false }, { storage: probe });
  const secret = secretOf(swap, probe);
  assert.ok(secret);
  await w.malloryTakesXpi(swap, secret);
  refuseLists(true);
  // Hostile/invalid amounts named by the site are cleanly refused and never erase the hidden lock.
  for (const badAmount of ['0', '1']) {
    const bad = await w.call('lotus_htlcClaim', {
      swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash,
      counterparty: { ...small.terms, amountAtoms: badAmount },
    }, { storage });
    assert.ok(bad.error, `invalid amount ${badAmount} must be refused`);
  }
  await small.claim(storage);
  await w.check(storage);
  await f.mine(1);
  assert.equal(await isUnspent(small), false);
  if (!(await isUnspent(big))) return;
  await w.at(swap.tB + 7200, { empty: true, only: ['lotus', 'bitcoin'] });
  await w.check(storage);
  const refund = w.malloryRefunds(big.swap, big);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(1);
  assert.fail('THEFT: Vase forgot the lock of 200000 sats while it was open, and the other side has both coins in blocks');
});

check('L2 A3a: a reorg that gives their hidden lock another id among 120 dust coins is still claimed and settles', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '200000' });
  const contract = w.htlc({ chain: 'bitcoin', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  // Fund a dedicated coin for Mallory so the fork tx spends the exact same input (invalidating lock A on the fork).
  const coinTxid = await f.node.rpc('sendtoaddress', [w.mallory.keys.bitcoin.address, 0.01], f.wallet);
  await f.mine(1);
  const coinRaw = await f.node.rpc('getrawtransaction', [coinTxid, true]);
  const coinOut = coinRaw.vout.find((o) => o.scriptPubKey.address === w.mallory.keys.bitcoin.address);
  const utxo = [{ txid: coinTxid, vout: coinOut.n, valueSats: String(Math.round(coinOut.value * 1e8)), confirmed: true }];
  const lockA = w.M.U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos: utxo, htlcContract: contract, amountSats: 200_000n,
    senderSecretKey: w.mallory.keys.bitcoin.secretKey, changeAddress: w.mallory.keys.bitcoin.address, feeSats: 1_000n,
  });
  const lockB = w.M.U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos: utxo, htlcContract: contract, amountSats: 200_000n,
    senderSecretKey: w.mallory.keys.bitcoin.secretKey, changeAddress: w.mallory.keys.bitcoin.address, feeSats: 2_500n,
  });
  assert.notEqual(lockA.txid, lockB.txid);

  const forkHeight = await f.node.rpc('getblockcount');
  await f.node.rpc('generateblock', [f.miner, [lockA.rawTxHex]], f.wallet);
  await f.mine(5);
  const firstClaim = await w.check(storage);
  assert.equal(firstClaim.claimed.length, 1);
  const secret = secretOf(swap, storage);
  await w.malloryTakesXpi(swap, secret);
  await w.mineLotus(8);

  // Reorg: invalidate forkHeight + 1, mine lockB + 120 dust coins on the longer fork!
  const dropHash = await f.node.rpc('getblockhash', [forkHeight + 1]);
  await f.node.rpc('invalidateblock', [dropHash]);
  await f.node.rpc('generateblock', [f.miner, [lockB.rawTxHex]], f.wallet);
  for (let i = 0; i < 6; i += 1) {
    await w.payMany('bitcoin', contract, Array(20).fill('700'));
    await f.mine(1);
  }
  await f.mine(3);
  for (const br of f.bridges) br.clearCache();
  refuseLists(true);

  const secondClaim = await w.check(storage);
  assert.equal(secondClaim.claimed.length, 1, 'Vase finds and claims the reorged lock behind 120 dust coins');
  await f.mine(8);
  assert.equal(await isUnspent({ txid: lockB.txid, vout: 0 }), false);
  await w.check(storage);
  await w.check(storage);
  assert.equal(notice(storage), '', 'after the reorged lock and own lock are deeply spent, the swap settles');
});

check('L2 A3b: swaps started in an older version of Vase stay stored untouched, show one plain line, and never block new swaps', async () => {
  const storage = memoryStorage();
  const preUpdate = {
    'vase28.legacy:1': {
      swapId: 'vase28.legacy:1', foreignChain: 'bitcoin', hashLockHex: '12'.repeat(32),
      htlcAddress: 'bcrt1qoldvase28', redeemScriptHex: '630068', locktime: 120, state: 'initiator_locked',
    },
    old_responder_1: {
      swapId: 'old_responder_1', role: 'responder', foreignChain: 'bitcoin', lockChain: 'lotus',
      hashLockHex: '34'.repeat(32), lockTxid: '56'.repeat(32), lockVout: 0, amountAtoms: '5000000',
      initiatorRefundUnix: w.clock + 48 * HOUR, responderRefundUnix: w.clock - 600, state: 'responder_locked',
    },
  };
  const rawBefore = JSON.stringify(preUpdate);
  storage.setItem(w.M.S.SWAP_LEDGER_STORAGE_KEY, rawBefore);

  const sync = await w.check(storage);
  assert.equal(sync.claimed.length, 0);
  assert.equal(sync.refunded.length, 0);
  assert.equal(storage.getItem(w.M.S.SWAP_LEDGER_STORAGE_KEY), rawBefore, 'pre-update records stay stored untouched');
  assert.deepEqual(w.M.P.collectLocalWalletState(w.checkpoint.hash, storage).pendingSwaps, [], 'pre-update records are not synced');
  const oldLine = notice(storage);
  assert.match(oldLine, /2 swaps started in an older version of Vase/i, oldLine);
  assert.doesNotMatch(oldLine, /finishing it automatically|finished/i, oldLine);

  for (const method of ['lotus_htlcClaim', 'lotus_htlcRefund', 'lotus_htlcGetStatus']) {
    const res = await w.call(method, { swapId: 'old_responder_1', chain: 'bitcoin', hashLockHex: '34'.repeat(32) }, { storage });
    assert.ok(res.error && /older version of Vase/i.test(res.error.message), `${method} must refuse pre-update record cleanly`);
  }

  // Starting a brand-new swap with the same swapId works cleanly and leaves the pre-update records intact.
  const swap = await w.aliceLocks({ storage, theirAmount: '200000', terms: { swapId: 'old_responder_1' } });
  await w.malloryLocks(swap);
  const claimed = await w.check(storage);
  assert.equal(claimed.claimed.length, 1);
  await f.mine(1);
  const savedAfter = JSON.parse(storage.getItem(w.M.S.SWAP_LEDGER_STORAGE_KEY));
  assert.deepEqual(savedAfter['vase28.legacy:1'], preUpdate['vase28.legacy:1']);
  assert.deepEqual(savedAfter.old_responder_1, preUpdate.old_responder_1);
});
