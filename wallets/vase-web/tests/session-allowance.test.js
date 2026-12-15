import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
} from '@givelotus/browser-connect';
import { validateBrowserConnectRequest } from '../extension/background.js';

const TOKEN_ID = 'ab'.repeat(32);
const TOKEN_CAIP19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, TOKEN_ID);
const GAME_ORIGIN = 'https://flappy.lotus.net';
const OTHER_ORIGIN = 'https://other.example';

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
  };
}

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
    await fn({ walletMod, networkMod, intentMod, allowanceMod, compilerGenericMod });
  } finally {
    await server.close();
  }
}

function makeMockIndexer(utxosByRoot) {
  const broadcasted = [];
  return {
    broadcasted,
    async tipHeight() { return 200; },
    async feeRate() { return { relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }; },
    async blockHash(height) {
      return height === 1 ? '11'.repeat(32) : height.toString(16).padStart(64, '0');
    },
    async hasHistory(root) { return (utxosByRoot.get(root)?.length ?? 0) > 0; },
    async listUnspent(root) { return utxosByRoot.get(root) ?? []; },
    async listOutputs(root) { return utxosByRoot.get(root) ?? []; },
    async transactionState() { return 'unknown'; },
    async broadcast(rawHex) { broadcasted.push(rawHex); },
  };
}

async function createFundedTestWallet({ walletMod, networkMod }, { nativeCoins = [], tokenCoins = [] } = {}) {
  const seed = new Uint8Array(64).fill(11);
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

  const recipientWallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(64).fill(13),
    checkpoint,
    indexer: makeMockIndexer(new Map()),
    storeFor: () => walletMod.memoryLotusWalletStore(),
  });
  const recipientAddress = recipientWallet.localReceiveAddress().raw;

  return { wallet, indexer, recipientAddress, firstRoot };
}

