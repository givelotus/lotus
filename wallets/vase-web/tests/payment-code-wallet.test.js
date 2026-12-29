import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CoreProto, LotusProto } from '@givelotus/chronik-client';
import { createServer } from 'vite';
import { parseLiveRecipient } from '../src/live-payment.js';

const bytes = (fill) => new Uint8Array(32).fill(fill);

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const chronikMod = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const chainTypesMod = await server.ssrLoadModule('/src/lotus-wallet/chain-types.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const sdkMod = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    const walletCoreMod = await server.ssrLoadModule('@givelotus/wallet-core');
    const immatureMod = await server.ssrLoadModule('/src/immature-balance.js');
    await fn({ walletMod, chronikMod, chainTypesMod, networkMod, sdkMod, walletCoreMod, immatureMod });
  } finally {
    await server.close();
  }
}

test('LotusWallet derives type-2 payment codes, validates network boundaries, and rejects type-2 as a spend root', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot, parseLotusRecipient } = networkMod;
    const { LOTUS_REGTEST, LOTUS_TESTNET, decodeLotusPaymentCodeAddress, deriveLotusPaymentCodeKeys, encodeLotusPaymentCodeAddress } = sdkMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    const indexer = {
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
    };

    const regtestWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(41),
      indexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    const regtestCode = regtestWallet.getPaymentCodeAddress().raw;
    assert.match(regtestCode, /^rxpi1/);
    const decoded = decodeLotusPaymentCodeAddress(LOTUS_REGTEST, regtestCode);
    assert.equal(decoded.scanPublicKey.length, 32);
    assert.equal(decoded.spendPublicKey.length, 32);

    // parseRecipient accepts uppercase/lowercase current-network type-2 payment code
    assert.deepEqual(regtestWallet.parseRecipient(regtestCode.toUpperCase()), { raw: regtestCode });
    // Rejects corrupted checksum
    assert.equal(regtestWallet.parseRecipient(`${regtestCode.slice(0, -1)}q`), undefined);

    // Never treats a type-2 payment code as a spend root
    assert.throws(() => lotusAddressRoot('regtest', regtestCode), /not a spend destination/);

    // Rejects wrong-network payment code
    const testnetKeys = deriveLotusPaymentCodeKeys(bytes(42));
    const testnetCode = encodeLotusPaymentCodeAddress(LOTUS_TESTNET, testnetKeys.code);
    assert.match(testnetCode, /^txpi1/);
    assert.equal(regtestWallet.parseRecipient(testnetCode), undefined);
    assert.throws(() => parseLotusRecipient('testnet', regtestCode), /unavailable on/);
    testnetKeys.scanSecret.fill(0);
    testnetKeys.spendSecret.fill(0);
  });
});

