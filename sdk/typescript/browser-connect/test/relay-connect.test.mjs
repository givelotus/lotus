import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_TESTNET_CAIP2,
  DIRECTION_D2W,
  DIRECTION_W2D,
  MessagePortTransport,
  RelayCryptoError,
  RelayTransport,
  ReplayWindow,
  authenticate,
  base64UrlDecode,
  base64UrlEncode,
  buildRelayPairingUri,
  bytesToHex,
  callContract,
  checkSessionAllowanceScope,
  computeRelayAckAuth,
  computeX25519SharedSecret,
  connectWallet,
  createSessionFromTransport,
  decryptRelayEnvelope,
  derivePairingKeys,
  deriveSessionKeys,
  encryptRelayEnvelope,
  formatUtcTimestamp,
  generateSymKey,
  getX25519PublicKey,
  hexToBytes,
  padPlaintext,
  parseRelayPairingUri,
  pay,
  ratchetDirectionalKey,
  unpadPlaintext,
  unverifiedRelayedOrigin,
  utf8Bytes,
  validateRelayUrl,
} from '../dist/index.js'
import {
  browserAttestedOrigin,
  domainAttestedOrigin,
  handleAuthRequest,
  memoryGrantStore,
} from '../dist/wallet-entry.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const vectorsPath = resolve(__dirname, '../../../../docs/lotus/wallet-relay-connect-vectors.json')
const VECTORS = JSON.parse(readFileSync(vectorsPath, 'utf8'))

/**
 * In-memory mock blind relay broker + WebSocket pair for testing
 * `RelayTransport` end-to-end without network I/O.
 */
class MockRelayBroker {
  constructor() {
    /** @type {Map<string, Set<MockRelaySocket>>} */
    this.subs = new Map()
    /** @type {Array<Record<string, unknown>>} */
    this.frames = []
    this.seq = 0
  }

  createSocket() {
    const socket = new MockRelaySocket(this)
    queueMicrotask(() => {
      if (socket.readyState === 0) {
        socket.readyState = 1
        socket.onopen?.({})
      }
    })
    return socket
  }

  handleClientFrame(socket, frame) {
    this.frames.push(frame)
    if (frame.type === 'subscribe') {
      let set = this.subs.get(frame.topic)
      if (!set) {
        set = new Set()
        this.subs.set(frame.topic, set)
      }
      set.add(socket)
      socket.deliver({ type: 'ok', id: frame.id })
    } else if (frame.type === 'unsubscribe') {
      this.subs.get(frame.topic)?.delete(socket)
      socket.deliver({ type: 'ok', id: frame.id })
    } else if (frame.type === 'publish') {
      this.seq += 1
      const relaySeq = this.seq
      socket.deliver({ type: 'ok', id: frame.id, relaySeq })
      const subscribers = this.subs.get(frame.topic)
      if (subscribers) {
        for (const sub of subscribers) {
          sub.deliver({
            type: 'message',
            topic: frame.topic,
            relaySeq,
            payload: frame.payload,
            publishedAt: Date.now(),
          })
        }
      }
    } else if (frame.type === 'ping') {
      socket.deliver({ type: 'pong', ts: frame.ts })
    }
  }

  /** Inject an arbitrary wire envelope directly to all subscribers of `topic`. */
  injectMessage(topic, wireEnvelopeBytes) {
    this.seq += 1
    const relaySeq = this.seq
    const subscribers = this.subs.get(topic)
    if (subscribers) {
      for (const sub of subscribers) {
        sub.deliver({
          type: 'message',
          topic,
          relaySeq,
          payload: base64UrlEncode(wireEnvelopeBytes),
          publishedAt: Date.now(),
        })
      }
    }
    return relaySeq
  }

  disconnect(socket) {
    for (const set of this.subs.values()) {
      set.delete(socket)
    }
  }
}

class MockRelaySocket {
  constructor(broker) {
    this.broker = broker
    this.readyState = 0
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.onclose = null
  }

  send(data) {
    if (this.readyState !== 1) return
    const frame = JSON.parse(data)
    queueMicrotask(() => {
      this.broker.handleClientFrame(this, frame)
    })
  }

  deliver(frame) {
    if (this.readyState !== 1) return
    queueMicrotask(() => {
      if (this.readyState === 1) {
        this.onmessage?.({ data: JSON.stringify(frame) })
      }
    })
  }

  close(code = 1000, reason = 'closed') {
    if (this.readyState === 3) return
    this.readyState = 3
    this.broker.disconnect(this)
    this.onclose?.({ code, reason })
  }
}

