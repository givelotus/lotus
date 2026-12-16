// Payment channels (revocable output, eltoo with emulated APO), oracle
// settlement and staleness, lending liquidation, perpetual covenant with
// governance upgrade, fee sponsorship.
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';
import { stateHash, vmNumber } from '../../dist/vm.js';
import {
  MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex,
  passReject, record, saveResults, spendInput, submitIntent, heightLock,
} from './lib.mjs';

const alice = TestWallet.fromSeed('alice');
const bob = TestWallet.fromSeed('bob');
const carol = TestWallet.fromSeed('carol');
const oracle = TestWallet.fromSeed('oracle');
const stateOut = (a, value, items) => ({ flags: 4, value, stateRoot: hex(stateHash(items)), branches: [a.policy.root], paths: [[0]] });
const cat = (...xs) => { const n = xs.reduce((a, x) => a + x.length, 0); const o = new Uint8Array(n); let p = 0; for (const x of xs) { o.set(x, p); p += x.length; } return o; };
const unhex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));

// ---------------------------------------------------------------- to_local
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n); chain.fund(bob, 10_000_000n);
  const secret = new Uint8Array(32).fill(9);
  const tl = compile('channels.lotus', 'ToLocal', { local: alice.publicKeyHex, remote: bob.publicKeyHex, revocation_hash: hex(sha256(secret)) });
  const coin = fundContract(chain, alice, contractOutput(tl, 1_000_000n));
  const snap = chain.snapshot();
  const revoke = (s) => chain.call({ artifact: tl, method: 'revoke', utxo: coin, args: { secret: s, sig: null }, outputs: [bob.output(900_000n)], payer: bob, signers: { sig: bob } });
  const r = passReject('to_local', () => revoke(secret), () => { chain.restore(snap); return chain.call({ artifact: tl, method: 'delayed', utxo: coin, args: { sig: null }, outputs: [alice.output(900_000n)], payer: alice, sequence: 10 }); });
  record({ name: 'Channel to_local (CSV delay + revocation secret)', pass: r.passOk, reject: r.rejectOk, budget: budget(tl), passCu: r.passRes?.totalCostCu, note: r.err || r.rejectReason.slice(0, 60) });
}

// ---------------------------------------------------------------- eltoo
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n);
  const el = compile('channels.lotus', 'Eltoo', { a: alice.publicKeyHex, b: bob.publicKeyHex });
  const root = unhex(el.policy.root);
  const settleHash = (av, bv) => blake3(cat(vmNumber(av), alice.payoutRootBytes, vmNumber(bv), bob.payoutRootBytes));
  const msg = (n, sh) => blake3(cat(chain.chainIdBytes, root, vmNumber(n), sh));
  const sigs = (n, sh) => ({ sig_a: alice.signDigest(msg(n, sh)), sig_b: bob.signDigest(msg(n, sh)) });
  const V = 2_000_000n;
  let coin = fundContract(chain, alice, contractOutput(el, V));
  const sh0 = settleHash(1_000_000n, 1_000_000n);
  const open = chain.call({ artifact: el, method: 'open', utxo: coin, args: { settle_hash: sh0, ...sigs(0n, sh0) }, outputs: [stateOut(el, V, [vmNumber(0n), sh0])], payer: alice });
  const s0 = open.createdUtxos?.[0];
  const upd = (from, n, sh, nn, nsh) => chain.call({ artifact: el, method: 'update', utxo: from,
    args: { n, settle_hash: sh, new_n: nn, new_settle_hash: nsh, ...sigs(nn, nsh) }, outputs: [stateOut(el, V, [vmNumber(nn), nsh])], payer: alice });
  const sh2 = settleHash(800_000n, 1_200_000n);
  const sh5 = settleHash(500_000n, 1_500_000n);
  const snap0 = chain.snapshot();
  const u2 = upd(s0, 0n, sh0, 2n, sh2);            // an old state is published
  const u5 = upd(u2.createdUtxos[0], 2n, sh2, 5n, sh5); // latest state overrides it
  const s5 = u5.createdUtxos?.[0];
  const back = upd(s5, 5n, sh5, 2n, sh2);          // cannot go back
  chain.restore(snap0);
  const direct = upd(s0, 0n, sh0, 5n, sh5);        // the same n=5 signatures rebind to the n=0 coin
  chain.advanceBlocks(144);
  const settle = chain.call({ artifact: el, method: 'settle', utxo: direct.createdUtxos?.[0], sequence: 144,
    args: { n: 5n, settle_hash: sh5, a_value: 500_000n, a_root: alice.payoutRootBytes, b_value: 1_500_000n, b_root: bob.payoutRootBytes },
    outputs: [alice.output(500_000n), bob.output(1_500_000n)], payer: alice });
  record({ name: 'eltoo channel (APO emulated with CHECKDATASIG + state)', pass: open.ok && u2.ok && u5.ok && direct.ok && settle.ok,
    reject: !back.ok, budget: budget(el), passCu: u5.ok ? u5.totalCostCu : undefined,
    note: [open, u2, u5, direct, settle].find((x) => !x.ok)?.reason ?? 'n=5 update rebinds to n=0 and n=2 coins; n=2 over n=5 rejected' });
}

