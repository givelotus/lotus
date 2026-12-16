// Capped token with a minting schedule and burn; constant-product AMM with
// LP tokens and a fee (normal and 2^61-atom reserves); lock-to-vote DAO.
import { stateHash, vmNumber } from '../../dist/vm.js';
import {
  MockChain, TestWallet, budget, compile, contractOutput, fundContract, hex, unhex, record, saveResults,
  spendInput, mintInput, submitIntent, heightLock,
} from './lib.mjs';

const alice = TestWallet.fromSeed('alice'), bob = TestWallet.fromSeed('bob'), carol = TestWallet.fromSeed('carol');
const stateOut = (root, value, items, extra = {}) => ({ flags: 4, value, stateRoot: hex(stateHash(items)), branches: [root], paths: [[0]], ...extra });
const tokOut = (tokenId, value, root) => ({ flags: 1, value, tokenId, branches: [root], paths: [[0]] });
const testToken = compile('tokens.lotus', 'TestToken', { issuer: alice.publicKeyHex });
const T = testToken.policy.root;
function mintT(chain, amount, to) {
  const r = submitIntent(chain, alice, [mintInput(testToken, 'issue', { sig: null })], [tokOut(T, amount, to.payoutRoot)], { signers: { sig: alice }, artifacts: [testToken] });
  if (!r.ok) throw new Error(`mint T: ${r.reason}`);
  return r.createdUtxos[0];
}
const walletSpend = (w, utxo) => spendInput(utxo, w.artifact, 'spend', { sig: null });

// ---------------------------------------------------------------- capped token
{
  const chain = new MockChain({ height: 300 });
  chain.fund(alice, 10_000_000n);
  const ctl = compile('defi.lotus', 'SupplyController', { cap: 100_000n, start: 100n, rate: 100n, issuer: alice.publicKeyHex });
  const tok = compile('defi.lotus', 'CappedToken', { controller: ctl.policy.root });
  const id = tok.policy.root;
  let c = fundContract(chain, alice, contractOutput(ctl, 10_000n));
  const init = chain.call({ artifact: ctl, method: 'init', utxo: c, args: { token: unhex(id), sig: null }, outputs: [stateOut(ctl.policy.root, 10_000n, [vmNumber(0n), unhex(id)])], payer: alice, signers: { sig: alice } });
  c = init.createdUtxos?.[0];
  const mint = (amount, h) => submitIntent(chain, alice,
    [spendInput(c, ctl, 'mint', { minted: 0n, token: unhex(id), amount, height: BigInt(h) }), mintInput(tok, 'issue', {})],
    [stateOut(ctl.policy.root, 10_000n, [vmNumber(amount), unhex(id)]), tokOut(id, amount, alice.payoutRoot)], { lock: heightLock(h), artifacts: [ctl, tok] });
  const snap = chain.snapshot();
  const over = mint(1_500n, 110); // only 1,000 released at height 110
  chain.restore(snap);
  const ok = mint(1_000n, 110);
  const coin = ok.createdUtxos?.find((u) => u.output.tokenId === id);
  const burn = coin && submitIntent(chain, alice, [walletSpend(alice, coin)],
    [{ flags: 3, value: 300n, tokenId: id, branches: ['ab'.repeat(32)], paths: [] }, tokOut(id, 700n, alice.payoutRoot)]);
  const inflate = coin && submitIntent(chain, alice, [walletSpend(alice, coin)], [tokOut(id, 1_200n, alice.payoutRoot)]);
  record({ name: 'Fungible token: capped supply, linear release schedule, burn', pass: init.ok && ok.ok && burn?.ok, reject: !over.ok && !inflate?.ok,
    budget: [...budget(ctl), ...budget(tok)], passCu: ok.ok ? ok.totalCostCu : undefined,
    note: [init, ok, burn].find((x) => !x?.ok)?.reason ?? 'over-schedule mint and inflation rejected; no per-token supply opcode (controller tracks minted, burns untracked)' });
}

