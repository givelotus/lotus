import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_CONNECT_PROTOCOL,
  CAIP2_CHAINS,
  LOTUS_MAINNET_CAIP2,
  StrictJsonError,
  WalletConnectError,
  assertExactObject,
  buildAuthUniversalLink,
  createLotusAuthUri,
  createWalletConnectMessages,
  formatUtcTimestamp,
  normalizeOrigin,
  parseLotusAuthUri,
  parseStrictJson,
  parseTimestamp,
  validateAuthRequest,
  validateCaip2ChainId,
  validateChainAddresses,
  validateCustomerInfo,
} from '../dist/index.js'

const VALID_NONCE = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'

describe('strict JSON parser & object allowlists (C3)', () => {
  it('parses valid UTF-8 JSON strings and Uint8Arrays with null-prototype objects', () => {
    const raw = '{"a":1,"b":{"c":"hello\\nworld","d":[true,false,null,-3.5e2]}}'
    const parsedStr = parseStrictJson(raw)
    assert.equal(Object.getPrototypeOf(parsedStr), null)
    assert.equal(parsedStr.a, 1)
    assert.equal(parsedStr.b.c, 'hello\nworld')

    const bytes = new TextEncoder().encode(raw)
    const parsedBytes = parseStrictJson(bytes)
    assert.equal(parsedBytes.b.d[3], -350)
  })

  it('rejects oversize payloads, invalid UTF-8, duplicate keys, escaped keys, and prototype keys', () => {
    // Oversize
    assert.throws(() => parseStrictJson(`{"a":"${'x'.repeat(4096)}"}`), StrictJsonError)
    assert.throws(() => parseStrictJson(new Uint8Array(4097)), StrictJsonError)
    assert.throws(() => parseStrictJson('{"a":"12345"}', 8), StrictJsonError)

    // Fatal UTF-8
    assert.throws(() => parseStrictJson(new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x7d])), StrictJsonError)
    // Unpaired UTF-16 surrogate in string input & escape
    assert.throws(() => parseStrictJson('{"a":"\uD800"}'), StrictJsonError)
    assert.throws(() => parseStrictJson('{"a":"\\uD800"}'), StrictJsonError)

    // Duplicate keys (top-level & nested)
    assert.throws(() => parseStrictJson('{"a":1,"a":2}'), /Duplicate JSON key/)
    assert.throws(() => parseStrictJson('{"x":{"k":1,"k":2}}'), /Duplicate JSON key/)

    // Escaped keys
    assert.throws(() => parseStrictJson('{"\\u0061":1}'), /Escaped characters/)
    assert.throws(() => parseStrictJson('{"a\\nb":1}'), /Escaped characters/)

    // Prototype pollution keys
    assert.throws(() => parseStrictJson('{"__proto__":{"admin":true}}'), /Forbidden JSON key/)
    assert.throws(() => parseStrictJson('{"constructor":1}'), /Forbidden JSON key/)
    assert.throws(() => parseStrictJson('{"prototype":1}'), /Forbidden JSON key/)

    // assertExactObject rejects unknown keys, non-plain prototypes, and symbol keys
    assert.throws(
      () => assertExactObject({ a: 1, extra: 2 }, { required: ['a'] }),
      /Unknown key/,
    )
    assert.throws(
      () => assertExactObject(Object.create({ inherited: 1 }), { optional: ['inherited'] }),
      /prototype/,
    )
    const withSym = { a: 1, [Symbol('s')]: 2 }
    assert.throws(() => assertExactObject(withSym, { required: ['a'] }), /Symbol/)
  })
})