test('Scoped Session Allowances enforce all 7 fail-closed security invariants and fallback cleanly', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, allowanceMod, compilerGenericMod }) => {
    const { handleFulfillIntentRequest, handleSessionAllowanceRequest } = intentMod;
    const { createSessionAllowanceStore } = allowanceMod;
    const { compileContract } = compilerGenericMod;

    let clock = 1_700_000_000_000;
    const storage = makeMemoryStorage();
    const allowanceStore = createSessionAllowanceStore({ storage, now: () => clock });

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      {
        nativeCoins: [50_000_000n, 50_000_000n, 50_000_000n, 50_000_000n, 50_000_000n],
        tokenCoins: [{ tokenId: TOKEN_ID, value: 1_000n }],
      },
    );

    const ownerPubHex = ctx.wallet.primaryPublicKeyHex;
    const artifactA = compileContract(
      `pragma edition "2026.3";
contract GameVaultA<owner: PublicKey> {
  wallet invariant { require(this.coin.value >= 1000); }
  function spend(signature: Signature, amount: Amount)
    wallet out { require(tx.outputs[0].value == amount); }
  {
    require(tx.outputs[0].value == amount);
    require(checksig(signature, owner));
  }
}`,
      { contract: 'GameVaultA', bindings: { GameVaultA: { owner: ownerPubHex } } },
    );

    const artifactB = compileContract(
      `pragma edition "2026.3";
contract GameVaultB<owner: PublicKey> {
  function spend(signature: Signature, amount: Amount) {
    require(tx.outputs[0].value >= amount);
    require(checksig(signature, owner));
  }
}`,
      { contract: 'GameVaultB', bindings: { GameVaultB: { owner: ownerPubHex } } },
    );

    // 1. Grant scoped session allowance (binds verified origin, persists to sessionStorage)
    let allowanceApprovalPayload = null;
    const grantResp = await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'allow-grant-1',
        method: 'wallet_requestSessionAllowance',
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 250_000n,
        maxTotalAtoms: 400_000n,
        allowedKinds: ['payment', 'burn', 'contractCall'],
        allowedBranchRoots: [artifactA.policy.root],
        expiresAt: clock + 3_600_000,
        label: 'Flappy-Coin Ranked Session',
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        allowanceStore,
        approveAllowance: async (payload) => {
          allowanceApprovalPayload = payload;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.ok(grantResp.result?.active);
    assert.equal(grantResp.result.origin, GAME_ORIGIN);
    assert.equal(grantResp.result.remainingAtoms, 400_000n);
    assert.equal(allowanceApprovalPayload.kind, 'sessionAllowance');
    assert.equal(allowanceApprovalPayload.sessionAllowance.label, 'Flappy-Coin Ranked Session');

    // Verify reload from sessionStorage preserves grant within session
    const reloadedStore = createSessionAllowanceStore({ storage, now: () => clock });
    assert.equal(reloadedStore.getAllowanceForOrigin(GAME_ORIGIN)?.active, true);

    // 2. Silent auto-approve under budget (native payment): approve() NOT called!
    let interactiveCalls = 0;
    const silentPay = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'silent-pay-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 150_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          interactiveCalls++;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.ok(silentPay.result?.txid, `Expected silent payment success, got ${JSON.stringify(silentPay.error)}`);
    assert.equal(interactiveCalls, 0, 'Silent payment inside budget must not prompt');
    const statusAfterPay = allowanceStore.getAllowanceForOrigin(GAME_ORIGIN);
    assert.equal(statusAfterPay.txCount, 1);
    assert.ok(statusAfterPay.spentTotalAtoms > 150_000n);

    // 3. Silent auto-approve for compiled contractCall with allowed branchRoot & passing walletChecks
    const silentContract = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'silent-cc-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: artifactA,
          method: 'spend',
          args: { signature: null, amount: 98_000n },
          contractInputs: [
            {
              prevTxid: '33'.repeat(32),
              prevIndex: 0,
              coin: { value: 100_000n, branches: [artifactA.policy.root], paths: [[0]] },
            },
          ],
          outputs: [{ value: 98_000n, recipient: ctx.wallet.localReceiveAddress().raw }],
          maxFeeAtoms: 5_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          interactiveCalls++;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.ok(silentContract.result?.txid, `Expected silent contractCall success, got ${JSON.stringify(silentContract.error)}`);
    assert.equal(interactiveCalls, 0, 'Silent contractCall inside budget & allowedBranchRoots must not prompt');

    // 4. Failed walletChecks (tampered output) -> HARD REJECT (never silent approve, never prompt)
    const badCheckResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'bad-check-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: artifactA,
          method: 'spend',
          args: { signature: null, amount: 98_000n },
          contractInputs: [
            {
              prevTxid: '33'.repeat(32),
              prevIndex: 0,
              coin: { value: 100_000n, branches: [artifactA.policy.root], paths: [[0]] },
            },
          ],
          outputs: [{ value: 50_000n, recipient: ctx.recipientAddress }],
          maxFeeAtoms: 50_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          interactiveCalls++;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.equal(badCheckResp.error?.code, 'invalid_request');
    assert.equal(interactiveCalls, 0, 'Failed walletChecks must hard-reject without prompting');

    // 5. Disallowed branchRootHex (artifactB not in allowedBranchRoots) -> fallback to interactive approval
    let fallbackSeen = false;
    const disallowedRootResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'disallowed-root-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: artifactB,
          method: 'spend',
          args: { signature: null, amount: 98_000n },
          contractInputs: [
            {
              prevTxid: '44'.repeat(32),
              prevIndex: 0,
              coin: { value: 100_000n, branches: [artifactB.policy.root], paths: [[0]] },
            },
          ],
          outputs: [{ value: 98_000n, recipient: ctx.wallet.localReceiveAddress().raw }],
          maxFeeAtoms: 5_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Disallowed branchRoot must fall back to interactive approval');
    assert.equal(disallowedRootResp.error?.code, 'user_rejected');

    // 6. Per-tx cap exceeded (> 250_000n) -> fallback to interactive approval
    fallbackSeen = false;
    await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'over-per-tx',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 300_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Per-tx cap exceeded must fall back to interactive approval');

    // 7. Wrong origin -> fallback to interactive approval
    fallbackSeen = false;
    await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'wrong-origin',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 10_000n,
        },
      },
      { verifiedOrigin: OTHER_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Wrong origin must fall back to interactive approval');

    // 8. Unexpected token outflow -> fallback to interactive approval
    fallbackSeen = false;
    await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'token-outflow',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 10n,
          asset: TOKEN_CAIP19,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Token outflow must fall back to interactive approval');

    // 9. Cumulative budget exhaustion -> silent burn fits, next burn exceeds total cap -> fallback
    const silentBurn = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'silent-burn-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: { kind: 'burn', amountAtoms: 200_000n },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          interactiveCalls++;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.ok(silentBurn.result?.txid);
    assert.equal(interactiveCalls, 0);

    // Remaining budget is now < 50_000n, so a 100_000n burn must fall back!
    fallbackSeen = false;
    await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'exhausted-burn',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: { kind: 'burn', amountAtoms: 100_000n },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Cumulative budget exhaustion must fall back to interactive approval');

    // 10. Status query + 1-click revoke -> immediate fallback
    const statusResp = await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'status-1',
        method: 'wallet_getSessionAllowanceStatus',
      },
      { verifiedOrigin: GAME_ORIGIN },
      { allowanceStore, now: () => clock },
    );
    assert.equal(statusResp.result.active, true);
    assert.equal(statusResp.result.txCount, 3);

    const revokeResp = await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'revoke-1',
        method: 'wallet_revokeSessionAllowance',
      },
      { verifiedOrigin: GAME_ORIGIN },
      { allowanceStore, now: () => clock },
    );
    assert.equal(revokeResp.result.revoked, true);

    fallbackSeen = false;
    await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'post-revoke',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: { kind: 'payment', recipient: ctx.recipientAddress, amountAtoms: 1_000n },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Revoked allowance must immediately fall back to interactive approval');

    // 11. Expired allowance -> automatic fallback
    allowanceStore.grantAllowance(
      GAME_ORIGIN,
      {
        maxPerTxAtoms: 100_000n,
        maxTotalAtoms: 500_000n,
        allowedKinds: ['payment'],
        expiresAt: clock + 5_000,
      },
      clock,
    );
    clock += 10_000;
    fallbackSeen = false;
    await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'post-expiry',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: { kind: 'payment', recipient: ctx.recipientAddress, amountAtoms: 1_000n },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          fallbackSeen = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(fallbackSeen, true, 'Expired allowance must fall back to interactive approval');
    assert.equal(allowanceStore.getAllowanceForOrigin(GAME_ORIGIN, clock), null);
  });
});

