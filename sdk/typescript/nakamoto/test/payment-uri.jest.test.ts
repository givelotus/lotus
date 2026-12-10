// Shared Lotus v2 HRP address codecs, testnet descriptor helper, message-signing
// type-0/2 address guards, and lotus:/xpi: BIP-21 payment URI tests.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  LOTUS_MESSAGE_SIGNING_SCHEME,
  LOTUS_PAYMENT_URI_MAX_BYTES,
  LOTUS_PAYMENT_URI_SCHEMES,
  LOTUS_V2_ATOMS_PER_XPI,
  LOTUS_V2_DECIMALS,
  LOTUS_V2_HRP_BY_NETWORK,
  LOTUS_V2_MAX_MONEY,
  LOTUS_V2_REGTEST,
  LOTUS_V2_TESTNET,
  LotusPaymentUriError,
  decodeLotusPaymentCodeByHrp,
  decodeLotusPaymentUri,
  decodeLotusV2RawAddress,
  encodeLotusPaymentCodeAddress,
  encodeLotusPaymentCodeByHrp,
  encodeLotusV2Address,
  encodeLotusV2RawAddress,
  encodeLotusV2RawKeyhashAddress,
  formatLotusAtomsToXpi,
  formatLotusPaymentUri,
  hasLotusPaymentUriScheme,
  isLotusV2AddressHrp,
  looksLikeLotusV2Address,
  lotusPaymentCodePublicKeys,
  lotusV2AddressReason,
  lotusV2BranchLeaf,
  lotusV2Keyhash,
  lotusV2KeyhashProgram,
  lotusV2TestnetDescriptor,
  lotusXOnlyPublicKey,
  parseLotusPaymentUri,
  parseLotusXpiToAtoms,
  signLotusMessage,
  verifyLotusMessage,
} from '../src/lotus-v2.js'

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const fromHex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'))

const MAINNET_TYPE0 =
  'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx'
const REGTEST_SCALAR1_TYPE1 =
  'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u'

const TYPE1_VECTORS: ReadonlyArray<{
  readonly hrp: 'xpi' | 'txpi' | 'rxpi'
  readonly payload: string
  readonly address: string
}> = [
  {
    hrp: 'xpi',
    payload: '0000000000000000000000000000000000000000000000000000000000000000',
    address:
      'xpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqy55tqxnx',
  },
  {
    hrp: 'xpi',
    payload: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    address:
      'xpi1plllllllllllllllllllllllllllllllllllllllllllllllllllszpzge9ly',
  },
  {
    hrp: 'xpi',
    payload: 'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7',
    address:
      'xpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsxn7e05rp',
  },
  {
    hrp: 'txpi',
    payload: '0000000000000000000000000000000000000000000000000000000000000000',
    address:
      'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq8leduj7d',
  },
  {
    hrp: 'txpi',
    payload: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    address:
      'txpi1plllllllllllllllllllllllllllllllllllllllllllllllllllsp20w93j0',
  },
  {
    hrp: 'txpi',
    payload: 'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7',
    address:
      'txpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlms9cnlnqw2',
  },
  {
    hrp: 'rxpi',
    payload: '0000000000000000000000000000000000000000000000000000000000000000',
    address:
      'rxpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqzddx2qym',
  },
  {
    hrp: 'rxpi',
    payload: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    address:
      'rxpi1plllllllllllllllllllllllllllllllllllllllllllllllllllsycm9nrge',
  },
  {
    hrp: 'rxpi',
    payload: 'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7',
    address:
      'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u',
  },
]

