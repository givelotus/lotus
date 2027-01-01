import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LotusProto } from '@givelotus/chronik-client';
import { startVite } from './vite-server.mjs';
import { MAX_NATIVE_BRANCH_ROOTS, validBranchQuery } from '../scripts/branch-query.mjs';

const bytes = (fill) => new Uint8Array(32).fill(fill);
const CHECKPOINT = { height: 0, hash: '11'.repeat(32) };
const GENESIS = '22'.repeat(32);
const TIP_HASH = '33'.repeat(32);
const SNAPSHOT_TOKEN = 'snap-batch-test-1';
const PROFILE_ID = 'bb'.repeat(32);

async function withViteModules(fn) {
  const server = await startVite();
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const chronikMod = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const immatureMod = await server.ssrLoadModule('/src/immature-balance.js');
    await fn({ walletMod, chronikMod, immatureMod });
  } finally {
    await server.close();
  }
}

function txidFor(tag) {
  return tag.toString(16).padStart(64, '0');
}

function hexToBytes(hex) {
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

function bytesToHex(u8) {
  return Buffer.from(u8).toString('hex');
}

test('LotusWallet.sync and history scan receive/change roots concurrently instead of sequentially and return identical coins/balances', async () => {
  await withViteModules(async ({ walletMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const seed = bytes(73);

    // Derive expected roots using a fresh wallet with an empty indexer
    const probeStore = memoryLotusWalletStore();
    const probeIndexer = {
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async () => CHECKPOINT.hash,
      tipHeight: async () => 500,
    };
    const probe = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer: probeIndexer,
      checkpoint: CHECKPOINT,
      storeFor: () => probeStore,
    });

    // Discover 6 receive addresses (0..5) and 40 change addresses (0..39)
    // Plus receive index 6 and 7 are paid during sync so receiveIndex advances 6 -> 8
    const receiveUsedCount = 6;
    const changeUsedCount = 40;
    const receiveRoots = Array.from({ length: receiveUsedCount + 3 }, (_, i) => probe.rootAt(0, i));
    const changeRoots = Array.from({ length: changeUsedCount + 1 }, (_, i) => probe.rootAt(1, i));
    const historyRoots = new Set([
      ...receiveRoots.slice(0, receiveUsedCount),
      ...changeRoots.slice(0, changeUsedCount),
    ]);

    const availableByRoot = new Map([
      [receiveRoots[0], [
        { txid: txidFor(101), outIdx: 0, value: 500_000n, height: 100, coinbase: false },
        // Immature coinbase at height 450 with tip 500 (500 + 1 - 450 = 51 < 100) must be excluded
        { txid: txidFor(102), outIdx: 0, value: 260_000_000n, height: 450, coinbase: true },
      ]],
      [receiveRoots[3], [
        { txid: txidFor(103), outIdx: 1, value: 120_000n, height: 110, coinbase: false, tokenId: 'aa'.repeat(32) },
      ]],
      // Receive index 6 (current shown receiveIndex) and 7 are paid -> should advance receiveIndex to 8
      [receiveRoots[6], [
        { txid: txidFor(104), outIdx: 0, value: 75_000n, height: 120, coinbase: false },
      ]],
      [receiveRoots[7], [
        { txid: txidFor(105), outIdx: 0, value: 25_000n, height: 121, coinbase: false },
      ]],
      [changeRoots[5], [
        { txid: txidFor(201), outIdx: 0, value: 300_000n, height: 130, coinbase: false },
      ]],
      [changeRoots[39], [
        { txid: txidFor(202), outIdx: 2, value: 400_000n, height: 140, coinbase: false },
      ]],
      // Pending unconfirmed change at changeIndex (index 40)
      [changeRoots[40], [
        { txid: txidFor(203), outIdx: 1, value: 50_000n, txStatus: 'unconfirmed' },
      ]],
    ]);

    let syncInFlight = 0;
    let syncMaxInFlight = 0;
    let historyInFlight = 0;
    let historyMaxInFlight = 0;

    const indexer = {
      snapshotIdentity: 'snap-concurrent-1',
      hasHistory: async (root) => historyRoots.has(root),
      listUnspent: async (root) => (availableByRoot.get(root) ?? []).filter((c) => 'height' in c),
      listAvailable: async (root) => {
        syncInFlight += 1;
        syncMaxInFlight = Math.max(syncMaxInFlight, syncInFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        syncInFlight -= 1;
        return availableByRoot.get(root) ?? [];
      },
      listOutputs: async (root) => (availableByRoot.get(root) ?? []).filter((c) => 'height' in c),
      listObservedOutputs: async (root) => {
        historyInFlight += 1;
        historyMaxInFlight = Math.max(historyMaxInFlight, historyInFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        historyInFlight -= 1;
        return availableByRoot.get(root) ?? [];
      },
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async () => CHECKPOINT.hash,
      tipHeight: async () => 500,
    };

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer,
      checkpoint: CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    });

    const balance = await wallet.balance();
    // Prove UTXO scan executed concurrently (not strictly sequential maxInFlight === 1)
    assert.ok(
      syncMaxInFlight > 1,
      `expected concurrent UTXO scan (maxInFlight > 1), got maxInFlight=${syncMaxInFlight}`
    );
    assert.ok(
      syncMaxInFlight <= 16,
      `expected bounded UTXO scan concurrency (<= 16), got maxInFlight=${syncMaxInFlight}`
    );

    // Byte-identical native XPI balance: 1_300_000n confirmed + 50_000n unconfirmed = 1_350_000n spendable/total
    // (excludes immature coinbase 260_000_000n and token UTXO 120_000n)
    assert.deepEqual(balance, {
      confirmed: 1_300_000n,
      unconfirmed: 50_000n,
      spendable: 1_350_000n,
      total: 1_350_000n,
      unit: 'atoms',
    });

    // Receive index advanced from 6 -> 8 because receive 6 and 7 had confirmed coins
    assert.equal(wallet.receiveAddress().raw, probe.addressAt(0, 8).raw);

    // Deterministic coin ordering: receive 0, 3, 6, 7 then change 5, 39, 40
    const coins = wallet.coins();
    assert.deepEqual(
      coins.map((c) => ({ txid: c.txid, outIdx: c.outIdx, value: c.value, origin: c.origin, tokenId: c.tokenId })),
      [
        { txid: txidFor(101), outIdx: 0, value: 500_000n, origin: 'receive', tokenId: undefined },
        { txid: txidFor(103), outIdx: 1, value: 120_000n, origin: 'receive', tokenId: 'aa'.repeat(32) },
        { txid: txidFor(104), outIdx: 0, value: 75_000n, origin: 'receive', tokenId: undefined },
        { txid: txidFor(105), outIdx: 0, value: 25_000n, origin: 'receive', tokenId: undefined },
        { txid: txidFor(201), outIdx: 0, value: 300_000n, origin: 'change', tokenId: undefined },
        { txid: txidFor(202), outIdx: 2, value: 400_000n, origin: 'change', tokenId: undefined },
        { txid: txidFor(203), outIdx: 1, value: 50_000n, origin: 'change', tokenId: undefined },
      ]
    );

    // History scan also runs concurrently
    const transfers = await wallet.getNativeTransfers();
    assert.ok(
      historyMaxInFlight > 1,
      `expected concurrent history scan (maxInFlight > 1), got maxInFlight=${historyMaxInFlight}`
    );
    assert.equal(transfers.length, 4);
  });
});

