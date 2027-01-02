// What a hostile other side, a silent server, a second device and a hostile page tried on the automatic claim of a swap
// (A3a, A3b), on a real lotusd and a real bitcoind. A theft is only one when it is in a block: `takeBoth` mines it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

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
  for (let i = 0; i < 8; i += 1) { await f.mineEmpty(2); await w.check(storage); }
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  const stuck = waiting?.txid === firstTxid;
  if (stuck) {
    await w.at(swap.tB + 7200, { empty: true });
    await w.check(storage);
    await takeBoth(swap, lock, waiting.secret);
  }
  assert.equal(stuck, false, 'THEFT: one silent server held the claim at the lowest fee');
});

check('L2 A3b: a swap answered before the update is claimed with the secret that a single server shows', async () => {
  const storage = memoryStorage();
  const secret = w.M.S.deriveSwapSecret(w.mallory.seed, 'b4');
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  const mine = w.htlc({ chain: 'bitcoin', hash: secret.hashLockHex, refundTimeUnix: tB, sender: w.alice, recipient: w.mallory });
  const theirs = w.htlc({ chain: 'lotus', hash: secret.hashLockHex, refundTimeUnix: tA, sender: w.mallory, recipient: w.alice });
  const txid = await w.payMany('bitcoin', mine, ['170000']);
  await f.mine(6);
  await w.mallory.wallet.sync();
  const sent = await w.mallory.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 3_500_000n, root: theirs.root }], broadcast: true });
  await w.mineLotus(6);
  w.M.S.savePendingSwap({
    swapId: 'b4', role: 'responder', foreignChain: 'bitcoin', lockChain: 'bitcoin', hashLockHex: secret.hashLockHex, senderPubkeyHex: w.alice.pub('bitcoin'),
    recipientPubkeyHex: w.mallory.pub('bitcoin'), htlcAddress: mine.address, redeemScriptHex: mine.redeemScriptHex, lockTxid: txid, lockVout: 0, amountAtoms: '170000',
    initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'responder_locked',
    counterparty: { chain: 'lotus', hashLockHex: secret.hashLockHex, amountAtoms: '3500000', senderPubkeyHex: w.mallory.pub('lotus'), recipientPubkeyHex: w.alice.pub('lotus'), refundTimeUnix: tA, txid: sent.txid, vout: 0 },
  }, { storage });
  const key = w.mallory.keys.bitcoin;
  const claim = w.M.U.buildAndSignHtlcClaimTx({ chain: 'bitcoin', network: 'regtest', utxo: { txid, vout: 0, valueSats: 170_000n }, htlcScript: mine.redeemScript, preimageHex: secret.preimageHex, recipientSecretKey: key.secretKey, destinationAddress: key.address, feeSats: 2000n });
  await f.node.rpc('sendrawtransaction', [claim.rawTxHex]);
  await f.mine(1);
  f.bridges[1].control.failWithStatus = 430;
  const s = await w.check(storage);
  assert.equal(s.claimed.length, 1, 'the secret is public and one server shows it, but Vase does not claim');
  await w.mineLotus(6);
  f.bridges[1].control.failWithStatus = null;
  await f.mine(6);
  await w.check(storage);
  const status = await w.call('lotus_htlcGetStatus', { swapId: 'b4', chain: 'lotus' }, { storage });
  assert.equal(status.result.state, 'claimed', 'the XPI that Alice got are not called refunded');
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
  const s = await w.check(storage);
  const a = w.approvals[0];
  assert.equal(s.claimed.length, 0, 'the secret stays hidden so near to their refund time');
  assert.equal(a.isTooShort, true, 'the approval says that this swap cannot finish');
  await w.aliceLocks({ storage });
  assert.equal(w.approvals.at(-1).isTooShort, false, 'a day is enough');
});

