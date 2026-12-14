// Lotus application message signing against the canonical vectors:
// - sdk/fixtures/message-signing/digests-v1.json (independently generated
//   digest preimages, read in place).
// - docs/lotus/message-signing.md "Independent digest vector": secret
//   scalar 1, compact signature produced by lotusd's libsecp256k1 signer.
// - docs/lotus/addresses.md "Type 1": the scalar-1 regtest address.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { commissionedRegtest } from './commissioned-profile.js'

import {
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  type LotusChainDescriptor,
  lotusKeyhashAddressOfSecret,
  lotusMessageDigest,
  lotusMessagePreimage,
  recoverLotusMessageKeyhash,
  signLotusMessage,
  verifyLotusMessage,
} from '../src/lotus.js'

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const fromHex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'))

interface DigestCase {
  name: string
  chainId: string
  message: string
  utf8: string
  lengthPrefix: string
  digest: string
  signature?: string
}
const vectors = JSON.parse(
  readFileSync(
    join(__dirname, '../../../fixtures/message-signing/digests-v1.json'),
    'utf8',
  ),
) as { schema: string; cases: DigestCase[] }

const withChainId = (chainId: string): LotusChainDescriptor =>
  ({ ...LOTUS_REGTEST, chainId } as LotusChainDescriptor)

const SECRET_ONE = fromHex('00'.repeat(31) + '01')
const PUBLISHED_MESSAGE = '  Lotus message\nwith whitespace\t'
const PUBLISHED_SIGNATURE =
  'IP7/Qe4Hwq9jlGfz3Gm0ADQN7fPip/HUDoSvozREAZ4bP2qZWMaD8HPLXthcQS5SPn9j59HTAEBdSsFTX3186ZM='
const SCALAR_ONE_REGTEST =
  'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u'

describe('Lotus message digest (digests-v1)', () => {
  test('schema', () =>
    expect(vectors.schema).toBe('lotus/message-digest-vectors/1'))
  test.each(vectors.cases.map(c => [c.name, c] as const))('%s', (_, c) => {
    const chain = withChainId(c.chainId)
    const preimage = lotusMessagePreimage(chain, c.message)
    const tail = c.lengthPrefix + c.utf8
    expect(hex(preimage).endsWith(c.chainId + tail)).toBe(true)
    expect(hex(lotusMessageDigest(chain, c.message))).toBe(c.digest)
    expect(hex(lotusMessageDigest(chain, fromHex(c.utf8)))).toBe(c.digest)
  })
})

