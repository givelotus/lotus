// Which coin is the lock of the other side, and which coins pay the next lock. Anyone can send dust or a coin of the same
// amount to the address of a lock, one public server can lie, and a claim that waits takes its coin out of every list. On
// a real lotusd, bitcoind and dogecoind. A theft is only one when both sides are in blocks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractSecretFromHex, memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin', 'dogecoin'] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const check = (name, fn) => test(name, { timeout: 200_000 }, fn);
const record = (swap, storage) => w.M.S.getSwapRecord(swap.hash, { storage });
const mined = async (txid) => (await f.node.rpc('getrawtransaction', [txid, true]).catch(() => ({}))).confirmations ?? 0;
const pool = () => f.node.rpc('getrawmempool');
const SAME = '200000';

/** Both public servers of Bitcoin refuse a list of more than 500 coins and give a history in pages, as the real ones do. */
function limitServers(t) {
  for (const { control } of f.bridges) Object.assign(control, { utxoListLimit: 500, historyPageSize: 25 });
  t.after(() => { for (const { control } of f.bridges) Object.assign(control, { utxoListLimit: Infinity, historyPageSize: Infinity }); });
}

/** The first of the two servers shows a coin of the same amount that is not there, and takes each transaction. It denies the coin `denied`. */
function lyingServer(lock, denied = null) {
  const { url: liar } = f.bridges[0];
  const fake = 'fa'.repeat(32);
  const json = (value) => new Response(JSON.stringify(value), { status: 200 });
  const status = { confirmed: true, block_height: 1 };
  return async (input, init) => {
    const url = String(input);
    const path = url.startsWith(liar) ? url.slice(liar.length) : '';
    if (path === `/address/${lock.contract.address}/utxo`) return json([{ txid: fake, vout: 0, value: Number(SAME), status }]);
    if (path === '/tx' && init?.method === 'POST') return new Response('ab'.repeat(32), { status: 200 });
    if (denied && path.startsWith(`/tx/${denied}`)) return new Response('Transaction not found', { status: 404 });
    if (path === `/tx/${fake}`) return json({ txid: fake, vin: [], vout: [{ value: Number(SAME), scriptpubkey: lock.contract.lockingScriptHex }], status });
    if (path.startsWith(`/tx/${fake}/outspend`)) return json({ spent: false });
    return fetch(input, init);
  };
}

/** The first device claimed and is closed, Mallory has the XPI, and the second device never saw the swap since it was paired. */
async function claimedByTheFirstDevice() {
  const one = memoryStorage(), two = memoryStorage();
  await w.alice.wallet.sync();
  const swap = await w.aliceLocks({ storage: one, theirAmount: SAME });
  await w.pair(one, two);
  const lock = await w.malloryLocks(swap);
  await w.check(one);
  const { secret } = await w.secretInMempool('bitcoin', swap.hash);
  await w.malloryTakesXpi(swap, secret);
  await w.mineLotus(8);
  return { swap, lock, two };
}

/** A swap from before the update that Alice answered with XPI. Mallory has them, and Vase has to claim the BTC. */
async function oldSwap(swapId, { isNamed = false } = {}) {
  const storage = memoryStorage();
  const { hashLockHex: hash, preimageHex } = w.M.S.deriveSwapSecret(w.mallory.seed, swapId);
  const tXpi = w.clock + 24 * 3600, tB = w.clock + 48 * 3600;
  const own = w.htlc({ chain: 'lotus', hash, refundTimeUnix: tXpi, sender: w.alice, recipient: w.mallory });
  await w.alice.wallet.sync();
  const { txid } = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: own.root }], broadcast: true });
  await w.mineLotus(6);
  const swap = { hash, tB, theirChain: 'bitcoin', theirAmount: SAME };
  const lock = await w.malloryLocks(swap);
  w.M.S.savePendingSwap({
    swapId, role: 'responder', foreignChain: 'bitcoin', lockChain: 'lotus', hashLockHex: hash, senderPubkeyHex: w.alice.pub('lotus'), recipientPubkeyHex: w.mallory.pub('lotus'),
    lotusHtlcRoot: own.root, lockTxid: txid, lockVout: 0, lockId: `${txid}:0`, amountAtoms: '5000000', initiatorRefundUnix: tB, responderRefundUnix: tXpi, state: 'responder_locked',
    counterparty: {
      chain: 'bitcoin', hashLockHex: hash, amountAtoms: SAME, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin'), refundTimeUnix: tB,
      ...(isNamed ? { txid: lock.txid, vout: lock.vout } : {}),
    },
  }, { storage });
  await w.malloryTakesXpi({ hash, tA: tXpi, lockId: `${txid}:0`, amount: '5000000' }, preimageHex);
  return { swap, lock, storage };
}

