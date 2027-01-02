// The computer sleeps, or a phone freezes the page, between the questions that Vase asks and the claim that shows the
// secret. When it wakes up hours later, the answers are old and the other side may take its coins back. On a real lotusd
// and bitcoind. A theft is only one when both sides are in blocks: `noTheft` mines it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryStorage, startSwapWorld } from './l2-regtest-harness.mjs';

const w = await startSwapWorld({ chains: ['bitcoin'], loadExtra: [['pace', '/src/server-pace.js']] });
const f = w.foreign.bitcoin;
test.after(() => w.stop());

const setBroadcast = (status) => { for (const { control } of f.bridges) control.failBroadcast = status; };
const check = (name, fn) => test(name, { timeout: 200_000 }, async () => {
  setBroadcast(null);
  await w.mineLotus(1);
  await w.alice.wallet.sync();
  await f.node.rpc('sendtoaddress', [w.alice.keys.bitcoin.address, 1], f.wallet);
  await f.mine(1);
  await fn();
});
const copyOf = (storage) => memoryStorage(storage.dump());
const wakesUpLate = (swap) => () => w.at(swap.tB + 7200);

/** How many questions Vase asks before it sends the claim. `run` gets a copy of the swap, and no claim gets out. */
async function questionsBefore(run, storage) {
  let count = 0, isSent = false;
  await run(copyOf(storage), { fetchImpl: async (url, init) => {
    if (init?.method === 'POST') { isSent = true; return new Response('busy', { status: 503 }); }
    if (!isSent) count += 1;
    return fetch(url, init);
  } });
  assert.ok(isSent, 'without a sleep the claim is sent');
  return count;
}
/** Runs it again, and the computer sleeps while the last answer before the claim is on its way. */
async function withSleep(run, storage, sleep) {
  const last = await questionsBefore(run, storage);
  let count = 0;
  return run(storage, { fetchImpl: async (url, init) => {
    const res = await fetch(url, init);
    if (init?.method === 'POST' || (count += 1) !== last) return res;
    const body = await res.arrayBuffer();
    await sleep();
    return new Response(body, { status: res.status, headers: res.headers });
  } });
}
async function noTheft(swap, lock) {
  const leak = await w.secretInMempool('bitcoin', swap.hash);
  if (!leak) return;
  await f.node.rpc('sendrawtransaction', [w.malloryRefunds(swap, lock).rawTxHex]);
  await f.mine(1);
  await w.malloryTakesXpi(swap, leak.secret);
  assert.fail('THEFT: Vase showed the secret after the other side could take its coins back, and the other side has both coins in blocks');
}

const openVase = () => (storage, rest) => w.check(storage, rest);
const theSite = (swap) => (storage, rest) => w.call('lotus_htlcClaim', { swapId: swap.swapId, chain: 'bitcoin', hashLockHex: swap.hash, counterparty: {
  chain: 'bitcoin', hashLockHex: swap.hash, amountAtoms: swap.theirAmount, refundTimeUnix: swap.tB, senderPubkeyHex: w.mallory.pub('bitcoin'), recipientPubkeyHex: w.alice.pub('bitcoin'),
} }, { storage, ...rest });

async function newSwap(storage, terms) {
  const swap = await w.aliceLocks({ storage, terms });
  return { swap, lock: await w.malloryLocks(swap) };
}
async function oldSwap(storage, swapId) {
  const secret = w.M.S.deriveSwapSecret(w.alice.seed, swapId);
  const tB = w.clock + 24 * 3600, tA = w.clock + 48 * 3600;
  const swap = { swapId, hash: secret.hashLockHex, tA, tB, chain: 'lotus', theirChain: 'bitcoin', amount: '5000000', theirAmount: '200000' };
  const own = w.htlc({ chain: 'lotus', hash: swap.hash, refundTimeUnix: tA, sender: w.alice, recipient: w.mallory });
  const sent = await w.alice.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 5_000_000n, root: own.root }], broadcast: true });
  await w.mineLotus(6);
  swap.lockId = `${sent.txid}:0`;
  w.M.S.savePendingSwap({
    swapId, role: 'initiator', foreignChain: 'lotus', lockChain: 'lotus', hashLockHex: swap.hash, senderPubkeyHex: w.alice.pub('lotus'), recipientPubkeyHex: w.mallory.pub('lotus'),
    lotusHtlcRoot: own.root, lockTxid: sent.txid, lockVout: 0, lockId: swap.lockId, amountAtoms: swap.amount, initiatorRefundUnix: tA, responderRefundUnix: tB, state: 'locked',
  }, { storage });
  return { swap, lock: await w.malloryLocks(swap) };
}
async function serversAreBusy(run, storage) {
  setBroadcast(503);
  await run(storage);
  setBroadcast(null);
}

