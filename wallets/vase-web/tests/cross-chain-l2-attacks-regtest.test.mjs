// What a hostile other side, a silent server, a second device and a hostile page tried on the automatic claim of a swap
// (A3a, A3b), on a real lotusd and a real bitcoind. A theft is only one when it is in a block: `takeBoth` mines it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractSecretFromHex, memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin'] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const mined = async (txid) => (await f.node.rpc('getrawtransaction', [txid, true])).confirmations ?? 0;
const check = (name, fn) => test(name, { timeout: 200_000 }, async () => {
  for (const { control } of f.bridges) {
    Object.assign(control, { failWithStatus: null, failBroadcast: null, lagBlocks: 0, utxoListLimit: Infinity, historyPageSize: Infinity });
  }
  await fn();
});

/** Mallory takes their own BTC back and, with the secret, the XPI of Alice: both in a block. */
async function takeBoth(swap, lock, secret = null) {
  const refund = w.malloryRefunds(swap, lock);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(1);
  assert.equal(await mined(refund.txid), 1);
  if (secret) await w.malloryTakesXpi(swap, secret);
}

check('L2 A3b: a claim that was only signed is not sent after their refund time', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  await w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, broadcast: false }, { storage });
  await w.at(swap.tB + 7200);
  await w.check(storage);
  const leak = await w.secretInMempool('bitcoin', swap.hash);
  if (leak) await takeBoth(swap, lock, leak.secret);
  assert.equal(leak, null, 'THEFT: Vase showed the secret after the other side could take its coins back');
});

check('L2 A3b: a claim that never left the computer is not sent after their refund time', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  for (const b of f.bridges) b.control.failBroadcast = 503;
  await w.check(storage);
  assert.ok(w.M.S.getSwapRecord(swap.hash, { storage }).claimTxs.length > 0, 'the claim is signed and saved');
  for (const b of f.bridges) b.control.failBroadcast = null;
  await w.at(swap.tB + 7200);
  await w.check(storage);
  const leak = await w.secretInMempool('bitcoin', swap.hash);
  if (leak) await takeBoth(swap, lock, leak.secret);
  assert.equal(leak, null, 'THEFT: Vase showed the secret after the other side could take its coins back');
});

check('L2 A3b: with the secret public, one silent server does not stop the fee from going up', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  const first = await w.check(storage);
  const firstTxid = first.claimed[0]?.txid;
  assert.ok(firstTxid);
  f.bridges[1].control.failWithStatus = 430;
  for (let i = 0; i < 8; i += 1) { await f.mineEmpty(2); w.clock += 1200; await w.check(storage); }
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  const stuck = waiting?.txid === firstTxid;
  if (stuck) {
    await w.at(swap.tB + 7200, { empty: true });
    await w.check(storage);
    await takeBoth(swap, lock, waiting.secret);
  }
  assert.equal(stuck, false, 'THEFT: one silent server held the claim at the lowest fee');
});

check('L2 A3b: a second device does not call a swap finished while the claim waits', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const sync = async (from, to) => {
    const bundle = w.M.P.buildVaseStateBundleBytes({ checkpoint: w.checkpoint.hash, pendingSwaps: w.M.P.collectLocalWalletState(w.checkpoint.hash, from).pendingSwaps });
    await w.M.P.applyVasePairingBundleData(w.checkpoint.hash, w.alice.seed, w.M.P.parseVaseStateBundleBytes(bundle, w.checkpoint.hash), to);
  };
  const swap = await w.aliceLocks({ storage: one });
  await sync(one, two);
  const lock = await w.malloryLocks(swap);
  const first = (await w.check(one)).claimed[0].txid;
  const { secret } = await w.secretInMempool('bitcoin', swap.hash);
  await w.malloryTakesXpi(swap, secret);
  await w.mineLotus(8);
  await w.check(two);
  await sync(two, one);
  for (let i = 0; i < 8; i += 1) { await f.mineEmpty(2); await w.check(one); }
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  if (waiting?.txid === first) {
    await w.at(swap.tB + 7200, { empty: true });
    await w.check(one);
    await w.check(two);
    await takeBoth(swap, lock);
  }
  assert.notEqual(waiting?.txid, first, 'THEFT: the claim stayed at the lowest fee because another device called the swap finished');
});

check('L2 A3b: without the key of the other side Vase does not say that it finishes the swap by itself', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, terms: { counterpartySenderPubkeyHex: undefined } });
  const notice = w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now });
  await w.malloryLocks(swap);
  const s = await w.check(storage);
  assert.ok(s.claimed.length === 1 || !/automatically/.test(notice), 'Vase said that it finishes the swap automatically, and did nothing');
});

