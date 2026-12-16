// Name registry on a 256-level sparse Merkle tree and a payment pool with
// unilateral exit on an 8-leaf indexed tree.
import { blake3 } from '@noble/hashes/blake3';
import { tagged, uint } from '../../dist/compiler.js';
import { stateHash, vmNumber } from '../../dist/vm.js';
import { MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex, record, saveResults } from './lib.mjs';

const cat = (...xs) => new Uint8Array(xs.flatMap((x) => [...x]));
const node = (s, l, r) => tagged('merkleidx', cat(Uint8Array.of(1), uint(BigInt(s), 2), l, r));
const bit = (k, s) => (k[s >> 3] >> (s & 7)) & 1;
function smt(depth) {
  const empty = new Uint8Array(32);
  const def = [empty];
  for (let s = 0; s < depth; s++) def.push(node(s, def[s], def[s]));
  // entries: [{key, leaf}]
  const hash = (es, h) => {
    if (!es.length) return def[h];
    if (h === 0) return es[0].leaf;
    const L = es.filter((e) => bit(e.key, h - 1) === 0), R = es.filter((e) => bit(e.key, h - 1) === 1);
    return node(h - 1, hash(L, h - 1), hash(R, h - 1));
  };
  const proof = (es, key) => {
    const sibs = [];
    for (let s = 0; s < depth; s++) {
      const same = (e) => { for (let t = s + 1; t < depth; t++) if (bit(e.key, t) !== bit(key, t)) return false; return true; };
      sibs.push(hash(es.filter((e) => same(e) && bit(e.key, s) !== bit(key, s)), s));
    }
    return cat(...sibs);
  };
  return { empty, root: (es) => hash(es, depth), proof };
}
const alice = TestWallet.fromSeed('alice'), bob = TestWallet.fromSeed('bob'), carol = TestWallet.fromSeed('carol');
const stateOut = (a, value, items) => ({ flags: 4, value, stateRoot: hex(stateHash(items)), branches: [a.policy.root], paths: [[0]] });

// ---- registry
{
  const T = smt(256);
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n); chain.fund(bob, 10_000_000n);
  const art = compile('maps.lotus', 'NameRegistry', { fee: 10_000n, empty: hex(T.empty), empty_root: hex(T.root([])) });
  let coin = fundContract(chain, alice, contractOutput(art, 100_000n));
  const init = chain.call({ artifact: art, method: 'init', utxo: coin, args: {}, outputs: [stateOut(art, 100_000n, [T.root([])])], payer: alice });
  coin = init.createdUtxos?.[0];
  const entries = [];
  const reg = (who, name) => {
    const key = blake3(new TextEncoder().encode(name));
    const leaf = blake3(cat(key, who.payoutRootBytes));
    const proof = T.proof(entries, key);
    const before = T.root(entries);
    const after = T.root([...entries, { key, leaf }]);
    const r = chain.call({ artifact: art, method: 'register', utxo: coin, args: { key, owner: who.payoutRootBytes, proof, root: before },
      outputs: [stateOut(art, coin.output.value + 10_000n, [after])], payer: who });
    if (r.ok) { entries.push({ key, leaf }); coin = r.createdUtxos[0]; }
    return { r, proofBytes: proof.length };
  };
  const a = reg(alice, 'alice.xpi');
  const b = reg(bob, 'bob.xpi');
  const dup = reg(bob, 'alice.xpi'); // already registered: the empty-leaf proof fails
  record({ name: 'Name registry (256-level SMT, MERKLEROOT_INDEXED)', pass: init.ok && a.r.ok && b.r.ok, reject: !dup.r.ok,
    budget: budget(art, 2, 2), passCu: b.r.ok ? b.r.totalCostCu : undefined,
    note: init.ok && a.r.ok && b.r.ok ? `proof ${a.proofBytes} B per update (= MAX_ELEMENT_BYTES); duplicate rejected` : (init.reason ?? a.r.reason ?? b.r.reason) });
}

// ---- payment pool
{
  const T = smt(3);
  const members = [alice, bob, carol];
  const amounts = [300_000n, 200_000n, 500_000n];
  const leafOf = (w, amt) => blake3(cat(w.payoutRootBytes, vmNumber(amt)));
  let es = members.map((w, i) => ({ key: Uint8Array.of(i), leaf: leafOf(w, amounts[i]) }));
  const chain = new MockChain({ height: 100 });
  chain.fund(alice, 10_000_000n); chain.fund(bob, 10_000_000n);
  const art = compile('maps.lotus', 'PaymentPool', { empty: hex(T.empty) });
  // A HAS_STATE output needs an authorising input, so a one-shot PoolInit coin creates the pool.
  const initArt = compile('pool-init.lotus', 'PoolInit', { pool: art.policy.root, root: hex(T.root(es)) });
  const seed = fundContract(chain, alice, contractOutput(initArt, 1_000_000n));
  const created = chain.call({ artifact: initArt, method: 'create', utxo: seed, args: {},
    outputs: [stateOut(art, 1_000_000n, [T.root(es)])], payer: alice });
  let coin = created.createdUtxos?.[0];
  const exit = (i, amt) => {
    const proof = T.proof(es, Uint8Array.of(i));
    const after = es.map((e) => (e.key[0] === i ? { key: e.key, leaf: T.empty } : e));
    return { r: chain.call({ artifact: art, method: 'exit', utxo: coin,
      args: { index: Uint8Array.of(i), member: members[i].payoutRootBytes, amount: amt, proof, root: T.root(es) },
      outputs: [members[i].output(amt), stateOut(art, coin.output.value - amt, [T.root(after.filter((e) => e.leaf !== T.empty))])], payer: bob }), after };
  };
  const snap = chain.snapshot();
  const steal = exit(1, 300_000n); // bob claims more than his leaf
  chain.restore(snap);
  const e1 = exit(1, 200_000n);
  record({ name: 'Payment pool with unilateral exit (indexed Merkle state)', pass: created.ok && e1.r.ok, reject: !steal.r.ok,
    budget: budget(art, 2, 2), passCu: e1.r.ok ? e1.r.totalCostCu : undefined, note: created.ok ? (e1.r.ok ? 'over-claim rejected' : e1.r.reason) : created.reason });
}
saveResults('results-maps.json');
