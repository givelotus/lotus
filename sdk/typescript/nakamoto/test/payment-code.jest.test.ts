import {
  LOTUS_V2_REGTEST,
  createLotusPaymentCodePayment,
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
  type PaymentCodeFetch,
} from '../src/lotus-v2'

const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], v => Number.parseInt(v, 16))
const hex = (data: Uint8Array) =>
  Array.from(data, v => v.toString(16).padStart(2, '0')).join('')
const key = (n: number) => bytes(n.toString(16).padStart(64, '0'))
const binding = {
  chainId: LOTUS_V2_REGTEST.chainId,
  genesis: '11'.repeat(32),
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
    const recovered = recoverLotusPaymentCodeKey(
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      keys.scanSecret,
      keys.spendSecret,
      sent.notificationBranches[1]!,
    )
    expect(hex(recovered)).toBe(hex(sent.destinationKey))
    const address = decodeLotusV2Address(
      LOTUS_V2_REGTEST,
      sent.destinationAddress,
    )
    expect(address.ok && address.value.type).toBe(1)
    expect(hex(sent.destinationRoot)).not.toBe(
      hex(sent.notificationBranches[0]!),
    )
    const unrelated = recoverLotusPaymentCodeKey(
      LOTUS_V2_REGTEST,
      binding,
      keys.code,
      key(13),
      key(17),
      sent.notificationBranches[1]!,
    )
    expect(hex(unrelated)).not.toBe(hex(sent.destinationKey))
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
      lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding, keys.code),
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
                branches: [marker, hex(sent.notificationBranches[1]!)],
              },
            },
          ]
        : [
            {
              record: { is_burn: false, branches: [hex(sent.destinationRoot)] },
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
    expect(hex(result.targets[0]!.destinationRoot)).toBe(
      hex(sent.destinationRoot),
    )
    expect(result.outputs).toHaveLength(1)
    expect(calls[2]?.url).toContain('snapshot_token=scan-pin')
    expect(JSON.parse(calls[2]?.body ?? '{}').any_branch).toEqual([
      hex(sent.destinationRoot),
    ])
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
      hex(lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding, code)),
    )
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
      code,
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
        code,
        wrongNetworkFetch,
      ),
    ).rejects.toThrow('different Lotus chain')
  })
})