test('chronikLotusIndexer batches multi-root branchUtxos/branchOutputs (<= 64 roots/POST) and preserves immature coinbase tracking', async () => {
  await withViteModules(async ({ walletMod, chronikMod, immatureMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { chronikLotusIndexer } = chronikMod;
    const { attachImmatureBalanceTracker } = immatureMod;
    const seed = bytes(88);

    // Pre-derive roots
    const probe = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer: {
        listUnspent: async () => [],
        hasHistory: async () => false,
        listOutputs: async () => [],
        transactionState: async () => 'unknown',
        broadcast: async () => undefined,
        blockHash: async () => CHECKPOINT.hash,
        tipHeight: async () => 500,
      },
      checkpoint: CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    });

    // 140 change addresses (> 2 * MAX_NATIVE_BRANCH_ROOTS = 128) to exercise multi-chunk batching
    const changeCount = 140;
    const receive0 = probe.rootAt(0, 0);
    const changeRoots = Array.from({ length: changeCount + 1 }, (_, i) => probe.rootAt(1, i));
    const usedSet = new Set([receive0, ...changeRoots.slice(0, changeCount)]);

    const protoOutput = (txidHex, outIdx, value, rootHex, height, txIndex, spend) => ({
      record: {
        ...LotusProto.LotusOutputRecord.decode(new Uint8Array()),
        txid: hexToBytes(txidHex),
        outIdx,
        flags: 0,
        value,
        hasToken: false,
        tokenId: new Uint8Array(32),
        isBurn: false,
        hasState: false,
        branches: [hexToBytes(rootHex)],
        paths: [{ indices: [0] }],
        creation: {
          blockId: hexToBytes(txidFor(Number(height) + 1000)),
          txid: hexToBytes(txidHex),
          txhash: hexToBytes(txidHex),
          height,
          txIndex,
        },
        ...(spend ? { spend } : {}),
        txStatus: 2,
      },
      matchingPositions: [0],
    });

    // A ruled token `[rules, owner]` and a stateful token must survive batching under the owner's root.
    const TOKEN_ID = 'cc'.repeat(32);
    const RULES_ROOT = 'dd'.repeat(32);
    const STATE_ROOT = 'ee'.repeat(32);
    const tokenOutput = (txidHex, value, rootHex, overrides) => {
      const output = protoOutput(txidHex, 0, value, rootHex, 310n, 1);
      Object.assign(output.record, { flags: 1, hasToken: true, tokenId: hexToBytes(TOKEN_ID) }, overrides);
      return output;
    };

    const outputsByRoot = new Map([
      [changeRoots[20], [
        tokenOutput(txidFor(304), 5_000n, changeRoots[20], {
          branches: [hexToBytes(RULES_ROOT), hexToBytes(changeRoots[20])],
          paths: [{ indices: [0, 1] }],
        }),
      ]],
      [changeRoots[90], [
        tokenOutput(txidFor(305), 7_000n, changeRoots[90], {
          flags: 5,
          hasState: true,
          stateRoot: hexToBytes(STATE_ROOT),
        }),
      ]],
      [receive0, [
        protoOutput(txidFor(301), 0, 260_000_000n, receive0, 480n, 0), // immature coinbase at tip 500
      ]],
      [changeRoots[10], [
        protoOutput(txidFor(302), 1, 900_000n, changeRoots[10], 300n, 1),
      ]],
      [changeRoots[139], [
        protoOutput(txidFor(303), 0, 100_000n, changeRoots[139], 499n, 2),
      ]],
    ]);

    const CHAIN_ID = 'aa'.repeat(32);
    const serviceEpoch = bytes(0x44).slice(0, 16);
    const snapshotProto = {
      chainId: hexToBytes(CHAIN_ID),
      genesis: hexToBytes(GENESIS),
      profileId: hexToBytes(PROFILE_ID),
      tip: hexToBytes(TIP_HASH),
      height: 500n,
      serviceEpoch,
      generation: 1n,
    };
    const coverageProto = {
      complete: true,
      scope: 'canonical_confirmed',
      fromHeight: 0n,
      throughHeight: 500n,
    };

    const utxoBatchSizes = [];
    const outputBatchSizes = [];
    const mockFetch = async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === '/status') {
        const body = LotusProto.LotusStatusResponse.encode({
          ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
          ready: true,
          binding: { chainId: hexToBytes(CHAIN_ID), genesis: hexToBytes(GENESIS), profileId: hexToBytes(PROFILE_ID) },
          capabilities: { branches: true, outputs: true },
          indexedAnchor: { height: 500n, blockId: hexToBytes(TIP_HASH) },
          authoritativeAnchor: { height: 500n, blockId: hexToBytes(TIP_HASH) },
          serviceEpoch,
          generation: 1n,
        }).finish();
        return new Response(body, { status: 200, headers: { 'content-type': 'application/x-protobuf' } });
      }
      if (url.pathname === '/explorer/blocks/by-height/0') {
        const body = LotusProto.LotusBlockResponse.encode({
          snapshotToken: SNAPSHOT_TOKEN,
          snapshot: snapshotProto,
          coverage: coverageProto,
          block: {
            summary: {
              blockId: hexToBytes(CHECKPOINT.hash),
              prevId: hexToBytes(GENESIS),
              height: 0n,
              time: 1700000000n,
              size: 134n,
              txCount: 1,
              confirmations: 501n,
              status: 'confirmed',
            },
            headerWire: new Uint8Array(),
            bodyAvailability: 'complete',
            finality: 'unknown',
          },
        }).finish();
        return new Response(body, { status: 200, headers: { 'content-type': 'application/x-protobuf' } });
      }
      if (url.pathname === '/branches/utxos' || url.pathname === '/branches/outputs') {
        const rawBody = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body);
        assert.equal(
          validBranchQuery(rawBody, 'application/x-protobuf'),
          true,
          `branch query on ${url.pathname} must satisfy validBranchQuery`
        );
        const decoded = LotusProto.BranchQueryRequest.decode(rawBody);
        assert.ok(
          decoded.anyBranch.length >= 1 && decoded.anyBranch.length <= MAX_NATIVE_BRANCH_ROOTS,
          `anyBranch batch size ${decoded.anyBranch.length} out of bounds`
        );
        if (url.pathname === '/branches/utxos') {
          utxoBatchSizes.push(decoded.anyBranch.length);
        } else if (decoded.pageSize > 1) {
          outputBatchSizes.push(decoded.anyBranch.length);
        }
        const items = [];
        for (const rootBytes of decoded.anyBranch) {
          const rootHex = bytesToHex(rootBytes);
          const records = outputsByRoot.get(rootHex) ?? [];
          for (const item of records) {
            items.push(item);
          }
          // For discovery hasHistory checks on used change addresses with no remaining UTXOs
          if (url.pathname === '/branches/outputs' && records.length === 0 && usedSet.has(rootHex)) {
            items.push(
              protoOutput(txidFor(900 + changeRoots.indexOf(rootHex)), 0, 1_000n, rootHex, 10n, 1, {
                transaction: {
                  blockId: hexToBytes(txidFor(2000)),
                  txid: hexToBytes(txidFor(950 + changeRoots.indexOf(rootHex))),
                  txhash: hexToBytes(txidFor(950 + changeRoots.indexOf(rootHex))),
                  height: 11n,
                  txIndex: 1,
                },
                inputIndex: 0,
                expired: false,
              })
            );
          }
        }
        const body = LotusProto.BranchQueryResponse.encode({
          snapshotToken: SNAPSHOT_TOKEN,
          snapshot: snapshotProto,
          coverage: coverageProto,
          items,
          unconfirmedItems: [],
          exhausted: true,
          nextCursor: '',
          postingReads: 0n,
          work: 0n,
        }).finish();
        return new Response(body, { status: 200, headers: { 'content-type': 'application/x-protobuf' } });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`);
    };

    const indexer = chronikLotusIndexer({
      url: 'https://chronik.example',
      fetch: mockFetch,
      nativeRead: {
        chainId: CHAIN_ID,
        genesis: GENESIS,
        indexProfile: PROFILE_ID,
        rpcOrder: 'native',
      },
    });
    // Disable payment-code HTTP calls for this focused UTXO-scan test
    delete indexer.paymentCodeApi;

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer,
      checkpoint: CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    });
    const immatureTracker = attachImmatureBalanceTracker(wallet);

    const balance = await wallet.balance();
    // 900_000 + 100_000 = 1_000_000n spendable (immature coinbase 260_000_000n excluded from spendable)
    assert.deepEqual(balance, {
      confirmed: 1_000_000n,
      unconfirmed: 0n,
      spendable: 1_000_000n,
      total: 1_000_000n,
      unit: 'atoms',
    });
    assert.deepEqual(
      wallet.coins().filter((c) => c.tokenId).map((c) => ({
        txid: c.txid, value: c.value, tokenId: c.tokenId,
        transferRulesRoot: c.transferRulesRoot, stateRoot: c.stateRoot,
      })),
      [
        { txid: txidFor(304), value: 5_000n, tokenId: TOKEN_ID, transferRulesRoot: RULES_ROOT, stateRoot: undefined },
        { txid: txidFor(305), value: 7_000n, tokenId: TOKEN_ID, transferRulesRoot: undefined, stateRoot: STATE_ROOT },
      ]
    );
    // Immature coinbase tracker still observed the batched UTXO response!
    assert.equal(immatureTracker.getImmatureBalance(), 260_000_000n);
    // 143+ roots batched into <= 4 HTTP POST /branches/utxos requests (instead of 143+ sequential POSTs!)
    assert.ok(
      utxoBatchSizes.length > 0 && utxoBatchSizes.length <= 4,
      `expected <= 4 batched /branches/utxos requests for 140+ addresses, got ${utxoBatchSizes.length}: [${utxoBatchSizes.join(', ')}]`
    );
    assert.ok(
      utxoBatchSizes.some((size) => size === MAX_NATIVE_BRANCH_ROOTS),
      `expected at least one full ${MAX_NATIVE_BRANCH_ROOTS}-root batch, got [${utxoBatchSizes.join(', ')}]`
    );

    // Discovery batches /branches/outputs via hasHistoryMany instead of 180+ individual POSTs
    const discoveryOutputBatches = outputBatchSizes.splice(0);
    assert.ok(
      discoveryOutputBatches.length > 0 && discoveryOutputBatches.length <= 10,
      `expected <= 10 batched /branches/outputs discovery requests for 140+ addresses, got ${discoveryOutputBatches.length}: [${discoveryOutputBatches.join(', ')}]`
    );

    // History also batches /branches/outputs (pageSize 100) into <= 4 requests
    await wallet.getNativeTransfers();
    assert.ok(
      outputBatchSizes.length > 0 && outputBatchSizes.length <= 4,
      `expected <= 4 batched /branches/outputs requests for 140+ addresses, got ${outputBatchSizes.length}: [${outputBatchSizes.join(', ')}]`
    );
  });
});

test('LotusWallet caches rootAt/addressAt per instance so repeated rootAt and sync calls return identical roots in <50ms for 300 addresses', async () => {
  await withViteModules(async ({ walletMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const seedA = bytes(91);
    const seedB = bytes(92);

    const makeEmptyIndexer = () => ({
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async () => CHECKPOINT.hash,
      tipHeight: async () => 500,
    });

    const probeA = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: seedA,
      indexer: makeEmptyIndexer(),
      checkpoint: CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    });
    const probeB = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: seedB,
      indexer: makeEmptyIndexer(),
      checkpoint: CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    });

    // Warm 300 addresses (50 receive + 250 change) on probeA
    const receiveCount = 50;
    const changeCount = 250;
    const expectedReceiveRoots = Array.from({ length: receiveCount }, (_, i) => probeA.rootAt(0, i));
    const expectedChangeRoots = Array.from({ length: changeCount }, (_, i) => probeA.rootAt(1, i));
    const expectedReceiveAddresses = Array.from({ length: receiveCount }, (_, i) => probeA.addressAt(0, i));
    const expectedChangeAddresses = Array.from({ length: changeCount }, (_, i) => probeA.addressAt(1, i));

    // Per-instance isolation: different seed must produce different roots
    assert.notEqual(probeA.rootAt(0, 0), probeB.rootAt(0, 0));
    assert.notEqual(probeA.rootAt(1, 0), probeB.rootAt(1, 0));

    // Invalid indices must still throw and never poison the cache
    assert.throws(() => probeA.rootAt(0, -1), /Derivation failed/);
    assert.throws(() => probeA.rootAt(1, Number.NaN), /Derivation failed/);

    // Cached lookups across 300 addresses must be byte-identical and < 50ms
    const t0 = performance.now();
    for (let i = 0; i < receiveCount; i++) {
      assert.equal(probeA.rootAt(0, i), expectedReceiveRoots[i]);
      assert.equal(probeA.addressAt(0, i), expectedReceiveAddresses[i]);
    }
    for (let i = 0; i < changeCount; i++) {
      assert.equal(probeA.rootAt(1, i), expectedChangeRoots[i]);
      assert.equal(probeA.addressAt(1, i), expectedChangeAddresses[i]);
    }
    const cachedLookupMs = performance.now() - t0;
    assert.ok(
      cachedLookupMs < 50,
      `expected 300 cached rootAt/addressAt lookups in <50ms, took ${cachedLookupMs.toFixed(2)}ms`
    );

    // Repeated sync() over 300 active addresses (using a fresh wallet instance with the same seed)
    const usedSet = new Set([
      ...expectedReceiveRoots.slice(0, receiveCount - 1),
      ...expectedChangeRoots.slice(0, changeCount - 1),
    ]);
    const availableByRoot = new Map([
      [
        expectedChangeRoots[changeCount - 2],
        [{ txid: txidFor(701), outIdx: 0, value: 420_000n, height: 150, coinbase: false }],
      ],
    ]);
    const syncIndexer = {
      snapshotIdentity: 'snap-cache-300',
      hasHistory: async (root) => usedSet.has(root),
      listUnspent: async (root) => availableByRoot.get(root) ?? [],
      listAvailable: async (root) => availableByRoot.get(root) ?? [],
      listAvailableMany: async (roots) => new Map(roots.map((root) => [root, availableByRoot.get(root) ?? []])),
      listOutputs: async (root) => availableByRoot.get(root) ?? [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async () => CHECKPOINT.hash,
      tipHeight: async () => 500,
    };

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: seedA,
      indexer: syncIndexer,
      checkpoint: CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    });

    // First balance() warms all receive/change roots discovered during create()
    const firstBalance = await wallet.balance();
    assert.equal(firstBalance.spendable, 420_000n);

    // Second balance() re-runs sync() across all ~300 addresses with warm cache
    const syncStart = performance.now();
    const secondBalance = await wallet.balance();
    const syncElapsedMs = performance.now() - syncStart;
    assert.deepEqual(secondBalance, firstBalance);
    assert.ok(
      syncElapsedMs < 50,
      `expected cached sync() over 300 addresses in <50ms, took ${syncElapsedMs.toFixed(2)}ms`
    );
  });
});
