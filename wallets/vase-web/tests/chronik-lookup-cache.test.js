import test from 'node:test';
import assert from 'node:assert/strict';
import { startVite } from './vite-server.mjs';
import { LotusProto, CoreProto, fromHex } from '@givelotus/chronik-client';

async function withViteModules(run) {
  const server = await startVite({ logLevel: 'error' });
  try {
    const chronikMod = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    return await run({ chronikMod, walletMod });
  } finally {
    await server.close();
  }
}

const bytes = (fill, len = 32) => Uint8Array.from({ length: len }, (_, i) => (fill + i) & 0xff);
const hex = (buf) => Buffer.from(buf).toString('hex');
const protoResponse = (bytesBuf, status = 200) =>
  new Response(Uint8Array.from(bytesBuf), {
    status,
    headers: { 'content-type': 'application/x-protobuf' },
  });

const CHAIN_ID = hex(bytes(0x11));
const GENESIS = hex(bytes(0x22));
const PROFILE_ID = hex(bytes(0x33));
const SERVICE_EPOCH_1 = bytes(0x44, 16);
const SERVICE_EPOCH_2 = bytes(0x55, 16);
const BLOCK_1_HASH = hex(bytes(0x61));
const CHECKPOINT = { height: 1, hash: BLOCK_1_HASH };

function makeSnapshotProto(tipHex, height, serviceEpoch = SERVICE_EPOCH_1, generation = 1n) {
  return {
    chainId: fromHex(CHAIN_ID),
    genesis: fromHex(GENESIS),
    profileId: fromHex(PROFILE_ID),
    tip: fromHex(tipHex),
    height: BigInt(height),
    serviceEpoch,
    generation,
  };
}

function makeCoverageProto(height) {
  return {
    complete: true,
    scope: 'canonical_confirmed',
    fromHeight: 0n,
    throughHeight: BigInt(height),
  };
}

function encodeBlockResponse({ height, blockIdHex, time, tipHex, tipHeight, token, serviceEpoch = SERVICE_EPOCH_1, generation = 1n }) {
  return protoResponse(
    LotusProto.LotusBlockResponse.encode({
      snapshotToken: token,
      snapshot: makeSnapshotProto(tipHex, tipHeight, serviceEpoch, generation),
      coverage: makeCoverageProto(tipHeight),
      block: {
        summary: {
          blockId: fromHex(blockIdHex),
          prevId: fromHex(GENESIS),
          height: BigInt(height),
          time: BigInt(time),
          size: 200n,
          txCount: 1,
          confirmations: BigInt(Math.max(1, tipHeight - height + 1)),
          status: 'confirmed',
        },
        headerWire: new Uint8Array(),
        bodyAvailability: 'complete',
        finality: 'unknown',
      },
    }).finish(),
  );
}