test('LotusWallet estimates fee, enforces expectedFee, and sends 2-output (+ change) payment-code transactions', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod }) => {
    const { LotusWallet, LotusFeeChangedError } = walletMod;
    const { lotusAddressRoot } = networkMod;
    const { LOTUS_REGTEST, decodeLotusTransaction, deriveLotusPaymentCodeKeys, encodeLotusPaymentCodeAddress } = sdkMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    let firstAddress = '';
    let broadcasted = '';
    let stored = '';
    const indexer = {
      listUnspent: async (root) =>
        root === lotusAddressRoot('regtest', firstAddress)
          ? [{ txid: '22'.repeat(32), outIdx: 0, value: 10_000_000n, height: 1, coinbase: false }]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async (raw) => { broadcasted = raw; },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
    };
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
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
    const recipient = { raw: encodeLotusPaymentCodeAddress(LOTUS_REGTEST, receiverKeys.code) };
    const value = 2_000_000n;
    const quote = await wallet.estimateFee({ recipient, value });
    assert.ok(quote > 0n);

    // expectedFee mismatch throws LotusFeeChangedError before signing
    await assert.rejects(
      () => wallet.sendNative({ recipient, value, expectedFee: quote - 1n }),
      (err) => err instanceof LotusFeeChangedError && err.actualFee === quote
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

    const tx = decodeLotusTransaction(LOTUS_REGTEST, Uint8Array.from(Buffer.from(broadcasted, 'hex')));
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

test('LotusWallet recovers payment-code outputs, spends them, clears reorged targets, rejects spoofed multi-branch outputs, and works with attachImmatureBalanceTracker', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod, immatureMod }) => {
    const { LotusWallet, lotusStoreKey } = walletMod;
    const { lotusKeyhashDestination, lotusXOnlyKey, toHex } = networkMod;
    const { LOTUS_REGTEST, createLotusPaymentCodeOutputs, deriveLotusPaymentCodeKeys, lotusPaymentCodeNotificationTag } = sdkMod;
    const { attachImmatureBalanceTracker } = immatureMod;

    const checkpoint = { height: 0, hash: '33'.repeat(32) };
    const walletSeed = bytes(63);
    const keys = deriveLotusPaymentCodeKeys(walletSeed);
    const binding = { chainId: LOTUS_REGTEST.chainId, genesis: LOTUS_REGTEST.genesisHash };
    const oneTime = createLotusPaymentCodeOutputs(LOTUS_REGTEST, binding, keys.code, bytes(7), 3_000_000n);
    const vectors = JSON.parse(readFileSync(new URL('../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8'));
    assert.equal(vectors.schema, 'lotus/fee-vectors/11');
    const quote = vectors.rate_vectors.find((row) => row.name === 'regtest-launch-h=101');
    assert.ok(quote);
    const rates = {
      relayAtomsPerKcu: BigInt(quote.rate_per_kcu),
      floorAtomsPerKcu: BigInt(quote.floor_rate_per_kcu),
      dustLimitAtoms: BigInt(quote.dust_limit_atoms),
      height: 200,
    };
    const lifespan = {
      height: rates.height,
      targetBlockIntervalSeconds: 120,
      minBlocks: 1_000,
      maxBlocks: 21_024_000,
      rentAtomsPerBlockQ32: BigInt(quote.rent_per_block_q32),
    };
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
      expiry_height: '220',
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
      if (url.endsWith('/status')) {
        return new Response(JSON.stringify({
          ready: true,
          capabilities: { branches: true, outputs: true },
          binding: { chain_id: binding.chainId, genesis: binding.genesis },
        }));
      }
      const decodeBranch = (v) => (/^[0-9a-f]{64}$/i.test(v) ? v.toLowerCase() : Buffer.from(v, 'base64').toString('hex'));
      const query = JSON.parse(String(init?.body ?? '{}'));
      const queryBranches = (query.any_branch ?? []).map(decodeBranch);
      const items =
        queryBranches[0] === toHex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
          ? notifications
          : notifications.length > 0 && queryBranches.includes(toHex(oneTime.payment.branches[0]))
            ? [{ record: validOutput }, { record: spoofedMultiBranchOutput }]
            : [];
      return new Response(JSON.stringify({
        snapshot_token: snapshotToken,
        items,
        next_cursor: null,
        exhausted: true,
      }));
    };

    let firstAddressRoot = '';
    const immatureCoin = { txid: '99'.repeat(32), outIdx: 0, value: 5_000_000n, height: 150, coinbase: true };
    const paymentRoot = toHex(oneTime.payment.branches[0]);
    const nativeReceipt = { txid: validOutput.txid, outIdx: 1, value: 3_000_000n, height: 1, coinbase: false };
    const tokenReceipt = { ...nativeReceipt, outIdx: 2, value: 900_000_000n, tokenId: 'ab'.repeat(32) };
    const makeReader = () => ({
      snapshotIdentity: snapshotToken,
      listUnspent: async (root) => (root === firstAddressRoot ? [immatureCoin] : []),
      hasHistory: async () => false,
      listOutputs: async (root) => (root === paymentRoot ? [nativeReceipt, tokenReceipt] : []),
      tipHeight: async () => 200,
      feeRate: async () => rates,
      transactionState: async () => transactionState,
    });

    const indexer = {
      paymentCodeApi: { base: 'https://chronik.example', fetcher, rpcGenesisByteOrder: 'native' },
      readSnapshot: async () => makeReader(),
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => transactionState,
      broadcast: async (raw) => { broadcast = raw; },
      blockHash: async () => { blockHashCalls += 1; return checkpoint.hash; },
      tipHeight: async () => 200,
      feeRate: async () => rates,
      coinRenewalStatus: async () => ({ rates, lifespan }),
    };

    // Pre-seed a legacy v2 stored state without paymentCodeTargets to verify seamless migration
    let stored = JSON.stringify({
      version: 2,
      chainIdentifier: 'lotus-regtest',
      checkpoint,
      receiveIndex: 0,
      changeIndex: 0,
      pending: [],
      consumedInputs: [],
      sends: [],
    });
    let keyFormat = '';
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: walletSeed,
      indexer,
      checkpoint,
      storeFor: (firstAddress) => {
        firstAddressRoot = networkMod.lotusAddressRoot('regtest', firstAddress);
        keyFormat = lotusStoreKey({
          chainIdentifier: 'lotus-regtest',
          checkpointHash: checkpoint.hash,
          firstAddress,
        });
        return {
          load: () => stored || undefined,
          save: (text) => { stored = text; },
        };
      },
    });
    assert.match(keyFormat, /^frank:lotus-v2-wallet:v2:lotus-regtest:/);

    const tracker = attachImmatureBalanceTracker(wallet);

    // Only the valid 3_000_000n payment-code output is spendable; spoofed multi-branch is ignored;
    // immature coinbase (5_000_000n at height 150, tip 200) is tracked separately.
    assert.equal(await wallet.getBalance(), 3_000_000n);
    assert.equal(tracker.getImmatureBalance(), 5_000_000n);
    assert.deepEqual(wallet.coins().map((c) => c.origin), ['payment-code']);
    const transfers = await wallet.getNativeTransfers({ recoverConfirmedSends: true });
    assert.deepEqual(transfers.map(({ txid, value }) => ({ txid, value })), [
      { txid: validOutput.txid, value: 3_000_000n },
    ]);
    // When readSnapshot provides snapshotIdentity, blockHash(tip) is never called!
    assert.equal(blockHashCalls, 0);
    assert.equal(JSON.parse(stored).paymentCodeSnapshot, 'snap-1');
    assert.ok(!stored.includes('scanSecret'));
    assert.ok(!stored.includes('spendSecret'));

    assert.equal(wallet.coins()[0].expiryHeight, 220);
    const { plan } = await wallet.coinRenewalPlan();
    assert.equal(plan.due[0].expiry.expiryHeight, 220);
    assert.deepEqual(plan.transactions[0].inputs.map((coin) => coin.txid), [validOutput.txid]);

    for (const [index, badExpiry] of [undefined, '0', '9007199254740992'].entries()) {
      validOutput.expiry_height = badExpiry;
      snapshotToken = `snap-unavailable-${index}`;
      assert.equal(await wallet.getBalance(), 3_000_000n);
      assert.equal(wallet.coins()[0].expiryHeight, undefined);
      assert.deepEqual((await wallet.coinRenewalPlan()).plan.due, []);
    }

    // Spend the recovered payment-code coin to a standard address
    const recipient = lotusKeyhashDestination('regtest', lotusXOnlyKey(bytes(9))).address;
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

