import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { bytesToHex } from '@noble/hashes/utils';

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    await fn({ walletMod, networkMod });
  } finally {
    await server.close();
  }
}

test('LotusWallet.sendNative with broadcast: false returns rawTx and reserves inputs locally', async () => {
  await withViteModules(async ({ walletMod, networkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot } = networkMod;
    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    const broadcasted = [];
    const txidIn = 'ab'.repeat(32);

    const recipientWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: new Uint8Array(32).fill(0x99),
      indexer: {
        listUnspent: async () => [],
        hasHistory: async () => false,
        listOutputs: async () => [],
        transactionState: async () => 'unknown',
        broadcast: async () => undefined,
        blockHash: async () => checkpoint.hash,
        tipHeight: async () => 200,
        feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
      },
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    const recipient = recipientWallet.identity.address;

    let senderFirstAddress = '';
    const indexer = {
      listUnspent: async (root) => (
        senderFirstAddress && root === lotusAddressRoot('regtest', senderFirstAddress)
          ? [{ txid: txidIn, outIdx: 0, value: 10_000_000n, height: 10, coinbase: false }]
          : []
      ),
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async (raw) => { broadcasted.push(raw); },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
    };

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: new Uint8Array(32).fill(0x55),
      indexer,
      checkpoint,
      storeFor: (firstAddress) => {
        senderFirstAddress = firstAddress;
        return memoryLotusWalletStore();
      },
    });

    const result = await wallet.sendNative({
      recipient,
      value: 2_000_000n,
      broadcast: false,
    });

    assert.equal(broadcasted.length, 0, 'indexer.broadcast must not be called when broadcast: false');
    assert.equal(result.broadcast, false);
    assert.equal(result.txid, result.txHash);
    assert.ok(result.rawTx instanceof Uint8Array);
    assert.ok(result.rawTx.byteLength > 0);
    assert.equal(bytesToHex(result.rawTx), result.rawTransactions[0]);

    // Pending spend must be recorded locally to reserve the input against double-spends
    const pending = wallet.pendingSends();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].txid, result.txid);
    assert.deepEqual(pending[0].inputs, [{ txid: txidIn, outIdx: 0 }]);

    // Attempting a second spend of the same reserved UTXO must fail with insufficient funds
    await assert.rejects(() => wallet.sendNative({
      recipient,
      value: 2_000_000n,
      broadcast: false,
    }));
  });
});