/** Blocks ask for more than the lowest fee, `storage` is open all the time, and after their refund time Mallory takes the BTC back. */
async function assertNoTheft(swap, lock, storage, { rest, beforeCheck, beforeRefund } = {}) {
  for (let i = 0; i < 4; i += 1) {
    await beforeCheck?.(i);
    await f.mineEmpty(2);
    w.clock += 1200;
    await w.check(storage, rest);
  }
  await w.at(swap.tB + 7200, { empty: true, only: ['lotus', 'bitcoin'] });
  await beforeRefund?.();
  await w.check(storage, rest);
  const refund = w.malloryRefunds(swap, lock);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]).catch(() => {});
  await f.mine(6);
  assert.equal(await mined(refund.txid), 0, 'THEFT: the other side has both coins in blocks, and Vase was open all the time');
}

check('L2 A3b: a second device raises the claim of a lock that 600 dust coins hide', async (t) => {
  const { swap, lock, two } = await claimedByTheFirstDevice();
  await w.payMany('bitcoin', lock.contract, Array(600).fill('600'));
  limitServers(t);
  await assertNoTheft(swap, lock, two);
});

check('L2 A3b: a coin of the same amount that never gets into a block hides no lock from the second device', async () => {
  const { swap, lock, two } = await claimedByTheFirstDevice();
  const { address, secretKey } = w.mallory.keys.bitcoin;
  const [coin] = (await f.node.rpc('scantxoutset', ['start', [`addr(${address})`]])).unspents.sort((a, b) => b.amount - a.amount);
  const value = BigInt(Math.round(coin.amount * 1e8));
  const pay = (htlcContract, amountSats, feeSats) => w.M.U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos: [{ txid: coin.txid, vout: coin.vout, valueSats: String(value) }], htlcContract, amountSats, senderSecretKey: secretKey, changeAddress: address, feeSats, sequence: 0xfffffffd,
  });
  const back = pay(w.M.U.p2pkhContractOf({ chain: 'bitcoin', network: 'regtest', address }), value - 5_000_000n, 5_000_000n);
  await assertNoTheft(swap, lock, two, {
    beforeCheck: (i) => f.node.rpc('sendrawtransaction', [pay(lock.contract, BigInt(SAME), BigInt(4000 * 4 ** i)).rawTxHex]),
    beforeRefund: () => f.node.rpc('sendrawtransaction', [back.rawTxHex, 0]),
  });
  assert.ok(await mined(back.txid), 'the other side has its own coin back');
});

check('L2 A3b: one lying server shows the second device no other lock', async () => {
  const { swap, lock, two } = await claimedByTheFirstDevice();
  await assertNoTheft(swap, lock, two, { rest: { fetchImpl: lyingServer(lock) } });
});

check('L2 A3b: a claim of a wrong coin that an earlier Vase saved does not end the search for the lock', async () => {
  const { swap, lock, two } = await claimedByTheFirstDevice();
  const wrong = { txid: 'fa'.repeat(32), vout: 0 };
  const { secret } = await w.secretInMempool('bitcoin', swap.hash);
  const claimTxs = ['300', '1000'].map((feeAtoms) => {
    const { txid, rawTxHex } = w.M.U.buildAndSignHtlcClaimTx({
      chain: 'bitcoin', network: 'regtest', utxo: { ...wrong, valueSats: BigInt(SAME) }, htlcScript: lock.contract.redeemScript, preimageHex: secret,
      recipientSecretKey: w.alice.keys.bitcoin.secretKey, destinationAddress: w.alice.keys.bitcoin.address, feeSats: BigInt(feeAtoms),
    });
    return { txid, rawTxHex, feeAtoms, lockTxid: wrong.txid };
  });
  w.M.S.mergeSwapRecords([{ ...record(swap, two), theirLockOutpoint: wrong, claimTxs, secretShownAtMs: w.now() }], { storage: two });
  assert.equal(record(swap, two).claimTxs.length, 2);
  await assertNoTheft(swap, lock, two, { rest: { fetchImpl: lyingServer(lock) } });
});

