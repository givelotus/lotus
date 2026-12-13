import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidWalletAdapter,
  isLotusWalletAdapter,
} from '@givelotus/wallet-core';
import {
  DEFAULT_NATIVE_LOCK_PREFIX,
  DEFAULT_WALLET_STORAGE_PREFIX,
  deriveLotusLeadReceiveAddress,
  describeWalletFailure,
  fromOptionBChronikClient,
  LOTUS_MAINNET,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  lotusCommitmentOutput,
  lotusDescriptorForNetwork,
  lotusPaymentOutputs,
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  LotusUnsupportedNetworkError,
  lotusStoreKey,
  LotusWallet,
  memoryLotusWalletStore,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  validateChainDescriptor,
} from '../dist/index.js';

const SEED = new Uint8Array(32).map((_, i) => (i + 1) & 0xff);
const RECIPIENT_ROOT = 'ab'.repeat(32);
const RECIPIENT_ADDR = `rxpi1${RECIPIENT_ROOT}`;

function makeMockChronik(initialUtxosByRoot = {}) {
  const utxosByRoot = new Map(Object.entries(initialUtxosByRoot));
  const txStates = new Map();
  const broadcasts = [];
  let refuseNext = null;

  return {
    broadcasts,
    txStates,
    setRefuseNext(reason) {
      refuseNext = reason;
    },
    async listUnspent(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0;
    },
    async listOutputs(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async tipHeight() {
      return 200;
    },
    async blockHash() {
      return '00'.repeat(32);
    },
    async transactionState(txid) {
      return txStates.get(txid) ?? 'unknown';
    },
    async broadcast(rawHex) {
      if (refuseNext !== null) {
        const r = refuseNext;
        refuseNext = null;
        throw new LotusBroadcastRefused(r);
      }
      broadcasts.push(rawHex);
    },
  };
}

test('ChainWalletAdapter conformance, brand-neutral keys, and pure commitment outputs', async () => {
  assert.equal(DEFAULT_WALLET_STORAGE_PREFIX.startsWith('givelotus:'), true);
  assert.equal(DEFAULT_NATIVE_LOCK_PREFIX.startsWith('givelotus:'), true);
  assert.equal(
    lotusStoreKey({ chainIdentifier: 'lotus-mainnet', leadAddress: 'xpi1abc' }).startsWith(
      'givelotus:lotus-wallet:v1:',
    ),
    true,
  );

  const commitment = new Uint8Array(32).fill(0x42);
  const burnOut = lotusCommitmentOutput(commitment);
  assert.deepEqual(burnOut, {
    kind: 'burn',
    value: 0n,
    branches: ['42'.repeat(32)],
  });
  const paymentOuts = lotusPaymentOutputs({
    recipientRoot: RECIPIENT_ROOT,
    value: 10_000n,
    commitment,
  });
  assert.equal(paymentOuts.length, 2);
  assert.equal(paymentOuts[1].kind, 'burn');

  assert.throws(() => LOTUS_MAINNET.caip2, LotusUnsupportedNetworkError);
  assert.throws(() => LOTUS_MAINNET.genesisHash, LotusUnsupportedNetworkError);
  assert.throws(() => JSON.stringify(LOTUS_MAINNET), LotusUnsupportedNetworkError);
  assert.throws(() => lotusDescriptorForNetwork('mainnet'), LotusUnsupportedNetworkError);
  assert.throws(() => deriveLotusLeadReceiveAddress(LOTUS_MAINNET, SEED), LotusUnsupportedNetworkError);
  assert.throws(
    () =>
      validateChainDescriptor({
        ...LOTUS_TESTNET,
        caip2: '',
        genesisHash: '',
      }),
    /caip2/,
  );

  assert.equal(LOTUS_TESTNET.caip2, 'bip122:5041555a85275ac0428b7aa9c65b65f7');
  assert.equal(
    LOTUS_TESTNET.genesisHash,
    '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000',
  );
  assert.equal(LOTUS_REGTEST.caip2, 'bip122:a5333ff94c5e5c1d82649917d3f6ed5d');
  assert.equal(
    LOTUS_REGTEST.genesisHash,
    'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440',
  );

  const leadTest = deriveLotusLeadReceiveAddress(LOTUS_TESTNET, SEED);
  const leadReg = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  assert.ok(leadTest.address.startsWith('txpi1'));
  assert.ok(leadReg.address.startsWith('rxpi1'));

  const chronik = makeMockChronik();
  assert.throws(
    () =>
      new LotusWallet({
        descriptor: LOTUS_MAINNET,
        masterSeed: SEED,
        chronik,
      }),
    LotusUnsupportedNetworkError,
  );
  const wallet = new LotusWallet({
    descriptor: LOTUS_REGTEST,
    masterSeed: SEED,
    chronik,
  });
  assert.equal(wallet.family, 'bitcoin');
  assert.equal(wallet.kind, 'lotus');
  assert.equal(isLotusWalletAdapter(wallet), true);
  assert.doesNotThrow(() => assertValidWalletAdapter(wallet));
  wallet.dispose();
});

test('Unconfirmed change chaining (PendingChangeOutput) across consecutive sends', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const chronik = makeMockChronik({
    [lead.root]: [
      { txid: '11'.repeat(32), outIdx: 0, value: 100_000n, height: 10, coinbase: false },
    ],
  });

  const events = [];
  const wallet = new LotusWallet({
    descriptor: LOTUS_REGTEST,
    masterSeed: SEED,
    chronik,
  });
  const sub = wallet.subscribe((e) => events.push(e.type));

  // Send 1: spends the single 100_000 coin and creates an unconfirmed change output.
  const tx1 = await wallet.send({ to: RECIPIENT_ADDR, amount: 30_000n });
  assert.equal(tx1.broadcast, true);
  assert.equal(chronik.broadcasts.length, 1);

  const balAfter1 = await wallet.balance();
  assert.equal(balAfter1.confirmed, 0n);
  assert.ok(balAfter1.unconfirmed > 60_000n);

  // Send 2: spends the unconfirmed PendingChangeOutput from Send 1!
  const tx2 = await wallet.send({ to: RECIPIENT_ADDR, amount: 20_000n });
  assert.equal(tx2.broadcast, true);
  assert.notEqual(tx2.txid, tx1.txid);
  assert.equal(chronik.broadcasts.length, 2);

  // Confirm both via recoverConfirmedSends
  chronik.txStates.set(tx1.txid, 'confirmed');
  chronik.txStates.set(tx2.txid, 'confirmed');
  const recovered = await wallet.recoverConfirmedSends();
  assert.deepEqual(recovered, [tx1.txid, tx2.txid]);
  assert.equal((await wallet.listPendingSends()).length, 0);
  assert.ok(events.includes('tx-seen'));
  assert.ok(events.includes('tx-confirmed'));
  sub.unsubscribe();
  wallet.dispose();
});

