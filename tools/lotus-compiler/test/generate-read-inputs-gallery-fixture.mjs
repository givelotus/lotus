// Writes test/fixtures/read-inputs-gallery.json: the roots, scripts and leaves
// of the oracle gallery (oracle-price.lotus, oracle-liquidation.lotus) under
// the bindings test/oracle-gallery.test.mjs uses. Run after `npm run build`.
import { readFileSync, writeFileSync } from 'node:fs';
import { compileContract } from '../dist/generic.js';
import { TestWallet } from '../dist/testing.js';

const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}`, import.meta.url), 'utf8');
const [oracle, alice, bob, carol] = ['oracle', 'alice', 'bob', 'carol'].map((n) => TestWallet.fromSeed(`gallery ${n}`));
const feed = compileContract(gallery('oracle-price.lotus'), { contract: 'PriceFeed', bindings: { PriceFeed: { oracle: oracle.publicKeyHex } } });
const option = compileContract(gallery('oracle-price.lotus'), {
  contract: 'PriceOption',
  bindings: { PriceOption: { feed: feed.policy.root, strike: 100n, above: alice.payoutRoot, below: bob.payoutRoot } },
});
const loan = compileContract(gallery('oracle-liquidation.lotus'), {
  contract: 'Loan',
  bindings: { Loan: { feed: feed.policy.root, debt: 1_000_000n, lender: carol.payoutRoot, borrower_key: alice.publicKeyHex } },
});
const entry = (a) => ({ root: a.policy.root, methods: a.methods.map((m) => [m.name, m.scriptHex, m.leaf]) });
const fixture = { contracts: { PriceFeed: entry(feed), PriceOption: entry(option), Loan: entry(loan) } };
writeFileSync(new URL('./fixtures/read-inputs-gallery.json', import.meta.url), JSON.stringify(fixture, null, 2) + '\n');