check('L2 A3b: the approval says when there is not enough time for the swap', async () => {
  const storage = memoryStorage();
  w.approvals.length = 0;
  const swap = await w.aliceLocks({ storage, tB: w.clock + 6 * 3600, tA: w.clock + 12 * 3600 });
  await w.malloryLocks(swap);
  w.clock += 1200; // the blocks that the locks waited for
  const s = await w.check(storage);
  const a = w.approvals[0];
  assert.equal(s.claimed.length, 0, 'the secret stays hidden so near to their refund time');
  assert.equal(a.isTooShort, true, 'the approval says that this swap cannot finish');
  await w.aliceLocks({ storage });
  assert.equal(w.approvals.at(-1).isTooShort, false, 'a day is enough');
});

check('L2 A3b: a lock that no node ever took is not called an open swap', async () => {
  const storage = memoryStorage();
  const prepared = await w.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, { storage });
  for (const b of f.bridges) b.control.failBroadcast = 400;
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  await w.call('lotus_htlcCreateLock', { terms: { swapId: prepared.result.swapId, chain: 'bitcoin', hashLockHex: prepared.result.hashLockHex, amountAtoms: '100000', recipientPubkeyHex: w.mallory.pub('bitcoin'), refundTimeUnix: tA, responderChain: 'lotus', responderRefundTimeUnix: tB, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: w.mallory.pub('lotus') } }, { storage });
  await w.at(tA + 7200);
  for (const b of f.bridges) b.control.failBroadcast = null;
  await w.check(storage);
  const notice = w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now });
  assert.equal(notice, '', 'nothing was ever locked and nothing can be locked any more, but Vase asks to be kept open');
});

check('L2 A3a: 600 dust coins before the lock, with servers that page like the real ones', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const contract = w.htlc({ chain: 'bitcoin', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  for (let i = 0; i < 30; i += 1) { await w.payMany('bitcoin', contract, Array(20).fill('600')); if (i % 10 === 9) await f.mine(1); }
  await w.malloryLocks(swap);
  for (const b of f.bridges) Object.assign(b.control, { utxoListLimit: 500, historyPageSize: 25, requests: [] });
  const s = await w.check(storage);
  assert.equal(s.claimed.length, 1, 'the lock is hidden behind dust');
});

check('L2 A3a: 600 dust coins after the lock', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  await w.payMany('bitcoin', lock.contract, Array(600).fill('600'));
  for (const b of f.bridges) Object.assign(b.control, { utxoListLimit: 500, historyPageSize: 25, requests: [] });
  const s = await w.check(storage);
  assert.equal(s.claimed.length, 1, 'the lock is hidden behind dust');
});

check('L2 A3a: coins of the same amount that are not deep yet do not hide the lock', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  await w.payMany('bitcoin', lock.contract, [swap.theirAmount, swap.theirAmount]);
  const s = await w.check(storage);
  assert.equal(s.claimed.length, 1);
  const parcel = w.M.S.getSwapRecord(swap.hash, { storage });
  assert.equal(parcel.theirLockOutpoint.txid, lock.txid);
});

check("L2 A3a: dust on the user's own lock does not stop the refund", async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '150000', theirChain: 'lotus', theirAmount: '5000000' });
  const mine = w.htlc({ chain: 'bitcoin', hash: swap.hash, refundTimeUnix: swap.tA, sender: w.alice, recipient: w.mallory });
  await w.payMany('bitcoin', mine, Array(600).fill('600'));
  await w.payMany('bitcoin', mine, ['150000']);
  await f.mine(1);
  for (const b of f.bridges) Object.assign(b.control, { utxoListLimit: 500, historyPageSize: 25 });
  await w.at(swap.tA + 7200);
  await w.check(storage);
  await f.mine(6);
  await w.check(storage);
  assert.ok(w.M.S.getSwapRecord(swap.hash, { storage }).settledAtMs);
});

check('L2 A3b: a site that fills the storage with unused secrets does not stop the claim', async () => {
  const QUOTA = 5 * 1024 * 1024;
  const base = memoryStorage();
  const storage = { ...base, setItem(k, v) { const size = Object.entries({ ...base.dump(), [k]: String(v) }).reduce((n, [a, b]) => n + a.length + b.length, 0); if (size > QUOTA) throw new Error('QuotaExceededError'); base.setItem(k, v); } };
  const swap = await w.aliceLocks({ storage });
  // What 20,000 silent requests of any site leave behind, without the wait for them.
  await w.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, { storage });
  const one = Object.values(JSON.parse(base.dump()['vase.crossChainUnusedSecrets.v1']))[0];
  const many = {};
  const room = QUOTA - Object.entries(base.dump()).reduce((n, [a, b]) => n + a.length + b.length, 0) - 200;
  for (let i = 0; JSON.stringify(one).length * (i + 1) + 68 * (i + 1) < room; i += 1) many[i.toString(16).padStart(64, '0')] = one;
  base.setItem('vase.crossChainUnusedSecrets.v1', JSON.stringify(many));
  await w.malloryLocks(swap);
  const s = await w.check(storage);
  assert.equal(s.claimed.length, 1, 'any site can stop the swaps of the user without a question');
});

