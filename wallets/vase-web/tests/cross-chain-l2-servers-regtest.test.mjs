// Bitcoin Cash and Dogecoin with servers that list coins and history in pages and that answer a limited number of
// questions, as the public ones do: a lock behind dust (A3a) and a swap that takes hours (A3b), on real nodes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractSecretFromHex, memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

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

test('L2 A3a: a Dogecoin lock at output 31 of its transaction is claimed, and the swap ends', { timeout: 250_000 }, async () => {
  const f = w.foreign.dogecoin;
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirChain: 'dogecoin', theirAmount: SET.dogecoin.amount });
  const contract = w.htlc({ chain: 'dogecoin', hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  const txid = await w.payMany('dogecoin', contract, [...Array(31).fill(SET.dogecoin.dust), SET.dogecoin.amount, ...Array(5).fill(SET.dogecoin.dust)]);
  await f.mine(40);
  const { n } = (await f.node.rpc('getrawtransaction', [txid, true])).vout.find((out) => out.value === 5);
  assert.ok(n >= 20);
  const ask = (method) => w.call(method, { swapId: swap.swapId, chain: 'dogecoin', hashLockHex: swap.hash, lockId: `${txid}:${n}` }, { storage });
  const claim = await ask('lotus_htlcClaim');
  const { claimed } = await w.check(storage);
  assert.equal(claimed.length, 1);
  await f.mine(60);
  const raw = (await f.node.rpc('getrawtransaction', [claimed[0].txid, true])).hex;
  await w.malloryTakesXpi(swap, extractSecretFromHex(raw, swap.hash));
  await w.mineLotus(8);
  await w.check(storage);
  assert.ok(w.M.S.getSwapRecord(swap.hash, { storage }).settledAtMs, 'both locks are spent deeply, but Vase asks for ever to be kept open');
  assert.ok((await ask('lotus_htlcGetStatus')).result.confirmations >= 60, 'the site is never told that the claim is in a block');
  assert.ok(claim.result?.broadcasted, `the site cannot claim: ${claim.error?.message}`);
});

test('L2 A3a: a Dogecoin lock paid with output 31 of a payout is found', { timeout: 250_000 }, async () => {
  const f = w.foreign.dogecoin;
  const storage = memoryStorage();
  const { address } = w.alice.keys.dogecoin;
  const lockingScriptHex = (await f.node.rpc('validateaddress', [address])).scriptPubKey;
  const payout = await w.payMany('dogecoin', { lockingScriptHex }, [...Array(31).fill('100000000'), '90000000000']);
  await f.mine(6);
  const swap = await w.aliceLocks({ storage, chain: 'dogecoin', amount: '60000000000', theirChain: 'lotus', theirAmount: '5000000' });
  const [coin] = w.M.S.getSwapRecord(swap.hash, { storage }).lockInputs;
  assert.ok(coin.txid === payout && coin.vout >= 20);
  assert.deepEqual((await w.check(storage)).errors, [], 'Vase cannot see what became of the coin that pays its lock');
});

test('L2 A3b: a Bitcoin Cash lock with a token is claimed, also when no server showed the token at first', { timeout: 250_000 }, async () => {
  const f = w.foreign.bitcoincash;
  const chain = 'bitcoincash';
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, theirChain: chain, theirAmount: SET.bitcoincash.amount });
  const contract = w.htlc({ chain, hash: swap.hash, refundTimeUnix: swap.tB, sender: w.mallory, recipient: w.alice });
  const { secretKey: senderSecretKey, address } = w.mallory.keys[chain];
  const pay = async (coin, htlcContract, amountSats) => {
    const tx = w.M.U.buildAndSignHtlcLockTx({ chain, network: 'regtest', utxos: [coin], htlcContract, amountSats, senderSecretKey, changeAddress: address, feeSats: 2000n });
    await f.node.rpc('sendrawtransaction', [tx.rawTxHex]);
    return tx.txid;
  };
  const deposit = await f.node.rpc('sendtoaddress', [address, 0.5], f.wallet);
  const { n } = (await f.node.rpc('getrawtransaction', [deposit, true])).vout.find((out) => out.value === 0.5);
  const coin = await pay({ txid: deposit, vout: n, valueSats: 50_000_000n }, w.M.U.p2pkhContractOf({ chain, network: 'regtest', address }), 1_000_000n);
  const category = coin.match(/../g).reverse().join(''); // output 0 of a transaction can make a token: 100 units of it
  const lockingScript = Uint8Array.from(Buffer.from(`ef${category}1064${contract.lockingScriptHex}`, 'hex'));
  await pay({ txid: coin, vout: 0, valueSats: 1_000_000n }, { ...contract, lockingScript }, BigInt(swap.theirAmount));
  await f.mine(10);

  const second = memoryStorage(storage.dump()); // another device of Alice, which has no secret
  second.removeItem('vase.crossChainActiveSecrets.v1');
  for (const b of f.bridges) b.control.failBroadcast = 503;
  await w.check(storage);
  for (const b of f.bridges) b.control.failBroadcast = null;
  const [signed] = w.M.S.getSwapRecord(swap.hash, { storage }).claimTxs;
  await w.malloryTakesXpi(swap, extractSecretFromHex(signed.rawTxHex, swap.hash)); // from a server that got the claim
  const busy = async (url, init) => (/\/raw/.test(String(url)) ? new Response('busy', { status: 503 }) : fetch(url, init));
  await w.check(second, { fetchImpl: busy });
  const { claimed } = await w.check(second);
  assert.equal(claimed.length, 1, 'the XPI are gone, and the claim of the other coins is wrong for ever');
  await f.mine(1);
  assert.equal((await f.node.rpc('getrawtransaction', [claimed[0].txid, true])).confirmations, 1);
});
