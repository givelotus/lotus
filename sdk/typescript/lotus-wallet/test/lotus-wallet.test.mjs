import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decodeLotusTransaction,
  encodeLotusAddress,
  LOTUS_REGTEST as NAKAMOTO_REGTEST,
  lotusBranchLeaf,
  lotusChainIdFromName,
  lotusKeyhashTemplate,
  lotusTransactionIdentities,
  verifyLotusSignature,
} from '@givelotus/nakamoto/lotus';
import {
  assertValidWalletAdapter,
  isLotusWalletAdapter,
} from '@givelotus/wallet-core';
import {
  DEFAULT_NATIVE_LOCK_PREFIX,
  DEFAULT_WALLET_STORAGE_PREFIX,
  defaultLotusTransactionSigner,
  deriveLotusLeadReceiveAddress,
  describeWalletFailure,
  fromOptionBChronikClient,
  LOTUS_MAINNET,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  lotusCommitmentOutput,
  lotusDescriptorForNetwork,
  lotusPaymentOutputs,
  lotusRecipientRoot,
  keyhashPaymentFee,
  LotusBroadcastRefused,
  LotusFeeChangedError,
  LotusFeeRateUnavailableError,
  LotusInsufficientFundsError,
  LotusSnapshotExpired,
  parseFeeTooLowRefusal,
  planLotusOutputs,
  lotusStoreKey,
  LotusWallet,
  memoryLotusWalletStore,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
} from '../dist/index.js';

const rates = (relayAtomsPerKcu) => ({ relayAtomsPerKcu, floorAtomsPerKcu: relayAtomsPerKcu / 4n, dustLimitAtoms: 546n });

const SEED = new Uint8Array(32).map((_, i) => (i + 1) & 0xff);
const RECIPIENT_ROOT = 'ab'.repeat(32);
const RECIPIENT_ADDR = encodeLotusAddress(NAKAMOTO_REGTEST, 0, Uint8Array.from(Buffer.from(RECIPIENT_ROOT, 'hex')));

