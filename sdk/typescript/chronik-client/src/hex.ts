const HEX_RE = /^(?:[0-9a-fA-F]{2})*$/

export function toHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function fromHex(hex: string): Uint8Array {
  if (typeof hex !== 'string' || !HEX_RE.test(hex)) {
    throw new TypeError(`Invalid hex string: ${hex}`)
  }
  const len = hex.length >>> 1
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function reverseBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = bytes[bytes.length - 1 - i]!
  }
  return out
}

/** Convert little-endian wire hash bytes (core Chronik) to big-endian display hex. */
export function toReversedHex(bytes: Uint8Array): string {
  return toHex(reverseBytes(bytes))
}

/** Convert big-endian display hex to little-endian wire hash bytes (core Chronik). */
export function fromReversedHex(hex: string): Uint8Array {
  return reverseBytes(fromHex(hex))
}

const HEX_32_LOWER = /^[0-9a-f]{64}$/

/** Reverse a 32-byte lowercase hex hash between digest byte order and RPC display text order. */
export function reverseHex32(hex: string): string {
  if (!HEX_32_LOWER.test(hex)) {
    throw new TypeError(`Expected 32-byte lowercase hex string, got ${hex}`)
  }
  return toReversedHex(fromHex(hex))
}

export type ChronikCoreHashOrder = 'native' | 'reverse-native'

// Standalone hash text defaults to byte-reversed order (d77e93ddce+).
// Pass 'native' for preview.7 nodes. Binary Protobuf bytes fields stay raw.
export const DEFAULT_CORE_HASH_ORDER: ChronikCoreHashOrder = 'reverse-native'

/** Format a binary hash in the order used by the node’s text identifiers. */
export function coreHashHex(
  digest: Uint8Array,
  order: ChronikCoreHashOrder = DEFAULT_CORE_HASH_ORDER,
): string {
  return order === 'native' ? toHex(digest) : toReversedHex(digest)
}

export function assertHexBytes(
  hex: string,
  expectedLength: number,
  label: string,
): Uint8Array {
  const bytes = fromHex(hex)
  if (bytes.length !== expectedLength) {
    throw new RangeError(
      `${label} must be ${expectedLength} bytes (${expectedLength * 2} hex chars), got ${bytes.length}`,
    )
  }
  return bytes
}