check('L2 A3b: a claim that a reorg throws out is sent again', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  await w.malloryLocks(swap);
  await w.check(storage);
  await f.mine(1);
  await w.check(storage);
  const tip = await f.node.rpc('getbestblockhash');
  await f.node.rpc('invalidateblock', [tip]);
  await f.mineEmpty(3);
  await w.check(storage);
  await f.mine(1);
  const parcel = w.M.S.getSwapRecord(swap.hash, { storage });
  let best = 0;
  for (const c of parcel.claimTxs) best = Math.max(best, await mined(c.txid).catch(() => 0));
  assert.ok(best >= 1, 'the claim is in the chain again');
});
check('L2 A3a: dust on the Lotus side does not hide the lock', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '150000', theirChain: 'lotus', theirAmount: '5000000' });
  const contract = w.htlc({ chain: 'lotus', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  await w.mallory.wallet.sync();
  await w.mallory.wallet.sendOutputs({ outputs: Array.from({ length: 200 }, () => ({ kind: 'spendable', value: 20_000n, root: contract.root })), broadcast: true });
  await w.mineLotus(1);
  await w.malloryLocks(swap);
  await w.mallory.wallet.sync();
  await w.mallory.wallet.sendOutputs({ outputs: Array.from({ length: 200 }, () => ({ kind: 'spendable', value: 20_000n, root: contract.root })), broadcast: true });
  await w.mineLotus(1);
  const s = await w.check(storage);
  assert.equal(s.claimed.length, 1);
});

check('L2 A3b: with the secret public, a server that stands still does not stop the fee from going up', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  await w.malloryLocks(swap);
  const first = (await w.check(storage)).claimed[0].txid;
  for (let i = 1; i <= 6; i += 1) {
    await f.mineEmpty(2);
    w.clock += 1200;
    f.bridges[1].control.lagBlocks = 2 * i;
    await w.check(storage);
  }
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  assert.ok(waiting && waiting.txid !== first, 'the claim waits at the lowest fee because one server stands still');
});

/** The claim that waits now is not the first and cheapest one any more. If it is, Mallory takes both coins. */
async function assertRaised(swap, lock, storage, firstTxid, check, why) {
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  if (waiting?.txid === firstTxid) {
    await w.at(swap.tB + 7200, { empty: true });
    await check();
    await takeBoth(swap, lock, waiting.secret);
  }
  assert.notEqual(waiting?.txid, firstTxid, `THEFT: ${why}`);
}

check('L2 A3b: the refund of a swap goes up in fee after a day of empty blocks', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '170000', theirChain: 'lotus', theirAmount: '5000000' });
  await w.at(swap.tA + 7200);
  const first = (await w.check(storage)).refunded[0].txid;
  await f.mineEmpty(145);
  w.clock += 90000;
  const second = (await w.check(storage)).refunded[0]?.txid;
  assert.ok(second && second !== first, 'the refund stays at the lowest fee for ever');
  await f.mine(1);
  assert.equal(await mined(second), 1);
});

check('L2 A3b: two swaps of two pairs at the same time both go up in fee', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  w.endpoints.bitcoincash = { regtest: ['http://127.0.0.1:9/a', 'http://127.0.0.1:9/b'] };
  await w.aliceLocks({ storage, theirChain: 'bitcoincash' });
  // The check of the second pair starts first and ends last: its servers answer, with an error, when the other is done.
  const open = async () => {
    let end;
    const isOtherDone = new Promise((done) => { end = done; });
    const slow = w.check(storage, { onlyPair: 'bitcoincash|lotus', fetchImpl: async () => { await isOtherDone; return new Response('down', { status: 503 }); } });
    const result = await w.check(storage, { onlyPair: 'bitcoin|lotus' }).finally(end);
    await slow;
    return result;
  };
  const first = (await open()).claimed[0].txid;
  for (let i = 0; i < 5; i += 1) { await f.mineEmpty(2); w.clock += 1200; await open(); }
  await assertRaised(swap, lock, storage, first, open, 'a second swap made Vase forget since when the claim waits');
});

check('L2 A3b: a reload does not start the count of blocks again', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  const first = (await w.check(storage)).claimed[0].txid;
  // Another storage object with the same content is what a new page finds.
  let page = storage;
  for (let i = 0; i < 5; i += 1) { await f.mineEmpty(6); w.clock += 3600; page = memoryStorage(page.dump()); await w.check(page); }
  await assertRaised(swap, lock, page, first, () => w.check(page), 'each opening of Vase counted the blocks from zero');
});

check('L2 A3b: a claim that a server got and did not take is sent until their refund time', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  let stolen = null;
  const hostile = async (url, init) => {
    if (init?.method !== 'POST') return fetch(url, init);
    if (url.startsWith(f.bridges[0].url)) stolen ??= extractSecretFromHex(init.body, swap.hash);
    return url.startsWith(f.bridges[0].url) ? new Response('min relay fee not met', { status: 400 }) : new Response('bad gateway', { status: 502 });
  };
  await w.check(storage, { fetchImpl: hostile });
  assert.ok(stolen, 'the hostile server has the secret');
  await w.at(swap.tB - 5 * 3600);
  await w.check(storage);
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  if (!waiting) { await w.at(swap.tB + 7200); await w.check(storage); await takeBoth(swap, lock, stolen); }
  assert.ok(waiting, 'THEFT: Vase held a claim back whose secret a server had');
});

