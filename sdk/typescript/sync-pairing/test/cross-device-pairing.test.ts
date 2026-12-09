import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  encodePairingQrUri,
  encodeUniversalPairUrl,
  formatManualPairingCode,
  isCrossDevicePairingQr,
  isUniversalPairUrl,
  parsePairingCode,
  parsePairingCodeResult,
  parseUniversalPairUrl,
  receiveAccountOverRelay,
  RelayPairingClient,
  sendAccountOverRelay,
  startCrossDevicePairingSession,
  type CrossDevicePairingPhase,
} from '../src/cross-device-pairing.ts'
import { formatDisplayPin } from '../src/sync-pairing.ts'

const VASE_SCHEME = 'vase-pair/v1'
const OTHER_SCHEME = 'frank-pair/v1'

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

  it('encodes and parses domain-separated QR URIs, manual codes, and separate PIN inputs', () => {
    const uri = encodePairingQrUri({
      scheme: VASE_SCHEME,
      sessionId: sampleSid,
      pin: '482910',
      host: 'r',
      relayBaseUrl: 'https://relay.lotus.net/',
    })
    assert.ok(uri.startsWith(`${VASE_SCHEME}?`))
    assert.equal(isCrossDevicePairingQr(uri, { scheme: VASE_SCHEME }), true)
    assert.deepEqual(parsePairingCode(uri, { scheme: VASE_SCHEME }), {
      sessionId: sampleSid,
      pin: '482910',
      scheme: VASE_SCHEME,
      host: 'r',
      relayBaseUrl: 'https://relay.lotus.net',
    })

    const manual = formatManualPairingCode(sampleSid, '482910')
    assert.deepEqual(parsePairingCode(manual, { scheme: VASE_SCHEME }), {
      sessionId: sampleSid,
      pin: '482910',
    })

    assert.deepEqual(
      parsePairingCode(sampleSid, {
        scheme: VASE_SCHEME,
        separatePin: '482 910',
      }),
      {
        sessionId: sampleSid,
        pin: '482910',
      },
    )

    assert.equal(formatDisplayPin('482910'), '482 910')
    assert.equal(parsePairingCode('not-a-valid-code', { scheme: VASE_SCHEME }), null)
    assert.equal(
      parsePairingCode('https://evil.example/phish', { scheme: VASE_SCHEME }),
      null,
    )
    assert.equal(
      isCrossDevicePairingQr('https://evil.example/phish', { scheme: VASE_SCHEME }),
      false,
    )
  })

  it('immediately rejects cross-app QR URIs (vase-pair/v1 vs frank-pair/v1) with domain-mismatch', () => {
    const vaseUri = encodePairingQrUri({
      scheme: VASE_SCHEME,
      sessionId: sampleSid,
      pin: '112233',
      host: 's',
      relayBaseUrl: 'https://relay.lotus.net',
    })
    const otherUri = encodePairingQrUri({
      scheme: OTHER_SCHEME,
      sessionId: sampleSid,
      pin: '112233',
      host: 's',
      relayBaseUrl: 'https://relay.lotus.net',
    })

    const vaseScanningOther = parsePairingCodeResult(otherUri, {
      scheme: VASE_SCHEME,
    })
    assert.equal(vaseScanningOther.ok, false)
    assert.equal(vaseScanningOther.reason, 'domain-mismatch')
    if (vaseScanningOther.reason === 'domain-mismatch') {
      assert.equal(vaseScanningOther.expectedScheme, VASE_SCHEME)
      assert.equal(vaseScanningOther.actualScheme, OTHER_SCHEME)
      assert.match(vaseScanningOther.message, /domain mismatch/i)
    }

    const otherScanningVase = parsePairingCodeResult(vaseUri, {
      scheme: OTHER_SCHEME,
    })
    assert.equal(otherScanningVase.ok, false)
    assert.equal(otherScanningVase.reason, 'domain-mismatch')
    assert.equal(parsePairingCode(otherUri, { scheme: VASE_SCHEME }), null)
    assert.equal(isCrossDevicePairingQr(otherUri, { scheme: VASE_SCHEME }), false)
  })

  it('rejects empty or malformed schemes and invalid relay base URLs', () => {
    assert.throws(
      () =>
        encodePairingQrUri({
          scheme: '',
          sessionId: sampleSid,
          pin: '123456',
          host: 'r',
        }),
      /Invalid pairing QR URI scheme/,
    )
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
    const session = await startCrossDevicePairingSession({
      client,
      host: 'r',
      scheme: VASE_SCHEME,
    })
    assert.ok(session.qrUri.startsWith(`${VASE_SCHEME}?`))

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
        appDomain: VASE_SCHEME,
        pollIntervalMs: 5,
        onPhase: p => senderPhases.push(p),
      }),
      receiveAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        appDomain: VASE_SCHEME,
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

  it('rejects cross-app manual PIN pairing over the relay when sender and receiver appDomains differ', async () => {
    const { mockFetch } = createMockRelayFetch()
    const client = new RelayPairingClient('https://relay.lotus.net', mockFetch)
    const session = await startCrossDevicePairingSession({
      client,
      host: 's',
      scheme: VASE_SCHEME,
    })

    const senderAbort = new AbortController()
    const sendPromise = sendAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
      bundle: { backupShares: ['ms12secret'] },
      appDomain: VASE_SCHEME,
      pollIntervalMs: 5,
      signal: senderAbort.signal,
      onNewPin: () => senderAbort.abort(),
    })

    const recvResult = await receiveAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin, // exact same 6-digit PIN, different appDomain!
      appDomain: OTHER_SCHEME,
      pollIntervalMs: 5,
    })

    await sendPromise
    assert.deepEqual(recvResult, { ok: false, reason: 'pin-mismatch' })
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
      scheme: 'vase-pair:v1',
    })
    const bundle = { displayName: 'Carol', backupShares: ['ms12shareC'] }

    const [sendResult, recvResult] = await Promise.all([
      sendAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        bundle,
        appDomain: 'vase-pair:v1',
        cipher: 'xchacha20-poly1305',
        pollIntervalMs: 5,
      }),
      receiveAccountOverRelay({
        client,
        sessionId: session.sessionId,
        pin: session.pin,
        appDomain: 'vase-pair:v1',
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
    const session = await startCrossDevicePairingSession({
      client,
      host: 's',
      scheme: VASE_SCHEME,
    })
    const wrongPin = session.pin === '000000' ? '111111' : '000000'

    const senderAbort = new AbortController()
    let rotatedPin = ''
    const sendPromise = sendAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
      bundle: { backupShares: ['s1', 's2'] },
      appDomain: VASE_SCHEME,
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
      appDomain: VASE_SCHEME,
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
      appDomain: VASE_SCHEME,
      pollIntervalMs: 5,
    })
    assert.deepEqual(result, { ok: false, reason: 'expired' })
  })

  it('encodes and parses zero-secret https://xpi.cash/p short pairing URLs compatible with Dart Vase', () => {
    const defaultUrl = encodeUniversalPairUrl({
      sessionId: sampleSid,
      bouncerUrl: 'https://wallet.lotus.net',
    })
    assert.equal(defaultUrl, `https://xpi.cash/p?v=1&s=${sampleSid}`)
    assert.equal(isUniversalPairUrl(defaultUrl), true)
    assert.deepEqual(parseUniversalPairUrl(defaultUrl), {
      ok: true,
      value: { sessionId: sampleSid },
    })

    const customUrl = encodeUniversalPairUrl({
      sessionId: sampleSid,
      bouncerUrl: 'https://pair.example.org/',
    })
    assert.equal(
      customUrl,
      `https://xpi.cash/p?v=1&s=${sampleSid}&b=https%3A%2F%2Fpair.example.org`,
    )
    assert.deepEqual(parseUniversalPairUrl(customUrl), {
      ok: true,
      value: {
        sessionId: sampleSid,
        relayBaseUrl: 'https://pair.example.org',
      },
    })

    // Long universal link form with scheme and session params
    const longLink = `https://wallet.lotus.net/pair?v=1&scheme=${encodeURIComponent(VASE_SCHEME)}&session=${sampleSid}&bouncer=https%3A%2F%2Fpair.example.org`
    assert.equal(isUniversalPairUrl(longLink), true)
    assert.deepEqual(
      parsePairingCodeResult(longLink, { scheme: VASE_SCHEME, separatePin: '482 910' }),
      {
        ok: true,
        value: {
          sessionId: sampleSid,
          pin: '482910',
          scheme: VASE_SCHEME,
          relayBaseUrl: 'https://pair.example.org',
        },
      },
    )

    // Rejects any secret/PIN embedded in universal link URL
    const withPin = `https://xpi.cash/p?v=1&s=${sampleSid}&p=123456`
    const secretRes = parseUniversalPairUrl(withPin)
    assert.equal(secretRes.ok, false)
    assert.equal(secretRes.reason, 'secret-in-url')
    assert.equal(
      parsePairingCodeResult(withPin, { scheme: VASE_SCHEME, separatePin: '123456' }).ok,
      false,
    )

    // Rejects mismatched scheme parameter
    const wrongScheme = `https://xpi.cash/p?v=1&s=${sampleSid}&scheme=other-app:v1`
    const mismatch = parseUniversalPairUrl(wrongScheme, { scheme: VASE_SCHEME })
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.reason, 'domain-mismatch')
  })
})
