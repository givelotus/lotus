export type LotusCoinStatus = 'unconfirmed' | 'frozen' | 'confirmed'

export interface LotusBranchSpendRecord {
  readonly txid?: unknown
  readonly outIdx?: unknown
  readonly out_idx?: unknown
  readonly spend?: unknown
  readonly unconfirmedSpend?: unknown
  readonly unconfirmed_spend?: unknown
}

export function normalizeLotusCoinStatus(
  value: unknown,
  absent: LotusCoinStatus,
): LotusCoinStatus {
  switch (value) {
    case undefined:
    case null:
      return absent
    case 0:
    case 'unconfirmed':
    case 'TX_STATUS_UNCONFIRMED':
      return 'unconfirmed'
    case 1:
    case 'frozen':
    case 'TX_STATUS_FROZEN':
      return 'frozen'
    case 2:
    case 'confirmed':
    case 'TX_STATUS_CONFIRMED':
      return 'confirmed'
    default:
      throw new Error('Chronik returned an unknown Lotus transaction status')
  }
}

function outpoint(record: LotusBranchSpendRecord): string | undefined {
  const { txid } = record
  const index = record.outIdx ?? record.out_idx
  if (
    typeof txid !== 'string' ||
    !txid ||
    (typeof index !== 'number' && typeof index !== 'string')
  )
    return
  const decimal = String(index)
  if (!/^(0|[1-9][0-9]{0,9})$/.test(decimal) || Number(decimal) > 0xffffffff)
    return
  const id = /^[0-9a-f]{64}$/i.test(txid) ? txid.toLowerCase() : txid
  return `${id}:${decimal}`
}

/** Select from all confirmed pages and the complete first-page mempool view. */
export function spendableLotusBranchItems<T>(
  confirmed: readonly T[],
  unconfirmed: readonly T[] | undefined,
  recordFor: (item: T) => LotusBranchSpendRecord | null | undefined,
): T[] {
  const spent = new Set<string>()
  const coins: { item: T; id?: string }[] = []
  for (const list of [confirmed, unconfirmed ?? []]) {
    for (const item of list) {
      const record = recordFor(item)
      if (!record) continue
      const id = outpoint(record)
      if (
        (record.spend !== undefined && record.spend !== null) ||
        (record.unconfirmedSpend !== undefined &&
          record.unconfirmedSpend !== null) ||
        (record.unconfirmed_spend !== undefined &&
          record.unconfirmed_spend !== null)
      ) {
        if (id !== undefined) spent.add(id)
      } else {
        coins.push({ item, ...(id === undefined ? {} : { id }) })
      }
    }
  }
  const available: T[] = []
  for (const { item, id } of coins) {
    if (id !== undefined) {
      if (spent.has(id)) continue
      spent.add(id)
    }
    available.push(item)
  }
  return available
}
