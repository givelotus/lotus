import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_PAIRING_SCHEME,
  encodePairingQrUri,
  formatManualPairingCode,
  isCrossDevicePairingQr,
  parsePairingCode,
  receiveAccountOverRelay,
  RelayPairingClient,
  sendAccountOverRelay,
  startCrossDevicePairingSession,
  type CrossDevicePairingPhase,
} from '../src/cross-device-pairing.ts'
import { formatDisplayPin } from '../src/sync-pairing.ts'

/**
 * In-memory mock implementing the pairing relay HTTP contract.
 */
function createMockRelayFetch(pathPrefix = '/pairing/v1') {
  let sessionCounter = 0
  const sessions = new Map<
    string,
    {
      nextSeq: number
      messages: Array<{
        seq: number
        role: 'sender' | 'receiver'
        kind: string
        envelope: unknown
      }>
    }
  >()

  const escapedPrefix = pathPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const msgRegex = new RegExp(
    `^${escapedPrefix}/sessions/([0-9a-f]{32})/messages$`,
  )
  const delRegex = new RegExp(`^${escapedPrefix}/sessions/([0-9a-f]{32})$`)

  const mockFetch: typeof fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input))
    const method = (init?.method ?? 'GET').toUpperCase()

    if (method === 'POST' && url.pathname === `${pathPrefix}/sessions`) {
      const sid = (++sessionCounter).toString(16).padStart(32, '0')
      sessions.set(sid, { nextSeq: 1, messages: [] })
      return new Response(
        JSON.stringify({ session_id: sid, expires_in_secs: 120 }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const msgMatch = msgRegex.exec(url.pathname)
    if (msgMatch) {
      const sid = msgMatch[1]!
      const session = sessions.get(sid)
      if (!session) {
        return new Response(JSON.stringify({ error: 'session_not_found' }), {
          status: 404,
        })
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}'))
        const seq = session.nextSeq++
        session.messages.push({
          seq,
          role: body.role,
          kind: body.kind,
          envelope: body.envelope,
        })
        return new Response(JSON.stringify({ ok: true, seq }), {
          status: 202,
        })
      }
      if (method === 'GET') {
        const role = url.searchParams.get('role')
        const after = Number(url.searchParams.get('after') ?? '0')
        const messages = session.messages.filter(
          m => m.role !== role && m.seq > after,
        )
        return new Response(JSON.stringify({ messages }), { status: 200 })
      }
    }

    const delMatch = delRegex.exec(url.pathname)
    if (delMatch && method === 'DELETE') {
      const existed = sessions.delete(delMatch[1]!)
      return new Response(null, { status: existed ? 204 : 404 })
    }

    return new Response(null, { status: 404 })
  }

  return { mockFetch, sessions }
}