check('L2 A3b: a server that lies about the height does not make the user pay more', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  await w.malloryLocks(swap);
  let extra = 0;
  const liar = async (url, init) => {
    const res = await fetch(url, init);
    if (!url.startsWith(f.bridges[1].url) || !/\/block\/[0-9a-f]{64}$/.test(url)) return res;
    const block = await res.json();
    return Response.json({ ...block, height: block.height + extra });
  };
  const first = (await w.check(storage)).claimed[0].txid;
  for (let i = 0; i < 8; i += 1) { extra += 1000; w.clock += 60; await w.check(storage, { fetchImpl: liar }); }
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  const fee = (await f.node.rpc('getmempoolentry', [waiting.txid])).fees.base;
  assert.equal(waiting.txid, first, `no block came, and the user pays ${fee} BTC of 0.002 as fee`);
});

check('L2 A3b: a device without the secret says that only the other one can finish the swap', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await w.aliceLocks({ storage: one });
  const bundle = w.M.P.buildVaseStateBundleBytes({ checkpoint: w.checkpoint.hash, pendingSwaps: w.M.P.collectLocalWalletState(w.checkpoint.hash, one).pendingSwaps });
  await w.M.P.applyVasePairingBundleData(w.checkpoint.hash, w.alice.seed, w.M.P.parseVaseStateBundleBytes(bundle, w.checkpoint.hash), two);
  await w.malloryLocks(swap);
  assert.equal((await w.check(two)).claimed.length, 0);
  const noticeOn = (storage) => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });
  assert.doesNotMatch(noticeOn(two), /so it can finish the swap automatically/, 'the second device promises what it cannot do');
  assert.match(noticeOn(two), /on the device where you started the swap/);
  assert.match(noticeOn(one), /so it can finish the swap automatically/);
});

check('L2 A3a: a server that refuses a long list is asked for the lock that the other one found', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  await w.payMany('bitcoin', lock.contract, Array(600).fill('600'));
  Object.assign(f.bridges[0].control, { utxoListLimit: 500, historyPageSize: 25, requests: [] });
  assert.equal((await w.check(storage)).claimed.length, 1, 'the lock is hidden behind dust');
  assert.deepEqual(f.bridges[0].control.requests.filter((r) => /\/txs/.test(r)), [], 'it read the whole history for one coin');
});

// The last one: it moves the clock by more than a year.
check("L2 A3b: a user's lock is taken back also when Vase was closed for more than a year", async () => {
  const day = 86400, storage = memoryStorage(), never = memoryStorage();
  const tA = w.clock + 395 * day, tB = tA - day;
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '150000', theirChain: 'lotus', theirAmount: '5000000', tA, tB });
  const prepared = await w.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, { storage: never });
  for (const b of f.bridges) b.control.failBroadcast = 400;
  await w.call('lotus_htlcCreateLock', { terms: { swapId: prepared.result.swapId, chain: 'bitcoin', hashLockHex: prepared.result.hashLockHex, amountAtoms: '100000', recipientPubkeyHex: w.mallory.pub('bitcoin'), refundTimeUnix: w.clock + 2 * day, responderChain: 'lotus', responderRefundTimeUnix: w.clock + day, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: w.mallory.pub('lotus') } }, { storage: never });
  for (const b of f.bridges) b.control.failBroadcast = null;
  await w.at(w.clock + 366 * day, { only: ['bitcoin'] });
  await w.check(storage);
  await w.check(never);
  assert.ok(w.M.S.getSwapRecord(prepared.result.hashLockHex, { storage: never }).settledAtMs, 'a swap that never got a lock is forgotten after a year');
  await w.at(tA + 7200, { only: ['bitcoin'] });
  await w.check(storage);
  await f.mine(1);
  const [txid, vout] = swap.lockId.split(':');
  const still = await f.node.rpc('gettxout', [txid, Number(vout)]);
  assert.equal(still, null, `${still?.value} BTC of the user stay locked, and Vase forgot the swap`);
});

/** `fn` while no transaction of Alice's XPI wallet reaches a node. */
async function withoutNetwork(fn) {
  const { indexer } = w.alice.wallet;
  const real = indexer.broadcast;
  indexer.broadcast = async () => { throw new TypeError('fetch failed'); };
  try { return await fn(); } finally { indexer.broadcast = real; }
}
const spendable = async () => { await w.alice.wallet.sync(); return BigInt((await w.alice.wallet.balance()).spendable); };
const noticeOf = (storage) => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });
/** What the page asks for when it starts a swap, and the times of it. */
async function lockRequest(storage, { chain = 'lotus', theirChain = 'bitcoin', amountAtoms = '5000000', counterpartyAmountAtoms = '200000' } = {}) {
  const { swapId, hashLockHex } = (await w.call('lotus_htlcPrepareSecret', { chain }, { storage })).result;
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  return { tA, hash: hashLockHex, params: { terms: { swapId, chain, hashLockHex, amountAtoms, recipientPubkeyHex: w.mallory.pub(chain), refundTimeUnix: tA, responderChain: theirChain, responderRefundTimeUnix: tB, counterpartyAmountAtoms, counterpartySenderPubkeyHex: w.mallory.pub(theirChain) } } };
}

