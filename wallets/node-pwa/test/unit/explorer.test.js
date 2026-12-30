import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explorerTxUrl } from '../../src/lib/explorer.js';

const txid = 'ab'.repeat(32);
const profile = (kind, chain) => ({ network: { kind }, chain });

test('transactions have a page on Lotus mainnet and testnet and on eCash mainnet only', () => {
  assert.equal(explorerTxUrl(profile('lotus', 'main'), txid), `https://explorer.lotus.net/tx/${txid}`);
  assert.equal(explorerTxUrl(profile('lotus', 'test'), txid), `https://explorer.lotus.net/testnet/tx/${txid}`);
  assert.equal(explorerTxUrl(profile('lotus', 'regtest'), txid), null);
  assert.equal(explorerTxUrl(profile('ecash', 'main'), txid), `https://explorer.e.cash/tx/${txid}`);
  assert.equal(explorerTxUrl(profile('ecash', 'test'), txid), null);
  assert.equal(explorerTxUrl(profile('ecash', 'regtest'), txid), null);
  assert.equal(explorerTxUrl(profile('lotus', 'main'), '../x'), null);
});