test('Vase follows same-tip payments and spends across both parts of paged branch reads', async () => {
  await withViteModules(async ({ walletMod, chronikMod, networkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { chronikLotusIndexer } = chronikMod;
    const { lotusAddressRoot, fromHex, toHex } = networkMod;
    const profile = {
      chainId: '01'.repeat(32), genesis: '02'.repeat(32),
      indexProfile: '03'.repeat(32), rpcOrder: 'native',
    };
    const checkpoint = { height: 1, hash: '04'.repeat(32) };
    const availableId = 0x10;
    const incomingId = 0x12;
    const outgoingId = 0x13;
    const pendingSpentId = 0x14;
    const id = fill => toHex(bytes(fill));
    let receiveRoot;
    let changeRoot;
    let observation = 'unconfirmed';
    const confirmedHeight = () => observation === 'confirmed' ? 201n : 200n;
    const snapshotToken = () => `tip-${confirmedHeight()}`;
    const currentStatus = () => observation === 'frozen' ? 1 : 0;
    const pending = () => observation === 'unconfirmed' || observation === 'frozen';
    const marker = () => pending() ? { txid: bytes(outgoingId), inputIndex: 1, txStatus: currentStatus() } : undefined;
    const match = (root, fill, value, height, extra = {}) => ({
      record: {
        ...LotusProto.LotusOutputRecord.decode(new Uint8Array()),
        txid: bytes(fill), value, branches: [fromHex(root)], paths: [{ indices: [0] }], tokenId: bytes(0),
        creation: height === undefined ? undefined : {
          blockId: bytes(5), txid: bytes(fill), txhash: bytes(fill), height, txIndex: 1,
        },
        txStatus: height === undefined ? currentStatus() : 2,
        ...extra,
      },
      matchingPositions: [0],
    });
    const pages = [];
    const indexer = chronikLotusIndexer({
      url: 'http://127.0.0.1:18443',
      nativeRead: profile,
      fetch: async (input, init) => {
        const url = new URL(input);
        const height = confirmedHeight();
        const snapshot = {
          chainId: bytes(1), genesis: bytes(2), profileId: bytes(3), tip: bytes(height === 200n ? 5 : 6),
          height, serviceEpoch: bytes(0x70).slice(0, 16), generation: 1n,
        };
        const coverage = { fromHeight: 0n, throughHeight: height, complete: true, scope: 'canonical_confirmed' };
        const view = { snapshotToken: snapshotToken(), snapshot, coverage };
        const proto = message => new Response(message.finish(), { headers: { 'content-type': 'application/x-protobuf' } });
        if (url.pathname.startsWith('/explorer/blocks/by-height/')) {
          const requested = BigInt(url.pathname.split('/').pop());
          return proto(LotusProto.LotusBlockResponse.encode({
            ...view,
            block: {
              summary: {
                blockId: requested === 1n ? bytes(4) : snapshot.tip, prevId: bytes(3),
                height: requested, time: 1n, size: 100n, txCount: 2, confirmations: 1n, status: 'confirmed',
              },
              headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
            },
          }));
        }
        assert.ok(['/branches/utxos', '/branches/outputs'].includes(url.pathname), url.pathname);
        assert.equal(url.searchParams.get('snapshot_token'), snapshotToken());
        const query = LotusProto.BranchQueryRequest.decode(init.body);
        const roots = query.anyBranch.map(toHex);
        const items = [];
        const unconfirmedItems = [];
        let nextCursor = '';
        if (roots.includes(receiveRoot)) {
          if (query.cursor) {
            items.push(match(receiveRoot, 0x16, 900_000n, 195n, { unconfirmedSpend: marker() }));
          } else {
            items.push(match(receiveRoot, availableId, 5_000_000n, 197n));
            if (query.pageSize > 1) {
              nextCursor = 'page-two';
              items.push(match(receiveRoot, 0x15, 700_000n, 196n, { unconfirmedSpend: marker() }));
              if (pending()) {
                unconfirmedItems.push(match(receiveRoot, incomingId, 1_250_000n));
                unconfirmedItems.push(match(receiveRoot, pendingSpentId, 200_000n, undefined, { unconfirmedSpend: marker() }));
                unconfirmedItems.push(match(receiveRoot, 0x17, 900n, undefined, { flags: 1, hasToken: true, tokenId: bytes(0x18) }));
              }
              if (observation === 'confirmed') items.push(match(receiveRoot, incomingId, 1_250_000n, 201n));
            }
          }
          if (query.pageSize > 1) pages.push([url.pathname, query.cursor || 'first', snapshotToken()]);
        }
        if (roots.includes(changeRoot) && !query.cursor && pending()) {
          unconfirmedItems.push(match(changeRoot, outgoingId, 50_000n));
        }
        return proto(LotusProto.BranchQueryResponse.encode({
          ...view, items, unconfirmedItems, exhausted: !nextCursor, nextCursor, postingReads: 0n, work: 0n,
        }));
      },
    });
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest', seed: bytes(47), indexer: { ...indexer, paymentCodeApi: undefined },
      checkpoint, storeFor: address => {
        receiveRoot = lotusAddressRoot('regtest', address);
        return memoryLotusWalletStore();
      },
    });
    const change = await wallet.receiveAddress({ purpose: 'change', index: 0 });
    changeRoot = lotusAddressRoot('regtest', change.address);
    const read = async () => ({
      balance: await wallet.balance(),
      utxos: await wallet.listUtxos(),
      activity: await wallet.getNativeTransfers({ recoverConfirmedSends: true }),
    });
    for (const status of ['unconfirmed', 'frozen']) {
      observation = status;
      const { balance, utxos, activity } = await read();
      assert.deepEqual(balance, { confirmed: 5_000_000n, unconfirmed: 1_300_000n,
        total: 6_300_000n, spendable: 6_300_000n, unit: 'atoms' });
      assert.deepEqual(utxos.map(coin => [coin.txid, coin.txStatus]), [
        [id(availableId), 'confirmed'], [id(incomingId), status], [id(outgoingId), status],
      ]);
      const incoming = activity.find(row => row.txid === id(incomingId));
      assert.deepEqual(incoming, {
        direction: 'received', txid: id(incomingId), state: 'pending', value: 1_250_000n, txStatus: status,
      });
      const outgoing = activity.find(row => row.txid === id(outgoingId));
      assert.deepEqual(outgoing, {
        direction: 'sent', txid: id(outgoingId), state: 'pending',
        value: 1_750_000n, txStatus: status, valueKind: 'net-wallet-debit',
      });
      assert.equal(await wallet.getTokenBalance(id(0x18)), 900n);
    }
    observation = 'removed';
    const { balance, utxos, activity } = await read();
    assert.equal(balance.spendable, 6_600_000n);
    assert.equal(balance.unconfirmed, 0n);
    assert.ok(!utxos.some(coin => coin.txid === id(incomingId)));
    assert.ok(!activity.some(row => [id(incomingId), id(outgoingId)].includes(row.txid)));
    assert.deepEqual(new Set(pages.map(page => page[2])), new Set(['tip-200']));
    for (const kind of ['utxos', 'outputs']) {
      assert.ok(pages.some(([path, cursor]) => path === `/branches/${kind}` && cursor === 'page-two'));
    }

    observation = 'confirmed';
    const mined = await read();
    assert.equal(mined.balance.confirmed, 7_850_000n);
    assert.equal(mined.balance.unconfirmed, 0n);
    assert.equal(mined.activity.filter(row => row.txid === id(incomingId)).length, 1);
    assert.equal(mined.activity.find(row => row.txid === id(incomingId)).height, 201);
    assert.equal(mined.utxos.find(coin => coin.txid === id(incomingId)).txStatus, 'confirmed');
  });
});