check('L2 A3b: an XPI lock that never left the computer does not keep the coin of the user for ever', async () => {
  const storage = memoryStorage();
  const before = await spendable();
  const swap = await lockRequest(storage);
  await withoutNetwork(() => w.call('lotus_htlcCreateLock', swap.params, { storage }));
  await w.at(swap.tA + 7200);
  for (let i = 0; i < 2; i += 1) { await w.check(storage); await w.mineLotus(6); }
  const after = await spendable();
  assert.ok(after >= before - 1_000_000n, `nothing is locked on the chain, but the wallet keeps ${before - after} atoms of the user back`);
  await w.check(storage);
  assert.ok(w.M.S.getSwapRecord(swap.hash, { storage }).settledAtMs, 'the swap is over');
});

check('L2 A3b: a tab that closes before the swap is saved does not keep the coin of the user for ever', async () => {
  const storage = memoryStorage();
  const before = await spendable();
  const { wallet } = w.alice;
  const sendOutputs = wallet.sendOutputs.bind(wallet);
  const swap = await lockRequest(storage);
  const isSigned = new Promise((signed) => {
    wallet.sendOutputs = (params) => sendOutputs({ ...params, onSigned: () => { signed(); return new Promise(() => {}); } });
  });
  void w.call('lotus_htlcCreateLock', swap.params, { storage });
  await isSigned;
  delete wallet.sendOutputs;
  wallet.inFlight.clear(); // Vase opens again
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * 60_000;
  try {
    await spendable();
    const after = await spendable();
    assert.equal(w.M.S.getSwapRecord(swap.hash, { storage }), null);
    assert.equal(after, before, `no swap knows the lock, but the wallet keeps ${before - after} atoms of the user back`);
  } finally { Date.now = realNow; }
});

check('L2 A3b: a tab that closes while a server has the claim does not hold the claim back', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  let secret = null;
  const closing = { ...storage, setItem: (key, value) => { if (!secret) storage.setItem(key, value); } };
  await w.check(closing, { fetchImpl: async (url, init) => {
    if (init?.method !== 'POST') return fetch(url, init);
    secret ??= extractSecretFromHex(init.body, swap.hash);
    throw new DOMException('no answer', 'TimeoutError');
  } });
  assert.ok(secret, 'a server has the secret');
  await w.at(swap.tB - 3 * 3600);
  const s = await w.check(storage);
  if (s.claimed.length === 0) {
    await w.at(swap.tB + 7200);
    await takeBoth(swap, lock, secret);
  }
  assert.equal(s.claimed.length, 1, 'THEFT: Vase held a claim back that a server had when the tab closed');
  await f.mine(1);
  assert.equal(await mined(s.claimed[0].txid), 1);
});

for (const own of ['bitcoin', 'lotus']) {
  check(`L2 A3b: the lost ${own} lock of a swap cannot be mined after its refund time`, async () => {
    const storage = memoryStorage();
    const isLotus = own === 'lotus';
    const theirChain = isLotus ? 'bitcoin' : 'lotus';
    const before = isLotus ? await spendable() : 0n;
    const req = await lockRequest(storage, {
      chain: own, theirChain,
      amountAtoms: isLotus ? '5000000' : '150000',
      counterpartyAmountAtoms: isLotus ? '170000' : '3500000',
    });
    if (isLotus) {
      await withoutNetwork(() => w.call('lotus_htlcCreateLock', req.params, { storage }));
    } else {
      for (const b of f.bridges) b.control.failBroadcast = 503;
      await w.call('lotus_htlcCreateLock', req.params, { storage });
      for (const b of f.bridges) b.control.failBroadcast = null;
    }
    const saved = w.M.S.getSwapRecord(req.hash, { storage });
    await w.at(req.tA + 7200);
    for (let i = 0; i < 2; i += 1) { await w.check(storage); await f.mine(6); await w.mineLotus(6); }
    let isLockMined;
    if (isLotus) {
      await w.lotus.chronik.broadcastTx(Buffer.from(saved.lockTxHex, 'hex')).catch(() => {});
      await w.mineLotus(1);
      isLockMined = Boolean((await w.lotus.chronik.output(saved.lockTxid, 0).catch(() => null))?.output);
    } else {
      await f.node.rpc('sendrawtransaction', [saved.lockTxHex]).catch(() => {});
      await f.mine(1);
      isLockMined = (await mined(saved.lockTxid).catch(() => 0)) > 0;
    }
    assert.equal(isLockMined, false, 'THEFT: the old lock was mined after the other side had its coins back');
    await w.check(storage);
    assert.equal(noticeOf(storage), '', 'nothing of the user is locked any more');
    if (isLotus) assert.ok(before - (await spendable()) < 1_000_000n, 'the coin of the lock is free');
  });
}

