import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DERIVE_APP_SECRET_METHOD,
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  SIGN_DATA_SIG_METHOD,
  validateDeriveAppSecretParams,
  validateDeriveAppSecretRequest,
  validateDeriveAppSecretResult,
  validateSignDataSigParams,
  validateSignDataSigRequest,
  validateSignDataSigResult,
} from '../dist/wallet-entry.js'
import { createSessionFromTransport } from '../dist/client.js'

const VALID_HEX_32 = 'aa'.repeat(32)
const VALID_HEX_64 = 'bb'.repeat(64)

test('validateDeriveAppSecretRequest accepts valid request and rejects invalid params', () => {
  const req = validateDeriveAppSecretRequest({
    protocol: 'browser-connect/1',
    id: 'req-derive-1',
    method: DERIVE_APP_SECRET_METHOD,
    params: {
      domain: 'parlor/ludo-dice/v1',
      context: `${VALID_HEX_32}:0:0:roller`,
    },
  })
  assert.equal(req.method, 'wallet_deriveAppSecret')
  assert.equal(req.params.domain, 'parlor/ludo-dice/v1')
  assert.equal(req.params.context, `${VALID_HEX_32}:0:0:roller`)

  assert.throws(() => validateDeriveAppSecretParams({ domain: '', context: 'x' }))
  assert.throws(() => validateDeriveAppSecretParams({ domain: 'a\0b', context: 'x' }))
  assert.throws(() => validateDeriveAppSecretParams({ domain: 'ok', context: '' }))
  assert.throws(() => validateDeriveAppSecretParams({ domain: 'ok', context: 'x', extra: 1 }))
})

test('validateSignDataSigRequest accepts valid request and rejects malformed digestHex', () => {
  const req = validateSignDataSigRequest({
    protocol: 'browser-connect/1',
    id: 'req-sig-1',
    method: SIGN_DATA_SIG_METHOD,
    params: {
      digestHex: VALID_HEX_32.toUpperCase(),
      domain: 'parlor/sra/v1',
    },
  })
  assert.equal(req.params.digestHex, VALID_HEX_32)
  assert.equal(req.params.domain, 'parlor/sra/v1')

  assert.throws(() => validateSignDataSigParams({ digestHex: 'abcd' }))
  assert.throws(() => validateSignDataSigParams({ digestHex: 'zz'.repeat(32) }))
  assert.throws(() => validateSignDataSigParams({ digestHex: VALID_HEX_32, domain: '' }))
  assert.throws(() => validateSignDataSigParams({ digestHex: VALID_HEX_32, domain: 'a\0b' }))
})

test('validateDeriveAppSecretResult and validateSignDataSigResult enforce strict schema', () => {
  const secretRes = validateDeriveAppSecretResult({
    secretHex: VALID_HEX_32,
    pubkey: VALID_HEX_32,
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    scheme: LOTUS_APP_SECRET_SCHEME,
  })
  assert.equal(secretRes.scheme, LOTUS_APP_SECRET_SCHEME)
  assert.throws(() =>
    validateDeriveAppSecretResult({
      secretHex: 'short',
      pubkey: VALID_HEX_32,
      origin: 'https://xpi.win',
      domain: 'parlor/ludo-dice/v1',
      scheme: LOTUS_APP_SECRET_SCHEME,
    }),
  )

  const sigRes = validateSignDataSigResult({
    signature: VALID_HEX_64,
    pubkey: VALID_HEX_32,
    digestHex: VALID_HEX_32,
    origin: 'https://xpi.win',
    scheme: LOTUS_DATA_SIG_SCHEME,
  })
  assert.equal(sigRes.scheme, LOTUS_DATA_SIG_SCHEME)
  assert.throws(() =>
    validateSignDataSigResult({
      signature: VALID_HEX_32, // too short (must be 64 bytes / 128 hex)
      pubkey: VALID_HEX_32,
      digestHex: VALID_HEX_32,
      origin: 'https://xpi.win',
      scheme: LOTUS_DATA_SIG_SCHEME,
    }),
  )
})

test('BrowserConnectSession.deriveAppSecret and signDataSig round-trip over transport', async () => {
  const sent = []
  const transport = {
    closed: false,
    async connect() {
      return {
        protocol: 'browser-connect/1',
        type: 'handshake-ack',
        walletId: 'vase-web',
        name: 'Vase',
        methods: ['wallet_deriveAppSecret', 'wallet_signDataSig'],
      }
    },
    async request(payload) {
      sent.push(payload)
      if (payload.method === 'wallet_deriveAppSecret') {
        return {
          secretHex: VALID_HEX_32,
          pubkey: VALID_HEX_32,
          origin: 'https://xpi.win',
          domain: payload.params.domain,
          scheme: LOTUS_APP_SECRET_SCHEME,
        }
      }
      if (payload.method === 'wallet_signDataSig') {
        return {
          signature: VALID_HEX_64,
          pubkey: VALID_HEX_32,
          digestHex: payload.params.digestHex,
          origin: 'https://xpi.win',
          scheme: LOTUS_DATA_SIG_SCHEME,
        }
      }
      throw new Error(`Unexpected method: ${payload.method}`)
    },
    onClose() {
      return () => {}
    },
    close() {
      this.closed = true
    },
  }

  const session = await createSessionFromTransport(transport)
  try {
    const derived = await session.deriveAppSecret({
      domain: 'parlor/backgammon/v1',
      context: 'root:1:roller',
    })
    assert.equal(derived.secretHex, VALID_HEX_32)
    assert.equal(derived.domain, 'parlor/backgammon/v1')

    const signed = await session.signDataSig({
      digestHex: VALID_HEX_32,
      domain: 'parlor/sra/v1',
    })
    assert.equal(signed.signature, VALID_HEX_64)
    assert.equal(signed.digestHex, VALID_HEX_32)
    assert.equal(sent.length, 2)
  } finally {
    session.close()
  }
})
