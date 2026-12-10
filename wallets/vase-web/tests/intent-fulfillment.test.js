import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { LOTUS_REGTEST, decodeLotusTransaction } from '@givelotus/nakamoto/lotus';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  LOTUS_TESTNET_CAIP2,
  formatLotusTokenCaip19,
} from '@givelotus/browser-connect';
import { validateBrowserConnectRequest } from '../extension/background.js';
import { buildShareablePaymentRequestUrl } from '../src/pay-request.js';

const hexToUint8 = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));

const TOKEN_ID = 'ab'.repeat(32);
const COMMITMENT_HEX = 'de9fc7'.padEnd(64, '0');
const TOKEN_CAIP19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, TOKEN_ID);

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
    const sdkMod = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    await fn({ walletMod, networkMod, intentMod, sdkMod });
  } finally {
    await server.close();
  }
}

function makeMockIndexer(utxosByRoot) {
  const broadcasted = [];
  return {
    broadcasted,
    async tipHeight() {
      return 200;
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
    async transactionState() {
      return 'unknown';
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex);
    },
  };
}

async function createFundedTestWallet({ walletMod, networkMod }, { nativeCoins = [], tokenCoins = [] } = {}) {
  const seed = new Uint8Array(64).fill(7);
  const checkpoint = { height: 1, hash: '11'.repeat(32) };
  const utxosByRoot = new Map();
  const indexer = makeMockIndexer(utxosByRoot);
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
  utxosByRoot.set(firstRoot, [
    ...nativeCoins.map((value, idx) => ({
      txid: (idx + 1).toString(16).padStart(64, '0'),
      outIdx: 0,
      value,
      height: 10,
      coinbase: false,
    })),
    ...tokenCoins.map((entry, idx) => ({
      txid: (idx + 100).toString(16).padStart(64, '0'),
      outIdx: 0,
      value: entry.value,
      tokenId: entry.tokenId,
      height: 10,
      coinbase: false,
    })),
  ]);

  // Also derive a second valid regtest recipient address from a different seed
  const recipientSeed = new Uint8Array(64).fill(9);
  const recipientWallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: recipientSeed,
    checkpoint,
    indexer: makeMockIndexer(new Map()),
    storeFor: () => walletMod.memoryLotusWalletStore(),
  });
  const recipientAddress = recipientWallet.localReceiveAddress().raw;
  const recipientRoot = networkMod.lotusAddressRoot('regtest', recipientAddress);

  return { wallet, indexer, recipientAddress, recipientRoot, firstRoot };
}