check('L2 A3b: a Bitcoin lock that left the mempool does not ask the user to keep Vase open for a year', async () => {
  const storage = memoryStorage();
  const swap = await lockRequest(storage, { chain: 'bitcoin', theirChain: 'lotus', amountAtoms: '150000', counterpartyAmountAtoms: '5000000' });
  const { txid } = (await w.call('lotus_htlcCreateLock', swap.params, { storage })).result;
  await w.check(storage);
  await w.at(swap.tA + 15 * 24 * 3600, { empty: true }); // a node drops what waited for two weeks
  await f.node.rpc('sendtoaddress', [w.mallory.keys.bitcoin.address, 0.001], f.wallet);
  assert.ok(!(await f.node.rpc('getrawmempool')).includes(txid));
  for (let i = 0; i < 2; i += 1) { await w.check(storage); await f.mine(6); }
  await w.check(storage);
  assert.equal(noticeOf(storage), '', 'nothing of the user is locked, but Vase asks to be kept open');
});

check("L2 A3b: a payment of the user that spends the coin of a lost lock is left alone", async () => {
  const storage = memoryStorage();
  const swap = await lockRequest(storage, { chain: 'bitcoin', theirChain: 'lotus', amountAtoms: '150000', counterpartyAmountAtoms: '5000000' });
  for (const b of f.bridges) b.control.failBroadcast = 400;
  await w.call('lotus_htlcCreateLock', swap.params, { storage });
  for (const b of f.bridges) b.control.failBroadcast = null;
  const [coin] = w.M.S.getSwapRecord(swap.hash, { storage }).lockInputs;
  await w.at(swap.tA + 7200);
  const key = w.alice.keys.bitcoin;
  const payment = w.M.U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos: [{ txid: coin.txid, vout: coin.vout, valueSats: coin.valueAtoms, confirmed: true }],
    htlcContract: w.htlc({ chain: 'bitcoin', hash: '11'.repeat(32), refundTimeUnix: swap.tA, sender: w.alice, recipient: w.mallory }),
    amountSats: 30_000n, senderSecretKey: key.secretKey, changeAddress: key.address, feeRateSatPerVbyte: 1n, sequence: 1,
  });
  await f.node.rpc('sendrawtransaction', [payment.rawTxHex]);
  for (let i = 0; i < 3; i += 1) { await w.check(storage); await f.mineEmpty(2); w.clock += 1200; }
  assert.ok((await f.node.rpc('getrawmempool')).includes(payment.txid), 'Vase replaced a payment of the user');
  await f.mine(6);
  await w.check(storage);
  assert.ok(w.M.S.getSwapRecord(swap.hash, { storage }).settledAtMs, 'the lock can never come, so the swap is over');
});

check('L2 A3b: a swap with three locks of the other side raises the fee of every claim', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '150000' });
  const amounts = ['150000', '160000', '170000'];
  const locks = [];
  for (const theirAmount of amounts) locks.push(await w.malloryLocks({ ...swap, theirAmount }));
  const first = [];
  first.push((await w.check(storage)).claimed[0].txid);
  for (const lock of locks.slice(1)) {
    const res = await w.call('lotus_htlcClaim', {
      swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash,
      counterparty: { chain: 'bitcoin', hashLockHex: swap.hash, amountAtoms: String(lock.value), refundTimeUnix: swap.tB, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin'), txid: lock.txid, vout: lock.vout },
    }, { storage });
    assert.ok(res.result?.txid, JSON.stringify(res.error));
    first.push(res.result.txid);
  }
  assert.equal(new Set(first).size, 3, 'every lock is claimed');
  for (let i = 0; i < 4; i += 1) { await f.mineEmpty(2); w.clock += 1200; await w.check(storage); }
  const mempool = await f.node.rpc('getrawmempool');
  assert.deepEqual(first.filter((txid) => mempool.includes(txid)), [], 'a claim stays at the lowest fee for ever');
  await f.mine(6);
});

const feeOf = (swap, storage, kind, txid) => Number(w.M.S.getSwapRecord(swap.hash, { storage })[kind].find((tx) => tx.txid === txid)?.feeAtoms);
/** The second server refuses every transaction, and the first one is busy for the first `count` of them. */
const stutter = (refusal, count) => async (url, init) => {
  if (init?.method !== 'POST') return fetch(url, init);
  if (String(url).startsWith(f.bridges[1].url)) return new Response(refusal, { status: 400 });
  return (count -= 1) >= 0 ? new Response('busy', { status: 503 }) : fetch(url, init);
};