check('L2 A3b: 600 dust coins hide no lock of a swap answered before the update', async (t) => {
  const { swap, lock, storage } = await oldSwap('coins-old-dust');
  const two = memoryStorage(storage.dump());
  await w.check(storage);
  await w.payMany('bitcoin', lock.contract, Array(600).fill('600'));
  limitServers(t);
  await assertNoTheft(swap, lock, two);
});

check('L2 A3b: one lying server cannot replace the lock that a swap from before the update names', async () => {
  const { swap, lock, storage } = await oldSwap('coins-old-denied', { isNamed: true });
  const rest = { fetchImpl: lyingServer(lock, lock.txid) };
  await w.check(storage, rest);
  assert.ok((await pool()).length > 0, 'THEFT: Vase claims only the coin that the lying server made up, and never the real lock');
  await assertNoTheft(swap, lock, storage, { rest });
});

check('L2 A3b: a coin of the same amount without a block does not hide who took the lock of a swap that names no lock', async () => {
  const storage = memoryStorage();
  const swapId = 'coins-old-unnamed';
  const { hashLockHex: hash, preimageHex } = w.M.S.deriveSwapSecret(w.mallory.seed, swapId);
  const tOwn = w.clock + 24 * 3600, tB = w.clock + 48 * 3600;
  const own = w.htlc({ chain: 'bitcoin', hash, refundTimeUnix: tOwn, sender: w.alice, recipient: w.mallory });
  const txid = await w.payMany('bitcoin', own, ['300000']);
  await f.mine(6);
  const swap = { hash, tB, theirChain: 'dogecoin', theirAmount: '5000000000' };
  await w.malloryLocks(swap);
  w.M.S.savePendingSwap({
    swapId, role: 'responder', foreignChain: 'bitcoin', lockChain: 'bitcoin', hashLockHex: hash, senderPubkeyHex: w.alice.pub('bitcoin'), recipientPubkeyHex: w.mallory.pub('bitcoin'),
    htlcAddress: own.address, redeemScriptHex: own.redeemScriptHex, amountAtoms: '300000', initiatorRefundUnix: tB, responderRefundUnix: tOwn, state: 'responder_locked',
    counterparty: { chain: 'dogecoin', hashLockHex: hash, amountAtoms: swap.theirAmount, senderPubkeyHex: w.mallory.pub('dogecoin'), recipientPubkeyHex: w.alice.pub('dogecoin'), refundTimeUnix: tB },
  }, { storage });
  const { vout } = await f.node.rpc('getrawtransaction', [txid, true]);
  const taken = w.M.U.buildAndSignHtlcClaimTx({
    chain: 'bitcoin', network: 'regtest', utxo: { txid, vout: vout.find((out) => out.scriptPubKey.hex === own.lockingScriptHex).n, valueSats: 300_000n }, htlcScript: own.redeemScript, preimageHex,
    recipientSecretKey: w.mallory.keys.bitcoin.secretKey, destinationAddress: w.mallory.keys.bitcoin.address, feeSats: 20_000n,
  });
  await f.node.rpc('sendrawtransaction', [taken.rawTxHex]);
  await f.mine(1);
  await w.payMany('bitcoin', own, ['300000']);
  assert.equal((await w.check(storage)).claimed.length, 1, 'the other side has the BTC and the secret is in a block, but Vase looks at a coin that is not the lock and does not claim the DOGE');
  await f.mine(1);
  await w.foreign.dogecoin.mine(1);
});

