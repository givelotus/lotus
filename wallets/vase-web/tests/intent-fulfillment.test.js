import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { LOTUS_REGTEST, decodeLotusTransaction, verifyLotusSignature } from '@givelotus/nakamoto/lotus';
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
    const compilerGenericMod = await server.ssrLoadModule('@givelotus/compiler/generic');
    await fn({ walletMod, networkMod, intentMod, sdkMod, compilerGenericMod });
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
    async feeRate() {
      return { relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 };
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

    // 2b. A native payment bound to a quote (an x402 `exact` offer on Lotus): the payee is
    // output 0 at the asked amount, the zero-value commitment output follows, then change.
    const ctxQuote = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [3_000_000n] },
    );
    let quoteApproval = null;
    const quoteResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'quote-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctxQuote.recipientAddress,
          amountAtoms: 15_000n,
          commitmentHex: COMMITMENT_HEX.toUpperCase(),
        },
      },
      { verifiedOrigin: 'https://api.example.com' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctxQuote.wallet,
        approve: async (approval) => {
          quoteApproval = approval;
          return { approved: true };
        },
        now: () => now,
      },
    );
    assert.ok('result' in quoteResp, JSON.stringify(quoteResp.error));
    assert.equal(quoteApproval.kind, 'payment');
    assert.equal(quoteApproval.commitmentHex, COMMITMENT_HEX);
    const quoteTx = decodeLotusTransaction(LOTUS_REGTEST, quoteResp.result.rawTx);
    assert.equal(quoteTx.outputs.length, 3);
    assert.equal(quoteTx.outputs[0].burn, undefined);
    assert.equal(quoteTx.outputs[0].value, 15_000n);
    assert.equal(networkMod.toHex(quoteTx.outputs[0].branches[0]), ctxQuote.recipientRoot);
    assert.equal(quoteTx.outputs[1].burn, true);
    assert.equal(quoteTx.outputs[1].value, 0n);
    assert.deepEqual(quoteTx.outputs[1].branches.map(networkMod.toHex), [COMMITMENT_HEX]);
    assert.equal(quoteTx.outputs[2].burn, undefined);
    assert.equal(
      quoteTx.outputs[2].value,
      3_000_000n - 15_000n - quoteApproval.feeAtoms,
      'the fee the user reviewed is the fee paid',
    );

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

