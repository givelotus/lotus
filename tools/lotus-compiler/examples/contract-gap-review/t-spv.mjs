// Bitcoin SPV bounty: real mainnet headers (blocks 1 and 2 on the genesis
// checkpoint), then a synthetic regtest-difficulty block with a 4-leaf
// Merkle proof (MERKLEROOT_INDEXED selector 3 = Bitcoin's double SHA-256).
import { sha256 } from '@noble/hashes/sha256';
import { MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex, record, saveResults } from './lib.mjs';

const H = (b) => sha256(sha256(b));
const u = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const cat = (...xs) => new Uint8Array(xs.flatMap((x) => [...x]));
const genesis = u('0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c');
const b1 = u('010000006fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000982051fd1e4ba744bbbe680e1fee14677ba1a3c3540bf7b1cdb606e857233e0e61bc6649ffff001d01e36299');
const b2 = u('010000004860eb18bf1b1620e37e9490fc8a427514416fd75159ab86688e9a8300000000d5fdcc541e25de1c7a5addedf24858b8bb665c9f36ef744ee42c316022c90f9bb0bc6649ffff001d08d2bd61');
if (hex(b1.slice(4, 36)) !== hex(H(genesis)) || hex(b2.slice(4, 36)) !== hex(H(b1))) throw new Error('header data wrong');

const alice = TestWallet.fromSeed('alice');
const bob = TestWallet.fromSeed('bob');
const zeros = '00'.repeat(64);

function scenario(name, checkpoint, txid, h1, h2, index, proof, tamper) {
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n); chain.fund(bob, 10_000_000n);
  const art = compile('btc-spv.lotus', 'SpvBounty', { checkpoint: hex(checkpoint), txid: hex(txid), zeros });
  const coin = fundContract(chain, alice, contractOutput(art, 1_000_000n));
  const snap = chain.snapshot();
  const claim = (hh1) => chain.call({ artifact: art, method: 'claim', utxo: coin,
    args: { h1: hh1, h2, index, proof, payee: bob.payoutRootBytes }, outputs: [bob.output(990_000n)], payer: bob });
  const ok = claim(h1);
  chain.restore(snap);
  const bad = claim(tamper(h1));
  return { ok, bad, art };
}

// 1. real headers: block 1 has one transaction, so its txid is the Merkle root
const t1 = scenario('real', H(genesis), b1.slice(36, 68), b1, b2, new Uint8Array(4), new Uint8Array(0),
  (h) => h.map((x, i) => (i === 76 ? x ^ 1 : x))); // change the nonce: PoW fails
record({ name: 'Bitcoin SPV: mainnet headers 1-2 on genesis checkpoint', pass: t1.ok.ok, reject: !t1.bad.ok,
  budget: budget(t1.art, 1, 1), passCu: t1.ok.ok ? t1.ok.totalCostCu : undefined, note: t1.ok.ok ? `nonce change rejected: ${t1.bad.reason.slice(0, 50)}` : t1.ok.reason });

// 2. synthetic block, 4 transactions, proof for index 2
const leaves = [1, 2, 3, 4].map((i) => H(new Uint8Array([i])));
const n01 = H(cat(leaves[0], leaves[1])), n23 = H(cat(leaves[2], leaves[3]));
const root = H(cat(n01, n23));
const bits = u('ffff7f20'); // 0x207fffff
const grind = (prev, mr) => { for (let n = 0; ; n++) { const h = cat(u('01000000'), prev, mr, u('29ab5f49'), bits, Uint8Array.of(n & 255, n >> 8, 0, 0));
  const hv = BigInt('0x' + hex(H(h).slice().reverse())); if (hv <= 0x7fffffn << 232n) return h; } };
const checkpoint = H(new Uint8Array([9]));
const s1 = grind(checkpoint, root);
const s2 = grind(H(s1), H(new Uint8Array([8])));
const proof = cat(leaves[3], n01); // index 2 = 0b10: sibling leaf 3 (right), then n01 (left)
const t2 = scenario('synthetic', checkpoint, leaves[2], s1, s2, Uint8Array.of(2, 0, 0, 0), proof,
  (h) => grind(checkpoint, H(cat(n01, H(cat(leaves[2], leaves[2])))))); // a header committing to another tree
record({ name: 'Bitcoin SPV: 4-tx Merkle proof (HASH256 indexed tree)', pass: t2.ok.ok, reject: !t2.bad.ok,
  budget: budget(t2.art, 1, 1), passCu: t2.ok.ok ? t2.ok.totalCostCu : undefined, note: t2.ok.ok ? `wrong tree rejected` : t2.ok.reason });
saveResults('results-spv.json');