describe('lotus-relay/v1 deterministic test vectors (docs/lotus/wallet-relay-connect-vectors.json)', () => {
  it('matches every byte of pairing, X25519 handshake, HKDF key schedule, SAS, ratchet, and AES-256-GCM envelope', async () => {
    const symKey = hexToBytes(VECTORS.pairing.symKeyHex)
    assert.equal(base64UrlEncode(symKey), VECTORS.pairing.symKeyBase64Url)

    const pairingUri = buildRelayPairingUri({
      symKey,
      relayHost: VECTORS.pairing.relayHost,
    })
    assert.equal(pairingUri, VECTORS.pairing.pairingUri)

    const parsedUri = parseRelayPairingUri(pairingUri)
    assert.equal(parsedUri.version, 1)
    assert.equal(bytesToHex(parsedUri.symKey), VECTORS.pairing.symKeyHex)
    assert.equal(parsedUri.relayHost, VECTORS.pairing.relayHost)
    assert.equal(parsedUri.relayOrigin, VECTORS.pairing.relayOrigin)
    assert.equal(parsedUri.isDefaultRelay, true)

    const pairingKeys = derivePairingKeys(symKey)
    assert.equal(pairingKeys.pairTopic, VECTORS.pairing.pairTopic)
    assert.equal(bytesToHex(pairingKeys.kPairD2W), VECTORS.pairing.kPairD2WHex)
    assert.equal(bytesToHex(pairingKeys.kPairW2D), VECTORS.pairing.kPairW2DHex)
    assert.equal(bytesToHex(pairingKeys.kPairRelayAuth), VECTORS.pairing.kPairRelayAuthHex)

    const dappPriv = hexToBytes(VECTORS.handshake.dappPrivHex)
    const walletPriv = hexToBytes(VECTORS.handshake.walletPrivHex)
    const dappPub = getX25519PublicKey(dappPriv)
    const walletPub = getX25519PublicKey(walletPriv)
    assert.equal(bytesToHex(dappPub), VECTORS.handshake.dappPubHex)
    assert.equal(bytesToHex(walletPub), VECTORS.handshake.walletPubHex)

    const ssDapp = computeX25519SharedSecret(dappPriv, walletPub)
    const ssWallet = computeX25519SharedSecret(walletPriv, dappPub)
    assert.equal(bytesToHex(ssDapp), VECTORS.handshake.sharedSecretHex)
    assert.equal(bytesToHex(ssWallet), VECTORS.handshake.sharedSecretHex)

    const schedule = deriveSessionKeys({
      symKey,
      sharedSecret: ssDapp,
      pairTopicBytes: pairingKeys.pairTopicBytes,
      dappPub,
      walletPub,
      relayOrigin: VECTORS.pairing.relayOrigin,
      claimedOrigin: VECTORS.pairing.claimedOrigin,
    })
    assert.equal(bytesToHex(schedule.transcriptInput), VECTORS.handshake.transcriptInputHex)
    assert.equal(bytesToHex(schedule.transcriptHash), VECTORS.handshake.transcriptHashHex)
    assert.equal(bytesToHex(schedule.prk), VECTORS.handshake.prkHex)
    assert.equal(schedule.sessionTopic, VECTORS.handshake.sessionTopic)
    assert.equal(bytesToHex(schedule.kD2W), VECTORS.handshake.kD2WHex)
    assert.equal(bytesToHex(schedule.kW2D), VECTORS.handshake.kW2DHex)
    assert.equal(bytesToHex(schedule.kSas), VECTORS.handshake.kSasHex)
    assert.equal(schedule.sasCode, VECTORS.handshake.sasCode)
    assert.equal(bytesToHex(schedule.kRelayAuth), VECTORS.handshake.kRelayAuthHex)

    const kD2WEpoch1 = ratchetDirectionalKey({
      currentKey: schedule.kD2W,
      sessionTopicBytes: schedule.sessionTopicBytes,
      direction: VECTORS.ratchet.direction,
      nextEpoch: VECTORS.ratchet.toEpoch,
    })
    assert.equal(bytesToHex(kD2WEpoch1), VECTORS.ratchet.kD2WEpoch1Hex)

    const plaintextBytes = utf8Bytes(VECTORS.encryption.plaintextJson)
    assert.equal(bytesToHex(plaintextBytes), VECTORS.encryption.plaintextUtf8Hex)

    const encrypted = await encryptRelayEnvelope({
      key: schedule.kD2W,
      topicBytes: schedule.sessionTopicBytes,
      direction: VECTORS.encryption.direction,
      epoch: VECTORS.encryption.epoch,
      seq: VECTORS.encryption.seq,
      plaintext: plaintextBytes,
    })
    assert.equal(encrypted.paddedPlaintext.length, VECTORS.encryption.paddedPlaintextLen)
    assert.equal(bytesToHex(encrypted.paddedPlaintext), VECTORS.encryption.paddedPlaintextHex)
    assert.equal(bytesToHex(encrypted.nonce), VECTORS.encryption.nonceHex)
    assert.equal(bytesToHex(encrypted.aad), VECTORS.encryption.aadHex)
    assert.equal(bytesToHex(encrypted.ciphertextAndTag), VECTORS.encryption.ciphertextAndTagHex)
    assert.equal(bytesToHex(encrypted.wireEnvelope), VECTORS.encryption.wireEnvelopeHex)
    assert.equal(encrypted.wireEnvelopeBase64Url, VECTORS.encryption.wireEnvelopeBase64Url)

    const decrypted = await decryptRelayEnvelope({
      key: schedule.kD2W,
      topicBytes: schedule.sessionTopicBytes,
      expectedDirection: VECTORS.encryption.direction,
      wireEnvelope: base64UrlDecode(VECTORS.encryption.wireEnvelopeBase64Url),
    })
    assert.equal(decrypted.epoch, VECTORS.encryption.epoch)
    assert.equal(decrypted.seq, BigInt(VECTORS.encryption.seq))
    assert.equal(new TextDecoder().decode(decrypted.plaintext), VECTORS.encryption.plaintextJson)
  })
})

