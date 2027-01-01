import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  lotusTransactionIdentities,
  verifyLotusSignature,
} from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
} from '@givelotus/browser-connect';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');

async function withViteModules(fn) {
  const server = await startVite();
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const contractCallMod = await server.ssrLoadModule('/src/contract-call.js');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    const compilerVmMod = await server.ssrLoadModule('@givelotus/compiler/vm');
    const compilerClientMod = await server.ssrLoadModule('@givelotus/compiler/client');
    const checkoutMod = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    await fn({
      walletMod,
      networkMod,
      contractCallMod,
      intentMod,
      compilerGenericMod,
      compilerVmMod,
      compilerClientMod,
      CheckoutApproval: checkoutMod.default,
    });
  } finally {
    await server.close();
  }
}

function makeMockIndexer(utxosByRoot, txOutputsByTxid = new Map()) {
  const broadcasted = [];
  return {
    broadcasted,
    txOutputsByTxid,
    async tipHeight() {
      return 200;
    },
    async feeRate() {
      return { relayAtomsPerKcu: 10_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 };
    },
    async blockHash(height) {
      return height === 1 ? '11'.repeat(32) : height.toString(16).padStart(64, '0');
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0;
    },
    async listUnspent(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listOutputs(root) {
      return utxosByRoot.get(root) ?? [];
    },
    async listTransactionOutputs(txid) {
      return txOutputsByTxid.get(txid) ?? [];
    },
    async transactionState() {
      return 'unknown';
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex);
    },
  };
}

async function createFundedTestWallet(
  { walletMod, networkMod },
  { nativeCoins = [5_000_000n], seedByte = 7, txOutputsByTxid = new Map() } = {},
) {
  const seed = new Uint8Array(64).fill(seedByte);
  const checkpoint = { height: 1, hash: '11'.repeat(32) };
  const utxosByRoot = new Map();
  const indexer = makeMockIndexer(utxosByRoot, txOutputsByTxid);
  const store = walletMod.memoryLotusWalletStore();

  const wallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed,
    checkpoint,
    indexer,
    storeFor: () => store,
  });

  const firstAddr = wallet.localReceiveAddress().raw;
  const firstRoot = networkMod.lotusAddressRoot('regtest', firstAddr);
  utxosByRoot.set(
    firstRoot,
    nativeCoins.map((value, idx) => ({
      txid: (idx + 1).toString(16).padStart(64, '0'),
      outIdx: 0,
      value,
      height: 10,
      coinbase: false,
    })),
  );

  return { wallet, indexer, firstAddr, firstRoot };
}

function evaluateContractInputInVm({ compilerVmMod, rawTx, artifact, methodName, inputCoins, readCoins, chainId }) {
  const { decodeTransaction, evaluateScript, identityDigests, signingMessage } = compilerVmMod;
  const method = artifact.methods.find((m) => m.name === methodName);
  const decodedTx = decodeTransaction(rawTx);
  const ids = identityDigests(decodedTx, hexToUint8(chainId));
  const vmInputCoins = inputCoins.map((c) => ({
    flags: (c.tokenId ? 1 : 0) | (c.burn ? 2 : 0) | (c.stateRoot ? 4 : 0),
    value: c.value,
    ...(c.tokenId ? { tokenId: hexToUint8(c.tokenId) } : {}),
    ...(c.stateRoot ? { stateRoot: hexToUint8(c.stateRoot) } : {}),
    branches: c.branches.map(hexToUint8),
    paths: c.paths.map((p) => [...p]),
  }));
  const vmReadCoins = readCoins?.map((c) => ({
    flags: (c.tokenId ? 1 : 0) | (c.burn ? 2 : 0) | (c.stateRoot ? 4 : 0),
    value: c.value,
    ...(c.tokenId ? { tokenId: hexToUint8(c.tokenId) } : {}),
    ...(c.stateRoot ? { stateRoot: hexToUint8(c.stateRoot) } : {}),
    branches: c.branches.map(hexToUint8),
    paths: c.paths.map((p) => [...p]),
  }));
  const messages = {
    0: signingMessage(decodedTx, hexToUint8(chainId), vmInputCoins, 0, 0, 0),
    1: signingMessage(decodedTx, hexToUint8(chainId), vmInputCoins, 0, 0, 1),
    ...(decodedTx.outputs.length > 0
      ? { 2: signingMessage(decodedTx, hexToUint8(chainId), vmInputCoins, 0, 0, 2) }
      : {}),
  };
  const witness = decodedTx.inputs[0].witnesses[0];
  return evaluateScript(witness.script, witness.arguments, {
    invocation: {
      inputs: vmInputCoins.map((coin) => ({ flags: 1, coin })),
      outputs: decodedTx.outputs,
      ...(vmReadCoins ? { reads: vmReadCoins } : {}),
      invocationKind: 'spend',
      inputIndex: 0,
      branchRoot: hexToUint8(artifact.policy.root),
      selectedPathIndex: 0,
      selectedBranchIndex: 0,
      transaction: decodedTx,
      chainId: hexToUint8(chainId),
      txid: ids.txid,
    },
    signing: {
      selectedLeafHash: hexToUint8(method.leaf),
      messages,
      invocationKind: 'spend',
      inputIndex: 0,
      outputCount: decodedTx.outputs.length,
    },
  });
}

