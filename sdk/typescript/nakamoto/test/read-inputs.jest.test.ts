// Read inputs (flags 05) against the node's vector (lotusd
// src/lotus_v2/test_vm.cpp ReadInputVector, branch feat/read-only-inputs).

import {
  LOTUS_REGTEST,
  type LotusChainDescriptor,
  type LotusTransaction,
  LotusFormatError,
  decodeLotusOutput,
  decodeLotusTransaction,
  encodeLotusRead,
  encodeLotusTransaction,
  lotusReadsRoot,
  lotusSignatureMessage,
  lotusTemplatePaymentSize,
  lotusPublicKeyTemplate,
  lotusTransactionIdentities,
} from '../src/lotus'

const hex = (b: Uint8Array) =>
  Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
const bytes = (text: string) =>
  Uint8Array.from(text.match(/../g) ?? [], b => parseInt(b, 16))

const chain: LotusChainDescriptor = {
  ...LOTUS_REGTEST,
  chainId: Array.from({ length: 32 }, (_, i) =>
    i.toString(16).padStart(2, '0'),
  ).join(''),
}

const HEADER_3 = '07000000000000000000000003000100'
const SPEND =
  '1111111111111111111111111111111111111111111111111111111111111111' +
  '00000000ffffffff010001014e0000'
const READ_1 =
  '2222222222222222222222222222222222222222222222222222222222222222' +
  '01000000ffffffff05'
const READ_2 =
  '3333333333333333333333333333333333333333333333333333333333333333' +
  '02000000ffffffff05'
const OUTPUT =
  '00e80300000000000001' +
  '469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100'
const WIRE = HEADER_3 + SPEND + READ_1 + READ_2 + OUTPUT
const WIRE_NO_READS = '07000000000000000000000001000100' + SPEND + OUTPUT

const COIN = decodeLotusOutput(
  bytes(
    '00d00700000000000001' +
      '469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100',
  ),
)

const sighashes = (tx: LotusTransaction) =>
  ([0, 1, 2] as const).map(mode =>
    hex(
      lotusSignatureMessage(chain, tx, [COIN], {
        inputIndex: 0,
        witnessIndex: 0,
        mode,
      }),
    ),
  )

const refused = (wire: string, reason: string) => {
  let error: unknown
  try {
    decodeLotusTransaction(chain, bytes(wire))
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(LotusFormatError)
  expect((error as LotusFormatError).reason).toBe(reason)
}

describe('Lotus read inputs', () => {
  test('the node vector: wire, identities, ReadsRoot and signatures', () => {
    const tx = decodeLotusTransaction(chain, bytes(WIRE))
    expect(tx.inputs).toHaveLength(1)
    expect(tx.reads).toHaveLength(2)
    expect(hex(tx.reads![0]!.txid)).toBe('22'.repeat(32))
    expect(tx.reads![0]!.index).toBe(1)
    expect(tx.reads![1]!.index).toBe(2)
    expect(hex(encodeLotusRead(tx.reads![1]!))).toBe(READ_2)
    expect(hex(encodeLotusTransaction(chain, tx))).toBe(WIRE)
    const ids = lotusTransactionIdentities(chain, tx)
    expect(hex(ids.txid)).toBe(
      '73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7',
    )
    expect(hex(ids.txhash)).toBe(
      '5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc',
    )
    const readsRoot =
      '3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d'
    expect(hex(ids.readsRoot!)).toBe(readsRoot)
    expect(hex(lotusReadsRoot(chain, tx)!)).toBe(readsRoot)
    expect(sighashes(tx)).toEqual([
      '96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18',
      '6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028',
      '9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa',
    ])
  })

  test('without reads the transaction is unchanged', () => {
    const withReads = decodeLotusTransaction(chain, bytes(WIRE))
    const tx: LotusTransaction = {
      lock: withReads.lock,
      inputs: withReads.inputs,
      outputs: withReads.outputs,
    }
    expect(hex(encodeLotusTransaction(chain, tx))).toBe(WIRE_NO_READS)
    expect(hex(encodeLotusTransaction(chain, { ...tx, reads: [] }))).toBe(
      WIRE_NO_READS,
    )
    const decoded = decodeLotusTransaction(chain, bytes(WIRE_NO_READS))
    expect(decoded.reads).toBeUndefined()
    const ids = lotusTransactionIdentities(chain, tx)
    expect(hex(ids.txid)).toBe(
      '7fec5dcfaf236d7e0a3d26f6cfdd2c5d441ff59b51a4299d6d0e112be5cfd666',
    )
    expect(ids.readsRoot).toBeUndefined()
    expect(lotusReadsRoot(chain, tx)).toBeUndefined()
    expect(sighashes(tx)).toEqual([
      'd9b061fa60971d9ee3b7b42b275d76d01e01ad518116ae31e12e5656c3e178ee',
      'ceb08021a20f4603065262153c83046888b0b2deefc8fc2f8ccfd59f7f073c94',
      '3fde237981bd371a9067a5869d7c27329cf065d1295bc5463845e74143af2729',
    ])
  })

  test('a read sequence other than ffffffff is refused', () => {
    refused(
      HEADER_3 +
        SPEND +
        READ_1.replace('01000000ffffffff05', '01000000feffffff05') +
        READ_2 +
        OUTPUT,
      'read input sequence',
    )
  })

  test('an input after a read is refused', () => {
    refused(HEADER_3 + READ_1 + SPEND + READ_2 + OUTPUT, 'read input order')
  })

  test('a repeated outpoint across inputs and reads is refused', () => {
    refused(HEADER_3 + SPEND + READ_1 + READ_1 + OUTPUT, 'repeated outpoint')
    const spendRead =
      '1111111111111111111111111111111111111111111111111111111111111111' +
      '00000000ffffffff05'
    refused(HEADER_3 + SPEND + spendRead + READ_2 + OUTPUT, 'repeated outpoint')
  })

  test('only reads, without a consuming input, is refused', () => {
    refused(
      '07000000000000000000000002000100' + READ_1 + READ_2 + OUTPUT,
      'transaction header',
    )
  })

  test('a coinbase with a read is refused', () => {
    const coinbase = '00'.repeat(32) + '05000000' + 'ffffffff' + '02' + '00'
    refused(
      '07000000000000000000000002000100' + coinbase + READ_1 + OUTPUT,
      'coinbase shape',
    )
  })

  test('encoding refuses the same rules', () => {
    const tx = decodeLotusTransaction(chain, bytes(WIRE))
    const read = tx.reads![0]!
    expect(() =>
      encodeLotusTransaction(chain, { ...tx, reads: [read, read] }),
    ).toThrow('repeated outpoint')
    expect(() =>
      encodeLotusTransaction(chain, {
        ...tx,
        reads: Array.from({ length: 256 }, (_, i) => ({
          txid: new Uint8Array(32).fill(0x44),
          index: i,
        })),
      }),
    ).toThrow('transaction header')
  })

  test('a read adds its 41 bytes to the payment size', () => {
    const template = lotusPublicKeyTemplate(new Uint8Array(32).fill(1))
    expect(lotusTemplatePaymentSize(template, 1, 1, 0, 2)).toBe(
      lotusTemplatePaymentSize(template, 1, 1) + 82,
    )
  })
})
