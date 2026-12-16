// HTLC, vault with clawback, rotating multisig with period limits, Dutch and
// English auctions.
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';
import { stateHash, vmNumber } from '../../dist/vm.js';
import {
  MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex, unhex,
  passReject, record, submitIntent, spendInput, heightLock,
} from './lib.mjs';

const alice = TestWallet.fromSeed('alice');
const bob = TestWallet.fromSeed('bob');
const carol = TestWallet.fromSeed('carol');
const stateOut = (artifactOrRoot, value, items) => ({
  flags: 4,
  value,
  stateRoot: hex(stateHash(items)),
  branches: [typeof artifactOrRoot === 'string' ? artifactOrRoot : artifactOrRoot.policy.root],
  paths: [[0]],
});

// ---------------------------------------------------------------- HTLC
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n);
  chain.fund(bob, 10_000_000n);
  const preimage = new Uint8Array(32).fill(7);
  const htlc = compile('htlc.lotus', 'Htlc', {
    receiver: bob.publicKeyHex, sender: alice.publicKeyHex,
    hashlock: hex(sha256(preimage)), refund_height: 150n,
  });
  const coin = fundContract(chain, alice, contractOutput(htlc, 1_000_000n));
  const snap = chain.snapshot();
  const claim = (pre) => chain.call({
    artifact: htlc, method: 'claim', utxo: coin, args: { preimage: pre, sig: null },
    outputs: [bob.output(900_000n)], payer: bob, signers: { sig: bob },
  });
  const r = passReject('HTLC claim (sha256 preimage)', () => claim(preimage), () => { chain.restore(snap); return claim(new Uint8Array(32)); });
  chain.restore(snap);
  const refund = (h) => chain.call({
    artifact: htlc, method: 'refund', utxo: coin, args: { sig: null },
    outputs: [alice.output(900_000n)], payer: alice, signers: { sig: alice }, lock: heightLock(h),
  });
  chain.height = 160;
  const early = refund(149); // lock below refund_height: script rejects
  chain.height = 150;
  const late = refund(150);
  record({ name: 'HTLC', pass: r.passOk && late.ok, reject: r.rejectOk && !early.ok,
    budget: budget(htlc), passCu: r.passRes?.totalCostCu, note: r.err || early.reason?.slice(0, 80) });
}

// ---------------------------------------------------------------- Vault
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n);
  const pending = compile('vault.lotus', 'Pending', { recovery: bob.publicKeyHex });
  const vault = compile('vault.lotus', 'Vault', { hot: alice.publicKeyHex, recovery: bob.publicKeyHex, pending: pending.policy.root });
  const coin = fundContract(chain, alice, contractOutput(vault, 2_000_000n));
  const dest = carol.payoutRootBytes;
  const unvaultOut = stateOut(pending, 2_000_000n, [dest, vmNumber(2_000_000n)]);
  const unv = chain.call({ artifact: vault, method: 'unvault', utxo: coin, args: { sig: null, dest },
    outputs: [unvaultOut], payer: alice, signers: { sig: alice } });
  const pcoin = unv.ok ? unv.createdUtxos[0] : null;
  const snap = chain.snapshot();
  const complete = (seq) => chain.call({ artifact: pending, method: 'complete', utxo: pcoin,
    args: { dest, amount: 2_000_000n }, outputs: [carol.output(2_000_000n)], payer: alice, sequence: seq });
  const tooSoon = complete(10);
  chain.advanceBlocks(144);
  const done = complete(144);
  chain.restore(snap);
  const claw = chain.call({ artifact: pending, method: 'clawback', utxo: pcoin,
    args: { sig: null, dest, amount: 2_000_000n }, outputs: [bob.output(1_900_000n)], payer: alice, signers: { sig: bob } });
  record({ name: 'Vault: delayed withdrawal + clawback', pass: unv.ok && done.ok && claw.ok, reject: !tooSoon.ok,
    budget: [...budget(vault), ...budget(pending)], passCu: unv.ok ? unv.totalCostCu : undefined,
    note: !unv.ok ? unv.reason : !done.ok ? done.reason : !claw.ok ? claw.reason : `early complete rejected: ${tooSoon.reason.slice(0, 60)}` });
}