test('contract calls with read-only inputs: Path B1 walletChecks (TXREADCOUNT/READCOIN), Chronik resolution, and fail-closed checks', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, compilerGenericMod, compilerVmMod }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { compileContract } = compilerGenericMod;

    const oracleTxid = 'aa'.repeat(32);
    const oracleRoot = 'bb'.repeat(32);
    const oracleStateRoot = 'cd'.repeat(32);
    const txOutputsByTxid = new Map([
      [
        oracleTxid,
        [
          {
            outIdx: 1,
            value: 50_000n,
            branches: [oracleRoot],
            paths: [[0]],
            stateRoot: oracleStateRoot,
            spent: false,
          },
        ],
      ],
    ]);

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [5_000_000n], txOutputsByTxid },
    );

    const ownerPubHex = ctx.wallet.primaryPublicKeyHex;
    const source = `pragma edition "2026.5";
contract OracleSpend<owner: PublicKey, expected_state: StateRoot> {
  wallet invariant {
    require(tx.read_count == 1);
  }
  function spend(sig: Signature)
    wallet in {
      require(tx.reads[0].value >= 25000);
      require(tx.reads[0].state_root == expected_state);
    }
  {
    require(tx.read_count == 1);
    require(tx.reads[0].value >= 25000);
    require(tx.reads[0].state_root == expected_state);
    require(checksig(sig, owner));
  }
}`;
    const artifact = compileContract(source, {
      contract: 'OracleSpend',
      bindings: { OracleSpend: { owner: ownerPubHex, expected_state: oracleStateRoot } },
    });

    const contractCoin = {
      value: 200_000n,
      branches: [artifact.policy.root],
      paths: [[0]],
    };
    txOutputsByTxid.set('22'.repeat(32), [{ outIdx: 0, ...contractCoin, spent: false }]);

    // 1. Valid Path B1 call with read input -> walletCheck resolves read coin from Chronik and passes; VM verifies spend!
    let approvalSummary = null;
    const resp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'read-b1-ok',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { sig: null },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          reads: [{ prevTxid: oracleTxid, prevIndex: 1 }],
          outputs: [{ value: 190_000n, recipient: ctx.firstAddr }],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: 'https://oracle.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          approvalSummary = payload.contractCall;
          return { approved: true };
        },
      },
    );

    assert.ok(resp.result, `Expected Path B1 read call success, got ${JSON.stringify(resp.error)}`);
    assert.equal(approvalSummary.mode, 'spend');
    assert.equal(approvalSummary.readCount, 1);
    assert.match(approvalSummary.readsRoot, /^[0-9a-f]{64}$/);
    assert.equal(approvalSummary.walletChecks.total, 2);
    assert.equal(approvalSummary.walletChecks.passed, 2);

    const decoded = decodeLotusTransaction(LOTUS_REGTEST, resp.result.rawTx);
    assert.equal(decoded.inputs.length, 1);
    assert.equal(decoded.reads.length, 1);
    assert.equal(uint8ToHex(decoded.reads[0].txid), oracleTxid);
    assert.equal(decoded.reads[0].index, 1);
    const ids = lotusTransactionIdentities(LOTUS_REGTEST, decoded);
    assert.equal(uint8ToHex(ids.readsRoot), approvalSummary.readsRoot);

    const vmRes = evaluateContractInputInVm({
      compilerVmMod,
      rawTx: resp.result.rawTx,
      artifact,
      methodName: 'spend',
      inputCoins: [contractCoin],
      readCoins: [
        { value: 50_000n, branches: [oracleRoot], paths: [[0]], stateRoot: oracleStateRoot },
      ],
      chainId: ctx.wallet.chainId,
    });
    assert.equal(vmRes.success, true);

    // 2. Mismatched read coin stateRoot in Chronik -> walletCheck fails closed BEFORE approval
    txOutputsByTxid.set(oracleTxid, [
      {
        outIdx: 1,
        value: 50_000n,
        branches: [oracleRoot],
        paths: [[0]],
        stateRoot: 'ee'.repeat(32),
        spent: false,
      },
    ]);
    const wrongStateResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'read-b1-bad-state',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { sig: null },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          reads: [{ prevTxid: oracleTxid, prevIndex: 1 }],
          outputs: [{ value: 190_000n, recipient: ctx.firstAddr }],
        },
      },
      { verifiedOrigin: 'https://oracle.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          throw new Error('must not prompt when READCOIN wallet check fails');
        },
      },
    );
    assert.equal(wrongStateResp.error?.code, 'invalid_request');
    assert.match(wrongStateResp.error?.message ?? '', /wallet check.*in.*failed/i);

    // 3. Spent read coin in Chronik -> fails closed BEFORE approval
    txOutputsByTxid.set(oracleTxid, [
      {
        outIdx: 1,
        value: 50_000n,
        branches: [oracleRoot],
        paths: [[0]],
        stateRoot: oracleStateRoot,
        spent: true,
      },
    ]);
    const spentReadResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'read-b1-spent',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { sig: null },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          reads: [{ prevTxid: oracleTxid, prevIndex: 1 }],
          outputs: [{ value: 190_000n, recipient: ctx.firstAddr }],
        },
      },
      { verifiedOrigin: 'https://oracle.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          throw new Error('must not prompt when read coin is spent');
        },
      },
    );
    assert.equal(spentReadResp.error?.code, 'invalid_request');
    assert.match(spentReadResp.error?.message ?? '', /already spent/i);
  });
});

