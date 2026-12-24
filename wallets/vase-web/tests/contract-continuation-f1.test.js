import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { createServer } from 'vite';
import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  lotusBranchLeaf,
  lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
  isContractContinuationOutput,
  rpcTxidToWireHex,
  wireTxidToRpcHex,
} from '@givelotus/browser-connect';
import { deriveSlip13Identity } from '@givelotus/browser-connect/wallet';
import { schnorr } from '@noble/curves/secp256k1';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  lotusHolderWalletProgram,
} from '../src/lotus-wallet/transfer-rules.js';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const uint8ToHex = (bytes) => Buffer.from(bytes).toString('hex');

const INDEXED_LIMIT_ORDER_SRC = fs.readFileSync(
  new URL('../../../tools/lotus-compiler/std/defi/indexed-limit-order.lotus', import.meta.url),
  'utf8',
);

const CONTINUATION_VECTORS = JSON.parse(
  fs.readFileSync(
    new URL('../../../sdk/typescript/browser-connect/vectors/contract-continuation.json', import.meta.url),
    'utf8',
  ),
);

const TXID_BYTE_ORDER_VECTORS = JSON.parse(
  fs.readFileSync(
    new URL('../../../sdk/typescript/browser-connect/vectors/txid-byte-order.json', import.meta.url),
    'utf8',
  ),
);

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const intentMod = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const allowanceMod = await server.ssrLoadModule('/src/session-allowance.js');
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    await fn({
      walletMod,
      networkMod,
      intentMod,
      allowanceMod,
      compilerGenericMod,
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
      return { relayAtomsPerKcu: 2_000n, floorAtomsPerKcu: 1_000n, dustLimitAtoms: 546n, height: 200 };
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
    async transactionState(txid) {
      return txOutputsByTxid.has(txid) ? 'confirmed' : 'unknown';
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex);
    },
  };
}

async function createFundedWallet(
  { walletMod, networkMod },
  { nativeCoins = [1_000_000n], seedByte = 23, txOutputsByTxid = new Map() } = {},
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
      txid: `0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f${(idx + 1)
        .toString(16)
        .padStart(2, '0')}`,
      outIdx: 0,
      value,
      height: 10,
      coinbase: false,
    })),
  );
  await wallet.sync();

  const thirdPartyWallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(64).fill(seedByte + 40),
    checkpoint,
    indexer: makeMockIndexer(new Map()),
    storeFor: () => walletMod.memoryLotusWalletStore(),
  });
  const tpPub =
    thirdPartyWallet.primaryPublicKeyHex.length === 66
      ? thirdPartyWallet.primaryPublicKeyHex.slice(2)
      : thirdPartyWallet.primaryPublicKeyHex;
  const attackerRoot = uint8ToHex(
    lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(tpPub))),
  );

  return {
    wallet,
    seed,
    firstAddr,
    firstRoot,
    attackerRoot,
    thirdPartyAddr: thirdPartyWallet.localReceiveAddress().raw,
  };
}

test('F1 shared contract-continuation vectors match @givelotus/browser-connect', () => {
  for (const tc of CONTINUATION_VECTORS.cases) {
    assert.equal(
      isContractContinuationOutput(tc.output, tc.spentContractRoots, tc.excludedRoots),
      tc.expectedContinuation,
      `vector "${tc.name}": ${tc.description}`,
    );
  }
});

test('S3 real mined regtest txid byte-order vector matches nakamoto consensus decode', () => {
  for (const v of TXID_BYTE_ORDER_VECTORS.vectors) {
    const decoded = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(v.rawTxHex));
    const ids = lotusTransactionIdentities(LOTUS_REGTEST, decoded);
    const computedWireTxid = uint8ToHex(ids.txid);
    const computedWireTxhash = uint8ToHex(ids.txhash ?? ids.txHash);
    assert.equal(computedWireTxid, v.wireTxid, `${v.name}: wireTxid matches nakamoto`);
    assert.equal(computedWireTxhash, v.wireTxhash, `${v.name}: wireTxhash matches nakamoto`);
    assert.equal(wireTxidToRpcHex(computedWireTxid), v.rpcTxid, `${v.name}: rpcTxid matches lotusd`);
    assert.equal(rpcTxidToWireHex(v.rpcTxid), v.wireTxid, `${v.name}: round-trip rpc -> wire`);
  }
});