test('hosted Vase discovers reset-chain mining rewards and incoming payments', async (t) => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod, immatureMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { fromHex, toHex } = networkMod;
    const { blake3Hash, decodeLotusRawAddress, lengthPrefixed } = sdkMod;
    const registry = JSON.parse(readFileSync(new URL('../../../docs/lotus/network-profiles/v1.json', import.meta.url)));
    const profileId = registry.active_profiles.testnet;
    const profile = registry.profiles[profileId];
    const binding = {
      chainId: fromHex(profile.signing_chain_id_hex), genesis: fromHex(profile.genesis_chronik_hex),
      profileId: fromHex(profile.chronik_index_profile_id),
    };
    const rewardHeights = [11n, 18n, 19n];
    const rewardValue = 100_000_000n;
    const paymentValue = 25_000_000n;
    const paymentId = bytes(0x41);
    let tip = 19n;
    let paymentStatus = 0;
    let rewardRoot;
    const branchTag = new TextEncoder().encode('Lotus/branch');
    const proto = (type, body) => new Response(type.encode(body).finish(), {
      headers: { 'content-type': 'application/x-protobuf' },
    });
    const output = (txid, value, status, height, txIndex) => ({
      record: {
        ...LotusProto.LotusOutputRecord.decode(new Uint8Array()), txid, value, tokenId: bytes(0),
        branches: [fromHex(rewardRoot)], paths: [{ indices: [0] }], txStatus: status,
        ...(height !== undefined && { creation: { blockId: bytes(Number(height)), txid,
          txhash: txid, height, txIndex } }),
      },
      matchingPositions: [0],
    });
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input);
      const snapshot = { ...binding, tip: bytes(Number(tip)), height: tip, serviceEpoch: bytes(0x44).slice(0, 16), generation: 1n };
      const coverage = { fromHeight: 0n, throughHeight: tip, complete: true, scope: 'canonical_confirmed' };
      const view = { snapshot, coverage, snapshotToken: `tip-${tip}` };
      if (url.pathname.startsWith('/explorer/blocks/by-height/')) {
        const height = BigInt(url.pathname.split('/').pop());
        const blockOneChronik = profile.rpc_genesis_byte_order === 'reverse-native'
          ? fromHex(profile.block_1_rpc_hex).reverse() : fromHex(profile.block_1_rpc_hex);
        return proto(LotusProto.LotusBlockResponse, { ...view, block: { summary: {
          blockId: height === 1n ? blockOneChronik : bytes(Number(height)),
          prevId: binding.genesis, height, time: 1n, size: 134n, txCount: 2, confirmations: tip + 1n - height,
          status: 'confirmed',
        }, headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown' } });
      }
      if (url.pathname === '/status') return proto(LotusProto.LotusStatusResponse, {
        ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
        ready: true, binding, capabilities: { branches: true, outputs: true },
        indexedAnchor: { blockId: snapshot.tip, height: tip },
        authoritativeAnchor: { blockId: snapshot.tip, height: tip },
        serviceEpoch: snapshot.serviceEpoch, generation: 1n,
      });
      assert.ok(['/branches/outputs', '/branches/utxos'].includes(url.pathname), url.pathname);
      assert.equal(url.searchParams.get('snapshot_token'), view.snapshotToken);
      const query = LotusProto.BranchQueryRequest.decode(init.body);
      const match = !query.includeBurn && query.anyBranch.some(root => toHex(root) === rewardRoot);
      const items = match ? rewardHeights.map(height => output(bytes(Number(height)), rewardValue, 2, height, 0)) : [];
      if (match && paymentStatus === 2) items.push(output(paymentId, paymentValue, 2, tip, 1));
      return proto(LotusProto.BranchQueryResponse, { ...view, items, exhausted: true, nextCursor: '', postingReads: 0n, work: 0n,
        unconfirmedItems: match && paymentStatus !== 2 ? [output(paymentId, paymentValue, paymentStatus)] : [] });
    });
    const wallet = await LotusWallet.createForTestnet({
      profileId, chainId: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
      indexProfile: profile.chronik_index_profile_id, blockOne: profile.block_1_rpc_hex,
      chronikUrl: 'https://wallet.example', seed: bytes(0xa1), storeFor(address) {
        const decoded = decodeLotusRawAddress(address, profile.native_address_hrp);
        assert.ok(decoded.ok && decoded.value.destination.type === 1);
        // Compute the node's branch bytes independently of the wallet's selected descriptor.
        rewardRoot = toHex(blake3Hash(Uint8Array.of(...branchTag, 0, 0, ...lengthPrefixed(decoded.value.destination.program))));
        return memoryLotusWalletStore();
      },
    });
    const tracked = immatureMod.attachImmatureBalanceTracker(wallet);
    for (const [status, label] of [[0, 'unconfirmed'], [1, 'frozen']]) {
      paymentStatus = status;
      const balance = await wallet.balance();
      assert.equal(balance.confirmed, 0n);
      assert.equal(tracked.getImmatureBalance(), rewardValue * 3n);
      assert.equal(balance.unconfirmed, paymentValue);
      const activity = await wallet.getNativeTransfers({ recoverConfirmedSends: true });
      assert.deepEqual(activity.filter(row => row.maturing).map(row => row.height), rewardHeights.map(Number));
      assert.equal(activity.find(row => row.txid === toHex(paymentId))?.txStatus, label);
    }
    paymentStatus = 2;
    tip = 118n;
    const balance = await wallet.balance();
    assert.equal(balance.confirmed, rewardValue * 3n + paymentValue);
    assert.equal(balance.unconfirmed, 0n);
    assert.equal(tracked.getImmatureBalance(), 0n);
    const activity = await wallet.getNativeTransfers({ recoverConfirmedSends: true });
    assert.equal(activity.length, 4);
    assert.ok(activity.every(row => row.state === 'confirmed' && !row.maturing));
  });
});

