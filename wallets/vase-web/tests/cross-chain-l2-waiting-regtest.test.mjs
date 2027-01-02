// What goes wrong while a claim, a refund or an approval waits: on another device of the user, in the next swap of the
// user, and while the user is away. On a real lotusd, bitcoind and dogecoind. It has its own world, because it empties
// the Bitcoin address of the user. A theft is only one when both sides are in blocks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin', 'dogecoin'] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const check = (name, fn) => test(name, { timeout: 200_000 }, fn);
const record = (swap, storage) => w.M.S.getSwapRecord(swap.hash, { storage });
const notice = (storage) => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });
const mined = async (txid, chain = 'bitcoin') => (await w.foreign[chain].node.rpc('getrawtransaction', [txid, true]).catch(() => ({}))).confirmations ?? 0;
const pool = (chain = 'bitcoin') => w.foreign[chain].node.rpc('getrawmempool');

/** The other device gets a copy of the swaps once, as with the QR code. */
async function pair(from, to) {
  const bundle = w.M.P.buildVaseStateBundleBytes({ checkpoint: w.checkpoint.hash, pendingSwaps: w.M.P.collectLocalWalletState(w.checkpoint.hash, from).pendingSwaps });
  await w.M.P.applyVasePairingBundleData(w.checkpoint.hash, w.alice.seed, w.M.P.parseVaseStateBundleBytes(bundle, w.checkpoint.hash), to);
}

for (const order of ['before', 'after']) {
  check(`L2 A3b: a second device raises the claim of the first one (the other side takes the XPI ${order} their own coins)`, async () => {
    const one = memoryStorage(), two = memoryStorage();
    await w.alice.wallet.sync();
    const swap = await w.aliceLocks({ storage: one });
    await pair(one, two);
    const lock = await w.malloryLocks(swap);
    const first = (await w.check(one)).claimed[0].txid; // and the first device is closed
    const { secret } = await w.secretInMempool('bitcoin', swap.hash);
    if (order === 'before') { await w.malloryTakesXpi(swap, secret); await w.mineLotus(8); }
    for (let i = 0; i < 6; i += 1) { await f.mineEmpty(2); w.clock += 1200; await w.check(two); }
    const waiting = await w.secretInMempool('bitcoin', swap.hash);
    await w.at(swap.tB + 7200, { empty: true, only: ['lotus', 'bitcoin'] });
    await w.check(two);
    const refund = w.malloryRefunds(swap, lock);
    const isTaken = await f.node.rpc('sendrawtransaction', [refund.rawTxHex]).then(() => true, () => false);
    await f.mine(6);
    if (order === 'after') { await w.malloryTakesXpi(swap, secret); await w.mineLotus(8); }
    assert.ok(!isTaken && (await mined(refund.txid)) === 0, 'THEFT: the other side has both coins in blocks, and the second device was open all the time');
    assert.notEqual(waiting.txid, first);
    assert.equal(await mined(record(swap, two).claimTxs.at(-1).txid) + await mined(waiting.txid) > 0, true);
    await w.check(two);
    assert.equal(notice(two), '', 'both coins are spent deeply, but the second device calls the swap open');
  });
}

check('L2 A3b: a second device that only ever sees the finished swap calls it over', async () => {
  const one = memoryStorage(), two = memoryStorage();
  await w.alice.wallet.sync();
  const swap = await w.aliceLocks({ storage: one });
  await pair(one, two);
  await w.malloryLocks(swap);
  await w.check(one);
  const { secret } = await w.secretInMempool('bitcoin', swap.hash);
  await f.mine(8);
  await w.malloryTakesXpi(swap, secret);
  await w.mineLotus(8);
  await w.check(two);
  await w.check(two);
  assert.equal(notice(two), '', 'both coins are spent deeply, but the second device calls the swap open');
});

