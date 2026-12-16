// NFT with a fixed per-transfer creator royalty, held in a covenant coin.
import { stateHash } from '../../dist/vm.js';
import { fundContract, contractOutput, MockChain, TestWallet, budget, compile, unhex, hex, record, saveResults, spendInput, mintInput, submitIntent } from './lib.mjs';

const [alice, bob, carol, creator] = ['alice', 'bob', 'carol', 'creator'].map((s) => TestWallet.fromSeed(s));
const chain = new MockChain({ height: 300 });
for (const w of [alice, bob, carol]) chain.fund(w, 10_000_000n);
const tok = compile('tokens.lotus', 'TestToken', { issuer: alice.publicKeyHex });
const id = tok.policy.root;
const art = compile('nft.lotus', 'RoyaltyNft', { creator: creator.payoutRoot, fee: 5_000n, nft: id });
const held = (key) => ({ flags: 5, value: 1n, tokenId: id, stateRoot: hex(stateHash([unhex(key)])), branches: [art.policy.root], paths: [[0]] });
const seed = fundContract(chain, alice, contractOutput(art, 10_000n));
const mint = submitIntent(chain, alice, [spendInput(seed, art, 'init', { key: unhex(bob.publicKeyHex) }), mintInput(tok, 'issue', { sig: null })], [held(bob.publicKeyHex)], { signers: { sig: alice }, artifacts: [tok, art] });
let coin = mint.createdUtxos?.[0];
if (!mint.ok) console.log("mint", mint.reason);
const transfer = (pay) => submitIntent(chain, bob,
  [spendInput(coin, art, 'transfer', { key: unhex(bob.publicKeyHex), sig: null, new_key: unhex(carol.publicKeyHex) })],
  [held(carol.publicKeyHex), creator.output(pay)], { signers: { sig: bob }, artifacts: [art] });
const snap = chain.snapshot();
const cheap = transfer(4_999n);
chain.restore(snap);
const ok = transfer(5_000n);
record({ name: 'NFT with creator royalty (fixed fee per transfer)', pass: mint.ok && ok.ok, reject: !cheap.ok, budget: budget(art, 2, 2),
  note: !mint.ok ? `mint: ${mint.reason}` : !ok.ok ? ok.reason : 'underpaid royalty rejected; percentage royalty impossible (price not observable)' });
saveResults('results-nft.json');