test('F1 regression: open XPI & ruled token limit-order cancel paying attacker via unexecuted branch is refused (interactive & allowance)', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      allowanceMod: { createSessionAllowanceStore },
    } = mods;
    const origin = 'https://padmaswap.example';

    // --- 1. XPI buy order ---
    {
      const txOutputsByTxid = new Map();
      const ctx = await createFundedWallet(mods, { nativeCoins: [1_000_000n], seedByte: 23, txOutputsByTxid });
      await ctx.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(ctx.seed, origin, 0);
      const idPub = identity.pubkey;
      const idSecret = Uint8Array.from(identity.secret);
      identity.dispose();
      const payoutRoot = uint8ToHex(
        lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
      );
      const orderArt = compileContract(INDEXED_LIMIT_ORDER_SRC, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: idPub,
            maker_payout: payoutRoot,
            quote_token: '00'.repeat(32),
            price_num: 10n,
            price_den: 1n,
            min_fill: 1000n,
          },
        },
      });
      const orderRoot = orderArt.policy.root.toLowerCase();
      const coinRpcTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].rpcTxid;
      const coinWireTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].wireTxid;
      txOutputsByTxid.set(coinWireTxid, [
        { outIdx: 0, value: 1_000_000n, branches: [orderRoot], paths: [[0]], spent: false },
      ]);
      const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };

      const allowanceStore = createSessionAllowanceStore();
      allowanceStore.grantAllowance(origin, {
        caip2: LOTUS_REGTEST_CAIP2,
        allowedKinds: ['contractCall'],
        allowedContractRoots: [orderRoot],
        allowedMethods: ['cancel'],
        maxPerTxAtoms: 1_000n,
        maxTotalAtoms: 1_000n,
        ttlMs: 60_000,
      });

      // F1 attack 1: [attacker, orderRoot] with paths [[0]] (unexecuted order branch)
      let prompts = 0;
      const attack1 = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'f1-xpi-unexecuted',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
            outputs: [{ value: '950000', branches: [ctx.attackerRoot, orderRoot], paths: [[0]] }],
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          allowanceStore,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => {
            prompts++;
            return { approved: true };
          },
        },
      );
      assert.ok(attack1.error, 'F1 XPI attack with unexecuted order branch MUST be refused');
      assert.match(attack1.error.message, /outputs pay a third party 950000 XPI atoms/i);
      assert.equal(prompts, 0, 'Refused F1 XPI attack must never sign or silently auto-approve');

      // F1 attack 2: disjunctive escape path [[0], [1]]
      const attack2 = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'f1-xpi-disjunctive',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
            outputs: [{ value: '950000', branches: [ctx.attackerRoot, orderRoot], paths: [[0], [1]] }],
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          allowanceStore,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => ({ approved: true }),
        },
      );
      assert.ok(attack2.error, 'F1 XPI disjunctive escape path MUST be refused');
      assert.match(attack2.error.message, /outputs pay a third party 950000 XPI atoms/i);

      // Control: honest cancel returning funds to maker's own HolderWallet payoutRoot succeeds
      const honest = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'f1-xpi-honest-cancel',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
            outputs: [{ value: '950000', branches: [payoutRoot], paths: [[0]] }],
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => ({ approved: true }),
        },
      );
      assert.ok(honest.result?.txid, `Honest XPI cancel must succeed, got ${JSON.stringify(honest)}`);
      idSecret.fill(0);
    }

    // --- 2. Ruled token sell order ---
    {
      const txOutputsByTxid = new Map();
      const ctx = await createFundedWallet(mods, { nativeCoins: [2_000_000n], seedByte: 29, txOutputsByTxid });
      await ctx.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(ctx.seed, origin, 0);
      const idPub = identity.pubkey;
      const idSecret = Uint8Array.from(identity.secret);
      identity.dispose();
      const payoutRoot = uint8ToHex(
        lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
      );
      const tokenId = 'ab'.repeat(32);
      const tokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId);
      const orderArt = compileContract(INDEXED_LIMIT_ORDER_SRC, {
        contract: 'IndexedLimitOrder',
        bindings: {
          IndexedLimitOrder: {
            maker: idPub,
            maker_payout: payoutRoot,
            quote_token: '00'.repeat(32),
            price_num: 1n,
            price_den: 1n,
            min_fill: 1000n,
          },
        },
      });
      const orderRoot = orderArt.policy.root.toLowerCase();
      const coinRpcTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].rpcTxid;
      const coinWireTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].wireTxid;
      txOutputsByTxid.set(coinWireTxid, [
        {
          outIdx: 0,
          value: 500_000n,
          tokenId,
          branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot],
          paths: [[0, 1]],
          spent: false,
        },
      ]);
      const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };
      const stdRulesSource = `pragma edition "2026.2";
pragma optimizer "v1";
contract StandardTransferRules {
  function transfer() {
    for output in tx.outputs {
      if output.token_id == this.coin.token_id {
        require(output.requires_branch(this.root));
        require(!output.exclusive_branch(this.root));
      }
    }
  }
}`;
      const stdRulesArt = compileContract(stdRulesSource, {
        contract: 'StandardTransferRules',
        bindings: {},
      });

      // F1 token attack: [rulesRoot, attackerRoot, orderRoot] with paths [[0, 1]]
      const tokenAttack1 = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'f1-token-unexecuted',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [
              {
                prevTxid: coinRpcTxid,
                prevIndex: 0,
                spend: {
                  path: [0, 1],
                  witnesses: [
                    { artifact: stdRulesArt, method: 'transfer', args: {} },
                    { artifact: orderArt, method: 'cancel', args: { maker_sig: null } },
                  ],
                },
              },
            ],
            outputs: [
              {
                value: '500000',
                asset: tokenCaip19,
                branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, ctx.attackerRoot, orderRoot],
                paths: [[0, 1]],
              },
            ],
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => ({ approved: true }),
        },
      );
      assert.ok(tokenAttack1.error, 'F1 ruled token cancel paying attacker MUST be refused');
      assert.match(tokenAttack1.error.message, /outputs pay a third party 500000 token atoms/i);

      // F1 token attack 2: [rulesRoot, attackerRoot] with paths [[0, 1]] (rulesRoot alone is NOT a continuation!)
      const tokenAttack2 = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'f1-token-rules-only',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [
              {
                prevTxid: coinRpcTxid,
                prevIndex: 0,
                spend: {
                  path: [0, 1],
                  witnesses: [
                    { artifact: stdRulesArt, method: 'transfer', args: {} },
                    { artifact: orderArt, method: 'cancel', args: { maker_sig: null } },
                  ],
                },
              },
            ],
            outputs: [
              {
                value: '500000',
                asset: tokenCaip19,
                branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, ctx.attackerRoot],
                paths: [[0, 1]],
              },
            ],
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => ({ approved: true }),
        },
      );
      assert.ok(tokenAttack2.error, 'F1 ruled token cancel with only shared transferRulesRoot MUST be refused');
      assert.match(tokenAttack2.error.message, /outputs pay a third party 500000 token atoms/i);

      // Control: honest token cancel paying [rulesRoot, payoutRoot] succeeds
      const tokenHonest = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'f1-token-honest-cancel',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [
              {
                prevTxid: coinRpcTxid,
                prevIndex: 0,
                spend: {
                  path: [0, 1],
                  witnesses: [
                    { artifact: stdRulesArt, method: 'transfer', args: {} },
                    { artifact: orderArt, method: 'cancel', args: { maker_sig: null } },
                  ],
                },
              },
            ],
            outputs: [
              {
                value: '500000',
                asset: tokenCaip19,
                branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, payoutRoot],
                paths: [[0, 1]],
              },
            ],
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => ({ approved: true }),
        },
      );
      assert.ok(tokenHonest.result?.txid, `Honest ruled token cancel must succeed, got ${JSON.stringify(tokenHonest)}`);
      idSecret.fill(0);
    }
  });
});