test('LotusWallet constructs valid wire-encoded IS_BURN (XPI, commitment-only, token) and LRC-20 token payments', async () => {
  await withViteModules(async ({ walletMod, networkMod }) => {
    const { toHex } = networkMod;

    // 1. Native XPI balance ignores token UTXOs; token balance tracks per-tokenId
    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [5_000_000n],
        tokenCoins: [
          { tokenId: TOKEN_ID, value: 1_000n },
          { tokenId: TOKEN_ID, value: 500n },
        ],
      },
    );
    assert.equal(await ctx.wallet.getBalance(), 5_000_000n);
    assert.equal(await ctx.wallet.getTokenBalance(TOKEN_ID), 1_500n);

    // 2. Native XPI IS_BURN with value + commitmentHex
    const burnTx = await ctx.wallet.sendBurn({
      amountAtoms: 1_000_000n,
      commitmentHex: COMMITMENT_HEX,
      broadcast: false,
    });
    assert.equal(burnTx.broadcast, false);
    assert.equal(ctx.indexer.broadcasted.length, 0);
    const decodedBurn = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(burnTx.rawTransactions[0]));
    const burnOut = decodedBurn.outputs[0];
    assert.equal(burnOut.burn, true);
    assert.equal(burnOut.tokenId, undefined);
    assert.equal(burnOut.value, 1_000_000n);
    assert.equal(burnOut.paths.length, 0);
    assert.equal(burnOut.branches.length, 1);
    assert.equal(toHex(burnOut.branches[0]), COMMITMENT_HEX);
    // Change output returned to wallet
    assert.equal(decodedBurn.outputs.length, 2);
    assert.equal(decodedBurn.outputs[1].burn, undefined);

    // 3. Zero-value native commitment-only IS_BURN
    const ctx2 = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [1_000_000n] },
    );
    const commitTx = await ctx2.wallet.sendBurn({
      amountAtoms: 0n,
      commitmentHex: COMMITMENT_HEX,
      broadcast: true,
    });
    assert.equal(commitTx.broadcast, true);
    assert.equal(ctx2.indexer.broadcasted.length, 1);
    const decodedCommit = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(commitTx.rawTransactions[0]));
    assert.equal(decodedCommit.outputs[0].burn, true);
    assert.equal(decodedCommit.outputs[0].value, 0n);
    assert.equal(toHex(decodedCommit.outputs[0].branches[0]), COMMITMENT_HEX);

    // 4. Native LRC-20 token payment with token change + XPI fee change
    const ctx3 = await createFundedTestWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [2_000_000n],
        tokenCoins: [{ tokenId: TOKEN_ID, value: 1_000n }],
      },
    );
    const tokenPayTx = await ctx3.wallet.sendToken({
      recipient: { raw: ctx3.recipientAddress },
      value: 400n,
      tokenId: TOKEN_ID,
      broadcast: true,
    });
    const decodedTokenPay = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(tokenPayTx.rawTransactions[0]));
    assert.equal(decodedTokenPay.inputs.length, 2, '1 token input + 1 native XPI fee input');
    assert.equal(decodedTokenPay.outputs.length, 3, 'recipient token + token change + XPI change');
    assert.equal(decodedTokenPay.outputs[0].value, 400n);
    assert.equal(toHex(decodedTokenPay.outputs[0].tokenId), TOKEN_ID);
    assert.equal(toHex(decodedTokenPay.outputs[0].branches[0]), ctx3.recipientRoot);
    assert.equal(decodedTokenPay.outputs[1].value, 600n);
    assert.equal(toHex(decodedTokenPay.outputs[1].tokenId), TOKEN_ID);
    assert.equal(decodedTokenPay.outputs[2].tokenId, undefined);
    assert.ok(decodedTokenPay.outputs[2].value < 2_000_000n);

    // 5. Native LRC-20 token IS_BURN with commitmentHex + token change + XPI change
    const ctx4 = await createFundedTestWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [2_000_000n],
        tokenCoins: [{ tokenId: TOKEN_ID, value: 1_000n }],
      },
    );
    const tokenBurnTx = await ctx4.wallet.sendBurn({
      amountAtoms: 250n,
      tokenId: TOKEN_ID,
      commitmentHex: COMMITMENT_HEX,
      broadcast: false,
    });
    const decodedTokenBurn = decodeLotusTransaction(LOTUS_REGTEST, hexToUint8(tokenBurnTx.rawTransactions[0]));
    assert.equal(decodedTokenBurn.outputs[0].burn, true);
    assert.equal(decodedTokenBurn.outputs[0].value, 250n);
    assert.equal(toHex(decodedTokenBurn.outputs[0].tokenId), TOKEN_ID);
    assert.equal(toHex(decodedTokenBurn.outputs[0].branches[0]), COMMITMENT_HEX);
    assert.equal(decodedTokenBurn.outputs[1].value, 750n);
    assert.equal(toHex(decodedTokenBurn.outputs[1].tokenId), TOKEN_ID);
    assert.equal(decodedTokenBurn.outputs[2].tokenId, undefined);

    // 6. Insufficient token balance fails closed
    await assert.rejects(
      () =>
        ctx4.wallet.planTokenSend({
          recipient: { raw: ctx4.recipientAddress },
          value: 9_999n,
          tokenId: TOKEN_ID,
        }),
      /Insufficient token balance/,
    );
  });
});