for (const [name, start, runOf, isTriedBefore] of [
  ['the open Vase looks at a swap', newSwap, openVase, false],
  ['the site asks for the claim', newSwap, theSite, false],
  ['an old page asks for the claim, after the approval', (storage) => newSwap(storage, { counterpartySenderPubkeyHex: undefined }), theSite, false],
  ['a claim that busy servers did not take is sent again', newSwap, openVase, true],
  ['the site claims a swap of before the update', (storage) => oldSwap(storage, 'sleep-1'), theSite, false],
  ['a claim of a swap of before the update is sent again', (storage) => oldSwap(storage, 'sleep-2'), openVase, true],
]) {
  check(`L2 A3b: no secret is shown after a sleep while ${name}`, async () => {
    const storage = memoryStorage();
    const { swap, lock } = await start(storage);
    if (isTriedBefore) await serversAreBusy(theSite(swap), storage);
    await withSleep(runOf(swap), storage, wakesUpLate(swap));
    await noTheft(swap, lock);
    await w.check(storage);
    await noTheft(swap, lock);
  });
}

check('L2 A3b: no secret is shown after a sleep while the claim waits for its turn at the server', async () => {
  const storage = memoryStorage();
  const { swap, lock } = await newSwap(storage);
  // The real pace, with a server that counts the questions. The computer sleeps in the wait before the claim.
  let sleep;
  const paced = w.M.pace.createServerPace({ now: w.now, wait: async () => {} });
  const pace = async (_mode, url, init, fetchImpl, options) => {
    if (init?.method === 'POST') await (sleep ??= w.at(swap.tB + 7200));
    return paced('blockcypher', url, init, fetchImpl, options);
  };
  await w.check(storage, { pace });
  assert.ok(sleep, 'the computer slept');
  await noTheft(swap, lock);
  await w.check(storage);
  await noTheft(swap, lock);
});

check('L2 A3b: no secret is shown after a sleep when the clock of the computer is half a day slow', async () => {
  const storage = memoryStorage();
  const { swap, lock } = await newSwap(storage);
  const SLOW = 12 * 3600;
  const real = swap.tB + 7200;
  try {
    w.clock -= SLOW;
    await withSleep(openVase(), storage, async () => { await w.at(real); w.clock -= SLOW; });
    assert.equal(w.clock, real - SLOW);
    await noTheft(swap, lock);
  } finally { w.clock = real; }
});

check('L2 A3b: after a short sleep the claim is sent in the same look', async () => {
  const storage = memoryStorage();
  const { swap } = await newSwap(storage);
  const { claimed } = await withSleep(openVase(), storage, () => w.at(w.clock + 5 * 3600));
  assert.equal(claimed.length, 1, 'there is enough time, and Vase holds the claim back');
  await f.mine(1);
  assert.equal((await f.node.rpc('getrawtransaction', [claimed[0].txid, true])).confirmations, 1);
  assert.ok(w.M.S.getSwapRecord(swap.hash, { storage }).secretShownAtMs);
});

check('L2 A3b: no secret is shown after a sleep while Vase looks at a lock on Lotus', async () => {
  const storage = memoryStorage();
  const swap = await w.aliceLocks({ storage, chain: 'bitcoin', amount: '150000', theirChain: 'lotus', theirAmount: '5000000' });
  await w.malloryLocks(swap);
  const chronik = (onAnswer, onSend) => new Proxy(w.lotus.chronik, { get: (target, name) => {
    const real = target[name];
    if (typeof real !== 'function') return real;
    return async (...args) => {
      if (name === 'broadcastTx') return onSend(() => real.apply(target, args));
      const answer = await real.apply(target, args);
      await onAnswer();
      return answer;
    };
  } });
  let last = 0, isSent = false;
  await w.check(copyOf(storage), { lotusChronik: chronik(() => { if (!isSent) last += 1; }, () => { isSent = true; throw Object.assign(new Error('busy'), { status: 503 }); }) });
  assert.ok(isSent, 'without a sleep the claim is sent');
  let count = 0, shownAt = null;
  await w.check(storage, { lotusChronik: chronik(async () => { if ((count += 1) === last) await w.at(swap.tB + 7200); }, (send) => { shownAt = w.clock; return send(); }) });
  assert.ok(count >= last, 'the computer slept');
  assert.equal(shownAt, null, 'THEFT: Vase showed the secret two hours after the other side could take its XPI back');
});