test('Path B2 co-fund with read-only inputs: exact +41 wire bytes / +82 CU fee accounting, no dust credit, duplicate/cap rejections, and signature verification', async () => {
  await withViteModules(async ({ walletMod, networkMod, contractCallMod, compilerGenericMod }) => {
    const { prepareVerifiedContractCall } = contractCallMod;
    const { compileContract } = compilerGenericMod;

    // Two distinct wallet coins: coin 1 (00..01:0) and coin 2 (00..02:0)
    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [1_000_000n, 1_000_000n] },
    );
    const ownerPubHex = ctx.wallet.primaryPublicKeyHex;
    const source = `pragma edition "2026.5";
contract CoFundRead<owner: PublicKey> {
  function topup(sig: Signature) {
    require(checksig(sig, owner));
  }
}`;
    const artifact = compileContract(source, {
      contract: 'CoFundRead',
      bindings: { CoFundRead: { owner: ownerPubHex } },
    });

    const contractCoin = {
      value: 100_000n,
      branches: [artifact.policy.root],
      paths: [[0]],
    };
    ctx.indexer.txOutputsByTxid.set('33'.repeat(32), [{ outIdx: 0, ...contractCoin, spent: false }]);
    const baseIntent = {
      kind: 'contractCall',
      artifact,
      method: 'topup',
      args: { sig: null },
      contractInputs: [{ prevTxid: '33'.repeat(32), prevIndex: 0, coin: contractCoin }],
      outputs: [{ value: 200_000n, branches: [artifact.policy.root], paths: [[0]] }],
      maxFeeAtoms: 50_000n,
    };

    // Baseline co-fund with 0 reads
    const prep0 = await prepareVerifiedContractCall({
      intent: baseIntent,
      caip2: LOTUS_REGTEST_CAIP2,
      wallet: ctx.wallet,
    });
    const exec0 = await prep0.execute({ broadcast: false });

    // Co-fund with 3 reads (one of which is the wallet's first coin 00..01:0 in canonical display/RPC order to verify wallet skips it!)
    const walletFirstCoinDisplayTxid = networkMod.rpcTxid('00'.repeat(31) + '01');
    const reads3 = [
      { prevTxid: walletFirstCoinDisplayTxid, prevIndex: 0 },
      { prevTxid: '44'.repeat(32), prevIndex: 2 },
      { prevTxid: '55'.repeat(32), prevIndex: 7 },
    ];
    const prep3 = await prepareVerifiedContractCall({
      intent: { ...baseIntent, reads: reads3 },
      caip2: LOTUS_REGTEST_CAIP2,
      wallet: ctx.wallet,
    });
    const exec3 = await prep3.execute({ broadcast: false });

    assert.equal(prep0.summary.mode, 'cofund');
    assert.equal(prep3.summary.mode, 'cofund');
    assert.equal(prep0.summary.readCount, 0);
    assert.equal(prep3.summary.readCount, 3);
    assert.match(prep3.summary.readsRoot, /^[0-9a-f]{64}$/);

    // Wire length increases by exactly 3 * 41 = 123 bytes
    assert.equal(exec3.rawTx.length - exec0.rawTx.length, 3 * 41);

    // Fee accounting: at 10_000 atoms/kCU (= 10 atoms/CU), 3 reads = 123 wire bytes = 246 CU,
    // zero script CU, zero dust removal credit -> exactly +2_460 atoms!
    assert.equal(prep3.summary.feeAtoms - prep0.summary.feeAtoms, 3n * 41n * 2n * 10n);

    // Verify wallet skipped 00..01:0 (used as read input) and funded from 00..02:0 instead!
    const decoded3 = decodeLotusTransaction(LOTUS_REGTEST, exec3.rawTx);
    assert.equal(decoded3.inputs.length, 2);
    assert.equal(decoded3.reads.length, 3);
    assert.equal(uint8ToHex(decoded3.inputs[1].prevTxid), '00'.repeat(31) + '02');

    // Verify BOTH BIP-340 signatures commit to the 3 read inputs
    const resolvedCoins = [
      { value: contractCoin.value, branches: [hexToUint8(artifact.policy.root)], paths: [[0]] },
      { value: 1_000_000n, branches: [hexToUint8(ctx.firstRoot)], paths: [[0]] },
    ];
    assert.equal(
      verifyLotusSignature(
        LOTUS_REGTEST,
        decoded3,
        resolvedCoins,
        { inputIndex: 0, witnessIndex: 0 },
        decoded3.inputs[0].witnesses[0].arguments[0],
        hexToUint8(ownerPubHex),
      ),
      true,
      'Co-fund contract input 0 signature must verify with reads',
    );
    assert.equal(
      verifyLotusSignature(
        LOTUS_REGTEST,
        decoded3,
        resolvedCoins,
        { inputIndex: 1, witnessIndex: 0 },
        decoded3.inputs[1].witnesses[0].arguments[0],
        decoded3.inputs[1].witnesses[0].arguments[1],
      ),
      true,
      'Co-fund wallet funding input 1 signature must verify with reads',
    );

    // Reject duplicate outpoint (read matching contractInput)
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: { ...baseIntent, reads: [{ prevTxid: '33'.repeat(32), prevIndex: 0 }] },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /Duplicate input outpoint/,
    );

    // Reject duplicate outpoint within reads
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: {
            ...baseIntent,
            reads: [
              { prevTxid: '44'.repeat(32), prevIndex: 1 },
              { prevTxid: '44'.repeat(32), prevIndex: 1 },
            ],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /Duplicate input outpoint/,
    );

    // Reject Path B2 with 255 reads (1 contract + >=1 funding + 255 reads > 256)
    const reads255 = Array.from({ length: 255 }, (_, i) => ({ prevTxid: '88'.repeat(32), prevIndex: i }));
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: { ...baseIntent, reads: reads255 },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /C06 cap of 256/,
    );

    // Path B1 accepts 255 reads (1 + 255 = 256), rejects 256 reads (257 > 256)
    const spendIntent = {
      ...baseIntent,
      outputs: [{ value: 90_000n, branches: [artifact.policy.root], paths: [[0]] }],
    };
    const prep255B1 = await prepareVerifiedContractCall({
      intent: { ...spendIntent, reads: reads255 },
      caip2: LOTUS_REGTEST_CAIP2,
      wallet: ctx.wallet,
    });
    assert.equal(prep255B1.summary.readCount, 255);

    const reads256 = [...reads255, { prevTxid: '88'.repeat(32), prevIndex: 255 }];
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: { ...spendIntent, reads: reads256 },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /C06 cap of 256/,
    );

    // Path A (fund without contractInputs) rejects reads
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: {
            kind: 'contractCall',
            artifact,
            method: 'topup',
            contractInputs: [],
            reads: [{ prevTxid: '44'.repeat(32), prevIndex: 0 }],
            outputs: [{ value: 100_000n, branches: [artifact.policy.root], paths: [[0]] }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /Read-only inputs require spending a contract input/,
    );
  });
});