// ---------------------------------------------------------------- oracle bet
const priceMsg = (p, t) => sha256(cat(vmNumber(p), vmNumber(t)));
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n);
  const ob = compile('oracle.lotus', 'OracleBet', { oracle: oracle.publicKeyHex, strike: 100n, maturity: 1_700_000_000n, alice: alice.payoutRoot, bob: bob.payoutRoot });
  const coin = fundContract(chain, alice, contractOutput(ob, 1_000_000n));
  const snap = chain.snapshot();
  const settle = (to) => chain.call({ artifact: ob, method: 'settle', utxo: coin,
    args: { price: 120n, ts: 1_700_000_100n, sig: oracle.signDigest(priceMsg(120n, 1_700_000_100n)) }, outputs: [to.output(995_000n)], payer: alice });
  const r = passReject('oracle bet', () => settle(alice), () => { chain.restore(snap); return settle(bob); });
  record({ name: 'Oracle-settled binary option (CHECKDATASIG price)', pass: r.passOk, reject: r.rejectOk, budget: budget(ob), passCu: r.passRes?.totalCostCu, note: r.err || r.rejectReason.slice(0, 60) });
}

// ---------------------------------------------------------------- loan
{
  const chain = new MockChain({ height: 100, medianTimePast: 1_700_100_000 });
  chain.fund(carol, 10_000_000n); chain.fund(alice, 10_000_000n);
  const loan = compile('oracle.lotus', 'Loan', { oracle: oracle.publicKeyHex, debt: 1_000_000n, lender: carol.payoutRoot, borrower_key: alice.publicKeyHex, max_age: 600n });
  const coin = fundContract(chain, alice, contractOutput(loan, 1_000_000n));
  const snap = chain.snapshot();
  const liq = (price, ts, lockTime) => chain.call({ artifact: loan, method: 'liquidate', utxo: coin,
    args: { price, ts, sig: oracle.signDigest(priceMsg(price, ts)), lock_time: lockTime }, outputs: [carol.output(995_000n)], payer: carol, lock: (BigInt(lockTime) << 8n) | 2n });
  const fresh = liq(1_000_000n, 1_700_099_900n, 1_700_100_000n);
  chain.restore(snap);
  const healthy = liq(2_000_000n, 1_700_099_900n, 1_700_100_000n);
  chain.restore(snap);
  // The current price is healthy, but an old signed price (one day old) with
  // an old time lock is still accepted: staleness has no upper bound.
  const stale = liq(1_000_000n, 1_700_000_000n, 1_700_000_100n);
  record({ name: 'Lending liquidation (oracle price)', pass: fresh.ok, reject: !healthy.ok, budget: budget(loan), passCu: fresh.ok ? fresh.totalCostCu : undefined,
    staleReplayAccepted: stale.ok, note: fresh.ok ? `GAP: day-old signed price with day-old lock accepted=${stale.ok}` : fresh.reason });
}

// ---------------------------------------------------------------- perpetual + upgrade
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n);
  const pp = compile('governance.lotus', 'Perpetual', { g1: alice.publicKeyHex, g2: bob.publicKeyHex, g3: carol.publicKeyHex });
  const coin = fundContract(chain, alice, contractOutput(pp, 1_000_000n));
  const snap = chain.snapshot();
  const dep = chain.call({ artifact: pp, method: 'deposit', utxo: coin, args: {}, outputs: [contractOutput(pp, 1_500_000n)], payer: alice });
  chain.restore(snap);
  const steal = chain.call({ artifact: pp, method: 'deposit', utxo: coin, args: {}, outputs: [alice.output(1_500_000n)], payer: alice });
  chain.restore(snap);
  const newCode = carol.payoutRoot;
  const up = chain.call({ artifact: pp, method: 'upgrade', utxo: coin, args: { bitfield: new Uint8Array([0b011]), s1: null, s2: null, new_root: carol.payoutRootBytes },
    outputs: [{ flags: 0, value: 1_000_000n, branches: [newCode], paths: [[0]] }], payer: alice, signers: { s1: alice, s2: bob } });
  record({ name: 'Perpetual covenant + code upgrade by 2-of-3 vote', pass: dep.ok && up.ok, reject: !steal.ok, budget: budget(pp), passCu: up.ok ? up.totalCostCu : undefined,
    note: [dep, up].find((x) => !x.ok)?.reason ?? 'forever-carry works while touched; expired coins are anyone-can-spend (monetary.md coin expiry)' });
}

// ---------------------------------------------------------------- fee sponsorship
{
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n); chain.fund(carol, 10_000_000n);
  const sp = compile('governance.lotus', 'Sponsored', { owner: alice.publicKeyHex, payee: bob.payoutRoot });
  const coin = fundContract(chain, alice, contractOutput(sp, 1_000_000n));
  const snap = chain.snapshot();
  // Carol (the sponsor) adds an input and change; Alice signs mode 01.
  const sponsored = submitIntent(chain, carol, [spendInput(coin, sp, 'pay', { owner_sig: 'OWN_INPUT_ALL_OUTPUTS' })], [bob.output(1_000_000n)], { signers: { owner_sig: alice }, artifacts: [sp] });
  chain.restore(snap);
  const short = submitIntent(chain, carol, [spendInput(coin, sp, 'pay', { owner_sig: 'OWN_INPUT_ALL_OUTPUTS' })], [bob.output(990_000n)], { signers: { owner_sig: alice }, artifacts: [sp] });
  record({ name: 'Fee sponsorship (covenant pins value; sponsor pays fee)', pass: sponsored.ok, reject: !short.ok, budget: budget(sp), passCu: sponsored.ok ? sponsored.totalCostCu : undefined, note: sponsored.ok ? 'mode 01 + exact-value covenant unaffected' : sponsored.reason });
}

saveResults('results-channels.json');
