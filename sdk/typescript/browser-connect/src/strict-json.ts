// Strict RFC 8259 JSON parser and own-key object validators for
// `browser-connect/1` protocol boundaries.
//
// Enforces:
// - bounded UTF-8 byte length (default 4096 bytes)
// - fatal UTF-8 decoding on Uint8Array inputs (and unpaired-surrogate rejection on strings)
// - zero duplicate keys at any nesting depth
// - zero backslash-escaped object keys (prevents unicode-escape smuggling)
// - explicit rejection of `__proto__`, `constructor`, and `prototype` keys
// - bounded nesting depth (max 32)
// - exact-object allowlists on null- or Object.prototype-only records

export const DEFAULT_MAX_JSON_BYTES = 4096
const MAX_JSON_DEPTH = 32

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
const utf8Encoder = new TextEncoder()

export class StrictJsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StrictJsonError'
  }
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true
      const next = text.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

class StrictJsonParser {
  readonly #src: string
  #pos = 0

  constructor(src: string) {
    this.#src = src
  }

  parse(): unknown {
    this.#skipWs()
    const value = this.#parseValue(0)
    this.#skipWs()
    if (this.#pos !== this.#src.length) {
      throw new StrictJsonError('Unexpected trailing content in JSON payload.')
    }
    return value
  }