describe('lotus-relay/v1 negative security tests', () => {
  it('aborts on low-order X25519 peer public keys (all-zero shared secret)', () => {
    const priv = hexToBytes(VECTORS.handshake.dappPrivHex)
    const lowOrderPoints = [
      new Uint8Array(32), // 0
      Uint8Array.from([1, ...new Array(31).fill(0)]), // 1
      hexToBytes('e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800'),
      hexToBytes('5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157'),
    ]
    for (const point of lowOrderPoints) {
      assert.throws(
        () => computeX25519SharedSecret(priv, point),
        err => err instanceof RelayCryptoError && err.code === 'LOW_ORDER_POINT',
      )
    }
  })

  it('rejects reflected envelopes (wrong direction byte) and tampered padding', async () => {
    const key = hexToBytes(VECTORS.handshake.kD2WHex)
    const topicBytes = hexToBytes(VECTORS.handshake.sessionTopic)
    const encrypted = await encryptRelayEnvelope({
      key,
      topicBytes,
      direction: DIRECTION_D2W,
      epoch: 0,
      seq: 1n,
      plaintext: utf8Bytes('{"hello":"world"}'),
    })

    await assert.rejects(
      () =>
        decryptRelayEnvelope({
          key,
          topicBytes,
          expectedDirection: DIRECTION_W2D,
          wireEnvelope: encrypted.wireEnvelope,
        }),
      err => err instanceof RelayCryptoError && err.code === 'DIRECTION_MISMATCH',
    )

    // Non-zero trailing padding byte rejected
    const padded = padPlaintext(utf8Bytes('abc'))
    assert.equal(padded.length, 256)
    padded[padded.length - 1] = 0x01
    assert.throws(
      () => unpadPlaintext(padded),
      err => err instanceof RelayCryptoError && err.code === 'INVALID_PADDING',
    )
  })

  it('enforces 64-bit sliding replay window and detects duplicate-seq key cloning', () => {
    const win = new ReplayWindow()
    const envA = Uint8Array.from([1, 2, 3, 4])
    const envB = Uint8Array.from([1, 2, 3, 5])

    assert.equal(win.checkBeforeDecrypt(0, 10n, envA), 'accept')
    win.commitAccepted(0, 10n, envA)

    // Identical redelivery is benign deduplication
    assert.equal(win.checkBeforeDecrypt(0, 10n, envA), 'duplicate_identical')
    // Conflicting ciphertext for same (epoch, seq) triggers kill switch
    assert.equal(win.checkBeforeDecrypt(0, 10n, envB), 'kill_conflict')

    // Advance highestSeq to 100
    assert.equal(win.checkBeforeDecrypt(0, 100n, envA), 'accept')
    win.commitAccepted(0, 100n, envA)

    // seq <= 100 - 64 = 36 is rejected as replay
    assert.equal(win.checkBeforeDecrypt(0, 36n, envA), 'reject_replay')
    assert.equal(win.checkBeforeDecrypt(0, 10n, envA), 'reject_replay')
    // seq = 37 is still within the 64-message window
    assert.equal(win.checkBeforeDecrypt(0, 37n, envA), 'accept')
  })

  it('rejects SSRF, non-TLS ws://, RFC1918, link-local, CGNAT, and raw IP relay URLs', () => {
    const rejected = [
      'ws://relay.lotus.net/api/v1/relay/ws',
      'http://relay.lotus.net',
      'https://relay.lotus.net',
      'ws://localhost:8787/api/v1/relay/ws', // without allowInsecureLocalhost
      'wss://127.0.0.1/api/v1/relay/ws',
      'wss://10.0.0.5/api/v1/relay/ws',
      'wss://172.16.0.1/api/v1/relay/ws',
      'wss://192.168.1.10/api/v1/relay/ws',
      'wss://169.254.169.254/latest/meta-data',
      'wss://100.64.0.1/api/v1/relay/ws',
      'wss://8.8.8.8/api/v1/relay/ws',
      'wss://[::1]:8787/api/v1/relay/ws',
      'wss://[fe80::1]/api/v1/relay/ws',
      'wss://2130706433/api/v1/relay/ws',
      'wss://user:pass@relay.lotus.net/api/v1/relay/ws',
      'wss://printer.local/api/v1/relay/ws',
      'wss://metadata.google.internal/api/v1/relay/ws',
    ]
    for (const url of rejected) {
      assert.throws(
        () => validateRelayUrl(url),
        err => err instanceof RelayCryptoError && err.code === 'INVALID_RELAY_URL',
        `Expected rejection for ${url}`,
      )
    }

    const def = validateRelayUrl('relay.lotus.net')
    assert.equal(def.wsUrl, 'wss://relay.lotus.net/api/v1/relay/ws')
    assert.equal(def.isDefaultRelay, true)

    const custom = validateRelayUrl('wss://relay.example.org')
    assert.equal(custom.wsUrl, 'wss://relay.example.org/api/v1/relay/ws')
    assert.equal(custom.isDefaultRelay, false)

    const dev = validateRelayUrl('ws://localhost:8787', { allowInsecureLocalhost: true })
    assert.equal(dev.wsUrl, 'ws://localhost:8787/api/v1/relay/ws')
    assert.equal(dev.isDefaultRelay, false)
  })
})