test('chronikLotusIndexer caches confirmed tx lookups and deduplicates concurrent in-flight lookups', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const { chronikLotusIndexer } = chronikMod;
    const tipHex = hex(bytes(0x70));
    const txidConfirmed = hex(bytes(0x81));
    const txidCore = hex(bytes(0x82));
    const blockIdHex = hex(bytes(0x91));
    const token = 'snap-1';

    let explorerTxCalls = 0;
    let coreTxCalls = 0;

    const mockFetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/explorer/blocks/by-height/1') {
        return encodeBlockResponse({
          height: 1,
          blockIdHex: BLOCK_1_HASH,
          time: 1700000100,
          tipHex,
          tipHeight: 50,
          token,
        });
      }
      if (url.pathname === `/explorer/transactions/by-id/${txidConfirmed}`) {
        explorerTxCalls++;
        await new Promise((r) => setTimeout(r, 10));
        return protoResponse(
          LotusProto.LotusTxResponse.encode({
            snapshotToken: token,
            snapshot: makeSnapshotProto(tipHex, 50),
            coverage: makeCoverageProto(50),
            tx: {
              ...LotusProto.LotusTxDetail.decode(new Uint8Array()),
              summary: {
                ...LotusProto.LotusTxSummary.decode(new Uint8Array()),
                txid: fromHex(txidConfirmed),
                txhash: fromHex(txidConfirmed),
                status: 'confirmed',
                location: {
                  blockId: fromHex(blockIdHex),
                  height: 25n,
                  txIndex: 1,
                  txid: fromHex(txidConfirmed),
                  txhash: fromHex(txidConfirmed),
                },
              },
            },
          }).finish(),
        );
      }
      if (url.pathname === `/tx/${txidCore}`) {
        coreTxCalls++;
        await new Promise((r) => setTimeout(r, 10));
        return protoResponse(
          CoreProto.Tx.encode({
            ...CoreProto.Tx.decode(new Uint8Array()),
            txid: fromHex(txidCore),
            txStatus: 2, // confirmed
            block: {
              hash: fromHex(blockIdHex),
              height: 25,
              timestamp: 1700000250n,
            },
          }).finish(),
        );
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

    const reader = await indexer.readSnapshot(CHECKPOINT);

    // Concurrent + repeated sequential lookups for confirmed explorer tx -> 1 HTTP call total
    const concurrentExplorer = await Promise.all([
      reader.transactionStatus(txidConfirmed),
      reader.transactionStatus(txidConfirmed),
      reader.transactionState(txidConfirmed),
    ]);
    assert.deepEqual(concurrentExplorer, ['confirmed', 'confirmed', 'confirmed']);
    assert.equal(await reader.transactionStatus(txidConfirmed), 'confirmed');
    assert.equal(await reader.transactionState(txidConfirmed), 'confirmed');
    assert.equal(explorerTxCalls, 1, 'confirmed explorer tx must be fetched only once');

    // Concurrent + repeated sequential lookups for confirmed core /tx/ -> 1 HTTP call total
    const concurrentCore = await Promise.all([
      indexer.transactionStatus(txidCore),
      indexer.transactionStatus(txidCore),
      indexer.transactionState(txidCore),
    ]);
    assert.deepEqual(concurrentCore, ['confirmed', 'confirmed', 'confirmed']);
    assert.equal(await indexer.transactionStatus(txidCore), 'confirmed');
    assert.equal(coreTxCalls, 1, 'confirmed core /tx/ must be fetched only once');
  });
});

