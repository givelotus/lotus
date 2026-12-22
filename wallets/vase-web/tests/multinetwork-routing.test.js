import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_TESTNET_CAIP2,
} from '@givelotus/browser-connect';
import {
  CANONICAL_SIGNING_CHAIN_IDS,
  NETWORK_BADGES,
  assertWalletMatchesNetwork,
  getNetworkBadge,
  resolveRequestedNetwork,
} from '../src/network-routing.js';
import {
  resolveProtocolNetwork,
  supportedHandshake,
  validateRequest,
} from '../src/protocol.js';
import {
  handleSignMessageRequest,
  verifyLotusMessageSignature,
} from '../src/lotus-message-signing.js';
import { validateBrowserConnectRequest } from '../extension/background.js';

const MAINNET_GENESIS_RPC = '00000000112233445566778899aabbccddeeff00112233445566778899aabbcc';
const MAINNET_CAIP2 = `bip122:${MAINNET_GENESIS_RPC.slice(0, 32)}`;
const MAINNET_CHAIN_ID = CANONICAL_SIGNING_CHAIN_IDS.mainnet;
const TESTNET_CHAIN_ID = CANONICAL_SIGNING_CHAIN_IDS.testnet;

const MULTI_NETWORK_PROFILES = Object.freeze({
  mainnet: Object.freeze({
    id: 'mainnet',
    rpc_network: 'main',
    native_address_hrp: 'xpi',
    caip2: MAINNET_CAIP2,
    signing_chain_id_hex: MAINNET_CHAIN_ID,
  }),
  testnet: Object.freeze({
    id: 'testnet',
    rpc_network: 'test',
    native_address_hrp: 'txpi',
    caip2: LOTUS_TESTNET_CAIP2,
    signing_chain_id_hex: TESTNET_CHAIN_ID,
  }),
});

const MAINNET_ADDRESS = 'xpi1p' + 'q'.repeat(60);
const TESTNET_ADDRESS = 'txpi1p' + 'q'.repeat(60);
const MAINNET_RECIPIENT = 'xpi1p' + 'z'.repeat(60);
const TESTNET_RECIPIENT = 'txpi1p' + 'z'.repeat(60);

function createMockNetworkWallet({ network, caip2, chainId, address, secretByte }) {
  const secret = new Uint8Array(32);
  secret[31] = secretByte;
  const planned = [];
  const sent = [];

  return {
    planned,
    sent,
    network,
    caip2,
    chainIdentifier: `lotus-${network}`,
    chainId,
    localReceiveAddress() {
      return { raw: address };
    },
    resolveMessageSigningAddress(requested) {
      if (!requested || requested.toLowerCase() === address.toLowerCase()) {
        return { address, branch: 0, index: 0 };
      }
      throw new Error('The requested address does not belong to this wallet.');
    },
    withAddressSecret(_branch, _index, fn) {
      const copy = Uint8Array.from(secret);
      try {
        return fn(copy);
      } finally {
        copy.fill(0);
      }
    },
    async planSend({ recipient, value }) {
      planned.push({ recipient: recipient.raw, value, network, chainId });
      return { fee: 1_000n, recipient: recipient.raw, value };
    },
    async sendNative(plan) {
      sent.push({ plan, network, chainId, caip2 });
      return {
        txid: (network === 'mainnet' ? 'aa' : 'bb').repeat(32),
        rawHex: (network === 'mainnet' ? '01' : '02').repeat(16),
      };
    },
  };
}

