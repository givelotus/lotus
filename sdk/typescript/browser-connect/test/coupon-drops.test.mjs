import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ANNOUNCE_COUPON_DROP_METHOD,
  BROWSER_CONNECT_PROTOCOL,
  COUPON_TOKEN_BUNDLE_SCHEMA,
  COUPON_TOKEN_METADATA_SCHEMA,
  LOTUS_TESTNET_CAIP2,
  ORIGIN_DROP_ADDRESS_METHOD,
  announceCouponDrop,
  canonicalizeCouponMetadata,
  connectWallet,
  deriveSlip13Identity,
  deriveSlip13OriginDropKey,
  getOriginDropAddress,
  hashCouponMetadata,
  pay,
  validatePaymentIntent,
  verifyCouponBundleForOrigin,
} from '../dist/index.js'

const SEED = new Uint8Array(32).fill(0x42)
const TOKEN_A = 'aa'.repeat(32)
const TOKEN_B = 'bb'.repeat(32)

function createMockWalletWindow(handler) {
  return {
    location: { origin: 'https://cafe.example' },
    postMessage(message, _targetOrigin, transfer) {
      if (message?.type !== 'handshake-init' || !transfer?.[0]) return
      const walletPort = transfer[0]
      walletPort.onmessage = async (event) => {
        const req = event.data
        if (!req || req.type === 'connection-closed') return
        const response = await handler(req)
        walletPort.postMessage(response)
      }
      walletPort.start()
      walletPort.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        walletId: 'vase-web',
        name: 'Vase',
        methods: [ORIGIN_DROP_ADDRESS_METHOD, ANNOUNCE_COUPON_DROP_METHOD, 'wallet_fulfillIntent'],
      })
    },
  }
}

test('SLIP-0013 per-origin coupon drop keys are deterministic, cross-origin unlinkable, auth-unlinkable, and rotatable', () => {
  const cafe0a = deriveSlip13OriginDropKey(SEED, 'https://cafe.example', 0)
  const cafe0b = deriveSlip13OriginDropKey(SEED, 'https://cafe.example', 0)
  const cafe1 = deriveSlip13OriginDropKey(SEED, 'https://cafe.example', 1)
  const books0 = deriveSlip13OriginDropKey(SEED, 'https://books.example', 0)
  const cafeAuth = deriveSlip13Identity(SEED, 'https://cafe.example', 0)

  try {
    assert.equal(cafe0a.pubkey, cafe0b.pubkey)
    assert.equal(cafe0a.path, cafe0b.path)
    assert.notEqual(cafe0a.pubkey, cafe1.pubkey, 'rotation index must produce a fresh unlinkable key')
    assert.notEqual(cafe0a.pubkey, books0.pubkey, 'different origins must produce unlinkable keys')
    assert.notEqual(cafe0a.pubkey, cafeAuth.pubkey, 'drop key must be unlinkable from auth login key')
    assert.throws(() => deriveSlip13OriginDropKey(SEED, 'https://cafe.example', -1), RangeError)
    assert.throws(() => deriveSlip13OriginDropKey(SEED, 'https://cafe.example', 0x01000000), RangeError)
  } finally {
    cafe0a.dispose()
    cafe0b.dispose()
    cafe1.dispose()
    books0.dispose()
    cafeAuth.dispose()
  }
})

test('verifyCouponBundleForOrigin verifies BLAKE3(canonical_json) and origin binding', () => {
  const metadata = {
    name: 'Lotus Roasters 10% Off',
    symbol: 'ROAST10',
    decimals: 0,
    standard: 'LRC-20',
    description: '10% off your next espresso order',
    website: 'https://cafe.example/coupons/roast10',
    iconUri: 'https://cafe.example/icon.png',
  }
  const canonicalMetadataJson = canonicalizeCouponMetadata(metadata)
  const metadataHash = hashCouponMetadata(metadata)

  const bundle = {
    schema: COUPON_TOKEN_BUNDLE_SCHEMA,
    tokenId: TOKEN_A,
    metadataHash,
    metadata: {
      // Shuffled key order must still produce the identical BLAKE3 hash
      website: metadata.website,
      decimals: metadata.decimals,
      symbol: metadata.symbol,
      name: metadata.name,
      iconUri: metadata.iconUri,
      description: metadata.description,
      schema: COUPON_TOKEN_METADATA_SCHEMA,
    },
    canonicalMetadataJson,
    discountLabel: '10% off espresso',
    expiresAt: 2_000_000_000_000,
  }

  const ok = verifyCouponBundleForOrigin(bundle, 'https://cafe.example', 1_700_000_000_000)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.origin, 'https://cafe.example')
    assert.equal(ok.tokenId, TOKEN_A)
    assert.equal(ok.metadataHash, metadataHash)
    assert.equal(ok.discountLabel, '10% off espresso')
  }

  // Cross-origin spoofing is rejected
  const wrongOrigin = verifyCouponBundleForOrigin(bundle, 'https://evil.example', 1_700_000_000_000)
  assert.equal(wrongOrigin.ok, false)
  if (!wrongOrigin.ok) {
    assert.match(wrongOrigin.reason, /does not match caller origin/)
  }

  // Tampered metadata hash is rejected
  const tampered = verifyCouponBundleForOrigin(
    { ...bundle, metadataHash: '11'.repeat(32) },
    'https://cafe.example',
    1_700_000_000_000,
  )
  assert.equal(tampered.ok, false)
  if (!tampered.ok) {
    assert.match(tampered.reason, /metadataHash mismatch/)
  }

  // Expired coupon is rejected when `now` is passed
  const expired = verifyCouponBundleForOrigin(bundle, 'https://cafe.example', 2_000_000_000_001)
  assert.equal(expired.ok, false)
  if (!expired.ok) {
    assert.match(expired.reason, /expired/)
  }

  // Missing website is rejected
  const noWebsiteMeta = { name: 'No Site', symbol: 'NOSITE', decimals: 0 }
  const noWebsite = verifyCouponBundleForOrigin(
    {
      tokenId: TOKEN_A,
      metadataHash: hashCouponMetadata(noWebsiteMeta),
      metadata: noWebsiteMeta,
    },
    'https://cafe.example',
  )
  assert.equal(noWebsite.ok, false)
})

