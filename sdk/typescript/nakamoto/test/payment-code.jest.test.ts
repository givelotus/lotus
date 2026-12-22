import {
  LOTUS_REGTEST,
  createLotusPaymentCodePayment,
  createLotusPaymentCodeOutputs,
  deriveLotusPaymentCodeKeys,
  decodeLotusPaymentCodeAddress,
  decodeLotusAddress,
  encodeLotusPaymentCodeAddress,
  encodeLotusOutput,
  fetchLotusPaymentCodeRecovery,
  fetchLotusPaymentNotifications,
  lotusPaymentCodePublicKeys,
  lotusPaymentCodeNotificationTag,
  normalizeLotusCoinStatus,
  recoverLotusPaymentCodeKey,
  recoverLotusPaymentCodeSpendKey,
  recoverLotusPaymentCodeTarget,
  spendableLotusBranchItems,
  type LotusBranchSpendRecord,
  type PaymentCodeFetch,
} from '../src/lotus'
import { publicFromPrivate } from '../src/keys.js'
import { polymod40 } from '../src/cashaddr.js'
import { LOTUS_ADDRESS_PREFIXES } from '../src/lotus/address.js'
import { commissionedRegtest } from './commissioned-profile.js'

const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], v => Number.parseInt(v, 16))
const hex = (data: Uint8Array) =>
  Array.from(data, v => v.toString(16).padStart(2, '0')).join('')
const b64 = (hexStr: string) => Buffer.from(hexStr, 'hex').toString('base64')
const revHex = (hexStr: string) =>
  Buffer.from(hexStr, 'hex').reverse().toString('hex')
const b64Rev = (hexStr: string) => b64(revHex(hexStr))
const key = (n: number) => bytes(n.toString(16).padStart(64, '0'))
const binding = {
  chainId: LOTUS_REGTEST.chainId,
  genesis: LOTUS_REGTEST.genesisHash,
}

test('branch inventory includes pending coins and removes marked outpoints across pages', () => {
  const old = { record: { txid: 'ac'.repeat(32), out_idx: '0' } }
  const marked = {
    record: { txid: 'AC'.repeat(32), outIdx: 0, unconfirmedSpend: {} },
  }
  const remaining = { record: { txid: 'bc'.repeat(32), out_idx: 1 } }
  const pending = { record: { txid: 'cd'.repeat(32), outIdx: 0 } }
  const pendingSpent = {
    record: { txid: 'ef'.repeat(32), outIdx: 0, unconfirmed_spend: {} },
  }
  expect(
    spendableLotusBranchItems<{ record: LotusBranchSpendRecord }>(
      [old, remaining, marked],
      [pending, pending, pendingSpent],
      item => item.record,
    ),
  ).toEqual([remaining, pending])
  expect(normalizeLotusCoinStatus(undefined, 'confirmed')).toBe('confirmed')
  expect(normalizeLotusCoinStatus('TX_STATUS_FROZEN', 'unconfirmed')).toBe(
    'frozen',
  )
  expect(normalizeLotusCoinStatus(0, 'confirmed')).toBe('unconfirmed')
  expect(() => normalizeLotusCoinStatus(3, 'unconfirmed')).toThrow(
    'unknown Lotus transaction status',
  )
})

