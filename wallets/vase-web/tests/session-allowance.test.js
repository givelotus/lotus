import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_REGTEST_CAIP2,
  formatLotusTokenCaip19,
} from '@givelotus/browser-connect';
import {
  canAttemptSilentFulfill,
  validateBrowserConnectRequest,
} from '../extension/background.js';
import { VAULT_SESSION_STORAGE_KEY } from '../src/extension-vault-session.js';
import {
  SESSION_ALLOWANCE_STORAGE_KEY,
  createSessionAllowanceStore,
} from '../src/session-allowance.js';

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

test('User-editable session allowance caps enforce lowered limits in storage and dApp response', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, allowanceMod }) => {
    const { handleFulfillIntentRequest, handleSessionAllowanceRequest } = intentMod;
    const {
      createSessionAllowanceStore,
      formatAtomsToXpiInput,
      parseXpiInputToAtoms,
      resolveSessionAllowanceCaps,
    } = allowanceMod;

    // Formatting and strict XPI input parsing helpers
    assert.equal(formatAtomsToXpiInput(10_000_000n), '10');
    assert.equal(formatAtomsToXpiInput(250_000n), '0.25');
    assert.equal(formatAtomsToXpiInput(1n), '0.000001');
    assert.deepEqual(parseXpiInputToAtoms('10'), { ok: true, atoms: 10_000_000n });
    assert.deepEqual(parseXpiInputToAtoms('0.25'), { ok: true, atoms: 250_000n });
    assert.deepEqual(parseXpiInputToAtoms('.5'), { ok: true, atoms: 500_000n });
    assert.deepEqual(parseXpiInputToAtoms(' 1.000001 '), { ok: true, atoms: 1_000_001n });
    for (const bad of ['', '   ', '0', '0.000000', '-1', '-0.5', '1.1234567', '1e5', 'abc', '1,000']) {
      assert.equal(parseXpiInputToAtoms(bad).ok, false, `Expected parseXpiInputToAtoms(${JSON.stringify(bad)}) to fail`);
    }

    let clock = 1_700_000_000_000;
    const storage = makeMemoryStorage();
    let extSessionBucket = {};
    const extensionSessionStorage = {
      async get(key) { return { [key]: extSessionBucket[key] }; },
      async set(obj) { extSessionBucket = { ...extSessionBucket, ...obj }; },
    };
    const allowanceStore = createSessionAllowanceStore({
      storage,
      extensionSessionStorage,
      now: () => clock,
    });

    const ctx = await createFundedTestWallet(
      { walletMod, networkMod },
      { nativeCoins: [50_000_000n, 50_000_000n, 50_000_000n] },
    );

    // Site requests 5 XPI per tx / 20 XPI total, user lowers to 0.2 XPI per tx / 0.3 XPI total
    const grantResp = await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'allow-lowered-1',
        method: 'wallet_requestSessionAllowance',
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 5_000_000n,
        maxTotalAtoms: 20_000_000n,
        allowedKinds: ['payment'],
        expiresAt: clock + 3_600_000,
        label: 'Arcade Session',
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        allowanceStore,
        approveAllowance: async () => ({
          approved: true,
          sessionAllowance: {
            maxPerTxAtoms: 200_000n,
            maxTotalAtoms: 300_000n,
          },
        }),
        now: () => clock,
      },
    );

    // 1. Returned dApp response reflects the user's lowered caps
    assert.equal(grantResp.error, undefined);
    assert.equal(grantResp.result.active, true);
    assert.equal(grantResp.result.grant.maxPerTxAtoms, 200_000n);
    assert.equal(grantResp.result.grant.maxTotalAtoms, 300_000n);
    assert.equal(grantResp.result.remainingAtoms, 300_000n);

    // 2. Stored allowance in extension storage.session AND sessionStorage reflects the lowered caps
    const persistedExt = extSessionBucket['vase.sessionAllowances.v1']?.[GAME_ORIGIN];
    assert.equal(persistedExt?.maxPerTxAtoms, '200000');
    assert.equal(persistedExt?.maxTotalAtoms, '300000');
    const reloaded = createSessionAllowanceStore({ storage, now: () => clock });
    const reloadedStatus = reloaded.getAllowanceForOrigin(GAME_ORIGIN);
    assert.equal(reloadedStatus?.grant.maxPerTxAtoms, 200_000n);
    assert.equal(reloadedStatus?.grant.maxTotalAtoms, 300_000n);

    // 3. Spend above user's lowered per-tx cap (0.25 XPI) MUST prompt even though site requested 5 XPI
    let promptedForPerTx = false;
    const blockedPerTx = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'pay-over-user-pertx',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 250_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          promptedForPerTx = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(promptedForPerTx, true, 'Spend above user-lowered per-tx cap must require interactive approval');
    assert.equal(blockedPerTx.error?.code, 'user_rejected');

    // 4. Spend within user's lowered caps (0.15 XPI) auto-approves silently
    let interactiveCalls = 0;
    const silentFirst = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'pay-within-user-cap-1',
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
    assert.ok(silentFirst.result?.txid);
    assert.equal(interactiveCalls, 0);

    // 5. Second spend of 0.16 XPI is under per-tx cap (0.2 XPI) but exceeds user's 0.3 XPI total cap -> MUST prompt
    let promptedForTotal = false;
    const blockedTotal = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'pay-over-user-total',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 160_000n,
        },
      },
      { verifiedOrigin: GAME_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        getWallet: async () => ctx.wallet,
        allowanceStore,
        approve: async () => {
          promptedForTotal = true;
          return { approved: false };
        },
        now: () => clock,
      },
    );
    assert.equal(promptedForTotal, true, 'Spend exceeding user-lowered total cap must require interactive approval');
    assert.equal(blockedTotal.error?.code, 'user_rejected');

    // 6. Raising caps above site's requested limit is allowed (user controls their own wallet budget)
    const requested = { maxPerTxAtoms: 500_000n, maxTotalAtoms: 2_000_000n };
    const raisedTotal = resolveSessionAllowanceCaps(requested, {
      maxPerTxAtoms: 500_000n,
      maxTotalAtoms: 100_000_000n,
    });
    assert.equal(raisedTotal.valid, true);
    assert.equal(raisedTotal.maxPerTxAtoms, 500_000n);
    assert.equal(raisedTotal.maxTotalAtoms, 100_000_000n);
    assert.equal(raisedTotal.exceedsRequested, true);

    const raisedBoth = resolveSessionAllowanceCaps(requested, {
      maxPerTxAtoms: 5_000_000n,
      maxTotalAtoms: 50_000_000n,
    });
    assert.equal(raisedBoth.valid, true);
    assert.equal(raisedBoth.maxPerTxAtoms, 5_000_000n);
    assert.equal(raisedBoth.maxTotalAtoms, 50_000_000n);
    assert.equal(raisedBoth.exceedsRequested, true);

    const raisedStore = createSessionAllowanceStore({ storage: makeMemoryStorage(), now: () => clock });
    const raisedResp = await handleSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'raised-budget-1',
        method: 'wallet_requestSessionAllowance',
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: requested.maxPerTxAtoms,
        maxTotalAtoms: requested.maxTotalAtoms,
        allowedKinds: ['payment'],
        expiresAt: clock + 3_600_000,
      },
      { verifiedOrigin: OTHER_ORIGIN },
      {
        expectedCaip2: LOTUS_REGTEST_CAIP2,
        allowanceStore: raisedStore,
        approveAllowance: async () => ({
          approved: true,
          sessionAllowance: { maxPerTxAtoms: 5_000_000n, maxTotalAtoms: 50_000_000n },
        }),
        now: () => clock,
      },
    );
    assert.equal(raisedResp.error, undefined, 'Raising session caps above requested must succeed');
    assert.equal(raisedStore.getAllowanceForOrigin(OTHER_ORIGIN)?.grant?.maxPerTxAtoms, 5_000_000n);
    assert.equal(raisedStore.getAllowanceForOrigin(OTHER_ORIGIN)?.grant?.maxTotalAtoms, 50_000_000n);

    // 7. Fail-closed rejection of invalid cap overrides
    const invalidCases = [
      { name: 'zero per-tx', override: { maxPerTxAtoms: 0n, maxTotalAtoms: 1_000_000n } },
      { name: 'negative per-tx', override: { maxPerTxAtoms: -1n, maxTotalAtoms: 1_000_000n } },
      { name: 'zero total', override: { maxPerTxAtoms: 100_000n, maxTotalAtoms: 0n } },
      { name: 'negative total', override: { maxPerTxAtoms: 100_000n, maxTotalAtoms: -10n } },
      { name: 'per-tx > total', override: { maxPerTxAtoms: 400_000n, maxTotalAtoms: 300_000n } },
      { name: 'non-bigint per-tx', override: { maxPerTxAtoms: 100_000, maxTotalAtoms: 1_000_000n } },
      { name: 'non-bigint total', override: { maxPerTxAtoms: 100_000n, maxTotalAtoms: '1000000' } },
      { name: 'only lowered total below requested per-tx', override: { maxTotalAtoms: 250_000n } },
    ];

    for (const tc of invalidCases) {
      const check = resolveSessionAllowanceCaps(requested, tc.override);
      assert.equal(check.valid, false, `resolveSessionAllowanceCaps should reject ${tc.name}`);

      const freshStore = createSessionAllowanceStore({ storage: makeMemoryStorage(), now: () => clock });
      const resp = await handleSessionAllowanceRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: `invalid-${tc.name.replace(/[^a-z0-9]/gi, '-')}`,
          method: 'wallet_requestSessionAllowance',
          caip2: LOTUS_REGTEST_CAIP2,
          maxPerTxAtoms: requested.maxPerTxAtoms,
          maxTotalAtoms: requested.maxTotalAtoms,
          allowedKinds: ['payment'],
          expiresAt: clock + 3_600_000,
        },
        { verifiedOrigin: OTHER_ORIGIN },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          allowanceStore: freshStore,
          approveAllowance: async () => ({
            approved: true,
            sessionAllowance: tc.override,
          }),
          now: () => clock,
        },
      );
      assert.equal(resp.error?.code, 'invalid_request', `handleSessionAllowanceRequest must reject ${tc.name}`);
      assert.equal(freshStore.getAllowanceForOrigin(OTHER_ORIGIN), null, `No allowance should be stored for ${tc.name}`);
    }
  });
});

