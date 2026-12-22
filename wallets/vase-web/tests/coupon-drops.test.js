import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANNOUNCE_COUPON_DROP_METHOD,
  BROWSER_CONNECT_PROTOCOL,
  COUPON_TOKEN_BUNDLE_SCHEMA,
  LOTUS_TESTNET_CAIP2,
  ORIGIN_DROP_ADDRESS_METHOD,
  deriveSlip13Identity,
  hashCouponMetadata,
} from '@givelotus/browser-connect/wallet';
import { LOTUS_REGTEST, LOTUS_TESTNET, decodeLotusAddress } from '@givelotus/nakamoto/lotus';
import {
  createCouponDropStore,
  deriveOriginDropAddress,
  handleCouponDropRpcRequest,
} from '../src/coupon-drops.js';
import { handleFulfillIntentRequest } from '../src/intent-fulfillment.js';

const SEED = new Uint8Array(32).fill(0x37);
const TOKEN_A = 'aa'.repeat(32);
const TOKEN_B = 'bb'.repeat(32);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function makeCouponBundle({
  origin = 'https://cafe.example',
  tokenId = TOKEN_A,
  name = 'Lotus Roasters 10% Off',
  symbol = 'ROAST10',
  discountLabel = '10% off',
  expiresAt = 2_000_000_000_000,
} = {}) {
  const metadata = {
    name,
    symbol,
    decimals: 0,
    standard: 'LRC-20',
    description: 'Verified merchant coupon',
    website: `${origin}/coupons/${symbol.toLowerCase()}`,
    iconUri: `${origin}/icon.png`,
  };
  return {
    schema: COUPON_TOKEN_BUNDLE_SCHEMA,
    tokenId,
    metadataHash: hashCouponMetadata(metadata),
    metadata,
    discountLabel,
    expiresAt,
  };
}

test('deriveOriginDropAddress produces valid, deterministic, cross-origin unlinkable Lotus Bech32m addresses', () => {
  const cafe0a = deriveOriginDropAddress({ seed: SEED, origin: 'https://cafe.example', rotationIndex: 0, chain: LOTUS_TESTNET });
  const cafe0b = deriveOriginDropAddress({ seed: SEED, origin: 'https://cafe.example', rotationIndex: 0, chain: LOTUS_TESTNET });
  const cafe1 = deriveOriginDropAddress({ seed: SEED, origin: 'https://cafe.example', rotationIndex: 1, chain: LOTUS_TESTNET });
  const books0 = deriveOriginDropAddress({ seed: SEED, origin: 'https://books.example', rotationIndex: 0, chain: LOTUS_TESTNET });
  const cafeRegtest = deriveOriginDropAddress({ seed: SEED, origin: 'https://cafe.example', rotationIndex: 0, chain: LOTUS_REGTEST });
  const authKey = deriveSlip13Identity(SEED, 'https://cafe.example', 0);

  try {
    assert.equal(cafe0a.address, cafe0b.address);
    assert.ok(cafe0a.address.startsWith('txpi1'), `expected txpi1... got ${cafe0a.address}`);
    assert.ok(cafeRegtest.address.startsWith('rxpi1'), `expected rxpi1... got ${cafeRegtest.address}`);
    assert.ok(decodeLotusAddress(cafe0a.address, LOTUS_TESTNET), 'testnet address must decode cleanly');
    assert.ok(decodeLotusAddress(cafeRegtest.address, LOTUS_REGTEST), 'regtest address must decode cleanly');

    assert.notEqual(cafe0a.address, cafe1.address, 'rotation must produce a fresh address');
    assert.notEqual(cafe0a.address, books0.address, 'different origins must produce unlinkable addresses');
    assert.notEqual(cafe0a.pubkey, authKey.pubkey, 'drop key must be distinct from auth identity key');
  } finally {
    authKey.dispose();
  }
});

