import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidWalletAdapter,
  isLotusV2WalletAdapter,
} from '@givelotus/wallet-core';
import {
  DEFAULT_NATIVE_LOCK_PREFIX,
  DEFAULT_WALLET_STORAGE_PREFIX,
  deriveLotusLeadReceiveAddress,
  describeWalletFailure,
  fromOptionBChronikClient,
  LOTUS_V2_MAINNET,
  LOTUS_V2_REGTEST,
  LOTUS_V2_TESTNET,
  lotusCommitmentOutput,
  lotusPaymentOutputs,
  LotusV2BroadcastRefused,
  LotusV2SnapshotExpired,
  lotusV2StoreKey,
  LotusV2Wallet,
  memoryLotusV2WalletStore,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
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
        throw new LotusV2BroadcastRefused(r);
      }
      broadcasts.push(rawHex);
    },
  };
}

test('ChainWalletAdapter conformance, brand-neutral keys, and pure commitment outputs', async () => {
  assert.equal(DEFAULT_WALLET_STORAGE_PREFIX.startsWith('givelotus:'), true);
  assert.equal(DEFAULT_NATIVE_LOCK_PREFIX.startsWith('givelotus:'), true);
  assert.equal(
    lotusV2StoreKey({ chainIdentifier: 'lotus-mainnet', leadAddress: 'xpi1abc' }).startsWith(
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

  const leadMain = deriveLotusLeadReceiveAddress(LOTUS_V2_MAINNET, SEED);
  const leadTest = deriveLotusLeadReceiveAddress(LOTUS_V2_TESTNET, SEED);
  const leadReg = deriveLotusLeadReceiveAddress(LOTUS_V2_REGTEST, SEED);
  assert.ok(leadMain.address.startsWith('xpi1'));
  assert.ok(leadTest.address.startsWith('txpi1'));
  assert.ok(leadReg.address.startsWith('rxpi1'));

  const chronik = makeMockChronik();
  const wallet = new LotusV2Wallet({
    descriptor: LOTUS_V2_REGTEST,
    masterSeed: SEED,
    chronik,
  });
  assert.equal(wallet.family, 'bitcoin');
  assert.equal(wallet.kind, 'lotus-v2');
  assert.equal(isLotusV2WalletAdapter(wallet), true);
  assert.doesNotThrow(() => assertValidWalletAdapter(wallet));
  wallet.dispose();
});

test('Unconfirmed change chaining (PendingChangeOutput) across consecutive sends', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_V2_REGTEST, SEED);
  const chronik = makeMockChronik({
    [lead.root]: [
      { txid: '11'.repeat(32), outIdx: 0, value: 100_000n, height: 10, coinbase: false },
    ],
  });

  const events = [];
  const wallet = new LotusV2Wallet({
    descriptor: LOTUS_V2_REGTEST,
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
  const lead = deriveLotusLeadReceiveAddress(LOTUS_V2_REGTEST, SEED);
  const chronik = makeMockChronik({
    [lead.root]: [
      { txid: '22'.repeat(32), outIdx: 0, value: 50_000n, height: 10, coinbase: false },
    ],
  });
  const store = memoryLotusV2WalletStore();
  const wallet = new LotusV2Wallet({
    descriptor: LOTUS_V2_REGTEST,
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
  const store = memoryLotusV2WalletStore();

  const wallet = new LotusV2Wallet({
    descriptor: LOTUS_V2_REGTEST,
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
  const wallet2 = new LotusV2Wallet({
    descriptor: LOTUS_V2_REGTEST,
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
  await assert.rejects(() => adapted.broadcast('00'), LotusV2BroadcastRefused);
  await assert.rejects(() => adapted.tipHeight(), LotusV2SnapshotExpired);
  assert.equal(await adapted.transactionState('aa'.repeat(32)), 'confirmed');

  wallet.dispose();
  wallet2.dispose();
});