describe('protocol invariants (C1, C7)', () => {
  it('enforces canonical CAIP-2 and rejects deprecated bip122:lotus shorthand', () => {
    assert.equal(LOTUS_MAINNET_CAIP2, 'bip122:000000000abc0cde58ee7e919d3d4de1')
    assert.equal(CAIP2_CHAINS.LOTUS_MAINNET, LOTUS_MAINNET_CAIP2)
    assert.equal(validateCaip2ChainId(LOTUS_MAINNET_CAIP2), LOTUS_MAINNET_CAIP2)
    assert.throws(() => validateCaip2ChainId('bip122:lotus'), WalletConnectError)
    assert.throws(
      () => validateChainAddresses({ 'bip122:lotus': 'xpi1example' }),
      WalletConnectError,
    )
    assert.deepEqual(
      { ...validateChainAddresses({ [LOTUS_MAINNET_CAIP2]: 'xpi1example' }) },
      { [LOTUS_MAINNET_CAIP2]: 'xpi1example' },
    )
  })

  it('emits integer-second Z timestamps and parses 0..6 fractional digits strictly', () => {
    const formatted = formatUtcTimestamp(Date.parse('2026-12-08T00:00:00.987Z'))
    assert.equal(formatted, '2026-12-08T00:00:00Z')

    assert.equal(parseTimestamp('2026-12-08T00:00:00Z'), Date.UTC(2026, 11, 8, 0, 0, 0))
    assert.equal(parseTimestamp('2026-12-08T00:00:00.1Z'), Date.UTC(2026, 11, 8, 0, 0, 0, 100))
    assert.equal(parseTimestamp('2026-12-08T00:00:00.123Z'), Date.UTC(2026, 11, 8, 0, 0, 0, 123))
    assert.equal(parseTimestamp('2026-12-08T00:00:00.123456Z'), Date.UTC(2026, 11, 8, 0, 0, 0, 123))

    // Reject 7 fractional digits, numeric timestamps, offsets, and impossible calendar dates
    assert.throws(() => parseTimestamp('2026-12-08T00:00:00.1234567Z'), WalletConnectError)
    assert.throws(() => parseTimestamp(1796688000000), WalletConnectError)
    assert.throws(() => parseTimestamp('2026-12-08T00:00:00+00:00'), WalletConnectError)
    assert.throws(() => parseTimestamp('2026-02-30T00:00:00Z'), WalletConnectError)
  })

  it('enforces strict nonce regex, <= 10m lifetime, requiredFields subset, and CUSTOMER_INFO_FIELDS allowlist', () => {
    const now = Date.UTC(2026, 11, 8, 0, 1, 0)
    const baseReq = {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-1',
      method: 'wallet_authenticate',
      nonce: VALID_NONCE,
      issuedAt: '2026-12-08T00:00:00Z',
      expiresAt: '2026-12-08T00:05:00Z',
      action: 'login',
    }
    assert.equal(validateAuthRequest(baseReq, now).nonce, VALID_NONCE)
    // Raw JSON string accepted
    assert.equal(validateAuthRequest(JSON.stringify(baseReq), now).nonce, VALID_NONCE)

    // Nonce too short (31 chars), whitespace, or invalid chars rejected
    assert.throws(() => validateAuthRequest({ ...baseReq, nonce: 'a'.repeat(31) }, now))
    assert.throws(() => validateAuthRequest({ ...baseReq, nonce: ` ${VALID_NONCE} ` }, now))
    assert.throws(() => validateAuthRequest({ ...baseReq, nonce: 'a'.repeat(129) }, now))
    assert.throws(() => validateAuthRequest({ ...baseReq, nonce: `${VALID_NONCE}+` }, now))

    // > 10m lifetime rejected
    assert.throws(() =>
      validateAuthRequest({ ...baseReq, expiresAt: '2026-12-08T00:10:01Z' }, now),
    )

    // Unknown property on request rejected
    assert.throws(() => validateAuthRequest({ ...baseReq, unexpected: true }, now))

    // requiredFields must be subset of requestedFields & in CUSTOMER_INFO_FIELDS
    assert.throws(() =>
      validateAuthRequest(
        { ...baseReq, requestedCustomerInfo: { fields: ['name'], required: ['email'] } },
        now,
      ),
    )
    assert.throws(() =>
      validateAuthRequest(
        { ...baseReq, requestedCustomerInfo: { fields: ['password'] } },
        now,
      ),
    )

    // URI checks: requiredFields without requestedFields fails!
    assert.throws(() =>
      createLotusAuthUri({
        origin: 'https://lotus.net',
        nonce: VALID_NONCE,
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        callback: 'https://lotus.net/cb',
        requiredFields: ['email'],
      }),
    )
    assert.throws(() =>
      parseLotusAuthUri(
        `lotus-auth://auth/v1?origin=https%3A%2F%2Flotus.net&nonce=${VALID_NONCE}&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z&callback=https%3A%2F%2Flotus.net%2Fcb&requiredFields=email`,
        { now },
      ),
    )
    assert.throws(() =>
      buildAuthUniversalLink({
        origin: 'https://lotus.net',
        callback: 'https://lotus.net/cb',
        nonce: VALID_NONCE,
        state: 'state_0123456789abcdef',
        requiredFields: ['email'],
      }),
    )

    // customerInfo allowlist
    assert.throws(() => validateCustomerInfo({ ssn: '123-45-6789' }), WalletConnectError)
    assert.equal(validateCustomerInfo({ name: 'Ada', email: 'ada@example.org' }).name, 'Ada')
  })

  it('produces brand-neutral default messages and parameterized wallet messages including account_unsupported', () => {
    const defaults = createWalletConnectMessages()
    for (const msg of Object.values(defaults)) {
      assert.equal(msg.toLowerCase().includes('vase'), false, `Default message leaks Vase: ${msg}`)
    }
    assert.ok(defaults.account_unsupported.length > 0)
    assert.ok(defaults.busy.length > 0)

    const raptureMsgs = createWalletConnectMessages('Rapture')
    assert.ok(raptureMsgs.account_unsupported.includes('Rapture'))
    assert.ok(raptureMsgs.wallet_locked.includes('Rapture'))
    assert.equal(normalizeOrigin('https://rapture.example'), 'https://rapture.example')
  })
})