test('S4 regression: unverified relayed session NEVER selects an originSigner from claimedOrigin', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
    } = mods;
    const claimedOrigin = 'https://padmaswap.example';
    const txOutputsByTxid = new Map();
    const ctx = await createFundedWallet(mods, { nativeCoins: [1_000_000n], seedByte: 37, txOutputsByTxid });
    const identity = deriveSlip13Identity(ctx.seed, claimedOrigin, 0);
    const idPub = identity.pubkey;
    const idSecret = Uint8Array.from(identity.secret);
    identity.dispose();
    const payoutRoot = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
    );
    const orderArt = compileContract(INDEXED_LIMIT_ORDER_SRC, {
      contract: 'IndexedLimitOrder',
      bindings: {
        IndexedLimitOrder: {
          maker: idPub,
          maker_payout: payoutRoot,
          quote_token: '00'.repeat(32),
          price_num: 10n,
          price_den: 1n,
          min_fill: 1000n,
        },
      },
    });
    const orderRoot = orderArt.policy.root.toLowerCase();
    const coinRpcTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].rpcTxid;
    const coinWireTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].wireTxid;
    txOutputsByTxid.set(coinWireTxid, [
      { outIdx: 0, value: 1_000_000n, branches: [orderRoot], paths: [[0]], spent: false },
    ]);

    let getOriginSignerCalls = 0;
    const resp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 's4-unverified-relayed-no-signer',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
          outputs: [{ value: '950000', branches: [payoutRoot], paths: [[0]] }],
        },
      },
      {
        originAttestation: {
          kind: 'unverified-relayed',
          claimedOrigin,
        },
      },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        getOriginSigner: async () => {
          getOriginSignerCalls++;
          return { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };
        },
        approve: async () => ({ approved: true }),
      },
    );
    assert.equal(
      getOriginSignerCalls,
      0,
      'Unverified relayed session MUST NEVER invoke getOriginSigner from claimedOrigin',
    );
    assert.ok(resp.error, 'Contract call requiring claimedOrigin identity key must fail without verified origin');
    idSecret.fill(0);
  });
});