test('startExtensionApprovalSession silentOnly mode executes matching allowance headlessly and signals requiresInteractive on cap/method/lock failure', async () => {
  await withViteModules(async ({ walletMod, networkMod, allowanceMod }) => {
    const server = await createServer({
      configFile: 'vite.live.config.js',
      server: { middlewareMode: true, watch: null, hmr: false },
      appType: 'custom',
    });
    try {
      const { startExtensionApprovalSession } = await server.ssrLoadModule('/src/connect-session.js');
      const { serializeRuntimePayload, deserializeRuntimePayload } = await server.ssrLoadModule('/extension/runtime-adapter.js');
      const { createSessionAllowanceStore } = allowanceMod;

      let clock = 1_700_000_000_000;
      const allowanceStore = createSessionAllowanceStore({
        storage: makeMemoryStorage(),
        now: () => clock,
      });
      allowanceStore.grantAllowance(
        GAME_ORIGIN,
        {
          caip2: LOTUS_REGTEST_CAIP2,
          maxPerTxAtoms: 200_000n,
          maxTotalAtoms: 300_000n,
          allowedKinds: ['payment'],
          expiresAt: clock + 3_600_000,
        },
        clock,
      );

      const ctx = await createFundedTestWallet(
        { walletMod, networkMod },
        { nativeCoins: [50_000_000n, 50_000_000n] },
      );

      let unlocked = true;
      const msgListeners = [];
      const posted = [];
      let connectedPortName = '';
      const mockApi = {
        runtime: {
          connect({ name }) {
            connectedPortName = name;
            return {
              onMessage: { addListener: (fn) => msgListeners.push(fn) },
              onDisconnect: { addListener: () => {} },
              postMessage: (m) => posted.push(deserializeRuntimePayload(m)),
              disconnect: () => {},
            };
          },
        },
      };

      const session = startExtensionApprovalSession({
        api: mockApi,
        portName: 'vase-silent',
        silentOnly: true,
        getOptions: () => ({
          keys: { isUnlocked: async () => unlocked },
          assertLive: () => {},
          fulfillIntent: {
            expectedCaip2: LOTUS_REGTEST_CAIP2,
            getWallet: async () => ctx.wallet,
            allowanceStore,
            approve: async () => {
              throw new Error('interactive approve must never be called in silentOnly mode');
            },
            now: () => clock,
          },
        }),
      });

      assert.equal(connectedPortName, 'vase-silent');

      // 1. In-budget payment executes headlessly and posts approved: true
      await msgListeners[0](
        serializeRuntimePayload({
          type: 'pending-requests',
          requests: [
            {
              id: 'silent-ok-1',
              origin: GAME_ORIGIN,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: 'silent-ok-1',
                method: 'wallet_fulfillIntent',
                caip2: LOTUS_REGTEST_CAIP2,
                broadcast: false,
                intent: {
                  kind: 'payment',
                  recipient: ctx.recipientAddress,
                  amountAtoms: 120_000n,
                },
              },
              createdAt: clock,
            },
          ],
        }),
      );
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(posted[0]?.id, 'silent-ok-1');
      assert.equal(posted[0]?.approved, true);
      assert.ok(posted[0]?.result?.txid);

      // 2. Over-cap payment signals requiresInteractive: true (fail-closed fallback)
      await msgListeners[0](
        serializeRuntimePayload({
          type: 'pending-requests',
          requests: [
            {
              id: 'silent-overcap-1',
              origin: GAME_ORIGIN,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: 'silent-overcap-1',
                method: 'wallet_fulfillIntent',
                caip2: LOTUS_REGTEST_CAIP2,
                broadcast: false,
                intent: {
                  kind: 'payment',
                  recipient: ctx.recipientAddress,
                  amountAtoms: 250_000n,
                },
              },
              createdAt: clock,
            },
          ],
        }),
      );
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(posted[1]?.id, 'silent-overcap-1');
      assert.equal(posted[1]?.approved, false);
      assert.equal(posted[1]?.requiresInteractive, true);

      // 3. Locked vault signals requiresInteractive: true immediately
      unlocked = false;
      await msgListeners[0](
        serializeRuntimePayload({
          type: 'pending-requests',
          requests: [
            {
              id: 'silent-locked-1',
              origin: GAME_ORIGIN,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: 'silent-locked-1',
                method: 'wallet_fulfillIntent',
                caip2: LOTUS_REGTEST_CAIP2,
                broadcast: false,
                intent: {
                  kind: 'payment',
                  recipient: ctx.recipientAddress,
                  amountAtoms: 50_000n,
                },
              },
              createdAt: clock,
            },
          ],
        }),
      );
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(posted[2]?.id, 'silent-locked-1');
      assert.equal(posted[2]?.approved, false);
      assert.equal(posted[2]?.requiresInteractive, true);

      session.close();
    } finally {
      await server.close();
    }
  });
});