test('origin_drop_address and announce_coupon_drop enforce opt-in, origin verification, rotation, and revocation', async () => {
  const store = createCouponDropStore({ storage: memoryStorage() });
  const now = () => 1_700_000_000_000;
  const opts = { store, getSeed: () => SEED, getChain: () => LOTUS_TESTNET, now };

  // Opt-in defaults to false: passive query returns disabled with empty address
  const disabledResp = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-1', method: ORIGIN_DROP_ADDRESS_METHOD },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(disabledResp.result.enabled, false);
  assert.equal(disabledResp.result.address, '');

  // Unsolicited announce while opted out is rejected
  const bundle = makeCouponBundle({ origin: 'https://cafe.example', tokenId: TOKEN_A });
  const rejectedDisabled = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-2', method: ANNOUNCE_COUPON_DROP_METHOD, bundle },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(rejectedDisabled.result.accepted, false);
  assert.equal(store.listPasses({ now: now() }).length, 0);

  // User opts in
  store.setEnabled(true);

  const enabledResp = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-3', method: ORIGIN_DROP_ADDRESS_METHOD },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(enabledResp.result.enabled, true);
  assert.ok(enabledResp.result.address.startsWith('txpi1'));
  assert.equal(enabledResp.result.rotationIndex, 0);

  // Cross-origin spoofing is rejected (spam-free)
  const spoofed = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-4', method: ANNOUNCE_COUPON_DROP_METHOD, bundle },
    { verifiedOrigin: 'https://evil.example' },
    opts,
  );
  assert.equal(spoofed.result.accepted, false);
  assert.match(spoofed.result.reason, /does not match caller origin/);
  assert.equal(store.listPasses({ now: now() }).length, 0);

  // Tampered metadata hash is rejected
  const tampered = await handleCouponDropRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-5',
      method: ANNOUNCE_COUPON_DROP_METHOD,
      bundle: { ...bundle, metadataHash: '00'.repeat(32) },
    },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(tampered.result.accepted, false);
  assert.match(tampered.result.reason, /metadataHash mismatch/);

  // Valid bundle from matching origin is accepted and persisted
  const accepted = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-6', method: ANNOUNCE_COUPON_DROP_METHOD, bundle },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(accepted.result.accepted, true);
  assert.equal(accepted.result.tokenId, TOKEN_A);
  const passes = store.listPasses({ now: now() });
  assert.equal(passes.length, 1);
  assert.equal(passes[0].metadata.name, 'Lotus Roasters 10% Off');
  assert.equal(passes[0].discountLabel, '10% off');

  // Rotating origin yields a fresh unlinkable address
  const nextIndex = store.rotateOriginAddress('https://cafe.example');
  assert.equal(nextIndex, 1);
  const rotatedResp = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-7', method: ORIGIN_DROP_ADDRESS_METHOD },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(rotatedResp.result.rotationIndex, 1);
  assert.notEqual(rotatedResp.result.address, enabledResp.result.address);

  // Revoking origin removes its passes and disables future drops for that origin only
  store.revokeOrigin('https://cafe.example');
  assert.equal(store.listPasses({ now: now() }).length, 0);
  const revokedResp = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-8', method: ORIGIN_DROP_ADDRESS_METHOD },
    { verifiedOrigin: 'https://cafe.example' },
    opts,
  );
  assert.equal(revokedResp.result.enabled, false);
  assert.equal(revokedResp.result.address, '');

  // Other origins remain unaffected
  const booksResp = await handleCouponDropRpcRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'req-9', method: ORIGIN_DROP_ADDRESS_METHOD },
    { verifiedOrigin: 'https://books.example' },
    opts,
  );
  assert.equal(booksResp.result.enabled, true);
  assert.ok(booksResp.result.address.startsWith('txpi1'));
});

