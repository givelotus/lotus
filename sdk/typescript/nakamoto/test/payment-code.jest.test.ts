import {
  LOTUS_V2_REGTEST,
  createLotusPaymentCodePayment,
  createLotusPaymentCodeOutputs,
  deriveLotusPaymentCodeKeys,
  decodeLotusPaymentCodeAddress,
  decodeLotusV2Address,
  encodeLotusPaymentCodeAddress,
  encodeLotusV2Output,
  fetchLotusPaymentCodeRecovery,
  fetchLotusPaymentNotifications,
  lotusPaymentCodePublicKeys,
  lotusPaymentCodeNotificationTag,
  recoverLotusPaymentCodeKey,
  recoverLotusPaymentCodeSpendKey,
  type PaymentCodeFetch,
} from '../src/lotus-v2'
import { publicFromPrivate } from '../src/keys.js'

const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], v => Number.parseInt(v, 16))
const hex = (data: Uint8Array) =>
  Array.from(data, v => v.toString(16).padStart(2, '0')).join('')
const key = (n: number) => bytes(n.toString(16).padStart(64, '0'))
const binding = {
  chainId: LOTUS_V2_REGTEST.chainId,
  genesis: LOTUS_V2_REGTEST.genesisHash,
}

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
    const address = encodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, code)
    const decoded = decodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, address)
    expect(hex(decoded.scanPublicKey)).toBe(hex(code.scanPublicKey))
    expect(hex(decoded.spendPublicKey)).toBe(hex(code.spendPublicKey))
    const general = decodeLotusV2Address(LOTUS_V2_REGTEST, address)
    expect(general.ok && general.value.type).toBe(2)
    expect(address).toMatch(/^rxpi1/)
    expect(() =>
      decodeLotusPaymentCodeAddress(
        LOTUS_V2_REGTEST,
        `${address.slice(0, -1)}q`,
      ),
    ).toThrow()
  })

  test('sender and seed-recovered receiver derive exactly the same one-time key', () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_V2_REGTEST,
      binding,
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
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      sent.notificationBranches[1]!,
    )
    expect(hex(recovered)).toBe(hex(sent.destinationKey))
    const recoveredSpendKey = recoverLotusPaymentCodeSpendKey(
      LOTUS_V2_REGTEST,
      binding,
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
    const address = decodeLotusV2Address(
      LOTUS_V2_REGTEST,
      sent.destinationAddress,
    )
    expect(address.ok && address.value.type).toBe(1)
    expect(hex(sent.destinationRoot)).not.toBe(
      hex(sent.notificationBranches[0]!),
    )
    expect(() =>
      recoverLotusPaymentCodeKey(
        LOTUS_V2_REGTEST,
        binding,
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
      LOTUS_V2_REGTEST,
      binding,
      first.code,
      key(7),
    )
    const sentSecond = createLotusPaymentCodePayment(
      LOTUS_V2_REGTEST,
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
      lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, {
        ...binding,
        genesis: '11'.repeat(32),
      }),
    ).toThrow('does not match the chain descriptor')
  })

  test('recovery scans indexed burns, derives their exact roots, then fetches only those outputs', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const marker = hex(
      lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding),
    )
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
              chain_id: binding.chainId,
              genesis: binding.genesis,
              profile_id: '22'.repeat(32),
            },
          }),
        }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        any_branch?: string[]
      }
      const isNotificationQuery = body.any_branch?.[0] === marker
      const items = isNotificationQuery
        ? [
            {
              record: {
                is_burn: true,
                txid: 'de'.repeat(32),
                out_idx: '2',
                branches: [marker, '00'.repeat(32), '00'.repeat(32)],
              },
            },
            {
              record: {
                is_burn: true,
                txid: 'ab'.repeat(32),
                out_idx: '0',
                branches: sent.notificationBranches.map(hex),
              },
            },
          ]
        : [
            {
              record: { is_burn: false, branches: [hex(sent.destinationRoot)] },
            },
            {
              record: { is_burn: false, branches: ['ff'.repeat(32)] },
            },
          ]
      return {
        ok: true,
        status: 200,
        json: async () => ({
          snapshot_token: 'scan-pin',
          data: { items, next_cursor: null, exhausted: true },
        }),
      }
    }
    const result = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      fetcher,
    )
    expect(result.targets).toHaveLength(1)
    expect(result.targets[0]?.notificationOutpoint).toBe(`${'ab'.repeat(32)}:0`)
    expect(result.activeNotificationOutpoints).toEqual([`${'ab'.repeat(32)}:0`])
    expect(hex(result.targets[0]!.destinationRoot)).toBe(
      hex(sent.destinationRoot),
    )
    expect(result.outputs).toHaveLength(1)
    expect(calls[2]?.url).toContain('snapshot_token=scan-pin')
    expect(JSON.parse(calls[2]?.body ?? '{}').any_branch).toEqual([
      hex(sent.destinationRoot),
    ])
    expect(result.outputs).toHaveLength(1)
  })

  test('incremental recovery skips known notification outpoints and drops orphaned ones after a rescan', async () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const sent = createLotusPaymentCodePayment(
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const marker = hex(
      lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding),
    )
    const outpoint = `${'ab'.repeat(32)}:0`
    let currentItems: Record<string, unknown>[] = [
      {
        record: {
          is_burn: true,
          txid: 'ab'.repeat(32),
          out_idx: '0',
          branches: sent.notificationBranches.map(hex),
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
            binding: { chain_id: binding.chainId, genesis: binding.genesis },
          }),
        }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        any_branch?: string[]
      }
      const notificationQuery = body.any_branch?.[0] === marker
      if (!notificationQuery) outputQueries += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          snapshot_token: 'new-tip-snapshot',
          data: {
            items: notificationQuery
              ? currentItems
              : [{ record: { branches: [hex(sent.destinationRoot)] } }],
            next_cursor: null,
            exhausted: true,
          },
        }),
      }
    }
    const first = await fetchLotusPaymentCodeRecovery(
      'https://chronik.example',
      LOTUS_V2_REGTEST,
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
      LOTUS_V2_REGTEST,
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
      LOTUS_V2_REGTEST,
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
      LOTUS_V2_REGTEST,
      binding,
      code,
      key(7),
    )
    const wire = encodeLotusV2Output({
      value: 0n,
      burn: true,
      branches: sent.notificationBranches,
      paths: [],
    })
    expect(wire.length).toBeGreaterThan(0)
    expect(hex(sent.notificationBranches[0]!)).toBe(
      hex(lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding)),
    )
    expect(sent.notificationBranches).toHaveLength(3)
    expect(sent.notificationBranches[2]).toHaveLength(32)
  })

  test('builds the exact ordinary payment output and zero-value notification burn', () => {
    const keys = deriveLotusPaymentCodeKeys(key(41))
    const payment = createLotusPaymentCodePayment(
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      key(7),
    )
    const outputs = createLotusPaymentCodeOutputs(
      LOTUS_V2_REGTEST,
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
    expect(encodeLotusV2Output(outputs.notification).length).toBeGreaterThan(0)
    expect(encodeLotusV2Output(outputs.payment).length).toBeGreaterThan(0)
    expect(outputs.destinationAddress).toMatch(/^rxpi1/)
    expect(() =>
      createLotusPaymentCodeOutputs(
        LOTUS_V2_REGTEST,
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
                chain_id: binding.chainId,
                genesis: binding.genesis,
                profile_id: '22'.repeat(32),
              },
            }
          : {
              snapshot_token: 'snapshot-1',
              data: {
                items: [{ record: { is_burn: true } }],
                next_cursor: null,
                exhausted: true,
              },
            }
      return { ok: true, status: 200, json: async () => value }
    }
    const found = await fetchLotusPaymentNotifications(
      'https://chronik.example/chronik',
      LOTUS_V2_REGTEST,
      binding,
      fetcher,
    )
    expect(found).toHaveLength(1)
    expect(calls[1]?.url.endsWith('/v2/explorer/v1/branches/outputs')).toBe(
      true,
    )
    expect(JSON.parse(calls[1]?.body ?? '{}')).toMatchObject({
      include_burn: true,
      page_size: '100',
    })
    const wrongNetworkFetch: PaymentCodeFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ready: true,
        capabilities: { branches: true, outputs: true },
        binding: {
          chain_id: binding.chainId,
          genesis: '33'.repeat(32),
          profile_id: '22'.repeat(32),
        },
      }),
    })
    await expect(
      fetchLotusPaymentNotifications(
        'https://chronik.example',
        LOTUS_V2_REGTEST,
        binding,
        wrongNetworkFetch,
      ),
    ).rejects.toThrow('different Lotus chain')
  })
})