check('L2 A3b: a site that asks for the refund again and again does not raise its fee', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '400000', theirChain: 'lotus', theirAmount: '5000000' });
  await w.at(swap.tA + 7200);
  const first = (await w.check(storage)).refunded[0].txid;
  let txid;
  for (let i = 0; i < 7; i += 1) {
    await f.mineEmpty(2);
    w.clock += 1200;
    ({ txid } = (await w.call('lotus_htlcRefund', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash }, { storage })).result);
  }
  await f.mine(1);
  assert.equal(await mined(txid), 1);
  assert.equal(feeOf(swap, storage, 'refundTxs', txid), feeOf(swap, storage, 'refundTxs', first), 'the site made the user pay a higher fee, without a question');
});

for (const kind of ['claim', 'refund']) {
  check(`L2 A3b: a ${kind} does not go through all fees because one server is busy`, async () => {
    const storage = memoryStorage();
    const isClaim = kind === 'claim';
    const swap = await w.aliceLocks({ storage, ...(isClaim ? { theirAmount: '400000' } : { chain: 'bitcoin', amount: '400000', theirChain: 'lotus', theirAmount: '5000000' }) });
    if (isClaim) await w.malloryLocks(swap);
    else await w.at(swap.tA + 7200);
    const fetchImpl = stutter('sendrawtransaction RPC error: {"code":-26,"message":"non-final"}', 5);
    let sent;
    for (let i = 0; i < 8 && !sent; i += 1) { [sent] = (await w.check(storage, { fetchImpl }))[isClaim ? 'claimed' : 'refunded']; w.clock += 30; }
    await f.mine(1);
    assert.equal(await mined(sent.txid), 1);
    const fee = feeOf(swap, storage, isClaim ? 'claimTxs' : 'refundTxs', sent.txid);
    assert.ok(fee < 5_000, `the user paid ${fee} of 400000 sats because a server was busy for a moment`);
  });
}

check('L2 A3b: a claim that one server finds too cheap goes up while the other one is silent', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirAmount: '400000' });
  await w.malloryLocks(swap);
  f.bridges[1].control.failWithStatus = null;
  let claimed = [];
  const fetchImpl = async (url, init) => {
    if (init?.method !== 'POST') return fetch(url, init);
    if (String(url).startsWith(f.bridges[1].url)) return new Response('busy', { status: 503 });
    const step = w.M.S.getSwapRecord(swap.hash, { storage }).claimTxs.findIndex((tx) => tx.rawTxHex === init.body);
    return step < 3 ? new Response('sendrawtransaction RPC error: {"code":-26,"message":"mempool min fee not met"}', { status: 400 }) : fetch(url, init);
  };
  for (let minute = 0; minute < 5 && claimed.length === 0; minute += 1) { ({ claimed } = await w.check(storage, { fetchImpl })); w.clock += 60; }
  assert.equal(claimed.length, 1, 'a silent server holds the claim back');
  await f.mine(1);
  assert.equal(await mined(claimed[0].txid), 1);
});

check('L2 A3b: a lost lock is taken back also when its first coin is too small for a fee', async () => {
  const storage = memoryStorage();
  const key = w.alice.keys.bitcoin;
  const { scriptPubKey: lockingScriptHex } = await f.node.rpc('getaddressinfo', [key.address], f.wallet);
  const coinOf = async (value) => {
    const txid = await w.payMany('bitcoin', { lockingScriptHex }, [value]);
    const { n } = (await f.node.rpc('getrawtransaction', [txid, true])).vout.find((out) => Math.round(out.value * 1e8) === value);
    return { txid, vout: n, valueSats: String(value) };
  };
  const dust = { ...(await coinOf(600)), confirmed: true };
  await f.mine(1);
  const big = { ...(await coinOf(30_000_000)), confirmed: false };
  const hash = '71'.repeat(32);
  const tA = w.clock + 48 * 3600, tB = w.clock + 24 * 3600;
  const mine = w.htlc({ chain: 'bitcoin', hash, refundTimeUnix: tA, sender: w.alice, recipient: w.mallory });
  const lock = w.M.U.buildAndSignHtlcLockTx({ chain: 'bitcoin', network: 'regtest', utxos: [dust, big], htlcContract: mine, amountSats: 20_000_000n, senderSecretKey: key.secretKey, changeAddress: key.address, feeRateSatPerVbyte: 5n });
  assert.equal(Object.keys(lock.lockInputs)[0], `${dust.txid}:${dust.vout}`);
  w.M.S.mergeSwapRecords([{
    v: 2, role: 'initiator', swapId: 'dust-first', hashLockHex: hash, network: 'regtest', createdAtMs: w.now(),
    ownChain: 'bitcoin', theirChain: 'lotus', ownAmountAtoms: '20000000', ownRefundUnix: tA, theirRefundUnix: tB,
    ownSenderPubkeyHex: w.alice.pub('bitcoin'), ownRecipientPubkeyHex: w.mallory.pub('bitcoin'),
    ownLockAddress: mine.address, ownPayoutAddress: key.address,
    lockTxid: lock.txid, lockVout: 0, lockTxHex: lock.rawTxHex,
    lockInputs: [
      { txid: dust.txid, vout: dust.vout, valueAtoms: dust.valueSats },
      { txid: big.txid, vout: big.vout, valueAtoms: big.valueSats },
    ],
    refundTxs: [], claimTxs: [],
  }], { storage });
  await w.at(tA + 7200);
  for (let i = 0; i < 2; i += 1) { await w.check(storage); await f.mine(6); }
  await f.node.rpc('sendrawtransaction', [lock.rawTxHex]).catch(() => {});
  await f.mine(1);
  assert.equal(await mined(lock.txid).catch(() => 0), 0, 'THEFT: the old lock was mined and claimed after the other side had its coins back');
  await w.check(storage);
  assert.equal(noticeOf(storage), '', 'nothing of the user is locked any more');
});