async function withVite(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

test('(a) mainnet request routing resolves mainnet profile, badge, and signs with mainnet keys', async () => {
  assert.equal(supportedHandshake({ requestedChains: [MAINNET_CAIP2] }, MULTI_NETWORK_PROFILES), true);

  const resolved = resolveProtocolNetwork(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'mainnet-proto-1',
      method: 'wallet_fulfillIntent',
      caip2: MAINNET_CAIP2,
      intent: { chainId: MAINNET_CHAIN_ID, recipient: MAINNET_RECIPIENT },
    },
    MULTI_NETWORK_PROFILES,
  );
  assert.equal(resolved.networkId, 'mainnet');
  assert.equal(resolved.caip2, MAINNET_CAIP2);
  assert.equal(resolved.chainId, MAINNET_CHAIN_ID);
  assert.equal(resolved.addressPrefix, 'xpi');
  assert.equal(resolved.badge.label, 'MAINNET · XPI (Real Funds)');

  await withVite(async (server) => {
    const { handleFulfillIntentRequest } = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const mainnetWallet = createMockNetworkWallet({
      network: 'mainnet',
      caip2: MAINNET_CAIP2,
      chainId: MAINNET_CHAIN_ID,
      address: MAINNET_ADDRESS,
      secretByte: 1,
    });
    const testnetWallet = createMockNetworkWallet({
      network: 'testnet',
      caip2: LOTUS_TESTNET_CAIP2,
      chainId: TESTNET_CHAIN_ID,
      address: TESTNET_ADDRESS,
      secretByte: 2,
    });

    const approvals = [];
    const response = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'mainnet-pay-1',
        method: 'wallet_fulfillIntent',
        caip2: MAINNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          chainId: MAINNET_CHAIN_ID,
          recipient: MAINNET_RECIPIENT,
          amountAtoms: '2500000',
        },
      },
      { verifiedOrigin: 'https://xpi.win' },
      {
        networkProfiles: MULTI_NETWORK_PROFILES,
        getWallet: ({ network }) => (network === 'mainnet' ? mainnetWallet : testnetWallet),
        approve: async (payload) => {
          approvals.push(payload);
          return { approved: true };
        },
      },
    );

    assert.ok('result' in response, `expected success, got ${JSON.stringify(response)}`);
    assert.equal(response.result.txid, 'aa'.repeat(32));
    assert.equal(mainnetWallet.sent.length, 1);
    assert.equal(testnetWallet.sent.length, 0);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].network, 'mainnet');
    assert.equal(approvals[0].networkBadge.label, 'MAINNET · XPI (Real Funds)');
  });
});