test('handleFulfillIntentRequest executes compiled Edition 2026.3 contractCall, verifies walletChecks, and rejects tampered outputs', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, compilerGenericMod }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { compileContract } = compilerGenericMod;
    const { toHex } = networkMod;

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [10_000_000n] },
    );

    const ownerPubHex = ctx.wallet.primaryPublicKeyHex;
    const contractSource = `pragma edition "2026.3";
/// @notice Controlled vault with wallet-verified output guarantees.
/// @intent Release exact requested XPI amount to approved output 0.
/// @assumption fee_model = bounded (Caller sets maxFeeAtoms before signing.)
contract CheckedVault<owner: PublicKey> {
  wallet invariant {
    require(this.coin.value >= 1000);
  }
  /// @notice Spend vault UTXO to output 0.
  function spend(signature: Signature, amount: Amount)
    wallet in {
      require(amount >= 500);
    }
    wallet out {
      require(tx.outputs[0].value == amount);
    }
  {
    require(tx.outputs[0].value == amount);
    require(checksig(signature, owner));
  }
}`;

    const artifact = compileContract(contractSource, {
      contract: 'CheckedVault',
      bindings: { CheckedVault: { owner: ownerPubHex } },
    });

    const contractCoin = {
      value: 300_000n,
      branches: [artifact.policy.root],
      paths: [[0]],
    };

    // 1. Valid contractCall: passes all 3 walletChecks, shows exact XPI delta, max fee, & provenance, signs and broadcasts
    let capturedApproval = null;
    const okResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-ok-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { signature: null, amount: 298_000n },
          contractInputs: [
            {
              prevTxid: '22'.repeat(32),
              prevIndex: 0,
              sequence: 0xffffffff,
              coin: contractCoin,
            },
          ],
          outputs: [
            {
              value: 298_000n,
              recipient: ctx.wallet.localReceiveAddress().raw,
            },
          ],
          maxFeeAtoms: 5_000n,
          memo: 'Withdraw from CheckedVault',
        },
      },
      { verifiedOrigin: 'https://vault.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          capturedApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(okResp.result, `Expected contractCall success, got ${JSON.stringify(okResp.error)}`);
    assert.equal(okResp.result.broadcast, true);
    assert.equal(ctx.indexer.broadcasted.length, 1);
    assert.ok(capturedApproval?.contractCall);
    assert.equal(capturedApproval.contractCall.contractName, 'CheckedVault');
    assert.equal(capturedApproval.contractCall.methodName, 'spend');
    assert.equal(capturedApproval.contractCall.contractRoot, artifact.policy.root);
    assert.equal(capturedApproval.contractCall.xpiDeltaAtoms, 298_000n);
    assert.equal(capturedApproval.contractCall.feeAtoms, 2_000n);
    assert.equal(capturedApproval.contractCall.maxFeeAtoms, 5_000n);
    assert.equal(capturedApproval.contractCall.walletChecks.total, 3);
    assert.equal(capturedApproval.contractCall.walletChecks.passed, 3);
    assert.deepEqual(
      capturedApproval.contractCall.walletChecks.checks.map((c) => c.kind),
      ['invariant', 'in', 'out'],
    );
    assert.equal(
      capturedApproval.contractCall.provenance.intent,
      'Release exact requested XPI amount to approved output 0.',
    );
    assert.equal(capturedApproval.contractCall.provenance.assumptions.length, 1);

    const decoded = decodeLotusTransaction(LOTUS_REGTEST, okResp.result.rawTx);
    assert.equal(decoded.inputs.length, 1);
    assert.equal(decoded.outputs.length, 1);
    assert.equal(decoded.outputs[0].value, 298_000n);
    assert.equal(toHex(decoded.outputs[0].branches[0]), ctx.firstRoot);

    // 2. Tampered output value: violates `wallet out { require(tx.outputs[0].value == amount); }` -> fails closed BEFORE approval
    let promptedOnTamper = false;
    const tamperedOutResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-tamper-out',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { signature: null, amount: 298_000n },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          outputs: [{ value: 100_000n, recipient: ctx.recipientAddress }],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          promptedOnTamper = true;
          return { approved: true };
        },
      },
    );
    assert.equal(tamperedOutResp.error?.code, 'invalid_request');
    assert.match(tamperedOutResp.error?.message ?? '', /wallet check.*out.*failed/i);
    assert.equal(promptedOnTamper, false);

    // 3. Violated `wallet invariant` (coin value < 1000) -> fails closed BEFORE approval
    let promptedOnInv = false;
    const badInvResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-bad-inv',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { signature: null, amount: 600n },
          contractInputs: [
            {
              prevTxid: '22'.repeat(32),
              prevIndex: 0,
              coin: { value: 900n, branches: [artifact.policy.root], paths: [[0]] },
            },
          ],
          outputs: [{ value: 600n, recipient: ctx.recipientAddress }],
        },
      },
      { verifiedOrigin: 'https://vault.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          promptedOnInv = true;
          return { approved: true };
        },
      },
    );
    assert.equal(badInvResp.error?.code, 'invalid_request');
    assert.match(badInvResp.error?.message ?? '', /wallet check.*invariant.*failed/i);
    assert.equal(promptedOnInv, false);

    // 4. Violated `wallet in` (amount < 500) -> fails closed BEFORE approval
    const badInResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-bad-in',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { signature: null, amount: 250n },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          outputs: [{ value: 250n, recipient: ctx.recipientAddress }],
        },
      },
      { verifiedOrigin: 'https://vault.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          throw new Error('should not prompt on wallet in failure');
        },
      },
    );
    assert.equal(badInResp.error?.code, 'invalid_request');
    assert.match(badInResp.error?.message ?? '', /wallet check.*in.*failed/i);

    // 5. Fee exceeding maxFeeAtoms -> fails closed BEFORE approval
    const highFeeResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-high-fee',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          args: { signature: null, amount: 290_000n },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          outputs: [{ value: 290_000n, recipient: ctx.recipientAddress }],
          maxFeeAtoms: 1_000n,
        },
      },
      { verifiedOrigin: 'https://vault.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          throw new Error('should not prompt when fee exceeds maxFeeAtoms');
        },
      },
    );
    assert.equal(highFeeResp.error?.code, 'invalid_request');
    assert.match(highFeeResp.error?.message ?? '', /maxFeeAtoms/);

    // 6. Tampered artifact (altered scriptHex) -> rejected by verifyArtifactSource BEFORE approval
    const tamperedArtifact = structuredClone(artifact);
    tamperedArtifact.methods[0].scriptHex = '60';
    const tamperedArtResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-tamper-art',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact: tamperedArtifact,
          method: 'spend',
          args: { signature: null, amount: 298_000n },
          contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
          outputs: [{ value: 298_000n, recipient: ctx.recipientAddress }],
        },
      },
      { verifiedOrigin: 'https://evil.example' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          throw new Error('should not prompt for tampered artifact');
        },
      },
    );
    assert.equal(tamperedArtResp.error?.code, 'invalid_request');

    // 7. Deploy / fund contract call (no contractInputs): locks wallet XPI to artifact.policy.root
    let fundApproval = null;
    const fundResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-fund-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'spend',
          outputs: [{ value: 500_000n, branches: [artifact.policy.root] }],
        },
      },
      { verifiedOrigin: 'https://vault.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          fundApproval = payload;
          return { approved: true };
        },
      },
    );
    assert.ok(fundResp.result, `Expected fund contractCall success, got ${JSON.stringify(fundResp.error)}`);
    assert.equal(fundResp.result.broadcast, false);
    assert.equal(fundApproval.contractCall.mode, 'fund');
    assert.equal(fundApproval.contractCall.contractContinuationAtoms, 500_000n);
    assert.ok(fundApproval.contractCall.xpiDeltaAtoms < -500_000n);
    const decodedFund = decodeLotusTransaction(LOTUS_REGTEST, fundResp.result.rawTx);
    assert.equal(decodedFund.outputs[0].value, 500_000n);
    assert.equal(toHex(decodedFund.outputs[0].branches[0]), artifact.policy.root);

    // 8. Extension background validateBrowserConnectRequest accepts contractCall
    const extValidated = validateBrowserConnectRequest({
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'ext-cc-1',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_REGTEST_CAIP2,
      intent: {
        kind: 'contractCall',
        artifact,
        method: 'spend',
        args: { signature: null, amount: 298_000n },
        contractInputs: [{ prevTxid: '22'.repeat(32), prevIndex: 0, coin: contractCoin }],
        outputs: [{ value: 298_000n, recipient: ctx.recipientAddress }],
      },
    });
    assert.equal(extValidated.intent.kind, 'contractCall');
    assert.equal(extValidated.intent.method, 'spend');
  });
});