test('broadcastMode: external, markExternallySubmitted, releaseIfUnknown, expectedFee, and refusal rollback', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const chronik = makeMockChronik({
    [lead.root]: [
      { txid: '22'.repeat(32), outIdx: 0, value: 50_000n, height: 10, coinbase: false },
    ],
  });
  const store = memoryLotusWalletStore();
  const wallet = new LotusWallet({
    descriptor: LOTUS_REGTEST,
    masterSeed: SEED,
    chronik,
    store,
  });

  // expectedFee exceeded throws NativeFeeExceededError without reserving
  await assert.rejects(
    () =>
      wallet.sendOutputs({
        outputs: [{ kind: 'spendable', value: 10_000n, root: RECIPIENT_ROOT }],
        expectedFee: 1n,
      }),
    NativeFeeExceededError,
  );
  assert.equal((await wallet.listPendingSends()).length, 0);

  // broadcastMode: 'external' reserves inputs without calling chronik.broadcast
  const extRes = await wallet.sendOutputs({
    outputs: lotusPaymentOutputs({
      recipientRoot: RECIPIENT_ROOT,
      value: 10_000n,
      commitment: new Uint8Array(32).fill(0x99),
    }),
    broadcastMode: 'external',
  });
  assert.equal(extRes.broadcast, false);
  assert.equal(chronik.broadcasts.length, 0);
  assert.equal((await wallet.listPendingSends())[0].status, 'awaiting-external-broadcast');

  await wallet.markExternallySubmitted(extRes.txid);
  assert.equal((await wallet.listPendingSends())[0].status, 'submitted');

  // Releasing when Chronik reports 'unknown' frees the reservation cleanly
  await wallet.releaseIfUnknown(extRes.txid);
  assert.equal((await wallet.listPendingSends()).length, 0);
  assert.equal((await wallet.balance()).confirmed, 50_000n);

  // Explicit node refusal rolls back reservation and records admission-conflict
  chronik.setRefuseNext('txn-mempool-conflict');
  await assert.rejects(
    () => wallet.send({ to: RECIPIENT_ADDR, amount: 10_000n }),
    (err) =>
      err instanceof NativeTransactionRefusedError &&
      describeWalletFailure(err).kind === 'admission-conflict',
  );
  assert.equal((await wallet.listPendingSends()).length, 0);
  wallet.dispose();
});

