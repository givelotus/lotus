import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { gcm } from '@noble/ciphers/aes.js'
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import {
  buildBundleAad,
  createSyncSender,
  deriveBundleKey,
  formatDisplayPin,
  generateSyncPin,
  normalizeSyncPin,
  receiveSyncBundle,
  requireAppDomain,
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

const VASE_DOMAIN = 'vase-pair/v1'
const OTHER_DOMAIN = 'frank-pair/v1'
const SHARES = ['ms12lotusshareone', 'ms12lotussharetwo']
const bundle = () => ({ displayName: 'Ann', backupShares: [...SHARES] })

/**
 * Wires a receiver to a sender state held here, recording every message on the
 * channel so a test can check what an observer of it would see.
 */
type WireMsg = Record<string, string | boolean | undefined> & {
  sid?: string
  Tb?: string
  Yb?: string
  Ya?: string
  Ta?: string
  nonce?: string
  ciphertext?: string
  ok?: boolean
  reason?: string
}

function channel(
  sender: SyncSenderState | null,
  tamper?: (type: string, msg: WireMsg) => WireMsg,
) {
  const wire: unknown[] = []
  const outcomes: string[] = []
  let state = sender
  const send: SyncPairingSend = async (type, payload) => {
    const request = tamper
      ? tamper(`${type}:request`, payload as WireMsg)
      : payload
    wire.push({ type, request })
    let reply: WireMsg = { ok: false, reason: 'no-sender' }
    if (state && type === 'pair-hello') {
      const next = syncSenderHello(state)
      state = next.state
      reply = next.reply as WireMsg
    } else if (state) {
      const next = syncSenderConfirm(
        state,
        request as Parameters<typeof syncSenderConfirm>[1],
      )
      state = next.state
      outcomes.push(next.outcome)
      reply = next.reply as WireMsg
    }
    reply = tamper ? tamper(`${type}:reply`, reply) : reply
    wire.push({ type, reply })
    return reply as Awaited<ReturnType<SyncPairingSend>>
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

  it('requires a valid non-empty appDomain with no silent cross-app default', () => {
    assert.throws(() => requireAppDomain(''), /Invalid appDomain/)
    assert.throws(() => requireAppDomain('   '), /Invalid appDomain/)
    assert.throws(() => requireAppDomain('bad|domain'), /Invalid appDomain/)
    assert.throws(() => requireAppDomain('bad domain'), /Invalid appDomain/)
    assert.throws(
      () => createSyncSender(bundle(), { appDomain: '' }),
      /Invalid appDomain/,
    )
  })

  for (const cipher of ['aes-256-gcm', 'xchacha20-poly1305'] as SyncPairingCipher[]) {
    it(`delivers the bundle over ${cipher} when both sides use the same PIN and appDomain, then ends the session`, async () => {
      const sender = createSyncSender(bundle(), {
        appDomain: VASE_DOMAIN,
        cipher,
      })
      const ch = channel(sender)
      const result = await receiveSyncBundle(sender.pin, ch.send, {
        appDomain: VASE_DOMAIN,
        cipher,
      })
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
    const sender = createSyncSender(bundle(), { appDomain: VASE_DOMAIN })
    const h = syncSenderHello(sender)
    assert.ok(h.state && h.reply.ok)

    const r1 = syncReceiverCreateConfirm(sender.pin, h.reply, {
      appDomain: VASE_DOMAIN,
    })
    assert.ok(r1.ok)

    const c = syncSenderConfirm(h.state, r1.request)
    assert.equal(c.outcome, 'sent')
    assert.ok(c.reply.ok)

    const r2 = syncReceiverDecrypt(r1.pending, c.reply)
    assert.deepEqual(r2, { ok: true, bundle: bundle() })
  })

  it('rejects cross-app pairing (vase-pair/v1 vs frank-pair/v1) in both CPace handshake and HKDF/AES-GCM verification', async () => {
    // 1. End-to-end handshake with identical 6-digit PIN across different appDomains fails closed with zero ciphertext
    const sender = createSyncSender(bundle(), { appDomain: VASE_DOMAIN })
    const ch = channel(sender)
    const result = await receiveSyncBundle(sender.pin, ch.send, {
      appDomain: OTHER_DOMAIN,
    })
    assert.deepEqual(result, { ok: false, reason: 'pin-mismatch' })
    assert.equal(JSON.stringify(ch.wire).includes('ciphertext'), false)

    // 2. Direct HKDF key derivation + AES-256-GCM AAD domain separation check:
    // Even if an attacker held identical (sid, isk, Ya, Yb), different appDomains
    // produce distinct HKDF keys and distinct AADs so AES-GCM decryption fails closed.
    const sid = randomBytes(16)
    const isk = randomBytes(64)
    const Ya = randomBytes(32)
    const Yb = randomBytes(32)
    const nonce = randomBytes(12)
    const plaintext = utf8ToBytes(JSON.stringify(bundle()))

    const keyVase = deriveBundleKey(VASE_DOMAIN, sid, isk)
    const keyOther = deriveBundleKey(OTHER_DOMAIN, sid, isk)
    assert.notEqual(bytesToHex(keyVase), bytesToHex(keyOther))

    const aadVase = buildBundleAad(VASE_DOMAIN, sid, Ya, Yb)
    const aadOther = buildBundleAad(OTHER_DOMAIN, sid, Ya, Yb)
    assert.notEqual(bytesToHex(aadVase), bytesToHex(aadOther))

    const ct = gcm(keyVase, nonce, aadVase).encrypt(plaintext)
    // Wrong HKDF key + wrong AAD fails
    assert.throws(() => gcm(keyOther, nonce, aadOther).decrypt(ct))
    // Even with the right key, wrong AAD fails
    assert.throws(() => gcm(keyVase, nonce, aadOther).decrypt(ct))
    // Even with the right AAD, wrong HKDF key fails
    assert.throws(() => gcm(keyOther, nonce, aadVase).decrypt(ct))
    // Matching appDomain succeeds
    assert.deepEqual(gcm(keyVase, nonce, aadVase).decrypt(ct), plaintext)
  })

  it('sends no ciphertext for a wrong PIN, and replaces the PIN', async () => {
    const sender = createSyncSender(bundle(), { appDomain: VASE_DOMAIN })
    const wrong = sender.pin === '000000' ? '000001' : '000000'
    const ch = channel(sender)
    const result = await receiveSyncBundle(wrong, ch.send, {
      appDomain: VASE_DOMAIN,
    })
    assert.deepEqual(result, { ok: false, reason: 'pin-mismatch' })
    assert.deepEqual(ch.outcomes, ['new-pin'])
    const confirmReply = ch.wire.at(-1) as { reply: Record<string, unknown> }
    assert.deepEqual(confirmReply.reply, { ok: false, reason: 'pin-mismatch' })
    assert.equal(JSON.stringify(ch.wire).includes('ciphertext'), false)
    // The sender shows a new PIN, and that one works.
    const next = ch.state()!
    assert.match(next.pin, /^\d{6}$/)
    assert.equal(next.failures, 1)
    assert.deepEqual(
      await receiveSyncBundle(next.pin, ch.send, { appDomain: VASE_DOMAIN }),
      {
        ok: true,
        bundle: bundle(),
      },
    )
  })

  it(`ends the session after ${SYNC_PAIRING_MAX_FAILURES} wrong PINs`, async () => {
    const ch = channel(createSyncSender(bundle(), { appDomain: VASE_DOMAIN }))
    for (let i = 0; i < SYNC_PAIRING_MAX_FAILURES; i++) {
      const pin = ch.state()!.pin === '999999' ? '999998' : '999999'
      await receiveSyncBundle(pin, ch.send, { appDomain: VASE_DOMAIN })
    }
    assert.deepEqual(ch.outcomes, ['new-pin', 'new-pin', 'ended'])
    assert.equal(ch.state(), null)
    assert.deepEqual(
      await receiveSyncBundle('123456', ch.send, { appDomain: VASE_DOMAIN }),
      {
        ok: false,
        reason: 'no-sender',
      },
    )
  })

  it('refuses an expired session', async () => {
    const sender = createSyncSender(bundle(), {
      appDomain: VASE_DOMAIN,
      now: Date.now() - SYNC_PAIRING_TTL_MS - 1,
    })
    const ch = channel(sender)
    assert.deepEqual(
      await receiveSyncBundle(sender.pin, ch.send, { appDomain: VASE_DOMAIN }),
      {
        ok: false,
        reason: 'expired',
      },
    )
    assert.equal(JSON.stringify(ch.wire).includes('ciphertext'), false)
  })

  it('fails when the transcript is tampered with', async () => {
    const flip = (hex: string) => {
      const bytes = hexToBytes(hex)
      bytes[0]! ^= 1
      return bytesToHex(bytes)
    }
    const cases: Array<[string, (msg: WireMsg) => WireMsg]> = [
      ['pair-confirm:request', m => ({ ...m, sid: flip(m.sid!) })],
      ['pair-confirm:request', m => ({ ...m, Tb: flip(m.Tb!) })],
      ['pair-confirm:request', m => ({ ...m, Yb: flip(m.Yb!) })],
      ['pair-hello:reply', m => ({ ...m, Ya: flip(m.Ya!) })],
      ['pair-confirm:reply', m => ({ ...m, Ta: flip(m.Ta!) })],
      ['pair-confirm:reply', m => ({ ...m, nonce: flip(m.nonce!) })],
      ['pair-confirm:reply', m => ({ ...m, ciphertext: flip(m.ciphertext!) })],
    ]
    for (const [where, change] of cases) {
      const sender = createSyncSender(bundle(), { appDomain: VASE_DOMAIN })
      const ch = channel(sender, (at, msg) =>
        at === where && msg?.ok !== false ? change(msg) : msg,
      )
      const result = await receiveSyncBundle(sender.pin, ch.send, {
        appDomain: VASE_DOMAIN,
      })
      assert.equal(result.ok, false)
    }
  })

  it('gives each attempt a fresh session id and key share', () => {
    const sender = createSyncSender(bundle(), { appDomain: VASE_DOMAIN })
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
      const h = hello(createSyncSender(bundle(), { appDomain: VASE_DOMAIN }))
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
      const h = hello(createSyncSender(bundle(), { appDomain: VASE_DOMAIN }))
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
      const h = hello(createSyncSender(bundle(), { appDomain: VASE_DOMAIN }))
      const next = syncSenderConfirm(h.state, { sid: h.sid, Yb: h.Ya, Tb: T0 })
      assert.equal(next.outcome, 'new-pin')
      assert.equal(next.reply.ok, false)
    })

    it('a valid (Yb, Tb) for attempt N does not open attempt N+1', async () => {
      let state = createSyncSender(bundle(), { appDomain: VASE_DOMAIN })
      let captured: Parameters<typeof syncSenderConfirm>[1] | undefined
      await receiveSyncBundle(
        state.pin,
        async (type, payload) => {
          if (type === 'pair-hello') {
            const n = syncSenderHello(state)
            state = n.state!
            return n.reply
          }
          captured = payload
          return { ok: false, reason: 'failed' }
        },
        { appDomain: VASE_DOMAIN },
      )
      const next = hello(state)
      const replayed = syncSenderConfirm(next.state, {
        ...captured!,
        sid: next.sid,
      })
      assert.deepEqual(replayed.reply, { ok: false, reason: 'pin-mismatch' })
      assert.equal(JSON.stringify(replayed.reply).includes('ciphertext'), false)
      assert.equal(syncSenderConfirm(next.state, captured!).outcome, 'stale')
    })
  })
})