test('chronikLotusIndexer never permanently caches unconfirmed txs so confirmation transition is observed', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const { chronikLotusIndexer } = chronikMod;
    const tip1 = hex(bytes(0x71));
    const tip2 = hex(bytes(0x72));
    const txid = hex(bytes(0x83));
    const blockIdHex = hex(bytes(0x92));

    let mined = false;
    let coreStatus = 0; // 0 = unconfirmed, 1 = frozen, 2 = confirmed
    let coreCalls = 0;
    let explorerCalls = 0;

    const mockFetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/explorer/blocks/by-height/1') {
        return encodeBlockResponse({
          height: 1,
          blockIdHex: BLOCK_1_HASH,
          time: 1700000100,
          tipHex: mined ? tip2 : tip1,
          tipHeight: mined ? 51 : 50,
          token: mined ? 'snap-2' : 'snap-1',
        });
      }
      if (url.pathname === `/explorer/transactions/by-id/${txid}`) {
        explorerCalls++;
        if (!mined) {
          return protoResponse(
            LotusProto.LotusError.encode({
              code: 'not_in_covered_chain',
              message: 'Not yet mined',
              snapshot: makeSnapshotProto(tip1, 50),
              coverage: makeCoverageProto(50),
            }).finish(),
            404,
          );
        }
        return protoResponse(
          LotusProto.LotusTxResponse.encode({
            snapshotToken: 'snap-2',
            snapshot: makeSnapshotProto(tip2, 51),
            coverage: makeCoverageProto(51),
            tx: {
              ...LotusProto.LotusTxDetail.decode(new Uint8Array()),
              summary: {
                ...LotusProto.LotusTxSummary.decode(new Uint8Array()),
                txid: fromHex(txid),
                txhash: fromHex(txid),
                status: 'confirmed',
                location: {
                  blockId: fromHex(blockIdHex),
                  height: 51n,
                  txIndex: 1,
                  txid: fromHex(txid),
                  txhash: fromHex(txid),
                },
              },
            },
          }).finish(),
        );
      }
      if (url.pathname === `/tx/${txid}`) {
        coreCalls++;
        return protoResponse(
          CoreProto.Tx.encode({
            ...CoreProto.Tx.decode(new Uint8Array()),
            txid: fromHex(txid),
            txStatus: coreStatus,
            ...(coreStatus === 2
              ? { block: { hash: fromHex(blockIdHex), height: 51, timestamp: 1700000510n } }
              : {}),
          }).finish(),
        );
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

    // Unconfirmed -> frozen -> confirmed transitions observed on core /tx/
    assert.equal(await indexer.transactionStatus(txid), 'unconfirmed');
    coreStatus = 1;
    assert.equal(await indexer.transactionStatus(txid), 'frozen');
    assert.equal(coreCalls, 2);

    // Snapshot reader also sees unconfirmed (not cached) then observes confirmation after mining
    const reader1 = await indexer.readSnapshot(CHECKPOINT);
    assert.equal(await reader1.transactionStatus(txid), 'frozen');
    assert.equal(explorerCalls, 2); // double-checked in snapshotTransactionStatus

    mined = true;
    coreStatus = 2;
    const reader2 = await indexer.readSnapshot(CHECKPOINT);
    assert.equal(await reader2.transactionStatus(txid), 'confirmed');
    const callsAfterConfirm = explorerCalls;
    assert.equal(await reader2.transactionStatus(txid), 'confirmed');
    assert.equal(explorerCalls, callsAfterConfirm, 'once confirmed, repeat lookup hits cache');

    assert.equal(await indexer.transactionStatus(txid), 'confirmed');
    const coreCallsAfterConfirm = coreCalls;
    assert.equal(await indexer.transactionStatus(txid), 'confirmed');
    assert.equal(coreCalls, coreCallsAfterConfirm, 'once confirmed, core /tx/ hits cache');
  });
});