test('all natively supported schemes (BIP340, secp256k1-ecdsa, P-256, Ed25519) sign and verify across Path B1, Path B2, reads, and sighash modes 0/1/2', async () => {
  await withViteModules(async ({ walletMod, networkMod, contractCallMod, compilerGenericMod, compilerVmMod }) => {
    const { prepareVerifiedContractCall } = contractCallMod;
    const { compileContract } = compilerGenericMod;

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [2_000_000n, 2_000_000n] },
    );
    // Deterministic derivation check: second wallet with same seed produces identical scheme pubkeys
    const ctxSameSeed = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [2_000_000n] },
    );

    const schemes = [
      { id: 0, scheme: 'bip340-signature', keyLen: 32 },
      { id: 1, scheme: 'p256-signature', keyLen: 33 },
      { id: 2, scheme: 'ed25519-signature', keyLen: 32 },
      { id: 3, scheme: 'secp256k1-ecdsa-signature', keyLen: 33 },
    ];

    const pubkeys = new Set();
    for (const s of schemes) {
      const pk0 = ctx.wallet.publicKeyForScheme(s.scheme, 0);
      const pk0Repeat = ctxSameSeed.wallet.publicKeyForScheme(s.scheme, 0);
      assert.equal(pk0, pk0Repeat, `${s.scheme} derivation must be deterministic`);
      assert.equal(pk0.length, s.keyLen * 2, `${s.scheme} pubkey byte width`);
      pubkeys.add(pk0);
    }
    assert.equal(pubkeys.size, 4, 'Each signature scheme must derive a distinct domain-separated public key');

    const readInputs = [{ prevTxid: '99'.repeat(32), prevIndex: 3 }];

    // 1. Single-key checksig_with for all 4 schemes in BOTH Path B1 (spend) and Path B2 (cofund) with reads!
    for (const { id, scheme, keyLen } of schemes) {
      const pkHex = ctx.wallet.publicKeyForScheme(scheme, 0);
      const src = `pragma edition "2026.5";
contract SchemeSingle<k: Bytes(${keyLen})> {
  function spend(s: Bytes(64)) {
    require(checksig_with(s, k, ${id}));
  }
}`;
      const artifact = compileContract(src, {
        contract: 'SchemeSingle',
        bindings: { SchemeSingle: { k: pkHex } },
      });
      const coin = { value: 150_000n, branches: [artifact.policy.root], paths: [[0]] };
      ctx.indexer.txOutputsByTxid.set('12'.repeat(32), [{ outIdx: 0, ...coin, spent: false }]);
      ctx.indexer.txOutputsByTxid.set('13'.repeat(32), [{ outIdx: 0, ...coin, spent: false }]);

      // Path B1 (single-input spend) with reads
      const prepB1 = await prepareVerifiedContractCall({
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { s: null },
          contractInputs: [{ prevTxid: '12'.repeat(32), prevIndex: 0, coin }],
          reads: readInputs,
          outputs: [{ value: 140_000n, recipient: ctx.firstAddr }],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: ctx.wallet,
      });
      const execB1 = await prepB1.execute({ broadcast: false });
      const decB1 = decodeLotusTransaction(LOTUS_REGTEST, execB1.rawTx);
      const sigB1 = decB1.inputs[0].witnesses[0].arguments[0];
      assert.equal(sigB1.length, 64, `Path B1 ${scheme} signature must be 64 bytes`);
      const vmB1 = evaluateContractInputInVm({
        compilerVmMod,
        rawTx: execB1.rawTx,
        artifact,
        methodName: 'spend',
        inputCoins: [coin],
        chainId: ctx.wallet.chainId,
      });
      assert.equal(vmB1.success, true, `Path B1 ${scheme} must verify in P03 VM`);

      // Path B2 (co-funded spend) with reads
      const prepB2 = await prepareVerifiedContractCall({
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { s: null },
          contractInputs: [{ prevTxid: '13'.repeat(32), prevIndex: 0, coin }],
          reads: readInputs,
          outputs: [{ value: 250_000n, branches: [artifact.policy.root], paths: [[0]] }],
          maxFeeAtoms: 1_000_000n,
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: ctx.wallet,
      });
      const execB2 = await prepB2.execute({ broadcast: false });
      const decB2 = decodeLotusTransaction(LOTUS_REGTEST, execB2.rawTx);
      const sigB2 = decB2.inputs[0].witnesses[0].arguments[0];
      assert.equal(sigB2.length, 64, `Path B2 ${scheme} signature must be 64 bytes`);
      const vmB2 = evaluateContractInputInVm({
        compilerVmMod,
        rawTx: execB2.rawTx,
        artifact,
        methodName: 'spend',
        inputCoins: [
          coin,
          { value: 2_000_000n, branches: [ctx.firstRoot], paths: [[0]] },
        ],
        chainId: ctx.wallet.chainId,
      });
      assert.equal(vmB2.success, true, `Path B2 ${scheme} must verify in P03 VM`);
    }

    // 2. CHECKDATAMULTISIG with sighash modes 0, 1, AND 2 (including reads, verifying NO trailing mode byte!)
    //    and bitfield selecting key indices 0 and 2 (derived at receive index 0 and 1)!
    for (const { id, scheme, keyLen } of schemes) {
      const k1 = ctx.wallet.publicKeyForScheme(scheme, 0);
      const k2 = '02' + 'ab'.repeat(keyLen - 1); // third-party unselected key
      const k3 = ctx.wallet.publicKeyForScheme(scheme, 1);

      for (const sighashMode of [0, 1, 2]) {
        const src = `pragma edition "2026.5";
contract MultiMode<k1: Bytes(${keyLen}), k2: Bytes(${keyLen}), k3: Bytes(${keyLen})> {
  function spend(signers: Bytes(1), s1: Bytes(64), s2: Bytes(64)) {
    require(checkdatamultisig(signers, s1, s2, bytes32(sighash(${sighashMode})), k1, k2, k3, 2, ${id}));
  }
}`;
        const artifact = compileContract(src, {
          contract: 'MultiMode',
          bindings: { MultiMode: { k1, k2, k3 } },
        });
        assert.equal(artifact.methods[0].args[1].signs.sighash, sighashMode);
        assert.equal(artifact.methods[0].args[2].signs.sighash, sighashMode);

        const coin = { value: 150_000n, branches: [artifact.policy.root], paths: [[0]] };
        ctx.indexer.txOutputsByTxid.set('14'.repeat(32), [{ outIdx: 0, ...coin, spent: false }]);
        const prep = await prepareVerifiedContractCall({
          intent: {
            kind: 'contractCall',
            artifact,
            method: 'spend',
            args: { signers: '05', s1: null, s2: null },
            contractInputs: [{ prevTxid: '14'.repeat(32), prevIndex: 0, coin }],
            reads: readInputs,
            outputs: [{ value: 140_000n, recipient: ctx.firstAddr }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        });
        const exec = await prep.execute({ broadcast: false });
        const decoded = decodeLotusTransaction(LOTUS_REGTEST, exec.rawTx);
        const args = decoded.inputs[0].witnesses[0].arguments;
        assert.equal(args[1].length, 64, `${scheme} mode ${sighashMode} CHECKDATAMULTISIG sig1 must be 64B (no mode suffix)`);
        assert.equal(args[2].length, 64, `${scheme} mode ${sighashMode} CHECKDATAMULTISIG sig2 must be 64B (no mode suffix)`);

        const vmRes = evaluateContractInputInVm({
          compilerVmMod,
          rawTx: exec.rawTx,
          artifact,
          methodName: 'spend',
          inputCoins: [coin],
          chainId: ctx.wallet.chainId,
        });
        assert.equal(vmRes.success, true, `${scheme} multisig mode ${sighashMode} with reads must verify in P03 VM`);
      }
    }

    // 3. Uncontrolled key fails closed during signing
    const otherWallet = await createFundedTestWallet({ walletMod, networkMod }, { seedByte: 99 });
    const foreignP256Key = otherWallet.wallet.publicKeyForScheme('p256-signature', 0);
    const foreignArt = compileContract(
      `pragma edition "2026.5";
contract ForeignP256<k: Bytes(33)> {
  function spend(s: Bytes(64)) { require(checksig_with(s, k, 1)); }
}`,
      { contract: 'ForeignP256', bindings: { ForeignP256: { k: foreignP256Key } } },
    );
    ctx.indexer.txOutputsByTxid.set('15'.repeat(32), [
      { outIdx: 0, value: 100_000n, branches: [foreignArt.policy.root], paths: [[0]], spent: false },
    ]);
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: {
            kind: 'contractCall',
            artifact: foreignArt,
            method: 'spend',
            args: { s: null },
            contractInputs: [
              {
                prevTxid: '15'.repeat(32),
                prevIndex: 0,
                coin: { value: 100_000n, branches: [foreignArt.policy.root], paths: [[0]] },
              },
            ],
            outputs: [{ value: 90_000n, recipient: ctx.firstAddr }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /Wallet does not control p256-signature signing key/,
    );
  });
});

