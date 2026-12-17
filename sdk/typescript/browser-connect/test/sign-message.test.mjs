import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BROWSER_CONNECT_PROTOCOL,
  LOTUS_MESSAGE_SIGNING_SCHEME,
  SIGN_MESSAGE_METHOD,
  validateSignMessageParams,
  validateSignMessageRequest,
  validateSignMessageResult,
  signMessage,
  BrowserConnectError,
} from '../dist/index.js'

const SAMPLE_ADDRESS = 'txpi1p' + 'q'.repeat(60)
const SAMPLE_SIG = 'H0ucTgHG3yWQQgBcx3/IZbHdVojDWSUaZdRCW0wGJbZaENsGdUPs4fBQ1iQ/17FWEh4LmrVRAAqTDwTp4vPmtcg='
const SAMPLE_PUBKEY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'

test('validateSignMessageParams preserves exact message whitespace and normalizes address/network', () => {
  const msg = '  Lotus message\nwith whitespace\t'
  const out = validateSignMessageParams({
    message: msg,
    address: `  ${SAMPLE_ADDRESS.toUpperCase()} `,
    network: 'TESTNET',
  })
  assert.equal(out.message, msg)
  assert.equal(out.address, SAMPLE_ADDRESS)
  assert.equal(out.network, 'testnet')
})

test('validateSignMessageParams allows omitting address and network', () => {
  const out = validateSignMessageParams({ message: 'hello' })
  assert.equal(out.message, 'hello')
  assert.equal(out.address, undefined)
  assert.equal(out.network, undefined)
})

test('validateSignMessageParams rejects unknown keys, invalid address, invalid network, oversized message', () => {
  assert.throws(() => validateSignMessageParams({ message: 'hi', extra: 1 }))
  assert.throws(() => validateSignMessageParams({ message: 123 }))
  assert.throws(() => validateSignMessageParams({ message: 'hi', address: 'not-an-address' }))
  assert.throws(() => validateSignMessageParams({ message: 'hi', network: 'devnet' }))
  assert.throws(() => validateSignMessageParams({ message: 'a'.repeat(65_537) }))
})

test('validateSignMessageRequest and validateSignMessageResult validate envelopes', () => {
  const req = validateSignMessageRequest({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req_1',
    method: SIGN_MESSAGE_METHOD,
    params: { message: 'Bind @alice', address: SAMPLE_ADDRESS, network: 'testnet' },
  })
  assert.equal(req.method, 'wallet_signMessage')
  assert.equal(req.params.address, SAMPLE_ADDRESS)

  const res = validateSignMessageResult({
    signature: SAMPLE_SIG,
    address: SAMPLE_ADDRESS,
    pubkey: SAMPLE_PUBKEY,
    scheme: LOTUS_MESSAGE_SIGNING_SCHEME,
  })
  assert.equal(res.signature, SAMPLE_SIG)
  assert.equal(res.scheme, 'lotus-chain-bound-compact-ecdsa-v1')

  assert.throws(() =>
    validateSignMessageResult({
      signature: 'bad',
      address: SAMPLE_ADDRESS,
      pubkey: SAMPLE_PUBKEY,
      scheme: LOTUS_MESSAGE_SIGNING_SCHEME,
    }),
  )
  assert.throws(() =>
    validateSignMessageResult({
      signature: SAMPLE_SIG,
      address: SAMPLE_ADDRESS,
      pubkey: SAMPLE_PUBKEY,
      scheme: 'other-scheme',
    }),
  )
})

test('signMessage session helper completes wallet_signMessage over MessagePort', async () => {
  const targetWindow = {
    location: { origin: 'https://lotus.net' },
    postMessage(msg, _origin, transfer) {
      assert.equal(msg.type, 'handshake-init')
      const walletPort = transfer[0]
      walletPort.start()
      walletPort.onmessage = (event) => {
        const req = event.data
        if (req?.type === 'connection-closed') {
          walletPort.close()
          return
        }
        assert.equal(req.method, 'wallet_signMessage')
        assert.equal(req.params.message, '  Exact message\n')
        assert.equal(req.params.address, SAMPLE_ADDRESS)
        assert.equal(req.params.network, 'testnet')
        walletPort.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: req.id,
          result: {
            signature: SAMPLE_SIG,
            address: SAMPLE_ADDRESS,
            pubkey: SAMPLE_PUBKEY,
            scheme: LOTUS_MESSAGE_SIGNING_SCHEME,
          },
        })
      }
      walletPort.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        methods: ['wallet_signMessage'],
      })
    },
  }

  const res = await signMessage({
    message: '  Exact message\n',
    address: SAMPLE_ADDRESS,
    network: 'testnet',
    targetWindow,
  })
  assert.equal(res.signature, SAMPLE_SIG)
  assert.equal(res.address, SAMPLE_ADDRESS)
  assert.equal(res.pubkey, SAMPLE_PUBKEY)
  assert.equal(res.scheme, LOTUS_MESSAGE_SIGNING_SCHEME)
})

test('signMessage rejects invalid wallet response with INVALID_RESPONSE', async () => {
  const targetWindow = {
    location: { origin: 'https://lotus.net' },
    postMessage(_msg, _origin, transfer) {
      const walletPort = transfer[0]
      walletPort.start()
      walletPort.onmessage = (event) => {
        if (event.data?.type === 'connection-closed') {
          walletPort.close()
          return
        }
        walletPort.postMessage({
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: event.data.id,
          result: { signature: 'not-base64', address: SAMPLE_ADDRESS, pubkey: SAMPLE_PUBKEY, scheme: LOTUS_MESSAGE_SIGNING_SCHEME },
        })
      }
      walletPort.postMessage({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-ack',
        methods: ['wallet_signMessage'],
      })
    },
  }

  await assert.rejects(
    () => signMessage({ message: 'hi', targetWindow }),
    (err) => err instanceof BrowserConnectError && err.code === 'INVALID_RESPONSE',
  )
})