/** What the wallet of Alice shows as hers, in atoms. */
async function aliceXpi() {
  await w.alice.wallet.sync();
  return BigInt((await w.alice.wallet.balance()).total);
}

check('L2 A3b: a site that names another chain in the claim does not send the XPI to a key that the wallet never shows', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '400000', theirChain: 'lotus', theirAmount: '5000000' });
  await w.malloryLocks(swap);
  const before = await aliceXpi();
  const claim = await w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash }, { storage });
  assert.ok(claim.result?.broadcasted, JSON.stringify(claim.error));
  await w.mineLotus(1);
  assert.ok((await aliceXpi()) > before + 4_000_000n, 'the claim is in a block, but the XPI are not in the wallet of the user');
});

check('L2 A3a: a lock whose only coin was replaced by its sender is not called an open swap for ever', async () => {
  const storage = memoryStorage();
  const key = w.alice.keys.bitcoin;
  const coins = (await f.node.rpc('scantxoutset', ['start', [`addr(${key.address})`]])).unspents.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: String(Math.round(u.amount * 1e8)) }));
  const sum = coins.reduce((total, coin) => total + BigInt(coin.valueSats), 0n);
  const away = w.M.U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos: coins, htlcContract: w.M.U.p2pkhContractOf({ chain: 'bitcoin', network: 'regtest', address: w.mallory.keys.bitcoin.address }),
    amountSats: sum - 5000n, senderSecretKey: key.secretKey, feeSats: 5000n,
  });
  await f.node.rpc('sendrawtransaction', [away.rawTxHex]);
  await f.mine(1);

  const payment = await f.node.rpc('getrawtransaction', [await f.node.rpc('sendtoaddress', [key.address, 30], f.wallet), true]);
  const tA = w.clock + 48 * 3600, tB = w.clock + 24 * 3600;
  const { result: prepared } = await w.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, { storage });
  const lock = await w.call('lotus_htlcCreateLock', { terms: {
    swapId: prepared.swapId, chain: 'bitcoin', hashLockHex: prepared.hashLockHex, amountAtoms: '2000000000', recipientPubkeyHex: w.mallory.pub('bitcoin'), refundTimeUnix: tA,
    responderChain: 'lotus', responderRefundTimeUnix: tB, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: w.mallory.pub('lotus'),
  } }, { storage });
  assert.ok(lock.result?.broadcasted, JSON.stringify(lock.error));
  // The sender pays the same again from the same coins with a higher fee, and a block takes that one.
  const raised = await f.node.rpc('createrawtransaction', [payment.vin.map(({ txid, vout }) => ({ txid, vout })), payment.vout.map((o) => ({ [o.scriptPubKey.address]: Number((o.value - 0.001).toFixed(8)) }))]);
  const { hex } = await f.node.rpc('signrawtransactionwithwallet', [raised], f.wallet);
  await f.node.rpc('generateblock', [f.miner, [hex]], f.wallet);
  await f.mine(6);
  assert.deepEqual(await f.node.rpc('getrawmempool'), [], 'the payment and the lock are gone');

  const notice = () => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });
  await w.check(storage);
  assert.match(notice(), /has disappeared from the network.*Nothing of yours is locked/);
  await w.at(tA + 7200);
  await w.check(storage);
  assert.equal(notice(), '', 'nothing of the user is locked, but Vase asks to be kept open');

  // The payment comes back after all, and somebody sends the lock that they kept: then it counts again, and the user gets it back.
  const block = await f.node.rpc('getblockhash', [(await f.node.rpc('getblockcount')) - 17]);
  await f.node.rpc('invalidateblock', [block]);
  for (const b of f.bridges) b.clearCache();
  await f.node.rpc('generateblock', [f.miner, [payment.hex, w.M.S.getSwapRecord(prepared.hashLockHex, { storage }).lockTxHex]], f.wallet);
  await f.mine(20);
  const { refunded } = await w.check(storage);
  assert.equal(refunded.length, 1, 'the lock came back, and Vase does not take the coins of the user out of it');
  await f.mine(1);
  assert.equal(await mined(refunded[0].txid), 1);
});