test('Vase recovers a payment sent to its payment code from the native Chronik transport', async () => {
  await withViteModules(async ({ walletMod, chronikMod, networkMod, sdkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { chronikLotusIndexer } = chronikMod;
    const { fromHex, toHex } = networkMod;
    const { LOTUS_REGTEST, createLotusPaymentCodeOutputs, deriveLotusPaymentCodeKeys } = sdkMod;
    const seed = bytes(63);
    const keys = deriveLotusPaymentCodeKeys(seed);
    const binding = { chainId: LOTUS_REGTEST.chainId, genesis: LOTUS_REGTEST.genesisHash };
    const payment = createLotusPaymentCodeOutputs(LOTUS_REGTEST, binding, keys.code, bytes(7), 3_000_000n);
    const checkpoint = { height: 1, hash: '33'.repeat(32) };
    const base = 'https://chronik.example';
    const b64 = (value) => Buffer.from(value).toString('base64');
    const requestTokens = [];
    let phase = 'unconfirmed';
    const storage = memoryLotusWalletStore();
    const record = {
      txid: bytes(0x44), outIdx: 1, flags: 0, value: 3_000_000n,
      hasToken: false, tokenId: bytes(0), isBurn: false, hasState: false, stateRoot: bytes(0),
      branches: payment.payment.branches, paths: [{ indices: [0] }],
      isLegacy: false, legacyScript: new Uint8Array(), expiryHeight: 220n,
      creation: { blockId: bytes(0x11), txid: bytes(0x44), txhash: bytes(0xff), height: 200n, txIndex: 1 },
    };
    const notification = {
      ...record, outIdx: 0, flags: 2, value: 0n, isBurn: true,
      branches: payment.notification.branches, paths: [], expiryHeight: undefined,
    };
    const indexProfile = '55'.repeat(32);
    const fetcher = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/status') {
        const body = LotusProto.LotusStatusResponse.encode({
          ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
          ready: true,
          binding: { chainId: fromHex(binding.chainId), genesis: fromHex(binding.genesis), profileId: bytes(0x55) },
          capabilities: { branches: true, outputs: true },
          serviceEpoch: bytes(0x66).slice(0, 16), generation: 1n,
        }).finish();
        return new Response(body, { headers: { 'content-type': 'application/x-protobuf' } });
      }
      assert.equal(url.pathname, '/branches/outputs');
      requestTokens.push(url.searchParams.get('snapshot_token'));
      const protobuf = new Headers(init?.headers).get('content-type') === 'application/x-protobuf';
      const query = protobuf
        ? LotusProto.BranchQueryRequest.decode(init.body)
        : JSON.parse(init.body);
      const roots = protobuf ? query.anyBranch.map(toHex) : query.any_branch.map(root => Buffer.from(root, 'base64').toString('hex'));
      const includeBurn = protobuf ? query.includeBurn : query.include_burn;
      const output = includeBurn ? notification : record;
      assert.deepEqual(roots, [toHex(output.branches[0])]);
      if (protobuf) {
        const confirmed = phase === 'confirmed';
        const pending = phase === 'unconfirmed' || phase === 'frozen';
        const txStatus = phase === 'frozen' ? 1 : 0;
        const height = confirmed ? 201n : 200n;
        const body = LotusProto.BranchQueryResponse.encode({
          snapshotToken: confirmed ? 'mined-snapshot' : 'native-snapshot',
          snapshot: {
            chainId: fromHex(binding.chainId), genesis: fromHex(binding.genesis), profileId: bytes(0x55),
            tip: bytes(confirmed ? 0x12 : 0x11), height, serviceEpoch: bytes(0x66).slice(0, 16), generation: 1n,
          },
          coverage: { fromHeight: 0n, throughHeight: height, complete: true, scope: 'canonical_confirmed' },
          items: confirmed ? [{ record: { ...output, txStatus: 2 }, matchingPositions: [0] }] : [],
          unconfirmedItems: pending ? [{
            record: { ...output, creation: undefined, expiryHeight: undefined, txStatus },
            matchingPositions: [0],
          }] : [],
          nextCursor: '', exhausted: true, postingReads: 0n, work: 0n,
        }).finish();
        return new Response(body, { headers: { 'content-type': 'application/x-protobuf' } });
      }
      return Response.json({
        snapshot_token: 'native-snapshot', exhausted: true,
        items: [{ record: {
          txid: b64(output.txid), out_idx: output.outIdx, flags: output.flags, value: output.value.toString(),
          token_id: b64(output.tokenId), is_burn: output.isBurn, branches: output.branches.map(b64),
          paths: output.paths, expiry_height: output.expiryHeight?.toString(),
          creation: { height: output.creation.height.toString(), tx_index: output.creation.txIndex },
        } }],
      });
    };
    const { paymentCodeApi } = chronikLotusIndexer({
      url: base, fetch: fetcher, nativeRead: { ...binding, indexProfile, rpcOrder: 'reverse-native' },
    });
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest', seed, checkpoint, storeFor: () => storage,
      indexer: {
        paymentCodeApi, listUnspent: async () => [], listOutputs: async () => [], hasHistory: async () => false,
        transactionState: async () => 'unknown', broadcast: async () => undefined,
        blockHash: async () => checkpoint.hash, tipHeight: async () => 200,
      },
    });
    for (const status of ['unconfirmed', 'frozen']) {
      phase = status;
      const balance = await wallet.balance();
      assert.equal(balance.confirmed, 0n);
      assert.equal(balance.unconfirmed, 3_000_000n);
      assert.equal(wallet.coins()[0].origin, 'payment-code');
      assert.equal(wallet.coins()[0].txStatus, status);
      assert.equal(wallet.coins()[0].expiryHeight, undefined);
      assert.deepEqual(JSON.parse(storage.load()).paymentCodeTargets, []);
    }
    phase = 'removed';
    assert.equal((await wallet.balance()).spendable, 0n);
    assert.deepEqual(requestTokens, [null, 'native-snapshot', null, 'native-snapshot', null]);
    phase = 'confirmed';
    assert.equal(await wallet.getBalance(), 3_000_000n);
    assert.equal(wallet.coins()[0].expiryHeight, 220);
    assert.equal(JSON.parse(storage.load()).paymentCodeTargets.length, 1);
    assert.deepEqual(requestTokens.slice(-2), [null, 'mined-snapshot']);
    keys.scanSecret.fill(0);
    keys.spendSecret.fill(0);
  });
});