check('L2 A3b: a swap of before the update that ended with a refund is over', async () => {
  const storage = memoryStorage();
  const hash = '55'.repeat(32), tB = w.clock - 3600 * 30, tA = w.clock - 3600 * 6;
  const mine = w.htlc({ chain: 'bitcoin', hash, refundTimeUnix: tB, sender: w.alice, recipient: w.mallory });
  const txid = await w.payMany('bitcoin', mine, ['170000']);
  await f.mine(1);
  const key = w.alice.keys.bitcoin;
  const refund = w.M.U.buildAndSignHtlcRefundTx({ chain: 'bitcoin', network: 'regtest', utxo: { txid, vout: 0, valueSats: 170_000n }, htlcScript: mine.redeemScript, refundTimeUnix: tB, senderSecretKey: key.secretKey, destinationAddress: key.address, feeSats: 2000n });
  await w.at(w.clock + 10);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(20);
  w.M.S.savePendingSwap({
    swapId: 'b8', role: 'responder', foreignChain: 'bitcoin', lockChain: 'bitcoin', hashLockHex: hash, senderPubkeyHex: w.alice.pub('bitcoin'), recipientPubkeyHex: w.mallory.pub('bitcoin'),
    htlcAddress: mine.address, redeemScriptHex: mine.redeemScriptHex, lockTxid: txid, lockVout: 0, amountAtoms: '170000', initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'refunded', refundTxid: refund.txid,
    counterparty: { chain: 'lotus', hashLockHex: hash, amountAtoms: '3500000', senderPubkeyHex: w.mallory.pub('lotus'), recipientPubkeyHex: w.alice.pub('lotus'), refundTimeUnix: tA },
  }, { storage });
  for (let i = 0; i < 3; i += 1) await w.check(storage);
  const notice = w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now });
  assert.equal(notice, '', 'a swap that was refunded long ago is called open for ever');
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
    f.bridges[1].control.lagBlocks = 2 * i;
    await w.check(storage);
  }
  const waiting = await w.secretInMempool('bitcoin', swap.hash);
  assert.ok(waiting && waiting.txid !== first, 'the claim waits at the lowest fee because one server stands still');
});

async function oldSwap(storage, swapId) {
  const secret = w.M.S.deriveSwapSecret(w.alice.seed, swapId);
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  const swap = { swapId, hash: secret.hashLockHex, tA, tB, chain: 'lotus', theirChain: 'bitcoin', amount: '5000000', theirAmount: '200000' };
  const own = w.htlc({ chain: 'lotus', hash: swap.hash, refundTimeUnix: tA, sender: w.alice, recipient: w.mallory });
  const sent = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: own.root }], broadcast: true });
  await w.mineLotus(6); await w.alice.wallet.sync();
  swap.lockId = `${sent.txid}:0`;
  w.M.S.savePendingSwap({
    swapId, role: 'initiator', foreignChain: 'lotus', lockChain: 'lotus', hashLockHex: swap.hash, senderPubkeyHex: w.alice.pub('lotus'), recipientPubkeyHex: w.mallory.pub('lotus'),
    lotusHtlcRoot: own.root, lockTxid: sent.txid, lockVout: 0, lockId: swap.lockId, amountAtoms: swap.amount, initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'locked',
  }, { storage });
  return swap;
}
const claim = (swap, storage) => w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, counterparty: {
  chain: 'bitcoin', hashLockHex: swap.hash, amountAtoms: swap.theirAmount, refundTimeUnix: swap.tB, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin') } }, { storage });

check('L2 A3b: a swap started before the update is not claimed after their refund time', async () => {
  const storage = memoryStorage();
  const swap = await oldSwap(storage, 'old-1');
  const lock = await w.malloryLocks(swap);
  await w.at(swap.tB + 7200);
  w.approvals.length = 0;
  await claim(swap, storage);
  const leak = await w.secretInMempool('bitcoin', swap.hash);
  if (leak) await takeBoth(swap, lock, leak.secret);
  assert.equal(leak, null, 'THEFT: the secret was shown after the other side could take its coins back');
});

check('L2 A3b: a swap started before the update is claimed when their lock is deep, and not before', async () => {
  const storage = memoryStorage();
  const swap = await oldSwap(storage, 'old-2');
  await w.malloryLocks(swap, { deep: false });
  await claim(swap, storage);
  const leak = await w.secretInMempool('bitcoin', swap.hash);
  assert.equal(leak, null, 'the secret was shown for a lock that is not in any block and can be replaced');
  await f.mine(6);
  const claimed = await claim(swap, storage);
  assert.equal(claimed.result?.broadcasted, true, `a deep lock is claimed: ${JSON.stringify(claimed.error)}`);
});