  #skipWs(): void {
    while (this.#pos < this.#src.length) {
      const ch = this.#src.charCodeAt(this.#pos)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        this.#pos += 1
      } else {
        break
      }
    }
  }

  #parseValue(depth: number): unknown {
    if (depth > MAX_JSON_DEPTH) {
      throw new StrictJsonError('JSON nesting depth limit exceeded.')
    }
    if (this.#pos >= this.#src.length) {
      throw new StrictJsonError('Unexpected end of JSON input.')
    }
    const ch = this.#src[this.#pos]
    if (ch === '{') return this.#parseObject(depth + 1)
    if (ch === '[') return this.#parseArray(depth + 1)
    if (ch === '"') return this.#parseString(false)
    if (ch === 't') return this.#parseLiteral('true', true)
    if (ch === 'f') return this.#parseLiteral('false', false)
    if (ch === 'n') return this.#parseLiteral('null', null)
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.#parseNumber()
    throw new StrictJsonError('Invalid JSON token.')
  }

  #parseLiteral<T>(literal: string, value: T): T {
    if (!this.#src.startsWith(literal, this.#pos)) {
      throw new StrictJsonError(`Expected JSON literal ${literal}.`)
    }
    this.#pos += literal.length
    return value
  }

  #parseObject(depth: number): Record<string, unknown> {
    this.#pos += 1 // '{'
    const obj = Object.create(null) as Record<string, unknown>
    const seen = new Set<string>()
    this.#skipWs()
    if (this.#pos < this.#src.length && this.#src[this.#pos] === '}') {
      this.#pos += 1
      return obj
    }
    while (true) {
      this.#skipWs()
      if (this.#pos >= this.#src.length || this.#src[this.#pos] !== '"') {
        throw new StrictJsonError('Expected string key in JSON object.')
      }
      const key = this.#parseString(true)
      if (FORBIDDEN_KEYS.has(key)) {
        throw new StrictJsonError(`Forbidden JSON key "${key}".`)
      }
      if (seen.has(key)) {
        throw new StrictJsonError(`Duplicate JSON key "${key}".`)
      }
      seen.add(key)
      this.#skipWs()
      if (this.#pos >= this.#src.length || this.#src[this.#pos] !== ':') {
        throw new StrictJsonError('Expected ":" after JSON object key.')
      }
      this.#pos += 1
      this.#skipWs()
      obj[key] = this.#parseValue(depth)
      this.#skipWs()
      if (this.#pos >= this.#src.length) {
        throw new StrictJsonError('Unterminated JSON object.')
      }
      const sep = this.#src[this.#pos]
      if (sep === '}') {
        this.#pos += 1
        return obj
      }
      if (sep === ',') {
        this.#pos += 1
        continue
      }
      throw new StrictJsonError('Expected "," or "}" in JSON object.')
    }
  }

  #parseArray(depth: number): unknown[] {
    this.#pos += 1 // '['
    const arr: unknown[] = []
    this.#skipWs()
    if (this.#pos < this.#src.length && this.#src[this.#pos] === ']') {
      this.#pos += 1
      return arr
    }
    while (true) {
      this.#skipWs()
      arr.push(this.#parseValue(depth))
      this.#skipWs()
      if (this.#pos >= this.#src.length) {
        throw new StrictJsonError('Unterminated JSON array.')
      }
      const sep = this.#src[this.#pos]
      if (sep === ']') {
        this.#pos += 1
        return arr
      }
      if (sep === ',') {
        this.#pos += 1
        continue
      }
      throw new StrictJsonError('Expected "," or "]" in JSON array.')
    }
  }

  #parseString(isKey: boolean): string {
    this.#pos += 1 // opening '"'
    let out = ''
    let chunkStart = this.#pos
    while (this.#pos < this.#src.length) {
      const code = this.#src.charCodeAt(this.#pos)
      if (code === 0x22) {
        out += this.#src.slice(chunkStart, this.#pos)
        this.#pos += 1
        if (hasUnpairedSurrogate(out)) {
          throw new StrictJsonError('JSON string contains an unpaired UTF-16 surrogate.')
        }
        return out
      }
      if (code < 0x20) {
        throw new StrictJsonError('Unescaped control character in JSON string.')
      }
      if (code === 0x5c) {
        if (isKey) {
          throw new StrictJsonError('Escaped characters are not permitted in JSON object keys.')
        }
        out += this.#src.slice(chunkStart, this.#pos)
        this.#pos += 1
        if (this.#pos >= this.#src.length) {
          throw new StrictJsonError('Unterminated escape sequence in JSON string.')
        }
        const esc = this.#src[this.#pos]
        this.#pos += 1
        switch (esc) {
          case '"':
            out += '"'
            break
          case '\\':
            out += '\\'
            break
          case '/':
            out += '/'
            break
          case 'b':
            out += '\b'
            break
          case 'f':
            out += '\f'
            break
          case 'n':
            out += '\n'
            break
          case 'r':
            out += '\r'
            break
          case 't':
            out += '\t'
            break
          case 'u': {
            const hex = this.#src.slice(this.#pos, this.#pos + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new StrictJsonError('Invalid \\uXXXX escape in JSON string.')
            }
            this.#pos += 4
            out += String.fromCharCode(Number.parseInt(hex, 16))
            break
          }
          default:
            throw new StrictJsonError('Invalid escape sequence in JSON string.')
        }
        chunkStart = this.#pos
        continue
      }
      this.#pos += 1
    }
    throw new StrictJsonError('Unterminated JSON string.')
  }

  #parseNumber(): number {
    const start = this.#pos
    if (this.#src[this.#pos] === '-') this.#pos += 1
    if (this.#pos >= this.#src.length) {
      throw new StrictJsonError('Invalid JSON number.')
    }
    if (this.#src[this.#pos] === '0') {
      this.#pos += 1
    } else if (this.#src[this.#pos] >= '1' && this.#src[this.#pos] <= '9') {
      while (this.#pos < this.#src.length && this.#src[this.#pos] >= '0' && this.#src[this.#pos] <= '9') {
        this.#pos += 1
      }
    } else {
      throw new StrictJsonError('Invalid JSON number.')
    }
    if (this.#pos < this.#src.length && this.#src[this.#pos] === '.') {
      this.#pos += 1
      if (this.#pos >= this.#src.length || this.#src[this.#pos] < '0' || this.#src[this.#pos] > '9') {
        throw new StrictJsonError('Invalid fractional JSON number.')
      }
      while (this.#pos < this.#src.length && this.#src[this.#pos] >= '0' && this.#src[this.#pos] <= '9') {
        this.#pos += 1
      }
    }
    if (this.#pos < this.#src.length && (this.#src[this.#pos] === 'e' || this.#src[this.#pos] === 'E')) {
      this.#pos += 1
      if (this.#pos < this.#src.length && (this.#src[this.#pos] === '+' || this.#src[this.#pos] === '-')) {
        this.#pos += 1
      }
      if (this.#pos >= this.#src.length || this.#src[this.#pos] < '0' || this.#src[this.#pos] > '9') {
        throw new StrictJsonError('Invalid JSON number exponent.')
      }
      while (this.#pos < this.#src.length && this.#src[this.#pos] >= '0' && this.#src[this.#pos] <= '9') {
        this.#pos += 1
      }
    }
    const raw = this.#src.slice(start, this.#pos)
    const num = Number(raw)
    if (!Number.isFinite(num)) {
      throw new StrictJsonError('Non-finite JSON number.')
    }
    return num
  }
}

