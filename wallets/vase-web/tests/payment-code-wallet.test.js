import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

const bytes = (fill) => new Uint8Array(32).fill(fill);

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const sdkMod = await server.ssrLoadModule('#lotus-sdk/lotus-v2.ts');
    const immatureMod = await server.ssrLoadModule('/src/immature-balance.js');
    await fn({ walletMod, networkMod, sdkMod, immatureMod });
  } finally {
    await server.close();
  }
}

test('LotusV2Wallet derives type-2 payment codes, validates network boundaries, and rejects type-2 as a spend root', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod }) => {
    const { LotusV2Wallet, memoryLotusV2WalletStore } = walletMod;
    const { lotusV2AddressRoot, parseLotusV2Recipient } = networkMod;
    const { LOTUS_V2_REGTEST, LOTUS_V2_TESTNET, decodeLotusPaymentCodeAddress, deriveLotusPaymentCodeKeys, encodeLotusPaymentCodeAddress } = sdkMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    const indexer = {
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
    };

    const regtestWallet = await LotusV2Wallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: bytes(41),
      indexer,
      checkpoint,
      storeFor: () => memoryLotusV2WalletStore(),
    });
    const regtestCode = regtestWallet.getPaymentCodeAddress().raw;
    assert.match(regtestCode, /^rxpi1/);
    const decoded = decodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, regtestCode);
    assert.equal(decoded.scanPublicKey.length, 32);
    assert.equal(decoded.spendPublicKey.length, 32);

    // parseRecipient accepts uppercase/lowercase current-network type-2 payment code
    assert.deepEqual(regtestWallet.parseRecipient(regtestCode.toUpperCase()), { raw: regtestCode });
    // Rejects corrupted checksum
    assert.equal(regtestWallet.parseRecipient(`${regtestCode.slice(0, -1)}q`), undefined);

    // Never treats a type-2 payment code as a spend root
    assert.throws(() => lotusV2AddressRoot('regtest', regtestCode), /not a spend destination/);

    // Rejects wrong-network payment code
    const testnetKeys = deriveLotusPaymentCodeKeys(bytes(42));
    const testnetCode = encodeLotusPaymentCodeAddress(LOTUS_V2_TESTNET, testnetKeys.code);
    assert.match(testnetCode, /^txpi1/);
    assert.equal(regtestWallet.parseRecipient(testnetCode), undefined);
    assert.throws(() => parseLotusV2Recipient('testnet', regtestCode), /unavailable on/);
    testnetKeys.scanSecret.fill(0);
    testnetKeys.spendSecret.fill(0);
  });
});