test('ExternalCoinRecord + ExternalInputKeyResolver + storageExtension + Option-B Chronik adapter', async () => {
  const chronik = makeMockChronik();
  let resolverCalls = 0;
  let loadedExtra;
  const store = memoryLotusWalletStore();

  const wallet = new LotusWallet({
    descriptor: LOTUS_REGTEST,
    masterSeed: SEED,
    chronik,
    store,
    externalInputKeyResolver: async (coin) => {
      resolverCalls += 1;
      assert.equal(coin.metadata?.tag, 'custom-ext');
      return new Uint8Array(32).fill(0x07);
    },
    storageExtension: {
      onStateLoaded(extra) {
        loadedExtra = extra;
      },
      serializeExtra() {
        return { customKey: 'persisted-ok' };
      },
    },
  });

  await wallet.registerExternalCoin({
    txid: '33'.repeat(32),
    outIdx: 1,
    value: 40_000n,
    root: 'cc'.repeat(32),
    height: 15,
    metadata: { tag: 'custom-ext' },
  });

  const sent = await wallet.send({ to: RECIPIENT_ADDR, amount: 15_000n });
  assert.equal(sent.broadcast, true);
  assert.equal(resolverCalls, 1);

  // Reload from same store to verify storageExtension round-trip
  const wallet2 = new LotusWallet({
    descriptor: LOTUS_REGTEST,
    masterSeed: SEED,
    chronik,
    store,
    storageExtension: {
      onStateLoaded(extra) {
        loadedExtra = extra;
      },
    },
  });
  await wallet2.listPendingSends();
  assert.deepEqual(loadedExtra, { customKey: 'persisted-ok' });

  // Verify Option-B Chronik adapter maps errors cleanly
  const adapted = fromOptionBChronikClient({
    async broadcastTx() {
      const e = new Error('mempool reject');
      e.name = 'ChronikBroadcastRefusedError';
      throw e;
    },
    async tx() {
      return { block: { height: 10 } };
    },
    async block() {
      return { blockInfo: { hash: '00'.repeat(32), timestamp: 1700000000 } };
    },
    async blockchainInfo() {
      const e = new Error('expired');
      e.name = 'ChronikStaleSnapshotError';
      throw e;
    },
  });
  await assert.rejects(() => adapted.broadcast('00'), LotusBroadcastRefused);
  await assert.rejects(() => adapted.tipHeight(), LotusSnapshotExpired);
  assert.equal(await adapted.transactionState('aa'.repeat(32)), 'confirmed');

  wallet.dispose();
  wallet2.dispose();
});