// ---------------------------------------------------------------- AMM
function ammScenario(label, X, Tr, dx) {
  const chain = new MockChain({ height: 300 });
  chain.fund(alice, X + 10_000_000n); chain.fund(bob, dx + 10_000_000n);
  const tCoin = mintT(chain, Tr, alice);
  const amm = compile('defi.lotus', 'Amm', { token: T, fee_bps: 30n });
  const lpTok = compile('defi.lotus', 'LpToken', { pool: amm.policy.root });
  const LP = lpTok.policy.root;
  const P = amm.policy.root;
  const pool0 = fundContract(chain, alice, contractOutput(amm, X));
  const isqrt = (n) => { let x = BigInt(Math.floor(Math.sqrt(Number(n)))); while (x * x > n) x--; while ((x + 1n) * (x + 1n) <= n) x++; return x; };
  const L = isqrt(X * Tr);
  const init = submitIntent(chain, alice,
    [spendInput(pool0, amm, 'init', { t_res: Tr, lp: unhex(LP) }), walletSpend(alice, tCoin), mintInput(lpTok, 'issue', {})],
    [stateOut(P, X, [vmNumber(Tr), vmNumber(L), unhex(LP)]), tokOut(T, Tr, P), tokOut(LP, L, alice.payoutRoot)], { artifacts: [amm, lpTok] });
  if (!init.ok) return { init };
  const pool = init.createdUtxos[0], reserve = init.createdUtxos[1];
  const dyMax = Tr - (X * Tr * 10000n + (X * 10000n + dx * 9970n) - 1n) / (X * 10000n + dx * 9970n);
  const swap = (dy) => submitIntent(chain, bob,
    [spendInput(pool, amm, 'swap_x_for_t', { t_res: Tr, lp_supply: L, lp: unhex(LP), dx, dy }), spendInput(reserve, amm, 'follow', {})],
    [stateOut(P, X + dx, [vmNumber(Tr - dy), vmNumber(L), unhex(LP)]), tokOut(T, Tr - dy, P), tokOut(T, dy, bob.payoutRoot)], { artifacts: [amm] });
  const snap = chain.snapshot();
  const greedy = swap(dyMax + 1n);
  chain.restore(snap);
  const ok = swap(dyMax);
  return { init, ok, greedy, amm, lpTok, dyMax };
}
for (const [label, X, Tr, dx] of [['1 XPI / 500k T', 1_000_000n, 500_000n, 10_000n], ['2^61 atoms / 2^61 T', 1n << 61n, 1n << 61n, 1n << 50n]]) {
  const s = ammScenario(label, X, Tr, dx);
  record({ name: `AMM constant product + LP mint + 0.3% fee (${label})`, pass: s.init.ok && s.ok?.ok, reject: s.greedy ? !s.greedy.ok : false,
    budget: s.amm ? [...budget(s.amm, 3, 4), ...budget(s.lpTok, 3, 4)] : [], passCu: s.ok?.ok ? s.ok.totalCostCu : undefined,
    note: !s.init.ok ? `init: ${s.init.reason}` : !s.ok.ok ? `swap: ${s.ok.reason}` : `dy=${s.dyMax}; dy+1 rejected` });
}

// ---------------------------------------------------------------- DAO
{
  const chain = new MockChain({ height: 300 });
  chain.fund(alice, 10_000_000n); chain.fund(bob, 10_000_000n); chain.fund(carol, 10_000_000n);
  const bobT = mintT(chain, 1_000n, bob), carolT = mintT(chain, 1_000n, carol);
  const dao = compile('defi.lotus', 'DaoTally', { vote_token: T, end: 400n });
  const D = dao.policy.root;
  const lockFor = (w) => compile('defi.lotus', 'VoteLock', { owner: w.publicKeyHex, release: 450n });
  let t = fundContract(chain, alice, contractOutput(dao, 10_000n));
  const open = chain.call({ artifact: dao, method: 'open', utxo: t, args: {}, outputs: [stateOut(D, 10_000n, [vmNumber(0n), vmNumber(0n), vmNumber(1n)])], payer: alice });
  t = open.createdUtxos?.[0];
  const vote = (w, coin, yes, no, support, amount, claimed) => {
    const lk = lockFor(w);
    const ny = support ? yes + claimed : yes, nn = support ? no : no + claimed;
    return submitIntent(chain, w, [spendInput(t, dao, 'vote', { yes, no, support, lock_root: unhex(lk.policy.root), amount: claimed }), walletSpend(w, coin)],
      [stateOut(D, 10_000n, [vmNumber(ny), vmNumber(nn), vmNumber(1n)]), tokOut(T, amount, lk.policy.root), tokOut(T, 1_000n - amount, w.payoutRoot)], { artifacts: [dao] });
  };
  const snap = chain.snapshot();
  const cheat = vote(bob, bobT, 0n, 0n, true, 300n, 500n);
  chain.restore(snap);
  const v1 = vote(bob, bobT, 0n, 0n, true, 300n, 300n); t = v1.createdUtxos?.[0];
  const v2 = vote(carol, carolT, 300n, 0n, false, 200n, 200n); t = v2.createdUtxos?.[0];
  chain.height = 400;
  const close = chain.call({ artifact: dao, method: 'close', utxo: t, args: { yes: 300n, no: 200n }, outputs: [stateOut(D, 10_000n, [vmNumber(300n), vmNumber(200n), vmNumber(0n)])], payer: alice, lock: heightLock(400) });
  record({ name: 'DAO token-weighted vote (lock-to-vote tally)', pass: open.ok && v1.ok && v2.ok && close.ok, reject: !cheat.ok,
    budget: budget(dao, 2, 3), passCu: v2.ok ? v2.totalCostCu : undefined,
    note: [open, v1, v2, close].find((x) => !x?.ok)?.reason ?? 'over-claimed weight rejected; snapshot-at-height voting impossible (no coin creation height in script)' });
}
saveResults('results-defi.json');
