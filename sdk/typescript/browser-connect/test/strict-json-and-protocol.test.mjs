import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import {
  BROWSER_CONNECT_PROTOCOL,
  CAIP2_CHAINS,
  LOTUS_MAINNET_CAIP2,
  LOTUS_MAINNET_RPC_GENESIS_BYTE_ORDER,
  LOTUS_REGTEST_CAIP2,
  LOTUS_REGTEST_RPC_GENESIS_BYTE_ORDER,
  LOTUS_TESTNET_CAIP2,
  LOTUS_TESTNET_RPC_GENESIS_BYTE_ORDER,
  LOTUS_TOKEN_CAIP19_NAMESPACE,
  SESSION_ALLOWANCE_MAX_TTL_MS,
  StrictJsonError,
  WalletConnectError,
  ZERO_TOKEN_ID,
  assertExactObject,
  buildAuthUniversalLink,
  createLotusAuthUri,
  createWalletConnectMessages,
  declinedError,
  formatLotusTokenCaip19,
  formatUtcTimestamp,
  normalizeOrigin,
  parseLotusAuthUri,
  parseLotusTokenAsset,
  parseStrictJson,
  parseTimestamp,
  validateAssetIdentifier,
  validateAuthRequest,
  validateBurnIntent,
  validateCaip19AssetId,
  validateCaip2ChainId,
  validateChainAddresses,
  validateCommitmentHex,
  validateContractCallIntent,
  validateCustomerInfo,
  validateFulfillIntentRequest,
  validatePaymentIntent,
  validateSessionAllowanceControlRequest,
  validateSessionAllowanceRequest,
} from '../dist/index.js'

const VALID_NONCE = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'

