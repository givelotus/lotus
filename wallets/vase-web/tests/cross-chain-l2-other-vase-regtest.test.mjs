// The Vase that is open is not the one that the swap needs: another wallet or network is open, its browser is full, or it
// is an older copy of the profile that claimed. On a real lotusd and bitcoind. A theft only counts when it is mined.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld, withOtherSignature } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin'] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const HOUR = 3600;
const check = (name, fn) => test(name, { timeout: 200_000 }, async () => {
  for (const { control } of f.bridges) Object.assign(control, { utxoListLimit: Infinity, historyPageSize: Infinity });
  await w.mineLotus(1);
  await w.alice.wallet.sync();
  await w.mallory.wallet.sync();
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 1], f.wallet);
  await f.mine(1);
  await fn();
});
const mined = async (txid) => (await f.node.rpc('getrawtransaction', [txid, true])).confirmations ?? 0;
const utc = (unix) => `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const isFull = (storage) => ({ ...storage, setItem: () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } });
const anotherWallet = { seed: Uint8Array.from({ length: 32 }, (_, i) => i + 55), getWallet: async () => w.mallory.wallet };
/** What an open Vase shows after a look at the swaps: the same as `showSwaps` in OpenSwaps.vue. */
async function look(storage, rest) {
  const { errors, ...result } = await w.check(storage, rest);
  const open = errors.filter((e) => e.action === 'open');
  const swaps = w.M.S.listAllSwaps({ storage }).filter((s) => !open.some((e) => e.swapId === s.swapId));
  return { ...result, errors, toOpen: open.map((e) => e.message).join(' '), notice: w.M.O.openSwapNotice(swaps, { now: w.now, storage }) };
}

check('L2 A3b: a new swap in another wallet says until when that wallet has to be open', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  await w.malloryLocks(swap);
  const { toOpen } = await look(storage, anotherWallet);
  assert.ok(toOpen.includes(`before ${utc(swap.tB - 6 * HOUR)}. After that you get your own coins back instead of the swap.`), `no time in: ${toOpen}`);
  assert.equal((await look(storage)).claimed.length, 1);
  const shown = await look(storage, anotherWallet);
  assert.ok(shown.toOpen.includes(`before ${utc(swap.tB)}. After that the other side can take back its coins.`), `the secret is out, and no time in: ${shown.toOpen}`);
});

check('L2 A3b: a new swap on another network says which network to open', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  await w.malloryLocks(swap);
  const { toOpen, notice } = await look(storage, { network: 'testnet', endpoints: { bitcoin: { testnet: w.endpoints.bitcoin.regtest } } });
  assert.match(toOpen, /on the regtest network/, `the coins are on another network, and Vase says: ${notice}`);
  assert.equal(notice, '');
});

check('L2 A3b: when the other side takes their lock back deeply, Vase stops saying keep it open and tells the user to open after refund time', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage });
  const lock = await w.malloryLocks(swap);
  const { claimed } = await w.check(storage);
  assert.equal(claimed.length, 1);
  await w.at(swap.tB + 600, { empty: true });
  await f.node.rpc('generateblock', [f.miner, [w.malloryRefunds(swap, lock).rawTxHex]], f.wallet);
  await f.mine(8);
  await look(storage);
  const { notice } = await look(storage);
  assert.doesNotMatch(notice, /Keep it open/, `their lock was refunded deeply, and Vase still says: ${notice}`);
  assert.match(notice, /Open Vase after/, `our own lock still waits for refund, got: ${notice}`);
});

/** The first Vase claimed at the lowest fee and is gone. This one has to raise the fee, or Mallory takes both coins. */
async function raisesTheClaim(swap, lock, firstTxid, storage) {
  for (let i = 0; i < 4; i += 1) {
    await f.mineEmpty(2);
    w.clock += 1200;
    await w.check(storage);
  }
  const { txid, secret } = await w.secretInMempool('bitcoin', swap.hash);
  if (txid !== firstTxid) {
    await f.mine(1);
    assert.equal(await mined(txid), 1);
    return;
  }
  await w.at(swap.tB + 7200, { empty: true });
  await w.check(storage);
  const refund = w.malloryRefunds(swap, lock);
  await f.node.rpc('sendrawtransaction', [refund.rawTxHex]);
  await f.mine(1);
  assert.equal(await mined(refund.txid), 1);
  await w.malloryTakesXpi(swap, secret);
  assert.fail('THEFT: this Vase was open all the time and never raised the fee of the claim, and the other side has both coins in blocks');
}

check('L2 A3b: a second device with a full browser raises the fee of a claim that shows the secret', async () => {
  const one = memoryStorage(), two = memoryStorage();
  const swap = await w.aliceLocks({ storage: one });
  await w.pair(one, two);
  const lock = await w.malloryLocks(swap);
  const { claimed } = await w.check(one);
  await raisesTheClaim(swap, lock, claimed[0].txid, isFull(two));
});

check('L2 A3b: an older copy of the browser profile raises the fee of the claim that the newer one sent', async () => {
  const one = memoryStorage();
  const swap = await w.aliceLocks({ storage: one });
  const copy = memoryStorage(one.dump());
  const lock = await w.malloryLocks(swap);
  const { claimed } = await w.check(one);
  await raisesTheClaim(swap, lock, claimed[0].txid, copy);
});

check('L2 A3a: an older copy finds the claim among 120 dust coins when no server lists them', async () => {
  const one = memoryStorage();
  const swap = await w.aliceLocks({ storage: one });
  const copy = memoryStorage(one.dump());
  const contract = w.htlc({ chain: 'bitcoin', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  await w.payMany('bitcoin', contract, Array(60).fill('700'));
  await f.mine(1);
  const lock = await w.malloryLocks(swap);
  await w.payMany('bitcoin', contract, Array(60).fill('700'));
  await f.mine(1);
  for (const { control } of f.bridges) Object.assign(control, { utxoListLimit: 50, historyPageSize: 25 });
  const { claimed } = await w.check(one);
  assert.equal(claimed.length, 1);
  await raisesTheClaim(swap, lock, claimed[0].txid, copy);
});

check('L2 A3a: a full browser does not hold back the refund of a lock whose id a miner changed', async () => {
  const storage = memoryStorage();
  const swap = await w.lockBitcoin(storage, '150000');
  const { lockTxHex } = w.M.S.getSwapRecord(swap.hash, { storage });
  await f.node.rpc('generateblock', [f.miner, [withOtherSignature(lockTxHex)]], f.wallet);
  await w.at(swap.tA + 7200);
  const { refunded, errors } = await w.check(isFull(storage));
  assert.equal(refunded.length, 1, `the coins of the user stay locked: ${errors[0]?.message}`);
  await f.mine(1);
  assert.equal(await mined(refunded[0].txid), 1);
});