describe('Shared Lotus v2 HRP address codecs (node-pwa / explorer / vase-web)', () => {
  const addressFixture = JSON.parse(
    readFileSync(
      join(__dirname, 'fixtures/lotus-v2/lotus_v2_address.json'),
      'utf8',
    ),
  ) as {
    valid: Array<{ hrp: string; root: string; address: string }>
    invalid: Array<{ address: string; reason: string }>
  }

  test('HRP table and quick prefix helpers cover mainnet, testnet, and regtest', () => {
    expect(LOTUS_V2_HRP_BY_NETWORK).toEqual({
      mainnet: 'xpi',
      testnet: 'txpi',
      regtest: 'rxpi',
      main: 'xpi',
      test: 'txpi',
    })
    expect(isLotusV2AddressHrp('xpi')).toBe(true)
    expect(isLotusV2AddressHrp('txpi')).toBe(true)
    expect(isLotusV2AddressHrp('rxpi')).toBe(true)
    expect(isLotusV2AddressHrp('btc')).toBe(false)
    expect(looksLikeLotusV2Address(`  ${MAINNET_TYPE0.toUpperCase()} `)).toBe(
      true,
    )
    expect(looksLikeLotusV2Address(REGTEST_SCALAR1_TYPE1)).toBe(true)
    expect(looksLikeLotusV2Address('ecash:qq123')).toBe(false)
  })

  test('every valid and invalid lotus_v2_address.json vector matches via decodeLotusV2RawAddress', () => {
    for (const v of addressFixture.valid) {
      const decoded = decodeLotusV2RawAddress(v.address, v.hrp)
      expect(decoded.ok).toBe(true)
      if (!decoded.ok || decoded.value.destination.type !== 0)
        throw new Error('expected type-0 decode')
      expect(decoded.value.hrp).toBe(v.hrp)
      expect(decoded.value.address).toBe(v.address.toLowerCase())
      expect(hex(decoded.value.destination.root)).toBe(v.root)
      expect(encodeLotusV2RawAddress(v.hrp, 0, fromHex(v.root))).toBe(
        v.address.toLowerCase(),
      )
    }

    for (const v of addressFixture.invalid) {
      // Even when expectedHrp is 'rxpi', format/checksum errors take precedence over wrong-network.
      const decoded = decodeLotusV2RawAddress(v.address, 'rxpi')
      expect(decoded.ok).toBe(false)
      if (decoded.ok) throw new Error('expected invalid')
      expect(lotusV2AddressReason(decoded.error.code)).toBe(v.reason)
    }
  })

  test('all 9 type-1 xpiaddr vectors match and compute explorer BranchLeaf roots without a chain descriptor', () => {
    for (const v of TYPE1_VECTORS) {
      const payload = fromHex(v.payload)
      expect(encodeLotusV2RawKeyhashAddress(v.hrp, payload)).toBe(v.address)
      const decoded = decodeLotusV2RawAddress(v.address.toUpperCase(), v.hrp)
      expect(decoded.ok).toBe(true)
      if (!decoded.ok || decoded.value.destination.type !== 1)
        throw new Error('expected type-1 decode')
      expect(decoded.value.address).toBe(v.address)
      expect(hex(decoded.value.destination.keyhash)).toBe(v.payload)
      const expectedProgram = lotusV2KeyhashProgram(payload)
      const expectedRoot = lotusV2BranchLeaf(LOTUS_V2_REGTEST, expectedProgram)
      expect(decoded.value.destination.program).toEqual(expectedProgram)
      expect(decoded.value.destination.root).toEqual(expectedRoot)
    }
    const firstVector = TYPE1_VECTORS[0]
    if (!firstVector) throw new Error('missing vector')
    const wrongNet = decodeLotusV2RawAddress(firstVector.address, 'txpi')
    expect(wrongNet).toEqual({
      ok: false,
      error: { code: 'wrong-network', network: 'mainnet' },
    })
  })

  test('HRP-based payment-code codec round-trips mainnet/testnet/regtest and rejects invalid x-only keys', () => {
    const scanSecret = new Uint8Array(32).fill(0x21)
    const spendSecret = new Uint8Array(32).fill(0x42)
    const code = lotusPaymentCodePublicKeys(scanSecret, spendSecret)

    for (const hrp of ['xpi', 'txpi', 'rxpi'] as const) {
      const encoded = encodeLotusPaymentCodeByHrp(hrp, code)
      expect(encoded.startsWith(`${hrp}1z`)).toBe(true)
      const decoded = decodeLotusPaymentCodeByHrp(encoded.toUpperCase(), hrp)
      expect(decoded.ok).toBe(true)
      if (!decoded.ok) throw new Error('decode failed')
      expect(decoded.value.address).toBe(encoded)
      expect(decoded.value.scanPublicKey).toEqual(code.scanPublicKey)
      expect(decoded.value.spendPublicKey).toEqual(code.spendPublicKey)
    }
    expect(encodeLotusPaymentCodeByHrp('rxpi', code)).toBe(
      encodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, code),
    )

    // Type-1 address is not a payment code.
    const notCode = decodeLotusPaymentCodeByHrp(REGTEST_SCALAR1_TYPE1)
    expect(notCode).toEqual({ ok: false, error: { code: 'unknown-version' } })
    expect(lotusV2AddressReason('invalid-payment-code-key')).toBe(
      'invalid payment-code key',
    )
  })

  test('lotusV2TestnetDescriptor constructs host-qualified testnet descriptors and rejects regtest collisions', () => {
    const desc = lotusV2TestnetDescriptor(
      'lotus-v2-public-testnet-2',
      '11'.repeat(32),
    )
    expect(desc.protocolId).toBe('lotus-v2-public-testnet-2')
    expect(desc.network).toBe('testnet')
    expect(desc.chainId).toBe('11'.repeat(32))
    expect(desc.genesisHash).toBe(LOTUS_V2_TESTNET.genesisHash)
    expect(desc.address.hrp).toBe('txpi')
    expect(() =>
      lotusV2TestnetDescriptor('lotus-v2-regtest', '11'.repeat(32)),
    ).toThrow(/distinct Lotus V2 testnet/)
    expect(() =>
      lotusV2TestnetDescriptor('lotus-v2-testnet-x', '00'.repeat(32)),
    ).toThrow(/distinct Lotus V2 testnet/)
  })

  test('message signing rejects type-0 branch-root and type-2 payment-code addresses with address-not-keyhash', () => {
    expect(LOTUS_MESSAGE_SIGNING_SCHEME).toBe(
      'lotus-chain-bound-compact-ecdsa-v1',
    )
    const secret = new Uint8Array(32)
    secret[31] = 7
    const sig = signLotusMessage(LOTUS_V2_REGTEST, secret, 'hello')
    const type0 = encodeLotusV2Address(
      LOTUS_V2_REGTEST,
      0,
      lotusV2Keyhash(lotusXOnlyPublicKey(secret)),
    )
    const code = lotusPaymentCodePublicKeys(
      new Uint8Array(32).fill(3),
      new Uint8Array(32).fill(5),
    )
    const type2 = encodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, code)
    expect(
      verifyLotusMessage(LOTUS_V2_REGTEST, type0, sig.base64, 'hello'),
    ).toEqual({ ok: false, code: 'address-not-keyhash' })
    expect(
      verifyLotusMessage(LOTUS_V2_REGTEST, type2, sig.base64, 'hello'),
    ).toEqual({ ok: false, code: 'address-not-keyhash' })
  })
})