it('uses the network profile identifiers', () => {
  const registry = JSON.parse(readFileSync(new URL(
    '../../../../docs/lotus/network-profiles/v1.json', import.meta.url,
  ), 'utf8'))
  const mainnet = registry.profiles[registry.signing_profiles.mainnet]
  const testnet = registry.profiles[registry.signing_profiles.testnet]
  const regtest = registry.profiles[registry.signing_profiles.regtest]
  assert.equal(LOTUS_TESTNET_CAIP2, testnet.caip2)
  assert.equal(CAIP2_CHAINS.LOTUS_TESTNET, LOTUS_TESTNET_CAIP2)
  assert.equal(LOTUS_REGTEST_CAIP2, regtest.caip2)
  assert.equal(CAIP2_CHAINS.LOTUS_REGTEST, LOTUS_REGTEST_CAIP2)
  assert.equal(LOTUS_MAINNET_CAIP2, mainnet.caip2)
  assert.equal(Object.hasOwn(CAIP2_CHAINS, 'LOTUS_MAINNET'), false)
  assert.equal(LOTUS_MAINNET_RPC_GENESIS_BYTE_ORDER, mainnet.rpc_genesis_byte_order)
  assert.equal(LOTUS_TESTNET_RPC_GENESIS_BYTE_ORDER, testnet.rpc_genesis_byte_order)
  assert.equal(LOTUS_REGTEST_RPC_GENESIS_BYTE_ORDER, regtest.rpc_genesis_byte_order)
  assert.equal(validateCaip2ChainId(LOTUS_MAINNET_CAIP2), mainnet.caip2)
})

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
    assert.equal(validateCaip2ChainId(LOTUS_REGTEST_CAIP2), LOTUS_REGTEST_CAIP2)
    assert.throws(() => validateCaip2ChainId('bip122:lotus'), WalletConnectError)
    assert.throws(
      () => validateChainAddresses({ 'bip122:lotus': 'xpi1example' }),
      WalletConnectError,
    )
    assert.deepEqual(
      { ...validateChainAddresses({ [LOTUS_REGTEST_CAIP2]: 'xpi1example' }) },
      { [LOTUS_REGTEST_CAIP2]: 'xpi1example' },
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

  it('names what was declined, under one code, and fits every other message to any request', () => {
    for (const [request, what] of [
      [{ method: 'wallet_authenticate' }, 'sign-in request'],
      [{ method: 'wallet_fulfillIntent', intent: { kind: 'payment' } }, 'payment'],
      [{ method: 'wallet_fulfillIntent', intent: { kind: 'burn' } }, 'request'],
      [{ method: 'wallet_signMessage' }, 'request'],
      [undefined, 'request'],
    ]) {
      assert.deepEqual(declinedError(request, 'Vase').toJSON(), {
        code: 'user_rejected', message: `The ${what} was declined in Vase.`,
      })
    }
    const { account_unsupported: _signInOnly, unauthorized: _signedOut, ...anyRequest } = createWalletConnectMessages('Vase')
    for (const message of Object.values(anyRequest)) assert.doesNotMatch(message, /sign/i)
  })

  it('validates CAIP-19 token assets, commitmentHex, and payment/burn fulfillIntent requests', () => {
    const tokenId = '12'.repeat(32)
    const upperTokenId = 'AB'.repeat(32)
    const caip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, upperTokenId)
    assert.equal(caip19, `${LOTUS_REGTEST_CAIP2}/${LOTUS_TOKEN_CAIP19_NAMESPACE}:${'ab'.repeat(32)}`)

    const parsedCaip19 = validateCaip19AssetId(caip19, LOTUS_REGTEST_CAIP2)
    assert.equal(parsedCaip19.chainId, LOTUS_REGTEST_CAIP2)
    assert.equal(parsedCaip19.namespace, 'lrc20')
    assert.equal(parsedCaip19.reference, 'ab'.repeat(32))

    const parsedLotus = parseLotusTokenAsset(caip19, LOTUS_REGTEST_CAIP2)
    assert.equal(parsedLotus.tokenId, 'ab'.repeat(32))
    assert.equal(parseLotusTokenAsset(tokenId).tokenId, tokenId)

    // Rejects zero tokenId, cross-chain CAIP-19, malformed CAIP-19, invalid commitmentHex
    assert.throws(() => formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, ZERO_TOKEN_ID), WalletConnectError)
    assert.throws(() => parseLotusTokenAsset(ZERO_TOKEN_ID), WalletConnectError)
    assert.throws(() => parseLotusTokenAsset(caip19, LOTUS_TESTNET_CAIP2), WalletConnectError)
    assert.throws(() => validateCaip19AssetId('bip122:lotus/lrc20:' + tokenId), WalletConnectError)
    assert.throws(() => validateAssetIdentifier('not-a-valid-asset'), WalletConnectError)
    assert.throws(() => validateCommitmentHex('abcd'), WalletConnectError)
    assert.equal(validateCommitmentHex('FF'.repeat(32)), 'ff'.repeat(32))

    const now = 1_700_000_000_000
    const payIntent = validatePaymentIntent(
      {
        kind: 'payment',
        recipient: 'xpi1qexample',
        amountAtoms: '2500000',
        asset: caip19,
        memo: 'USDL payment',
        expiresAt: now + 60_000,
      },
      LOTUS_REGTEST_CAIP2,
      now,
    )
    assert.equal(payIntent.amountAtoms, 2_500_000n)
    assert.equal(payIntent.asset, caip19)

    const burnIntent = validateBurnIntent(
      {
        kind: 'burn',
        amountAtoms: 0n,
        commitmentHex: 'DE'.repeat(32),
        memo: 'Hash commitment',
      },
      LOTUS_REGTEST_CAIP2,
      now,
    )
    assert.equal(burnIntent.amountAtoms, 0n)
    assert.equal(burnIntent.commitmentHex, 'de'.repeat(32))

    // Expired burn quote throws WalletConnectError('expired')
    assert.throws(
      () =>
        validateBurnIntent(
          { kind: 'burn', amountAtoms: 1000n, expiresAt: now - 1 },
          LOTUS_REGTEST_CAIP2,
          now,
        ),
      (err) => err instanceof WalletConnectError && err.code === 'expired',
    )

    // Full wallet_fulfillIntent envelope validation
    const req = validateFulfillIntentRequest(
      {
        protocol: 'browser-connect/1',
        id: 'burn-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        broadcast: false,
        intent: {
          kind: 'burn',
          amountAtoms: '1000000',
          asset: caip19,
          commitmentHex: 'aa'.repeat(32),
        },
      },
      now,
    )
    assert.equal(req.broadcast, false)
    assert.equal(req.intent.kind, 'burn')
    assert.equal(req.intent.amountAtoms, 1_000_000n)
    assert.equal(req.intent.asset, caip19)
  })

  it('validates contractCall intents and rejects malformed artifacts, methods, inputs, and cross-chain assets', () => {
    const now = 1_700_000_000_000
    const tokenCaip19 = formatLotusTokenCaip19(LOTUS_REGTEST_CAIP2, 'cd'.repeat(32))
    const artifact = {
      schema: 'lotus/contract-artifact/2',
      target: 'P01-P02-P03-candidate-2026-10-14',
      contract: 'EscrowVault',
      methods: [{ name: 'release' }],
      policy: { root: 'EE'.repeat(32) },
    }

    const validated = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact,
        method: 'release',
        args: { signature: null, amount: 5000n, tag: new Uint8Array([1, 2, 3]), flag: true },
        contractInputs: [
          {
            prevTxid: 'AB'.repeat(32),
            prevIndex: 1,
            coin: { value: '10000', branches: ['EE'.repeat(32)], paths: [[0]] },
          },
        ],
        outputs: [
          { value: 5000, recipient: 'xpi1qexample', asset: tokenCaip19 },
        ],
        lock: 0n,
        maxFeeAtoms: '2500',
        memo: 'Release escrow',
        expiresAt: now + 60_000,
      },
      LOTUS_REGTEST_CAIP2,
      now,
    )
    assert.equal(validated.kind, 'contractCall')
    assert.equal(validated.method, 'release')
    assert.equal(validated.contractInputs[0].prevTxid, 'ab'.repeat(32))
    assert.equal(validated.contractInputs[0].sequence, 0xffffffff)
    assert.equal(validated.contractInputs[0].coin.value, 10_000n)
    assert.equal(validated.outputs[0].value, 5_000n)
    assert.equal(validated.outputs[0].asset, tokenCaip19)
    assert.equal(validated.maxFeeAtoms, 2_500n)

    const env = validateFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-cc-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'contractCall',
          artifact,
          method: 'release',
          outputs: [{ value: 1000n, branches: ['ee'.repeat(32)] }],
        },
      },
      now,
    )
    assert.equal(env.intent.kind, 'contractCall')

    // Rejects invalid schema, invalid method identifier, cross-chain asset, missing branches+recipient
    assert.throws(
      () => validateContractCallIntent({ kind: 'contractCall', artifact: { ...artifact, schema: 'bad' }, method: 'release' }),
      WalletConnectError,
    )
    assert.throws(
      () => validateContractCallIntent({ kind: 'contractCall', artifact, method: 'bad-method!' }),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent(
          {
            kind: 'contractCall',
            artifact,
            method: 'release',
            outputs: [{ value: 100n, recipient: 'txpi1qexample', asset: tokenCaip19 }],
          },
          LOTUS_TESTNET_CAIP2,
        ),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          outputs: [{ value: 100n }],
        }),
      WalletConnectError,
    )

    // Valid read-only inputs: normalized lowercase hex, u32 prevIndex, exact 256-input cap.
    const withReads = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact,
        method: 'release',
        contractInputs: [{ prevTxid: 'AB'.repeat(32), prevIndex: 1 }],
        reads: [
          { prevTxid: 'CD'.repeat(32), prevIndex: 0 },
          { prevTxid: 'AB'.repeat(32), prevIndex: 2 },
        ],
        outputs: [{ value: 1000n, branches: ['ee'.repeat(32)] }],
      },
      LOTUS_REGTEST_CAIP2,
      now,
    )
    assert.deepEqual(withReads.reads, [
      { prevTxid: 'cd'.repeat(32), prevIndex: 0 },
      { prevTxid: 'ab'.repeat(32), prevIndex: 2 },
    ])

    // Empty reads array omits reads on the validated intent.
    const emptyReads = validateContractCallIntent({
      kind: 'contractCall',
      artifact,
      method: 'release',
      reads: [],
    })
    assert.equal(emptyReads.reads, undefined)

    // Exact cap: 1 contractInput + 255 reads = 256 total inputs succeeds.
    const reads255 = Array.from({ length: 255 }, (_, i) => ({ prevTxid: '99'.repeat(32), prevIndex: i }))
    const atCap = validateContractCallIntent({
      kind: 'contractCall',
      artifact,
      method: 'release',
      contractInputs: [{ prevTxid: '11'.repeat(32), prevIndex: 0 }],
      reads: reads255,
    })
    assert.equal(atCap.reads.length, 255)

    // Rejects invalid reads: non-array, bad prevTxid, bad prevIndex, duplicates, and >256 total inputs.
    assert.throws(
      () => validateContractCallIntent({ kind: 'contractCall', artifact, method: 'release', reads: 'bad' }),
      WalletConnectError,
    )
    assert.throws(
      () => validateContractCallIntent({ kind: 'contractCall', artifact, method: 'release', reads: [null] }),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: [{ prevTxid: 'short', prevIndex: 0 }],
        }),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: [{ prevTxid: 'zz'.repeat(32), prevIndex: 0 }],
        }),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: [{ prevTxid: 'cc'.repeat(32), prevIndex: -1 }],
        }),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: [{ prevTxid: 'cc'.repeat(32), prevIndex: 0x1_0000_0000 }],
        }),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: [{ prevTxid: 'cc'.repeat(32), prevIndex: 1.5 }],
        }),
      WalletConnectError,
    )
    // Duplicate outpoint between contractInputs and reads (case-insensitive).
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          contractInputs: [{ prevTxid: 'ab'.repeat(32), prevIndex: 1 }],
          reads: [{ prevTxid: 'AB'.repeat(32), prevIndex: 1 }],
        }),
      WalletConnectError,
    )
    // Duplicate outpoint within reads.
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: [
            { prevTxid: 'cc'.repeat(32), prevIndex: 4 },
            { prevTxid: 'CC'.repeat(32), prevIndex: 4 },
          ],
        }),
      WalletConnectError,
    )
    // Exceeds 256 combined inputs (1 contractInput + 256 reads = 257).
    const reads256 = Array.from({ length: 256 }, (_, i) => ({ prevTxid: '99'.repeat(32), prevIndex: i }))
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          contractInputs: [{ prevTxid: '11'.repeat(32), prevIndex: 0 }],
          reads: reads256,
        }),
      WalletConnectError,
    )
    // Exceeds 256 with reads alone (257 reads).
    const reads257 = Array.from({ length: 257 }, (_, i) => ({ prevTxid: '99'.repeat(32), prevIndex: i }))
    assert.throws(
      () =>
        validateContractCallIntent({
          kind: 'contractCall',
          artifact,
          method: 'release',
          reads: reads257,
        }),
      WalletConnectError,
    )
  })

  it('validates scoped session allowance requests and rejects invalid caps, kinds, branch roots, and expiry', () => {
    const now = 1_700_000_000_000
    const req = validateSessionAllowanceRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'allow-1',
        method: 'wallet_requestSessionAllowance',
        caip2: LOTUS_REGTEST_CAIP2,
        maxPerTxAtoms: '100000',
        maxTotalAtoms: 1_000_000n,
        allowedKinds: ['payment', 'burn', 'contractCall', 'payment'],
        allowedBranchRoots: ['EF'.repeat(32)],
        allowedMethods: ['move', 'castle', 'en_passant', 'capture_king', 'move'],
        expiresAt: now + 3_600_000,
        label: 'Flappy-Coin Ranked Session',
      },
      now,
    )
    assert.equal(req.maxPerTxAtoms, 100_000n)
    assert.equal(req.maxTotalAtoms, 1_000_000n)
    assert.deepEqual(req.allowedKinds, ['payment', 'burn', 'contractCall'])
    assert.deepEqual(req.allowedBranchRoots, ['ef'.repeat(32)])
    assert.deepEqual(req.allowedMethods, ['move', 'castle', 'en_passant', 'capture_king'])
    assert.equal(req.label, 'Flappy-Coin Ranked Session')

    const revoke = validateSessionAllowanceControlRequest({
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'rev-1',
      method: 'wallet_revokeSessionAllowance',
    })
    assert.equal(revoke.method, 'wallet_revokeSessionAllowance')

    // Rejects zero/negative caps, perTx > total, bad kinds, bad branch roots, past expiry, > 24h TTL
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-1',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 0n,
            maxTotalAtoms: 100n,
            allowedKinds: ['payment'],
          },
          now,
        ),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-2',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 500n,
            maxTotalAtoms: 100n,
            allowedKinds: ['payment'],
          },
          now,
        ),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-3',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 100n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['arbitrarySign'],
          },
          now,
        ),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-4',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 100n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['contractCall'],
            allowedBranchRoots: ['not-a-root'],
          },
          now,
        ),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-5',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 100n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['payment'],
            expiresAt: now - 1000,
          },
          now,
        ),
      (err) => err instanceof WalletConnectError && err.code === 'expired',
    )
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-6',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 100n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['payment'],
            expiresAt: now + SESSION_ALLOWANCE_MAX_TTL_MS + 1000,
          },
          now,
        ),
      WalletConnectError,
    )
    // Rejects empty or invalid allowedMethods
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-7',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 100n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['contractCall'],
            allowedMethods: [],
          },
          now,
        ),
      WalletConnectError,
    )
    assert.throws(
      () =>
        validateSessionAllowanceRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'a-bad-8',
            method: 'wallet_requestSessionAllowance',
            maxPerTxAtoms: 100n,
            maxTotalAtoms: 1000n,
            allowedKinds: ['contractCall'],
            allowedMethods: ['move', 'bad-method!'],
          },
          now,
        ),
      WalletConnectError,
    )
  })

  it('validates compound sessionAllowance on wallet_fulfillIntent and rejects unscoped contractCall or invalid caps', () => {
    const now = 1_700_000_000_000
    const rootHex = 'AB'.repeat(32)
    const validated = validateFulfillIntentRequest(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'compound-1',
        method: 'wallet_fulfillIntent',
        caip2: LOTUS_REGTEST_CAIP2,
        intent: {
          kind: 'payment',
          recipient: 'lotus_16PSJNf1EDEfGvaYzaXJCJzeG1319999999999999',
          amountAtoms: '500000',
        },
        sessionAllowance: {
          caip2: LOTUS_REGTEST_CAIP2,
          maxPerTxAtoms: '15000',
          maxTotalAtoms: 250_000n,
          allowedKinds: ['contractCall'],
          allowedBranchRoots: [rootHex],
          allowedMethods: ['move', 'castle'],
          expiresAt: now + 3_600_000,
          label: 'Lotus Chess Match',
        },
      },
      now,
    )
    assert.ok(validated.sessionAllowance)
    assert.equal(validated.sessionAllowance.maxPerTxAtoms, 15_000n)
    assert.equal(validated.sessionAllowance.maxTotalAtoms, 250_000n)
    assert.deepEqual(validated.sessionAllowance.allowedKinds, ['contractCall'])
    assert.deepEqual(validated.sessionAllowance.allowedBranchRoots, ['ab'.repeat(32)])
    assert.deepEqual(validated.sessionAllowance.allowedMethods, ['move', 'castle'])
    assert.equal(validated.sessionAllowance.label, 'Lotus Chess Match')

    // Rejects unscoped contractCall missing allowedBranchRoots
    assert.throws(
      () =>
        validateFulfillIntentRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'compound-bad-roots',
            method: 'wallet_fulfillIntent',
            caip2: LOTUS_REGTEST_CAIP2,
            intent: {
              kind: 'payment',
              recipient: 'lotus_16PSJNf1EDEfGvaYzaXJCJzeG1319999999999999',
              amountAtoms: 500_000n,
            },
            sessionAllowance: {
              maxPerTxAtoms: 15_000n,
              maxTotalAtoms: 250_000n,
              allowedKinds: ['contractCall'],
              allowedMethods: ['move'],
            },
          },
          now,
        ),
      WalletConnectError,
    )

    // Rejects unscoped contractCall missing allowedMethods
    assert.throws(
      () =>
        validateFulfillIntentRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'compound-bad-methods',
            method: 'wallet_fulfillIntent',
            caip2: LOTUS_REGTEST_CAIP2,
            intent: {
              kind: 'payment',
              recipient: 'lotus_16PSJNf1EDEfGvaYzaXJCJzeG1319999999999999',
              amountAtoms: 500_000n,
            },
            sessionAllowance: {
              maxPerTxAtoms: 15_000n,
              maxTotalAtoms: 250_000n,
              allowedKinds: ['contractCall'],
              allowedBranchRoots: [rootHex],
            },
          },
          now,
        ),
      WalletConnectError,
    )

    // Rejects cross-chain sessionAllowance caip2 mismatch
    assert.throws(
      () =>
        validateFulfillIntentRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'compound-bad-chain',
            method: 'wallet_fulfillIntent',
            caip2: LOTUS_REGTEST_CAIP2,
            intent: {
              kind: 'payment',
              recipient: 'lotus_16PSJNf1EDEfGvaYzaXJCJzeG1319999999999999',
              amountAtoms: 500_000n,
            },
            sessionAllowance: {
              caip2: LOTUS_TESTNET_CAIP2,
              maxPerTxAtoms: 15_000n,
              maxTotalAtoms: 250_000n,
              allowedKinds: ['payment'],
            },
          },
          now,
        ),
      WalletConnectError,
    )

    // Rejects maxPerTxAtoms > maxTotalAtoms
    assert.throws(
      () =>
        validateFulfillIntentRequest(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'compound-bad-caps',
            method: 'wallet_fulfillIntent',
            caip2: LOTUS_REGTEST_CAIP2,
            intent: {
              kind: 'payment',
              recipient: 'lotus_16PSJNf1EDEfGvaYzaXJCJzeG1319999999999999',
              amountAtoms: 500_000n,
            },
            sessionAllowance: {
              maxPerTxAtoms: 300_000n,
              maxTotalAtoms: 250_000n,
              allowedKinds: ['payment'],
            },
          },
          now,
        ),
      WalletConnectError,
    )
  })
})