test('(b) same extension instance seamlessly serves BOTH mainnet (xpi.win) and testnet (samples.lotus.net) without global toggling', async () => {
  await withVite(async (server) => {
    const { handleFulfillIntentRequest } = await server.ssrLoadModule('/src/intent-fulfillment.js');

    // Single shared extension instance holding both network wallets simultaneously.
    const mainnetWallet = createMockNetworkWallet({
      network: 'mainnet',
      caip2: MAINNET_CAIP2,
      chainId: MAINNET_CHAIN_ID,
      address: MAINNET_ADDRESS,
      secretByte: 11,
    });
    const testnetWallet = createMockNetworkWallet({
      network: 'testnet',
      caip2: LOTUS_TESTNET_CAIP2,
      chainId: TESTNET_CHAIN_ID,
      address: TESTNET_ADDRESS,
      secretByte: 22,
    });
    const getWallet = ({ network }) => {
      if (network === 'mainnet') return mainnetWallet;
      if (network === 'testnet') return testnetWallet;
      return null;
    };

    const approvals = [];
    const approve = async (payload) => {
      approvals.push(payload);
      return { approved: true };
    };

    // 1. Mainnet site (xpi.win) requests payment -> routes to mainnet wallet.
    const mainnetRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-xpi-win',
        method: 'wallet_fulfillIntent',
        caip2: MAINNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          chainId: MAINNET_CHAIN_ID,
          recipient: MAINNET_RECIPIENT,
          amountAtoms: '1000000',
        },
      },
      { verifiedOrigin: 'https://xpi.win' },
      { networkProfiles: MULTI_NETWORK_PROFILES, getWallet, approve },
    );
    assert.ok('result' in mainnetRes);
    assert.equal(mainnetRes.result.txid, 'aa'.repeat(32));

    // 2. Testnet site (samples.lotus.net) requests payment on the EXACT SAME instance -> routes to testnet wallet.
    const testnetRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-samples-testnet',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_TESTNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          chainId: TESTNET_CHAIN_ID,
          recipient: TESTNET_RECIPIENT,
          amountAtoms: '5000000',
        },
      },
      { verifiedOrigin: 'https://samples.lotus.net' },
      { networkProfiles: MULTI_NETWORK_PROFILES, getWallet, approve },
    );
    assert.ok('result' in testnetRes);
    assert.equal(testnetRes.result.txid, 'bb'.repeat(32));

    assert.equal(mainnetWallet.sent.length, 1);
    assert.equal(testnetWallet.sent.length, 1);
    assert.equal(approvals[0].network, 'mainnet');
    assert.equal(approvals[0].networkBadge.label, 'MAINNET · XPI (Real Funds)');
    assert.equal(approvals[1].network, 'testnet');
    assert.equal(approvals[1].networkBadge.label, 'TESTNET · tXPI (Play Money)');

    // 3. Same instance serves wallet_signMessage for both mainnet and testnet with strict chain-bound signatures.
    const msgApprovals = [];
    const mainSign = await handleSignMessageRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'msg-main-1',
        method: 'wallet_signMessage',
        params: { message: 'Sign in to xpi.win', network: 'mainnet' },
      },
      { verifiedOrigin: 'https://xpi.win' },
      {
        getWallet,
        approve: async (payload) => {
          msgApprovals.push(payload);
          return { approved: true };
        },
      },
    );
    assert.ok('result' in mainSign);
    assert.equal(mainSign.result.address, MAINNET_ADDRESS);
    verifyLotusMessageSignature({
      chainId: MAINNET_CHAIN_ID,
      message: 'Sign in to xpi.win',
      signature: mainSign.result.signature,
      expectedPubkeyHex: mainSign.result.pubkey,
    });

    const testSign = await handleSignMessageRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'msg-test-1',
        method: 'wallet_signMessage',
        params: { message: 'Sign in to staging.xpi.win', network: 'testnet' },
      },
      { verifiedOrigin: 'https://staging.xpi.win' },
      {
        getWallet,
        approve: async (payload) => {
          msgApprovals.push(payload);
          return { approved: true };
        },
      },
    );
    assert.ok('result' in testSign);
    assert.equal(testSign.result.address, TESTNET_ADDRESS);
    verifyLotusMessageSignature({
      chainId: TESTNET_CHAIN_ID,
      message: 'Sign in to staging.xpi.win',
      signature: testSign.result.signature,
      expectedPubkeyHex: testSign.result.pubkey,
    });

    assert.equal(msgApprovals[0].networkBadge.label, 'MAINNET · XPI (Real Funds)');
    assert.equal(msgApprovals[1].networkBadge.label, 'TESTNET · tXPI (Play Money)');
  });
});