describe('RelayTransport end-to-end handshake, topic rotation, ratchet, kill switch, and persistent session reuse', () => {
  it('completes pairing -> topic rotation -> encrypted RPC -> ratchet -> persistent session reuse without closing', async () => {
    const broker = new MockRelayBroker()
    const symKey = generateSymKey()
    const walletPriv = hexToBytes(VECTORS.handshake.walletPrivHex)
    const walletPub = getX25519PublicKey(walletPriv)

    // Synchronous symKey & pairingUri before any await
    const transport = new RelayTransport({
      symKey,
      claimedOrigin: 'https://samples.lotus.net',
      requestedChains: [LOTUS_TESTNET_CAIP2],
      ratchetMaxMessages: 2,
      createWebSocket: () => broker.createSocket(),
    })
    assert.match(transport.pairingUri, /^https:\/\/xpi\.cash\/w#v=1&k=[A-Za-z0-9_-]{43}&r=relay\.lotus\.net$/)

    // Simulated wallet peer on the same mock relay
    const walletSock = broker.createSocket()
    const parsed = parseRelayPairingUri(transport.pairingUri)
    const pairingKeys = derivePairingKeys(parsed.symKey)
    let walletSession = null
    let walletOutboundSeq = 0n
    let walletInboundEpoch = 0
    let walletInboundKey = null
    const seenInboundEpochs = []

    walletSock.onopen = () => {
      walletSock.send(
        JSON.stringify({ type: 'subscribe', id: 'w-sub-pair', topic: pairingKeys.pairTopic, afterSeq: 0 }),
      )
    }

    walletSock.onmessage = async ev => {
      const frame = JSON.parse(ev.data)
      if (frame.type !== 'message') return
      const wire = base64UrlDecode(frame.payload)

      if (frame.topic === pairingKeys.pairTopic) {
        let dec
        try {
          dec = await decryptRelayEnvelope({
            key: pairingKeys.kPairD2W,
            topicBytes: pairingKeys.pairTopicBytes,
            expectedDirection: DIRECTION_D2W,
            wireEnvelope: wire,
          })
        } catch {
          return
        }
        const propose = JSON.parse(new TextDecoder().decode(dec.plaintext))
        assert.equal(propose.type, 'session_propose')

        const ss = computeX25519SharedSecret(walletPriv, hexToBytes(propose.dappPub))
        walletSession = deriveSessionKeys({
          symKey: parsed.symKey,
          sharedSecret: ss,
          pairTopicBytes: pairingKeys.pairTopicBytes,
          dappPub: hexToBytes(propose.dappPub),
          walletPub,
          relayOrigin: parsed.relayOrigin,
          claimedOrigin: propose.claimedOrigin,
        })
        walletInboundKey = walletSession.kD2W

        // Subscribe to sessionTopic before publishing session_settle
        walletSock.send(
          JSON.stringify({
            type: 'subscribe',
            id: 'w-sub-sess',
            topic: walletSession.sessionTopic,
            afterSeq: 0,
          }),
        )

        const settle = {
          type: 'session_settle',
          version: 1,
          walletPub: bytesToHex(walletPub),
          approvedChains: [LOTUS_TESTNET_CAIP2],
          approvedMethods: ['wallet_fulfillIntent', 'wallet_authenticate'],
          name: 'Mock Vase',
        }
        const encSettle = await encryptRelayEnvelope({
          key: pairingKeys.kPairW2D,
          topicBytes: pairingKeys.pairTopicBytes,
          direction: DIRECTION_W2D,
          epoch: 0,
          seq: 0n,
          plaintext: utf8Bytes(JSON.stringify(settle)),
        })
        walletSock.send(
          JSON.stringify({
            type: 'publish',
            id: 'w-pub-settle',
            topic: pairingKeys.pairTopic,
            payload: encSettle.wireEnvelopeBase64Url,
            ttlSec: 300,
          }),
        )
        walletSock.send(
          JSON.stringify({ type: 'unsubscribe', id: 'w-unsub-pair', topic: pairingKeys.pairTopic }),
        )
        return
      }

      if (walletSession && frame.topic === walletSession.sessionTopic) {
        const hdrEpoch = (wire[2] << 16) | (wire[3] << 8) | wire[4]
        if (wire[1] !== DIRECTION_D2W) return
        while (walletInboundEpoch < hdrEpoch) {
          walletInboundEpoch += 1
          walletInboundKey = ratchetDirectionalKey({
            currentKey: walletInboundKey,
            sessionTopicBytes: walletSession.sessionTopicBytes,
            direction: DIRECTION_D2W,
            nextEpoch: walletInboundEpoch,
          })
        }
        const dec = await decryptRelayEnvelope({
          key: walletInboundKey,
          topicBytes: walletSession.sessionTopicBytes,
          expectedDirection: DIRECTION_D2W,
          wireEnvelope: wire,
        })
        seenInboundEpochs.push(dec.epoch)
        const rpc = JSON.parse(new TextDecoder().decode(dec.plaintext))
        if (rpc.type === 'connection-closed') return

        const reply = {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: rpc.id,
          result: { txid: `tx-${rpc.id}`, broadcast: true },
        }
        const encReply = await encryptRelayEnvelope({
          key: walletSession.kW2D,
          topicBytes: walletSession.sessionTopicBytes,
          direction: DIRECTION_W2D,
          epoch: 0,
          seq: walletOutboundSeq++,
          plaintext: utf8Bytes(JSON.stringify(reply)),
        })
        walletSock.send(
          JSON.stringify({
            type: 'publish',
            id: `w-pub-${rpc.id}`,
            topic: walletSession.sessionTopic,
            payload: encReply.wireEnvelopeBase64Url,
            ttlSec: 300,
          }),
        )
      }
    }

    const session = await createSessionFromTransport(transport)
    assert.equal(session.closed, false)
    assert.equal(transport.sasCode, walletSession.sasCode)
    assert.equal(transport.sessionTopic, walletSession.sessionTopic)
    assert.equal(session.originAttestation?.kind, 'unverified-relayed')

    // Verify pairTopic was unsubscribed after session_settle
    const unsubPair = broker.frames.find(
      f => f.type === 'unsubscribe' && f.topic === transport.pairTopic,
    )
    assert.ok(unsubPair, 'dapp must unsubscribe from pairTopic after session_settle')

    // Call one-shot helpers with `{ session }` — must NOT close the persistent session!
    const res1 = await pay({
      session,
      caip2: LOTUS_TESTNET_CAIP2,
      to: 'lotus_16PSJM2f5j3333333333333333333333333333',
      amount: 1000n,
    })
    assert.equal(res1.broadcast, true)
    assert.equal(session.closed, false)

    const res2 = await pay({
      session,
      caip2: LOTUS_TESTNET_CAIP2,
      to: 'lotus_16PSJM2f5j3333333333333333333333333333',
      amount: 2000n,
    })
    assert.equal(res2.broadcast, true)
    assert.equal(session.closed, false)

    // 3rd message triggers outbound ratchet (ratchetMaxMessages = 2 -> epoch 1)
    const res3 = await callContract({
      session,
      caip2: LOTUS_TESTNET_CAIP2,
      artifact: {
        schema: 'lotus/contract-artifact/2',
        target: 'P01-P02-P03-candidate-2026-10-14',
        contract: 'Dice',
        constructor: [],
        bindings: [],
        methods: [{ name: 'roll', args: [], scriptHex: '60', leaf: '11'.repeat(32), proof: [], root: 'aa'.repeat(32) }],
        policy: { branches: ['aa'.repeat(32)], paths: [[0]], root: 'aa'.repeat(32), treeRecipe: 'sorted-leaves-largest-power-split-v1' },
      },
      method: 'roll',
    })
    assert.equal(res3.broadcast, true)
    assert.equal(session.closed, false)
    assert.deepEqual(seenInboundEpochs, [0, 0, 1])

    // Verify connection-scoped ack HMAC was sent
    const ackFrame = broker.frames.find(
      f => f.type === 'ack' && f.topic === walletSession.sessionTopic,
    )
    assert.ok(ackFrame)
    assert.equal(
      ackFrame.auth,
      computeRelayAckAuth(
        walletSession.kRelayAuth,
        walletSession.sessionTopicBytes,
        ackFrame.relaySeq,
      ),
    )

    // Duplicate-seq kill switch test: inject a conflicting ciphertext with epoch=0, seq=0
    const violations = []
    transport.onEvent(ev => {
      if (ev.type === 'security_violation') violations.push(ev)
    })
    const conflicting = await encryptRelayEnvelope({
      key: walletSession.kW2D,
      topicBytes: walletSession.sessionTopicBytes,
      direction: DIRECTION_W2D,
      epoch: 0,
      seq: 0n,
      plaintext: utf8Bytes(JSON.stringify({ protocol: BROWSER_CONNECT_PROTOCOL, id: 'evil', result: {} })),
    })
    broker.injectMessage(walletSession.sessionTopic, conflicting.wireEnvelope)

    // Wait a tick for async message handler
    await new Promise(r => setTimeout(r, 20))
    assert.equal(violations.length, 1)
    assert.equal(violations[0].code, 'DUPLICATE_SEQ_CONFLICT')
    assert.equal(transport.closed, true)
    assert.equal(session.closed, true)
  })
})

describe('OriginAttestation wallet-side security invariants (spec §6.2)', () => {
  it('blocks unverified-relayed from auto-approving via grants.get(origin), writing grants, or deleting browser-attested grants', async () => {
    const grants = memoryGrantStore()
    const origin = 'https://samples.lotus.net'
    const now = Date.parse('2026-12-17T20:00:00Z')
    const seed = new Uint8Array(32).fill(7)

    // Step 1: browser-attested login with rememberOrigin: true creates a grant
    let approveCalls = 0
    const browserOpts = {
      grants,
      keys: {
        isUnlocked: () => true,
        withSeed: fn => fn(seed),
      },
      now: () => now,
      approve: async approval => {
        approveCalls += 1
        assert.equal(approval.originAttestation.kind, 'browser-attested')
        return { approved: true, rememberOrigin: true }
      },
    }

    const req1 = {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'auth-1',
      method: 'wallet_authenticate',
      nonce: 'a'.repeat(32),
      issuedAt: formatUtcTimestamp(now),
      expiresAt: formatUtcTimestamp(now + 60_000),
      action: 'login',
    }
    const res1 = await handleAuthRequest(
      req1,
      { originAttestation: browserAttestedOrigin(origin) },
      browserOpts,
    )
    assert.ok('result' in res1)
    assert.equal(approveCalls, 1)
    assert.ok(await grants.get(origin), 'browser-attested login should persist remembered grant')

    // Step 2: browser-attested second login auto-approves (approveCalls stays 1)
    const res2 = await handleAuthRequest(
      { ...req1, id: 'auth-2', nonce: 'b'.repeat(32) },
      { verifiedOrigin: origin }, // legacy string still works as browser-attested
      browserOpts,
    )
    assert.ok('result' in res2)
    assert.equal(approveCalls, 1)

    // Step 3: unverified-relayed claiming the SAME origin MUST NOT auto-approve!
    let relayedApproveCalls = 0
    let seenAttestation = null
    const relayedRes = await handleAuthRequest(
      { ...req1, id: 'auth-3', nonce: 'c'.repeat(32) },
      { originAttestation: unverifiedRelayedOrigin('sess-123', origin) },
      {
        ...browserOpts,
        approve: async approval => {
          relayedApproveCalls += 1
          seenAttestation = approval.originAttestation
          // Even if UI returns rememberOrigin: true, wallet MUST NOT persist a grant
          return { approved: true, rememberOrigin: true }
        },
      },
    )
    assert.ok('result' in relayedRes)
    assert.equal(relayedApproveCalls, 1, 'unverified-relayed must NEVER auto-approve from grants.get(origin)')
    assert.equal(seenAttestation?.kind, 'unverified-relayed')
    assert.equal(seenAttestation?.sessionId, 'sess-123')

    // Step 4: unverified-relayed wallet_disconnect MUST NOT delete browser-attested grant!
    const disconnectRes = await handleAuthRequest(
      { protocol: BROWSER_CONNECT_PROTOCOL, id: 'disc-1', method: 'wallet_disconnect' },
      { originAttestation: unverifiedRelayedOrigin('sess-123', origin) },
      browserOpts,
    )
    assert.ok('result' in disconnectRes)
    assert.ok(await grants.get(origin), 'unverified-relayed disconnect must not wipe browser-attested grant')

    // Step 5: domain-attested origin passes its keyId on approval
    let domainSeen = null
    const domainRes = await handleAuthRequest(
      { ...req1, id: 'auth-4', nonce: 'd'.repeat(32) },
      { originAttestation: domainAttestedOrigin('https://other.lotus.net', 'k1') },
      {
        ...browserOpts,
        approve: async approval => {
          domainSeen = approval.originAttestation
          return { approved: true }
        },
      },
    )
    assert.ok('result' in domainRes)
    assert.deepEqual(domainSeen, { kind: 'domain-attested', origin: 'https://other.lotus.net', keyId: 'k1' })
  })

  it('enforces unverified-relayed isolation in checkSessionAllowanceScope', () => {
    const now = Date.now()
    const root = 'bb'.repeat(32)
    const dappPub = 'cc'.repeat(32)
    const contractIntent = {
      kind: 'contractCall',
      artifact: { schema: 'lotus/contract-artifact/2', policy: { root } },
      method: 'bet',
      outputs: [{ value: 500n }],
    }

    // Browser-attested per-origin grant (no sessionId/dappPub)
    const browserGrant = {
      origin: 'https://samples.lotus.net',
      caip2: LOTUS_TESTNET_CAIP2,
      maxPerTxAtoms: 10_000n,
      maxTotalAtoms: 100_000n,
      allowedKinds: ['contractCall'],
      allowedContractRoots: [root],
      allowedMethods: ['bet'],
      expiresAt: now + 60_000,
    }

    // MUST NOT be shared with unverified-relayed
    const deniedShared = checkSessionAllowanceScope(browserGrant, contractIntent, {
      now,
      caip2: LOTUS_TESTNET_CAIP2,
      origin: 'https://samples.lotus.net',
      originAttestation: unverifiedRelayedOrigin('sess-1', 'https://samples.lotus.net'),
      dappPub,
    })
    assert.equal(deniedShared.allowed, false)

    // Session-bound relayed grant works for matching (sessionId, dappPub) contractCall
    const relayedGrant = {
      ...browserGrant,
      sessionId: 'sess-1',
      dappPub,
      allowedKinds: ['contractCall', 'payment', 'burn'],
    }
    const allowedContract = checkSessionAllowanceScope(relayedGrant, contractIntent, {
      now,
      caip2: LOTUS_TESTNET_CAIP2,
      originAttestation: unverifiedRelayedOrigin('sess-1', 'https://samples.lotus.net'),
      dappPub,
    })
    assert.equal(allowedContract.allowed, true)

    // Silent payment and burn MUST be forbidden on unverified-relayed even if listed in allowedKinds
    const deniedPayment = checkSessionAllowanceScope(
      relayedGrant,
      { kind: 'payment', recipient: 'txpi1abc', amountAtoms: 500n },
      {
        now,
        caip2: LOTUS_TESTNET_CAIP2,
        originAttestation: unverifiedRelayedOrigin('sess-1', 'https://samples.lotus.net'),
        dappPub,
      },
    )
    assert.equal(deniedPayment.allowed, false)

    const deniedBurn = checkSessionAllowanceScope(
      relayedGrant,
      { kind: 'burn', amountAtoms: 500n },
      {
        now,
        caip2: LOTUS_TESTNET_CAIP2,
        originAttestation: unverifiedRelayedOrigin('sess-1', 'https://samples.lotus.net'),
        dappPub,
      },
    )
    assert.equal(deniedBurn.allowed, false)

    // Mismatched dappPub or sessionId MUST be rejected
    const deniedWrongPub = checkSessionAllowanceScope(relayedGrant, contractIntent, {
      now,
      caip2: LOTUS_TESTNET_CAIP2,
      originAttestation: unverifiedRelayedOrigin('sess-1', 'https://samples.lotus.net'),
      dappPub: 'dd'.repeat(32),
    })
    assert.equal(deniedWrongPub.allowed, false)
  })

  it('MessagePortTransport works directly with connectWallet({ transport }) and authenticate({ session })', async () => {
    const channel = new MessageChannel()
    const targetWindow = {
      location: { origin: 'https://dapp.example' },
      postMessage(msg, _origin, transfer) {
        assert.equal(msg.type, 'handshake-init')
        const walletPort = transfer[0]
        walletPort.onmessage = ev => {
          if (ev.data.method === 'wallet_authenticate') {
            walletPort.postMessage({
              protocol: BROWSER_CONNECT_PROTOCOL,
              id: ev.data.id,
              result: {
                scheme: 'browser-connect-auth/1',
                pubkey: 'aa'.repeat(32),
                signature: 'bb'.repeat(64),
                origin: 'https://dapp.example',
                nonce: ev.data.nonce,
                issuedAt: ev.data.issuedAt,
                expiresAt: ev.data.expiresAt,
                action: ev.data.action,
              },
            })
          }
        }
        walletPort.start()
        walletPort.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          type: 'handshake-ack',
          methods: ['wallet_authenticate'],
        })
      },
    }

    const transport = new MessagePortTransport({
      targetWindow,
      createMessageChannel: () => channel,
    })
    assert.equal(transport.originAttestation.kind, 'browser-attested')

    const session = await connectWallet({ transport })
    try {
      const res = await authenticate({
        session,
        nonce: '0123456789abcdef0123456789abcdef',
      })
      assert.equal(res.pubkey, 'aa'.repeat(32))
      assert.equal(session.closed, false)
    } finally {
      session.close()
      channel.port2.close()
    }
    assert.equal(session.closed, true)
  })
})

