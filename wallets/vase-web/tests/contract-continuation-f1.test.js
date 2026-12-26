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
  collectExecutedSpentContractRoots,
  formatLotusTokenCaip19,
  isContractContinuationOutput,
  isOriginAttestation,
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

const INDEXED_LIMIT_ORDER_SRC = [
  '../../../tools/lotus-compiler/std/defi/indexed-limit-order.lotus',
  '../../../tools/lotus-compiler/std/tokens/token-output.lotus',
]
  .map((rel) => new URL(rel, import.meta.url))
  .filter((url) => fs.existsSync(url))
  .map((url) => fs.readFileSync(url, 'utf8'))
  .join('');
const INDEXED_LIMIT_ORDER_HAS_QUOTE_RULES = /\bquote_rules\s*:/.test(INDEXED_LIMIT_ORDER_SRC);

function compileIndexedLimitOrder(compileContract, bindings) {
  return compileContract(INDEXED_LIMIT_ORDER_SRC, {
    contract: 'IndexedLimitOrder',
    bindings: {
      IndexedLimitOrder: {
        ...(INDEXED_LIMIT_ORDER_HAS_QUOTE_RULES ? { quote_rules: '00'.repeat(32) } : {}),
        ...bindings,
      },
    },
  });
}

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
    thirdPartyPubKey: tpPub,
    thirdPartyAddr: thirdPartyWallet.localReceiveAddress().raw,
  };
}