function makeMockChronik(initialUtxosByRoot = {}) {
  const utxosByRoot = new Map(Object.entries(initialUtxosByRoot));
  const txStates = new Map();
  const broadcasts = [];
  let refuseNext = null;
  const fee = { rate: { ...rates(1_000n), height: 200 }, reads: 0 };

  return {
    broadcasts,
    txStates,
    fee,
    async feeRate() {
      fee.reads += 1;
      return fee.rate;
    },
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

  const leadTest = deriveLotusLeadReceiveAddress(LOTUS_TESTNET, SEED);
  const leadReg = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  assert.ok(leadTest.address.startsWith('txpi1'));
  assert.ok(leadReg.address.startsWith('rxpi1'));
  assert.equal(lotusRecipientRoot(LOTUS_TESTNET, leadTest.address), leadTest.root);
  assert.equal(lotusRecipientRoot(LOTUS_REGTEST, leadReg.address), leadReg.root);
  assert.throws(() => lotusRecipientRoot(LOTUS_TESTNET, leadReg.address), /Invalid Lotus recipient address/);

  const chronik = makeMockChronik();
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

test('wallet signing domains and genesis match the network profiles on every network', () => {
  const registry = JSON.parse(readFileSync(new URL(
    '../../../../docs/lotus/network-profiles/v1.json', import.meta.url,
  ), 'utf8'));
  for (const [network, descriptor] of Object.entries({
    mainnet: LOTUS_MAINNET, testnet: LOTUS_TESTNET, regtest: LOTUS_REGTEST,
  })) {
    const profile = registry.profiles[registry.signing_profiles[network]];
    const derived = lotusChainIdFromName(profile.signing_network_name);
    assert.equal(Buffer.from(derived).toString('hex'), profile.signing_chain_id_hex);
    assert.equal(descriptor.chainId, profile.signing_chain_id_hex);
    assert.equal(descriptor.genesisHash, profile.genesis_chronik_hex);
    assert.equal(descriptor.caip2, profile.caip2);
    assert.equal(descriptor.rpcGenesisByteOrder, profile.rpc_genesis_byte_order);
  }
  assert.equal(lotusDescriptorForNetwork('mainnet'), LOTUS_MAINNET);
  assert.match(deriveLotusLeadReceiveAddress(LOTUS_MAINNET, SEED).address, /^xpi1/);
  assert.equal(lotusRecipientRoot(LOTUS_MAINNET, RECIPIENT_ROOT), RECIPIENT_ROOT);
});

// lotusd cda82be7e1 src/test/data/fee_vectors.json "keyhash-payment-1in-2out": the coin of the
// x-only generator key is locked to this keyhash branch leaf under the node's "Lotus/" tags.
const NODE_GENERATOR_KEYHASH_LEAF = 'ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48';
const GENERATOR_KEYHASH = 'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7';

test('every descriptor commits under the node domain and refuses the retired one', async () => {
  const generator = encodeLotusAddress(NAKAMOTO_REGTEST, 1, Buffer.from(GENERATOR_KEYHASH, 'hex'));
  assert.equal(lotusRecipientRoot(LOTUS_REGTEST, generator), NODE_GENERATOR_KEYHASH_LEAF);
  const hash = { kind: 'blake3-tagged', tagPrefix: 'Lotus/' };
  const descriptor = {
    ...LOTUS_REGTEST,
    chainIdentifier: 'lotus-regtest-commitment-fixture',
    chainId: '12'.repeat(32),
    hash,
  };
  const chain = { ...NAKAMOTO_REGTEST, chainId: descriptor.chainId, hash: { ...hash } };
  const implicit = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const recovered = deriveLotusLeadReceiveAddress(descriptor, SEED);
  const branch = lotusBranchLeaf(chain, lotusKeyhashTemplate(recovered.xOnlyPubkey).script);
  assert.equal(recovered.address, implicit.address);
  assert.equal(recovered.root, implicit.root);
  assert.equal(recovered.root, Buffer.from(branch).toString('hex'));
  assert.equal(lotusRecipientRoot(descriptor, recovered.address), recovered.root);
  for (const tagPrefix of ['Lotus/v2/', 'Other/']) {
    assert.throws(
      () => deriveLotusLeadReceiveAddress({ ...descriptor, hash: { ...hash, tagPrefix } }, SEED),
      /Unsupported Lotus commitment domain/,
    );
  }

  const value = 100_000n;
  const chronik = makeMockChronik({
    [recovered.root]: [
      { txid: '11'.repeat(32), outIdx: 0, value, height: 10, coinbase: false },
    ],
  });
  const wallet = new LotusWallet({ descriptor, masterSeed: SEED, chronik });
  try {
    // The wallet has captured its commitment capability, which the caller cannot change in place.
    hash.tagPrefix = 'Lotus/v2/';
    const result = await wallet.send({ to: RECIPIENT_ADDR, amount: 30_000n });
    assert.equal(result.broadcast, true);
    assert.equal(chronik.broadcasts.length, 1);
    const tx = decodeLotusTransaction(chain, Uint8Array.from(Buffer.from(chronik.broadcasts[0], 'hex')));
    const ids = lotusTransactionIdentities(chain, tx);
    assert.equal(result.txid, Buffer.from(ids.txid).toString('hex'));
    assert.equal(tx.inputs[0].kind, 'spend');
    const [signature] = tx.inputs[0].witnesses[0].arguments;
    const coins = [{ value, branches: [branch], paths: [[0]] }];
    const target = { inputIndex: 0, witnessIndex: 0 };
    assert.equal(verifyLotusSignature(chain, tx, coins, target, signature, recovered.xOnlyPubkey), true);
    const retiredChain = { ...chain, hash: { kind: 'blake3-tagged', tagPrefix: 'Lotus/v2/' } };
    assert.equal(verifyLotusSignature(retiredChain, tx, coins, target, signature, recovered.xOnlyPubkey), false);
  } finally {
    wallet.dispose();
  }
});

test('the wallet rejects excess burn commitments before invoking its injected signer', async () => {
  const burn = (count) => ({
    kind: 'burn', value: 0n,
    branches: Array.from({ length: count }, (_, i) => i.toString(16).padStart(2, '0').repeat(32)),
  });
  const descriptors = [
    LOTUS_REGTEST,
    { ...LOTUS_REGTEST, transactionProfile: 'reset' },
    { ...LOTUS_REGTEST, hash: { kind: 'blake3-tagged', tagPrefix: 'Lotus/' } },
  ];
  for (const descriptor of descriptors) {
    const lead = deriveLotusLeadReceiveAddress(descriptor, SEED);
    const chronik = makeMockChronik({ [lead.root]: [
      { txid: '11'.repeat(32), outIdx: 0, value: 100_000n, height: 10, coinbase: false },
    ] });
    let signCount = 0;
    const wallet = new LotusWallet({ descriptor, masterSeed: SEED, chronik, txSigner: (params) => {
      signCount += 1;
      return defaultLotusTransactionSigner(params);
    } });
    try {
      await assert.rejects(() => wallet.sendOutputs({ outputs: [burn(5)] }), /branch commitments/);
      assert.equal(signCount, 0);
      assert.equal((await wallet.listPendingSends()).length, 0);
      const result = await wallet.sendOutputs({ outputs: [burn(4)], broadcastMode: 'external' });
      assert.equal(result.broadcast, false);
      assert.equal(signCount, 1);
    } finally {
      wallet.dispose();
    }
  }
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

test('transaction lookup uses the client hash order and supports older display-order clients', async () => {
  const digest = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const display = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100';
  const calls = [];
  const client = {
    async tx(hash) {
      calls.push(hash);
      return { block: { height: 10 } };
    },
  };
  const displayClient = fromOptionBChronikClient(client);
  const digestClient = fromOptionBChronikClient({ ...client, coreHashFromDigest: hash => hash });

  assert.equal(await displayClient.transactionState(digest), 'confirmed');
  assert.equal(await digestClient.transactionState(digest), 'confirmed');
  assert.deepEqual(calls, [display, digest]);
});

test('a broadcast reply must identify the signed payment in the selected core hash order', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const tip = { blockId: '02'.repeat(32), height: 200n };
  const reverse = (hash) => Buffer.from(hash, 'hex').reverse().toString('hex');
  for (const coreHashFromDigest of [undefined, hash => hash]) {
    const display = coreHashFromDigest ?? reverse;
    let sentDigest;
    let acknowledgement = 'wrong';
    const chronik = fromOptionBChronikClient({
      coreHashFromDigest,
      async branchUtxos(root) {
        return root === lead.root ? [{ txid: '01'.repeat(32), outIdx: 0, value: 1_000_000n, height: 10, coinbase: false }] : [];
      },
      async blockchainInfo() { return { tipHeight: 200, tipHash: tip.blockId }; },
      async status() {
        return {
          authoritativeAnchor: tip,
          binding: { chainId: LOTUS_REGTEST.chainId, genesis: LOTUS_REGTEST.genesisHash },
          dustLimitAtoms: 546n,
          feeRate: { atomsPerKcu: 1000n, floorAtomsPerKcu: 250n, height: tip.height },
        };
      },
      async broadcastTx(raw) {
        const transaction = decodeLotusTransaction(NAKAMOTO_REGTEST, Uint8Array.from(Buffer.from(raw, 'hex')));
        sentDigest = Buffer.from(lotusTransactionIdentities(NAKAMOTO_REGTEST, transaction).txid).toString('hex');
        return { txid: acknowledgement === 'wrong' ? 'ab'.repeat(32) : display(sentDigest) };
      },
    });
    const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });
    try {
      await assert.rejects(() => wallet.send({ to: RECIPIENT_ADDR, amount: 100_000n }), NativeTransactionSubmissionError);
      const [pending] = await wallet.listPendingSends();
      assert.equal(pending.txid, sentDigest);
      assert.equal(pending.spentOutpoints.length, 1);

      acknowledgement = 'correct';
      await chronik.broadcast(pending.rawHex, pending.txid);
      assert.equal(sentDigest, pending.txid);
    } finally {
      wallet.dispose();
    }
  }
});

const coin = (n, value) => ({
  txid: n.toString(16).padStart(2, '0').repeat(32),
  outIdx: 0,
  value,
  root: 'cd'.repeat(32),
  source: 'hd',
  branch: 0,
  index: 0,
  confirmed: true,
});
const pay = (value) => [{ kind: 'spendable', value, root: RECIPIENT_ROOT }];

// lotusd cda82be7e1: CheckNativeOutputMinimum (src/consensus/tx_verify.cpp) refuses a spendable
// output below dust_limit with bad-txns-vout-dust; MAX_TX_INPUTS (src/lotus_v2/transaction.h) is 256.
test('the planner refuses a spendable output the node would reject as dust', () => {
  const nodeRates = { ...rates(8_000n), dustLimitAtoms: 10_000n };
  assert.throws(
    () => planLotusOutputs([coin(1, 1_000_000n)], pay(9_999n), nodeRates),
    /below the dust limit/,
  );
  assert.equal(planLotusOutputs([coin(1, 1_000_000n)], pay(10_000n), nodeRates).totalOut, 10_000n);
  const commitment = lotusPaymentOutputs({ recipientRoot: RECIPIENT_ROOT, value: 10_000n, commitment: new Uint8Array(32) });
  assert.equal(planLotusOutputs([coin(1, 1_000_000n)], commitment, nodeRates).outputs.length, 2);
});

test('the planner stays within the node input limit and falls back to the largest coins', () => {
  const small = Array.from({ length: 300 }, (_, i) => ({ ...coin(i + 2, 1_000n), outIdx: i }));
  const plan = planLotusOutputs([...small, coin(1, 1_000_000n)], pay(100_000n), rates(8_000n));
  assert.equal(plan.selected.length, 1);
  assert.equal(plan.selected[0].value, 1_000_000n);
  assert.throws(
    () => planLotusOutputs(small, pay(100_000n), rates(8_000n)),
    LotusInsufficientFundsError,
  );
});

test('the planner prices each candidate at the published rate', () => {
  // 1 input, payment + change: C_tx = 940; at 8,000 atoms per 1,000 cost units that is 7,520 atoms.
  const withChange = planLotusOutputs([coin(1, 1_000_000n)], pay(100_000n), rates(8_000n));
  assert.equal(withChange.fee, 7_520n);
  assert.equal(withChange.fee, keyhashPaymentFee(1, 2, rates(8_000n)));
  assert.equal(withChange.change, 1_000_000n - 100_000n - 7_520n);

  // The fee follows the rate.
  assert.equal(planLotusOutputs([coin(1, 1_000_000n)], pay(100_000n), rates(1_000n)).fee, 940n);
  assert.equal(planLotusOutputs([coin(1, 1_000_000n)], pay(100_000n), rates(16_000n)).fee, 15_040n);

  // No change: the coin covers the amount and the one-output fee, and what is left is below dust.
  const oneOutput = keyhashPaymentFee(1, 1, rates(8_000n));
  const exact = planLotusOutputs([coin(1, 100_000n + oneOutput + 100n)], pay(100_000n), rates(8_000n));
  assert.equal(exact.change, 0n);
  assert.equal(exact.fee, oneOutput + 100n);

  // A second coin is priced as a two-input payment.
  const two = planLotusOutputs([coin(1, 60_000n), coin(2, 900_000n)], pay(100_000n), rates(8_000n));
  assert.equal(two.selected.length, 2);
  assert.equal(two.fee, keyhashPaymentFee(2, 2, rates(8_000n)));

  // A burn output is priced as a burn (no stored coin).
  const burn = planLotusOutputs(
    [coin(1, 1_000_000n)],
    lotusPaymentOutputs({ recipientRoot: RECIPIENT_ROOT, value: 100_000n, commitment: new Uint8Array(32) }),
    rates(8_000n),
  );
  assert.equal(
    burn.fee,
    keyhashPaymentFee(1, [{ bytes: 45 }, { bytes: 43, burn: true }, { bytes: 45 }], rates(8_000n)),
  );

  // Too little: the error carries the fee that was needed.
  assert.throws(
    () => planLotusOutputs([coin(1, 100_000n)], pay(99_000n), rates(8_000n)),
    (err) =>
      err instanceof LotusInsufficientFundsError &&
      err.fee === oneOutput &&
      err.amount === 99_000n &&
      err.available === 100_000n &&
      describeWalletFailure(err).kind === 'insufficient-funds',
  );
});

test('the planner respects the native input and output total limit', () => {
  const limit = 1n << 62n;
  const small = coin(1, 10_001n);
  const large = coin(2, limit);
  const rate = rates(8_000n);
  const plan = planLotusOutputs([small, large], pay(100_000n), rate);
  assert.deepEqual(plan.selected, [large]);
  assert.equal(plan.totalIn, limit);
  assert.equal(plan.fee, keyhashPaymentFee(1, 2, rate));
  assert.throws(() => planLotusOutputs([large], [...pay(limit), ...pay(1n)], rate), /output total/);
});

test('the wallet reads the rate from the node, for each quote and refuses to guess', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const chronik = makeMockChronik({
    [lead.root]: [{ txid: '33'.repeat(32), outIdx: 0, value: 1_000_000n, height: 10, coinbase: false }],
  });
  chronik.fee.rate = { ...rates(8_000n), height: 200 };
  const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });

  const estimate = await wallet.estimate({ to: RECIPIENT_ADDR, amount: 100_000n });
  assert.equal(estimate.fee, 7_520n);
  assert.equal(estimate.totalCost, 107_520n);
  assert.equal(estimate.estimatedSize, 287);
  const sent = await wallet.send({ to: RECIPIENT_ADDR, amount: 100_000n });
  assert.equal(sent.fee, 7_520n);
  const raw = Uint8Array.from(Buffer.from(chronik.broadcasts[0], 'hex'));
  const transaction = decodeLotusTransaction(NAKAMOTO_REGTEST, raw);
  assert.equal(raw.length, estimate.estimatedSize);
  assert.equal(transaction.outputs[0].value, 100_000n);
  assert.deepEqual(transaction.outputs[0].branches[0], Uint8Array.from(Buffer.from(RECIPIENT_ROOT, 'hex')));
  assert.equal(chronik.fee.reads, 2, 'estimate and send each read the published fees');

  // No rate published: nothing is planned, signed or reserved.
  const silent = makeMockChronik({
    [lead.root]: [{ txid: '34'.repeat(32), outIdx: 0, value: 1_000_000n, height: 10, coinbase: false }],
  });
  silent.fee.rate = undefined;
  const stuck = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik: silent });
  await assert.rejects(() => stuck.estimate({ to: RECIPIENT_ADDR, amount: 100_000n }), LotusFeeRateUnavailableError);
  await assert.rejects(() => stuck.send({ to: RECIPIENT_ADDR, amount: 100_000n }), LotusFeeRateUnavailableError);
  assert.equal((await stuck.listPendingSends()).length, 0);
  assert.equal(silent.broadcasts.length, 0);

  // An indexer with no feeRate method at all is the same case.
  const { feeRate: _omitted, ...legacy } = makeMockChronik();
  const old = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik: legacy });
  await assert.rejects(() => old.currentFeeRate(), LotusFeeRateUnavailableError);
  wallet.dispose();
  stuck.dispose();
  old.dispose();
});

