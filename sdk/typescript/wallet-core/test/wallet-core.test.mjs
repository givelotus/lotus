import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidWalletAdapter,
  isBitcoinFamilyAdapter,
  isBitcoinUtxoWalletAdapter,
  isCardanoEutxoWalletAdapter,
  isEvmWalletAdapter,
  isLotusV2WalletAdapter,
  isSolanaWalletAdapter,
  WalletCoreError,
} from '../dist/index.js';

function makeAdapter(family, kind, chainIdentifier, extra = {}) {
  return {
    chainIdentifier,
    family,
    kind,
    metadata: {
      chainIdentifier,
      family,
      kind,
      symbol: 'XPI',
      decimals: 6,
    },
    async balance() {
      return {
        confirmed: 1_000_000n,
        unconfirmed: 0n,
        spendable: 1_000_000n,
        total: 1_000_000n,
        unit: 'atoms',
      };
    },
    async receiveAddress() {
      return { address: 'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n' };
    },
    async estimate(req) {
      return { fee: 1000n, feeUnit: 'atoms', totalCost: req.amount + 1000n };
    },
    async send() {
      return { txid: '00'.repeat(32), broadcast: true };
    },
    async history() {
      return { items: [] };
    },
    ...extra,
  };
}

test('discriminated union type guards narrow family and kind accurately', () => {
  const lotus = makeAdapter('bitcoin', 'lotus-v2', 'lotus-mainnet', {
    async sendOutputs() {
      return { txid: '11'.repeat(32), broadcast: false };
    },
  });
  const btc = makeAdapter('bitcoin', 'bitcoin-utxo', 'bitcoin-mainnet');
  const cardano = makeAdapter('cardano', 'cardano-eutxo', 'cardano-mainnet');
  const evm = makeAdapter('evm', 'evm', 'monad-mainnet');
  const sol = makeAdapter('solana', 'solana', 'solana-mainnet');

  assert.equal(isLotusV2WalletAdapter(lotus), true);
  assert.equal(isBitcoinFamilyAdapter(lotus), true);
  assert.equal(isBitcoinUtxoWalletAdapter(lotus), false);

  assert.equal(isBitcoinUtxoWalletAdapter(btc), true);
  assert.equal(isBitcoinFamilyAdapter(btc), true);
  assert.equal(isLotusV2WalletAdapter(btc), false);

  assert.equal(isCardanoEutxoWalletAdapter(cardano), true);
  assert.equal(isEvmWalletAdapter(evm), true);
  assert.equal(isSolanaWalletAdapter(sol), true);

  for (const a of [lotus, btc, cardano, evm, sol]) {
    assert.doesNotThrow(() => assertValidWalletAdapter(a));
  }
});

test('assertValidWalletAdapter rejects malformed adapters with WalletCoreError', () => {
  assert.throws(
    () => assertValidWalletAdapter(null),
    (err) => err instanceof WalletCoreError && err.code === 'UNSUPPORTED_OPERATION',
  );
  assert.throws(
    () => assertValidWalletAdapter({ family: 'bitcoin', kind: 'lotus-v2' }),
    (err) => err instanceof WalletCoreError && err.code === 'UNSUPPORTED_OPERATION',
  );
  const badSubscribe = makeAdapter('bitcoin', 'lotus-v2', 'lotus-mainnet', {
    subscribe: 'not-a-fn',
  });
  assert.throws(
    () => assertValidWalletAdapter(badSubscribe),
    (err) => err instanceof WalletCoreError && err.code === 'UNSUPPORTED_OPERATION',
  );
});