check('L2 A3b: a second device finds a Dogecoin lock with 60 payments of dust in its block', async () => {
  const d = w.foreign.dogecoin;
  const one = memoryStorage(), two = memoryStorage();
  await w.alice.wallet.sync();
  const swap = await w.aliceLocks({ storage: one, theirChain: 'dogecoin', theirAmount: '90000000000' });
  await w.pair(one, two);
  const contract = w.htlc({ chain: 'dogecoin', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  const lockTxid = await w.payMany('dogecoin', contract, [swap.theirAmount]);
  for (let i = 0; i < 60; i += 1) await w.payMany('dogecoin', contract, ['2000000']);
  await d.mine(40);
  const first = (await w.check(one)).claimed[0].txid;
  assert.deepEqual((await w.check(two)).claimed.map(({ txid }) => txid), [first], 'the second device never finds the claim of 900 DOGE, raises no fee and says nothing');
  assert.equal(record(swap, two).theirLockOutpoint.txid, lockTxid);
  await d.mine(1);
});

check('L2 A3b: a coin of the same amount without a block hides no XPI lock from the second device', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await w.lockBitcoin(one, SAME);
  await f.mine(6);
  await w.pair(one, two);
  const lock = await w.malloryLocks(swap);
  await w.check(one);
  const { claimTxs: [{ rawTxHex }] } = record(swap, one);
  const own = w.htlc({ chain: 'bitcoin', hash: swap.hash, refundTimeUnix: swap.tA, sender: w.alice, recipient: w.mallory });
  const taken = w.M.U.buildAndSignHtlcClaimTx({
    chain: 'bitcoin', network: 'regtest', utxo: { txid: swap.txid, vout: Number(swap.lockId.split(':')[1]), valueSats: BigInt(SAME) }, htlcScript: own.redeemScript,
    preimageHex: extractSecretFromHex(rawTxHex, swap.hash), recipientSecretKey: w.mallory.keys.bitcoin.secretKey, destinationAddress: w.mallory.keys.bitcoin.address, feeSats: 20_000n,
  });
  await f.node.rpc('sendrawtransaction', [taken.rawTxHex]);
  await f.mine(1);
  await w.mallory.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: BigInt(swap.theirAmount), root: lock.contract.root }], broadcast: true });
  await w.check(two);
  assert.equal(record(swap, two).theirLockOutpoint?.txid, lock.txid, 'the second device claims a coin that the other side can still take back, and not the lock');
  await w.mineLotus(8);
});

check('L2 A3b: a lock that Vase may throw out with the lock before it is approved with that warning', async () => {
  const storage = memoryStorage();
  await w.alice.wallet.sync();
  await w.emptyBitcoinOfAlice();
  const swap = await w.aliceLocks({ storage, theirAmount: '900000' });
  await w.malloryLocks(swap);
  await w.check(storage);
  const second = await w.lockBitcoin(storage, SAME);
  const third = await w.lockBitcoin(storage, SAME);
  assert.equal(record(third, storage).lockInputs[0].txid, second.txid);
  await f.mineEmpty(2);
  w.clock += 1200;
  await w.check(storage);
  assert.equal((await pool()).includes(third.txid), false, 'the higher fee of the claim throws both locks out');
  assert.equal(w.approvals.at(-1).isPaidByWaitingSwap, true, 'Vase said that the third swap is locked and threw it out itself, and nothing said so before');
  // Once a block has the claim nothing is thrown out any more, and the warning is gone.
  await f.mine(1);
  const fourth = await w.lockBitcoin(storage, SAME);
  await w.lockBitcoin(storage, SAME);
  assert.ok((await pool()).includes(fourth.txid) && !w.approvals.at(-1).isPaidByWaitingSwap);
  await f.mine(6);
});

check('L2 A3b: two locks that are approved at the same moment do not spend the same coin', async () => {
  const storage = memoryStorage();
  await f.mine(1); // also what an earlier test left waiting
  await w.emptyBitcoinOfAlice();
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 0.02], f.wallet);
  await f.mine(1);
  let open;
  const both = new Promise((done) => { open = done; });
  let asked = 0;
  const approve = async () => { if ((asked += 1) === 2) open(); await both; return { approved: true }; };
  // The servers take a moment for each transaction, so the second lock is made while the first one is on its way.
  const createClient = (options) => {
    const client = w.M.U.createForeignChainClient(options);
    return { ...client, broadcastTx: (...args) => new Promise((done) => setTimeout(done, 400)).then(() => client.broadcastTx(...args)) };
  };
  const locks = await Promise.allSettled([w.lockBitcoin(storage, '300000', { approve, createClient }), w.lockBitcoin(storage, '300000', { approve, createClient })]);
  assert.deepEqual(locks.map(({ reason }) => reason?.message), [undefined, undefined], 'the user approved both, and the second one spends the coin of the first');
  await f.mine(1);
  for (const { value } of locks) assert.equal(await mined(value.txid), 1);
});