test('handleFulfillIntentRequest auto-matches verified coupons for checkout and returns redeemedCouponTokenId', async () => {
  const store = createCouponDropStore({ storage: memoryStorage() });
  const now = () => 1_700_000_000_000;
  store.setEnabled(true);

  const cafeBundleA = makeCouponBundle({
    origin: 'https://cafe.example',
    tokenId: TOKEN_A,
    name: 'Espresso 10% Off',
    symbol: 'ESP10',
    discountLabel: '10% off',
  });
  const cafeBundleB = makeCouponBundle({
    origin: 'https://cafe.example',
    tokenId: TOKEN_B,
    name: 'Free Pastry',
    symbol: 'PASTRY',
    discountLabel: 'Free pastry',
  });
  const otherOriginBundle = makeCouponBundle({
    origin: 'https://books.example',
    tokenId: 'cc'.repeat(32),
    name: 'Books 20% Off',
    symbol: 'BOOK20',
  });

  for (const [origin, bundle] of [
    ['https://cafe.example', cafeBundleA],
    ['https://cafe.example', cafeBundleB],
    ['https://books.example', otherOriginBundle],
  ]) {
    const res = await handleCouponDropRpcRequest(
      { protocol: BROWSER_CONNECT_PROTOCOL, id: `drop-${bundle.tokenId.slice(0, 6)}`, method: ANNOUNCE_COUPON_DROP_METHOD, bundle },
      { verifiedOrigin: origin },
      { store, getSeed: () => SEED, getChain: () => LOTUS_TESTNET, now },
    );
    assert.equal(res.result.accepted, true);
  }

  const fakeWallet = {
    async planSend() {
      return { fee: 1_000n };
    },
    async sendNative() {
      return { txid: 'dd'.repeat(32), broadcast: true };
    },
  };

  // Payment from cafe.example requesting TOKEN_A surfaces only TOKEN_A and returns redeemedCouponTokenId
  let seenApproval = null;
  const response = await handleFulfillIntentRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'pay-1',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_TESTNET_CAIP2,
      intent: {
        kind: 'payment',
        recipient: 'txpi1qmerchantaddress',
        amountAtoms: 500_000n,
        acceptedCouponTokenIds: [TOKEN_A],
        couponDiscountXpi: '0.05 XPI',
      },
    },
    { verifiedOrigin: 'https://cafe.example' },
    {
      expectedCaip2: LOTUS_TESTNET_CAIP2,
      getWallet: () => fakeWallet,
      allowanceStore: null,
      couponStore: store,
      now,
      approve: async (payload) => {
        seenApproval = payload;
        return { approved: true, redeemedCouponTokenId: TOKEN_A };
      },
    },
  );

  assert.equal(seenApproval.matchingCoupons.length, 1);
  assert.equal(seenApproval.matchingCoupons[0].tokenId, TOKEN_A);
  assert.equal(seenApproval.couponDiscountXpi, '0.05 XPI');
  assert.equal(response.result.txid, 'dd'.repeat(32));
  assert.equal(response.result.redeemedCouponTokenId, TOKEN_A);

  // Payment from an unrelated origin never leaks cafe.example's coupons
  let unrelatedApproval = null;
  const unrelatedResp = await handleFulfillIntentRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'pay-2',
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_TESTNET_CAIP2,
      intent: {
        kind: 'payment',
        recipient: 'txpi1qothermerchant',
        amountAtoms: 500_000n,
      },
    },
    { verifiedOrigin: 'https://other.example' },
    {
      expectedCaip2: LOTUS_TESTNET_CAIP2,
      getWallet: () => fakeWallet,
      allowanceStore: null,
      couponStore: store,
      now,
      approve: async (payload) => {
        unrelatedApproval = payload;
        return { approved: true, redeemedCouponTokenId: TOKEN_A };
      },
    },
  );

  assert.equal(unrelatedApproval.matchingCoupons, undefined);
  assert.equal(unrelatedResp.result.redeemedCouponTokenId, undefined);
});