test('native CHECKSIG (`param.type === Signature`) is signed in mode 00, whatever mode the file names', async () => {
  await withViteModules(async ({ walletMod, networkMod, contractCallMod, compilerGenericMod, compilerVmMod }) => {
    const { signWalletFilledArg, signaturePlaceholderLength } = contractCallMod;
    const { compileContract } = compilerGenericMod;
    const { encodeLotusTransaction, lotusSignatureMessage } = await import('@givelotus/nakamoto/lotus');

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [2_000_000n] },
    );
    const ownerPubHex = ctx.wallet.primaryPublicKeyHex;
    const baseArt = compileContract(
      `pragma edition "2026.5";
contract NativeMode<owner: PublicKey> {
  function spend(sig: Signature) { require(checksig(sig, owner)); }
}`,
      { contract: 'NativeMode', bindings: { NativeMode: { owner: ownerPubHex } } },
    );

    assert.equal(signaturePlaceholderLength({ name: 'sig', type: 'Signature' }), 64);
    assert.equal(signaturePlaceholderLength({ name: 'sig', type: 'Signature', signs: { sighash: 0 } }), 64);
    assert.equal(signaturePlaceholderLength({ name: 'sig', type: 'Signature', signs: { sighash: 1 } }), 64);
    assert.equal(signaturePlaceholderLength({ name: 'sig', type: 'Signature', signs: { sighash: 2 } }), 64);

    const method = baseArt.methods[0];
    const coin = { value: 150_000n, branches: [baseArt.policy.root], paths: [[0]] };
    const lotusCoin = { value: coin.value, branches: [hexToUint8(baseArt.policy.root)], paths: [[0]] };
    const reads = [{ txid: hexToUint8('77'.repeat(32)), index: 0 }];
    const baseTx = {
      lock: { kind: 0, value: 0n },
      inputs: [
        {
          kind: 'spend',
          prevTxid: hexToUint8('16'.repeat(32)),
          prevIndex: 0,
          sequence: 0xffffffff,
          pathIndex: 0,
          witnesses: [
            {
              script: hexToUint8(method.scriptHex),
              siblings: method.proof.map(hexToUint8),
              arguments: [new Uint8Array(0)],
            },
          ],
        },
      ],
      reads,
      outputs: [{ value: 140_000n, branches: [hexToUint8(ctx.firstRoot)], paths: [[0]] }],
    };

    for (const mode of [0, 1, 2]) {
      const param = { name: 'sig', type: 'Signature', signs: { sighash: mode, key: 'owner' } };
      const digest = lotusSignatureMessage(LOTUS_REGTEST, baseTx, [lotusCoin], {
        inputIndex: 0,
        witnessIndex: 0,
        mode: 0,
      });
      const operand = signWalletFilledArg({
        artifact: baseArt,
        methodSpec: method,
        param,
        coercedArgs: { sig: null },
        digestBytes: digest,
        wallet: ctx.wallet,
      });

      assert.equal(operand.length, 64, `file mode ${mode}: no mode byte`);

      const signedTx = {
        ...baseTx,
        inputs: [
          {
            ...baseTx.inputs[0],
            witnesses: [{ ...baseTx.inputs[0].witnesses[0], arguments: [operand] }],
          },
        ],
      };
      const rawTx = encodeLotusTransaction(LOTUS_REGTEST, signedTx);
      const decoded = decodeLotusTransaction(LOTUS_REGTEST, rawTx);
      assert.equal(
        verifyLotusSignature(
          LOTUS_REGTEST,
          decoded,
          [lotusCoin],
          { inputIndex: 0, witnessIndex: 0 },
          operand,
          hexToUint8(ownerPubHex),
        ),
        true,
        `verifyLotusSignature must accept native CHECKSIG with reads (file mode ${mode})`,
      );
      const vmRes = evaluateContractInputInVm({
        compilerVmMod,
        rawTx,
        artifact: baseArt,
        methodName: 'spend',
        inputCoins: [coin],
        chainId: ctx.wallet.chainId,
      });
      assert.equal(vmRes.success, true, `P03 VM must accept native CHECKSIG with reads (file mode ${mode})`);
    }
  });
});