test('a fee-too-low refusal releases the payment and re-quotes it at the refusing rate', async () => {
  assert.deepEqual(
    parseFeeTooLowRefusal('Broadcast failed: indexed-fee-too-low, required=15040 paid=7520 rate=16000'),
    { required: 15_040n, paid: 7_520n, rate: 16_000n },
  );
  assert.deepEqual(parseFeeTooLowRefusal('indexed-fee-too-low (required=9 paid=3 rate=2)'), {
    required: 9n,
    paid: 3n,
    rate: 2n,
  });
  assert.equal(parseFeeTooLowRefusal('txn-mempool-conflict'), undefined);
  assert.equal(parseFeeTooLowRefusal('indexed-fee-too-low'), undefined);
  assert.equal(parseFeeTooLowRefusal(undefined), undefined);

  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const chronik = makeMockChronik({
    [lead.root]: [{ txid: '35'.repeat(32), outIdx: 0, value: 1_000_000n, height: 10, coinbase: false }],
  });
  chronik.fee.rate = { ...rates(8_000n), height: 200 };
  const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });

  chronik.setRefuseNext('indexed-fee-too-low, required=15040 paid=7520 rate=16000');
  let requote;
  await assert.rejects(
    () => wallet.send({ to: RECIPIENT_ADDR, amount: 100_000n }),
    (err) => {
      requote = err;
      return err instanceof LotusFeeChangedError && err.refused === true;
    },
  );
  assert.equal(requote.actualFee, 15_040n);
  assert.equal((await wallet.listPendingSends()).length, 0, 'the refused payment is not left pending');
  assert.equal((await wallet.balance()).confirmed, 1_000_000n, 'its coin is spendable again');

  // The next attempt reads the rate again and goes through at the new fee.
  chronik.fee.rate = { ...rates(16_000n), height: 201 };
  const sent = await wallet.sendOutputs({ outputs: pay(100_000n), expectedFee: requote.actualFee });
  assert.equal(sent.fee, 15_040n);
  assert.equal(chronik.fee.reads, 3);
  assert.equal(chronik.broadcasts.length, 1);
  wallet.dispose();
});

