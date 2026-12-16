// Sealed-bid second-price auction (commit-reveal) and a commit-reveal coin flip.
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';
import { stateHash, vmNumber } from '../../dist/vm.js';
import { MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex, unhex, record, saveResults, heightLock } from './lib.mjs';

const cat = (...xs) => new Uint8Array(xs.flatMap((x) => [...x]));
const [alice, b0, b1, b2] = ['alice', 'b0', 'b1', 'b2'].map((s) => TestWallet.fromSeed(s));
const zero = new Uint8Array(32);
const D = 100_000n;
{
  const chain = new MockChain({ height: 300 });
  for (const w of [alice, b0, b1, b2]) chain.fund(w, 10_000_000n);
  const art = compile('sealed.lotus', 'SealedBid', { seller: alice.payoutRoot, r0: b0.payoutRoot, r1: b1.payoutRoot, r2: b2.payoutRoot,
    k0: b0.publicKeyHex, k1: b1.publicKeyHex, k2: b2.publicKeyHex, deposit: D, reveal_end: 400n, zero: hex(zero) });
  const root = unhex(art.policy.root);
  const bids = [60_000n, 90_000n, 75_000n];
  const salts = [1, 2, 3].map((i) => sha256(Uint8Array.of(i)));
  const cs = bids.map((b, i) => sha256(cat(vmNumber(b), salts[i])));
  const st = (c, hi, second, winner) => ({ flags: 4, value: 3n * D, stateRoot: hex(stateHash([...c, vmNumber(hi), vmNumber(second), vmNumber(winner)])), branches: [art.policy.root], paths: [[0]] });
  let coin = fundContract(chain, alice, contractOutput(art, 3n * D));
  const start = chain.call({ artifact: art, method: 'start', utxo: coin, payer: alice, outputs: [st(cs, 0n, 0n, -1n)],
    args: { c0: cs[0], c1: cs[1], c2: cs[2], s0: b0.signDigest(blake3(cat(root, cs[0]))), s1: b1.signDigest(blake3(cat(root, cs[1]))), s2: b2.signDigest(blake3(cat(root, cs[2]))) } });
  coin = start.createdUtxos?.[0];
  let cur = { c: [...cs], hi: 0n, second: 0n, winner: -1n };
  const reveal = (i, bid, salt) => {
    let { hi, second, winner } = cur;
    if (bid > hi) { second = hi; hi = bid; winner = BigInt(i); } else if (bid > second) second = bid;
    const c = cur.c.map((x, k) => (k === i ? zero : x));
    const r = chain.call({ artifact: art, method: 'reveal', utxo: coin, payer: alice, outputs: [st(c, hi, second, winner)],
      args: { c0: cur.c[0], c1: cur.c[1], c2: cur.c[2], hi: cur.hi, second: cur.second, winner: cur.winner, i: BigInt(i), bid, salt } });
    if (r.ok) { coin = r.createdUtxos[0]; cur = { c, hi, second, winner }; }
    return r;
  };
  const lie = reveal(1, 99_000n, salts[1]); // wrong bid for the commitment
  const r = [reveal(0, bids[0], salts[0]), reveal(1, bids[1], salts[1]), reveal(2, bids[2], salts[2])];
  chain.height = 400;
  const settle = chain.call({ artifact: art, method: 'settle', utxo: coin, payer: alice, lock: heightLock(400),
    args: { c0: zero, c1: zero, c2: zero, hi: cur.hi, second: cur.second, winner: cur.winner },
    outputs: [alice.output(cur.second), b0.output(D), b1.output(D - cur.second), b2.output(D)] });
  record({ name: 'Sealed-bid second-price auction (commit-reveal, 3 bidders)', pass: start.ok && r.every((x) => x.ok) && settle.ok, reject: !lie.ok,
    budget: budget(art, 2, 4), passCu: r[1].ok ? r[1].totalCostCu : undefined,
    note: [start, ...r, settle].find((x) => !x.ok)?.reason ?? `winner b1 pays ${cur.second}; reveal static cu inflated by ENFORCEOUTPUT size-pass rule` });
}
{
  const [pa, pb] = [TestWallet.fromSeed('pa'), TestWallet.fromSeed('pb')];
  const chain = new MockChain({ height: 300 });
  chain.fund(pa, 10_000_000n); chain.fund(pb, 10_000_000n);
  const a = sha256(Uint8Array.of(11)), b = sha256(Uint8Array.of(22));
  const art = compile('sealed.lotus', 'CoinFlip', { pa: pa.publicKeyHex, pb: pb.publicKeyHex, ha: hex(sha256(a)), hb: hex(sha256(b)), ra: pa.payoutRoot, rb: pb.payoutRoot });
  const coin = fundContract(chain, pa, contractOutput(art, 200_000n));
  const aWins = (sha256(cat(a, b))[0] & 1) === 1;
  const snap = chain.snapshot();
  const win = (w) => chain.call({ artifact: art, method: 'reveal', utxo: coin, payer: pa, args: { a, b }, outputs: [w.output(195_000n)] });
  const ok = win(aWins ? pa : pb);
  chain.restore(snap);
  const wrong = win(aWins ? pb : pa);
  record({ name: 'Coin flip / lottery (player commit-reveal randomness)', pass: ok.ok, reject: !wrong.ok, budget: budget(art), passCu: ok.ok ? ok.totalCostCu : undefined,
    note: ok.ok ? 'no block hash or beacon is readable; randomness only from participants' : ok.reason });
}
saveResults('results-sealed.json');