/**
 * Parse raw UTF-8 JSON (`string | Uint8Array`) under strict security rules:
 * - max UTF-8 byte size (`maxBytes`, default 4096)
 * - fatal UTF-8 decoding (and unpaired-surrogate rejection)
 * - rejects duplicate keys, backslash-escaped keys, and
 *   `__proto__` / `constructor` / `prototype` at every nesting level.
 */
export function parseStrictJson(
  raw: string | Uint8Array,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): unknown {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new StrictJsonError('Invalid maxBytes limit.')
  }
  let text: string
  if (raw instanceof Uint8Array) {
    if (raw.byteLength > maxBytes) {
      throw new StrictJsonError(`JSON payload exceeds ${maxBytes} bytes.`)
    }
    try {
      text = utf8Decoder.decode(raw)
    } catch {
      throw new StrictJsonError('JSON payload is not valid UTF-8.')
    }
  } else if (typeof raw === 'string') {
    if (hasUnpairedSurrogate(raw)) {
      throw new StrictJsonError('JSON payload contains invalid UTF-16 surrogates.')
    }
    if (utf8Encoder.encode(raw).byteLength > maxBytes) {
      throw new StrictJsonError(`JSON payload exceeds ${maxBytes} bytes.`)
    }
    text = raw
  } else {
    throw new StrictJsonError('JSON input must be a string or Uint8Array.')
  }
  return new StrictJsonParser(text).parse()
}

export interface ExactObjectSpec {
  readonly required?: readonly string[]
  readonly optional?: readonly string[]
}

/**
 * Verify that `value` is a plain object (`null` or `Object.prototype` only)
 * with no symbol properties, no forbidden prototype keys (`__proto__`,
 * `constructor`, `prototype`), and returns a clean own-key record.
 */
export function assertPlainRecord(
  value: unknown,
  label = 'object',
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StrictJsonError(`Expected ${label} to be a plain object.`)
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== null && proto !== Object.prototype) {
    throw new StrictJsonError(`Expected ${label} to have null or Object prototype.`)
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new StrictJsonError(`Symbol keys are not permitted on ${label}.`)
  }
  const out = Object.create(null) as Record<string, unknown>
  const record = value as Record<string, unknown>
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new StrictJsonError(`Forbidden key "${key}" in ${label}.`)
    }
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || !desc.enumerable) {
      throw new StrictJsonError(`Non-enumerable property "${key}" in ${label}.`)
    }
    out[key] = record[key]
  }
  return out
}

/**
 * Validate `value` against strict own-key `required` and `optional` allowlists.
 * Rejects unknown keys, non-plain prototypes, symbol keys, and
 * `__proto__` / `constructor` / `prototype`.
 */
export function assertExactObject(
  value: unknown,
  spec: ExactObjectSpec,
  label = 'object',
): Record<string, unknown> {
  const clean = assertPlainRecord(value, label)
  const required = spec.required ?? []
  const optional = spec.optional ?? []
  const allowed = new Set<string>([...required, ...optional])
  for (const key of Object.keys(clean)) {
    if (!allowed.has(key)) {
      throw new StrictJsonError(`Unknown key "${key}" in ${label}.`)
    }
  }
  for (const key of required) {
    if (!(key in clean) || clean[key] === undefined) {
      throw new StrictJsonError(`Missing required key "${key}" in ${label}.`)
    }
  }
  return clean
}