test('the wallet makes coinbase funds available when the next block can spend them', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const mined = { txid: '55'.repeat(32), outIdx: 0, value: 1_000_000n, height: 101, coinbase: true };
  let tip = 199;
  const chronik = {
    ...makeMockChronik({ [lead.root]: [mined] }),
    async tipHeight() { return tip; },
  };
  const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });
  assert.equal((await wallet.balance()).confirmed, 0n);
  tip = 200;
  assert.equal((await wallet.balance()).confirmed, mined.value);
  const sent = await wallet.send({ to: RECIPIENT_ADDR, amount: 100_000n });
  assert.ok(sent.fee > 0n);
  assert.equal(chronik.broadcasts.length, 1);
  wallet.dispose();
});

test('the protobuf adapter reads a single confirmed inventory across wallet branches', async () => {
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const binding = { chainId: LOTUS_REGTEST.chainId, genesis: LOTUS_REGTEST.genesisHash, profileId: 'bc'.repeat(32) };
  const snapshot = { ...binding, tip: '21'.repeat(32), height: 200n, serviceEpoch: 'ec'.repeat(16), generation: 8n };
  const anchor = { blockId: snapshot.tip, height: snapshot.height };
  const status = {
    nodeUrl: 'https://index.example', ready: true, indexedAnchor: anchor, authoritativeAnchor: anchor,
    binding, serviceEpoch: snapshot.serviceEpoch, generation: snapshot.generation,
    coverage: { complete: true, fromHeight: 0n, throughHeight: snapshot.height },
  };
  const record = {
    txid: '01' + 'ab'.repeat(31), outIdx: 0, value: 1_000_000n,
    flags: 0, isLegacy: false, hasToken: false, hasState: false, isBurn: false,
    branches: [lead.root], paths: [[0]], creation: { height: 10n, txIndex: 1 }, expiryHeight: 1000n,
  };
  let pageSnapshot = snapshot;
  let pendingItems = [];
  let unconfirmedSpend;
  let opens = 0;
  let queries = 0;
  const client = {
    async status() { return status; },
    openSnapshot({ nodeUrl }) {
      assert.equal(nodeUrl, status.nodeUrl);
      opens++;
      return {
        async collectBranchUtxos({ anyBranch: [root] }) {
          queries++;
          const owned = root === lead.root
            ? [{ ...record, unconfirmedSpend }, { ...record, hasToken: true, outIdx: 1 }]
            : [];
          return { snapshot: pageSnapshot, items: owned.map(record => ({ record })),
            unconfirmedItems: root === lead.root ? pendingItems : [] };
        },
        async collectBranchOutputs() {
          return { snapshot: pageSnapshot, items: [{ record: {
            ...record, expiryHeight: undefined,
            spend: { transaction: { txid: '02' + 'cd'.repeat(31), height: 199n }, expired: true },
          } }] };
        },
      };
    },
    async blockchainInfo() { assert.fail('wallet inventory must use the pinned index height'); },
  };
  const chronik = fromOptionBChronikClient(client);
  const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });
  assert.equal((await wallet.balance()).confirmed, record.value);
  assert.equal(opens, 1);
  assert.ok(queries > 1, 'receive and change branches share the same session');
  const [owned] = await wallet.listSpendableCoins();
  assert.equal(owned.txid, record.txid);
  assert.equal(owned.expiryHeight, 1000, 'renewal planners need the pinned expiry of the wallet coin');
  assert.deepEqual(await chronik.listUnspent(lead.root), [{
    txid: record.txid, outIdx: 0, value: record.value, height: 10, coinbase: false,
    expiryHeight: 1000, txStatus: 'confirmed',
  }]);
  const [spent] = await chronik.listOutputs(lead.root);
  assert.deepEqual(spent.spentBy, { txid: '02' + 'cd'.repeat(31), height: 199, expired: true });
  assert.equal(spent.expiryHeight, undefined);
  const pending = { ...record, txid: 'ab'.repeat(32), creation: undefined, txStatus: 'unconfirmed' };
  pendingItems = [{ record: pending }];
  unconfirmedSpend = { txid: pending.txid, inputIndex: 0, txStatus: 'unconfirmed' };
  const [available] = await wallet.listSpendableCoins();
  assert.equal(available.txid, pending.txid);
  assert.equal(available.txStatus, 'unconfirmed');
  assert.equal(available.confirmed, false);
  assert.equal(available.height, undefined);
  assert.equal((await wallet.balance()).confirmed, 0n);
  pendingItems = [{ record: { ...pending, txStatus: 'frozen' } }];
  assert.equal((await wallet.listSpendableCoins())[0].txStatus, 'frozen');
  pendingItems = [];
  unconfirmedSpend = undefined;
  pageSnapshot = { ...snapshot, generation: 9n };
  await assert.rejects(() => wallet.balance(), LotusSnapshotExpired);
  pageSnapshot = snapshot;
  status.coverage.complete = false;
  await assert.rejects(() => wallet.balance(), /confirmed index is not ready/);
  status.coverage.complete = true;
  status.binding = { ...binding, chainId: 'ff'.repeat(32) };
  await assert.rejects(() => wallet.balance(), /different chain/);
  status.binding = { ...binding, genesis: 'ff'.repeat(32) };
  pageSnapshot = { ...snapshot, genesis: status.binding.genesis };
  const calls = queries;
  await assert.rejects(() => wallet.balance(), /different chain/);
  assert.equal(queries, calls, 'a matching signing ID is insufficient to query a different genesis');
  wallet.dispose();
});