test('(c) rejects mismatched caip2 vs intent.chainId, mismatched HRP, and cross-signing attempts', async () => {
  // 1. resolveRequestedNetwork & protocol.js reject caip2 <-> intent.chainId mismatch.
  assert.throws(
    () =>
      resolveRequestedNetwork(
        { caip2: MAINNET_CAIP2, intent: { chainId: TESTNET_CHAIN_ID } },
        MULTI_NETWORK_PROFILES,
      ),
    /Unsupported network|intent\.chainId/i,
  );
  assert.throws(
    () =>
      resolveProtocolNetwork(
        { caip2: LOTUS_TESTNET_CAIP2, intent: { chainId: MAINNET_CHAIN_ID } },
        MULTI_NETWORK_PROFILES,
      ),
    /Unsupported network\./,
  );
  assert.throws(
    () =>
      validateRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'bad-chain-1',
          method: 'wallet_fulfillIntent',
          caip2: LOTUS_TESTNET_CAIP2,
          broadcast: false,
          intent: { chainId: MAINNET_CHAIN_ID },
        },
        { profiles: MULTI_NETWORK_PROFILES },
      ),
    /Unsupported network\./,
  );

  // 2. extension/background.js rejects canonical testnet caip2 with mainnet intent.chainId at SW boundary.
  assert.throws(
    () =>
      validateBrowserConnectRequest({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'sw-mismatch-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_TESTNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          chainId: MAINNET_CHAIN_ID,
          recipient: TESTNET_RECIPIENT,
          amountAtoms: '1000000',
        },
      }),
    /Mismatched network|intent\.chainId/i,
  );

  // 3. extension/background.js rejects testnet caip2 with mainnet xpi1... recipient.
  assert.throws(
    () =>
      validateBrowserConnectRequest({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'sw-hrp-mismatch-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_TESTNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          recipient: MAINNET_RECIPIENT,
          amountAtoms: '1000000',
        },
      }),
    /Address prefix/i,
  );

  // 4. handleFulfillIntentRequest rejects caip2 vs intent.chainId mismatch and never prompts or signs.
  await withVite(async (server) => {
    const { handleFulfillIntentRequest } = await server.ssrLoadModule('/src/intent-fulfillment.js');
    const mainnetWallet = createMockNetworkWallet({
      network: 'mainnet',
      caip2: MAINNET_CAIP2,
      chainId: MAINNET_CHAIN_ID,
      address: MAINNET_ADDRESS,
      secretByte: 3,
    });
    const testnetWallet = createMockNetworkWallet({
      network: 'testnet',
      caip2: LOTUS_TESTNET_CAIP2,
      chainId: TESTNET_CHAIN_ID,
      address: TESTNET_ADDRESS,
      secretByte: 4,
    });
    let approveCalled = false;

    const mismatchRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'intent-mismatch-1',
        method: 'wallet_fulfillIntent',
        caip2: MAINNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          chainId: TESTNET_CHAIN_ID,
          recipient: MAINNET_RECIPIENT,
          amountAtoms: '1000000',
        },
      },
      { verifiedOrigin: 'https://xpi.win' },
      {
        networkProfiles: MULTI_NETWORK_PROFILES,
        getWallet: () => mainnetWallet,
        approve: async () => {
          approveCalled = true;
          return { approved: true };
        },
      },
    );
    assert.ok('error' in mismatchRes);
    assert.equal(mismatchRes.error.code, 'invalid_request');
    assert.equal(approveCalled, false);
    assert.equal(mainnetWallet.sent.length, 0);

    // 5. Anti-cross-sign guard: if getWallet mistakenly returns a testnet wallet for a mainnet request, refuse!
    const crossSignRes = await handleFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'cross-sign-guard-1',
        method: 'wallet_fulfillIntent',
        caip2: MAINNET_CAIP2,
        broadcast: true,
        intent: {
          kind: 'payment',
          chainId: MAINNET_CHAIN_ID,
          recipient: MAINNET_RECIPIENT,
          amountAtoms: '1000000',
        },
      },
      { verifiedOrigin: 'https://xpi.win' },
      {
        networkProfiles: MULTI_NETWORK_PROFILES,
        getWallet: () => testnetWallet,
        approve: async () => {
          approveCalled = true;
          return { approved: true };
        },
      },
    );
    assert.ok('error' in crossSignRes);
    assert.equal(crossSignRes.error.code, 'invalid_request');
    assert.match(crossSignRes.error.message, /Refusing to cross-sign/);
    assert.equal(approveCalled, false);
    assert.equal(testnetWallet.sent.length, 0);

    // 6. assertWalletMatchesNetwork directly throws on cross-network wallet.
    const mainnetResolved = resolveRequestedNetwork({ caip2: MAINNET_CAIP2 }, MULTI_NETWORK_PROFILES);
    assert.throws(() => assertWalletMatchesNetwork(testnetWallet, mainnetResolved), /Refusing to cross-sign/);

    // 7. handleSignMessageRequest rejects params.network vs params.address HRP mismatch.
    const msgMismatch = await handleSignMessageRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'msg-hrp-mismatch',
        method: 'wallet_signMessage',
        params: { message: 'hello', network: 'mainnet', address: TESTNET_ADDRESS },
      },
      { verifiedOrigin: 'https://xpi.win' },
      {
        getWallet: () => mainnetWallet,
        approve: async () => ({ approved: true }),
      },
    );
    assert.ok('error' in msgMismatch);
    assert.equal(msgMismatch.error.code, 'invalid_request');
    assert.match(msgMismatch.error.message, /does not match requested network/);
  });
});