test('MV3 offscreen handoff: silentOnly works when chrome.storage is undefined, returns sessionSync, and zeros seed buffer', async () => {
  await withViteModules(async ({ walletMod, networkMod, allowanceMod }) => {
    const server = await createServer({
      configFile: 'vite.live.config.js',
      server: { middlewareMode: true, watch: null, hmr: false },
      appType: 'custom',
    });
    try {
      const { startExtensionApprovalSession } = await server.ssrLoadModule('/src/connect-session.js');
      const { hydrateExtensionVaultSessionPayload } = await server.ssrLoadModule('/src/extension-vault-session.js');
      const { serializeRuntimePayload, deserializeRuntimePayload } = await server.ssrLoadModule('/extension/runtime-adapter.js');
      const { createSessionAllowanceStore } = allowanceMod;

      let clock = 1_700_000_000_000;
      const CHECKPOINT = 'aa'.repeat(32);
      const SEED_HEX = '42'.repeat(32);

      // Simulate MV3 offscreen document: NO chrome.storage and NO sessionStorage!
      const allowanceStore = createSessionAllowanceStore({
        storage: null,
        extensionSessionStorage: null,
        now: () => clock,
      });
      assert.equal(allowanceStore.getAllowanceForOrigin(GAME_ORIGIN), null);

      const ctx = await createFundedTestWallet(
        { walletMod, networkMod },
        { nativeCoins: [50_000_000n, 50_000_000n] },
      );

      let activeSilentSeed = null;
      const allocatedSeeds = [];
      const msgListeners = [];
      const posted = [];
      const mockOffscreenApi = {
        storage: undefined, // Explicitly undefined, matching Chrome MV3 offscreen docs
        runtime: {
          connect({ name }) {
            assert.equal(name, 'vase-silent');
            return {
              onMessage: { addListener: (fn) => msgListeners.push(fn) },
              onDisconnect: { addListener: () => {} },
              postMessage: (m) => posted.push(deserializeRuntimePayload(m)),
              disconnect: () => {},
            };
          },
        },
      };

      const session = startExtensionApprovalSession({
        api: mockOffscreenApi,
        portName: 'vase-silent',
        silentOnly: true,
        onSilentSession(silentSession) {
          const hydrated = hydrateExtensionVaultSessionPayload(silentSession?.vaultSession, {
            checkpoint: CHECKPOINT,
            walletId: 'wallet-1',
            ttlMs: 15 * 60 * 1000,
            now: () => clock,
          });
          if (!hydrated) return null;
          activeSilentSeed = hydrated.seed;
          allocatedSeeds.push(hydrated.seed);
          return { expiresAt: hydrated.expiresAt };
        },
        onSilentRequestComplete() {
          if (activeSilentSeed) {
            activeSilentSeed.fill(0);
            activeSilentSeed = null;
          }
        },
        getOptions: () => ({
          keys: { isUnlocked: async () => Boolean(activeSilentSeed) },
          assertLive: () => {
            if (!activeSilentSeed) throw new Error('wallet_locked');
          },
          fulfillIntent: {
            expectedCaip2: LOTUS_REGTEST_CAIP2,
            getWallet: async () => (activeSilentSeed ? ctx.wallet : null),
            allowanceStore,
            approve: async () => {
              throw new Error('interactive approve must never be called in silentOnly mode');
            },
            now: () => clock,
          },
        }),
      });

      // 1. Valid silentSession payload from background.js succeeds with chrome.storage === undefined
      await msgListeners[0](
        serializeRuntimePayload({
          type: 'pending-requests',
          requests: [
            {
              id: 'offscreen-ok-1',
              origin: GAME_ORIGIN,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: 'offscreen-ok-1',
                method: 'wallet_fulfillIntent',
                caip2: LOTUS_REGTEST_CAIP2,
                broadcast: false,
                intent: {
                  kind: 'payment',
                  recipient: ctx.recipientAddress,
                  amountAtoms: 100_000n,
                },
              },
              createdAt: clock,
            },
          ],
          silentSession: {
            vaultSession: {
              version: 1,
              seedHex: SEED_HEX,
              checkpoint: CHECKPOINT,
              walletId: 'wallet-1',
              unlockedAt: clock - 10_000,
              expiresAt: clock + 600_000,
            },
            sessionAllowances: {
              [GAME_ORIGIN]: {
                origin: GAME_ORIGIN,
                caip2: LOTUS_REGTEST_CAIP2,
                maxPerTxAtoms: '200000',
                maxTotalAtoms: '500000',
                spentTotalAtoms: '0',
                txCount: 0,
                allowedKinds: ['payment'],
                grantedAt: clock - 5_000,
                expiresAt: clock + 3_600_000,
              },
            },
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(posted[0]?.id, 'offscreen-ok-1');
      assert.equal(posted[0]?.approved, true);
      assert.ok(posted[0]?.result?.txid);
      assert.equal(posted[0]?.sessionSync?.vaultSessionExpiresAt, clock + 15 * 60 * 1000);
      const syncedAllowance = posted[0]?.sessionSync?.sessionAllowances?.[GAME_ORIGIN];
      assert.ok(syncedAllowance, 'sessionSync must include updated sessionAllowances');
      assert.equal(syncedAllowance.txCount, 1);
      assert.ok(BigInt(syncedAllowance.spentTotalAtoms) > 100_000n, 'spentTotalAtoms must include amount + fee');
      assert.equal(activeSilentSeed, null, 'activeSilentSeed must be cleared after request');
      assert.equal(allocatedSeeds.length, 1);
      assert.equal(
        allocatedSeeds[0].every((b) => b === 0),
        true,
        'hydrated seed buffer must be zeroed on completion',
      );

      // 2. Expired vaultSession fails closed with requiresInteractive: true
      await msgListeners[0](
        serializeRuntimePayload({
          type: 'pending-requests',
          requests: [
            {
              id: 'offscreen-expired-1',
              origin: GAME_ORIGIN,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: 'offscreen-expired-1',
                method: 'wallet_fulfillIntent',
                caip2: LOTUS_REGTEST_CAIP2,
                broadcast: false,
                intent: {
                  kind: 'payment',
                  recipient: ctx.recipientAddress,
                  amountAtoms: 50_000n,
                },
              },
              createdAt: clock,
            },
          ],
          silentSession: {
            vaultSession: {
              version: 1,
              seedHex: SEED_HEX,
              checkpoint: CHECKPOINT,
              walletId: 'wallet-1',
              unlockedAt: clock - 20_000,
              expiresAt: clock - 1,
            },
            sessionAllowances: {
              [GAME_ORIGIN]: syncedAllowance,
            },
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(posted[1]?.id, 'offscreen-expired-1');
      assert.equal(posted[1]?.approved, false);
      assert.equal(posted[1]?.requiresInteractive, true);
      assert.equal(activeSilentSeed, null);

      // 3. Mismatched checkpoint fails closed with requiresInteractive: true
      await msgListeners[0](
        serializeRuntimePayload({
          type: 'pending-requests',
          requests: [
            {
              id: 'offscreen-bad-checkpoint-1',
              origin: GAME_ORIGIN,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id: 'offscreen-bad-checkpoint-1',
                method: 'wallet_fulfillIntent',
                caip2: LOTUS_REGTEST_CAIP2,
                broadcast: false,
                intent: {
                  kind: 'payment',
                  recipient: ctx.recipientAddress,
                  amountAtoms: 50_000n,
                },
              },
              createdAt: clock,
            },
          ],
          silentSession: {
            vaultSession: {
              version: 1,
              seedHex: SEED_HEX,
              checkpoint: 'ff'.repeat(32),
              walletId: 'wallet-1',
              unlockedAt: clock - 10_000,
              expiresAt: clock + 600_000,
            },
            sessionAllowances: {
              [GAME_ORIGIN]: syncedAllowance,
            },
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(posted[2]?.id, 'offscreen-bad-checkpoint-1');
      assert.equal(posted[2]?.approved, false);
      assert.equal(posted[2]?.requiresInteractive, true);
      assert.equal(activeSilentSeed, null);

      session.close();
    } finally {
      await server.close();
    }
  });
});

test('Compound opt-in sessionAllowance on wallet_fulfillIntent: atomic grant after broadcast, uncheck, cap edit, failure fail-closed, silent block, and unscoped rejection', async () => {
  await withViteModules(async ({ walletMod, networkMod, intentMod, allowanceMod }) => {
    const { handleFulfillIntentRequest } = intentMod;
    const { createSessionAllowanceStore } = allowanceMod;
    const { createSSRApp } = await import('vue');
    const { renderToString } = await import('vue/server-renderer');
    const server = await createServer({
      configFile: 'vite.live.config.js',
      server: { middlewareMode: true, watch: null, hmr: false },
      appType: 'custom',
    });

    try {
      const { default: CheckoutApproval } = await server.ssrLoadModule('/src/CheckoutApproval.vue');
      const ctx = await createFundedTestWallet(
        { walletMod, networkMod },
        { nativeCoins: [10_000_000n, 10_000_000n, 10_000_000n, 10_000_000n] },
      );
      const clock = 1_700_000_000_000;
      const CHESS_ORIGIN = 'https://chess.lotus.net';
      const BRANCH_ROOT = 'ab'.repeat(32);

      // 1. Rejects unscoped contractCall sessionAllowance (missing allowedMethods or allowedBranchRoots)
      assert.throws(
        () =>
          validateBrowserConnectRequest(
            {
              protocol: BROWSER_CONNECT_PROTOCOL,
              id: 'cmp-unscoped-methods',
              method: 'wallet_fulfillIntent',
              caip2: LOTUS_REGTEST_CAIP2,
              intent: {
                kind: 'payment',
                recipient: ctx.recipientAddress,
                amountAtoms: 50_000n,
              },
              sessionAllowance: {
                maxPerTxAtoms: 15_000n,
                maxTotalAtoms: 250_000n,
                allowedKinds: ['contractCall'],
                allowedBranchRoots: [BRANCH_ROOT],
              },
            },
            clock,
          ),
        /allowedMethods/i,
      );
      assert.throws(
        () =>
          validateBrowserConnectRequest(
            {
              protocol: BROWSER_CONNECT_PROTOCOL,
              id: 'cmp-unscoped-roots',
              method: 'wallet_fulfillIntent',
              caip2: LOTUS_REGTEST_CAIP2,
              intent: {
                kind: 'payment',
                recipient: ctx.recipientAddress,
                amountAtoms: 50_000n,
              },
              sessionAllowance: {
                maxPerTxAtoms: 15_000n,
                maxTotalAtoms: 250_000n,
                allowedKinds: ['contractCall'],
                allowedMethods: ['move'],
              },
            },
            clock,
          ),
        /allowedBranchRoots/i,
      );

      // 2. canAttemptSilentFulfill MUST return false whenever request.sessionAllowance is present
      const validCompoundReq = {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cmp-silent-check',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'payment',
          recipient: ctx.recipientAddress,
          amountAtoms: 10_000n,
        },
        sessionAllowance: {
          caip2: LOTUS_REGTEST_CAIP2,
          maxPerTxAtoms: 15_000n,
          maxTotalAtoms: 250_000n,
          allowedKinds: ['contractCall'],
          allowedBranchRoots: [BRANCH_ROOT],
          allowedMethods: ['move', 'castle'],
          expiresAt: clock + 3_600_000,
          label: 'Lotus Chess Match',
        },
      };
      const sessionDataWithActiveAllowance = {
        [VAULT_SESSION_STORAGE_KEY]: {
          version: 1,
          seedHex: '22'.repeat(32),
          checkpoint: 'cc'.repeat(32),
          walletId: 'wallet-1',
          expiresAt: clock + 600_000,
        },
        [SESSION_ALLOWANCE_STORAGE_KEY]: {
          [CHESS_ORIGIN]: {
            origin: CHESS_ORIGIN,
            caip2: LOTUS_REGTEST_CAIP2,
            maxPerTxAtoms: '100000',
            maxTotalAtoms: '1000000',
            spentTotalAtoms: '0',
            txCount: 0,
            allowedKinds: ['payment'],
            grantedAt: clock - 1000,
            expiresAt: clock + 3_600_000,
          },
        },
      };
      // Without sessionAllowance, silent fulfill is eligible:
      const { sessionAllowance: _omit, ...plainReq } = validCompoundReq;
      assert.equal(
        canAttemptSilentFulfill(plainReq, CHESS_ORIGIN, sessionDataWithActiveAllowance, clock),
        true,
      );
      // With sessionAllowance, silent fulfill MUST be blocked:
      assert.equal(
        canAttemptSilentFulfill(validCompoundReq, CHESS_ORIGIN, sessionDataWithActiveAllowance, clock),
        false,
        'canAttemptSilentFulfill must return false when request.sessionAllowance is present',
      );

      // 3. Valid compound wallet_fulfillIntent grants allowance ONLY AFTER tx broadcast succeeds
      const store1 = createSessionAllowanceStore({ storage: makeMemoryStorage(), now: () => clock });
      let allowancePresentDuringSend = false;
      let capturedApprovalPayload = null;
      const wrappedWallet = {
        ...ctx.wallet,
        planSend: (...args) => ctx.wallet.planSend(...args),
        sendNative: async (...args) => {
          allowancePresentDuringSend = Boolean(store1.getAllowanceForOrigin(CHESS_ORIGIN, clock));
          return ctx.wallet.sendNative(...args);
        },
      };
      const respGrant = await handleFulfillIntentRequest(
        validCompoundReq,
        { verifiedOrigin: CHESS_ORIGIN },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => wrappedWallet,
          allowanceStore: store1,
          approve: async (payload) => {
            capturedApprovalPayload = payload;
            return { approved: true, grantSessionAllowance: true };
          },
          now: () => clock,
        },
      );
      assert.ok(respGrant.result?.txid, `Expected txid, got ${JSON.stringify(respGrant.error)}`);
      assert.equal(
        allowancePresentDuringSend,
        false,
        'Allowance must NOT be granted before transaction execution succeeds',
      );
      assert.equal(respGrant.result.sessionAllowance?.active, true);
      assert.equal(respGrant.result.sessionAllowance?.origin, CHESS_ORIGIN);
      assert.equal(respGrant.result.sessionAllowance?.grant?.maxPerTxAtoms, 15_000n);
      assert.equal(respGrant.result.sessionAllowance?.grant?.maxTotalAtoms, 250_000n);
      assert.deepEqual(respGrant.result.sessionAllowance?.grant?.allowedMethods, ['move', 'castle']);
      assert.deepEqual(respGrant.result.sessionAllowance?.grant?.allowedBranchRoots, [BRANCH_ROOT]);
      assert.ok(capturedApprovalPayload?.sessionAllowancePreview);
      assert.equal(store1.getAllowanceForOrigin(CHESS_ORIGIN, clock)?.active, true);

      // 4. User unchecks opt-in checkbox (grantSessionAllowance: false) -> tx succeeds, NO allowance granted, omitted from result
      const store2 = createSessionAllowanceStore({ storage: makeMemoryStorage(), now: () => clock });
      const respUnchecked = await handleFulfillIntentRequest(
        { ...validCompoundReq, id: 'cmp-unchecked' },
        { verifiedOrigin: CHESS_ORIGIN },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          allowanceStore: store2,
          approve: async () => ({ approved: true, grantSessionAllowance: false }),
          now: () => clock,
        },
      );
      assert.ok(respUnchecked.result?.txid);
      assert.equal(respUnchecked.result.sessionAllowance, undefined);
      assert.equal(store2.getAllowanceForOrigin(CHESS_ORIGIN, clock), null);

      // 5. User lowers maxPerTxAtoms / maxTotalAtoms -> granted allowance uses lowered caps
      const store3 = createSessionAllowanceStore({ storage: makeMemoryStorage(), now: () => clock });
      const respLowered = await handleFulfillIntentRequest(
        { ...validCompoundReq, id: 'cmp-lowered' },
        { verifiedOrigin: CHESS_ORIGIN },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => ctx.wallet,
          allowanceStore: store3,
          approve: async () => ({
            approved: true,
            grantSessionAllowance: true,
            editedSessionAllowance: {
              maxPerTxAtoms: 5_000n,
              maxTotalAtoms: 50_000n,
            },
          }),
          now: () => clock,
        },
      );
      assert.ok(respLowered.result?.txid);
      assert.equal(respLowered.result.sessionAllowance?.grant?.maxPerTxAtoms, 5_000n);
      assert.equal(respLowered.result.sessionAllowance?.grant?.maxTotalAtoms, 50_000n);
      assert.equal(respLowered.result.sessionAllowance?.remainingAtoms, 50_000n);
      assert.equal(store3.getAllowanceForOrigin(CHESS_ORIGIN, clock)?.grant?.maxTotalAtoms, 50_000n);

      // 6. Tx broadcast fails -> NO allowance granted (atomic fail-closed)
      const store4 = createSessionAllowanceStore({ storage: makeMemoryStorage(), now: () => clock });
      const failingWallet = {
        ...ctx.wallet,
        planSend: (...args) => ctx.wallet.planSend(...args),
        sendNative: async () => {
          throw new Error('Simulated broadcast failure');
        },
      };
      const respFailedTx = await handleFulfillIntentRequest(
        { ...validCompoundReq, id: 'cmp-tx-fail' },
        { verifiedOrigin: CHESS_ORIGIN },
        {
          expectedCaip2: LOTUS_REGTEST_CAIP2,
          getWallet: async () => failingWallet,
          allowanceStore: store4,
          approve: async () => ({ approved: true, grantSessionAllowance: true }),
          now: () => clock,
        },
      );
      assert.ok(respFailedTx.error, 'Expected error response on broadcast failure');
      assert.equal(
        store4.getAllowanceForOrigin(CHESS_ORIGIN, clock),
        null,
        'Allowance must NOT be granted when transaction broadcast fails',
      );

      // 7. CheckoutApproval.vue renders compound opt-in checkbox, methods, contract root, and editable caps
      const html = await renderToString(
        createSSRApp(CheckoutApproval, {
          kind: 'payment',
          origin: CHESS_ORIGIN,
          recipient: ctx.recipientAddress,
          amountAtoms: 10_000n,
          feeAtoms: 500n,
          sessionAllowance: capturedApprovalPayload.sessionAllowancePreview,
        }),
      );
      assert.match(html, /data-testid="compound-session-allowance"/);
      assert.match(html, /<input[^>]*checked[^>]*data-testid="compound-allowance-checkbox"/);
      assert.match(html, /Also enable zero-popup calls · Lotus Chess Match/);
      assert.match(html, /move, castle/);
      assert.match(html, /data-testid="compound-per-tx-cap-input"/);
      assert.match(html, /data-testid="compound-total-cap-input"/);
    } finally {
      await server.close();
    }
  });
});

test('multi-allowance per origin: simultaneous rooms coexist independently without overwriting each other', () => {
    const clock = 1_750_000_000_000;
    const PARLOR_ORIGIN = 'https://games.lotus.net';
    const ROOT_CHESS = 'aa'.repeat(32);
    const ROOT_GO = 'bb'.repeat(32);
    const ROOT_DICE = 'cc'.repeat(32);

    const store = createSessionAllowanceStore({ storage: null, extensionSessionStorage: null, now: () => clock });

    const chessGrant = store.grantAllowance(
      PARLOR_ORIGIN,
      {
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 100_000n,
        maxTotalAtoms: 500_000n,
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [ROOT_CHESS],
        allowedMethods: ['move'],
        expiresAt: clock + 3_600_000,
        label: 'Lotus Chess #1',
      },
      clock,
    );
    const goGrant = store.grantAllowance(
      PARLOR_ORIGIN,
      {
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: 200_000n,
        maxTotalAtoms: 1_000_000n,
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [ROOT_GO],
        allowedMethods: ['play_stone'],
        expiresAt: clock + 3_600_000,
        label: 'Lotus Go #2',
      },
      clock + 1000,
    );

    assert.notEqual(chessGrant.scopeKey, goGrant.scopeKey);
    assert.equal(store.listActiveAllowances(clock + 1000).length, 2, 'Both rooms coexist on same origin');

    // Spend on Chess #1 succeeds and does NOT consume Go #2 budget
    const chessSpend = store.checkAndConsumeAllowance({
      origin: PARLOR_ORIGIN,
      caip2: LOTUS_REGTEST_CAIP2,
      kind: 'contractCall',
      netOutflowAtoms: 50_000n,
      maxFeeAtoms: 5_000n,
      branchRoots: [ROOT_CHESS],
      methodName: 'move',
      walletChecksPassed: true,
      currentNow: clock + 2000,
    });
    assert.equal(chessSpend.allowed, true);
    assert.equal(chessSpend.status.spentTotalAtoms, 55_000n);

    // Spend on Go #2 succeeds independently
    const goSpend = store.checkAndConsumeAllowance({
      origin: PARLOR_ORIGIN,
      caip2: LOTUS_REGTEST_CAIP2,
      kind: 'contractCall',
      netOutflowAtoms: 100_000n,
      maxFeeAtoms: 5_000n,
      branchRoots: [ROOT_GO],
      methodName: 'play_stone',
      walletChecksPassed: true,
      currentNow: clock + 3000,
    });
    assert.equal(goSpend.allowed, true);
    assert.equal(goSpend.status.spentTotalAtoms, 105_000n);

    // Unapproved third contract (Dice) on same origin is still rejected
    const diceAttempt = store.checkAndConsumeAllowance({
      origin: PARLOR_ORIGIN,
      caip2: LOTUS_REGTEST_CAIP2,
      kind: 'contractCall',
      netOutflowAtoms: 10_000n,
      maxFeeAtoms: 1_000n,
      branchRoots: [ROOT_DICE],
      methodName: 'place_bet',
      walletChecksPassed: true,
      currentNow: clock + 4000,
    });
    assert.equal(diceAttempt.allowed, false);

    // Refund on Chess #1 only refunds Chess #1
    chessSpend.refund();
    assert.equal(
      store.getAllowanceForOrigin(PARLOR_ORIGIN, clock + 4000, { branchRoot: ROOT_CHESS }).spentTotalAtoms,
      0n,
    );
    assert.equal(
      store.getAllowanceForOrigin(PARLOR_ORIGIN, clock + 4000, { branchRoot: ROOT_GO }).spentTotalAtoms,
      105_000n,
    );

    // Background pre-check (canAttemptSilentFulfill) matches both Chess #1 and Go #2 from serialized map
    const serialized = store.exportSerializedMap(clock + 4000);
    const sessionData = {
      [VAULT_SESSION_STORAGE_KEY]: {
        version: 1,
        seedHex: '11'.repeat(32),
        checkpoint: 'cp-1',
        expiresAt: clock + 3_600_000,
      },
      [SESSION_ALLOWANCE_STORAGE_KEY]: serialized,
    };
    assert.equal(
      canAttemptSilentFulfill(
        {
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          intent: {
            kind: 'contractCall',
            method: 'move',
            artifact: { policy: { root: ROOT_CHESS } },
            maxFeeAtoms: '5000',
          },
        },
        PARLOR_ORIGIN,
        sessionData,
        clock + 4000,
      ),
      true,
      'Background silent pre-check must match Chess #1',
    );
    assert.equal(
      canAttemptSilentFulfill(
        {
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          intent: {
            kind: 'contractCall',
            method: 'play_stone',
            artifact: { policy: { root: ROOT_GO } },
            maxFeeAtoms: '5000',
          },
        },
        PARLOR_ORIGIN,
        sessionData,
        clock + 4000,
      ),
      true,
      'Background silent pre-check must match Go #2',
    );
    assert.equal(
      canAttemptSilentFulfill(
        {
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_REGTEST_CAIP2,
          intent: {
            kind: 'contractCall',
            method: 'place_bet',
            artifact: { policy: { root: ROOT_DICE } },
            maxFeeAtoms: '5000',
          },
        },
        PARLOR_ORIGIN,
        sessionData,
        clock + 4000,
      ),
      false,
      'Background silent pre-check must reject unapproved contract',
    );

    // Revoking Chess #1 by scopeKey leaves Go #2 intact
    assert.equal(store.revokeAllowance(PARLOR_ORIGIN, chessGrant.scopeKey), true);
    assert.equal(store.listActiveAllowances(clock + 5000).length, 1);
    assert.equal(store.listActiveAllowances(clock + 5000)[0].scopeKey, goGrant.scopeKey);

    // Revoking by origin without scopeKey revokes all remaining allowances for that origin
    assert.equal(store.revokeAllowance(PARLOR_ORIGIN), true);
    assert.equal(store.listActiveAllowances(clock + 5000).length, 0);
  });