test('a signature covers only a part of the transaction when the script needs that, never because the file says so', async () => {
  await withViteModules(async ({ walletMod, networkMod, contractCallMod, compilerGenericMod, CheckoutApproval }) => {
    const { prepareVerifiedContractCall } = contractCallMod;
    const { compileContract } = compilerGenericMod;
    const { lotusSignatureMessage } = await import('@givelotus/nakamoto/lotus');
    const { schnorr } = await import('@noble/curves/secp256k1');
    const ctx = await createFundedTestWallet({ walletMod, networkMod });
    const key = (index) => ctx.wallet.publicKeyForScheme('bip340-signature', index);
    const compile = (name, bindings, body) =>
      compileContract(`pragma edition "2026.5";\ncontract ${name}<${Object.keys(bindings).map((k) => `${k}: ${bindings[k].length === 64 ? 'PublicKey' : `Bytes(${bindings[k].length / 2})`}`).join(', ')}> { ${body} }`, {
        contract: name,
        bindings: { [name]: bindings },
      });
    /** The artifact, with other words about some arguments. */
    const relabel = (artifact, changes) => {
      const file = structuredClone(artifact);
      for (const param of file.methods[0].args) Object.assign(param, changes[param.name]);
      return file;
    };
    const asks = (sighash, keyName = 'owner') => ({
      type: 'Bytes(64)',
      encoding: 'bip340-signature',
      signs: { sighash, key: keyName },
    });
    const coinOf = (artifact) => ({ value: 150_000n, branches: [artifact.policy.root], paths: [[0]] });
    const prepare = (artifact, args) => {
      const coin = coinOf(artifact);
      ctx.indexer.txOutputsByTxid.set('31'.repeat(32), [{ outIdx: 0, ...coin, spent: false }]);
      return prepareVerifiedContractCall({
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args,
          contractInputs: [{ prevTxid: '31'.repeat(32), prevIndex: 0 }],
          outputs: [{ value: 40_000n, recipient: ctx.firstAddr }, { value: 100_000n, recipient: ctx.firstAddr }],
        },
        caip2: LOTUS_REGTEST_CAIP2,
        wallet: ctx.wallet,
      });
    };
    const digest = (artifact, tx, mode) => {
      const coin = coinOf(artifact);
      const resolved = [{ ...coin, branches: coin.branches.map(hexToUint8) }];
      return lotusSignatureMessage(LOTUS_REGTEST, tx, resolved, { inputIndex: 0, witnessIndex: 0, mode });
    };
    /** The mode in which the wallet signed each argument, by name. */
    const signedModes = async (artifact, args) => {
      const prepared = await prepare(artifact, args);
      const tx = decodeLotusTransaction(LOTUS_REGTEST, (await prepared.execute({ broadcast: false })).rawTx);
      const modes = {};
      artifact.methods[0].args.forEach((param, k) => {
        if (args[param.name] !== null) return;
        const signature = tx.inputs[0].witnesses[0].arguments[k];
        assert.equal(signature.length, 64, param.name);
        modes[param.name] = [0, 1, 2].filter((mode) =>
          [0, 1].some((index) => schnorr.verify(signature, digest(artifact, tx, mode), key(index))),
        );
      });
      return { modes, open: prepared.summary.notFixedBySignature.map((o) => o.value), tx, prepared };
    };

    // Arguments that the call passes without.
    const spare = compile('Spare', { owner: key(0) },
      'function spend(sig: Signature, memo: Bytes(64)) { require(checksig(sig, owner)); }');
    const either = compile('Either', { alice: key(0), bob: 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5' },
      'function spend(a: Signature, b: Signature) { require(checksig(a, alice) || checksig(b, bob)); }');
    const twoOfThree = compileContract(
      fs.readFileSync(new URL('../../../tools/lotus-compiler/std/custody/multisig-2of3.lotus', import.meta.url), 'utf8'),
      { contract: 'Multisig2of3', bindings: { Multisig2of3: { pk1: key(0), pk2: key(1), pk3: key(0) } } },
    );
    for (const mode of [1, 2]) {
      const memo = await signedModes(relabel(spare, { memo: asks(mode) }), { sig: null, memo: null });
      assert.deepEqual([memo.modes, memo.open], [{ sig: [0], memo: [0] }, []], `unused argument, mode ${mode}`);
      const one = await signedModes(relabel(either, { b: asks(mode, 'alice') }), { a: null, b: null });
      assert.deepEqual([one.modes, one.open], [{ a: [0], b: [0] }, []], `one of two, mode ${mode}`);
      const two = await signedModes(
        relabel(twoOfThree, { sig2: asks(0, 'pk2'), sig3: asks(mode, 'pk1') }),
        { sig1: null, sig2: null, sig3: null },
      );
      assert.deepEqual([two.modes, two.open], [{ sig1: [0], sig2: [0], sig3: [0] }, []], `two of three, mode ${mode}`);
    }

    // Contracts that ask for a partial signature get one, and nothing beside it does.
    const partial = (mode, more = '', checks = '') => compile('Partial', { owner: key(0) },
      `function spend(signers: Bytes(1), part: Bytes(64)${more}) { require(checkdatamultisig(signers, part, bytes32(sighash(${mode})), owner, 1, 0)); ${checks} }`);
    const honest1 = await signedModes(partial(1), { signers: '01', part: null });
    assert.deepEqual([honest1.modes, honest1.open], [{ part: [1] }, []]);
    const honest2 = await signedModes(partial(2), { signers: '01', part: null });
    assert.deepEqual([honest2.modes, honest2.open], [{ part: [2] }, [110_000n]]);
    const withSpare = partial(2, ', memo: Bytes(64)');
    const mixed = await signedModes(relabel(withSpare, { memo: asks(2) }), { signers: '01', part: null, memo: null });
    assert.deepEqual([mixed.modes, mixed.open], [{ part: [2], memo: [0] }, [110_000n]]);
    // The screen names what a partial signature leaves open, whatever else is signed.
    const unneeded = await signedModes(relabel(withSpare, { memo: { type: 'Signature' } }), { signers: '01', part: null, memo: null });
    assert.deepEqual([unneeded.modes, unneeded.open], [{ part: [2], memo: [0] }, [110_000n]]);
    const dataFull = partial(2, ', full: Bytes(64)', 'require(checkdatamultisig(signers, full, bytes32(sighash(0)), owner, 1, 0));');
    const both = await signedModes(dataFull, { signers: '01', part: null, full: null });
    assert.deepEqual([both.modes, both.open], [{ part: [2], full: [0] }, [110_000n]]);
    const checksigFull = await signedModes(
      partial(2, ', full: Signature', 'require(checksig(full, owner));'), { signers: '01', part: null, full: null });
    assert.deepEqual([checksigFull.modes, checksigFull.open], [{ part: [2], full: [0] }, [110_000n]]);

    const twoKeys = compile('TwoKeys', { a: key(0), b: key(1) },
      `function spend(signers: Bytes(1), partA: Bytes(64), partB: Bytes(64), fullA: Signature, fullB: Signature) {
        require(checkdatamultisig(signers, partA, bytes32(sighash(2)), a, 1, 0)); require(checkdatamultisig(signers, partB, bytes32(sighash(2)), b, 1, 0));
        require(checksig(fullA, a)); require(checksig(fullB, b)); }`);
    const bothKeys = await signedModes(
      relabel(twoKeys, { fullA: { signs: { sighash: 0, key: 'a' } }, fullB: { signs: { sighash: 0, key: 'b' } } }),
      { signers: '01', partA: null, partB: null, fullA: null, fullB: null },
    );
    assert.deepEqual([bothKeys.modes, bothKeys.open], [{ partA: [2], partB: [2], fullA: [0], fullB: [0] }, [110_000n]]);

    // A message that the site passes in is not the script asking for a mode.
    const message = compile('Message', { owner: key(0) },
      'function spend(sig: Signature, note: Bytes(64), message: Bytes32) { require(checksig(sig, owner)); require(checkdatasig(note, message, owner, 0)); }');
    const messageFile = relabel(message, { note: asks(2) });
    const { tx } = honest2;
    const sameTx = structuredClone({ lock: tx.lock, inputs: tx.inputs, outputs: tx.outputs });
    sameTx.inputs[0].witnesses = [{ script: hexToUint8(message.methods[0].scriptHex), siblings: [], arguments: [] }];
    for (const mode of [0, 2]) {
      const args = { sig: null, note: null, message: uint8ToHex(digest(message, sameTx, mode)) };
      if (mode === 0) {
        assert.deepEqual((await signedModes(messageFile, args)).modes, { sig: [0], note: [0] });
      } else {
        await assert.rejects(prepare(messageFile, args), (err) => {
          assert.match(err.message, /Contract VM execution failed/);
          assert.doesNotMatch(err.message, /[0-9a-f]{64}/i);
          return true;
        });
      }
    }

    // We cannot check an ML-DSA signature here. The wallet still finds out what the rest of the script needs.
    const mlDsa = (rest) => compile('Hybrid', { owner: key(0), pq: 'ab'.repeat(1312) },
      `function spend(signers: Bytes(1), part: Bytes(64), pqSig: Bytes(2420), memo: Bytes(64)${rest ? ', sig: Signature' : ''}) { require(checkdatasig(pqSig, bytes32(sighash(0)), pq, 4)); require(checkdatamultisig(signers, part, bytes32(sighash(2)), owner, 1, 0)); ${rest} }`);
    const pqArgs = { signers: '01', part: null, pqSig: new Uint8Array(2420).fill(0x55), memo: '00'.repeat(64) };
    const hybrid = await signedModes(mlDsa(''), pqArgs);
    assert.deepEqual([hybrid.modes, hybrid.open], [{ part: [2] }, [110_000n]]);
    const hybridChecksig = await signedModes(mlDsa('require(checksig(sig, owner));'), { ...pqArgs, sig: null });
    assert.deepEqual([hybridChecksig.modes, hybridChecksig.open], [{ part: [2], sig: [0] }, [110_000n]]);
    const hybridMemo = await signedModes(relabel(mlDsa(''), { memo: asks(2) }), { ...pqArgs, memo: null });
    assert.deepEqual([hybridMemo.modes, hybridMemo.open], [{ part: [2], memo: [0] }, [110_000n]]);

    // The screen says that the code matches the address only for a contract that is spent.
    const render = (contractCall) => renderToString(createSSRApp(CheckoutApproval, {
      kind: 'contractCall', origin: 'https://site.example', amountAtoms: 1n, feeAtoms: 1n, contractCall,
    }));
    const { summary } = honest2.prepared;
    assert.match(await render(summary), /Contract code matches its address/);
    assert.doesNotMatch(await render({ ...summary, branchRoots: ['ab'.repeat(32)] }), /Contract guarantees|matches its address/);
    assert.doesNotMatch(await render({ ...summary, branchRoots: undefined }), /Contract guarantees|matches its address/);
  });
});

