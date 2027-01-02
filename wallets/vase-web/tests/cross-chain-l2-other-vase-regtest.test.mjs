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

/** Before the update the user answered a swap: 170,000 sats for 3,500,000 atoms of Mallory. */
async function answeredSwap(storage, swapId) {
  const { preimageHex, hashLockHex: hash } = w.M.S.deriveSwapSecret(w.mallory.seed, swapId);
  const tB = w.clock + 24 * HOUR, tA = w.clock + 48 * HOUR;
  const mine = w.htlc({ chain: 'bitcoin', hash, refundTimeUnix: tB, sender: w.alice, recipient: w.mallory });
  const theirs = w.htlc({ chain: 'lotus', hash, refundTimeUnix: tA, sender: w.mallory, recipient: w.alice });
  const txid = await w.payMany('bitcoin', mine, ['170000']);
  await f.mine(6);
  const sent = await w.mallory.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 3_500_000n, root: theirs.root }], broadcast: true });
  await w.mineLotus(6);
  w.M.S.savePendingSwap({
    swapId, role: 'responder', foreignChain: 'bitcoin', lockChain: 'bitcoin', hashLockHex: hash, senderPubkeyHex: w.alice.pub('bitcoin'), recipientPubkeyHex: w.mallory.pub('bitcoin'),
    htlcAddress: mine.address, redeemScriptHex: mine.redeemScriptHex, lockTxid: txid, lockVout: 0, amountAtoms: '170000', initiatorRefundUnix: tA, responderRefundUnix: tB,
    state: 'responder_locked', walletName: 'Savings', network: 'regtest',
    counterparty: { chain: 'lotus', hashLockHex: hash, amountAtoms: '3500000', senderPubkeyHex: w.mallory.pub('lotus'), recipientPubkeyHex: w.alice.pub('lotus'), refundTimeUnix: tA, txid: sent.txid, vout: 0 },
  }, { storage });
  return {
    tA, hash, theirRoot: theirs.root,
    async malloryClaims() {
      const { secretKey, address } = w.mallory.keys.bitcoin;
      const claim = w.M.U.buildAndSignHtlcClaimTx({
        chain: 'bitcoin', network: 'regtest', utxo: { txid, vout: 0, valueSats: 170_000n }, htlcScript: mine.redeemScript, preimageHex, recipientSecretKey: secretKey, destinationAddress: address, feeSats: 2000n,
      });
      await f.node.rpc('sendrawtransaction', [claim.rawTxHex]);
      await f.mine(6);
    },
    async malloryTakesHerXpiBack() {
      const status = await w.lotus.chronik.status();
      const tx = w.M.U.buildAndSignLotusHtlcSpendTx({
        artifact: theirs.artifact, coin: { flags: 0, value: 3_500_000n, branches: [theirs.root], paths: [[0]] }, prevTxid: sent.txid, prevIndex: 0, methodName: 'refund', refundTimeUnix: tA,
        secretKey: w.mallory.keys.lotus.secretKey, destinationRoot: theirs.root, chainId: status.binding.chainId, exactFeeAtoms: 400_000n,
        feeParameters: { relayAtomsPerKcu: 1n, floorAtomsPerKcu: 1n, dustLimitAtoms: BigInt(status.dustLimitAtoms) },
      });
      await w.lotus.chronik.broadcastTx(Buffer.from(tx.rawTxHex, 'hex'));
      await w.mineLotus(1);
    },
  };
}

/** Before the update the user started a swap: 5,000,000 atoms for 200,000 sats of Mallory. */
async function startedSwap(storage, swapId) {
  const { preimageHex, hashLockHex: hash } = w.M.S.deriveSwapSecret(w.alice.seed, swapId);
  const tB = w.clock + 24 * HOUR, tA = w.clock + 48 * HOUR;
  const own = w.htlc({ chain: 'lotus', hash, refundTimeUnix: tA, sender: w.alice, recipient: w.mallory });
  const { txid } = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: own.root }], broadcast: true });
  await w.mineLotus(6);
  w.M.S.savePendingSwap({
    swapId, role: 'initiator', foreignChain: 'lotus', lockChain: 'lotus', initiatorChain: 'lotus', responderChain: 'bitcoin', hashLockHex: hash, senderPubkeyHex: w.alice.pub('lotus'),
    recipientPubkeyHex: w.mallory.pub('lotus'), lotusHtlcRoot: own.root, lockTxid: txid, lockVout: 0, lockId: `${txid}:0`, amountAtoms: '5000000', initiatorRefundUnix: tA, responderRefundUnix: tB,
    state: 'initiator_locked', walletName: 'Savings', network: 'regtest',
  }, { storage });
  return { swapId, hash, tA, tB, lockId: `${txid}:0`, amount: '5000000', theirChain: 'bitcoin', theirAmount: '200000', preimageHex };
}

