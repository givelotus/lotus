// Bitcoin Cash and Dogecoin with servers that list coins and history in pages and that answer a limited number of
// questions, as the public ones do: a lock behind dust (A3a) and a swap that takes hours (A3b), on real nodes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoincash', 'dogecoin'], loadExtra: [['pace', '/src/server-pace.js']] });
test.after(() => w.stop());
const SET = { bitcoincash: { amount: '200000', dust: '600' }, dogecoin: { amount: '500000000', dust: '1000000' } };

for (const chain of ['bitcoincash', 'dogecoin']) {
  for (const [name, before, after, perTx] of [['150 dust coins before', 150, 0, 50], ['600 dust coins after', 0, 600, 50], ['150 dust transactions after', 0, 150, 1]]) {
    test(`L2 A3a: ${chain} finds the lock with ${name} it`, { timeout: 250_000 }, async () => {
      const f = w.foreign[chain];
      const storage = memoryStorage();
      const swap = await w.aliceLocks({ storage, theirChain: chain, theirAmount: SET[chain].amount });
      const contract = w.htlc({ chain, hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
      const dust = async (count) => {
        for (let i = 0; i < count; i += perTx) {
          await w.payMany(chain, contract, Array(perTx).fill(SET[chain].dust));
          if (i % 20 === 19) await f.mine(1);
        }
        await f.mine(1);
      };
      await dust(before);
      await w.malloryLocks(swap);
      await dust(after);
      const { claimed } = await w.check(storage);
      assert.equal(claimed.length, 1, 'the lock is hidden behind dust');
    });
  }
}

for (const chain of ['bitcoincash', 'dogecoin']) {
  test(`L2 A3a: ${chain} finds the lock behind 300 dust transactions within the free limits of its servers`, { timeout: 250_000 }, async () => {
    const f = w.foreign[chain];
    const storage = memoryStorage();
    const pace = w.M.pace.createServerPace?.({ now: w.now, wait: async () => {} });
    const swap = await w.aliceLocks({ storage, theirChain: chain, theirAmount: SET[chain].amount });
    const { contract } = await w.malloryLocks(swap);
    for (let i = 0; i < 300; i += 1) { await w.payMany(chain, contract, [SET[chain].dust]); if (i % 20 === 19) await f.mine(1); }
    let claimedAt = null;
    for (let minute = 0; minute < 60 && claimedAt === null; minute += 1) {
      for (const { control } of f.bridges) control.coinPageSize = 100;
      f.bridges[1].control.requestsLeft = 30; // Blockchair: 30 a minute
      if (f.servers[0] === 'blockcypher' && minute === 0) f.bridges[0].control.requestsLeft = 100; // 100 an hour
      w.clock += 60;
      if ((await w.check(storage, { pace })).claimed.length > 0) claimedAt = minute;
    }
    for (const { control } of f.bridges) Object.assign(control, { requestsLeft: Infinity, coinPageSize: Infinity });
    assert.ok(claimedAt !== null && claimedAt <= 5, `the lock is hidden behind dust: claimed at minute ${claimedAt}`);
  });
}

test('L2 A3b: three hours of a Dogecoin swap fit into what its public servers answer for free', { timeout: 250_000 }, async () => {
  const f = w.foreign.dogecoin;
  const storage = memoryStorage();
  const pace = w.M.pace.createServerPace?.({ now: w.now, wait: async () => {} });
  const swap = await w.aliceLocks({ storage, theirChain: 'dogecoin', theirAmount: SET.dogecoin.amount });
  let claimedAt = null;
  const errors = [];
  for (let minute = 0; minute < 180; minute += 1) {
    if (minute % 60 === 0) for (const { control } of f.bridges) control.requestsLeft = 100; // BlockCypher: 100 an hour
    if (minute === 70) await w.malloryLocks(swap);
    w.clock += 60;
    const result = await w.check(storage, { pace });
    errors.push(...result.errors.map((err) => `minute ${minute}: ${err.message}`));
    if (result.claimed.length > 0) claimedAt ??= minute;
  }
  for (const { control } of f.bridges) control.requestsLeft = Infinity;
  assert.deepEqual(errors, [], 'a server stopped answering');
  assert.ok(claimedAt !== null && claimedAt <= 100, `their lock came at minute 70 and was claimed at ${claimedAt}`);
});

// The last one: it moves the clock by a year.
test('L2 A3b: a swap that never got a lock is forgotten after a year, whatever its servers say to an unknown transaction', { timeout: 200_000 }, async () => {
  const day = 86400, start = w.clock, swaps = [];
  for (const chain of ['bitcoincash', 'dogecoin']) {
    const storage = memoryStorage();
    const { result } = await w.call('lotus_htlcPrepareSecret', { chain }, { storage });
    for (const { control } of w.foreign[chain].bridges) control.failBroadcast = 400;
    await w.call('lotus_htlcCreateLock', { terms: { swapId: result.swapId, chain, hashLockHex: result.hashLockHex, amountAtoms: SET[chain].amount, recipientPubkeyHex: w.mallory.pub(chain), refundTimeUnix: start + 2 * day, responderChain: 'lotus', responderRefundTimeUnix: start + day, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: w.mallory.pub('lotus') } }, { storage });
    for (const { control } of w.foreign[chain].bridges) control.failBroadcast = null;
    assert.ok(w.M.S.getSwapRecord(result.hashLockHex, { storage }).lockTxHex, 'Vase signed a lock and kept it');
    swaps.push({ chain, storage, hash: result.hashLockHex });
  }
  await w.at(start + 366 * day, { only: ['bitcoincash', 'dogecoin'] });
  for (const { chain, storage, hash } of swaps) {
    await w.check(storage);
    assert.ok(w.M.S.getSwapRecord(hash, { storage }).settledAtMs, `Vase asks the servers of ${chain} about a lock that was never sent for ever`);
  }
});