test('block-by-height cache hits for repeated/concurrent lookups and invalidates cleanly on reorg or tip change', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const { chronikLotusIndexer } = chronikMod;
    const tipA = hex(bytes(0xa1));
    const tipB = hex(bytes(0xa2)); // reorg at same height 50
    const block10HashA = hex(bytes(0xb1));
    const block10HashB = hex(bytes(0xb2));
    const txidReorged = hex(bytes(0xc1));

    let reorged = false;
    let block1Calls = 0;
    let block10Calls = 0;
    let txCalls = 0;

    const mockFetch = async (input) => {
      const url = new URL(String(input));
      const curTip = reorged ? tipB : tipA;
      const curToken = reorged ? 'snap-reorg' : 'snap-a';
      if (url.pathname === '/explorer/blocks/by-height/1') {
        block1Calls++;
        await new Promise((r) => setTimeout(r, 10));
        return encodeBlockResponse({
          height: 1,
          blockIdHex: BLOCK_1_HASH,
          time: 1700000100,
          tipHex: curTip,
          tipHeight: 50,
          token: curToken,
        });
      }
      if (url.pathname === '/explorer/blocks/by-height/10') {
        block10Calls++;
        await new Promise((r) => setTimeout(r, 10));
        return encodeBlockResponse({
          height: 10,
          blockIdHex: reorged ? block10HashB : block10HashA,
          time: reorged ? 1700009999 : 1700001000,
          tipHex: curTip,
          tipHeight: 50,
          token: curToken,
        });
      }
      if (url.pathname === `/explorer/transactions/by-id/${txidReorged}`) {
        txCalls++;
        if (reorged) {
          return protoResponse(
            LotusProto.LotusError.encode({
              code: 'not_in_covered_chain',
              message: 'Reorged out',
              snapshot: makeSnapshotProto(curTip, 50),
              coverage: makeCoverageProto(50),
            }).finish(),
            404,
          );
        }
        return protoResponse(
          LotusProto.LotusTxResponse.encode({
            snapshotToken: curToken,
            snapshot: makeSnapshotProto(curTip, 50),
            coverage: makeCoverageProto(50),
            tx: {
              ...LotusProto.LotusTxDetail.decode(new Uint8Array()),
              summary: {
                ...LotusProto.LotusTxSummary.decode(new Uint8Array()),
                txid: fromHex(txidReorged),
                txhash: fromHex(txidReorged),
                status: 'confirmed',
                location: {
                  blockId: fromHex(block10HashA),
                  height: 10n,
                  txIndex: 1,
                  txid: fromHex(txidReorged),
                  txhash: fromHex(txidReorged),
                },
              },
            },
          }).finish(),
        );
      }
      if (url.pathname === `/tx/${txidReorged}`) {
        return protoResponse(
          CoreProto.Tx.encode({
            ...CoreProto.Tx.decode(new Uint8Array()),
            txid: fromHex(txidReorged),
            txStatus: 0,
          }).finish(),
        );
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

    // Concurrent readSnapshot deduplicates /explorer/blocks/by-height/1
    const [r1, r2, r3] = await Promise.all([
      indexer.readSnapshot(CHECKPOINT),
      indexer.readSnapshot(CHECKPOINT),
      indexer.readSnapshot(CHECKPOINT),
    ]);
    assert.equal(r1.snapshotIdentity, r2.snapshotIdentity);
    assert.equal(r2.snapshotIdentity, r3.snapshotIdentity);
    assert.equal(block1Calls, 1, 'concurrent readSnapshot calls must share one block/1 fetch');

    // Repeated + concurrent blockHash(10) and blockTimestamp(10) hit cache
    const hashes = await Promise.all([indexer.blockHash(10), indexer.blockHash(10)]);
    assert.deepEqual(hashes, [block10HashA, block10HashA]);
    assert.equal(await indexer.blockHash(10), block10HashA);
    assert.equal(await r1.blockTimestamp(10), 1700001000);
    assert.equal(await r1.blockTimestamp(10), 1700001000);
    assert.equal(block10Calls, 1, 'block 10 must be fetched only once before reorg');

    // Confirm tx before reorg
    assert.equal(await r1.transactionStatus(txidReorged), 'confirmed');
    assert.equal(txCalls, 1);

    // Trigger same-height reorg (tipA -> tipB at height 50)
    reorged = true;
    const rAfterReorg = await indexer.readSnapshot(CHECKPOINT);

    // Block hash, block timestamp, and confirmed tx caches must all be invalidated
    assert.equal(await indexer.blockHash(10), block10HashB);
    assert.equal(await rAfterReorg.blockTimestamp(10), 1700009999);
    assert.equal(block10Calls, 2, 'block 10 must be re-fetched after reorg');
    assert.equal(await rAfterReorg.transactionStatus(txidReorged), 'unconfirmed');
    assert.ok(txCalls >= 2, 'confirmed tx cache must be invalidated on reorg');
  });
});