test('validatePaymentIntent validates acceptedCouponTokenIds and couponDiscountXpi', () => {
  const validated = validatePaymentIntent(
    {
      kind: 'payment',
      recipient: 'txpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      amountAtoms: 500_000n,
      acceptedCouponTokenIds: [TOKEN_A.toUpperCase(), TOKEN_A, TOKEN_B],
      couponDiscountXpi: '5 XPI',
    },
    LOTUS_TESTNET_CAIP2,
  )
  assert.deepEqual(validated.acceptedCouponTokenIds, [TOKEN_A, TOKEN_B])
  assert.equal(validated.couponDiscountXpi, '5 XPI')

  assert.throws(
    () =>
      validatePaymentIntent(
        {
          kind: 'payment',
          recipient: 'txpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
          amountAtoms: 500_000n,
          acceptedCouponTokenIds: ['not-hex'],
        },
        LOTUS_TESTNET_CAIP2,
      ),
    /64-character hex/,
  )

  assert.throws(
    () =>
      validatePaymentIntent(
        {
          kind: 'payment',
          recipient: 'txpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
          amountAtoms: 500_000n,
          couponDiscountXpi: '   ',
        },
        LOTUS_TESTNET_CAIP2,
      ),
    /1\.\.32 printable/,
  )
})

test('session & one-shot getOriginDropAddress, announceCouponDrop, and coupon-enabled pay() work over MessagePort', async () => {
  const seen = []
  const targetWindow = createMockWalletWindow((req) => {
    seen.push(req)
    if (req.method === ORIGIN_DROP_ADDRESS_METHOD) {
      return {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: req.id,
        result: {
          origin: 'https://cafe.example',
          address: 'txpi1qexampleoriginaddress',
          rotationIndex: req.rotationIndex ?? 0,
          enabled: true,
        },
      }
    }
    if (req.method === ANNOUNCE_COUPON_DROP_METHOD) {
      return {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: req.id,
        result: {
          accepted: true,
          origin: 'https://cafe.example',
          tokenId: req.bundle.tokenId,
        },
      }
    }
    if (req.method === 'wallet_fulfillIntent') {
      return {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: req.id,
        result: {
          txid: 'cc'.repeat(32),
          broadcast: true,
          redeemedCouponTokenId: req.intent.acceptedCouponTokenIds?.[0],
        },
      }
    }
    throw new Error(`Unexpected method ${req.method}`)
  })

  const meta = {
    name: 'Cafe Pass',
    symbol: 'CAFE',
    decimals: 0,
    website: 'https://cafe.example',
  }
  const bundle = {
    schema: COUPON_TOKEN_BUNDLE_SCHEMA,
    tokenId: TOKEN_A,
    metadataHash: hashCouponMetadata(meta),
    metadata: meta,
    discountLabel: 'Free Oat Milk',
  }

  // One-shot helpers
  const drop = await getOriginDropAddress({ targetWindow, caip2: LOTUS_TESTNET_CAIP2 })
  assert.equal(drop.enabled, true)
  assert.equal(drop.address, 'txpi1qexampleoriginaddress')
  assert.equal(drop.rotationIndex, 0)

  const announced = await announceCouponDrop(bundle, { targetWindow })
  assert.equal(announced.accepted, true)
  assert.equal(announced.tokenId, TOKEN_A)

  const payment = await pay({
    targetWindow,
    caip2: LOTUS_TESTNET_CAIP2,
    recipient: 'txpi1qmerchant',
    amountAtoms: 1_000_000n,
    acceptedCouponTokenIds: [TOKEN_A],
    couponDiscountXpi: '1 XPI',
  })
  assert.equal(payment.redeemedCouponTokenId, TOKEN_A)
  assert.deepEqual(seen[2].intent.acceptedCouponTokenIds, [TOKEN_A])
  assert.equal(seen[2].intent.couponDiscountXpi, '1 XPI')

  // Session helpers
  const session = await connectWallet({ targetWindow })
  try {
    const rotated = await session.getOriginDropAddress({ rotationIndex: 2 })
    assert.equal(rotated.rotationIndex, 2)
  } finally {
    session.close()
  }
})