check('L2 A3b: a claim of a swap of before the update that never left the computer shows no secret shortly before their refund time', async () => {
  const storage = memoryStorage();
  const { swap, lock } = await oldSwap(storage, 'sleep-3');
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try {
    await theSite(swap)(storage, { fetchImpl: async (url, init) => { if (init?.method === 'POST') throw new TypeError('Failed to fetch'); return fetch(url, init); } });
  } finally { Object.defineProperty(globalThis, 'navigator', real); }
  await w.at(swap.tB - 1800);
  await w.check(storage);
  if (await w.secretInMempool('bitcoin', swap.hash)) await w.at(swap.tB + 7200, { empty: true });
  await noTheft(swap, lock);
});

check('L2 A3b: a claim of a swap of before the update that no server took is not sent after their refund time when the site asks again', async () => {
  const storage = memoryStorage();
  const { swap, lock } = await oldSwap(storage, 'sleep-4');
  await serversAreBusy(theSite(swap), storage);
  await w.at(swap.tB + 7200);
  const { error } = await theSite(swap)(storage);
  await noTheft(swap, lock);
  assert.match(error.message, /Too close/);
});

check('L2 A3b: a claim of a swap of before the update that a server can have is sent again when the site asks an hour before their refund time', async () => {
  const storage = memoryStorage();
  const { swap } = await oldSwap(storage, 'sleep-5');
  await serversAreBusy(theSite(swap), storage);
  await w.at(swap.tB - 3600);
  const { result, error } = await theSite(swap)(storage);
  assert.ok(result?.broadcasted, error?.message);
  await f.mine(1);
});

check('L2 A3a: the site takes the coins back also when a reorg gave the lock its first id again', async () => {
  const storage = memoryStorage();
  const swap = await w.lockBitcoin(storage, '150000');
  const saved = () => w.M.S.getSwapRecord(swap.hash, { storage });
  // The same lock with the other valid S in its first signature has another id, and a miner can take it.
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const byte = (n) => n.toString(16).padStart(2, '0');
  const tx = saved().lockTxHex;
  const at = (from) => parseInt(tx.slice(from, from + 2), 16) * 2;
  const script = 8 + 2 + 72, der = script + 4; // version, count and coin; the length of the script and of its first push
  const r = tx.slice(der + 4, der + 8 + at(der + 6));
  const sAt = der + 4 + r.length;
  const pubkey = tx.slice(sAt + 4 + at(sAt + 2) + 2, script + 2 + at(script));
  const other = (N - BigInt(`0x${tx.slice(sAt + 4, sAt + 4 + at(sAt + 2))}`)).toString(16).padStart(64, '0');
  const numbers = `${r}022100${other}`; // the other S is always the high one
  const push = `30${byte(numbers.length / 2)}${numbers}01`;
  const unlock = `${byte(push.length / 2)}${push}${pubkey}`;
  const changed = `${tx.slice(0, script)}${byte(unlock.length / 2)}${unlock}${tx.slice(script + 2 + at(script))}`;
  assert.notEqual(changed, saved().lockTxHex);
  const height = await f.node.rpc('getblockcount');
  await f.node.rpc('generateblock', [f.miner, [changed]], f.wallet);
  await f.mine(1);
  await w.check(storage);
  assert.notEqual(saved().actualLockTxid, swap.txid);
  await f.node.rpc('invalidateblock', [await f.node.rpc('getblockhash', [height + 1])]);
  await f.node.rpc('generateblock', [f.miner, [saved().lockTxHex]], f.wallet);
  await f.mineEmpty(3);
  await w.check(storage);
  await w.at(swap.tA + 7200);
  const { result } = await w.call('lotus_htlcRefund', { swapId: swap.swapId, chain: 'bitcoin' }, { storage });
  assert.deepEqual([result.lockId, result.broadcasted], [`${swap.txid}:0`, true], 'the site asks for the refund of a lock that is on no chain');
  await f.mine(1);
  assert.equal((await f.node.rpc('getrawtransaction', [result.txid, true])).confirmations, 1);
});