test('native wallet estimates and payments use the quote from the confirmed coin snapshot', async () => {
  const vectors = JSON.parse(readFileSync(new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8'));
  assert.equal(vectors.schema, 'lotus/fee-vectors/11');
  const payment = vectors.vectors.find(({ name, scenario }) => name === 'keyhash-payment-1in-2out' && scenario === 'I=1');
  const quote = vectors.rate_vectors.find(({ name }) => name === 'regtest-launch-h=101');
  const lead = deriveLotusLeadReceiveAddress(LOTUS_REGTEST, SEED);
  const binding = { chainId: LOTUS_REGTEST.chainId, genesis: LOTUS_REGTEST.genesisHash, profileId: 'bc'.repeat(32) };
  const snapshot = { ...binding, tip: '12'.repeat(32), height: 101n, serviceEpoch: 'ac'.repeat(16), generation: 1n };
  const anchor = { blockId: snapshot.tip, height: snapshot.height };
  const firstStatus = {
    nodeUrl: 'http://127.0.0.1', ready: true, indexedAnchor: anchor, authoritativeAnchor: anchor,
    binding, serviceEpoch: snapshot.serviceEpoch, generation: snapshot.generation,
    coverage: { complete: true, fromHeight: 0n, throughHeight: snapshot.height },
    feeRate: {
      atomsPerKcu: BigInt(quote.rate_per_kcu), floorAtomsPerKcu: BigInt(quote.floor_rate_per_kcu), height: snapshot.height,
    },
    dustLimitAtoms: BigInt(quote.dust_limit_atoms),
  };
  const replacement = { blockId: '34'.repeat(32), height: snapshot.height };
  const replacementStatus = {
    ...firstStatus, indexedAnchor: replacement, authoritativeAnchor: replacement, generation: 2n,
    feeRate: { ...firstStatus.feeRate, atomsPerKcu: firstStatus.feeRate.atomsPerKcu * 2n },
  };
  const coin = {
    txid: '50'.repeat(32), outIdx: 0, value: 1_000_000n, flags: 0,
    isLegacy: false, hasToken: false, hasState: false, isBurn: false,
    branches: [lead.root], paths: [[0]], creation: { height: 10n, txIndex: 1 },
  };
  const broadcasts = [];
  let status = firstStatus;
  let statuses = 0;
  const chronik = fromOptionBChronikClient({
    async status() { statuses++; return status; },
    openSnapshot() {
      return {
        async collectBranchUtxos({ anyBranch: [root] }) {
          status = replacementStatus;
          return { snapshot, items: root === lead.root ? [{ record: coin }] : [] };
        },
      };
    },
    coreHashFromDigest: digest => digest,
    async broadcastTx(raw) {
      const bytes = Uint8Array.from(Buffer.from(raw, 'hex'));
      broadcasts.push(bytes);
      const transaction = decodeLotusTransaction(NAKAMOTO_REGTEST, bytes);
      return { txid: Buffer.from(lotusTransactionIdentities(NAKAMOTO_REGTEST, transaction).txid).toString('hex') };
    },
  });
  const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });
  const request = { to: RECIPIENT_ADDR, amount: 100_000n };
  try {
    const estimate = await wallet.estimate(request);
    assert.equal(estimate.fee, BigInt(payment.relay_fee_atoms));
    assert.equal(estimate.estimatedSize, payment.size_bytes);
    assert.equal(statuses, 1);

    status = { ...firstStatus, feeRate: undefined };
    await assert.rejects(() => wallet.send(request), LotusFeeRateUnavailableError);
    assert.equal((await wallet.listPendingSends()).length, 0);
    assert.equal(broadcasts.length, 0);
    assert.equal(statuses, 2);

    status = { ...firstStatus, feeRate: { ...firstStatus.feeRate, blockId: replacement.blockId } };
    await assert.rejects(() => wallet.send(request), LotusFeeRateUnavailableError);
    assert.equal(broadcasts.length, 0);
    assert.equal(statuses, 3);

    status = firstStatus;
    const sent = await wallet.send(request);
    assert.equal(sent.fee, BigInt(payment.relay_fee_atoms));
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0].length, payment.size_bytes);
    assert.equal(statuses, 4);
  } finally {
    wallet.dispose();
  }
});

