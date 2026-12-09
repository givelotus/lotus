import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import {
  createSyncSender,
  formatDisplayPin,
  generateSyncPin,
  normalizeSyncPin,
  receiveSyncBundle,
  SYNC_PAIRING_MAX_FAILURES,
  SYNC_PAIRING_TTL_MS,
  syncReceiverCreateConfirm,
  syncReceiverDecrypt,
  syncSenderConfirm,
  syncSenderHello,
  type SyncPairingCipher,
  type SyncPairingSend,
  type SyncSenderState,
} from '../src/sync-pairing.ts'

const SHARES = ['ms12lotusshareone', 'ms12lotussharetwo']
const bundle = () => ({ displayName: 'Ann', backupShares: [...SHARES] })

/**
 * Wires a receiver to a sender state held here, recording every message on the
 * channel so a test can check what an observer of it would see.
 */
function channel(
  sender: SyncSenderState | null,
  tamper?: (type: string, msg: any) => any,
) {
  const wire: unknown[] = []
  const outcomes: string[] = []
  let state = sender
  const send: SyncPairingSend = async (type, payload) => {
    const request = tamper ? tamper(`${type}:request`, payload) : payload
    wire.push({ type, request })
    let reply: any = { ok: false, reason: 'no-sender' }
    if (state && type === 'pair-hello') {
      const next = syncSenderHello(state)
      state = next.state
      reply = next.reply
    } else if (state) {
      const next = syncSenderConfirm(state, request)
      state = next.state
      outcomes.push(next.outcome)
      reply = next.reply
    }
    reply = tamper ? tamper(`${type}:reply`, reply) : reply
    wire.push({ type, reply })
    return reply
  }
  return { send, wire, outcomes, state: () => state }
}