test('T6: payment, burn, and wallet_getFundingOutpoint all return canonical node RPC byte-order txids', async () => {
  await withViteModules(async (mods) => {
    const {
      intentMod: { handleFulfillIntentRequest, handleGetFundingOutpointRequest },
    } = mods;
    const ctx = await createFundedWallet(mods, { nativeCoins: [5_000_000n, 5_000_000n], seedByte: 41 });

    // 1. wallet_getFundingOutpoint returns node RPC order (reverse of internal wire txid)
    const fundingRes = await handleGetFundingOutpointRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 't6-funding-outpoint',
        method: 'wallet_getFundingOutpoint',
        caip2: LOTUS_REGTEST_CAIP2,
      },
      {},
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
      },
    );
    assert.ok(fundingRes.result?.txid);
    const expectedWire = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f01';
    assert.equal(fundingRes.result.txid, wireTxidToRpcHex(expectedWire));

    // 2. payment intent returns node RPC order txid
    const payRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 't6-payment-txid',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.thirdPartyAddr,
          amountAtoms: '100000',
        },
      },
      { verifiedOrigin: 'https://shop.example' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(payRes.result?.txid && payRes.result?.rawTx);
    const payDecoded = decodeLotusTransaction(LOTUS_REGTEST, payRes.result.rawTx);
    const payWireTxid = uint8ToHex(lotusTransactionIdentities(LOTUS_REGTEST, payDecoded).txid);
    assert.equal(payRes.result.txid, wireTxidToRpcHex(payWireTxid));
    assert.notEqual(payRes.result.txid, payWireTxid);

    // 3. burn intent returns node RPC order txid
    const burnRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 't6-burn-txid',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'burn',
          amountAtoms: 1_000_000n,
          commitmentHex: 'cd'.repeat(32),
        },
      },
      { verifiedOrigin: 'https://shop.example' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(burnRes.result?.txid && burnRes.result?.rawTx, `burn failed: ${JSON.stringify(burnRes)}`);
    const burnDecoded = decodeLotusTransaction(LOTUS_REGTEST, burnRes.result.rawTx);
    const burnWireTxid = uint8ToHex(lotusTransactionIdentities(LOTUS_REGTEST, burnDecoded).txid);
    assert.equal(burnRes.result.txid, wireTxidToRpcHex(burnWireTxid));
    assert.notEqual(burnRes.result.txid, burnWireTxid);
  });
});