test('LotusV2Wallet estimates fee, enforces expectedFee, and sends 2-output (+ change) payment-code transactions', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod }) => {
    const { LotusV2Wallet, LotusV2FeeChangedError } = walletMod;
    const { lotusV2AddressRoot } = networkMod;
    const { LOTUS_V2_REGTEST, decodeLotusV2Transaction, deriveLotusPaymentCodeKeys, encodeLotusPaymentCodeAddress } = sdkMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    let firstAddress = '';
    let broadcasted = '';
    let stored = '';
    const indexer = {
      listUnspent: async (root) =>
        root === lotusV2AddressRoot('regtest', firstAddress)
          ? [{ txid: '22'.repeat(32), outIdx: 0, value: 10_000_000n, height: 1, coinbase: false }]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async (raw) => { broadcasted = raw; },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
    };
    const wallet = await LotusV2Wallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: bytes(17),
      indexer,
      checkpoint,
      storeFor: (address) => {
        firstAddress = address;
        return {
          load: () => stored || undefined,
          save: (text) => { stored = text; },
        };
      },
    });

    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(23));
    const recipient = { raw: encodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, receiverKeys.code) };
    const value = 2_000_000n;
    const quote = await wallet.estimateFee({ recipient, value });
    assert.ok(quote > 0n);

    // expectedFee mismatch throws LotusV2FeeChangedError before signing
    await assert.rejects(
      () => wallet.sendNative({ recipient, value, expectedFee: quote - 1n }),
      (err) => err instanceof LotusV2FeeChangedError && err.actualFee === quote
    );
    assert.equal(broadcasted, '');

    let wasDurableAtSigning = false;
    const sent = await wallet.sendNative({
      recipient,
      value,
      expectedFee: quote,
      onSigned: async (transaction) => {
        wasDurableAtSigning = JSON.parse(stored).pending.some((p) => p.txid === transaction.txHash);
      },
    });
    assert.equal(wasDurableAtSigning, true);
    assert.ok(broadcasted.length > 0);
    assert.deepEqual(sent.rawTransactions, [broadcasted]);

    const tx = decodeLotusV2Transaction(LOTUS_V2_REGTEST, Uint8Array.from(Buffer.from(broadcasted, 'hex')));
    assert.equal(tx.outputs.length, 3); // notification burn, derived keyhash payment, change
    assert.equal(tx.outputs[0].burn, true);
    assert.equal(tx.outputs[0].value, 0n);
    assert.deepEqual(tx.outputs[0].paths, []);
    assert.equal(tx.outputs[0].branches.length, 3);
    assert.equal(tx.outputs[1].value, value);
    assert.deepEqual(tx.outputs[1].paths, [[0]]);
    assert.equal(tx.outputs[1].branches.length, 1);

    assert.ok(!stored.includes('scanSecret'));
    assert.ok(!stored.includes('spendSecret'));
    receiverKeys.scanSecret.fill(0);
    receiverKeys.spendSecret.fill(0);
  });
});