describe('sync PIN pairing (CPace + AES-256-GCM / XChaCha20-Poly1305)', () => {
  it('makes uniform 6-digit PINs (with rejection sampling) and validates/formats them', () => {
    for (let i = 0; i < 50; i++) {
      assert.match(generateSyncPin(), /^\d{6}$/)
    }

    const origGetRandomValues = globalThis.crypto.getRandomValues.bind(
      globalThis.crypto,
    )
    let calls = 0
    // 4294000000 is above the largest multiple of 10^6 below 2^32: rejected.
    const scripted = [4_294_000_000, 1_000_042]
    globalThis.crypto.getRandomValues = (<T extends ArrayBufferView>(a: T) => {
      ;(a as unknown as Uint32Array)[0] = scripted[calls++]!
      return a
    }) as typeof globalThis.crypto.getRandomValues
    try {
      assert.equal(generateSyncPin(), '000042')
      assert.equal(calls, 2)
    } finally {
      globalThis.crypto.getRandomValues = origGetRandomValues
    }

    assert.equal(normalizeSyncPin(' 123 456 '), '123456')
    assert.equal(normalizeSyncPin('12345'), null)
    assert.equal(normalizeSyncPin('12345a'), null)
    assert.equal(formatDisplayPin('482910'), '482 910')
    assert.equal(formatDisplayPin('bad'), 'bad')
  })

  for (const cipher of ['aes-256-gcm', 'xchacha20-poly1305'] as SyncPairingCipher[]) {
    it(`delivers the bundle over ${cipher} when both sides use the same PIN, then ends the session`, async () => {
      const sender = createSyncSender(bundle(), { cipher })
      const ch = channel(sender)
      const result = await receiveSyncBundle(sender.pin, ch.send, { cipher })
      assert.deepEqual(result, { ok: true, bundle: bundle() })
      assert.deepEqual(ch.outcomes, ['sent'])
      assert.equal(ch.state(), null)
      // An observer of the channel sees neither the shares nor the PIN.
      const seen = JSON.stringify(ch.wire)
      assert.equal(seen.includes(SHARES[0]!), false)
      assert.equal(seen.includes(sender.pin), false)
    })
  }

  it('supports pure synchronous receiver state-machine steps', () => {
    const sender = createSyncSender(bundle())
    const h = syncSenderHello(sender)
    assert.ok(h.state && h.reply.ok)

    const r1 = syncReceiverCreateConfirm(sender.pin, h.reply)
    assert.ok(r1.ok)

    const c = syncSenderConfirm(h.state, r1.request)
    assert.equal(c.outcome, 'sent')
    assert.ok(c.reply.ok)

    const r2 = syncReceiverDecrypt(r1.pending, c.reply)
    assert.deepEqual(r2, { ok: true, bundle: bundle() })
  })

  it('rejects mismatched protocol domain separators', async () => {
    const sender = createSyncSender(bundle(), { protocol: 'custom-proto-a' })
    const ch = channel(sender)
    const result = await receiveSyncBundle(sender.pin, ch.send, {
      protocol: 'custom-proto-b',
    })
    assert.deepEqual(result, { ok: false, reason: 'pin-mismatch' })
  })

  it('sends no ciphertext for a wrong PIN, and replaces the PIN', async () => {
    const sender = createSyncSender(bundle())
    const wrong = sender.pin === '000000' ? '000001' : '000000'
    const ch = channel(sender)
    const result = await receiveSyncBundle(wrong, ch.send)
    assert.deepEqual(result, { ok: false, reason: 'pin-mismatch' })
    assert.deepEqual(ch.outcomes, ['new-pin'])
    const confirmReply = ch.wire.at(-1) as { reply: Record<string, unknown> }
    assert.deepEqual(confirmReply.reply, { ok: false, reason: 'pin-mismatch' })
    assert.equal(JSON.stringify(ch.wire).includes('ciphertext'), false)
    // The sender shows a new PIN, and that one works.
    const next = ch.state()!
    assert.match(next.pin, /^\d{6}$/)
    assert.equal(next.failures, 1)
    assert.deepEqual(await receiveSyncBundle(next.pin, ch.send), {
      ok: true,
      bundle: bundle(),
    })
  })

  it(`ends the session after ${SYNC_PAIRING_MAX_FAILURES} wrong PINs`, async () => {
    const ch = channel(createSyncSender(bundle()))
    for (let i = 0; i < SYNC_PAIRING_MAX_FAILURES; i++) {
      const pin = ch.state()!.pin === '999999' ? '999998' : '999999'
      await receiveSyncBundle(pin, ch.send)
    }
    assert.deepEqual(ch.outcomes, ['new-pin', 'new-pin', 'ended'])
    assert.equal(ch.state(), null)
    assert.deepEqual(await receiveSyncBundle('123456', ch.send), {
      ok: false,
      reason: 'no-sender',
    })
  })

  it('refuses an expired session', async () => {
    const sender = createSyncSender(
      bundle(),
      Date.now() - SYNC_PAIRING_TTL_MS - 1,
    )
    const ch = channel(sender)
    assert.deepEqual(await receiveSyncBundle(sender.pin, ch.send), {
      ok: false,
      reason: 'expired',
    })
    assert.equal(JSON.stringify(ch.wire).includes('ciphertext'), false)
  })

  it('fails when the transcript is tampered with', async () => {
    const flip = (hex: string) => {
      const bytes = hexToBytes(hex)
      bytes[0]! ^= 1
      return bytesToHex(bytes)
    }
    const cases: Array<[string, (msg: any) => any]> = [
      ['pair-confirm:request', m => ({ ...m, sid: flip(m.sid) })],
      ['pair-confirm:request', m => ({ ...m, Tb: flip(m.Tb) })],
      ['pair-confirm:request', m => ({ ...m, Yb: flip(m.Yb) })],
      ['pair-hello:reply', m => ({ ...m, Ya: flip(m.Ya) })],
      ['pair-confirm:reply', m => ({ ...m, Ta: flip(m.Ta) })],
      ['pair-confirm:reply', m => ({ ...m, nonce: flip(m.nonce) })],
      ['pair-confirm:reply', m => ({ ...m, ciphertext: flip(m.ciphertext) })],
    ]
    for (const [where, change] of cases) {
      const sender = createSyncSender(bundle())
      const ch = channel(sender, (at, msg) =>
        at === where && msg?.ok !== false ? change(msg) : msg,
      )
      const result = await receiveSyncBundle(sender.pin, ch.send)
      assert.equal(result.ok, false)
    }
  })

  it('gives each attempt a fresh session id and key share', () => {
    const sender = createSyncSender(bundle())
    const a = syncSenderHello(sender).reply
    const b = syncSenderHello(sender).reply
    assert.equal(a.ok && b.ok, true)
    if (a.ok && b.ok) {
      assert.notEqual(a.sid, b.sid)
      assert.notEqual(a.Ya, b.Ya)
    }
  })

  describe('attack probes', () => {
    const T0 = '00'.repeat(64)
    const hello = (state: SyncSenderState) => {
      const next = syncSenderHello(state)
      if (!next.reply.ok || !next.state) throw new Error('hello failed')
      return { state: next.state, sid: next.reply.sid, Ya: next.reply.Ya }
    }

    it('a stale or swapped sid is not a guess and leaves the PIN unchanged', () => {
      const h = hello(createSyncSender(bundle()))
      for (const req of [
        { sid: '11'.repeat(16), Yb: h.Ya, Tb: T0 },
        { Yb: h.Ya, Tb: T0 },
      ]) {
        const next = syncSenderConfirm(h.state, req)
        assert.equal(next.outcome, 'stale')
        assert.deepEqual(next.reply, { ok: false, reason: 'stale' })
        assert.equal(next.state, h.state)
        assert.equal(next.state?.pin, h.state.pin)
        assert.equal(next.state?.failures, 0)
      }
    })

    it('the identity point as Yb counts as a wrong PIN', () => {
      const h = hello(createSyncSender(bundle()))
      const next = syncSenderConfirm(h.state, {
        sid: h.sid,
        Yb: '00'.repeat(32),
        Tb: T0,
      })
      assert.equal(next.outcome, 'new-pin')
      assert.deepEqual(next.reply, { ok: false, reason: 'pin-mismatch' })
      assert.equal(next.state?.failures, 1)
      assert.equal(next.state?.attempt, null)
    })

    it('Ya reflected back as Yb counts as a wrong PIN', () => {
      const h = hello(createSyncSender(bundle()))
      const next = syncSenderConfirm(h.state, { sid: h.sid, Yb: h.Ya, Tb: T0 })
      assert.equal(next.outcome, 'new-pin')
      assert.equal(next.reply.ok, false)
    })

    it('a valid (Yb, Tb) for attempt N does not open attempt N+1', async () => {
      let state = createSyncSender(bundle())
      let captured: any
      await receiveSyncBundle(state.pin, async (type, payload) => {
        if (type === 'pair-hello') {
          const n = syncSenderHello(state)
          state = n.state!
          return n.reply
        }
        captured = payload
        return { ok: false, reason: 'failed' }
      })
      const next = hello(state)
      const replayed = syncSenderConfirm(next.state, {
        ...captured,
        sid: next.sid,
      })
      assert.deepEqual(replayed.reply, { ok: false, reason: 'pin-mismatch' })
      assert.equal(JSON.stringify(replayed.reply).includes('ciphertext'), false)
      assert.equal(syncSenderConfirm(next.state, captured).outcome, 'stale')
    })
  })
})