check('L2 A3b: a swap answered before the update says which wallet to open and until when, and there the claim goes out', async () => {
  const storage = memoryStorage();
  const swap = await answeredSwap(storage, 'answered-other-wallet');
  await swap.malloryClaims();
  const before = storage.dump();
  const other = await look(storage, anotherWallet);
  assert.match(other.toOpen, /in your wallet "Savings"/, `the keys are in the wallet Savings, and Vase says: ${other.notice}`);
  assert.ok(other.toOpen.includes(`before ${utc(swap.tA)}. After that the other side can take back its coins.`), other.toOpen);
  assert.equal(other.notice, '');
  assert.deepEqual(storage.dump(), before, 'a wallet that cannot finish the swap leaves its record alone');
  const own = await look(storage);
  assert.equal(own.toOpen, '');
  assert.equal(own.claimed.length, 1);
  await w.mineLotus(1);
  assert.ok(own.claimed[0].txid && (await w.M.U.watchLotusHtlcSpend({ chronik: w.lotus.chronik, root: swap.theirRoot, expectedHashLockHex: swap.hash, expectedAmountAtoms: '3500000' })).confirmed, 'the claim is in a block');
});

check('L2 A3b: a swap from before the update says which network to open', async () => {
  const storage = memoryStorage();
  await (await answeredSwap(storage, 'answered-other-network')).malloryClaims();
  const { toOpen, notice } = await look(storage, { network: 'testnet', endpoints: { bitcoin: { testnet: w.endpoints.bitcoin.regtest } } });
  assert.match(toOpen, /on the regtest network/, `the coins are on another network, and Vase says: ${notice}`);
  assert.equal(notice, '');
});

check('L2 A3b: a swap started before the update whose refund is due says which wallet to open, and one that is over says nothing', async () => {
  const storage = memoryStorage();
  const swap = await startedSwap(storage, 'started-other-wallet');
  await w.at(swap.tA + 600);
  const other = await look(storage, anotherWallet);
  assert.match(other.toOpen, /in your wallet "Savings"/, `only the wallet Savings can take the coins back, and Vase says: ${other.notice}`);
  assert.equal(other.notice, '');
  const { refunded } = await look(storage);
  assert.equal(refunded.length, 1);
  await w.mineLotus(1);
  await look(storage);
  assert.equal(w.M.S.getSwapRecord(swap.swapId, { storage }).state, 'refunded');
  const over = await look(storage, anotherWallet);
  assert.equal(over.toOpen + over.notice, '', 'the user has the coins back, and another wallet still asks for something');
});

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

check('L2 A3b: the other side took the coins of a swap started before the update, and the user is sent to the site to claim', async () => {
  const storage = memoryStorage();
  const swap = await startedSwap(storage, 'started-taken');
  await w.malloryLocks(swap);
  await w.malloryTakesXpi(swap, swap.preimageHex);
  await look(storage);
  await w.mineLotus(10);
  await look(storage);
  const { notice } = await look(storage);
  assert.match(notice, /The other side has taken your coins in a swap/, `200,000 sats of the user wait for a claim, and Vase says: "${notice}"`);
  assert.ok(notice.includes(`Claim them on the site of the swap, before `), notice);
  assert.doesNotMatch(notice, /finishing it automatically/);

  const { result, error } = await w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, counterparty: {
    chain: 'bitcoin', hashLockHex: swap.hash, amountAtoms: '200000', refundTimeUnix: swap.tB, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin'),
  } }, { storage });
  assert.ok(result?.txid, JSON.stringify(error));
  await f.mine(7);
  assert.equal(await mined(result.txid), 7);
  await look(storage);
  assert.equal((await look(storage)).notice, '', 'the user has the other coins, and the notice stays');
});

check('L2 A3b: when the other side has both coins, Vase does not say that it finishes the swap', async () => {
  const storage = memoryStorage();
  const swap = await answeredSwap(storage, 'answered-lost');
  await swap.malloryClaims();
  await w.at(swap.tA + 600);
  await swap.malloryTakesHerXpiBack();
  await look(storage);
  assert.doesNotMatch((await look(storage)).notice, /finishing it automatically/, 'nothing is left to claim, and Vase says that it finishes the swap');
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