test('LotusV2Wallet recovers payment-code outputs, spends them, clears reorged targets, rejects spoofed multi-branch outputs, and works with attachImmatureBalanceTracker', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod, immatureMod }) => {
    const { LotusV2Wallet, lotusV2StoreKey } = walletMod;
    const { lotusV2KeyhashDestination, lotusV2XOnlyKey, toHex } = networkMod;
    const { LOTUS_V2_REGTEST, createLotusPaymentCodeOutputs, deriveLotusPaymentCodeKeys, lotusPaymentCodeNotificationTag } = sdkMod;
    const { attachImmatureBalanceTracker } = immatureMod;

    const checkpoint = { height: 0, hash: '33'.repeat(32) };
    const walletSeed = bytes(63);
    const keys = deriveLotusPaymentCodeKeys(walletSeed);
    const binding = { chainId: LOTUS_V2_REGTEST.chainId, genesis: LOTUS_V2_REGTEST.genesisHash };
    const oneTime = createLotusPaymentCodeOutputs(LOTUS_V2_REGTEST, binding, keys.code, bytes(7), 3_000_000n);
    const burn = {
      is_burn: true,
      txid: '44'.repeat(32),
      out_idx: '0',
      branches: oneTime.notification.branches.map(toHex),
    };
    const validOutput = {
      txid: '44'.repeat(32),
      out_idx: '1',
      value: '3000000',
      flags: '0',
      token_id: '00'.repeat(32),
      branches: [toHex(oneTime.payment.branches[0])],
      paths: [['0']],
      spend: null,
      creation: { height: '1', tx_index: '1' },
    };
    const spoofedMultiBranchOutput = {
      txid: '45'.repeat(32),
      out_idx: '1',
      value: '9000000',
      flags: '0',
      token_id: '00'.repeat(32),
      branches: ['aa'.repeat(32), toHex(oneTime.payment.branches[0])],
      paths: [['0']],
      spend: null,
      creation: { height: '1', tx_index: '1' },
    };

    let notifications = [{ record: burn }];
    let snapshotToken = 'snap-1';
    let broadcast = '';
    let transactionState = 'unknown';
    let blockHashCalls = 0;

    const fetcher = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v2/explorer/v1/status')) {
        return new Response(JSON.stringify({
          ready: true,
          capabilities: { branches: true, outputs: true },
          binding: { chain_id: binding.chainId, genesis: binding.genesis },
        }));
      }
      const query = JSON.parse(String(init?.body ?? '{}'));
      const items =
        query.any_branch?.[0] === toHex(lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding))
          ? notifications
          : notifications.length > 0 && query.any_branch?.includes(toHex(oneTime.payment.branches[0]))
            ? [{ record: validOutput }, { record: spoofedMultiBranchOutput }]
            : [];
      return new Response(JSON.stringify({
        snapshot_token: snapshotToken,
        data: { items, next_cursor: null, exhausted: true },
      }));
    };

    let firstAddressRoot = '';
    const immatureCoin = { txid: '99'.repeat(32), outIdx: 0, value: 5_000_000n, height: 150, coinbase: true };
    const makeReader = () => ({
      snapshotIdentity: snapshotToken,
      listUnspent: async (root) => (root === firstAddressRoot ? [immatureCoin] : []),
      hasHistory: async () => false,
      listOutputs: async () => [],
      tipHeight: async () => 200,
      transactionState: async () => transactionState,
    });

    const indexer = {
      paymentCodeApi: { base: 'https://chronik.example', fetcher },
      readSnapshot: async () => makeReader(),
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => transactionState,
      broadcast: async (raw) => { broadcast = raw; },
      blockHash: async () => { blockHashCalls += 1; return checkpoint.hash; },
      tipHeight: async () => 200,
    };

    // Pre-seed a legacy v2 stored state without paymentCodeTargets to verify seamless migration
    let stored = JSON.stringify({
      version: 2,
      chainIdentifier: 'lotus-v2-regtest',
      checkpoint,
      receiveIndex: 0,
      changeIndex: 0,
      pending: [],
      consumedInputs: [],
      sends: [],
    });
    let keyFormat = '';
    const wallet = await LotusV2Wallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: walletSeed,
      indexer,
      checkpoint,
      storeFor: (firstAddress) => {
        firstAddressRoot = networkMod.lotusV2AddressRoot('regtest', firstAddress);
        keyFormat = lotusV2StoreKey({
          chainIdentifier: 'lotus-v2-regtest',
          checkpointHash: checkpoint.hash,
          firstAddress,
        });
        return {
          load: () => stored || undefined,
          save: (text) => { stored = text; },
        };
      },
    });
    assert.match(keyFormat, /^frank:lotus-v2-wallet:v2:lotus-v2-regtest:/);

    const tracker = attachImmatureBalanceTracker(wallet);

    // Only the valid 3_000_000n payment-code output is spendable; spoofed multi-branch is ignored;
    // immature coinbase (5_000_000n at height 150, tip 200) is tracked separately.
    assert.equal(await wallet.getBalance(), 3_000_000n);
    assert.equal(tracker.getImmatureBalance(), 5_000_000n);
    assert.deepEqual(wallet.coins().map((c) => c.origin), ['payment-code']);
    // When readSnapshot provides snapshotIdentity, blockHash(tip) is never called!
    assert.equal(blockHashCalls, 0);
    assert.equal(JSON.parse(stored).paymentCodeSnapshot, 'snap-1');
    assert.ok(!stored.includes('scanSecret'));
    assert.ok(!stored.includes('spendSecret'));

    // Spend the recovered payment-code coin to a standard address
    const recipient = lotusV2KeyhashDestination('regtest', lotusV2XOnlyKey(bytes(9))).address;
    await wallet.sendNative({ recipient: { raw: recipient }, value: 1_000_000n });
    assert.ok(broadcast.length > 0);

    // Simulate reorg where notification disappears at a new snapshot
    transactionState = 'confirmed';
    notifications = [];
    snapshotToken = 'snap-2';
    assert.equal(await wallet.getBalance(), 0n);
    assert.deepEqual(JSON.parse(stored).paymentCodeTargets, []);

    keys.scanSecret.fill(0);
    keys.spendSecret.fill(0);
  });
});