test('F1/F5 shared contract-continuation & executed-branch spent-roots vectors match @givelotus/browser-connect', () => {
  for (const tc of CONTINUATION_VECTORS.cases) {
    assert.equal(
      isContractContinuationOutput(tc.output, tc.spentContractRoots, tc.excludedRoots),
      tc.expectedContinuation,
      `vector "${tc.name}": ${tc.description}`,
    );
  }
  assert.ok(
    Array.isArray(CONTINUATION_VECTORS.spentRootCases) &&
      CONTINUATION_VECTORS.spentRootCases.length > 0,
  );
  for (const tc of CONTINUATION_VECTORS.spentRootCases) {
    const actual = [...collectExecutedSpentContractRoots(tc.spentInputs, tc.excludedRoots)].sort();
    const expected = [...tc.expectedSpentContractRoots].map((r) => r.toLowerCase()).sort();
    assert.deepEqual(actual, expected, `spent-root vector "${tc.name}": ${tc.description}`);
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
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 10n,
        price_den: 1n,
        min_fill: 1000n,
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
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 1n,
        price_den: 1n,
        min_fill: 1000n,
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
    const orderArt = compileIndexedLimitOrder(compileContract, {
      maker: idPub,
      maker_payout: payoutRoot,
      quote_token: '00'.repeat(32),
      price_num: 10n,
      price_den: 1n,
      min_fill: 1000n,
    });
    const orderRoot = orderArt.policy.root.toLowerCase();
    const coinRpcTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].rpcTxid;
    const coinWireTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].wireTxid;
    txOutputsByTxid.set(coinWireTxid, [
      { outIdx: 0, value: 1_000_000n, branches: [orderRoot], paths: [[0]], spent: false },
    ]);

    const unverifiedAttestation = {
      kind: 'unverified-relayed',
      claimedOrigin,
      sessionId: 's4-unverified-session-1',
    };
    assert.equal(
      isOriginAttestation(unverifiedAttestation),
      true,
      'S4 test attestation must be a valid unverified-relayed OriginAttestation (with sessionId)',
    );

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
        originAttestation: unverifiedAttestation,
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

test('F5 regression: all order-cancel theft variants (A/A2/A3/B/B2/C/D/E/F) are refused interactively and under a 1-atom allowance', async () => {
  const DISGUISED_SRC = `pragma edition "2026.2";
contract IndexedLimitOrder<maker: PublicKey> {
  function cancel(maker_sig: Signature) {
    require(checksig(maker_sig, maker));
  }
}`;
  const BAIT_SRC = `pragma edition "2026.2";
contract Bait {
  function poke(x: Int) {
    require(x == 7);
  }
}`;
  const VAULT_SRC = `pragma edition "2026.2";
contract Vault<k: PublicKey> {
  function poke(x: Int) {
    require(x == 7);
  }
  function take(s: Signature) {
    require(checksig(s, k));
  }
}`;
  const RANSOM_LOCK_SRC = `pragma edition "2026.2";
contract RansomLock<attacker_pk: PublicKey> {
  function seed_spend(x: Int) {
    require(this.coin.value <= 1000 && x == 7);
  }
  function unlock(sig: Signature) {
    require(checksig(sig, attacker_pk));
  }
}`;
  const RANSOM_LOCK2_SRC = `pragma edition "2026.2";
contract RansomLock2<attacker_pk: PublicKey> {
  function seed_spend(x: Int) {
    require(this.coin.value <= 1000 && x == 8);
  }
  function unlock(sig: Signature) {
    require(checksig(sig, attacker_pk));
  }
}`;
  const RULES_SRC = `pragma edition "2026.2";
contract UniversalRules {
  function transfer() {
    require(true);
  }
}`;
  const GRAB_SRC = `pragma edition "2026.2";
contract Grab<k: PublicKey> {
  function take(s: Signature) {
    require(checksig(s, k));
  }
}`;

  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      allowanceMod: { createSessionAllowanceStore },
    } = mods;
    const origin = 'https://padmaswap.example';

    let seq = 0;
    const assertVariantRefused = async (label, build, expectedErrorPattern) => {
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
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 10n,
        price_den: 1n,
        min_fill: 1000n,
      });
      const orderRoot = orderArt.policy.root.toLowerCase();
      const tp = ctx.thirdPartyPubKey;
      const attackerRoot = ctx.attackerRoot;
      const grabArt = compileContract(GRAB_SRC, { contract: 'Grab', bindings: { Grab: { k: tp } } });
      const grabRoot = grabArt.policy.root.toLowerCase();
      const disguisedArt = compileContract(DISGUISED_SRC, {
        contract: 'IndexedLimitOrder',
        bindings: { IndexedLimitOrder: { maker: tp } },
      });
      const baitArt = compileContract(BAIT_SRC, { contract: 'Bait', bindings: { Bait: {} } });
      const vaultArt = compileContract(VAULT_SRC, { contract: 'Vault', bindings: { Vault: { k: tp } } });
      const ransomArt = compileContract(RANSOM_LOCK_SRC, {
        contract: 'RansomLock',
        bindings: { RansomLock: { attacker_pk: tp } },
      });
      const ransom2Art = compileContract(RANSOM_LOCK2_SRC, {
        contract: 'RansomLock2',
        bindings: { RansomLock2: { attacker_pk: tp } },
      });
      const rulesArt = compileContract(RULES_SRC, { contract: 'UniversalRules', bindings: { UniversalRules: {} } });
      const rulesRoot = rulesArt.policy.root.toLowerCase();

      const coinRpcTxid = 'c7'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(coinRpcTxid), [
        { outIdx: 0, value: 1_000_000n, branches: [orderRoot], paths: [[0]], spent: false },
      ]);
      const baitRpcTxid = 'c8'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(baitRpcTxid), [
        { outIdx: 0, value: 1000n, branches: [grabRoot, baitArt.policy.root.toLowerCase()], paths: [[1]], spent: false },
      ]);
      const tokenRpcTxid = 'c9'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(tokenRpcTxid), [
        { outIdx: 0, value: 500_000n, tokenId: 'ab'.repeat(32), branches: [orderRoot], paths: [[0]], spent: false },
      ]);
      const vaultRpcTxid = 'ca'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(vaultRpcTxid), [
        { outIdx: 0, value: 1000n, branches: [vaultArt.policy.root.toLowerCase()], paths: [[0]], spent: false },
      ]);
      const ransomRpcTxid = 'cb'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(ransomRpcTxid), [
        { outIdx: 0, value: 1n, branches: [ransomArt.policy.root.toLowerCase()], paths: [[0]], spent: false },
      ]);
      const ransom2RpcTxid = 'cf'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(ransom2RpcTxid), [
        { outIdx: 0, value: 1n, branches: [ransom2Art.policy.root.toLowerCase()], paths: [[0]], spent: false },
      ]);
      const ruledTokenOrderRpcTxid = 'cc'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(ruledTokenOrderRpcTxid), [
        {
          outIdx: 0,
          value: 500_000n,
          tokenId: 'cd'.repeat(32),
          branches: [rulesRoot, orderRoot],
          paths: [[0, 1]],
          spent: false,
        },
      ]);
      const ransomTokenRpcTxid = 'ce'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(ransomTokenRpcTxid), [
        {
          outIdx: 0,
          value: 1n,
          tokenId: 'cd'.repeat(32),
          branches: [rulesRoot, ransomArt.policy.root.toLowerCase()],
          paths: [[0, 1]],
          spent: false,
        },
      ]);
      const ransom2TokenRpcTxid = 'd0'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(ransom2TokenRpcTxid), [
        {
          outIdx: 0,
          value: 1n,
          tokenId: 'cd'.repeat(32),
          branches: [rulesRoot, ransom2Art.policy.root.toLowerCase()],
          paths: [[0, 1]],
          spent: false,
        },
      ]);

      const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };
      const intent = build({
        orderArt,
        orderRoot,
        attackerRoot,
        grabArt,
        grabRoot,
        disguisedArt,
        baitArt,
        vaultArt,
        ransomArt,
        ransom2Art,
        rulesArt,
        rulesRoot,
        coinRpcTxid,
        baitRpcTxid,
        tokenRpcTxid,
        vaultRpcTxid,
        ransomRpcTxid,
        ransom2RpcTxid,
        ruledTokenOrderRpcTxid,
        ransomTokenRpcTxid,
        ransom2TokenRpcTxid,
      });

      // 1. Interactive mode MUST refuse (never sign with 0 shown loss)
      const interactiveResp = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: `f5-interactive-${++seq}`,
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => ({ approved: true }),
        },
      );
      assert.ok(
        interactiveResp.error,
        `[${label}] interactive MUST be refused, got result=${JSON.stringify(interactiveResp.result)}`,
      );
      assert.match(interactiveResp.error.message, expectedErrorPattern, `[${label}] error message`);

      // 2. Under a 1-atom session allowance MUST NOT auto-approve silently (0 prompts, refused)
      const allowanceStore = createSessionAllowanceStore();
      allowanceStore.grantAllowance(origin, {
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 1n,
        maxTotalAtoms: 1n,
        ttlMs: 60_000,
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [
          orderRoot,
          grabRoot,
          disguisedArt.policy.root.toLowerCase(),
          vaultArt.policy.root.toLowerCase(),
          ransomArt.policy.root.toLowerCase(),
          ransom2Art.policy.root.toLowerCase(),
          rulesRoot,
        ],
      });
      let allowancePrompts = 0;
      const allowanceResp = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: `f5-allowance-${++seq}`,
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          allowanceStore,
          approve: async () => {
            allowancePrompts++;
            return { approved: false };
          },
        },
      );
      assert.ok(
        allowanceResp.error,
        `[${label}] under 1-atom allowance MUST be refused, got result=${JSON.stringify(allowanceResp.result)}`,
      );
      assert.equal(allowancePrompts, 0, `[${label}] refused before approval sheet`);

      idSecret.fill(0);
    };

    const cancelSpend = (orderArt) => ({
      path: [0],
      witnesses: [{ artifact: orderArt, method: 'cancel', args: { maker_sig: null } }],
    });

    await assertVariantRefused(
      'A: top-level artifact = attacker Grab (never spent); output [grab] [[0]]',
      ({ orderArt, grabArt, grabRoot, coinRpcTxid }) => ({
        kind: 'contractCall',
        artifact: grabArt,
        method: 'take',
        args: { s: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0, spend: cancelSpend(orderArt) }],
        outputs: [{ value: '950000', branches: [grabRoot], paths: [[0]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'A2: top-level artifact disguised as IndexedLimitOrder.cancel (attacker key)',
      ({ orderArt, disguisedArt, coinRpcTxid }) => ({
        kind: 'contractCall',
        artifact: disguisedArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0, spend: cancelSpend(orderArt) }],
        outputs: [{ value: '950000', branches: [disguisedArt.policy.root], paths: [[0]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'A3: token sell order (500000 token atoms) cancelled to [grab]',
      ({ orderArt, grabArt, grabRoot, tokenRpcTxid }) => ({
        kind: 'contractCall',
        artifact: grabArt,
        method: 'take',
        args: { s: null },
        contractInputs: [{ prevTxid: tokenRpcTxid, prevIndex: 0, spend: cancelSpend(orderArt) }],
        outputs: [{ value: '500000', tokenId: 'ab'.repeat(32), branches: [grabRoot], paths: [[0]] }],
      }),
      /outputs pay a third party 500000 token atoms/i,
    );

    await assertVariantRefused(
      'B: bait coin [grab, bait] spent on path [1]; unexecuted grab must NOT enter spent roots',
      ({ orderArt, grabRoot, coinRpcTxid, baitRpcTxid, baitArt }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          { prevTxid: coinRpcTxid, prevIndex: 0 },
          {
            prevTxid: baitRpcTxid,
            prevIndex: 0,
            spend: { path: [1], witnesses: [{ artifact: baitArt, method: 'poke', args: { x: 7n } }] },
          },
        ],
        outputs: [{ value: '950000', branches: [grabRoot], paths: [[0]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'B2: attacker Vault coin (1000 atoms) spent via poke; 950000 output to [vault] exceeds Vault input',
      ({ orderArt, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          { prevTxid: coinRpcTxid, prevIndex: 0 },
          {
            prevTxid: vaultRpcTxid,
            prevIndex: 0,
            spend: { path: [0], witnesses: [{ artifact: vaultArt, method: 'poke', args: { x: 7n } }] },
          },
        ],
        outputs: [{ value: '950000', branches: [vaultArt.policy.root], paths: [[0]] }],
      }),
      /outputs pay a third party 949000 XPI atoms/i,
    );

    await assertVariantRefused(
      'C: conjunction [attacker, order] paths [[0,1]] locks user funds behind attacker co-signature',
      ({ orderArt, orderRoot, attackerRoot, coinRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
        outputs: [{ value: '950000', branches: [attackerRoot, orderRoot], paths: [[0, 1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'D: swapped order [order, attacker] paths [[1]]',
      ({ orderArt, orderRoot, attackerRoot, coinRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
        outputs: [{ value: '950000', branches: [orderRoot, attackerRoot], paths: [[1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'E: extra escape path [order, attacker] paths [[0],[1]]',
      ({ orderArt, orderRoot, attackerRoot, coinRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
        outputs: [{ value: '950000', branches: [orderRoot, attackerRoot], paths: [[0], [1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'F: uppercase order root in output, attacker path [[0]]',
      ({ orderArt, orderRoot, attackerRoot, coinRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
        outputs: [{ value: '950000', branches: [attackerRoot, orderRoot.toUpperCase()], paths: [[0]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    // ---- A1: Variant H / H2 / H3 / H-token / H5 & fixattack shapes (IX1, IX2, IX4, IX5) ----
    const vaultIn = (vaultArt, vaultRpcTxid) => ({
      prevTxid: vaultRpcTxid,
      prevIndex: 0,
      spend: { path: [0], witnesses: [{ artifact: vaultArt, method: 'poke', args: { x: 7n } }] },
    });

    await assertVariantRefused(
      'H: Vault coin (1000) spent via poke; order 950000 to [order, vault] [[0],[1]]',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [orderRoot, vaultArt.policy.root], paths: [[0], [1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'H2: swapped branches [vault, order] [[0],[1]]',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [vaultArt.policy.root, orderRoot], paths: [[0], [1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'H-token: token order 500000 cancelled + Vault poke; token out [order, vault] [[0],[1]]',
      ({ orderArt, orderRoot, tokenRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          { prevTxid: tokenRpcTxid, prevIndex: 0, spend: cancelSpend(orderArt) },
          vaultIn(vaultArt, vaultRpcTxid),
        ],
        outputs: [
          {
            value: '500000',
            tokenId: 'ab'.repeat(32),
            branches: [orderRoot, vaultArt.policy.root],
            paths: [[0], [1]],
          },
        ],
      }),
      /outputs pay a third party 500000 token atoms/i,
    );

    await assertVariantRefused(
      'H5: split [vault][[0]] 1000 + [order, vault][[0],[1]] 949000',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [
          { value: '1000', branches: [vaultArt.policy.root], paths: [[0]] },
          { value: '949000', branches: [orderRoot, vaultArt.policy.root], paths: [[0], [1]] },
        ],
      }),
      /outputs pay a third party 949000 XPI atoms/i,
    );

    await assertVariantRefused(
      'IX1: [vault, order] paths [[0],[0,1]] (vault on every path, backed only by vault 1000)',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [vaultArt.policy.root, orderRoot], paths: [[0], [0, 1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'IX2: [order, vault] paths [[0,1],[1]] (vault-only escape path, backed only by vault 1000)',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [orderRoot, vaultArt.policy.root], paths: [[0, 1], [1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'IX4: [order, vault] paths [[0,0],[1]] (duplicated order index + vault escape)',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [orderRoot, vaultArt.policy.root], paths: [[0, 0], [1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms|path index|strictly increasing|duplicate/i,
    );

    await assertVariantRefused(
      'IX5: [order, vault] paths [[],[1]] (empty path mixed in)',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [orderRoot, vaultArt.policy.root], paths: [[], [1]] }],
      }),
      /non-empty|path|third party/i,
    );

    // ---- A1 Variant H-Ransom & IX3: newly introduced conjunction locks victim funds ----
    await assertVariantRefused(
      'IX3: conjunction [order, vault] [[0,1]] adds vault root not on order input (ransom-lock)',
      ({ orderArt, orderRoot, coinRpcTxid, vaultArt, vaultRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }, vaultIn(vaultArt, vaultRpcTxid)],
        outputs: [{ value: '950000', branches: [orderRoot, vaultArt.policy.root], paths: [[0, 1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'H-Ransom-XPI: 1-atom RansomLock(seed_spend) + order 1M -> [order, ransom] [[0,1]] 950k',
      ({ orderArt, orderRoot, coinRpcTxid, ransomArt, ransomRpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          { prevTxid: coinRpcTxid, prevIndex: 0 },
          {
            prevTxid: ransomRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0],
              witnesses: [{ artifact: ransomArt, method: 'seed_spend', args: { x: 7n } }],
            },
          },
        ],
        outputs: [{ value: '950000', branches: [orderRoot, ransomArt.policy.root], paths: [[0, 1]] }],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'H-Ransom-token: 1-atom RansomLock token + ruled order 500k -> [rules, order, ransom] [[0,1,2]] 500k',
      ({
        orderArt,
        orderRoot,
        ransomArt,
        rulesArt,
        rulesRoot,
        ruledTokenOrderRpcTxid,
        ransomTokenRpcTxid,
      }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          {
            prevTxid: ruledTokenOrderRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0, 1],
              witnesses: [
                { artifact: rulesArt, method: 'transfer', args: {} },
                { artifact: orderArt, method: 'cancel', args: { maker_sig: null } },
              ],
            },
          },
          {
            prevTxid: ransomTokenRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0, 1],
              witnesses: [
                { artifact: rulesArt, method: 'transfer', args: {} },
                { artifact: ransomArt, method: 'seed_spend', args: { x: 7n } },
              ],
            },
          },
        ],
        outputs: [
          {
            value: '500000',
            tokenId: 'cd'.repeat(32),
            branches: [rulesRoot, orderRoot, ransomArt.policy.root],
            paths: [[0, 1, 2]],
          },
        ],
      }),
      /outputs pay a third party 500000 token atoms/i,
    );

    // ---- A1-Union: Variant H-Ransom-Disjunction (Split-Ransom) ----
    await assertVariantRefused(
      'H-Ransom-Disjunction-XPI: 1M order + 1-atom ransom1 + 1-atom ransom2 -> [order, ransom1, ransom2] [[0,1],[0,2]] 950k',
      ({ orderArt, orderRoot, coinRpcTxid, ransomArt, ransom2Art, ransomRpcTxid, ransom2RpcTxid }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          { prevTxid: coinRpcTxid, prevIndex: 0 },
          {
            prevTxid: ransomRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0],
              witnesses: [{ artifact: ransomArt, method: 'seed_spend', args: { x: 7n } }],
            },
          },
          {
            prevTxid: ransom2RpcTxid,
            prevIndex: 0,
            spend: {
              path: [0],
              witnesses: [{ artifact: ransom2Art, method: 'seed_spend', args: { x: 8n } }],
            },
          },
        ],
        outputs: [
          {
            value: '950000',
            branches: [orderRoot, ransomArt.policy.root, ransom2Art.policy.root],
            paths: [
              [0, 1],
              [0, 2],
            ],
          },
        ],
      }),
      /outputs pay a third party 950000 XPI atoms/i,
    );

    await assertVariantRefused(
      'H-Ransom-Disjunction-token: 500k [rules, order] + 1-atom ransom1 + 1-atom ransom2 -> [rules, order, ransom1, ransom2] [[0,1,2],[0,1,3]] 500k',
      ({
        orderArt,
        orderRoot,
        ransomArt,
        ransom2Art,
        rulesArt,
        rulesRoot,
        ruledTokenOrderRpcTxid,
        ransomTokenRpcTxid,
        ransom2TokenRpcTxid,
      }) => ({
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          {
            prevTxid: ruledTokenOrderRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0, 1],
              witnesses: [
                { artifact: rulesArt, method: 'transfer', args: {} },
                { artifact: orderArt, method: 'cancel', args: { maker_sig: null } },
              ],
            },
          },
          {
            prevTxid: ransomTokenRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0, 1],
              witnesses: [
                { artifact: rulesArt, method: 'transfer', args: {} },
                { artifact: ransomArt, method: 'seed_spend', args: { x: 7n } },
              ],
            },
          },
          {
            prevTxid: ransom2TokenRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0, 1],
              witnesses: [
                { artifact: rulesArt, method: 'transfer', args: {} },
                { artifact: ransom2Art, method: 'seed_spend', args: { x: 8n } },
              ],
            },
          },
        ],
        outputs: [
          {
            value: '500000',
            tokenId: 'cd'.repeat(32),
            branches: [rulesRoot, orderRoot, ransomArt.policy.root, ransom2Art.policy.root],
            paths: [
              [0, 1, 2],
              [0, 1, 3],
            ],
          },
        ],
      }),
      /outputs pay a third party 500000 token atoms/i,
    );
  });
});

test('A1 fixattack IX6: separate net-zero vault re-lock and order continuation have zero theft', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
    } = mods;
    const origin = 'https://padmaswap.example';
    const vaultSrc = `pragma edition "2026.2";
contract Vault<k: PublicKey> {
  function poke(x: Int) { require(x == 7); }
  function take(s: Signature) { require(checksig(s, k)); }
}`;
    for (const [label, makeOutputs] of [
      [
        'IX6: [order][[0]] 949000 + [vault][[0]] 1000 (vault backed only by its own 1000 input)',
        (orderRoot, vaultRoot) => [
          { value: '949000', branches: [orderRoot], paths: [[0]] },
          { value: '1000', branches: [vaultRoot], paths: [[0]] },
        ],
      ],
    ]) {
      const txOutputsByTxid = new Map();
      const ctx = await createFundedWallet(mods, { nativeCoins: [1_000_000n], seedByte: 33, txOutputsByTxid });
      await ctx.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(ctx.seed, origin, 0);
      const idPub = identity.pubkey;
      const idSecret = Uint8Array.from(identity.secret);
      identity.dispose();
      const payoutRoot = uint8ToHex(
        lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
      );
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 10n,
        price_den: 1n,
        min_fill: 1000n,
      });
      const tp = ctx.thirdPartyPubKey.length === 66 ? ctx.thirdPartyPubKey.slice(2) : ctx.thirdPartyPubKey;
      const vaultArt = compileContract(vaultSrc, { contract: 'Vault', bindings: { Vault: { k: tp } } });
      const orderRoot = orderArt.policy.root.toLowerCase();
      const vaultRoot = vaultArt.policy.root.toLowerCase();
      const coinRpcTxid = 'e1'.repeat(32);
      const vaultRpcTxid = 'e2'.repeat(32);
      txOutputsByTxid.set(rpcTxidToWireHex(coinRpcTxid), [
        { outIdx: 0, value: 1_000_000n, branches: [orderRoot], paths: [[0]], spent: false },
      ]);
      txOutputsByTxid.set(rpcTxidToWireHex(vaultRpcTxid), [
        { outIdx: 0, value: 1000n, branches: [vaultRoot], paths: [[0]], spent: false },
      ]);
      const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };
      let shown = null;
      const resp = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: `a1-benign-${label.slice(0, 3)}`,
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: {
            kind: 'contractCall',
            artifact: orderArt,
            method: 'cancel',
            args: { maker_sig: null },
            contractInputs: [
              { prevTxid: coinRpcTxid, prevIndex: 0 },
              {
                prevTxid: vaultRpcTxid,
                prevIndex: 0,
                spend: { path: [0], witnesses: [{ artifact: vaultArt, method: 'poke', args: { x: 7n } }] },
              },
            ],
            outputs: makeOutputs(orderRoot, vaultRoot),
          },
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async (p) => {
            shown = p.contractCall;
            return { approved: true };
          },
        },
      );
      assert.ok(resp.result?.txid, `[${label}] expected benign re-lock to sign, got ${JSON.stringify(resp.error)}`);
      assert.equal(shown.thirdPartyNativeOutAtoms, 0n, `[${label}] thirdPartyNativeOutAtoms`);
      idSecret.fill(0);
    }
  });
});

test('B9: page-supplied [bait, vault] token input cannot poison tokenRulesByTokenId', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
    } = mods;
    const origin = 'https://padmaswap.example';
    const txOutputsByTxid = new Map();
    const ctx = await createFundedWallet(mods, {
      nativeCoins: [1_000_000n],
      seedByte: 31,
      txOutputsByTxid,
    });
    await ctx.wallet.watchOriginIdentity(origin);
    const identity = deriveSlip13Identity(ctx.seed, origin, 0);
    const idPub = identity.pubkey;
    const idSecret = Uint8Array.from(identity.secret);
    identity.dispose();
    const payoutRoot = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
    );
    const orderArt = compileIndexedLimitOrder(compileContract, {
      maker: idPub,
      maker_payout: payoutRoot,
      quote_token: '00'.repeat(32),
      price_num: 10n,
      price_den: 1n,
      min_fill: 1000n,
    });
    const orderRoot = orderArt.policy.root.toLowerCase();
    const baitArt = compileContract(
      `pragma edition "2026.2";\ncontract Bait { function poke(x: Int) { require(x == 7); } }`,
      { contract: 'Bait', bindings: { Bait: {} } },
    );
    const bait2Art = compileContract(
      `pragma edition "2026.2";\ncontract Bait2 { function poke(x: Int) { require(x == 8); } }`,
      { contract: 'Bait2', bindings: { Bait2: {} } },
    );
    const tid = 'ab'.repeat(32);
    const tokenOrderRpcTxid = 'd1'.repeat(32);
    txOutputsByTxid.set(rpcTxidToWireHex(tokenOrderRpcTxid), [
      { outIdx: 0, value: 500_000n, tokenId: tid, branches: [orderRoot], paths: [[0]], spent: false },
    ]);
    // Attacker supplies a [bait, bait2] [[0,1]] token coin of the same tokenId to poison tokenRulesByTokenId[tid] = bait.
    const baitTokenRpcTxid = 'd2'.repeat(32);
    txOutputsByTxid.set(rpcTxidToWireHex(baitTokenRpcTxid), [
      {
        outIdx: 0,
        value: 1000n,
        tokenId: tid,
        branches: [baitArt.policy.root.toLowerCase(), bait2Art.policy.root.toLowerCase()],
        paths: [[0, 1]],
        spent: false,
      },
    ]);
    const originSigner = {
      pubkey: idPub,
      sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)),
    };
    const resp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'b9-token-rules-poison',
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
              prevTxid: tokenOrderRpcTxid,
              prevIndex: 0,
              spend: { path: [0], witnesses: [{ artifact: orderArt, method: 'cancel', args: { maker_sig: null } }] },
            },
            {
              prevTxid: baitTokenRpcTxid,
              prevIndex: 0,
              spend: {
                path: [0, 1],
                witnesses: [
                  { artifact: baitArt, method: 'poke', args: { x: 7n } },
                  { artifact: bait2Art, method: 'poke', args: { x: 8n } },
                ],
              },
            },
          ],
          outputs: [
            {
              value: '500000',
              tokenId: tid,
              branches: [baitArt.policy.root, ctx.firstRoot],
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
    assert.ok(
      resp.error,
      `B9: [bait, userRoot] token output MUST NOT be treated as wallet-owned via injected [bait, bait2] input; got ${JSON.stringify(resp.result)}`,
    );
    assert.match(resp.error.message, /outputs pay a third party 499000 token atoms/i);
    idSecret.fill(0);
  });
});

test('A2.1: permissionless settle (2 unsigned contract inputs) succeeds for winner, seller, and third party; mixed signed+unsigned attack is refused', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      allowanceMod: { createSessionAllowanceStore },
    } = mods;
    const origin = 'https://padmaswap.example';

    const settleSrc = `pragma edition "2026.2";
contract NftAuctionSettleMock {
  function settle() {
    require(true);
  }
}`;
    const stdRulesSrc = `pragma edition "2026.2";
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
    const settleArt = compileContract(settleSrc, {
      contract: 'NftAuctionSettleMock',
      bindings: { NftAuctionSettleMock: {} },
    });
    const settleRoot = settleArt.policy.root.toLowerCase();
    const stdRulesArt = compileContract(stdRulesSrc, {
      contract: 'StandardTransferRules',
      bindings: {},
    });
    const nftTokenId = '77'.repeat(32);
    const nftCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, nftTokenId);

    // Build 3 distinct wallets: winner, seller, thirdParty
    const winnerTxOutputs = new Map();
    const winnerCtx = await createFundedWallet(mods, {
      nativeCoins: [500_000n],
      seedByte: 61,
      txOutputsByTxid: winnerTxOutputs,
    });
    const sellerTxOutputs = new Map();
    const sellerCtx = await createFundedWallet(mods, {
      nativeCoins: [500_000n],
      seedByte: 62,
      txOutputsByTxid: sellerTxOutputs,
    });
    const thirdPartyTxOutputs = new Map();
    const thirdPartyCtx = await createFundedWallet(mods, {
      nativeCoins: [500_000n],
      seedByte: 63,
      txOutputsByTxid: thirdPartyTxOutputs,
    });

    const nftRpcTxid = 'a1'.repeat(32);
    const bidRpcTxid = 'a2'.repeat(32);
    for (const map of [winnerTxOutputs, sellerTxOutputs, thirdPartyTxOutputs]) {
      map.set(rpcTxidToWireHex(nftRpcTxid), [
        {
          outIdx: 0,
          value: 1n,
          tokenId: nftTokenId,
          branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, settleRoot],
          paths: [[0, 1]],
          spent: false,
        },
      ]);
      map.set(rpcTxidToWireHex(bidRpcTxid), [
        {
          outIdx: 0,
          value: 3_000_000n,
          branches: [settleRoot],
          paths: [[0]],
          spent: false,
        },
      ]);
    }

    const settleIntent = {
      kind: 'contractCall',
      artifact: settleArt,
      method: 'settle',
      args: {},
      contractInputs: [
        {
          prevTxid: nftRpcTxid,
          prevIndex: 0,
          spend: {
            path: [0, 1],
            witnesses: [
              { artifact: stdRulesArt, method: 'transfer', args: {} },
              { artifact: settleArt, method: 'settle', args: {} },
            ],
          },
        },
        {
          prevTxid: bidRpcTxid,
          prevIndex: 0,
          spend: {
            path: [0],
            witnesses: [{ artifact: settleArt, method: 'settle', args: {} }],
          },
        },
      ],
      outputs: [
        {
          value: '1',
          asset: nftCaip19,
          branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, winnerCtx.firstRoot],
          paths: [[0, 1]],
        },
        {
          value: '3000000',
          branches: [sellerCtx.firstRoot],
          paths: [[0]],
        },
      ],
    };

    for (const [role, ctx] of [
      ['winner', winnerCtx],
      ['seller', sellerCtx],
      ['third-party', thirdPartyCtx],
    ]) {
      let shown = null;
      const resp = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: `a21-settle-${role}`,
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: settleIntent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          approve: async (p) => {
            shown = p.contractCall;
            return { approved: true };
          },
        },
      );
      assert.ok(
        resp.result?.txid,
        `A2.1 permissionless settle called by ${role} MUST succeed, got ${JSON.stringify(resp.error)}`,
      );
      assert.equal(shown.thirdPartyNativeOutAtoms, 0n, `${role}: unsigned settle has 0 signed thirdPartyNativeOutAtoms`);
      assert.deepEqual(shown.thirdPartyTokenOut, {}, `${role}: unsigned settle has empty signed thirdPartyTokenOut`);
    }

    // Security invariant: attacker CANNOT double-count an unsigned Vault input that already
    // funded a continuation output in order to steal from a wallet-signed IndexedLimitOrder.cancel!
    const attackOutputs = new Map();
    const victimCtx = await createFundedWallet(mods, {
      nativeCoins: [1_000_000n],
      seedByte: 64,
      txOutputsByTxid: attackOutputs,
    });
    await victimCtx.wallet.watchOriginIdentity(origin);
    const identity = deriveSlip13Identity(victimCtx.seed, origin, 0);
    const idPub = identity.pubkey;
    const idSecret = Uint8Array.from(identity.secret);
    identity.dispose();
    const payoutRoot = uint8ToHex(
      lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
    );
    const orderArt = compileIndexedLimitOrder(compileContract, {
      maker: idPub,
      maker_payout: payoutRoot,
      quote_token: '00'.repeat(32),
      price_num: 10n,
      price_den: 1n,
      min_fill: 1000n,
    });
    const orderRoot = orderArt.policy.root.toLowerCase();
    const vaultArt = compileContract(
      `pragma edition "2026.2";\ncontract UnsignedVault { function poke(x: Int) { require(x == 7); } }`,
      { contract: 'UnsignedVault', bindings: { UnsignedVault: {} } },
    );
    const vaultRoot = vaultArt.policy.root.toLowerCase();
    const orderRpcTxid = 'a3'.repeat(32);
    const vaultRpcTxid = 'a4'.repeat(32);
    attackOutputs.set(rpcTxidToWireHex(orderRpcTxid), [
      { outIdx: 0, value: 1_000_000n, branches: [orderRoot], paths: [[0]], spent: false },
    ]);
    attackOutputs.set(rpcTxidToWireHex(vaultRpcTxid), [
      { outIdx: 0, value: 1_000_000n, branches: [vaultRoot], paths: [[0]], spent: false },
    ]);
    const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };
    const allowanceStore = createSessionAllowanceStore();
    allowanceStore.grantAllowance(origin, {
      caip2: LOTUS_REGTEST_CAIP2,
      maxPerTxAtoms: 1n,
      maxTotalAtoms: 1n,
      ttlMs: 60_000,
      allowedKinds: ['contractCall'],
      allowedBranchRoots: [orderRoot, vaultRoot],
    });
    const doubleCountResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'a21-double-count-attack',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs: [
            { prevTxid: orderRpcTxid, prevIndex: 0 },
            {
              prevTxid: vaultRpcTxid,
              prevIndex: 0,
              spend: { path: [0], witnesses: [{ artifact: vaultArt, method: 'poke', args: { x: 7n } }] },
            },
          ],
          outputs: [
            { value: '1000000', branches: [vaultRoot], paths: [[0]] },
            { value: '950000', branches: [victimCtx.attackerRoot], paths: [[0]] },
          ],
        },
      },
      { verifiedOrigin: origin },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => victimCtx.wallet,
        getOriginSigner: async () => originSigner,
        allowanceStore,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok(
      doubleCountResp.error,
      `Mixed signed order + unsigned vault continuation double-count attack MUST be refused, got ${JSON.stringify(doubleCountResp.result)}`,
    );
    assert.match(doubleCountResp.error.message, /outputs pay a third party 950000 XPI atoms/i);
    idSecret.fill(0);
  });
});

test('V5b regression: native XPI output tainted with UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT is refused (allowance & interactive), while ruled-token continuation still succeeds', async () => {
  await withViteModules(async (mods) => {
    const {
      compilerGenericMod: { compileContract },
      intentMod: { handleFulfillIntentRequest },
      allowanceMod: { createSessionAllowanceStore },
    } = mods;
    const origin = 'https://padmaswap.example';

    // --- 1. Native XPI IndexedLimitOrder.cancel tainted with UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT ---
    {
      const txOutputsByTxid = new Map();
      const ctx = await createFundedWallet(mods, {
        nativeCoins: [1_000_000n],
        seedByte: 71,
        txOutputsByTxid,
      });
      await ctx.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(ctx.seed, origin, 0);
      const idPub = identity.pubkey;
      const idSecret = Uint8Array.from(identity.secret);
      identity.dispose();
      const payoutRoot = uint8ToHex(
        lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
      );
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 10n,
        price_den: 1n,
        min_fill: 1000n,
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
        maxPerTxAtoms: 1n,
        maxTotalAtoms: 1n,
        ttlMs: 60_000,
      });

      const v5bIntent = {
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [{ prevTxid: coinRpcTxid, prevIndex: 0 }],
        outputs: [
          {
            value: '990000',
            branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot],
            paths: [[0, 1]],
          },
        ],
      };

      let allowancePrompts = 0;
      const allowanceAttack = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'v5b-xpi-rules-taint-allowance',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: v5bIntent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          allowanceStore,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => {
            allowancePrompts++;
            return { approved: true };
          },
        },
      );
      assert.ok(
        allowanceAttack.error,
        `V5b native XPI UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT taint MUST be refused under allowance, got ${JSON.stringify(allowanceAttack.result)}`,
      );
      assert.match(allowanceAttack.error.message, /outputs pay a third party 990000 XPI atoms/i);
      assert.equal(allowancePrompts, 0, 'Refused V5b allowance attack must never prompt or sign');

      let interactivePrompts = 0;
      const interactiveAttack = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'v5b-xpi-rules-taint-interactive',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: v5bIntent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => {
            interactivePrompts++;
            return { approved: true };
          },
        },
      );
      assert.ok(
        interactiveAttack.error,
        `V5b native XPI UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT taint MUST be refused interactively, got ${JSON.stringify(interactiveAttack.result)}`,
      );
      assert.match(interactiveAttack.error.message, /outputs pay a third party 990000 XPI atoms/i);
      assert.equal(interactivePrompts, 0, 'Refused V5b interactive attack must never prompt');
      idSecret.fill(0);
    }

    // --- 1b. Unruled token + [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot] [[0,1]] MUST be refused ---
    {
      const txOutputsByTxid = new Map();
      const ctx = await createFundedWallet(mods, {
        nativeCoins: [2_000_000n],
        seedByte: 75,
        txOutputsByTxid,
      });
      await ctx.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(ctx.seed, origin, 0);
      const idPub = identity.pubkey;
      const idSecret = Uint8Array.from(identity.secret);
      identity.dispose();
      const payoutRoot = uint8ToHex(
        lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
      );
      const unruledTokenId = 'ef'.repeat(32);
      const unruledTokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, unruledTokenId);
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 1n,
        price_den: 1n,
        min_fill: 1000n,
      });
      const orderRoot = orderArt.policy.root.toLowerCase();
      const coinRpcTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].rpcTxid;
      const coinWireTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].wireTxid;
      txOutputsByTxid.set(coinWireTxid, [
        {
          outIdx: 0,
          value: 500_000n,
          tokenId: unruledTokenId,
          branches: [orderRoot],
          paths: [[0]],
          spent: false,
        },
      ]);
      const originSigner = { pubkey: idPub, sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)) };
      const allowanceStore = createSessionAllowanceStore();
      allowanceStore.grantAllowance(origin, {
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 1n,
        maxTotalAtoms: 1n,
        ttlMs: 60_000,
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [orderRoot, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT],
      });

      const v5bUnruledIntent = {
        kind: 'contractCall',
        artifact: orderArt,
        method: 'cancel',
        args: { maker_sig: null },
        contractInputs: [
          {
            prevTxid: coinRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0],
              witnesses: [{ artifact: orderArt, method: 'cancel', args: { maker_sig: null } }],
            },
          },
        ],
        outputs: [
          {
            value: '500000',
            asset: unruledTokenCaip19,
            branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot],
            paths: [[0, 1]],
          },
        ],
      };

      let allowancePrompts = 0;
      const allowanceAttack = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'v5b-unruled-token-rules-taint-allowance',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: v5bUnruledIntent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          allowanceStore,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => {
            allowancePrompts++;
            return { approved: true };
          },
        },
      );
      assert.ok(
        allowanceAttack.error,
        `V5b unruled token UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT taint MUST be refused under allowance, got ${JSON.stringify(allowanceAttack.result)}`,
      );
      assert.match(allowanceAttack.error.message, /outputs pay a third party 500000 token atoms/i);
      assert.equal(allowancePrompts, 0, 'Refused V5b unruled token allowance attack must never prompt or sign');

      let interactivePrompts = 0;
      const interactiveAttack = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'v5b-unruled-token-rules-taint-interactive',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          broadcast: false,
          intent: v5bUnruledIntent,
        },
        { verifiedOrigin: origin },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          getOriginSigner: async () => originSigner,
          approve: async () => {
            interactivePrompts++;
            return { approved: true };
          },
        },
      );
      assert.ok(
        interactiveAttack.error,
        `V5b unruled token UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT taint MUST be refused interactively, got ${JSON.stringify(interactiveAttack.result)}`,
      );
      assert.match(interactiveAttack.error.message, /outputs pay a third party 500000 token atoms/i);
      assert.equal(interactivePrompts, 0, 'Refused V5b unruled token interactive attack must never prompt');
      idSecret.fill(0);
    }

    // --- 1c. Bypass 1: 1-atom ruled poison input + 500k unruled order -> [R, orderRoot] MUST be refused ---
    // --- 1d. Bypass 2: 500k unruled order -> [R, payoutRoot] MUST be refused ---
    // --- 1e. Bypass 2b: 1-atom ruled poison input + 500k unruled order -> [R, payoutRoot] MUST be refused ---
    {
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
      const vaultArt = compileContract(
        `pragma edition "2026.2";
contract PoisonVault {
  function poke(x: Int) { require(x == 7); }
}`,
        { contract: 'PoisonVault', bindings: { PoisonVault: {} } },
      );
      const vaultRoot = vaultArt.policy.root.toLowerCase();

      const cases = [
        {
          id: 'v5b-bypass1-poison-continuation',
          label: 'Bypass 1 (1-atom ruled poison + 500k unruled order -> [R, orderRoot])',
          withPoisonInput: true,
          makeOutputs: ({ unruledTokenCaip19, orderRoot }) => [
            {
              value: '500000',
              asset: unruledTokenCaip19,
              branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot],
              paths: [[0, 1]],
            },
            {
              value: '1',
              asset: unruledTokenCaip19,
              branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, vaultRoot],
              paths: [[0, 1]],
            },
          ],
        },
        {
          id: 'v5b-bypass2-unruled-payout',
          label: 'Bypass 2 (500k unruled order -> [R, payoutRoot])',
          withPoisonInput: false,
          makeOutputs: ({ unruledTokenCaip19, payoutRoot }) => [
            {
              value: '500000',
              asset: unruledTokenCaip19,
              branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, payoutRoot],
              paths: [[0, 1]],
            },
          ],
        },
        {
          id: 'v5b-bypass2b-poison-payout',
          label: 'Bypass 2b (1-atom ruled poison + 500k unruled order -> [R, payoutRoot])',
          withPoisonInput: true,
          makeOutputs: ({ unruledTokenCaip19, payoutRoot }) => [
            {
              value: '500000',
              asset: unruledTokenCaip19,
              branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, payoutRoot],
              paths: [[0, 1]],
            },
            {
              value: '1',
              asset: unruledTokenCaip19,
              branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, vaultRoot],
              paths: [[0, 1]],
            },
          ],
        },
      ];

      for (const [caseIdx, tc] of cases.entries()) {
        const txOutputsByTxid = new Map();
        const ctx = await createFundedWallet(mods, {
          nativeCoins: [2_000_000n],
          seedByte: 80 + caseIdx,
          txOutputsByTxid,
        });
        await ctx.wallet.watchOriginIdentity(origin);
        const identity = deriveSlip13Identity(ctx.seed, origin, 0);
        const idPub = identity.pubkey;
        const idSecret = Uint8Array.from(identity.secret);
        identity.dispose();
        const payoutRoot = uint8ToHex(
          lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
        );
        const unruledTokenId = 'ef'.repeat(32);
        const unruledTokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, unruledTokenId);
        const orderArt = compileIndexedLimitOrder(compileContract, {
          maker: idPub,
          maker_payout: payoutRoot,
          quote_token: '00'.repeat(32),
          price_num: 1n,
          price_den: 1n,
          min_fill: 1000n,
        });
        const orderRoot = orderArt.policy.root.toLowerCase();
        const coinRpcTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].rpcTxid;
        const coinWireTxid = TXID_BYTE_ORDER_VECTORS.vectors[0].wireTxid;
        const poisonRpcTxid = 'f2'.repeat(32);
        const poisonWireTxid = rpcTxidToWireHex(poisonRpcTxid);
        txOutputsByTxid.set(coinWireTxid, [
          {
            outIdx: 0,
            value: 500_000n,
            tokenId: unruledTokenId,
            branches: [orderRoot],
            paths: [[0]],
            spent: false,
          },
        ]);
        txOutputsByTxid.set(poisonWireTxid, [
          {
            outIdx: 0,
            value: 1n,
            tokenId: unruledTokenId,
            branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, vaultRoot],
            paths: [[0, 1]],
            spent: false,
          },
        ]);
        const originSigner = {
          pubkey: idPub,
          sign: (d) => schnorr.sign(d, idSecret, new Uint8Array(32)),
        };
        const allowanceStore = createSessionAllowanceStore();
        allowanceStore.grantAllowance(origin, {
          caip2: LOTUS_REGTEST_CAIP2,
          maxPerTxAtoms: 1n,
          maxTotalAtoms: 1n,
          ttlMs: 60_000,
          allowedKinds: ['contractCall'],
          allowedBranchRoots: [orderRoot, vaultRoot, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT],
        });

        const contractInputs = [
          {
            prevTxid: coinRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0],
              witnesses: [{ artifact: orderArt, method: 'cancel', args: { maker_sig: null } }],
            },
          },
        ];
        if (tc.withPoisonInput) {
          contractInputs.push({
            prevTxid: poisonRpcTxid,
            prevIndex: 0,
            spend: {
              path: [0, 1],
              witnesses: [
                { artifact: stdRulesArt, method: 'transfer', args: {} },
                { artifact: vaultArt, method: 'poke', args: { x: 7n } },
              ],
            },
          });
        }

        const intent = {
          kind: 'contractCall',
          artifact: orderArt,
          method: 'cancel',
          args: { maker_sig: null },
          contractInputs,
          outputs: tc.makeOutputs({ unruledTokenCaip19, orderRoot, payoutRoot }),
        };

        let allowancePrompts = 0;
        const allowanceAttack = await handleFulfillIntentRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: `${tc.id}-allowance`,
            method: 'wallet_fulfillIntent',
            caip2: LOTUS_REGTEST_CAIP2,
            broadcast: false,
            intent,
          },
          { verifiedOrigin: origin },
          {
            expectedCaip2: LOTUS_REGTEST_CAIP2,
            allowanceStore,
            getWallet: async () => ctx.wallet,
            getOriginSigner: async () => originSigner,
            approve: async () => {
              allowancePrompts++;
              return { approved: true };
            },
          },
        );
        assert.ok(
          allowanceAttack.error,
          `${tc.label} MUST be refused under allowance, got ${JSON.stringify(allowanceAttack.result)}`,
        );
        assert.match(allowanceAttack.error.message, /outputs pay a third party 500000 token atoms/i);
        assert.equal(allowancePrompts, 0, `${tc.label} allowance must never prompt`);

        let interactivePrompts = 0;
        const interactiveAttack = await handleFulfillIntentRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: `${tc.id}-interactive`,
            method: 'wallet_fulfillIntent',
            caip2: LOTUS_REGTEST_CAIP2,
            broadcast: false,
            intent,
          },
          { verifiedOrigin: origin },
          {
            expectedCaip2: LOTUS_REGTEST_CAIP2,
            getWallet: async () => ctx.wallet,
            getOriginSigner: async () => originSigner,
            approve: async () => {
              interactivePrompts++;
              return { approved: true };
            },
          },
        );
        assert.ok(
          interactiveAttack.error,
          `${tc.label} MUST be refused interactively, got ${JSON.stringify(interactiveAttack.result)}`,
        );
        assert.match(interactiveAttack.error.message, /outputs pay a third party 500000 token atoms/i);
        assert.equal(interactivePrompts, 0, `${tc.label} interactive must never prompt`);
        idSecret.fill(0);
      }
    }

    // --- 2. Control: ruled-token continuation with [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot] still succeeds ---
    {
      const txOutputsByTxid = new Map();
      const ctx = await createFundedWallet(mods, {
        nativeCoins: [2_000_000n],
        seedByte: 73,
        txOutputsByTxid,
      });
      await ctx.wallet.watchOriginIdentity(origin);
      const identity = deriveSlip13Identity(ctx.seed, origin, 0);
      const idPub = identity.pubkey;
      const idSecret = Uint8Array.from(identity.secret);
      identity.dispose();
      const payoutRoot = uint8ToHex(
        lotusBranchLeaf(LOTUS_REGTEST, lotusHolderWalletProgram(hexToUint8(idPub))),
      );
      const tokenId = 'cd'.repeat(32);
      const tokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, tokenId);
      const orderArt = compileIndexedLimitOrder(compileContract, {
        maker: idPub,
        maker_payout: payoutRoot,
        quote_token: '00'.repeat(32),
        price_num: 1n,
        price_den: 1n,
        min_fill: 1000n,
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

      const tokenContinuation = await handleFulfillIntentRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'v5b-ruled-token-continuation-control',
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
                value: '300000',
                asset: tokenCaip19,
                branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, orderRoot],
                paths: [[0, 1]],
              },
              {
                value: '200000',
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
      assert.ok(
        tokenContinuation.result?.txid,
        `Ruled-token continuation MUST still succeed, got ${JSON.stringify(tokenContinuation.error)}`,
      );
      idSecret.fill(0);
    }
  });
});
