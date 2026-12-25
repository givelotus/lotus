import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { CoreProto, LotusProto } from '@givelotus/chronik-client';
import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  lotusBranchLeaf,
  lotusKeyhash,
  lotusKeyhashProgram,
  lotusSignatureMessage,
} from '@givelotus/nakamoto/lotus';
import { schnorr } from '@noble/curves/secp256k1';
import { UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT } from '../src/lotus-wallet/transfer-rules.js';

const hexToBytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const bytesToHex = (bytes) => Buffer.from(bytes).toString('hex');

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const chronikMod = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    await fn({ walletMod, chronikMod, networkMod });
  } finally {
    await server.close();
  }
}

test('A5 unit: chronikLotusIndexer parses state-stamped ordinary XPI (flags=4) and ruled-token (flags=5) coins while preserving stateRoot', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const { chronikLotusIndexer } = chronikMod;
    const walletRootHex = 'aa'.repeat(32);
    const tokenIdHex = 'bb'.repeat(32);
    const nativeStateHex = '11'.repeat(32);
    const tokenStateHex = '22'.repeat(32);
    const covenantRootHex = 'cc'.repeat(32);
    const txidNative = '01'.repeat(32);
    const txidToken = '02'.repeat(32);
    const txidCovenant = '03'.repeat(32);
    const tipHash = 'ee'.repeat(32);

    const statusPayload = LotusProto.LotusStatusResponse.encode({
      ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
      ready: true,
      binding: {
        chainId: hexToBytes(LOTUS_REGTEST.chainId),
        genesis: hexToBytes(LOTUS_REGTEST.genesisHash),
        profileId: new Uint8Array(32).fill(0x55),
      },
      capabilities: { branches: true, outputs: true },
      serviceEpoch: new Uint8Array(16).fill(0x66),
      generation: 1n,
      tip: {
        height: 100n,
        blockId: hexToBytes(tipHash),
      },
      coverage: {
        fromHeight: 0n,
        throughHeight: 100n,
        complete: true,
        scope: 'canonical_confirmed',
      },
      relayFeeAtomsPerKcu: 40_000n,
      floorFeeAtomsPerKcu: 20_000n,
      dustLimitAtoms: 10_000n,
    }).finish();

    const utxoPagePayload = LotusProto.BranchQueryResponse.encode({
      ...LotusProto.BranchQueryResponse.decode(new Uint8Array()),
      snapshotToken: 'snap-1',
      snapshot: {
        chainId: hexToBytes(LOTUS_REGTEST.chainId),
        genesis: hexToBytes(LOTUS_REGTEST.genesisHash),
        profileId: new Uint8Array(32).fill(0x55),
        tip: hexToBytes(tipHash),
        height: 100n,
        serviceEpoch: new Uint8Array(16).fill(0x66),
        generation: 1n,
      },
      coverage: {
        fromHeight: 0n,
        throughHeight: 100n,
        complete: true,
        scope: 'canonical_confirmed',
      },
      exhausted: true,
      nextCursor: '',
      items: [
        {
          record: {
            txid: hexToBytes(txidNative),
            outIdx: 0,
            value: 1_000_000n,
            flags: 4,
            hasToken: false,
            tokenId: new Uint8Array(32),
            hasState: true,
            stateRoot: hexToBytes(nativeStateHex),
            isBurn: false,
            isLegacy: false,
            legacyScript: new Uint8Array(),
            branches: [hexToBytes(walletRootHex)],
            paths: [{ indices: [0] }],
            creation: { height: 50n, txIndex: 1, blockId: hexToBytes(tipHash), txid: hexToBytes(txidNative), txhash: hexToBytes(txidNative) },
            txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
          },
          matchingPositions: [0],
        },
        {
          record: {
            txid: hexToBytes(txidToken),
            outIdx: 1,
            value: 500n,
            flags: 5,
            hasToken: true,
            tokenId: hexToBytes(tokenIdHex),
            hasState: true,
            stateRoot: hexToBytes(tokenStateHex),
            isBurn: false,
            isLegacy: false,
            legacyScript: new Uint8Array(),
            branches: [hexToBytes(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT), hexToBytes(walletRootHex)],
            paths: [{ indices: [0, 1] }],
            creation: { height: 51n, txIndex: 1, blockId: hexToBytes(tipHash), txid: hexToBytes(txidToken), txhash: hexToBytes(txidToken) },
            txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
          },
          matchingPositions: [1],
        },
        // Genuine covenant coin carrying state: multi-path [wallet, covenant] MUST NOT be parsed as ordinary coin.
        {
          record: {
            txid: hexToBytes(txidCovenant),
            outIdx: 0,
            value: 9_999_999n,
            flags: 4,
            hasToken: false,
            tokenId: new Uint8Array(32),
            hasState: true,
            stateRoot: hexToBytes(nativeStateHex),
            isBurn: false,
            isLegacy: false,
            legacyScript: new Uint8Array(),
            branches: [hexToBytes(walletRootHex), hexToBytes(covenantRootHex)],
            paths: [{ indices: [0] }, { indices: [1] }],
            creation: { height: 52n, txIndex: 1, blockId: hexToBytes(tipHash), txid: hexToBytes(txidCovenant), txhash: hexToBytes(txidCovenant) },
            txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
          },
          matchingPositions: [0],
        },
      ],
      unconfirmedItems: [],
    }).finish();

    const fetcher = async (url) => {
      const target = String(url);
      if (target.endsWith('/status')) {
        return new Response(statusPayload, {
          status: 200,
          headers: { 'content-type': 'application/x-protobuf' },
        });
      }
      if (target.endsWith('/branches/utxos')) {
        return new Response(utxoPagePayload, {
          status: 200,
          headers: { 'content-type': 'application/x-protobuf' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${target}`);
    };

    const indexer = chronikLotusIndexer({ url: 'http://chronik.test', fetch: fetcher });
    const coins = await indexer.listUnspent(walletRootHex);
    assert.equal(coins.length, 2, 'Both stamped ordinary native XPI and ruled token coins must be returned (and covenant coin excluded)');

    const nativeCoin = coins.find((c) => c.txid === txidNative);
    assert.ok(nativeCoin, 'Stamped native XPI coin must be present');
    assert.equal(nativeCoin.value, 1_000_000n);
    assert.equal(nativeCoin.stateRoot, nativeStateHex);
    assert.equal(nativeCoin.tokenId, undefined);

    const tokenCoin = coins.find((c) => c.txid === txidToken);
    assert.ok(tokenCoin, 'Stamped ruled token coin must be present');
    assert.equal(tokenCoin.value, 500n);
    assert.equal(tokenCoin.tokenId, tokenIdHex);
    assert.equal(tokenCoin.transferRulesRoot, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
    assert.equal(tokenCoin.stateRoot, tokenStateHex);
  });
});

test('A5 unit: LotusWallet shows stamped native XPI coin in balance and signs spend with flags=4 prevout', async () => {
  await withViteModules(async ({ walletMod, networkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot, lotusKeyhashDestination, lotusXOnlyKey } = networkMod;

    const seed = new Uint8Array(32).fill(7);
    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    const stateRootHex = '42'.repeat(32);
    const coinTxid = 'ab'.repeat(32);
    let broadcastedHex = '';

    // Derive receive address 0 root to seed the indexer with a stamped native coin.
    const probeWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      checkpoint,
      indexer: {
        listUnspent: async () => [],
        hasHistory: async () => false,
        listOutputs: async () => [],
        transactionState: async () => 'unknown',
        broadcast: async () => undefined,
        blockHash: async () => checkpoint.hash,
        tipHeight: async () => 200,
        feeRate: async () => ({ relayAtomsPerKcu: 40_000n, floorAtomsPerKcu: 20_000n, dustLimitAtoms: 10_000n, height: 200 }),
      },
      storeFor: () => memoryLotusWalletStore(),
    });
    const receiveAddr = (await probeWallet.getReceiveAddress()).raw;
    const receiveRoot = lotusAddressRoot('regtest', receiveAddr);

    const stampedCoin = {
      txid: coinTxid,
      outIdx: 0,
      value: 1_000_000n,
      stateRoot: stateRootHex,
      height: 10,
      coinbase: false,
    };

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      checkpoint,
      indexer: {
        listUnspent: async (root) => (root === receiveRoot ? [stampedCoin] : []),
        hasHistory: async (root) => root === receiveRoot,
        listOutputs: async (root) => (root === receiveRoot ? [stampedCoin] : []),
        transactionState: async () => 'unknown',
        broadcast: async (rawHex) => {
          broadcastedHex = rawHex;
        },
        blockHash: async () => checkpoint.hash,
        tipHeight: async () => 200,
        feeRate: async () => ({ relayAtomsPerKcu: 40_000n, floorAtomsPerKcu: 20_000n, dustLimitAtoms: 10_000n, height: 200 }),
      },
      storeFor: () => memoryLotusWalletStore(),
    });

    try {
      const balance = await wallet.getBalance();
      assert.equal(balance, 1_000_000n, 'Stamped ordinary XPI coin must appear in confirmed balance');

      const recipient = lotusKeyhashDestination('regtest', lotusXOnlyKey(new Uint8Array(32).fill(9))).address;
      await wallet.send({ to: recipient, amount: 500_000n });
      assert.ok(broadcastedHex.length > 0, 'Wallet must broadcast spend of stamped coin');

      const decoded = decodeLotusTransaction(LOTUS_REGTEST, hexToBytes(broadcastedHex));
      assert.equal(decoded.inputs.length, 1);
      const witness = decoded.inputs[0].witnesses[0];
      const [sig, pubkey] = witness.arguments;

      // Verify the BIP340 signature against the REAL flags=4 prevout carrying stateRoot.
      const prevoutWithState = {
        value: 1_000_000n,
        stateRoot: hexToBytes(stateRootHex),
        branches: [hexToBytes(receiveRoot)],
        paths: [[0]],
      };
      const digestWithState = lotusSignatureMessage(LOTUS_REGTEST, decoded, [prevoutWithState], {
        inputIndex: 0,
        witnessIndex: 0,
        mode: 0,
      });
      assert.equal(
        schnorr.verify(sig, digestWithState, pubkey),
        true,
        'Signature must verify against the flags=4 prevout carrying stateRoot',
      );
      assert.equal(
        bytesToHex(lotusBranchLeaf(LOTUS_REGTEST, lotusKeyhashProgram(lotusKeyhash(pubkey)))),
        receiveRoot,
      );
      // Outgoing payment and change outputs must be clean (no stateRoot).
      assert.ok(decoded.outputs.every((o) => o.stateRoot === undefined));
    } finally {
      wallet.dispose?.();
    }
  });
});