test('(d) approval UI renders prominent unmistakable network badges for mainnet and testnet', async () => {
  assert.equal(getNetworkBadge('mainnet').label, NETWORK_BADGES.mainnet.label);
  assert.equal(getNetworkBadge('testnet').label, NETWORK_BADGES.testnet.label);
  assert.equal(getNetworkBadge(LOTUS_TESTNET_CAIP2).label, 'TESTNET · tXPI (Play Money)');

  await withVite(async (server) => {
    const { default: CheckoutApproval } = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    const { default: AuthApproval } = await server.ssrLoadModule('/src/AuthApproval.vue');
    const { default: MessageSignApproval } = await server.ssrLoadModule('/src/MessageSignApproval.vue');

    const checkoutMainnetHtml = await renderToString(
      createSSRApp(CheckoutApproval, {
        kind: 'payment',
        origin: 'https://xpi.win',
        network: 'mainnet',
        caip2: MAINNET_CAIP2,
        recipient: MAINNET_RECIPIENT,
        amountAtoms: 1_000_000n,
        feeAtoms: 1_000n,
      }),
    );
    assert.match(checkoutMainnetHtml, /data-testid="approval-network-badge"/);
    assert.match(checkoutMainnetHtml, /data-network="mainnet"/);
    assert.match(checkoutMainnetHtml, /network-approval-badge--mainnet/);
    assert.match(checkoutMainnetHtml, /MAINNET · XPI \(Real Funds\)/);

    const checkoutTestnetHtml = await renderToString(
      createSSRApp(CheckoutApproval, {
        kind: 'payment',
        origin: 'https://samples.lotus.net',
        network: 'testnet',
        caip2: LOTUS_TESTNET_CAIP2,
        recipient: TESTNET_RECIPIENT,
        amountAtoms: 5_000_000n,
        feeAtoms: 1_000n,
      }),
    );
    assert.match(checkoutTestnetHtml, /data-testid="approval-network-badge"/);
    assert.match(checkoutTestnetHtml, /data-network="testnet"/);
    assert.match(checkoutTestnetHtml, /network-approval-badge--testnet/);
    assert.match(checkoutTestnetHtml, /TESTNET · tXPI \(Play Money\)/);

    const authTestnetHtml = await renderToString(
      createSSRApp(AuthApproval, {
        origin: 'https://staging.xpi.win',
        action: 'login',
        requestedChains: [LOTUS_TESTNET_CAIP2],
      }),
    );
    assert.match(authTestnetHtml, /data-testid="approval-network-badge"/);
    assert.match(authTestnetHtml, /data-network="testnet"/);
    assert.match(authTestnetHtml, /TESTNET · tXPI \(Play Money\)/);

    const authMainnetHtml = await renderToString(
      createSSRApp(AuthApproval, {
        origin: 'https://xpi.win',
        action: 'login',
        network: 'mainnet',
      }),
    );
    assert.match(authMainnetHtml, /data-network="mainnet"/);
    assert.match(authMainnetHtml, /MAINNET · XPI \(Real Funds\)/);

    const msgMainnetHtml = await renderToString(
      createSSRApp(MessageSignApproval, {
        origin: 'https://xpi.win',
        address: MAINNET_ADDRESS,
        network: 'mainnet',
        message: 'Confirm ownership',
      }),
    );
    assert.match(msgMainnetHtml, /data-network="mainnet"/);
    assert.match(msgMainnetHtml, /MAINNET · XPI \(Real Funds\)/);

    const msgTestnetHtml = await renderToString(
      createSSRApp(MessageSignApproval, {
        origin: 'https://samples.lotus.net',
        address: TESTNET_ADDRESS,
        network: 'testnet',
        message: 'Confirm testnet handle',
      }),
    );
    assert.match(msgTestnetHtml, /data-network="testnet"/);
    assert.match(msgTestnetHtml, /TESTNET · tXPI \(Play Money\)/);
  });
});