test('handleFulfillIntentRequest supports co-funded multi-input contractCall (join & move) with exact BIP-340 signatures and net wallet delta accounting', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, compilerGenericMod }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { compileContract } = compilerGenericMod;
    const { toHex } = networkMod;

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [500_000n, 500_000n] },
    );
    const playerPubHex = ctx.wallet.primaryPublicKeyHex;

    const chessStubSource = `pragma edition "2026.3";
contract ChessStub<owner: PublicKey, stake: Amount> {
  wallet invariant {
    require(this.coin.value >= stake);
  }
  function join(sig: Signature)
    wallet out {
      require(tx.outputs[0].value == stake + stake);
    }
  {
    require(this.coin.value == stake);
    require(tx.outputs[0].value == stake + stake);
    require(checksig(sig, owner));
  }
  function move(sig: Signature)
    wallet out {
      require(tx.outputs[0].value == stake + stake);
    }
  {
    require(this.coin.value == stake + stake);
    require(tx.outputs[0].value == stake + stake);
    require(checksig(sig, owner));
  }
}`;
    const stake = 100_000n;
    const artifact = compileContract(chessStubSource, {
      contract: 'ChessStub',
      bindings: { ChessStub: { owner: playerPubHex, stake } },
    });

    const stateRootHex = 'cc'.repeat(32);

    // 1. Co-funded `join`: Phase 1 coin holds `stake` (100_000n), output 0 needs `2 * stake` (200_000n) + stateRoot.
    // Wallet must attach its own UTXO to supply matching stake + relay fee and return change.
    let joinApproval = null;
    const joinResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-cofund-join',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: true,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'join',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '55'.repeat(32),
              prevIndex: 0,
              coin: { value: stake, branches: [artifact.policy.root], paths: [[0]] },
            },
          ],
          outputs: [
            {
              value: stake * 2n,
              branches: [artifact.policy.root],
              paths: [[0]],
              stateRoot: stateRootHex,
            },
          ],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: 'https://chess.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          joinApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(joinResp.result, `Expected co-funded join success, got ${JSON.stringify(joinResp.error)}`);
    assert.equal(joinApproval.contractCall.mode, 'cofund');
    assert.equal(joinApproval.contractCall.contractSpendAtoms, stake);
    assert.equal(joinApproval.contractCall.contractContinuationAtoms, stake * 2n);
    assert.ok(joinApproval.contractCall.feeAtoms > 0n);
    // Strict net wallet delta: -(stake + feeAtoms)
    assert.equal(
      joinApproval.contractCall.xpiDeltaAtoms,
      -(stake + joinApproval.contractCall.feeAtoms),
    );
    assert.equal(joinApproval.contractCall.walletChecks.total, 2);
    assert.equal(joinApproval.contractCall.walletChecks.passed, 2);

    const decodedJoin = decodeLotusTransaction(LOTUS_REGTEST, joinResp.result.rawTx);
    assert.equal(decodedJoin.inputs.length, 2, '1 contract input + 1 wallet funding input');
    assert.equal(decodedJoin.outputs.length, 2, '1 stateful contract output + 1 wallet change output');
    assert.equal(decodedJoin.outputs[0].value, stake * 2n);
    assert.equal(toHex(decodedJoin.outputs[0].stateRoot), stateRootHex);
    assert.equal(
      decodedJoin.outputs[1].value,
      500_000n - stake - joinApproval.contractCall.feeAtoms,
    );

    // Cryptographically verify BOTH BIP-340 FULL signatures (input 0 contract + input 1 wallet UTXO)
    const resolvedJoinCoins = [
      { value: stake, branches: [hexToUint8(artifact.policy.root)], paths: [[0]] },
      { value: 500_000n, branches: [hexToUint8(ctx.firstRoot)], paths: [[0]] },
    ];
    assert.equal(
      verifyLotusSignature(
        LOTUS_REGTEST,
        decodedJoin,
        resolvedJoinCoins,
        { inputIndex: 0, witnessIndex: 0, mode: 0 },
        decodedJoin.inputs[0].witnesses[0].arguments[0],
        hexToUint8(playerPubHex),
      ),
      true,
      'Contract input 0 BIP-340 signature must verify',
    );
    assert.equal(
      verifyLotusSignature(
        LOTUS_REGTEST,
        decodedJoin,
        resolvedJoinCoins,
        { inputIndex: 1, witnessIndex: 0, mode: 0 },
        decodedJoin.inputs[1].witnesses[0].arguments[0],
        decodedJoin.inputs[1].witnesses[0].arguments[1],
      ),
      true,
      'Wallet funding input 1 BIP-340 signature must verify',
    );

    // 2. Co-funded `move`: Phase 2 coin holds `2 * stake` (200_000n), output 0 keeps `2 * stake` intact.
    // Wallet pays ONLY the relay fee from its own UTXO.
    const nextStateRootHex = 'dd'.repeat(32);
    let moveApproval = null;
    const moveResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-cofund-move',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'move',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '66'.repeat(32),
              prevIndex: 0,
              coin: {
                value: stake * 2n,
                branches: [artifact.policy.root],
                paths: [[0]],
                stateRoot: stateRootHex,
              },
            },
          ],
          outputs: [
            {
              value: stake * 2n,
              branches: [artifact.policy.root],
              paths: [[0]],
              stateRoot: nextStateRootHex,
            },
          ],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: 'https://chess.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async (payload) => {
          moveApproval = payload;
          return { approved: true };
        },
      },
    );

    assert.ok(moveResp.result, `Expected co-funded move success, got ${JSON.stringify(moveResp.error)}`);
    assert.equal(moveApproval.contractCall.mode, 'cofund');
    assert.equal(moveApproval.contractCall.xpiDeltaAtoms, -moveApproval.contractCall.feeAtoms);
    const decodedMove = decodeLotusTransaction(LOTUS_REGTEST, moveResp.result.rawTx);
    assert.equal(decodedMove.inputs.length, 2);
    assert.equal(decodedMove.outputs.length, 2);
    assert.equal(decodedMove.outputs[0].value, stake * 2n);
    assert.equal(toHex(decodedMove.outputs[0].stateRoot), nextStateRootHex);

    // 3. Co-funded maxFeeAtoms exceeded -> fails closed BEFORE approval
    const highFeeResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cc-cofund-high-fee',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'move',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '77'.repeat(32),
              prevIndex: 0,
              coin: { value: stake * 2n, branches: [artifact.policy.root], paths: [[0]], stateRoot: stateRootHex },
            },
          ],
          outputs: [
            { value: stake * 2n, branches: [artifact.policy.root], paths: [[0]], stateRoot: nextStateRootHex },
          ],
          maxFeeAtoms: 100n,
        },
      },
      { verifiedOrigin: 'https://chess.lotus.net' },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        approve: async () => {
          throw new Error('should not prompt when co-funded fee exceeds maxFeeAtoms');
        },
      },
    );
    assert.equal(highFeeResp.error?.code, 'invalid_request');
    assert.match(highFeeResp.error?.message ?? '', /maxFeeAtoms/);
  });
});