test('LotusWallet.discover batches hasHistory via hasHistoryMany and finishPending shares one snapshot', async () => {
  await withViteModules(async ({ chronikMod, walletMod }) => {
    const { chronikLotusIndexer } = chronikMod;
    const { LotusWallet, memoryLotusWalletStore } = walletMod;

    const tipHex = hex(bytes(0xd1));
    const seed = bytes(0x77);
    let block1Calls = 0;
    const branchOutputsBatches = [];

    const mockFetch = async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === '/explorer/blocks/by-height/1') {
        block1Calls++;
        return encodeBlockResponse({
          height: 1,
          blockIdHex: BLOCK_1_HASH,
          time: 1700000100,
          tipHex,
          tipHeight: 100,
          token: 'snap-batch',
          serviceEpoch: SERVICE_EPOCH_2,
        });
      }
      if (url.pathname === '/branches/outputs' || url.pathname === '/branches/utxos') {
        const rawBody = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body);
        const decoded = LotusProto.BranchQueryRequest.decode(rawBody);
        if (url.pathname === '/branches/outputs') {
          branchOutputsBatches.push(decoded.anyBranch.length);
        }
        return protoResponse(
          LotusProto.BranchQueryResponse.encode({
            snapshotToken: 'snap-batch',
            snapshot: makeSnapshotProto(tipHex, 100, SERVICE_EPOCH_2),
            coverage: makeCoverageProto(100),
            items: [],
            unconfirmedItems: [],
            exhausted: true,
            nextCursor: '',
            postingReads: 0n,
            work: 0n,
          }).finish(),
        );
      }
      if (url.pathname.startsWith('/explorer/transactions/by-id/')) {
        return protoResponse(
          LotusProto.LotusError.encode({
            code: 'not_in_covered_chain',
            message: 'Pending',
            snapshot: makeSnapshotProto(tipHex, 100, SERVICE_EPOCH_2),
            coverage: makeCoverageProto(100),
          }).finish(),
          404,
        );
      }
      if (url.pathname.startsWith('/tx/')) {
        const txidHex = url.pathname.slice('/tx/'.length);
        return protoResponse(
          CoreProto.Tx.encode({
            ...CoreProto.Tx.decode(new Uint8Array()),
            txid: fromHex(txidHex),
            txStatus: 0,
          }).finish(),
        );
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
    delete indexer.paymentCodeApi;

    const store = memoryLotusWalletStore();
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer,
      checkpoint: CHECKPOINT,
      storeFor: () => store,
    });

    // Balance triggers discover() over 21 receive + 21 change roots -> 1 batched POST /branches/outputs
    const bal = await wallet.balance();
    assert.equal(bal.total, 0n);
    assert.deepEqual(
      branchOutputsBatches,
      [42],
      `expected single 42-root batched /branches/outputs for discovery, got [${branchOutputsBatches.join(', ')}]`,
    );

    // Seed 5 pending sends into wallet state and verify finishPending only calls block/1 once
    const rawSaved = store.load();
    const currentState = rawSaved
      ? JSON.parse(rawSaved)
      : {
          version: 2,
          chainIdentifier: 'lotus-regtest',
          checkpoint: CHECKPOINT,
          receiveIndex: 0,
          changeIndex: 0,
          pending: [],
          consumedInputs: [],
          sends: [],
        };
    currentState.pending = Array.from({ length: 5 }, (_, i) => ({
      txid: hex(bytes(0xe0 + i)),
      raw: '00',
      inputs: [],
    }));
    store.save(JSON.stringify(currentState));

    block1Calls = 0;
    await wallet.finishPending();
    assert.equal(block1Calls, 1, 'finishPending with 5 pending sends must acquire only 1 snapshot');
  });
});