test('the built-in StandardTransferRules script is what the compiler makes, and its leaf is the root', async () => {
  await withViteModules(async ({ contractCallMod, compilerGenericMod, compilerVmMod }) => {
    const { STANDARD_TRANSFER_RULES } = contractCallMod;
    const source = fs.readFileSync(new URL('../../../tools/lotus-compiler/std/tokens/standard-transfer-rules.lotus', import.meta.url), 'utf8');
    const built = compilerGenericMod.compileContract(source, {
      contract: 'StandardTransferRules',
      bindings: { StandardTransferRules: {} },
    });
    assert.deepEqual(built.methods.map((m) => [m.scriptHex, m.proof]), [[uint8ToHex(STANDARD_TRANSFER_RULES.scriptBytes), []]]);
    assert.equal(built.policy.root, STANDARD_TRANSFER_RULES.root);
    assert.equal(uint8ToHex(compilerVmMod.branchLeafHash(STANDARD_TRANSFER_RULES.scriptBytes)), STANDARD_TRANSFER_RULES.root);
  });
});

test('placeholder sizing (including ML-DSA-44/65/87), pre-signed encoding validation, and fail-closed rejection of SHRINCS / unsupported schemes', async () => {
  await withViteModules(async ({ walletMod, networkMod, contractCallMod, compilerGenericMod }) => {
    const {
      coerceCallArgs,
      prepareVerifiedContractCall,
      signaturePlaceholderBytes,
      signaturePlaceholderLength,
    } = contractCallMod;
    const { compileContract } = compilerGenericMod;

    // 1. Exact placeholder byte lengths for all schemes
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(64)', encoding: 'bip340-signature' }), 64);
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(64)', encoding: 'p256-signature' }), 64);
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(64)', encoding: 'ed25519-signature' }), 64);
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(64)', encoding: 'secp256k1-ecdsa-signature' }), 64);
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(2420)', encoding: 'ml-dsa-44-signature' }), 2420);
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(3309)', encoding: 'ml-dsa-65-signature' }), 3309);
    assert.equal(signaturePlaceholderLength({ name: 's', type: 'Bytes(4627)', encoding: 'ml-dsa-87-signature' }), 4627);
    assert.equal(signaturePlaceholderBytes({ name: 's', type: 'Bytes(4627)', encoding: 'ml-dsa-87-signature' }).length, 4627);

    // 2. SHRINCS and unknown schemes ALWAYS fail closed
    assert.throws(
      () => signaturePlaceholderLength({ name: 's', type: 'Bytes(5777)', encoding: 'shrincs-signature' }),
      /Unsupported signature scheme "shrincs-signature"/,
    );
    assert.throws(
      () => signaturePlaceholderLength({ name: 's', type: 'Bytes(96)', encoding: 'p384-signature' }),
      /Unsupported signature scheme "p384-signature"/,
    );

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [2_000_000n] },
    );
    assert.equal(ctx.wallet.supportsSignatureScheme('bip340-signature'), true);
    assert.equal(ctx.wallet.supportsSignatureScheme('secp256k1-ecdsa-signature'), true);
    assert.equal(ctx.wallet.supportsSignatureScheme('p256-signature'), true);
    assert.equal(ctx.wallet.supportsSignatureScheme('ed25519-signature'), true);
    assert.equal(ctx.wallet.supportsSignatureScheme('ml-dsa-44-signature'), false);
    assert.equal(ctx.wallet.supportsSignatureScheme('ml-dsa-65-signature'), false);
    assert.equal(ctx.wallet.supportsSignatureScheme('ml-dsa-87-signature'), false);
    assert.equal(ctx.wallet.supportsSignatureScheme('shrincs-signature'), false);

    assert.throws(() => ctx.wallet.publicKeyForScheme('shrincs-signature'), /Unsupported contract signature scheme/);
    assert.throws(() => ctx.wallet.publicKeyForScheme('ml-dsa-44-signature'), /Unsupported contract signature scheme/);
    assert.throws(
      () => ctx.wallet.signContractDigestForScheme('shrincs-signature', '11'.repeat(32)),
      /Unsupported contract signature scheme/,
    );
    assert.throws(
      () => ctx.wallet.signContractDigestForScheme('ml-dsa-65-signature', '11'.repeat(32)),
      /Unsupported contract signature scheme/,
    );

    // 3. Compiled SHRINCS contract: wallet-filled `null` FAILS CLOSED (never silently signed with BIP340!)
    const shrincsArt = compileContract(
      `pragma edition "2026.5";
contract ShrincsVault<owner: Bytes(48)> {
  function spend(sig: Bytes(5777)) {
    require(checkdatasig(sig, bytes32(sighash(0)), owner, 7));
  }
}`,
      { contract: 'ShrincsVault', bindings: { ShrincsVault: { owner: 'aa'.repeat(48) } } },
    );
    assert.equal(shrincsArt.methods[0].args[0].encoding, 'shrincs-signature');
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: {
            kind: 'contractCall',
            artifact: shrincsArt,
            method: 'spend',
            args: { sig: null },
            contractInputs: [
              {
                prevTxid: '21'.repeat(32),
                prevIndex: 0,
                coin: { value: 200_000n, branches: [shrincsArt.policy.root], paths: [[0]] },
              },
            ],
            outputs: [{ value: 180_000n, recipient: ctx.firstAddr }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /Unsupported signature scheme "shrincs-signature"/,
    );

    // 4. Compiled ML-DSA-44 contract:
    //    (a) wallet-filled `null` on real LotusWallet FAILS CLOSED (no @noble/post-quantum installed)
    //    (b) pre-signed wrong length FAILS CLOSED
    //    (c) pre-signed exact 2420 bytes succeeds
    //    (d) custom wallet supporting ml-dsa-44 prices 2420-byte placeholder accurately in Path B2 feeForShape!
    const mldsa44Art = compileContract(
      `pragma edition "2026.5";
contract MlDsa44Vault<owner: Bytes(1312)> {
  function spend(sig: Bytes(2420)) {
    require(checkdatasig(sig, bytes32(sighash(0)), owner, 4));
  }
}`,
      { contract: 'MlDsa44Vault', bindings: { MlDsa44Vault: { owner: 'ab'.repeat(1312) } } },
    );
    assert.equal(mldsa44Art.methods[0].args[0].encoding, 'ml-dsa-44-signature');

    const mldsaCoin = { value: 200_000n, branches: [mldsa44Art.policy.root], paths: [[0]] };
    ctx.indexer.txOutputsByTxid.set('22'.repeat(32), [{ outIdx: 0, ...mldsaCoin, spent: false }]);
    ctx.indexer.txOutputsByTxid.set('23'.repeat(32), [{ outIdx: 0, ...mldsaCoin, spent: false }]);

    // (a) LotusWallet fails closed on null ML-DSA-44
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: {
            kind: 'contractCall',
            artifact: mldsa44Art,
            method: 'spend',
            args: { sig: null },
            contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: mldsaCoin }],
            outputs: [{ value: 180_000n, recipient: ctx.firstAddr }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /Unsupported signature scheme "ml-dsa-44-signature"/,
    );

    // (b) Pre-signed wrong length (64B instead of 2420B) fails closed
    await assert.rejects(
      () =>
        prepareVerifiedContractCall({
          intent: {
            kind: 'contractCall',
            artifact: mldsa44Art,
            method: 'spend',
            args: { sig: '11'.repeat(64) },
            contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: mldsaCoin }],
            outputs: [{ value: 180_000n, recipient: ctx.firstAddr }],
          },
          caip2: LOTUS_REGTEST_CAIP2,
          wallet: ctx.wallet,
        }),
      /must be exactly 2420 bytes/,
    );

    // (c) Pre-signed exact 2420 bytes succeeds in Path B1
    const preSignedMldsa = await prepareVerifiedContractCall({
      intent: {
        kind: 'contractCall',
        artifact: mldsa44Art,
        method: 'spend',
        args: { sig: new Uint8Array(2420).fill(0x55) },
        contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: mldsaCoin }],
        outputs: [{ value: 150_000n, recipient: ctx.firstAddr }],
      },
      caip2: LOTUS_REGTEST_CAIP2,
      wallet: ctx.wallet,
    });
    const preSignedExec = await preSignedMldsa.execute({ broadcast: false });
    const preSignedDec = decodeLotusTransaction(LOTUS_REGTEST, preSignedExec.rawTx);
    assert.equal(preSignedDec.inputs[0].witnesses[0].arguments[0].length, 2420);

    // (d) Custom ML-DSA-capable wallet wrapper: verifies Path B2 feeForShape prices 2420-byte placeholder!
    const mldsaMockWallet = Object.create(ctx.wallet, {
      supportedSignatureSchemes: { value: ['bip340-signature', 'ml-dsa-44-signature'] },
      signContractDigestForScheme: {
        value(scheme, digestHex, pubKeyHex) {
          if (scheme === 'ml-dsa-44-signature') {
            return new Uint8Array(2420).fill(0x77);
          }
          return ctx.wallet.signContractDigestForScheme(scheme, digestHex, pubKeyHex);
        },
      },
    });
    const mldsaCoFund = await prepareVerifiedContractCall({
      intent: {
        kind: 'contractCall',
        artifact: mldsa44Art,
        method: 'spend',
        args: { sig: null },
        contractInputs: [{ prevTxid: '23'.repeat(32), prevIndex: 0, coin: mldsaCoin }],
        outputs: [{ value: 300_000n, branches: [mldsa44Art.policy.root], paths: [[0]] }],
        maxFeeAtoms: 500_000n,
      },
      caip2: LOTUS_REGTEST_CAIP2,
      wallet: mldsaMockWallet,
    });
    const mldsaCoFundExec = await mldsaCoFund.execute({ broadcast: false });
    // Compare fee against a 64B-sig placeholder: 2420B adds at least (2420 - 64) * 2 = 4712 CU = 47_120 atoms!
    assert.ok(
      mldsaCoFund.summary.feeAtoms > 50_000n,
      `Expected ML-DSA-44 co-fund fee (${mldsaCoFund.summary.feeAtoms}) to price 2420-byte placeholder`,
    );
    const mldsaDec = decodeLotusTransaction(LOTUS_REGTEST, mldsaCoFundExec.rawTx);
    assert.equal(mldsaDec.inputs[0].witnesses[0].arguments[0].length, 2420);

    // 5. coerceCallArgs rejects null when `signs` is absent, rejects unknown encodings, and rejects invalid sighash
    assert.throws(
      () =>
        coerceCallArgs(
          { args: [{ name: 's', type: 'Bytes(64)', encoding: 'p256-signature' }] },
          { s: null },
        ),
      /does not declare what it signs/,
    );
    assert.throws(
      () =>
        coerceCallArgs(
          { args: [{ name: 's', type: 'Bytes(64)', encoding: 'p256-signature', signs: { sighash: 3 } }] },
          { s: null },
        ),
      /Unsupported sighash mode/,
    );
    assert.throws(
      () =>
        coerceCallArgs(
          { args: [{ name: 's', type: 'Bytes(96)', encoding: 'p384-signature', signs: { sighash: 0 } }] },
          { s: null },
        ),
      /Unsupported signature scheme "p384-signature"/,
    );
    assert.throws(
      () =>
        coerceCallArgs(
          { args: [{ name: 'k', type: 'Bytes(33)', encoding: 'p256-public-key' }] },
          { k: '04' + '11'.repeat(32) },
        ),
      /SEC1 compressed/,
    );
  });
});

