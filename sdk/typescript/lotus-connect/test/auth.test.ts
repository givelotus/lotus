import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  authChallengeDigest,
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  createLotusAuthUri,
  formatAuthChallenge,
  LotusConnectError,
  normalizeOrigin,
  parseLotusAuthUri,
  validateAuthRequest,
} from '../src/protocol.ts'
import {
  deriveSlip13Identity,
  signAuthChallenge,
  slip13DerivationPath,
  verifyAuthSignature,
} from '../src/identity.ts'
import {
  AuthVerificationError,
  createAuthChallenge,
  MemoryChallengeStore,
  verifyAuthWithStore,
} from '../src/server.ts'
import {
  handleAuthRequest,
  memoryGrantStore,
} from '../src/wallet.ts'
import {
  requestVaseAuth,
  VaseClientError,
} from '../src/client.ts'

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

// Canonical test vector from docs/lotus/browser-connect.md:785-816
test('reproduces docs/lotus/browser-connect.md canonical SLIP-0013 + BIP-340 vector byte-for-byte', () => {
  const seed = fromHex(
    '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f' +
    '202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f',
  )
  const origin = 'https://lotus.net'
  const pathInfo = slip13DerivationPath(origin, 0)
  assert.equal(pathInfo.path, "m/13'/2057342934'/2109982340'/2052321508'/1513634846'")

  const identity = deriveSlip13Identity(seed, origin, 0)
  try {
    assert.equal(toHex(identity.secret), '6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919')
    assert.equal(identity.pubkey, '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a')
  } finally {
    identity.dispose()
  }

  const fields = {
    origin,
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2026-12-08T00:05:00Z',
    action: 'login' as const,
  }
  assert.equal(
    formatAuthChallenge(fields),
    [
      'browser-connect-auth/1',
      'origin:https://lotus.net',
      'nonce:0123456789abcdef0123456789abcdef',
      'issuedAt:2026-12-08T00:00:00Z',
      'expiresAt:2026-12-08T00:05:00Z',
      'action:login',
    ].join('\n'),
  )
  assert.equal(
    toHex(authChallengeDigest(fields)),
    'f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978',
  )

  const signed = signAuthChallenge({ seed, ...fields, aux: new Uint8Array(32) })
  assert.equal(signed.scheme, BROWSER_CONNECT_AUTH_SCHEME)
  assert.equal(signed.pubkey, '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a')
  assert.equal(
    signed.signature,
    'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f',
  )
  assert.equal(verifyAuthSignature(signed), true)
})

test('server consumes challenge atomically BEFORE BIP-340 check and enforces actions', async () => {
  const seed = new Uint8Array(32).fill(7)
  const origin = 'https://app.example'
  const store = new MemoryChallengeStore()

  // 1. Happy path + replay rejection
  const ch1 = createAuthChallenge({ origin, action: 'login' })
  store.put(`s1:${ch1.nonce}`, ch1)
  const proof1 = signAuthChallenge({ seed, origin, nonce: ch1.nonce, issuedAt: ch1.issuedAt, expiresAt: ch1.expiresAt, action: 'login' })
  const verified = await verifyAuthWithStore({
    result: proof1,
    origin,
    store,
    key: n => `s1:${n}`,
  })
  assert.equal(verified.pubkey, proof1.pubkey)
  assert.deepEqual(verified.subject, { origin, pubkey: proof1.pubkey })

  await assert.rejects(
    () => verifyAuthWithStore({ result: proof1, origin, store, key: n => `s1:${n}` }),
    (err: unknown) => err instanceof AuthVerificationError && err.code === 'challenge_unknown',
  )

  // 2. Bad signature STILL consumes the nonce atomically (spec §Authentication session lifecycle #2)
  const ch2 = createAuthChallenge({ origin, action: 'login' })
  store.put(`s1:${ch2.nonce}`, ch2)
  const badProof = { ...signAuthChallenge({ seed, origin, nonce: ch2.nonce, issuedAt: ch2.issuedAt, expiresAt: ch2.expiresAt }), signature: '00'.repeat(64) }
  await assert.rejects(
    () => verifyAuthWithStore({ result: badProof, origin, store, key: n => `s1:${n}` }),
    (err: unknown) => err instanceof AuthVerificationError && err.code === 'signature_invalid',
  )
  assert.equal(store.size, 0, 'Nonce must be consumed before BIP-340 verification')

  // 3. `link` action requires authenticatedSession: true
  const ch3 = createAuthChallenge({ origin, action: 'link' })
  store.put(`s1:${ch3.nonce}`, ch3)
  const linkProof = signAuthChallenge({ seed, origin, nonce: ch3.nonce, issuedAt: ch3.issuedAt, expiresAt: ch3.expiresAt, action: 'link' })
  await assert.rejects(
    () => verifyAuthWithStore({ result: linkProof, origin, store, key: n => `s1:${n}`, authenticatedSession: false }),
    (err: unknown) => err instanceof AuthVerificationError && err.code === 'unauthenticated_link',
  )

  const ch4 = createAuthChallenge({ origin, action: 'link' })
  store.put(`s1:${ch4.nonce}`, ch4)
  const linkProof2 = signAuthChallenge({ seed, origin, nonce: ch4.nonce, issuedAt: ch4.issuedAt, expiresAt: ch4.expiresAt, action: 'link' })
  const linked = await verifyAuthWithStore({ result: linkProof2, origin, store, key: n => `s1:${n}`, authenticatedSession: true })
  assert.equal(linked.action, 'link')
})