test('A3a: confirmed tx cache invalidates on a deep reorg deeper than 10 blocks to a higher tip', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const { chronikLotusIndexer } = chronikMod;
    const tipA = hex(bytes(0xa5));
    const tipB = hex(bytes(0xa6));
    const block30HashA = hex(bytes(0xb5));
    const txidReorged = hex(bytes(0xc5));

    let reorged = false;
    let txCalls = 0;

    const mockFetch = async (input) => {
      const url = new URL(String(input));
      const curTip = reorged ? tipB : tipA;
      const curHeight = reorged ? 55 : 50;
      const curGen = reorged ? 2n : 1n;
      const curToken = reorged ? 'snap-deep-reorg' : 'snap-before';
      if (url.pathname === '/explorer/blocks/by-height/1') {
        return encodeBlockResponse({
          height: 1,
          blockIdHex: BLOCK_1_HASH,
          time: 1700000100,
          tipHex: curTip,
          tipHeight: curHeight,
          token: curToken,
          generation: curGen,
        });
      }
      if (url.pathname === `/explorer/transactions/by-id/${txidReorged}`) {
        txCalls++;
        if (reorged) {
          return protoResponse(
            LotusProto.LotusError.encode({
              code: 'not_in_covered_chain',
              message: 'Deeply reorged out',
              snapshot: makeSnapshotProto(curTip, curHeight, SERVICE_EPOCH_1, curGen),
              coverage: makeCoverageProto(curHeight),
            }).finish(),
            404,
          );
        }
        return protoResponse(
          LotusProto.LotusTxResponse.encode({
            snapshotToken: curToken,
            snapshot: makeSnapshotProto(curTip, curHeight, SERVICE_EPOCH_1, curGen),
            coverage: makeCoverageProto(curHeight),
            tx: {
              ...LotusProto.LotusTxDetail.decode(new Uint8Array()),
              summary: {
                ...LotusProto.LotusTxSummary.decode(new Uint8Array()),
                txid: fromHex(txidReorged),
                txhash: fromHex(txidReorged),
                status: 'confirmed',
                location: {
                  blockId: fromHex(block30HashA),
                  height: 30n,
                  txIndex: 1,
                  txid: fromHex(txidReorged),
                  txhash: fromHex(txidReorged),
                },
              },
            },
          }).finish(),
        );
      }
      if (url.pathname === `/tx/${txidReorged}`) {
        return protoResponse(
          CoreProto.Tx.encode({
            ...CoreProto.Tx.decode(new Uint8Array()),
            txid: fromHex(txidReorged),
            txStatus: reorged ? 0 : 2,
            ...(!reorged ? { block: { hash: fromHex(block30HashA), height: 30, timestamp: 1700000300n } } : {}),
          }).finish(),
        );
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

    // Tx confirmed at height 30 when tip is 50 (20 confirmations, deeper than 10 blocks)
    const rBefore = await indexer.readSnapshot(CHECKPOINT);
    assert.equal(await rBefore.transactionStatus(txidReorged), 'confirmed');
    assert.equal(await indexer.transactionStatus(txidReorged), 'confirmed');
    assert.equal(txCalls, 1);

    // 25-block reorg replaces block 30 with a longer chain at height 55 (same serviceEpoch, higher generation)
    reorged = true;
    const rAfter = await indexer.readSnapshot(CHECKPOINT);
    assert.equal(
      await rAfter.transactionStatus(txidReorged),
      'unconfirmed',
      'A3a deep reorg cache: confirmedNativeTxs kept stale confirmation past 10 blocks on a longer fork',
    );
    assert.equal(
      await indexer.transactionStatus(txidReorged),
      'unconfirmed',
      'A3a deep reorg cache: confirmedTxStatuses kept stale confirmation past 10 blocks on a longer fork',
    );
    assert.ok(txCalls >= 2, 'deeply reorged tx must be re-fetched');
  });
});

test('a block that comes while the coins of one address are read starts the reading again, without a snapshot too', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const root = hex(bytes(0xe1));
    let tip = 50;
    let newBlocks = 0;
    const indexer = chronikMod.chronikLotusIndexer({
      url: 'https://chronik.example',
      nativeRead: { chainId: CHAIN_ID, genesis: GENESIS, indexProfile: PROFILE_ID, rpcOrder: 'native' },
      fetch: async (input, init) => {
        const url = new URL(String(input));
        assert.match(url.pathname, /^\/branches\/(utxos|outputs)$/);
        const { cursor } = LotusProto.BranchQueryRequest.decode(new Uint8Array(init.body));
        if (cursor && newBlocks > 0) {
          newBlocks -= 1;
          tip += 1;
          return protoResponse(LotusProto.LotusError.encode({ code: 'stale_snapshot', message: 'The tip changed' }).finish(), 409);
        }
        return protoResponse(LotusProto.BranchQueryResponse.encode({
          items: [],
          unconfirmedItems: [],
          nextCursor: cursor ? '' : 'page-2',
          exhausted: Boolean(cursor),
          postingReads: 0n,
          work: 0n,
          snapshotToken: `view-${tip}`,
          snapshot: makeSnapshotProto(hex(bytes(tip)), tip),
          coverage: makeCoverageProto(tip),
        }).finish());
      },
    });
    // More blocks than attempts: only a node that shows no new view uses those up.
    for (const read of ['listAvailable', 'listUnspent', 'listObservedOutputs', 'listOutputs']) {
      newBlocks = 6;
      const coins = await indexer[read](root).catch((error) => assert.fail(`${read}: new blocks stop it: ${error.message}`));
      assert.deepEqual(coins, []);
      assert.equal(newBlocks, 0);
    }
  });
});