test('extension background validateBrowserConnectRequest supports scoped session allowance methods', () => {
  const now = 1_700_000_000_000;
  const req = validateBrowserConnectRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'ext-allow-1',
      method: 'wallet_requestSessionAllowance',
      caip2: LOTUS_REGTEST_CAIP2,
      maxPerTxAtoms: '100000',
      maxTotalAtoms: '1000000',
      allowedKinds: ['payment', 'contractCall'],
      allowedMethods: ['move', 'castle', 'en_passant', 'capture_king'],
      expiresAt: now + 600_000,
      label: 'Ranked Session',
    },
    now,
  );
  assert.equal(req.method, 'wallet_requestSessionAllowance');
  assert.equal(req.maxPerTxAtoms, 100_000n);
  assert.deepEqual(req.allowedMethods, ['move', 'castle', 'en_passant', 'capture_king']);

  const statusReq = validateBrowserConnectRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'ext-status-1',
      method: 'wallet_getSessionAllowanceStatus',
    },
    now,
  );
  assert.equal(statusReq.method, 'wallet_getSessionAllowanceStatus');

  const revokeReq = validateBrowserConnectRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'ext-revoke-1',
      method: 'wallet_revokeSessionAllowance',
    },
    now,
  );
  assert.equal(revokeReq.method, 'wallet_revokeSessionAllowance');
});