test('handleFulfillIntentRequest executes native burn and LRC-20 token payment with approval + fails closed on errors', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const now = 1_700_000_000_000;

    // 1. LRC-20 token payment via CAIP-19 asset + off-chain customerInfo
    const ctxPay = await createFundedTestWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [2_000_000n],
        tokenCoins: [{ tokenId: TOKEN_ID, value: 10_000n }],
      },
    );
    let capturedApproval = null;
    const payResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'pay-token-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          recipient: ctxPay.recipientAddress,
          amountAtoms: '2500',
          asset: TOKEN_CAIP19,
          memo: 'Buy coffee with USDL',
          orderId: 'ord-42',
          expiresAt: now + 60_000,
        },
        requestedCustomerInfo: { fields: ['name', 'email'], required: ['email'] },
      },
      { verifiedOrigin: 'https://coffee.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctxPay.wallet,
        approve: async (approval) => {
          capturedApproval = approval;
          return {
            approved: true,
            customerInfo: { name: 'Ada', email: 'ada@lotus.net' },
          };
        },
        now: () => now,
      },
    );
    assert.ok('result' in payResp, `Expected result, got: ${JSON.stringify(payResp)}`);
    assert.equal(payResp.result.broadcast, true);
    assert.match(payResp.result.txid, /^[0-9a-f]{64}$/);
    assert.deepEqual(payResp.result.customerInfo, { name: 'Ada', email: 'ada@lotus.net' });
    assert.equal(capturedApproval.kind, 'payment');
    assert.equal(capturedApproval.tokenId, TOKEN_ID);
    assert.equal(capturedApproval.amountAtoms, 2500n);
    assert.ok(capturedApproval.feeAtoms > 0n);

    // 2. Native XPI burn with commitmentHex
    const ctxBurn = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [3_000_000n, 3_000_000n] },
    );
    let burnApproval = null;
    const burnResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'burn-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'burn',
          amountAtoms: 1_000_000n,
          commitmentHex: COMMITMENT_HEX,
          memo: 'Gallery commit',
        },
      },
      { verifiedOrigin: 'https://gallery.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctxBurn.wallet,
        approve: async (approval) => {
          burnApproval = approval;
          return { approved: true };
        },
        now: () => now,
      },
    );
    assert.ok('result' in burnResp);
    assert.equal(burnResp.result.broadcast, false);
    assert.equal(burnApproval.kind, 'burn');
    assert.equal(burnApproval.commitmentHex, COMMITMENT_HEX);
    assert.equal(burnApproval.amountAtoms, 1_000_000n);

    // 3. User rejection returns user_rejected and never broadcasts
    const rejectResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'burn-reject',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: { kind: 'burn', amountAtoms: 1000n },
      },
      { verifiedOrigin: 'https://gallery.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctxBurn.wallet,
        approve: async () => ({ approved: false }),
        now: () => now,
      },
    );
    assert.equal(rejectResp.error?.code, 'user_rejected');

    // 4. Cross-chain CAIP-19 asset or mismatched network caip2 fails closed
    const wrongChainResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'wrong-chain',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_TESTNET_CAIP2,
        intent: {
          kind: 'payment',
          recipient: ctxPay.recipientAddress,
          amountAtoms: 100n,
          asset: TOKEN_CAIP19,
        },
      },
      { verifiedOrigin: 'https://coffee.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctxPay.wallet,
        approve: async () => ({ approved: true }),
        now: () => now,
      },
    );
    assert.equal(wrongChainResp.error?.code, 'invalid_request');

    // 5. Expired quote rejected before prompting user
    let promptedExpired = false;
    const expiredResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'expired-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'burn',
          amountAtoms: 1000n,
          expiresAt: now - 5,
        },
      },
      { verifiedOrigin: 'https://gallery.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctxBurn.wallet,
        approve: async () => {
          promptedExpired = true;
          return { approved: true };
        },
        now: () => now,
      },
    );
    assert.equal(expiredResp.error?.code, 'expired');
    assert.equal(promptedExpired, false);
  });
});

test('extension background validateBrowserConnectRequest & pay-request support burn and CAIP-19 token payments', () => {
  const now = 1_700_000_000_000;
  const burnReq = validateBrowserConnectRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'ext-burn-1',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      intent: {
        kind: 'burn',
        amountAtoms: '1000000',
        commitmentHex: COMMITMENT_HEX.toUpperCase(),
        memo: 'Burn memo',
      },
    },
    now,
  );
  assert.equal(burnReq.intent.kind, 'burn');
  assert.equal(burnReq.intent.amountAtoms, 1_000_000n);
  assert.equal(burnReq.intent.commitmentHex, COMMITMENT_HEX);

  const tokenPayReq = validateBrowserConnectRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'ext-tok-1',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      intent: {
        kind: 'payment',
        recipient: 'rxpi1qexample',
        amountAtoms: 500,
        asset: TOKEN_CAIP19,
      },
    },
    now,
  );
  assert.equal(tokenPayReq.intent.asset, TOKEN_CAIP19);
  assert.equal(tokenPayReq.intent.amountAtoms, 500n);

  // Rejects bad commitmentHex
  assert.throws(() =>
    validateBrowserConnectRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'ext-burn-bad',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: { kind: 'burn', amountAtoms: 100, commitmentHex: 'zzzz' },
      },
      now,
    ),
  );

  // Shareable payment request URL with asset
  const url = new URL(
    buildShareablePaymentRequestUrl({
      to: 'xpi1qexample',
      amountAtoms: 5000n,
      asset: TOKEN_CAIP19,
    }),
  );
  assert.equal(url.searchParams.get('asset'), TOKEN_CAIP19);
  assert.equal(url.searchParams.get('amountAtoms'), '5000');
  assert.equal(url.searchParams.get('amount'), null);
});