check('L2 A3b: a second device raises a Dogecoin claim of the first one', async () => {
  const d = w.foreign.dogecoin;
  const one = memoryStorage(), two = memoryStorage();
  await w.alice.wallet.sync();
  const swap = await w.aliceLocks({ storage: one, theirChain: 'dogecoin', theirAmount: '90000000000' });
  await pair(one, two);
  await w.malloryLocks(swap);
  const contract = w.htlc({ chain: 'dogecoin', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  for (let i = 0; i < 60; i += 1) await w.payMany('dogecoin', contract, ['2000000']);
  await d.mine(2);
  // Dogecoin Core 1.14 cannot make a block without the claim: both servers show the last two blocks later instead.
  for (const { control } of d.bridges) control.lagBlocks = 2;
  const first = (await w.check(one)).claimed[0].txid;
  await w.check(two);
  for (const { control } of d.bridges) control.lagBlocks = 0;
  w.clock += 1200;
  const blockchair = d.bridges[1].control;
  blockchair.requests = [];
  await w.check(two);
  assert.ok(blockchair.requests.length < 40, `Blockchair shuts out who asks so much: ${blockchair.requests.length} questions in one check`);
  const waiting = await pool('dogecoin');
  assert.ok(waiting.length === 1 && waiting[0] !== first, `the claim of 900 DOGE stays at the lowest fee: ${waiting}`);
});

check('L2 A3b: a second device raises the claim of a swap answered before the update', async () => {
  const one = memoryStorage();
  const swapId = 'old-two-devices';
  const { hashLockHex: hash, preimageHex } = w.M.S.deriveSwapSecret(w.mallory.seed, swapId);
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  const mine = w.htlc({ chain: 'lotus', hash, refundTimeUnix: tB, sender: w.alice, recipient: w.mallory });
  await w.alice.wallet.sync();
  const sent = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: mine.root }], broadcast: true });
  await w.mineLotus(6);
  await w.alice.wallet.sync();
  await w.malloryLocks({ hash, tB: tA, theirChain: 'bitcoin', theirAmount: '200000' });
  // Vase until 2.8 did not write down which coin of the other side it claims.
  w.M.S.savePendingSwap({
    swapId, role: 'responder', foreignChain: 'bitcoin', lockChain: 'lotus', hashLockHex: hash, senderPubkeyHex: w.alice.pub('lotus'), recipientPubkeyHex: w.mallory.pub('lotus'),
    lotusHtlcRoot: mine.root, lockTxid: sent.txid, lockVout: 0, lockId: `${sent.txid}:0`, amountAtoms: '5000000', initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'responder_locked',
    counterparty: { chain: 'bitcoin', hashLockHex: hash, amountAtoms: '200000', senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin'), refundTimeUnix: tA },
  }, { storage: one });
  const two = memoryStorage(one.dump());
  await w.malloryTakesXpi({ hash, tA: tB, lockId: `${sent.txid}:0`, amount: '5000000' }, preimageHex);
  const first = (await w.check(one)).claimed[0].txid;
  await w.check(two);
  await f.mineEmpty(2);
  w.clock += 1200;
  await w.check(two);
  const waiting = await w.secretInMempool('bitcoin', hash);
  assert.notEqual(waiting.txid, first, 'the claim stays at the lowest fee, and the second device is open');
  await f.mine(1);
  assert.equal(await mined(waiting.txid), 1);
});

/** Nothing is left on the Bitcoin address of Alice, so the next swap is paid with what comes next. */
async function emptyBitcoinOfAlice() {
  const key = w.alice.keys.bitcoin;
  const coins = (await f.node.rpc('scantxoutset', ['start', [`addr(${key.address})`]])).unspents.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: String(Math.round(u.amount * 1e8)) }));
  if (coins.length === 0) return;
  const sum = coins.reduce((total, coin) => total + BigInt(coin.valueSats), 0n);
  const away = w.M.U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos: coins, htlcContract: w.M.U.p2pkhContractOf({ chain: 'bitcoin', network: 'regtest', address: w.mallory.keys.bitcoin.address }),
    amountSats: sum - 20_000n, senderSecretKey: key.secretKey, feeSats: 20_000n,
  });
  await f.node.rpc('sendrawtransaction', [away.rawTxHex]);
  await f.mine(1);
}

async function lockBitcoin(storage, amount, rest = {}) {
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  const { result: prepared } = await w.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, { storage });
  const lock = await w.call('lotus_htlcCreateLock', { terms: {
    swapId: prepared.swapId, chain: 'bitcoin', hashLockHex: prepared.hashLockHex, amountAtoms: amount, recipientPubkeyHex: w.mallory.pub('bitcoin'), refundTimeUnix: tA,
    responderChain: 'lotus', responderRefundTimeUnix: tB, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: w.mallory.pub('lotus'),
  } }, { storage, ...rest });
  assert.ok(lock.result?.broadcasted, JSON.stringify(lock.error));
  return { ...lock.result, hash: prepared.hashLockHex, tA, tB, chain: 'bitcoin', theirChain: 'lotus', amount, theirAmount: '5000000' };
}

check('L2 A3b: a swap paid with a claim that waits says so before the lock, and takes another coin when there is one', async () => {
  const storage = memoryStorage();
  await w.alice.wallet.sync();
  await emptyBitcoinOfAlice();
  const swap = await w.aliceLocks({ storage, theirAmount: '400000' });
  await w.malloryLocks(swap);
  const claim = (await w.check(storage)).claimed[0].txid;
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 0.003], f.wallet); // smaller, and no block has it either
  w.approvals.length = 0;
  const other = await lockBitcoin(storage, '200000');
  assert.notEqual(record(other, storage).lockInputs[0].txid, claim, 'the lock spends a payment that Vase itself may replace');
  assert.ok(!w.approvals[0].isPaidByWaitingSwap);
  const second = await lockBitcoin(storage, '250000');
  assert.equal(record(second, storage).lockInputs[0].txid, claim);
  await f.mineEmpty(2);
  w.clock += 1200;
  await w.check(storage);
  assert.equal((await pool()).includes(second.txid), false, 'the higher fee of the claim throws the lock out');
  assert.equal(w.approvals.at(-1).isPaidByWaitingSwap, true, 'the lock can never come because Vase raised a fee, and nothing said so before');
  assert.ok((await pool()).includes(other.txid));
  await f.mine(6);
  await w.check(storage);
  assert.match(notice(storage), /or Vase itself raised the fee/, 'the notice blames the sender for what Vase did');
});