test('fromOptionBChronikClient uses fee and rent only at a complete authoritative tip', async () => {
  const vectors = JSON.parse(readFileSync(new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8'));
  assert.equal(vectors.schema, 'lotus/fee-vectors/11');
  const row = vectors.rate_vectors.find(({ name }) => name === 'regtest-launch-h=101');
  const feeRate = {
    atomsPerKcu: BigInt(row.rate_per_kcu),
    floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
    height: 101n,
  };
  const status = {
    feeRate,
    dustLimitAtoms: BigInt(row.dust_limit_atoms),
    authoritativeAnchor: { blockId: 'ab'.repeat(32), height: 101n },
    coinLifespan: { height: 101n, targetBlockIntervalSeconds: 120, minBlocks: 10n, maxBlocks: 1000n },
    rentAtomsPerBlockQ32: row.rent_per_block_q32,
  };
  const base = {
    broadcastTx: async () => undefined,
    tx: async () => ({}),
    block: async () => ({ blockInfo: { hash: '00'.repeat(32) } }),
    blockchainInfo: async () => ({ tipHeight: 1, tipHash: '00'.repeat(32) }),
  };
  const withStatus = (reply) => fromOptionBChronikClient({ ...base, status: async () => reply });
  const expectedRates = {
    relayAtomsPerKcu: feeRate.atomsPerKcu,
    floorAtomsPerKcu: feeRate.floorAtomsPerKcu,
    dustLimitAtoms: status.dustLimitAtoms,
    height: 101,
  };
  assert.deepEqual(await withStatus(status).feeRate(), expectedRates);
  const blockId = status.authoritativeAnchor.blockId;
  assert.deepEqual(await withStatus({ ...status, feeRate: { ...feeRate, blockId } }).feeRate(), {
    ...expectedRates, blockId,
  });
  const expectedLifespan = {
    height: 101,
    targetBlockIntervalSeconds: 120,
    minBlocks: 10,
    maxBlocks: 1000,
    rentAtomsPerBlockQ32: BigInt(row.rent_per_block_q32),
  };
  const { chainId, genesisHash } = LOTUS_REGTEST;
  const binding = { chainId, genesis: genesisHash };
  for (const quotedBinding of [
    undefined,
    { ...binding, chainId: 'ff'.repeat(32) },
    { ...binding, genesis: 'ff'.repeat(32) },
  ]) {
    const chronik = withStatus({ ...status, binding: quotedBinding });
    const wallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik });
    await assert.rejects(() => wallet.currentFeeRate(), LotusFeeRateUnavailableError);
    assert.equal(await chronik.coinRenewalStatus(chainId, genesisHash), undefined);
    wallet.dispose();
  }
  const boundChronik = withStatus({ ...status, binding });
  const boundWallet = new LotusWallet({ descriptor: LOTUS_REGTEST, masterSeed: SEED, chronik: boundChronik });
  assert.deepEqual(await boundWallet.currentFeeRate(), expectedRates);
  assert.deepEqual(await boundChronik.coinRenewalStatus(chainId, genesisHash), {
    rates: expectedRates, lifespan: expectedLifespan,
  });
  boundWallet.dispose();
  let reads = 0;
  const advancingTip = fromOptionBChronikClient({
    ...base,
    status: async () => ++reads === 1 ? status : { ...status, authoritativeAnchor: { ...status.authoritativeAnchor, height: 102n } },
  });
  assert.deepEqual(await advancingTip.coinRenewalStatus(), { rates: expectedRates, lifespan: expectedLifespan });
  assert.equal(reads, 1);
  assert.deepEqual(await withStatus(status).coinLifespan(), expectedLifespan);
  for (const reply of [
    { ...status, authoritativeAnchor: { ...status.authoritativeAnchor, height: 102n } },
    { ...status, authoritativeAnchor: { ...status.authoritativeAnchor, blockId: 'ab'.repeat(31) } },
    { ...status, authoritativeAnchor: undefined },
    { ...status, feeRate: { ...feeRate, blockId: 'cd'.repeat(32) } },
    { ...status, feeRate: { ...feeRate, blockId: 'ab'.repeat(31) } },
    { ...status, feeRate: { ...feeRate, floorAtomsPerKcu: feeRate.atomsPerKcu + 1n } },
  ]) {
    assert.equal(await withStatus(reply).feeRate(), undefined);
    assert.equal(await withStatus(reply).coinLifespan(), undefined);
    assert.equal(await withStatus(reply).coinRenewalStatus(), undefined);
  }
  const oldLifespan = withStatus({ ...status, coinLifespan: { ...status.coinLifespan, height: 100n } });
  assert.equal(await oldLifespan.coinLifespan(), undefined);
  assert.equal(await oldLifespan.coinRenewalStatus(), undefined);
  assert.deepEqual(await oldLifespan.feeRate(), expectedRates);
  assert.equal(await withStatus({}).feeRate(), undefined);
  assert.equal(await fromOptionBChronikClient(base).feeRate(), undefined);
  assert.equal(await fromOptionBChronikClient(base).coinRenewalStatus(), undefined);
});