// ---------------------------------------------------------------- Multisig
{
  const chain = new MockChain({ height: 1000 });
  chain.fund(alice, 10_000_000n);
  const keys = [alice, bob, carol];
  const keysHash = blake3(new Uint8Array([...alice.publicKey, ...bob.publicKey, ...carol.publicKey]));
  const ms = compile('multisig-limits.lotus', 'RotatingMultisig', { period_len: 144n, limit: 500_000n, initial_keys: hex(keysHash) });
  let coin = fundContract(chain, alice, contractOutput(ms, 3_000_000n));
  const init = chain.call({ artifact: ms, method: 'init', utxo: coin, args: {},
    outputs: [stateOut(ms, 3_000_000n, [keysHash, vmNumber(0n), vmNumber(0n)])], payer: alice });
  coin = init.createdUtxos?.[0];
  const spend = (amount, now, spentBefore, period) => {
    const cur = BigInt(now) / 144n;
    const used = (cur > period ? 0n : spentBefore) + amount;
    return chain.call({ artifact: ms, method: 'spend', utxo: coin,
      args: { bitfield: new Uint8Array([0b101]), s1: null, s2: null, k1: alice.publicKey, k2: bob.publicKey, k3: carol.publicKey,
        period, spent: spentBefore, now: BigInt(now), amount, keys: keysHash },
      outputs: [carol.output(amount), stateOut(ms, 3_000_000n - amount, [keysHash, vmNumber(cur), vmNumber(used)])],
      payer: alice, signers: { s1: alice, s2: carol }, lock: heightLock(now) });
  };
  const snap = chain.snapshot();
  const ok = spend(400_000n, 1000, 0n, 0n);
  chain.restore(snap);
  const over = spend(600_000n, 1000, 0n, 0n);
  record({ name: 'Multisig 2-of-3 with rotation + per-period limit', pass: init.ok && ok.ok, reject: !over.ok,
    budget: budget(ms), passCu: ok.ok ? ok.totalCostCu : undefined,
    note: !init.ok ? init.reason : !ok.ok ? ok.reason : `over-limit rejected: ${over.reason.slice(0, 60)}` });
}

// ---------------------------------------------------------------- Dutch auction
{
  const chain = new MockChain({ height: 200 });
  chain.fund(alice, 10_000_000n);
  chain.fund(bob, 10_000_000n);
  const da = compile('auctions.lotus', 'DutchAuction', { seller: alice.payoutRoot, start_height: 100n,
    start_price: 1_000_000n, floor_price: 100_000n, decay_per_block: 5_000n });
  const coin = fundContract(chain, alice, contractOutput(da, 50_000n));
  const snap = chain.snapshot();
  // at height 200 price = 1_000_000 - 100*5000 = 500_000
  const buy = (paid, h) => chain.call({ artifact: da, method: 'buy', utxo: coin, args: { height: BigInt(h), buyer: bob.payoutRootBytes },
    outputs: [alice.output(paid), bob.output(50_000n)], payer: bob, lock: heightLock(h) });
  const ok = buy(500_000n, 200);
  chain.restore(snap);
  const cheap = buy(400_000n, 200);
  record({ name: 'Dutch auction (price from tx lock height)', pass: ok.ok, reject: !cheap.ok, budget: budget(da),
    passCu: ok.ok ? ok.totalCostCu : undefined, note: ok.ok ? `underpay rejected: ${cheap.reason.slice(0, 60)}` : ok.reason });
}

// ---------------------------------------------------------------- English auction
{
  const chain = new MockChain({ height: 200 });
  chain.fund(alice, 10_000_000n);
  chain.fund(bob, 10_000_000n);
  chain.fund(carol, 10_000_000n);
  const ea = compile('auctions.lotus', 'EnglishAuction', { seller: alice.payoutRoot, min_increment: 10_000n });
  let coin = fundContract(chain, alice, contractOutput(ea, 10_000n));
  const open = chain.call({ artifact: ea, method: 'open', utxo: coin, args: {},
    outputs: [stateOut(ea, 10_000n, [vmNumber(0n), alice.payoutRootBytes])], payer: alice });
  coin = open.createdUtxos?.[0];
  const bid = (who, oldBid, oldBidder, nb) => chain.call({ artifact: ea, method: 'bid', utxo: coin,
    args: { old_bid: oldBid, old_bidder: oldBidder.payoutRootBytes, new_bid: nb, new_bidder: who.payoutRootBytes },
    outputs: [stateOut(ea, nb, [vmNumber(nb), who.payoutRootBytes]), oldBidder.output(oldBid === 0n ? 10_000n : oldBid)], payer: who });
  const b1 = bid(bob, 0n, alice, 100_000n);
  coin = b1.createdUtxos?.[0];
  const low = bid(carol, 100_000n, bob, 105_000n);
  const b2 = bid(carol, 100_000n, bob, 120_000n);
  coin = b2.createdUtxos?.[0];
  const settle = (seq) => chain.call({ artifact: ea, method: 'settle', utxo: coin, args: { old_bid: 120_000n, old_bidder: carol.payoutRootBytes },
    outputs: [alice.output(120_000n)], payer: alice, sequence: seq });
  const early = settle(5);
  chain.advanceBlocks(30);
  const fin = settle(30);
  record({ name: 'English auction (closes 30 blocks after last bid)', pass: open.ok && b1.ok && b2.ok && fin.ok, reject: !low.ok && !early.ok,
    budget: budget(ea), passCu: b2.ok ? b2.totalCostCu : undefined,
    note: [open, b1, b2, fin].find((x) => !x.ok)?.reason ?? `low bid rejected; early settle rejected` });
}

export {};

import { saveResults } from "./lib.mjs";
saveResults("results-basic.json");