check('L2 A3b: a swap paid with a refund that waits says so before the lock', async () => {
  const storage = memoryStorage();
  await emptyBitcoinOfAlice();
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 0.00401], f.wallet);
  await f.mine(1);
  const swap = await lockBitcoin(storage, '400000');
  await f.mine(6);
  await w.at(swap.tA + 7200);
  assert.equal((await w.check(storage)).refunded.length, 1);
  w.approvals.length = 0;
  await lockBitcoin(storage, '200000');
  assert.equal(w.approvals[0].isPaidByWaitingSwap, true, 'the lock can never come because Vase raised a fee, and nothing said so before');
  await f.mine(6);
  w.approvals.length = 0;
  await lockBitcoin(storage, '100000');
  assert.ok(!w.approvals[0].isPaidByWaitingSwap, 'a block has it now');
});

check('L2 A3b: an approval that was left open asks again when there is not enough time any more', async () => {
  const storage = memoryStorage();
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 1], f.wallet);
  await f.mine(1);
  const seen = [];
  const approve = async (details) => { if (seen.push(details) === 1) w.clock += 20 * 3600; return { approved: true }; };
  await lockBitcoin(storage, '150000', { approve });
  assert.deepEqual(seen.map((details) => details.isTooShort), [false, true], 'the coins are locked for a swap that cannot finish, and the approval said that there is enough time');
  seen.length = 1;
  await lockBitcoin(storage, '150000', { approve });
  assert.equal(seen.length, 2, 'a quick answer is asked once');
});

check('L2 A3b: a new swap with the id of an old one does not stop the claim of the old one', async () => {
  const storage = memoryStorage();
  await w.alice.wallet.sync();
  const swapId = 'old-same-id';
  const { hashLockHex: hash } = w.M.S.deriveSwapSecret(w.alice.seed, swapId);
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  const own = w.htlc({ chain: 'lotus', hash, refundTimeUnix: tA, sender: w.alice, recipient: w.mallory });
  const sent = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: own.root }], broadcast: true });
  await w.mineLotus(6);
  await w.alice.wallet.sync();
  w.M.S.savePendingSwap({
    swapId, role: 'initiator', foreignChain: 'lotus', lockChain: 'lotus', hashLockHex: hash, senderPubkeyHex: w.alice.pub('lotus'), recipientPubkeyHex: w.mallory.pub('lotus'),
    lotusHtlcRoot: own.root, lockTxid: sent.txid, lockVout: 0, lockId: `${sent.txid}:0`, amountAtoms: '5000000', initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'locked',
  }, { storage });
  await w.malloryLocks({ hash, tB, theirChain: 'bitcoin', theirAmount: '200000' });
  await w.aliceLocks({ storage, terms: { swapId } });
  const claim = await w.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: hash, counterparty: {
    chain: 'bitcoin', hashLockHex: hash, amountAtoms: '200000', refundTimeUnix: tB, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin') } }, { storage });
  assert.ok(claim.result?.broadcasted, `the old swap cannot be claimed any more: ${claim.error?.message}`);
  await f.mine(1);
  assert.equal(await mined(claim.result.txid), 1);
});

check('L2 A3b: a swap whose claim is deep does not ask to keep Vase open while the other side is away', async () => {
  const storage = memoryStorage();
  await w.alice.wallet.sync();
  const swap = await w.aliceLocks({ storage });
  await w.malloryLocks(swap);
  await w.check(storage);
  assert.match(notice(storage), /Keep it open/);
  await f.mine(30);
  await w.check(storage);
  assert.doesNotMatch(notice(storage), /Keep it open/, 'the user has the coins, and Vase asks to be kept open for two days');
  assert.match(notice(storage), /You have the coins/);
  assert.equal(w.M.O.swapNeedsVaseNow(w.M.S.listAllSwaps({ storage }), { now: w.now }), false);
  await w.at(swap.tA + 7200);
  const { refunded } = await w.check(storage);
  assert.equal(refunded.length, 1, 'the user gets the XPI back too');
  assert.match(notice(storage), /Keep it open/);
  await w.mineLotus(8);
  await w.check(storage);
  assert.equal(notice(storage), '');
});

check('L2 A3b: with a broken key of the other side the approval does not say that Vase claims by itself', async () => {
  const storage = memoryStorage();
  await w.alice.wallet.sync();
  w.approvals.length = 0;
  await w.aliceLocks({ storage, terms: { counterpartySenderPubkeyHex: 'zz' } });
  assert.equal(w.approvals[0].claimsByItself, false, 'Vase says that it claims by itself, and cannot');
  assert.deepEqual((await w.check(storage)).errors, []);
});