test('wallet engine enforces remembered-origin guardrails (login-only, never signup/link/scope expansion) and lock state', async () => {
  const seed = new Uint8Array(32).fill(9)
  const origin = 'https://game.example'
  const grants = memoryGrantStore()
  let unlocked = true
  let prompts = 0

  const options = {
    grants,
    keys: {
      isUnlocked: () => unlocked,
      withSeed: <T>(use: (s: Uint8Array) => T) => {
        if (!unlocked) throw new LotusConnectError('wallet_locked')
        return use(seed)
      },
    },
    approve: async () => {
      prompts += 1
      return { approved: true, rememberOrigin: true }
    },
  }

  const mkReq = (overrides: Record<string, unknown> = {}) => {
    const ch = createAuthChallenge({ origin, action: (overrides.action as 'login' | 'signup' | 'link') ?? 'login' })
    return {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: `req-${prompts + 1}`,
      method: 'wallet_authenticate',
      nonce: ch.nonce,
      issuedAt: ch.issuedAt,
      expiresAt: ch.expiresAt,
      action: ch.action,
      ...overrides,
    }
  }

  // First login prompts and records remembered origin
  const r1 = await handleAuthRequest(mkReq(), { verifiedOrigin: origin }, options)
  assert.ok('result' in r1)
  assert.equal(prompts, 1)

  // Repeat identity-only login skips prompt
  const r2 = await handleAuthRequest(mkReq(), { verifiedOrigin: origin }, options)
  assert.ok('result' in r2)
  assert.equal(prompts, 1)

  // signup MUST prompt even with remembered origin
  const r3 = await handleAuthRequest(mkReq({ action: 'signup' }), { verifiedOrigin: origin }, options)
  assert.ok('result' in r3)
  assert.equal(prompts, 2)

  // link MUST prompt even with remembered origin
  const r4 = await handleAuthRequest(mkReq({ action: 'link' }), { verifiedOrigin: origin }, options)
  assert.ok('result' in r4)
  assert.equal(prompts, 3)

  // scope expansion (requestedCustomerInfo) MUST prompt even with remembered origin
  const r5 = await handleAuthRequest(
    mkReq({ requestedCustomerInfo: { fields: ['email'] } }),
    { verifiedOrigin: origin },
    options,
  )
  assert.ok('result' in r5)
  assert.equal(prompts, 4)

  // wallet_disconnect revokes remembered origin
  const disc = await handleAuthRequest(
    { protocol: BROWSER_CONNECT_PROTOCOL, id: 'd1', method: 'wallet_disconnect' },
    { verifiedOrigin: origin },
    options,
  )
  assert.ok('result' in disc)
  assert.equal((await grants.list()).length, 0)

  // Locked wallet returns wallet_locked
  unlocked = false
  const locked = await handleAuthRequest(mkReq(), { verifiedOrigin: origin }, options)
  assert.ok('error' in locked && locked.error.code === 'wallet_locked')
})