describe('Lotus BIP-21 payment URIs (lotus: and xpi:)', () => {
  const paymentCode = encodeLotusPaymentCodeByHrp(
    'xpi',
    lotusPaymentCodePublicKeys(
      new Uint8Array(32).fill(0x13),
      new Uint8Array(32).fill(0x37),
    ),
  )

  test('parseLotusXpiToAtoms and formatLotusAtomsToXpi round-trip exact 6-decimal XPI amounts', () => {
    expect(LOTUS_V2_DECIMALS).toBe(6)
    expect(LOTUS_V2_ATOMS_PER_XPI).toBe(1_000_000n)
    expect(LOTUS_PAYMENT_URI_SCHEMES).toEqual(['lotus', 'xpi'])
    for (const [atoms, text] of [
      [1n, '0.000001'],
      [546n, '0.000546'],
      [999_780n, '0.99978'],
      [1_000_000n, '1'],
      [1_250_000n, '1.25'],
      [1_234_567n, '1.234567'],
      [LOTUS_V2_MAX_MONEY, '4611686018427.387904'],
    ] as const) {
      expect(formatLotusAtomsToXpi(atoms)).toBe(text)
      expect(parseLotusXpiToAtoms(text)).toBe(atoms)
    }
    expect(parseLotusXpiToAtoms('1.250000')).toBe(1_250_000n)
    expect(formatLotusAtomsToXpi(0n)).toBe('0')
    expect(() => formatLotusAtomsToXpi(-1n)).toThrow(RangeError)
    expect(() => formatLotusAtomsToXpi(LOTUS_V2_MAX_MONEY + 1n)).toThrow(
      RangeError,
    )
    for (const bad of [
      '',
      '0',
      '0.000000',
      '-1',
      '+1',
      '1e3',
      '1,5',
      '.',
      '1.',
      '.5',
      '0.0000001',
      '1.0000000',
      ' 1',
      '1 ',
      '0x10',
      'NaN',
      'Infinity',
      '4611686018427.387905',
    ]) {
      expect(() => parseLotusXpiToAtoms(bad)).toThrow(LotusPaymentUriError)
    }
  })

  test('parses lotus:, xpi:, web+lotus:, web+xpi:, QR uppercase, payment codes, and optional bare addresses', () => {
    expect(hasLotusPaymentUriScheme(`  lotus:${MAINNET_TYPE0} `)).toBe(true)
    expect(hasLotusPaymentUriScheme(`XPI:${MAINNET_TYPE0.toUpperCase()}`)).toBe(
      true,
    )
    expect(hasLotusPaymentUriScheme(`web+xpi:${MAINNET_TYPE0}`)).toBe(true)
    expect(hasLotusPaymentUriScheme(`web+lotus:${MAINNET_TYPE0}`)).toBe(true)
    expect(hasLotusPaymentUriScheme(MAINNET_TYPE0)).toBe(false)

    const p1 = parseLotusPaymentUri(
      `\nlotus:${MAINNET_TYPE0}?amount=1.250000&label=Coffee%20shop&message=hi+there\n`,
    )
    expect(p1).toMatchObject({
      scheme: 'lotus',
      rawScheme: 'lotus',
      address: MAINNET_TYPE0,
      recipientKind: 'address',
      hrp: 'xpi',
      network: 'mainnet',
      amountAtoms: 1_250_000n,
      amount: '1.25',
      label: 'Coffee shop',
      message: 'hi there',
      params: {
        amount: '1.25',
        label: 'Coffee shop',
        message: 'hi there',
      },
    })

    const qrUpper = parseLotusPaymentUri(`XPI:${MAINNET_TYPE0.toUpperCase()}`)
    expect(qrUpper.scheme).toBe('xpi')
    expect(qrUpper.address).toBe(MAINNET_TYPE0)
    expect(qrUpper.amountAtoms).toBeUndefined()
    expect(qrUpper.amount).toBeUndefined()

    const webXpi = parseLotusPaymentUri(`web+xpi:${REGTEST_SCALAR1_TYPE1}`)
    expect(webXpi.scheme).toBe('xpi')
    expect(webXpi.rawScheme).toBe('web+xpi')
    expect(webXpi.hrp).toBe('rxpi')
    expect(webXpi.destination.type).toBe(1)

    const webLotus = parseLotusPaymentUri(
      `WEB+LOTUS:${paymentCode.toUpperCase()}?amount=3&other=ok`,
    )
    expect(webLotus.scheme).toBe('lotus')
    expect(webLotus.rawScheme).toBe('web+lotus')
    expect(webLotus.address).toBe(paymentCode)
    expect(webLotus.recipientKind).toBe('payment-code')
    expect(webLotus.destination.type).toBe(2)
    expect(webLotus.amountAtoms).toBe(3_000_000n)
    expect(webLotus.params.other).toBe('ok')

    // Bare addresses fail by default (missing-scheme) and succeed when allowBare is true.
    expect(decodeLotusPaymentUri(MAINNET_TYPE0)).toMatchObject({
      ok: false,
      error: { code: 'missing-scheme' },
    })
    const bare = parseLotusPaymentUri(`  ${MAINNET_TYPE0.toUpperCase()}\n`, {
      allowBare: true,
    })
    expect(bare.scheme).toBe('')
    expect(bare.address).toBe(MAINNET_TYPE0)
  })

  test('enforces chain / expectedHrp network checks and allowedParams strict mode', () => {
    const regtestOk = parseLotusPaymentUri(
      `lotus:${REGTEST_SCALAR1_TYPE1}?amount=2.345678`,
      { chain: LOTUS_V2_REGTEST, allowedParams: ['amount'] },
    )
    expect(regtestOk.amountAtoms).toBe(2_345_678n)

    const wrongChain = decodeLotusPaymentUri(`lotus:${MAINNET_TYPE0}`, {
      chain: LOTUS_V2_REGTEST,
      knownChains: [LOTUS_V2_REGTEST, LOTUS_V2_TESTNET],
    })
    expect(wrongChain).toMatchObject({
      ok: false,
      error: {
        code: 'invalid-address',
        addressError: { code: 'network-not-defined', network: 'mainnet' },
      },
    })

    const testnetVector = TYPE1_VECTORS.find(v => v.hrp === 'txpi')
    if (!testnetVector) throw new Error('missing txpi vector')
    const testnetAddr = testnetVector.address
    const wrongNet = decodeLotusPaymentUri(`xpi:${testnetAddr}`, {
      chain: LOTUS_V2_REGTEST,
      knownChains: [LOTUS_V2_REGTEST, LOTUS_V2_TESTNET],
    })
    expect(wrongNet).toMatchObject({
      ok: false,
      error: {
        code: 'invalid-address',
        addressError: { code: 'wrong-network', network: 'testnet' },
      },
    })

    const disallowedParam = decodeLotusPaymentUri(
      `lotus:${REGTEST_SCALAR1_TYPE1}?amount=1&return=https%3A%2F%2Fevil.example`,
      { allowedParams: ['amount'] },
    )
    expect(disallowedParam).toMatchObject({
      ok: false,
      error: { code: 'invalid-parameter', parameter: 'return' },
    })
  })

  test('rejects malformed schemes, authorities, fragments, duplicates, req-*, and noncanonical encodings', () => {
    const cases: ReadonlyArray<[string, string]> = [
      ['   ', 'empty-uri'],
      [
        `lotus:${MAINNET_TYPE0}${'a'.repeat(LOTUS_PAYMENT_URI_MAX_BYTES)}`,
        'uri-too-long',
      ],
      [`bitcoin:${MAINNET_TYPE0}`, 'unsupported-scheme'],
      [`ecash:${MAINNET_TYPE0}`, 'unsupported-scheme'],
      [`lotus://${MAINNET_TYPE0}?amount=1`, 'authority-not-allowed'],
      [`xpi://${MAINNET_TYPE0}`, 'authority-not-allowed'],
      [`lotus:${MAINNET_TYPE0}?`, 'empty-query'],
      [`lotus:${MAINNET_TYPE0}?amount=1#comment`, 'forbidden-characters'],
      [`lotus:${MAINNET_TYPE0}?amount=1#`, 'forbidden-characters'],
      [`lotus:${MAINNET_TYPE0} ?amount=1`, 'forbidden-characters'],
      [`lotus:${MAINNET_TYPE0}?amount=1&`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?&amount=1`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?amount=1&&label=x`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?amount`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?amount=1&%61mount=2`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?Amount=1`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?__proto__=1`, 'invalid-parameter'],
      [`lotus:${MAINNET_TYPE0}?amount=1&amount=2`, 'duplicate-parameter'],
      [`lotus:${MAINNET_TYPE0}?amount=1&Amount=2`, 'duplicate-parameter'],
      [
        `lotus:${MAINNET_TYPE0}?amount=1&req-extra=yes`,
        'unsupported-required-parameter',
      ],
      [`lotus:${MAINNET_TYPE0}?label=%E0`, 'invalid-encoding'],
      [`lotus:${MAINNET_TYPE0}?label=%ZZ`, 'invalid-encoding'],
      [`lotus:${MAINNET_TYPE0}?label=%C0%AF`, 'invalid-encoding'],
      [`lotus:${MAINNET_TYPE0}?label=%ED%A0%80`, 'invalid-encoding'],
      [`lotus:${MAINNET_TYPE0}?amount=0`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=-1`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=+1`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=1+`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=1e6`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=%31`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=1.`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=.5`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=0.0000001`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=1.0000000`, 'invalid-amount'],
      [`lotus:${MAINNET_TYPE0}?amount=4611686018427.387905`, 'invalid-amount'],
      ['lotus:lotus_16PSJInvalid', 'invalid-address'],
    ]

    for (const [uri, expectedCode] of cases) {
      const res = decodeLotusPaymentUri(uri)
      expect(res.ok ? 'ok' : res.error.code).toBe(expectedCode)
    }
  })

  test('formatLotusPaymentUri formats canonical lotus: and xpi: URIs, QR uppercase mode, and round-trips UTF-8 metadata', () => {
    expect(
      formatLotusPaymentUri({ address: MAINNET_TYPE0.toUpperCase() }),
    ).toBe(`lotus:${MAINNET_TYPE0}`)
    expect(
      formatLotusPaymentUri(
        { address: MAINNET_TYPE0, amountAtoms: 1_250_000n },
        { scheme: 'lotus' },
      ),
    ).toBe(`lotus:${MAINNET_TYPE0}?amount=1.25`)
    expect(
      formatLotusPaymentUri(
        { address: MAINNET_TYPE0 },
        { scheme: 'xpi', qr: true },
      ),
    ).toBe(`XPI:${MAINNET_TYPE0.toUpperCase()}`)
    expect(
      formatLotusPaymentUri(
        { address: MAINNET_TYPE0 },
        { scheme: 'lotus', qr: true },
      ),
    ).toBe(`LOTUS:${MAINNET_TYPE0.toUpperCase()}`)
    // When parameters are present, qr: true keeps lowercase URI per addresses.md.
    const withMeta = formatLotusPaymentUri(
      {
        address: paymentCode,
        amount: '3.250000',
        label: 'Café & Co + Friends',
        message: ' Lotus 🪷 ',
      },
      { scheme: 'xpi', qr: true },
    )
    expect(withMeta.startsWith(`xpi:${paymentCode}?amount=3.25&`)).toBe(true)
    const roundTrip = parseLotusPaymentUri(withMeta)
    expect(roundTrip).toMatchObject({
      scheme: 'xpi',
      address: paymentCode,
      recipientKind: 'payment-code',
      amountAtoms: 3_250_000n,
      amount: '3.25',
      label: 'Café & Co + Friends',
      message: ' Lotus 🪷 ',
    })

    expect(() =>
      formatLotusPaymentUri({ address: MAINNET_TYPE0, amountAtoms: 0n }),
    ).toThrow(LotusPaymentUriError)
    expect(() =>
      formatLotusPaymentUri({
        address: MAINNET_TYPE0,
        amountAtoms: 1_000_000n,
        amount: '2',
      }),
    ).toThrow(LotusPaymentUriError)
  })
})