test('renewal scans payment-code inputs on the same confirmed view as the fee and lifespan', async () => {
  await withViteModules(async ({ walletMod, networkMod, sdkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { fromHex, toHex } = networkMod;
    const { LOTUS_REGTEST: chain, createLotusPaymentCodeOutputs, deriveLotusPaymentCodeKeys,
      decodeLotusTransaction, lotusTransactionIdentities } = sdkMod;
    const seed = bytes(63);
    const keys = deriveLotusPaymentCodeKeys(seed);
    const binding = { chainId: fromHex(chain.chainId), genesis: fromHex(chain.genesisHash), profileId: bytes(0x55) };
    const profile = { chainId: chain.chainId, genesisHash: chain.genesisHash, indexProfile: toHex(binding.profileId),
      rpcOrder: 'reverse-native', hash: chain.hash };
    const payment = createLotusPaymentCodeOutputs(chain, {
      chainId: chain.chainId, genesis: chain.genesisHash,
    }, keys.code, bytes(7), 3_000_000n);
    const checkpoint = { height: 1, hash: '33'.repeat(32) };
    const height = 700_000n;
    const creation = { blockId: bytes(0x30), txid: bytes(0x44), txhash: bytes(0xff), height: height - 2000n, txIndex: 1 };
    const record = { ...LotusProto.LotusOutputRecord.decode(new Uint8Array()), txid: creation.txid, outIdx: 1,
      value: 3_000_000n, tokenId: bytes(0), branches: payment.payment.branches, paths: [{ indices: [0] }],
      expiryHeight: height + 200n, creation };
    const notification = { ...record, outIdx: 0, flags: 2, value: 0n, isBurn: true,
      branches: payment.notification.branches, paths: [], expiryHeight: undefined };
    const view = (snapshotToken, tip) => ({ snapshotToken, snapshot: { ...binding, tip: bytes(tip), height,
      serviceEpoch: bytes(0x66).slice(0, 16), generation: 1n } });
    const beforePayment = view('before-payment', 0x11);
    const withPayment = view('with-payment', 0x12);
    const coverage = { fromHeight: 0n, throughHeight: height, complete: true, scope: 'canonical_confirmed' };
    const proto = (type, body) => new Response(Uint8Array.from(type.encode(body).finish()), {
      headers: { 'content-type': 'application/x-protobuf' },
    });
    const recoveryTokens = [];
    const broadcasts = [];
    let current = beforePayment;
    const fetch = async (input, init) => {
      const url = new URL(input);
      if (url.pathname === '/explorer/blocks/by-height/1') return proto(LotusProto.LotusBlockResponse, {
        ...current, coverage, block: { summary: { blockId: fromHex(checkpoint.hash), prevId: binding.genesis,
          height: 1n, time: 1n, size: 134n, txCount: 1, confirmations: height, status: 'confirmed' },
          headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown' },
      });
      if (url.pathname === '/status') {
        if (new Headers(init.headers).get('accept') === 'application/json') return Response.json({
          ready: true, capabilities: { branches: true, outputs: true },
          binding: { chain_id: chain.chainId, genesis: chain.genesisHash },
        });
        const anchor = { height, blockId: current.snapshot.tip };
        return proto(LotusProto.LotusStatusResponse, { ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
          ready: true, reason: 'ready', serviceEpoch: current.snapshot.serviceEpoch, generation: 1n, binding,
          capabilities: { branches: true, outputs: true },
          indexedAnchor: anchor, authoritativeAnchor: anchor, coverage,
          feeRate: { atomsPerKcu: 16_000n, floorAtomsPerKcu: 4_000n, height, blockId: anchor.blockId }, dustLimitAtoms: 546n,
          coinLifespan: { height, targetBlockIntervalSeconds: 120, minBlocks: 1000n, maxBlocks: 21_024_000n },
          rentAtomsPerBlockQ32: (1n << 32n).toString(),
        });
      }
      if (url.pathname === '/broadcast-tx') {
        const { rawTx } = CoreProto.BroadcastTxRequest.decode(init.body);
        const tx = decodeLotusTransaction(chain, rawTx);
        broadcasts.push(tx);
        return proto(CoreProto.BroadcastTxResponse, lotusTransactionIdentities(chain, tx));
      }
      assert.ok(['/branches/outputs', '/branches/utxos'].includes(url.pathname));
      const { anyBranch, includeBurn } = LotusProto.BranchQueryRequest.decode(init.body);
      const token = url.searchParams.get('snapshot_token');
      const output = includeBurn ? notification : record;
      const isRecovery = anyBranch.map(toHex).includes(toHex(output.branches[0]));
      let observed = current;
      let items = [];
      if (isRecovery) {
        recoveryTokens.push(token);
        // A scan without the original token sees the competing view with the payment.
        observed = token === beforePayment.snapshotToken ? beforePayment : withPayment;
        if (observed === withPayment) items = [{ record: output, matchingPositions: [0] }];
      } else assert.equal(token, current.snapshotToken);
      return proto(LotusProto.BranchQueryResponse, { ...observed, coverage, items, unconfirmedItems: [], nextCursor: '',
        exhausted: true, postingReads: 0n, work: 0n });
    };
    const store = memoryLotusWalletStore();
    const wallet = await LotusWallet.createForPinnedRegtest({ profile, seed, checkpoint,
      chronikUrl: 'http://127.0.0.1:18443', fetch, storeFor: () => store });

    assert.deepEqual((await wallet.renewCoins()).renewed, []);
    assert.deepEqual(broadcasts, []);
    assert.deepEqual(wallet.pendingSends(), []);
    assert.deepEqual(recoveryTokens, [beforePayment.snapshotToken]);
    assert.equal(JSON.parse(store.load()).paymentCodeSnapshot, beforePayment.snapshotToken);

    current = withPayment;
    assert.equal(await wallet.getBalance(), record.value);
    assert.equal((await wallet.renewCoins()).renewed.length, 1);
    const [firstRecoveryToken, ...updatedRecoveryTokens] = recoveryTokens;
    assert.equal(firstRecoveryToken, beforePayment.snapshotToken);
    assert.ok(updatedRecoveryTokens.length >= 2);
    assert.ok(updatedRecoveryTokens.every(token => token === withPayment.snapshotToken));
    assert.equal(JSON.parse(store.load()).paymentCodeSnapshot, withPayment.snapshotToken);
    assert.equal(broadcasts.length, 1);
    assert.deepEqual(broadcasts[0].inputs[0].prevTxid, record.txid);
    assert.equal(broadcasts[0].inputs[0].prevIndex, record.outIdx);
  });
});

test('parseLiveRecipient accepts valid type-2 payment codes in Node and rejects malformed or wrong-network codes', async () => {
  await withViteModules(async ({ sdkMod }) => {
    const {
      LOTUS_REGTEST,
      LOTUS_TESTNET,
      deriveLotusPaymentCodeKeys,
      encodeLotusPaymentCodeAddress,
    } = sdkMod;

    const regtestKeys = deriveLotusPaymentCodeKeys(bytes(51));
    const regtestCode = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, regtestKeys.code);
    const testnetKeys = deriveLotusPaymentCodeKeys(bytes(52));
    const testnetCode = encodeLotusPaymentCodeAddress(LOTUS_TESTNET, testnetKeys.code);

    // Valid lowercase and uppercase on matching networks
    assert.equal(parseLiveRecipient(regtestCode, LOTUS_REGTEST), regtestCode);
    assert.equal(parseLiveRecipient(`  ${regtestCode.toUpperCase()}  `, LOTUS_REGTEST), regtestCode);
    assert.equal(parseLiveRecipient(testnetCode, LOTUS_TESTNET), testnetCode);
    assert.equal(parseLiveRecipient(testnetCode.toUpperCase(), LOTUS_TESTNET), testnetCode);

    // Rejects wrong-network, mixed-case, and corrupted checksum
    assert.throws(() => parseLiveRecipient(testnetCode, LOTUS_REGTEST), /Enter a valid Lotus regtest address/);
    assert.throws(() => parseLiveRecipient(regtestCode, LOTUS_TESTNET), /Enter a valid Lotus testnet address/);
    assert.throws(
      () => parseLiveRecipient(`${regtestCode.slice(0, 6).toUpperCase()}${regtestCode.slice(6)}`, LOTUS_REGTEST),
      /Enter a valid Lotus regtest address/
    );
    const corrupted = `${regtestCode.slice(0, -1)}${regtestCode.endsWith('q') ? 'p' : 'q'}`;
    assert.throws(() => parseLiveRecipient(corrupted, LOTUS_REGTEST), /Enter a valid Lotus regtest address/);

    regtestKeys.scanSecret.fill(0);
    regtestKeys.spendSecret.fill(0);
    testnetKeys.scanSecret.fill(0);
    testnetKeys.spendSecret.fill(0);
  });
});

test('sendPaymentCode enforces maxFee, recoverPaymentCodeOutputs validates records strictly, sync deduplicates outpoints, and chronik translates 409 stale_snapshot', async () => {
  await withViteModules(async ({ walletMod, chronikMod, chainTypesMod, networkMod, sdkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { chronikLotusIndexer, LotusSnapshotExpired } = chronikMod;
    const { NativeFeeExceededError } = chainTypesMod;
    const { lotusAddressRoot } = networkMod;
    const {
      LOTUS_REGTEST,
      LOTUS_MAX_MONEY,
      createLotusPaymentCodeOutputs,
      deriveLotusPaymentCodeKeys,
      encodeLotusPaymentCodeAddress,
    } = sdkMod;

    // 1. Chronik paymentCodeApi.fetcher translates HTTP 409 stale_snapshot to LotusSnapshotExpired
    const staleIndexer = chronikLotusIndexer({
      url: 'https://chronik.example',
      fetch: async () => new Response(JSON.stringify({ error: { code: 'stale_snapshot' } }), { status: 409 }),
    });
    await assert.rejects(
      () => staleIndexer.paymentCodeApi.fetcher('https://chronik.example/branches/outputs'),
      (err) => err instanceof LotusSnapshotExpired
    );

    // 2. maxFee enforcement on sendPaymentCode
    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    let firstAddress = '';
    let broadcastCalled = false;
    const feeWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(61),
      indexer: {
        listUnspent: async (root) =>
          root === lotusAddressRoot('regtest', firstAddress)
            ? [{ txid: '22'.repeat(32), outIdx: 0, value: 10_000_000n, height: 1, coinbase: false }]
            : [],
        hasHistory: async () => false,
        listOutputs: async () => [],
        transactionState: async () => 'unknown',
        broadcast: async () => { broadcastCalled = true; },
        blockHash: async () => checkpoint.hash,
        tipHeight: async () => 200,
        feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
      },
      checkpoint,
      storeFor: (addr) => {
        firstAddress = addr;
        return memoryLotusWalletStore();
      },
    });
    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(62));
    const recipient = { raw: encodeLotusPaymentCodeAddress(LOTUS_REGTEST, receiverKeys.code) };
    await assert.rejects(
      () => feeWallet.sendNative({ recipient, value: 2_000_000n, maxFee: 1n }),
      (err) => err instanceof NativeFeeExceededError
    );
    assert.equal(broadcastCalled, false);
    receiverKeys.scanSecret.fill(0);
    receiverKeys.spendSecret.fill(0);

    // 3. Strict validation & outpoint deduplication in recoverPaymentCodeOutputs / sync
    const walletSeed = bytes(63);
    const keys = deriveLotusPaymentCodeKeys(walletSeed);
    const binding = { chainId: LOTUS_REGTEST.chainId, genesis: LOTUS_REGTEST.genesisHash };
    const created = createLotusPaymentCodeOutputs(LOTUS_REGTEST, binding, keys.code, bytes(64), 4_000_000n);
    const burnRoot = Buffer.from(created.notification.branches[0]).toString('hex');
    const payRoot = Buffer.from(created.payment.branches[0]).toString('hex');
    const dupTxid = 'aa'.repeat(32);

    const fetcher = async (url, init) => {
      if (url.endsWith('/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: {
              chain_id: LOTUS_REGTEST.chainId,
              genesis: LOTUS_REGTEST.genesisHash,
            },
          }),
        };
      }
      const body = JSON.parse(init?.body ?? '{}');
      const rawBranch = body.any_branch?.[0];
      const branch = rawBranch
        ? (/^[0-9a-f]{64}$/i.test(rawBranch) ? rawBranch.toLowerCase() : Buffer.from(rawBranch, 'base64').toString('hex'))
        : undefined;
      if (branch === burnRoot) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            snapshot_token: 'snap-strict',
            items: [{
              record: {
                txid: 'bb'.repeat(32),
                out_idx: '0',
                value: '0',
                flags: '0',
                is_burn: true,
                token_id: '00'.repeat(32),
                branches: created.notification.branches.map((b) => Buffer.from(b).toString('hex')),
                paths: [['0']],
                spend: null,
                creation: { height: '10', tx_index: '1' },
              },
            }],
            next_cursor: null,
            exhausted: true,
          }),
        };
      }
      if (branch === payRoot) {
        const makeRecord = (txid, out_idx, overrides = {}) => ({
          record: {
            txid,
            out_idx,
            value: '4000000',
            flags: '0',
            token_id: '00'.repeat(32),
            has_token: false,
            has_state: false,
            is_burn: false,
            branches: [payRoot],
            paths: [['0']],
            spend: null,
            creation: { height: '10', tx_index: '1' },
            ...overrides,
          },
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            snapshot_token: 'snap-strict',
            items: [
              // Valid output that ALSO appears in listUnspent (must be deduplicated)
              makeRecord(dupTxid, '0'),
              // Immature coinbase (height 150 at tip 200) -> rejected
              makeRecord('c1'.repeat(32), '0', { creation: { height: '150', tx_index: '0' } }),
              // Missing tx_index -> rejected (cannot bypass coinbase maturity)
              makeRecord('c2'.repeat(32), '0', { creation: { height: '150', tx_index: '' } }),
              // Height > tip -> rejected
              makeRecord('c3'.repeat(32), '0', { creation: { height: '201', tx_index: '1' } }),
              // Zero value -> rejected
              makeRecord('c4'.repeat(32), '0', { value: '0' }),
              // Value > LOTUS_MAX_MONEY -> rejected
              makeRecord('c5'.repeat(32), '0', { value: String(LOTUS_MAX_MONEY + 1n) }),
              // has_token / has_state / is_burn -> rejected
              makeRecord('c6'.repeat(32), '0', { has_token: true }),
              makeRecord('c7'.repeat(32), '0', { has_state: true }),
              makeRecord('c8'.repeat(32), '0', { is_burn: true }),
            ],
            next_cursor: null,
            exhausted: true,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ snapshot_token: 'snap-strict', items: [], next_cursor: null, exhausted: true }),
      };
    };

    let dedupFirstRoot = '';
    const dedupWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: walletSeed,
      indexer: {
        paymentCodeApi: { base: 'https://chronik.example', fetcher, rpcGenesisByteOrder: 'native' },
        readSnapshot: async () => ({
          snapshotIdentity: 'snap-strict',
          listUnspent: async (root) =>
            root === dedupFirstRoot
              ? [{ txid: dupTxid, outIdx: 0, value: 4_000_000n, height: 10, coinbase: false }]
              : [],
          hasHistory: async () => false,
          listOutputs: async () => [],
          tipHeight: async () => 200,
          feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
          transactionState: async () => 'unknown',
        }),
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
      storeFor: (addr) => {
        dedupFirstRoot = lotusAddressRoot('regtest', addr);
        return memoryLotusWalletStore();
      },
    });

    // Only the single deduplicated 4_000_000n coin is counted; all 8 invalid/immature records are rejected
    assert.equal(await dedupWallet.getBalance(), 4_000_000n);
    assert.equal(dedupWallet.coins().length, 1);

    keys.scanSecret.fill(0);
    keys.spendSecret.fill(0);
  });
});

test('LotusWallet satisfies @givelotus/wallet-core LotusWalletAdapter contract', async () => {
  await withViteModules(async ({ walletMod, walletCoreMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { assertValidWalletAdapter, isLotusWalletAdapter } = walletCoreMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(0x21),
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

    assertValidWalletAdapter(wallet);
    assert.equal(isLotusWalletAdapter(wallet), true);
    assert.equal(wallet.family, 'bitcoin');
    assert.equal(wallet.kind, 'lotus');
    assert.equal(wallet.metadata.caip2, 'bip122:lotus-regtest');
    const bal = await wallet.balance();
    assert.equal(bal.confirmed, 0n);
    assert.equal(bal.unit, 'atoms');
    const recv = await wallet.receiveAddress();
    assert.match(recv.address, /^rxpi1/);
    const hist = await wallet.history();
    assert.deepEqual(hist.items, []);
  });
});