test('CheckoutApproval.vue displays plain-English read-only referenced records row only when readCount > 0', async () => {
  await withViteModules(async ({ CheckoutApproval }) => {
    const baseContractCall = {
      contractName: 'OracleSpend',
      methodName: 'spend',
      contractRoot: 'ab'.repeat(32),
      xpiDeltaAtoms: -10_000n,
      contractSpendAtoms: 200_000n,
      contractContinuationAtoms: 0n,
      feeAtoms: 10_000n,
      maxFeeAtoms: 20_000n,
      walletChecks: { total: 1, passed: 1, checks: [{ id: 'inv0', kind: 'invariant', passed: true }] },
    };

    const htmlWithReads = await renderToString(
      createSSRApp(CheckoutApproval, {
        kind: 'contractCall',
        origin: 'https://oracle.lotus.net',
        amountAtoms: 10_000n,
        feeAtoms: 10_000n,
        contractCall: { ...baseContractCall, readCount: 2 },
      }),
    );
    assert.match(htmlWithReads, /data-testid="contract-read-count"/);
    assert.match(htmlWithReads, /Referenced records/);
    assert.match(htmlWithReads, /2 \(read-only\)/);

    const htmlWithoutReads = await renderToString(
      createSSRApp(CheckoutApproval, {
        kind: 'contractCall',
        origin: 'https://oracle.lotus.net',
        amountAtoms: 10_000n,
        feeAtoms: 10_000n,
        contractCall: { ...baseContractCall, readCount: 0 },
      }),
    );
    assert.doesNotMatch(htmlWithoutReads, /data-testid="contract-read-count"/);
    assert.doesNotMatch(htmlWithoutReads, /Referenced records/);
  });
});