describe('Lotus payment-code prototype', () => {
  const code = lotusPaymentCodePublicKeys(key(3), key(5))

  test('scan and spend keys are distinct deterministic BIP32 children of one wallet seed', () => {
    const seed = key(41)
    const first = deriveLotusPaymentCodeKeys(seed)
    const restored = deriveLotusPaymentCodeKeys(Uint8Array.from(seed))
    expect(hex(first.code.scanPublicKey)).toBe(hex(restored.code.scanPublicKey))
    expect(hex(first.code.spendPublicKey)).toBe(
      hex(restored.code.spendPublicKey),
    )
    expect(hex(first.code.scanPublicKey)).not.toBe(
      hex(first.code.spendPublicKey),
    )
    expect(hex(first.code.scanPublicKey)).toBe(
      '3ed7ed9b6c0be727d2cb89ac730e1321cb4245f76c2ee137ef105928667386e1',
    )
    expect(hex(first.code.spendPublicKey)).toBe(
      '91effef81f471ddc8bcc4235899dc725f33279027fd45f4d4ad83adb66ace573',
    )
    expect(hex(first.code.scanPublicKey)).toBe(
      hex(
        lotusPaymentCodePublicKeys(first.scanSecret, first.spendSecret)
          .scanPublicKey,
      ),
    )
    expect(
      hex(deriveLotusPaymentCodeKeys(seed, 1).code.spendPublicKey),
    ).not.toBe(hex(first.code.spendPublicKey))
  })

  test('encodes a type-2 network-tagged address, distinct from a spend destination', () => {
    const address = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, code)
    const decoded = decodeLotusPaymentCodeAddress(LOTUS_REGTEST, address)
    expect(hex(decoded.scanPublicKey)).toBe(hex(code.scanPublicKey))
    expect(hex(decoded.spendPublicKey)).toBe(hex(code.spendPublicKey))
    const general = decodeLotusAddress(LOTUS_REGTEST, address)
    expect(general.ok && general.value.type).toBe(2)
    expect(address).toMatch(/^rxpi1/)
    expect(() =>
      decodeLotusPaymentCodeAddress(LOTUS_REGTEST, `${address.slice(0, -1)}q`),
    ).toThrow()
  })

  test('sender and seed-recovered receiver derive exactly the same one-time key', () => {
    const commissionedBinding = {
      chainId: commissionedRegtest.chainId,
      genesis: commissionedRegtest.genesisHash,
    }
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      commissionedRegtest,
      commissionedBinding,
      keys.code,
      key(7),
    )
    expect(hex(sent.notificationBranches[0]!)).toBe(
      '81640b27c1a6821bd257c0dcd90553f58672e70bf374524d2f9e9d92049f3f93',
    )
    expect(hex(sent.notificationBranches[1]!)).toBe(
      '5cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc',
    )
    expect(hex(sent.notificationBranches[2]!)).toBe(
      '21b2f58f601b6bacf931297f6fc3fa38912e30aa127a88c37979e5f495bbe313',
    )
    expect(hex(sent.destinationKey)).toBe(
      '94d424ea793de0b39cd2d781d85b990146a68200ae9cef62a3ca18be51a4d1f6',
    )
    expect(hex(sent.destinationRoot)).toBe(
      '27769988261862e865fda444269a1a5365b29197a478215ae880f69886592f14',
    )
    expect(sent.destinationAddress).toBe(
      'rxpi1p06aruz95a6xznk4xvqxe2e3s6zyrnescgsnjar7xj68wh3l0q5asl24ag3t6',
    )
    const recovered = recoverLotusPaymentCodeKey(
      commissionedRegtest,
      commissionedBinding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      sent.notificationBranches[1]!,
    )
    expect(hex(recovered)).toBe(hex(sent.destinationKey))
    const recoveredSpendKey = recoverLotusPaymentCodeSpendKey(
      commissionedRegtest,
      commissionedBinding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      sent.notificationBranches[1]!,
    )
    const recoveredPublicKey = publicFromPrivate(recoveredSpendKey)
    expect(recoveredPublicKey.ok).toBe(true)
    if (recoveredPublicKey.ok)
      expect(hex(recoveredPublicKey.value.xOnly)).toBe(hex(sent.destinationKey))
    recoveredSpendKey.bytes.fill(0)
    const address = decodeLotusAddress(
      commissionedRegtest,
      sent.destinationAddress,
    )
    expect(address.ok && address.value.type).toBe(1)
    expect(hex(sent.destinationRoot)).not.toBe(
      hex(sent.notificationBranches[0]!),
    )
    expect(() =>
      recoverLotusPaymentCodeKey(
        commissionedRegtest,
        commissionedBinding,
        keys.code,
        key(13),
        key(17),
        sent.notificationBranches[1]!,
      ),
    ).toThrow('do not match')
  })

  test('notifications share a generic marker and use payment-specific recognition tags', () => {
    const first = deriveLotusPaymentCodeKeys(key(41))
    const second = deriveLotusPaymentCodeKeys(key(43))
    const sentFirst = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      first.code,
      key(7),
    )
    const sentSecond = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      second.code,
      key(7),
    )
    expect(hex(sentFirst.notificationBranches[0]!)).toBe(
      hex(sentSecond.notificationBranches[0]!),
    )
    expect(hex(sentFirst.notificationBranches[2]!)).not.toBe(
      hex(sentSecond.notificationBranches[2]!),
    )
  })

  test('rejects a payment-code binding whose genesis differs from the pinned descriptor', () => {
    expect(() =>
      lotusPaymentCodeNotificationTag(LOTUS_REGTEST, {
        ...binding,
        genesis: '11'.repeat(32),
      }),
    ).toThrow('does not match the chain descriptor')
  })

  test('recovery scans indexed burns, derives their exact roots, then fetches only those outputs in both Proto3 JSON hash orders', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const marker = hex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
    const notifTxid = '01' + 'ab'.repeat(30) + 'cd'
    const spendTxid = '02' + 'ef'.repeat(30) + '10'
    for (const order of [undefined, 'native'] as const) {
      const encodeHash = (h: string) =>
        order === 'native' ? b64(h) : b64Rev(h)
      const calls: Array<{ url: string; body?: string }> = []
      const fetcher: PaymentCodeFetch = async (input, init) => {
        const url = String(input)
        calls.push({ url, ...(init?.body ? { body: String(init.body) } : {}) })
        if (url.endsWith('/status'))
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ready: true,
              capabilities: { branches: true, outputs: true },
              binding: {
                // chain_id and profile_id stay raw; genesis follows Proto3 JSON hash order.
                chain_id: b64(binding.chainId),
                genesis: encodeHash(binding.genesis),
                profile_id: b64('22'.repeat(32)),
              },
            }),
          }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          any_branch?: string[]
        }
        const isNotificationQuery = body.any_branch?.[0] === encodeHash(marker)
        const items = isNotificationQuery
          ? [
              {
                record: {
                  is_burn: true,
                  txid: encodeHash('de'.repeat(32)),
                  out_idx: 2,
                  branches: [
                    encodeHash(marker),
                    encodeHash('00'.repeat(32)),
                    encodeHash('00'.repeat(32)),
                  ],
                },
              },
              {
                record: {
                  is_burn: true,
                  txid: encodeHash(notifTxid),
                  out_idx: 0,
                  branches: sent.notificationBranches.map(b =>
                    encodeHash(hex(b)),
                  ),
                },
              },
            ]
          : [
              {
                record: {
                  is_burn: false,
                  txid: encodeHash(spendTxid),
                  out_idx: 0,
                  branches: [encodeHash(hex(sent.destinationRoot))],
                },
              },
              {
                record: {
                  is_burn: false,
                  branches: [encodeHash('ff'.repeat(32))],
                },
              },
            ]
        return {
          ok: true,
          status: 200,
          json: async () => ({
            snapshot_token: 'scan-pin',
            items,
            next_cursor: '',
            exhausted: true,
          }),
        }
      }
      const orderBinding =
        order === undefined
          ? binding
          : { ...binding, rpcGenesisByteOrder: order }
      const result = await fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        LOTUS_REGTEST,
        orderBinding,
        keys.code,
        keys.scanSecret,
        keys.spendSecret,
        fetcher,
      )
      expect(result.targets).toHaveLength(1)
      expect(result.targets[0]?.notificationOutpoint).toBe(`${notifTxid}:0`)
      expect(result.activeNotificationOutpoints).toEqual([`${notifTxid}:0`])
      expect(hex(result.targets[0]!.destinationRoot)).toBe(
        hex(sent.destinationRoot),
      )
      expect(result.outputs).toHaveLength(1)
      expect(result.outputs[0]?.record).toMatchObject({
        txid: spendTxid,
        branches: [hex(sent.destinationRoot)],
      })
      expect(calls[0]?.url).toBe('https://chronik.example/status')
      expect(calls[1]?.url).toBe('https://chronik.example/branches/outputs')
      expect(calls[2]?.url).toContain('snapshot_token=scan-pin')
      expect(JSON.parse(calls[2]?.body ?? '{}').any_branch).toEqual([
        encodeHash(hex(sent.destinationRoot)),
      ])
    }
  })

  test('pending recovery changes status without a new block and excludes a marked spend', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const marker = hex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
    const txid = 'ab'.repeat(32)
    let status = 0
    let spent = false
    const fetcher: PaymentCodeFetch = async (url, init) => {
      if (String(url).endsWith('/status'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: {
              chain_id: binding.chainId,
              genesis: revHex(binding.genesis),
            },
          }),
        }
      const { any_branch } = JSON.parse(String(init?.body))
      const record =
        any_branch[0] === b64Rev(marker)
          ? {
              txid: revHex(txid),
              out_idx: 1,
              is_burn: true,
              branches: sent.notificationBranches.map(b => revHex(hex(b))),
              tx_status: status,
            }
          : {
              txid: revHex(txid),
              out_idx: 0,
              branches: [revHex(hex(sent.destinationRoot))],
              tx_status: status,
              ...(spent && {
                unconfirmed_spend: {
                  txid: 'ba'.repeat(32),
                  input_index: 0,
                  tx_status: 0,
                },
              }),
            }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          snapshot_token: 'same-tip',
          items: status === 2 ? [{ record }] : [],
          unconfirmed_items: status === 2 ? [] : [{ record }],
          exhausted: true,
        }),
      }
    }
    const recover = () =>
      fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        LOTUS_REGTEST,
        binding,
        keys.code,
        keys.scanSecret,
        keys.spendSecret,
        fetcher,
      )
    const unconfirmed = await recover()
    expect(unconfirmed.pendingTargets.map(target => target.txStatus)).toEqual([
      'unconfirmed',
    ])
    expect(unconfirmed.targets).toEqual([])
    expect(unconfirmed.activeNotificationOutpoints).toEqual([])
    expect(unconfirmed.spendableOutputs).toHaveLength(1)

    status = 1
    spent = true
    const frozen = await recover()
    expect(frozen.pendingTargets.map(target => target.txStatus)).toEqual([
      'frozen',
    ])
    expect(frozen.outputs).toMatchObject([{ record: { tx_status: 'frozen' } }])
    expect(frozen.spendableOutputs).toEqual([])

    status = 2
    const confirmed = await recover()
    expect(confirmed.pendingTargets).toEqual([])
    expect(confirmed.targets).toHaveLength(1)
    expect(confirmed.activeNotificationOutpoints).toEqual([`${txid}:1`])
    expect(confirmed.outputs).toMatchObject([
      { record: { tx_status: 'confirmed' } },
    ])
    expect(confirmed.spendableOutputs).toEqual([])
  })

  test('incremental recovery skips known notification outpoints and drops orphaned ones after a rescan', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const marker = hex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
    const outpoint = `${'ab'.repeat(32)}:0`
    let currentItems: Record<string, unknown>[] = [
      {
        record: {
          is_burn: true,
          txid: b64Rev('ab'.repeat(32)),
          out_idx: 0,
          branches: sent.notificationBranches.map(b => b64Rev(hex(b))),
        },
      },
    ]
    let outputQueries = 0
    const fetcher: PaymentCodeFetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/status'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: {
              chain_id: b64(binding.chainId),
              genesis: b64Rev(binding.genesis),
            },
          }),
        }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        any_branch?: string[]
      }
      const notificationQuery = body.any_branch?.[0] === b64Rev(marker)
      if (!notificationQuery) outputQueries += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          snapshot_token: 'new-tip-snapshot',
          items: notificationQuery
            ? currentItems
            : [{ record: { branches: [b64Rev(hex(sent.destinationRoot))] } }],
          next_cursor: '',
          exhausted: true,
        }),
      }
    }
    const first = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      fetcher,
    )
    expect(first.activeNotificationOutpoints).toEqual([outpoint])
    expect(first.targets).toHaveLength(1)
    expect(outputQueries).toBe(1)

    const second = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      fetcher,
      { knownNotificationOutpoints: first.activeNotificationOutpoints },
    )
    expect(second.activeNotificationOutpoints).toEqual([outpoint])
    expect(second.targets).toHaveLength(0)
    expect(second.outputs).toHaveLength(0)
    expect(outputQueries).toBe(1)

    currentItems = []
    const afterReorg = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      fetcher,
      { knownNotificationOutpoints: second.activeNotificationOutpoints },
    )
    expect(afterReorg.activeNotificationOutpoints).toEqual([])
    expect(afterReorg.targets).toHaveLength(0)
    expect(outputQueries).toBe(1)
  })

  test('notification is a valid zero-value burn carrying public marker and ephemeral key branches', () => {
    const sent = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      code,
      key(7),
    )
    const wire = encodeLotusOutput({
      value: 0n,
      burn: true,
      branches: sent.notificationBranches,
      paths: [],
    })
    expect(wire.length).toBeGreaterThan(0)
    expect(hex(sent.notificationBranches[0]!)).toBe(
      hex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding)),
    )
    expect(sent.notificationBranches).toHaveLength(3)
    expect(sent.notificationBranches[2]).toHaveLength(32)
  })

  test('builds the exact ordinary payment output and zero-value notification burn', () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const payment = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const outputs = createLotusPaymentCodeOutputs(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
      123456n,
    )
    expect(outputs.notification).toEqual({
      value: 0n,
      burn: true,
      branches: payment.notificationBranches,
      paths: [],
    })
    expect(outputs.payment).toEqual({
      value: 123456n,
      branches: [payment.destinationRoot],
      paths: [[0]],
    })
    expect(encodeLotusOutput(outputs.notification).length).toBeGreaterThan(0)
    expect(encodeLotusOutput(outputs.payment).length).toBeGreaterThan(0)
    expect(outputs.destinationAddress).toMatch(/^rxpi1/)
    expect(() =>
      createLotusPaymentCodeOutputs(
        LOTUS_REGTEST,
        binding,
        keys.code,
        key(7),
        0n,
      ),
    ).toThrow('must be positive')
  })

  test('Chronik scan asks for marker branch history including burns and checks network binding', async () => {
    const calls: Array<{ url: string; body?: string }> = []
    const fetcher: PaymentCodeFetch = async (input, init) => {
      calls.push({
        url: String(input),
        ...(init?.body ? { body: String(init.body) } : {}),
      })
      const value =
        calls.length === 1
          ? {
              ready: true,
              capabilities: { branches: true, outputs: true },
              binding: {
                chain_id: b64(binding.chainId),
                genesis: b64Rev(binding.genesis),
                profile_id: b64('22'.repeat(32)),
              },
            }
          : {
              snapshot_token: 'snapshot-1',
              items: [{ record: { is_burn: true } }],
              next_cursor: '',
              exhausted: true,
            }
      return { ok: true, status: 200, json: async () => value }
    }
    const found = await fetchLotusPaymentNotifications(
      'https://chronik.example/chronik',
      LOTUS_REGTEST,
      binding,
      fetcher,
    )
    expect(found).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://chronik.example/chronik/status')
    expect(calls[1]?.url).toBe(
      'https://chronik.example/chronik/branches/outputs',
    )
    expect(JSON.parse(calls[1]?.body ?? '{}')).toMatchObject({
      include_burn: true,
      page_size: 100,
    })
    const wrongNetworkFetch: PaymentCodeFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ready: true,
        capabilities: { branches: true, outputs: true },
        binding: {
          chain_id: b64(binding.chainId),
          genesis: b64('33'.repeat(32)),
          profile_id: b64('22'.repeat(32)),
        },
      }),
    })
    await expect(
      fetchLotusPaymentNotifications(
        'https://chronik.example',
        LOTUS_REGTEST,
        binding,
        wrongNetworkFetch,
      ),
    ).rejects.toThrow('different Lotus chain')

    // Mismatched hash byte order in /status binding.genesis is also rejected.
    const unreversedGenesisFetch: PaymentCodeFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ready: true,
        capabilities: { branches: true, outputs: true },
        binding: {
          chain_id: b64(binding.chainId),
          genesis: b64(binding.genesis),
          profile_id: b64('22'.repeat(32)),
        },
      }),
    })
    await expect(
      fetchLotusPaymentNotifications(
        'https://chronik.example',
        LOTUS_REGTEST,
        binding,
        unreversedGenesisFetch,
      ),
    ).rejects.toThrow('different Lotus chain')
    // Selecting native order (preview.7) accepts raw digest genesis bytes.
    const nativeCalls: string[] = []
    const nativeFound = await fetchLotusPaymentNotifications(
      'https://chronik.example',
      LOTUS_REGTEST,
      { ...binding, rpcGenesisByteOrder: 'native' },
      async (input, init) => {
        nativeCalls.push(String(input))
        if (String(input).endsWith('/status')) {
          return unreversedGenesisFetch(input, init)
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            snapshot_token: 'snapshot-native',
            items: [{ record: { is_burn: true } }],
            next_cursor: '',
            exhausted: true,
          }),
        }
      },
    )
    expect(nativeFound).toHaveLength(1)
    expect(nativeCalls).toHaveLength(2)
  })

  test('P1-1: type-2 address uses 103 payload symbols (112 body symbols) and rejects 113-symbol bodies and nonzero padding', () => {
    const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
    const encodeRaw = (hrp: 'xpi' | 'rxpi', data: number[]) => {
      const mod =
        polymod40([...data, 0, 0, 0, 0, 0, 0, 0, 0]) ^
        LOTUS_ADDRESS_PREFIXES[hrp]!.checksumConstant
      const out = [...data]
      for (let i = 0; i < 8; i += 1)
        out.push(Number((mod >> BigInt(5 * (7 - i))) & 31n))
      return `${hrp}1${out.map(d => CHARSET[d]).join('')}`
    }

    const address = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, code)
    // rxpi1 (5) + 1 (selector) + 103 (payload) + 8 (checksum) = 117 chars
    expect(address).toHaveLength(117)
    expect(address.slice('rxpi1'.length)).toHaveLength(112)

    // 113-symbol body (1 + 104 + 8) with valid checksum must be rejected as bad-length
    const overlong = encodeRaw('rxpi', [2, ...new Array(104).fill(0)])
    expect(overlong.slice('rxpi1'.length)).toHaveLength(113)
    expect(decodeLotusAddress(LOTUS_REGTEST, overlong)).toEqual({
      ok: false,
      error: { code: 'bad-length' },
    })

    // 112-symbol body with nonzero low-3 padding bit and valid checksum must be rejected as nonzero-padding
    const bodySymbols = [...address.slice('rxpi1'.length, -8)].map(ch =>
      CHARSET.indexOf(ch),
    )
    bodySymbols[bodySymbols.length - 1] =
      (bodySymbols[bodySymbols.length - 1] ?? 0) | 1
    const badPadding = encodeRaw('rxpi', bodySymbols)
    expect(decodeLotusAddress(LOTUS_REGTEST, badPadding)).toEqual({
      ok: false,
      error: { code: 'nonzero-padding' },
    })

    // P2-1: invalid secp256k1 point on another network reports invalid-payment-code-key before wrong-network
    // Payload of 64 bytes of 0xff is not a valid secp256k1 x-coordinate (exceeds field prime p)
    let p = BigInt(`0x${'ff'.repeat(64)}`) << 3n
    const badKeyGroups: number[] = []
    for (let i = 0; i < 103; i += 1) {
      badKeyGroups.unshift(Number(p & 31n))
      p >>= 5n
    }
    const wrongNetBadKey = encodeRaw('xpi', [2, ...badKeyGroups])
    expect(decodeLotusAddress(LOTUS_REGTEST, wrongNetBadKey)).toEqual({
      ok: false,
      error: { code: 'invalid-payment-code-key' },
    })
  })

  test('P1-2: Stage 1 pagination rejects a snapshot_token change on page 2', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    let branchCalls = 0
    const fetcher: PaymentCodeFetch = async input => {
      const url = String(input)
      if (url.endsWith('/status'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: {
              chain_id: binding.chainId,
              genesis: revHex(binding.genesis),
            },
          }),
        }
      branchCalls += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          snapshot_token: branchCalls === 1 ? 'snap-1' : 'snap-2',
          items: [],
          next_cursor: branchCalls === 1 ? 'cursor-2' : '',
          exhausted: branchCalls !== 1,
        }),
      }
    }
    await expect(
      fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        LOTUS_REGTEST,
        binding,
        keys.code,
        keys.scanSecret,
        keys.spendSecret,
        fetcher,
      ),
    ).rejects.toThrow('changed the pinned payment-code scan snapshot')
    expect(branchCalls).toBe(2)
  })

  test('P1-3: fetchLotusPaymentCodeRecovery fails closed on mismatched scanSecret or spendSecret before querying Chronik', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    let fetchCalls = 0
    const fetcher: PaymentCodeFetch = async () => {
      fetchCalls += 1
      throw new Error('fetcher must not be called when keys do not match')
    }
    await expect(
      fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        LOTUS_REGTEST,
        binding,
        keys.code,
        keys.scanSecret,
        key(17),
        fetcher,
      ),
    ).rejects.toThrow('do not match')
    await expect(
      fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        LOTUS_REGTEST,
        binding,
        keys.code,
        key(13),
        keys.spendSecret,
        fetcher,
      ),
    ).rejects.toThrow('do not match')
    expect(fetchCalls).toBe(0)
  })

  test('P1-4: rejects 31-byte and 33-byte public keys and ephemeral keys', () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const short31 = new Uint8Array(31).fill(1)
    const long33 = new Uint8Array(33).fill(2)
    const sent = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
    )

    for (const bad of [short31, long33]) {
      expect(() =>
        encodeLotusPaymentCodeAddress(LOTUS_REGTEST, {
          scanPublicKey: bad,
          spendPublicKey: keys.code.spendPublicKey,
        }),
      ).toThrow('32 bytes')
      expect(() =>
        encodeLotusPaymentCodeAddress(LOTUS_REGTEST, {
          scanPublicKey: keys.code.scanPublicKey,
          spendPublicKey: bad,
        }),
      ).toThrow('32 bytes')
      expect(() =>
        createLotusPaymentCodePayment(
          LOTUS_REGTEST,
          binding,
          {
            scanPublicKey: bad,
            spendPublicKey: keys.code.spendPublicKey,
          },
          key(7),
        ),
      ).toThrow('32 bytes')
      expect(() =>
        createLotusPaymentCodePayment(
          LOTUS_REGTEST,
          binding,
          {
            scanPublicKey: keys.code.scanPublicKey,
            spendPublicKey: bad,
          },
          key(7),
        ),
      ).toThrow('32 bytes')
      expect(() =>
        recoverLotusPaymentCodeSpendKey(
          LOTUS_REGTEST,
          binding,
          keys.code,
          keys.scanSecret,
          keys.spendSecret,
          bad,
        ),
      ).toThrow('32 bytes')
      expect(() =>
        recoverLotusPaymentCodeTarget(
          LOTUS_REGTEST,
          binding,
          keys.code,
          keys.scanSecret,
          keys.spendSecret,
          bad,
        ),
      ).toThrow('32 bytes')
      expect(() =>
        recoverLotusPaymentCodeTarget(
          LOTUS_REGTEST,
          binding,
          {
            scanPublicKey: bad,
            spendPublicKey: keys.code.spendPublicKey,
          },
          keys.scanSecret,
          keys.spendSecret,
          sent.notificationBranches[1]!,
        ),
      ).toThrow('32 bytes')
    }
  })

  test('P2-2 & P2-5: Stage 2 sets include_burn: false, filters burn records, and normalizes knownNotificationOutpoints case', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const marker = hex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
    const stageBodies: Array<{
      include_burn?: boolean
      any_branch?: string[]
    }> = []
    const fetcher: PaymentCodeFetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/status'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: {
              chain_id: binding.chainId,
              genesis: revHex(binding.genesis),
            },
          }),
        }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        include_burn?: boolean
        any_branch?: string[]
      }
      stageBodies.push(body)
      const isNotification = body.any_branch?.[0] === b64Rev(marker)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          snapshot_token: 'snap-burn-filter',
          items: isNotification
            ? [
                {
                  record: {
                    is_burn: true,
                    txid: b64Rev('ab'.repeat(32)),
                    out_idx: 0,
                    branches: sent.notificationBranches.map(b =>
                      b64Rev(hex(b)),
                    ),
                  },
                },
              ]
            : [
                {
                  record: {
                    is_burn: true,
                    branches: [b64Rev(hex(sent.destinationRoot))],
                  },
                },
                {
                  record: {
                    is_burn: false,
                    branches: [b64Rev(hex(sent.destinationRoot))],
                  },
                },
              ],
          next_cursor: '',
          exhausted: true,
        }),
      }
    }

    const first = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      fetcher,
    )
    expect(stageBodies[0]?.include_burn).toBe(true)
    expect(stageBodies[1]?.include_burn).toBe(false)
    expect(first.outputs).toHaveLength(1)

    // Uppercase knownNotificationOutpoints should still match and skip Stage 2
    const second = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      fetcher,
      { knownNotificationOutpoints: [`${'AB'.repeat(32)}:0`] },
    )
    expect(second.targets).toHaveLength(0)
    expect(second.activeNotificationOutpoints).toEqual([`${'ab'.repeat(32)}:0`])
    expect(stageBodies).toHaveLength(3)
  })
})
