// eCash has three public servers, and Vase acts on what two of them say. Here one of the three is a real node of its own
// that stands still, while the two others, before another real bitcoin-abc, go on, or it tells a wrong time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CoreProto } from '@givelotus/chronik-client';
import { extractSecretFromHex, memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['ecash'] });
const x = w.foreign.ecash;
test.after(() => w.stop());

const check = (name, fn) => test(name, { timeout: 200_000 }, async () => { await x.feed(); await fn(); });
const mined = async (txid) => (await x.node.rpc('getrawtransaction', [txid, true])).confirmations ?? 0;
const notice = (storage) => w.M.O.openSwapNotice(w.M.S.listAllSwaps({ storage }), { now: w.now, storage });

check('L2 A3a: one eCash server that stands still does not keep the coins of the user locked', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'ecash', amount: '500000', theirChain: 'lotus', theirAmount: '5000000' });
  await x.feed();
  await w.at(swap.tA + 7200, { blocks: 20 });
  const { refunded, errors } = await w.check(storage);
  assert.equal(refunded.length, 1, `two of three servers agree, but the refund is not sent: ${errors[0]?.message}`);
  await x.mine(1);
  assert.equal(await mined(refunded[0].txid), 1);
});

check('L2 A3a: their eCash lock counts as deep as two servers say', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirChain: 'ecash', theirAmount: '500000' });
  await w.malloryLocks(swap, { deep: false });
  await x.mine(2);
  await x.feed();
  await x.mine(2);
  assert.equal((await w.check(storage)).claimed.length, 0, 'the lock is 4 deep: too early');
  await x.mine(10);
  const { claimed } = await w.check(storage);
  assert.equal(claimed.length, 1, 'two servers say 14 deep, and Vase waits for the one that stands still at 2');
  await x.mine(1);
  assert.equal(await mined(claimed[0].txid), 1);
});

check('L2 A3b: one eCash server that stands still does not keep a finished swap open', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirChain: 'ecash', theirAmount: '500000' });
  await w.malloryLocks(swap);
  await x.feed();
  const { txid } = (await w.check(storage)).claimed[0];
  assert.ok((await x.third.rpc('getrawmempool')).includes(txid), 'the claim waits on the third server for ever');
  await x.mine(30);
  const { hex } = await x.node.rpc('getrawtransaction', [txid, true]);
  await w.malloryTakesXpi(swap, extractSecretFromHex(hex, swap.hash));
  await w.mineLotus(8);
  await w.check(storage);
  const { result } = await w.call('lotus_htlcGetStatus', { swapId: swap.swapId, chain: 'ecash', hashLockHex: swap.hash }, { storage });
  assert.equal(result.confirmations, 30, 'the site is told that no block has the claim');
  assert.equal(notice(storage), '', 'both locks are spent deeply, but Vase asks to be kept open');
});

check('L2 A3a: an eCash lock whose only coin is gone is not called an open swap for ever', async () => {
  const storage = memoryStorage();
  const { address } = w.alice.keys.ecash;
  const payment = await x.node.rpc('getrawtransaction', [await x.node.rpc('sendtoaddress', [address, 900000], x.wallet), true]);
  const tA = w.clock + 48 * 3600;
  const { result: prepared } = await w.call('lotus_htlcPrepareSecret', { chain: 'ecash' }, { storage });
  const have = (await x.node.rpc('scantxoutset', ['start', [`addr(${address})`]])).unspents;
  // Her older coins leave first, so that the lock can only spend the payment that no block has.
  if (have.length > 0) {
    const key = w.alice.keys.ecash;
    const utxos = have.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: String(Math.round(u.amount * 100)) }));
    const sum = utxos.reduce((total, coin) => total + BigInt(coin.valueSats), 0n);
    const away = w.M.U.buildAndSignHtlcLockTx({ chain: 'ecash', network: 'regtest', utxos, htlcContract: w.M.U.p2pkhContractOf({ chain: 'ecash', network: 'regtest', address: w.mallory.keys.ecash.address }), amountSats: sum - 5000n, senderSecretKey: key.secretKey, feeSats: 5000n });
    await x.mineOnly([away.rawTxHex]);
  }
  // Only the two servers that know the payment are asked here; the third one never heard of it.
  const lock = await w.call('lotus_htlcCreateLock', { terms: {
    swapId: prepared.swapId, chain: 'ecash', hashLockHex: prepared.hashLockHex, amountAtoms: '60000000', recipientPubkeyHex: w.mallory.pub('ecash'), refundTimeUnix: tA,
    responderChain: 'lotus', responderRefundTimeUnix: w.clock + 24 * 3600, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: w.mallory.pub('lotus'),
  } }, { storage });
  assert.ok(lock.result?.broadcasted, JSON.stringify(lock.error));
  const other = await x.node.rpc('createrawtransaction', [payment.vin.map(({ txid, vout }) => ({ txid, vout })), { [x.miner]: 900000 }]);
  const { hex } = await x.node.rpc('signrawtransactionwithwallet', [other], x.wallet);
  await x.mineOnly([hex]);
  await x.mine(6);
  await w.check(storage);
  assert.match(notice(storage), /Nothing of yours is locked/);
  await w.at(tA + 7200);
  const { errors } = await w.check(storage);
  assert.deepEqual(errors, [], 'nothing of the user is locked, but Vase reports an error at every check');
  assert.equal(notice(storage), '');
});

check('L2 A3a: one eCash server with a wrong clock does not stop the claim that two others allow', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirChain: 'ecash', theirAmount: '20000000' });
  await w.malloryLocks(swap);
  await x.feed();
  const isBlock = (url) => String(url).startsWith(w.endpoints.ecash.regtest[2]) && /\/block\/\d+$/.test(String(url));
  let lies = 0;
  const fetchImpl = async (url, init) => {
    const res = await fetch(url, init);
    if (!isBlock(url)) return res;
    const block = CoreProto.Block.decode(new Uint8Array(await res.arrayBuffer()));
    block.blockInfo.timestamp = BigInt(w.clock + 5 * 86400);
    lies += 1;
    return new Response(CoreProto.Block.encode(block).finish(), { status: 200 });
  };
  const { claimed } = await w.check(storage, { fetchImpl });
  assert.ok(lies > 0, 'the server was asked for the time');
  assert.equal(claimed.length, 1, 'two of three servers agree, and the claim is not sent');
  await x.mine(1);
  assert.equal(await mined(claimed[0].txid), 1);
});
