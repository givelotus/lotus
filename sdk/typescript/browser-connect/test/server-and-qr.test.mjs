import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  LOTUS_MAINNET_CAIP2,
  signAuthChallenge,
} from '../dist/index.js'
import {
  AuthVerificationError,
  MemoryChallengeStore,
  MemoryQrSessionStore,
  createAuthChallenge,
  verifyAuth,
  verifyAuthWithStore,
} from '../dist/server.js'

describe('server verification & QrSessionStore (C1, C3, C4, C20)', () => {
  it('emits integer-second Z timestamps and pre-parses raw JSON ONCE before atomic store.take()', async () => {
    const seed = new Uint8Array(32).fill(7)
    const origin = 'https://app.example'
    const ch = createAuthChallenge({ origin, action: 'login' })
    assert.match(ch.issuedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    assert.match(ch.expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    assert.match(ch.nonce, /^[A-Za-z0-9_-]{32,128}$/)

    let takeCalls = 0
    const backing = new MemoryChallengeStore()
    backing.put(ch.nonce, ch)
    const spyStore = {
      put: (k, v) => backing.put(k, v),
      take: k => {
        takeCalls += 1
        return backing.take(k)
      },
    }

    // Malformed JSON / duplicate keys / bad nonce regex MUST fail BEFORE store.take()
    const proof = signAuthChallenge({
      seed,
      origin,
      nonce: ch.nonce,
      issuedAt: ch.issuedAt,
      expiresAt: ch.expiresAt,
      action: 'login',
      chainAddresses: { [LOTUS_MAINNET_CAIP2]: 'xpi1testaddress' },
      customerInfo: { name: 'Ada', email: 'ada@example.org' },
    })

    const dupJson = `{"scheme":"browser-connect-auth/1","scheme":"browser-connect-auth/1","pubkey":"${proof.pubkey}","signature":"${proof.signature}","origin":"${origin}","nonce":"${ch.nonce}","issuedAt":"${ch.issuedAt}","expiresAt":"${ch.expiresAt}","action":"login"}`
    await assert.rejects(
      () => verifyAuthWithStore({ result: dupJson, origin, store: spyStore, key: n => n }),
      err => err instanceof AuthVerificationError && err.code === 'payload_invalid',
    )
    assert.equal(takeCalls, 0, 'store.take must NOT run on invalid JSON')

    await assert.rejects(
      () =>
        verifyAuthWithStore({
          result: { ...proof, nonce: 'short-nonce' },
          origin,
          store: spyStore,
          key: n => n,
        }),
      err => err instanceof AuthVerificationError && err.code === 'payload_invalid',
    )
    assert.equal(takeCalls, 0, 'store.take must NOT run on invalid nonce regex')

    await assert.rejects(
      () =>
        verifyAuthWithStore({
          result: { ...proof, unknownExtra: 123 },
          origin,
          store: spyStore,
          key: n => n,
        }),
      err => err instanceof AuthVerificationError && err.code === 'payload_invalid',
    )
    assert.equal(takeCalls, 0, 'store.take must NOT run on unknown keys')

    // Valid raw Uint8Array JSON succeeds and exposes optional unauthenticated metadata
    const rawBytes = new TextEncoder().encode(JSON.stringify(proof))
    const verified = await verifyAuthWithStore({
      result: rawBytes,
      origin,
      store: spyStore,
      key: n => n,
    })
    assert.equal(takeCalls, 1)
    assert.equal(verified.pubkey, proof.pubkey)
    assert.deepEqual(verified.subject, { origin, pubkey: proof.pubkey })
    assert.equal(verified.chainAddresses?.[LOTUS_MAINNET_CAIP2], 'xpi1testaddress')
    assert.equal(verified.customerInfo?.email, 'ada@example.org')

    // Replay rejected
    await assert.rejects(
      () => verifyAuthWithStore({ result: rawBytes, origin, store: spyStore, key: n => n }),
      err => err instanceof AuthVerificationError && err.code === 'challenge_unknown',
    )
  })

  it('consumes nonce atomically before BIP-340 check and enforces authenticatedSession on link', async () => {
    const seed = new Uint8Array(32).fill(11)
    const origin = 'https://app.example'
    const store = new MemoryChallengeStore()

    const ch = createAuthChallenge({ origin, action: 'login' })
    store.put(ch.nonce, ch)
    const badSig = {
      ...signAuthChallenge({
        seed,
        origin,
        nonce: ch.nonce,
        issuedAt: ch.issuedAt,
        expiresAt: ch.expiresAt,
      }),
      signature: '00'.repeat(64),
    }
    await assert.rejects(
      () => verifyAuthWithStore({ result: badSig, origin, store, key: n => n }),
      err => err instanceof AuthVerificationError && err.code === 'signature_invalid',
    )
    assert.equal(store.size, 0)

    const linkCh = createAuthChallenge({ origin, action: 'link' })
    const linkProof = signAuthChallenge({
      seed,
      origin,
      nonce: linkCh.nonce,
      issuedAt: linkCh.issuedAt,
      expiresAt: linkCh.expiresAt,
      action: 'link',
    })
    assert.throws(
      () => verifyAuth({ result: linkProof, challenge: linkCh, origin, authenticatedSession: false }),
      err => err instanceof AuthVerificationError && err.code === 'unauthenticated_link',
    )
    const linked = verifyAuth({
      result: linkProof,
      challenge: linkCh,
      origin,
      authenticatedSession: true,
    })
    assert.equal(linked.action, 'link')
  })

  it('QrSessionStore binds poll/redeem to desktop-private pollToken while keeping POST callback cookie-free', async () => {
    const seed = new Uint8Array(32).fill(23)
    const origin = 'https://desktop.example'
    const callback = 'https://desktop.example/api/auth/qr/callback'
    const qrStore = new MemoryQrSessionStore()
    const t0 = Date.UTC(2026, 11, 8, 12, 0, 0)

    const started = qrStore.createSession({ origin, callback, now: t0 })
    // Critical C20 invariant: pollToken and sessionId MUST NEVER appear in lotus-auth:// URI
    assert.ok(started.uri.startsWith('lotus-auth://auth/v1?'))
    assert.equal(started.uri.includes(started.pollToken), false)
    assert.equal(started.uri.includes(started.sessionId), false)

    // Wrong pollToken is rejected on GET poll (shoulder-surfer defense)
    assert.throws(
      () => qrStore.poll({ sessionId: started.sessionId, pollToken: 'wrong-token', now: t0 + 1000 }),
      err => err instanceof AuthVerificationError && err.code === 'poll_unauthorized',
    )
    assert.deepEqual(
      qrStore.poll({ sessionId: started.sessionId, pollToken: started.pollToken, now: t0 + 1000 }),
      { status: 'pending' },
    )

    // Mobile wallet POSTs signed proof to callback WITHOUT any pollToken or desktop cookie
    const proof = signAuthChallenge({
      seed,
      origin,
      nonce: started.challenge.nonce,
      issuedAt: started.challenge.issuedAt,
      expiresAt: started.challenge.expiresAt,
      action: 'login',
    })
    const cbVerified = await qrStore.completeFromCallback({
      result: new TextEncoder().encode(JSON.stringify(proof)),
      origin,
      now: t0 + 5000,
    })
    assert.equal(cbVerified.pubkey, proof.pubkey)

    // Replay of mobile callback is rejected (nonce atomically consumed)
    await assert.rejects(
      () => qrStore.completeFromCallback({ result: proof, origin, now: t0 + 6000 }),
      err => err instanceof AuthVerificationError && err.code === 'challenge_unknown',
    )

    // Initiating browser polls with pollToken and gets single-use completionToken
    const polled = qrStore.poll({
      sessionId: started.sessionId,
      pollToken: started.pollToken,
      now: t0 + 7000,
    })
    assert.equal(polled.status, 'completed')
    assert.ok(polled.completionToken.length >= 32)

    // Shoulder-surfer with stolen completionToken but wrong pollToken CANNOT redeem
    assert.throws(
      () =>
        qrStore.redeem({
          sessionId: started.sessionId,
          pollToken: 'attacker-token',
          completionToken: polled.completionToken,
          now: t0 + 8000,
        }),
      err => err instanceof AuthVerificationError && err.code === 'poll_unauthorized',
    )

    // Valid initiating browser redeems once
    const redeemed = qrStore.redeem({
      sessionId: started.sessionId,
      pollToken: started.pollToken,
      completionToken: polled.completionToken,
      now: t0 + 8000,
    })
    assert.equal(redeemed.pubkey, proof.pubkey)
    assert.equal(qrStore.size, 0)

    // Second redemption fails (single-use)
    assert.throws(
      () =>
        qrStore.redeem({
          sessionId: started.sessionId,
          pollToken: started.pollToken,
          completionToken: polled.completionToken,
          now: t0 + 9000,
        }),
      err => err instanceof AuthVerificationError && err.code === 'challenge_unknown',
    )
  })
})