describe('RelayTransport silent sessionTopic auto-reconnect', () => {
  async function setupSettledRelayPair({
    reconnectBaseDelayMs = 15,
    reconnectMaxDelayMs = 40,
    maxReconnectWindowMs = 60_000,
    now,
  } = {}) {
    const broker = new MockRelayBroker()
    const dappSockets = []
    const symKey = generateSymKey()
    const walletPriv = hexToBytes(VECTORS.handshake.walletPrivHex)
    const walletPub = getX25519PublicKey(walletPriv)

    const transport = new RelayTransport({
      symKey,
      claimedOrigin: 'https://samples.lotus.net',
      requestedChains: [LOTUS_TESTNET_CAIP2],
      reconnectBaseDelayMs,
      reconnectMaxDelayMs,
      maxReconnectWindowMs,
      ...(now ? { now } : {}),
      createWebSocket: () => {
        const sock = broker.createSocket()
        dappSockets.push(sock)
        return sock
      },
    })

    const walletSock = broker.createSocket()
    const parsed = parseRelayPairingUri(transport.pairingUri)
    const pairingKeys = derivePairingKeys(parsed.symKey)
    let walletSession = null
    let walletOutboundSeq = 0n
    let walletInboundSeq = 0n

    walletSock.onopen = () => {
      walletSock.send(
        JSON.stringify({ type: 'subscribe', id: 'w-sub-pair', topic: pairingKeys.pairTopic, afterSeq: 0 }),
      )
    }

    walletSock.onmessage = async ev => {
      const frame = JSON.parse(ev.data)
      if (frame.type !== 'message') return
      const wire = base64UrlDecode(frame.payload)

      if (frame.topic === pairingKeys.pairTopic) {
        let dec
        try {
          dec = await decryptRelayEnvelope({
            key: pairingKeys.kPairD2W,
            topicBytes: pairingKeys.pairTopicBytes,
            expectedDirection: DIRECTION_D2W,
            wireEnvelope: wire,
          })
        } catch {
          return
        }
        const propose = JSON.parse(new TextDecoder().decode(dec.plaintext))
        const ss = computeX25519SharedSecret(walletPriv, hexToBytes(propose.dappPub))
        walletSession = deriveSessionKeys({
          symKey: parsed.symKey,
          sharedSecret: ss,
          pairTopicBytes: pairingKeys.pairTopicBytes,
          dappPub: hexToBytes(propose.dappPub),
          walletPub,
          relayOrigin: parsed.relayOrigin,
          claimedOrigin: propose.claimedOrigin,
        })
        walletSock.send(
          JSON.stringify({
            type: 'subscribe',
            id: 'w-sub-sess',
            topic: walletSession.sessionTopic,
            afterSeq: 0,
          }),
        )
        const settle = {
          type: 'session_settle',
          version: 1,
          walletPub: bytesToHex(walletPub),
          approvedChains: [LOTUS_TESTNET_CAIP2],
          approvedMethods: ['wallet_fulfillIntent', 'wallet_authenticate'],
          name: 'Mock Vase',
        }
        const encSettle = await encryptRelayEnvelope({
          key: pairingKeys.kPairW2D,
          topicBytes: pairingKeys.pairTopicBytes,
          direction: DIRECTION_W2D,
          epoch: 0,
          seq: 0n,
          plaintext: utf8Bytes(JSON.stringify(settle)),
        })
        walletSock.send(
          JSON.stringify({
            type: 'publish',
            id: 'w-pub-settle',
            topic: pairingKeys.pairTopic,
            payload: encSettle.wireEnvelopeBase64Url,
            ttlSec: 300,
          }),
        )
        return
      }

      if (walletSession && frame.topic === walletSession.sessionTopic) {
        if (wire[1] !== DIRECTION_D2W) return
        const dec = await decryptRelayEnvelope({
          key: walletSession.kD2W,
          topicBytes: walletSession.sessionTopicBytes,
          expectedDirection: DIRECTION_D2W,
          wireEnvelope: wire,
        })
        walletInboundSeq += 1n
        const rpc = JSON.parse(new TextDecoder().decode(dec.plaintext))
        if (rpc.type === 'connection-closed') return
        const reply = {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: rpc.id,
          result: { txid: `tx-${rpc.id}`, seq: walletInboundSeq.toString() },
        }
        const encReply = await encryptRelayEnvelope({
          key: walletSession.kW2D,
          topicBytes: walletSession.sessionTopicBytes,
          direction: DIRECTION_W2D,
          epoch: 0,
          seq: walletOutboundSeq++,
          plaintext: utf8Bytes(JSON.stringify(reply)),
        })
        walletSock.send(
          JSON.stringify({
            type: 'publish',
            id: `w-pub-${rpc.id}`,
            topic: walletSession.sessionTopic,
            payload: encReply.wireEnvelopeBase64Url,
            ttlSec: 300,
          }),
        )
      }
    }

    const session = await createSessionFromTransport(transport)
    return { broker, dappSockets, transport, session, walletSock, getWalletSession: () => walletSession }
  }

  it('silently reconnects on transient ws.onclose after session_settle, re-subscribes to sessionTopic, and flushes queued requests', async () => {
    const { broker, dappSockets, transport, session, walletSock, getWalletSession } =
      await setupSettledRelayPair()
    const events = []
    transport.onEvent(ev => events.push(ev))

    try {
      assert.equal(dappSockets.length, 1)
      const sessionTopic = transport.sessionTopic
      assert.ok(sessionTopic)

      // Simulate transient WebSocket drop (e.g., mobile tab freeze / WiFi<->LTE switch).
      dappSockets[0].close(1006, 'network_drop')
      assert.equal(transport.closed, false)
      assert.equal(session.closed, false)
      assert.equal(transport.sessionTopic, sessionTopic)
      assert.equal(events.some(e => e.type === 'closed'), false)

      // Queue an encrypted RPC request while socket is reconnecting.
      const payPromise = pay({
        session,
        caip2: LOTUS_TESTNET_CAIP2,
        to: 'lotus_16PSJM2f5j3333333333333333333333333333',
        amount: 1000n,
      })

      const result = await payPromise
      assert.match(result.txid, /^tx-/)
      assert.equal(dappSockets.length, 2, 'should have opened a replacement WebSocket')
      assert.equal(transport.closed, false)
      assert.equal(events.some(e => e.type === 'closed'), false)

      // Verify the new socket subscribed to sessionTopic (1 wallet + 1 initial dapp + 1 reconnect dapp = 3).
      const resubFrames = broker.frames.filter(
        f => f.type === 'subscribe' && f.topic === sessionTopic,
      )
      assert.equal(resubFrames.length, 3)
      assert.equal(
        broker.frames.filter(f => f.type === 'subscribe' && f.topic === transport.pairTopic).length,
        2,
      )
      assert.ok(getWalletSession())
    } finally {
      session.close()
      walletSock.close()
    }
  })

  it('triggers immediate reconnect on visibilitychange/online and removes listeners on closeInternal()', async () => {
    const docListeners = new Map()
    const winListeners = new Map()
    const prevDoc = globalThis.document
    const prevWin = globalThis.window
    let visState = 'hidden'
    globalThis.document = {
      get visibilityState() {
        return visState
      },
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set())
        docListeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        docListeners.get(type)?.delete(fn)
      },
    }
    globalThis.window = {
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set())
        winListeners.get(type).add(fn)
      },
      removeEventListener(type, fn) {
        winListeners.get(type)?.delete(fn)
      },
    }

    try {
      const { dappSockets, transport, session, walletSock } = await setupSettledRelayPair({
        reconnectBaseDelayMs: 60_000,
        reconnectMaxDelayMs: 60_000,
      })

      assert.equal(docListeners.get('visibilitychange')?.size, 1)
      assert.equal(winListeners.get('online')?.size, 1)

      // Drop socket; backoff timer is 60s, so only immediate wake can open socket #2 quickly.
      dappSockets[0].close(1006, 'tab_suspended')
      assert.equal(dappSockets.length, 1)

      visState = 'visible'
      for (const fn of docListeners.get('visibilitychange')) fn()
      assert.equal(dappSockets.length, 2, 'visibilitychange(visible) should reconnect immediately')

      // Wait for socket #2 to open, then drop again and test window online event.
      await new Promise(r => setTimeout(r, 10))
      dappSockets[1].close(1006, 'offline')
      for (const fn of winListeners.get('online')) fn()
      assert.equal(dappSockets.length, 3, 'window online should reconnect immediately')

      session.close()
      walletSock.close()
      assert.equal(transport.closed, true)
      assert.equal(docListeners.get('visibilitychange')?.size, 0)
      assert.equal(winListeners.get('online')?.size, 0)
    } finally {
      globalThis.document = prevDoc
      globalThis.window = prevWin
    }
  })

  it('tears down immediately without reconnecting on explicit close(), peer connection-closed, or drop before settle', async () => {
    // 1. Drop before session_settle rejects connect() and does not reconnect.
    const broker1 = new MockRelayBroker()
    const sockets1 = []
    const t1 = new RelayTransport({
      reconnectBaseDelayMs: 10,
      createWebSocket: () => {
        const s = broker1.createSocket()
        sockets1.push(s)
        return s
      },
    })
    const connectPromise = t1.connect()
    await new Promise(r => setTimeout(r, 5))
    sockets1[0].close(1006, 'dropped_early')
    await assert.rejects(connectPromise, err => err.code === 'CONNECTION_CLOSED')
    await new Promise(r => setTimeout(r, 30))
    assert.equal(sockets1.length, 1)
    assert.equal(t1.closed, true)

    // 2. Peer encrypted connection-closed tears down immediately without reconnecting.
    const { dappSockets, transport, session, walletSock, getWalletSession } =
      await setupSettledRelayPair({ reconnectBaseDelayMs: 10 })
    const ws = getWalletSession()
    const encClosed = await encryptRelayEnvelope({
      key: ws.kW2D,
      topicBytes: ws.sessionTopicBytes,
      direction: DIRECTION_W2D,
      epoch: 0,
      seq: 0n,
      plaintext: utf8Bytes(JSON.stringify({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'connection-closed' })),
    })
    walletSock.send(
      JSON.stringify({
        type: 'publish',
        id: 'w-close',
        topic: ws.sessionTopic,
        payload: encClosed.wireEnvelopeBase64Url,
        ttlSec: 300,
      }),
    )
    await new Promise(r => setTimeout(r, 30))
    assert.equal(transport.closed, true)
    assert.equal(session.closed, true)
    assert.equal(dappSockets.length, 1)
    walletSock.close()
  })

  it('closes session when maxReconnectWindowMs is exhausted', async () => {
    let fakeNow = 1_000_000
    const { dappSockets, transport, session, walletSock } = await setupSettledRelayPair({
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 10,
      maxReconnectWindowMs: 500,
      now: () => fakeNow,
    })
    try {
      dappSockets[0].close(1006, 'drop_1')
      assert.equal(transport.closed, false)
      fakeNow += 600
      await new Promise(r => setTimeout(r, 30))
      assert.equal(transport.closed, true)
      assert.equal(session.closed, true)
    } finally {
      walletSock.close()
    }
  })
})
