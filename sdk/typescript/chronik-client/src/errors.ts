export class ChronikError extends Error {
  readonly status?: number
  readonly code?: string
  readonly path?: string
  readonly url?: string

  constructor(
    message: string,
    opts?: {
      status?: number
      code?: string
      path?: string
      url?: string
      cause?: unknown
    },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'ChronikError'
    this.status = opts?.status
    this.code = opts?.code
    this.path = opts?.path
    this.url = opts?.url
  }
}

export class ChronikHttpError extends ChronikError {
  override readonly status: number
  readonly details?: unknown

  constructor(
    message: string,
    opts: {
      status: number
      code?: string
      path?: string
      url?: string
      details?: unknown
      cause?: unknown
    },
  ) {
    super(message, opts)
    this.name = 'ChronikHttpError'
    this.status = opts.status
    this.details = opts.details
  }
}

export class ChronikStaleSnapshotError extends ChronikHttpError {
  constructor(
    message = 'Confirmed index snapshot expired',
    opts?: {
      path?: string
      url?: string
      details?: unknown
    },
  ) {
    super(message, {
      status: 409,
      code: 'stale_snapshot',
      path: opts?.path,
      url: opts?.url,
      details: opts?.details,
    })
    this.name = 'ChronikStaleSnapshotError'
  }
}

/** The figures a node gives when it refuses a transaction for paying less than its fee floor. */
export interface IndexedFeeTooLow {
  /** The fee the node asks for the transaction, in atoms. */
  readonly required: bigint
  /** The fee the transaction paid, in atoms. */
  readonly paid: bigint
  /** The node's fee rate when it refused, in atoms per 1,000 cost units. */
  readonly atomsPerKcu: bigint
}

const INDEXED_FEE_TOO_LOW =
  /indexed-fee-too-low\b[^]*?\brequired=(\d+)\s+paid=(\d+)\s+rate=(\d+)/

/**
 * Read an `indexed-fee-too-low` refusal: the reject reason followed by
 * `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cost units>`.
 * Returns `undefined` for any other text.
 */
export function parseIndexedFeeTooLow(text: string | undefined): IndexedFeeTooLow | undefined {
  const match = text === undefined ? null : INDEXED_FEE_TOO_LOW.exec(text)
  if (!match) return undefined
  return {
    required: BigInt(match[1]!),
    paid: BigInt(match[2]!),
    atomsPerKcu: BigInt(match[3]!),
  }
}

export class ChronikBroadcastRefusedError extends ChronikHttpError {
  readonly reason: string
  /** Set when the node refused the transaction for paying less than its fee floor. */
  readonly indexedFeeTooLow: IndexedFeeTooLow | undefined

  constructor(
    reason: string,
    opts?: {
      status?: number
      path?: string
      url?: string
    },
  ) {
    super(
      reason
        ? `Transaction broadcast refused: ${reason}`
        : 'Transaction broadcast refused',
      {
        status: opts?.status ?? 400,
        code: 'broadcast_refused',
        path: opts?.path,
        url: opts?.url,
      },
    )
    this.name = 'ChronikBroadcastRefusedError'
    this.reason = reason
    this.indexedFeeTooLow = parseIndexedFeeTooLow(reason)
  }
}

export interface QuorumNodeOutcome {
  readonly url: string
  readonly ok: boolean
  readonly canonicalKey?: string
  readonly error?: unknown
}

export class ChronikQuorumError extends ChronikError {
  readonly required: number
  readonly total: number
  readonly outcomes: readonly QuorumNodeOutcome[]

  constructor(
    message: string,
    opts: {
      required: number
      total: number
      outcomes: readonly QuorumNodeOutcome[]
      path?: string
    },
  ) {
    super(message, { code: 'quorum_failed', path: opts.path })
    this.name = 'ChronikQuorumError'
    this.required = opts.required
    this.total = opts.total
    this.outcomes = opts.outcomes
  }
}