describe('Lotus compact message proof', () => {
  test('verifies the published proof in the renamed regtest signing domain', () => {
    const vector = vectors.cases.find(
      c => c.name === 'Published renamed regtest whitespace',
    )
    if (!vector?.signature) throw new Error('Missing renamed regtest signature')
    expect(
      verifyLotusMessage(
        withChainId(vector.chainId),
        SCALAR_ONE_REGTEST,
        vector.signature,
        vector.message,
      ).ok,
    ).toBe(true)
    expect(
      verifyLotusMessage(
        withChainId('00'.repeat(32)),
        SCALAR_ONE_REGTEST,
        vector.signature,
        vector.message,
      ).ok,
    ).toBe(false)
  })

  test('reproduces the published lotusd signature byte for byte', () => {
    const signature = signLotusMessage(
      commissionedRegtest,
      SECRET_ONE,
      PUBLISHED_MESSAGE,
    )
    expect(signature.base64).toBe(PUBLISHED_SIGNATURE)
    expect(signature.bytes[0]).toBeGreaterThanOrEqual(31)
    expect(signature.bytes[0]).toBeLessThanOrEqual(34)
  })

  test('independent ECDSA verification of r,s over the published digest', () => {
    const bytes = Uint8Array.from(Buffer.from(PUBLISHED_SIGNATURE, 'base64'))
    const digest = lotusMessageDigest(commissionedRegtest, PUBLISHED_MESSAGE)
    expect(hex(digest)).toBe(
      '7564181309ced3fbd11303d70a957bb62984da700bfd4c6078e16303f66503f7',
    )
    const publicKey = secp256k1.getPublicKey(SECRET_ONE, true)
    expect(
      secp256k1.verify(bytes.slice(1), digest, publicKey, { lowS: true }),
    ).toBe(true)
  })

  test('scalar-1 type-1 address and verification', () => {
    expect(lotusKeyhashAddressOfSecret(commissionedRegtest, SECRET_ONE)).toBe(
      SCALAR_ONE_REGTEST,
    )
    expect(
      verifyLotusMessage(
        commissionedRegtest,
        SCALAR_ONE_REGTEST,
        PUBLISHED_SIGNATURE,
        PUBLISHED_MESSAGE,
      ).ok,
    ).toBe(true)
  })

  test('preserves whitespace exactly', () => {
    for (const altered of [
      PUBLISHED_MESSAGE.trim(),
      PUBLISHED_MESSAGE.replace('\n', '\r\n'),
      PUBLISHED_MESSAGE + ' ',
    ]) {
      expect(
        verifyLotusMessage(
          commissionedRegtest,
          SCALAR_ONE_REGTEST,
          PUBLISHED_SIGNATURE,
          altered,
        ),
      ).toEqual({ ok: false, code: 'not-signed' })
    }
  })

  test('rejects another key, network and address type', () => {
    const other = lotusKeyhashAddressOfSecret(
      commissionedRegtest,
      fromHex('00'.repeat(31) + '02'),
    )
    expect(
      verifyLotusMessage(
        commissionedRegtest,
        other,
        PUBLISHED_SIGNATURE,
        PUBLISHED_MESSAGE,
      ),
    ).toEqual({ ok: false, code: 'not-signed' })
    const testnetAddress = lotusKeyhashAddressOfSecret(
      LOTUS_TESTNET,
      SECRET_ONE,
    )
    expect(
      verifyLotusMessage(
        commissionedRegtest,
        testnetAddress,
        PUBLISHED_SIGNATURE,
        PUBLISHED_MESSAGE,
      ),
    ).toEqual({ ok: false, code: 'address-wrong-network' })
    // Same key, other chain ID: the testnet digest differs, so recovery yields another key.
    expect(
      verifyLotusMessage(
        LOTUS_TESTNET,
        testnetAddress,
        PUBLISHED_SIGNATURE,
        PUBLISHED_MESSAGE,
      ),
    ).toEqual({ ok: false, code: 'not-signed' })
    expect(
      verifyLotusMessage(
        commissionedRegtest,
        SCALAR_ONE_REGTEST.toUpperCase(),
        PUBLISHED_SIGNATURE,
        PUBLISHED_MESSAGE,
      ),
    ).toEqual({ ok: false, code: 'address-invalid' })
  })

  test('rejects malformed, noncanonical and malleated proofs', () => {
    const bytes = Uint8Array.from(Buffer.from(PUBLISHED_SIGNATURE, 'base64'))
    const check = (signature: string | Uint8Array) =>
      verifyLotusMessage(
        commissionedRegtest,
        SCALAR_ONE_REGTEST,
        signature,
        PUBLISHED_MESSAGE,
      )
    expect(check(PUBLISHED_SIGNATURE.slice(0, -4))).toEqual({
      ok: false,
      code: 'signature-malformed',
    })
    expect(check(` ${PUBLISHED_SIGNATURE}`)).toEqual({
      ok: false,
      code: 'signature-malformed',
    })
    expect(check(PUBLISHED_SIGNATURE.replace('=', ''))).toEqual({
      ok: false,
      code: 'signature-malformed',
    })
    // A noncanonical final symbol decodes to the same bytes under lax decoders.
    expect(check(PUBLISHED_SIGNATURE.slice(0, -2) + 'N=')).toEqual({
      ok: false,
      code: 'signature-malformed',
    })
    for (const header of [27, 30, 35]) {
      const changed = Uint8Array.from(bytes)
      changed[0] = header
      expect(check(changed)).toEqual({ ok: false, code: 'signature-header' })
    }
    const n = secp256k1.CURVE.n
    let s = 0n
    for (const byte of bytes.slice(33)) s = (s << 8n) | BigInt(byte)
    const high = n - s
    const malleated = Uint8Array.from(bytes)
    malleated.set(fromHex(high.toString(16).padStart(64, '0')), 33)
    malleated[0] = bytes[0] === 31 ? 32 : 31
    expect(check(malleated)).toEqual({ ok: false, code: 'signature-high-s' })
    const zero = Uint8Array.from(bytes)
    zero.fill(0, 1, 33)
    expect(check(zero)).toEqual({ ok: false, code: 'signature-invalid' })
  })

  test('round trip with recovered keyhash', () => {
    const secret = fromHex('11'.repeat(32))
    const message = 'Sign in\n\u00e9\u{1F600}'
    const { base64 } = signLotusMessage(LOTUS_TESTNET, secret, message)
    const address = lotusKeyhashAddressOfSecret(LOTUS_TESTNET, secret)
    expect(verifyLotusMessage(LOTUS_TESTNET, address, base64, message).ok).toBe(
      true,
    )
    const recovered = recoverLotusMessageKeyhash(LOTUS_TESTNET, base64, message)
    expect(recovered.ok).toBe(true)
  })

  test('rejects unpaired surrogates rather than replacing them', () => {
    expect(() => lotusMessageDigest(LOTUS_REGTEST, 'a\ud800')).toThrow(
      RangeError,
    )
  })
})