describe('cross-device QR + PIN pairing codec and relay transport', () => {
  const sampleSid = '0123456789abcdef0123456789abcdef'

  it('encodes and parses default vase-pair:v1 QR URIs, manual codes, and separate PIN inputs', () => {
    const uri = encodePairingQrUri({
      sessionId: sampleSid,
      pin: '482910',
      host: 'r',
      relayBaseUrl: 'https://relay.lotus.net/',
    })
    assert.ok(uri.startsWith(`${DEFAULT_PAIRING_SCHEME}?`))
    assert.equal(isCrossDevicePairingQr(uri), true)
    assert.deepEqual(parsePairingCode(uri), {
      sessionId: sampleSid,
      pin: '482910',
      scheme: 'vase-pair:v1',
      host: 'r',
      relayBaseUrl: 'https://relay.lotus.net',
    })

    const manual = formatManualPairingCode(sampleSid, '482910')
    assert.deepEqual(parsePairingCode(manual), {
      sessionId: sampleSid,
      pin: '482910',
    })

    assert.deepEqual(parsePairingCode(sampleSid, '482 910'), {
      sessionId: sampleSid,
      pin: '482910',
    })

    assert.equal(formatDisplayPin('482910'), '482 910')
    assert.equal(parsePairingCode('not-a-valid-code'), null)
    assert.equal(parsePairingCode('https://evil.example/phish'), null)
    assert.equal(isCrossDevicePairingQr('https://evil.example/phish'), false)
  })

  it('supports configurable QR URI schemes and multi-scheme parsing', () => {
    const customUri = encodePairingQrUri({
      sessionId: sampleSid,
      pin: '112233',
      host: 's',
      relayBaseUrl: 'https://relay.rapture.app',
      scheme: 'rapture-pair:v1',
    })
    assert.ok(customUri.startsWith('rapture-pair:v1?'))
    // Default parser rejects unknown schemes
    assert.equal(parsePairingCode(customUri), null)
    // Explicit scheme or multi-scheme allowlist accepts it
    assert.deepEqual(
      parsePairingCode(customUri, undefined, {
        scheme: ['vase-pair:v1', 'rapture-pair:v1'],
      }),
      {
        sessionId: sampleSid,
        pin: '112233',
        scheme: 'rapture-pair:v1',
        host: 's',
        relayBaseUrl: 'https://relay.rapture.app',
      },
    )
  })

  it('rejects invalid relay base URLs in RelayPairingClient', () => {
    assert.throws(
      () => new RelayPairingClient('javascript:alert(1)'),
      /Invalid pairing relay base URL/,
    )
    assert.throws(
      () => new RelayPairingClient('https://user:pass@relay.lotus.net'),
      /Invalid pairing relay base URL/,
    )
  })

  it('completes a full CPace + AES-256-GCM encrypted round-trip over the relay and cleans up', async () => {
    const { mockFetch, sessions } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.lotus.net', mockFetch)
    const session = await startCrossDevicePairingSession({ client, host: 'r' })
    assert.ok(session.qrUri.startsWith('vase-pair:v1?'))

    const bundle = {
      version: 1,
      accountAddress: 'xpi1qexampleaddress000000000000000000000000',
      displayName: 'Bob',
      backupShares: ['ms12shareA', 'ms12shareB'],
      settings: {
        chainIdentifier: 'lotus-mainnet',
        appearance: { colorScheme: 'dark', theme: 'lotus', locale: 'en' },
      },
    }

    const senderPhases: CrossDevicePairingPhase[] = []
    const receiverPhases: CrossDevicePairingPhase[] = []

    const [sendResult, recvResult] = await Promise.all([
      sendAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        bundle,
        pollIntervalMs: 5,
        onPhase: p => senderPhases.push(p),
      }),
      receiveAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        pollIntervalMs: 5,
        onPhase: p => receiverPhases.push(p),
      }),
    ])

    assert.deepEqual(sendResult, { ok: true, phase: 'paired' })
    assert.deepEqual(recvResult, { ok: true, bundle })
    assert.ok(senderPhases.includes('verifying'))
    assert.ok(senderPhases.includes('sending'))
    assert.equal(senderPhases.at(-1), 'paired')
    assert.equal(receiverPhases.at(-1), 'paired')
    // Session was deleted immediately on completion
    assert.equal(sessions.has(session.sessionId), false)
  })

  it('supports custom relay pathPrefix and XChaCha20-Poly1305 cipher', async () => {
    const { mockFetch } = createMockRelayFetch('/api/sync-pair')
    const client = new RelayPairingClient('https://relay.lotus.net', {
      fetchImpl: mockFetch,
      pathPrefix: '/api/sync-pair/',
    })
    const session = await startCrossDevicePairingSession({
      client,
      host: 's',
      scheme: 'custom-pair:v1',
    })
    const bundle = { displayName: 'Carol', backupShares: ['ms12shareC'] }

    const [sendResult, recvResult] = await Promise.all([
      sendAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        bundle,
        cipher: 'xchacha20-poly1305',
        pollIntervalMs: 5,
      }),
      receiveAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        cipher: 'xchacha20-poly1305',
        pollIntervalMs: 5,
      }),
    ])

    assert.deepEqual(sendResult, { ok: true, phase: 'paired' })
    assert.deepEqual(recvResult, { ok: true, bundle })
  })

  it('rejects a wrong PIN without leaking ciphertext and rotates the sender PIN', async () => {
    const { mockFetch } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.lotus.net', mockFetch)
    const session = await startCrossDevicePairingSession({ client, host: 's' })
    const wrongPin = session.pin === '000000' ? '111111' : '000000'

    const senderAbort = new AbortController()
    let rotatedPin = ''
    const sendPromise = sendAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
      bundle: { backupShares: ['s1', 's2'] },
      pollIntervalMs: 5,
      signal: senderAbort.signal,
      onNewPin: next => {
        rotatedPin = next
        senderAbort.abort()
      },
    })

    const recvResult = await receiveAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: wrongPin,
      pollIntervalMs: 5,
    })

    const sendResult = await sendPromise
    assert.deepEqual(recvResult, { ok: false, reason: 'pin-mismatch' })
    assert.equal(sendResult.phase, 'cancelled')
    assert.match(rotatedPin, /^\d{6}$/)
  })

  it('reports expired when the relay returns 404 for an unknown or expired session', async () => {
    const { mockFetch } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.lotus.net', mockFetch)
    const result = await receiveAccountOverRelay({
      client,
      sessionId: 'ffffffffffffffffffffffffffffffff',
      pin: '123456',
      pollIntervalMs: 5,
    })
    assert.deepEqual(result, { ok: false, reason: 'expired' })
  })
})