test('lotus-auth://auth/v1 URI creation and parsing enforces same-origin HTTPS callback', () => {
  const ch = createAuthChallenge({ origin: 'https://lotus.net', action: 'login', statement: 'Sign in to Lotus' })
  const uri = createLotusAuthUri({
    origin: ch.origin,
    nonce: ch.nonce,
    issuedAt: ch.issuedAt,
    expiresAt: ch.expiresAt,
    action: ch.action,
    callback: 'https://lotus.net/api/auth/callback',
    statement: ch.statement,
  })
  assert.ok(uri.startsWith('lotus-auth://auth/v1?'))
  const parsed = parseLotusAuthUri(uri)
  assert.equal(parsed.origin, 'https://lotus.net')
  assert.equal(parsed.callback, 'https://lotus.net/api/auth/callback')
  assert.equal(parsed.nonce, ch.nonce)
  assert.equal(parsed.action, 'login')
  assert.equal(parsed.statement, 'Sign in to Lotus')

  // Cross-origin callback rejected
  assert.throws(
    () => createLotusAuthUri({
      origin: 'https://lotus.net',
      nonce: ch.nonce,
      issuedAt: ch.issuedAt,
      expiresAt: ch.expiresAt,
      callback: 'https://evil.example/cb',
    }),
    (err: unknown) => err instanceof LotusConnectError && err.code === 'origin_mismatch',
  )

  // Non-HTTPS callback rejected by default on loopback unless allowLoopbackHttp: true
  const localCh = createAuthChallenge({ origin: 'http://localhost:3000', action: 'login' })
  const localUri = createLotusAuthUri({
    origin: localCh.origin,
    nonce: localCh.nonce,
    issuedAt: localCh.issuedAt,
    expiresAt: localCh.expiresAt,
    callback: 'http://localhost:3000/api/cb',
  })
  assert.throws(() => parseLotusAuthUri(localUri))
  assert.equal(parseLotusAuthUri(localUri, { allowLoopbackHttp: true }).callback, 'http://localhost:3000/api/cb')
})

test('protocol validation rejects bad origins and request envelopes', () => {
  assert.throws(() => normalizeOrigin('http://example.com'))
  assert.equal(normalizeOrigin('https://lotus.net'), 'https://lotus.net')
  assert.equal(normalizeOrigin('http://localhost:4190'), 'http://localhost:4190')
  assert.throws(() => validateAuthRequest({ protocol: 'lotus-connect/1', id: '1', method: 'wallet_authenticate' }))
})

test('requestVaseAuth rejects with window_closed when web popup closes during approval', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window
  const listeners = new Set<(event: MessageEvent) => void>()
  let popupClosed = false
  const popup = {
    get closed() { return popupClosed },
    close() { popupClosed = true },
    postMessage(_data: unknown, _origin: string, ports: MessagePort[]) {
      const port = ports[0]!
      port.start()
      port.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        methods: ['wallet_authenticate'],
        authTag: BROWSER_CONNECT_AUTH_SCHEME,
      })
      port.onmessage = () => {
        setTimeout(() => { popupClosed = true }, 20)
      }
    },
  }
  ;(globalThis as { window?: unknown }).window = {
    location: { origin: 'https://app.example' },
    open: () => {
      setTimeout(() => {
        for (const fn of [...listeners]) {
          fn({ source: popup, origin: 'https://wallet.lotus.net', data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'wallet-ready' } } as unknown as MessageEvent)
        }
      }, 10)
      return popup
    },
    addEventListener(type: string, fn: (e: MessageEvent) => void) { if (type === 'message') listeners.add(fn) },
    removeEventListener(type: string, fn: (e: MessageEvent) => void) { if (type === 'message') listeners.delete(fn) },
  }
  try {
    const ch = createAuthChallenge({ origin: 'https://app.example' })
    await assert.rejects(
      () => requestVaseAuth({
        challenge: ch,
        transport: 'web',
        walletUrl: 'https://wallet.lotus.net',
      }),
      (err: unknown) => err instanceof VaseClientError && err.code === 'window_closed',
    )
    assert.equal(listeners.size, 0)
  } finally {
    ;(globalThis as { window?: unknown }).window = prevWindow
  }
})