test('SEC-01 & SEC-03: allowedMethods permits silent co-funded move, blocks silent resign/cancel, and blocks silent stake co-funding or wallet drain', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, allowanceMod, compilerGenericMod }) => {
    const { handleFulfillIntentRequest, handleSessionAllowanceRequest } = intentMod;
    const { createSessionAllowanceStore } = allowanceMod;
    const { compileContract } = compilerGenericMod;

    let clock = 1_700_000_000_000;
    const storage = makeMemoryStorage();
    const allowanceStore = createSessionAllowanceStore({ storage, now: () => clock });

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [500_000n, 500_000n, 500_000n, 500_000n] },
    );
    const ownerPubHex = ctx.wallet.primaryPublicKeyHex;
    const stake = 100_000n;
    const stateRootHex = 'aa'.repeat(32);

    const chessArtifact = compileContract(
      `pragma edition "2026.3";
contract ChessAllowanceStub<owner: PublicKey, stake: Amount> {
  wallet invariant { require(this.coin.value >= stake); }
  function join(sig: Signature) {
    require(this.coin.value == stake);
    require(tx.outputs[0].value == stake + stake);
    require(checksig(sig, owner));
  }
  function move(sig: Signature) {
    require(this.coin.value == stake + stake);
    require(tx.outputs[0].value == stake + stake);
    require(checksig(sig, owner));
  }
  function resign(sig: Signature) {
    require(this.coin.value == stake + stake);
    require(tx.outputs[0].value >= stake);
    require(checksig(sig, owner));
  }
  function cancel(sig: Signature) {
    require(tx.outputs[0].value >= 1000);
    require(checksig(sig, owner));
  }
}`,
      { contract: 'ChessAllowanceStub', bindings: { ChessAllowanceStub: { owner: ownerPubHex, stake } } },
    );

    const CHESS_ORIGIN = 'https://chess.lotus.net';
    let approvalPayload = null;
    const grantResp = await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-allow-1',
        method: 'wallet_requestSessionAllowance',
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 20_000n,
        maxTotalAtoms: 100_000n,
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [chessArtifact.policy.root],
        allowedMethods: ['move', 'castle', 'en_passant', 'capture_king'],
        expiresAt: clock + 3_600_000,
        label: 'Lotus Chess Moves',
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        allowanceStore,
        approveAllowance: async (payload) => {
          approvalPayload = payload;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.ok(grantResp.result?.active);
    assert.deepEqual(
      approvalPayload.sessionAllowance.allowedMethods,
      ['move', 'castle', 'en_passant', 'capture_king'],
    );

    // Reload from sessionStorage preserves allowedMethods
    const reloaded = createSessionAllowanceStore({ storage, now: () => clock });
    assert.deepEqual(
      reloaded.getAllowanceForOrigin(CHESS_ORIGIN)?.grant?.allowedMethods,
      ['move', 'castle', 'en_passant', 'capture_king'],
    );

    // 1. Silent auto-approved co-funded `move` (fee-only, method in allowedMethods)
    let interactiveCalls = 0;
    const silentMoveResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-move-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: chessArtifact,
          method: 'move',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '81'.repeat(32),
              prevIndex: 0,
              coin: { value: stake * 2n, branches: [chessArtifact.policy.root], paths: [[0]], stateRoot: stateRootHex },
            },
          ],
          outputs: [
            { value: stake * 2n, branches: [chessArtifact.policy.root], paths: [[0]], stateRoot: 'bb'.repeat(32) },
          ],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          interactiveCalls++;
          return { approved: true };
        },
        now: () => clock,
      },
    );
    assert.ok(silentMoveResp.result?.txid, `Expected silent move success, got ${JSON.stringify(silentMoveResp.error)}`);
    assert.equal(interactiveCalls, 0, 'Co-funded move within fee cap & allowedMethods must not prompt');

    // 2. SEC-01: Silent `resign` MUST be blocked and fall through to interactive approval
    let resignPrompted = false;
    const resignResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-resign-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: chessArtifact,
          method: 'resign',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '82'.repeat(32),
              prevIndex: 0,
              coin: { value: stake * 2n, branches: [chessArtifact.policy.root], paths: [[0]], stateRoot: stateRootHex },
            },
          ],
          outputs: [{ value: stake * 2n, recipient: ctx.recipientAddress }],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          resignPrompted = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(resignPrompted, true, 'SEC-01: resign not in allowedMethods must prompt interactively');
    assert.equal(resignResp.error?.code, 'user_rejected');

    // 3. SEC-01: Silent `cancel` MUST also be blocked and fall through to interactive approval
    let cancelPrompted = false;
    const cancelResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-cancel-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: chessArtifact,
          method: 'cancel',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '83'.repeat(32),
              prevIndex: 0,
              coin: { value: stake, branches: [chessArtifact.policy.root], paths: [[0]] },
            },
          ],
          outputs: [{ value: stake - 2_000n, recipient: ctx.wallet.localReceiveAddress().raw }],
          maxFeeAtoms: 5_000n,
        },
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          cancelPrompted = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(cancelPrompted, true, 'SEC-01: cancel not in allowedMethods must prompt interactively');
    assert.equal(cancelResp.error?.code, 'user_rejected');

    // 4. SEC-03: Wallet-drain attack via allowed `move` adding an attacker output (50_000n > 15_000n cap)
    let drainPrompted = false;
    const drainResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-drain-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: chessArtifact,
          method: 'move',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '84'.repeat(32),
              prevIndex: 0,
              coin: { value: stake * 2n, branches: [chessArtifact.policy.root], paths: [[0]], stateRoot: stateRootHex },
            },
          ],
          outputs: [
            { value: stake * 2n, branches: [chessArtifact.policy.root], paths: [[0]], stateRoot: 'bb'.repeat(32) },
            { value: 50_000n, recipient: ctx.recipientAddress },
          ],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          drainPrompted = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(
      drainPrompted,
      true,
      `SEC-03: wallet drain via co-funded move must exceed per-tx cap and prompt (got ${JSON.stringify(drainResp)})`,
    );
    assert.equal(drainResp.error?.code, 'user_rejected');

    // 5. SEC-03: Co-funded `join` (staking 100_000n > 15_000n fee cap) MUST prompt even if `join` is in allowedMethods
    await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-allow-2',
        method: 'wallet_requestSessionAllowance',
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 20_000n,
        maxTotalAtoms: 100_000n,
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [chessArtifact.policy.root],
        allowedMethods: ['join', 'move'],
        expiresAt: clock + 3_600_000,
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        allowanceStore,
        approveAllowance: async () => ({ approved: true }),
        now: () => clock,
      },
    );
    let joinPrompted = false;
    const joinResp = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'chess-join-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'contractCall',
          artifact: chessArtifact,
          method: 'join',
          args: { sig: null },
          contractInputs: [
            {
              prevTxid: '85'.repeat(32),
              prevIndex: 0,
              coin: { value: stake, branches: [chessArtifact.policy.root], paths: [[0]] },
            },
          ],
          outputs: [
            { value: stake * 2n, branches: [chessArtifact.policy.root], paths: [[0]], stateRoot: stateRootHex },
          ],
          maxFeeAtoms: 20_000n,
        },
      },
      { verifiedOrigin: CHESS_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          joinPrompted = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(joinPrompted, true, 'SEC-03: co-funded join staking 100k must exceed 15k fee-only allowance and prompt');
    assert.equal(joinResp.error?.code, 'user_rejected');
  });
});
