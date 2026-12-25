// Coinbase data and the input script of a legacy-format coinbase, read from
// the transaction's wire bytes, for display as hex and readable text.

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lenientUtf8 = new TextDecoder('utf-8', { ignoreBOM: true });
// Tabs and line breaks (LF, CRLF) are text; no other control character is.
const unsupportedText = /(?![\t\n]|\r\n)[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;
const betweenTextRuns = new RegExp('(?:' + unsupportedText.source + '|\\uFFFD)+', 'u');
const MIN_TEXT_RUN = 4;

export function hexBytes(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** The bytes as text, or null unless they are valid UTF-8 without control characters other than tabs and line breaks. */
export function printableText(bytes: Uint8Array): string | null {
  try {
    const text = strictUtf8.decode(bytes);
    return text.length > 0 && !unsupportedText.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * Data pushes (opcodes 0x00-0x4e) and small numbers (OP_1NEGATE, OP_1-OP_16,
 * which a coinbase uses for a height up to 16) of a script, or null if it
 * holds anything else.
 */
function pushes(bytes: Uint8Array): Uint8Array[] | null {
  const out: Uint8Array[] = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i++]!;
    let n: number;
    if (op === 0x4f || (op >= 0x51 && op <= 0x60)) {
      out.push(Uint8Array.of(op === 0x4f ? 0x81 : op - 0x50));
      continue;
    }
    if (op <= 0x4b) n = op;
    else if (op === 0x4c && i + 1 <= bytes.length) n = bytes[i++]!;
    else if (op === 0x4d && i + 2 <= bytes.length) { n = bytes[i]! | bytes[i + 1]! << 8; i += 2; }
    else if (op === 0x4e && i + 4 <= bytes.length) { n = (bytes[i]! | bytes[i + 1]! << 8 | bytes[i + 2]! << 16) + bytes[i + 3]! * 0x1000000; i += 4; }
    else return null;
    if (i + n > bytes.length) return null;
    out.push(bytes.subarray(i, i + n));
    i += n;
  }
  return out;
}

/**
 * Whether the data begins as lotusd writes every coinbase: the block height as
 * a number (at most 5 bytes), then OP_0. The height is not text, though its
 * bytes can look like it: height 33 is "!".
 */
function startsWithHeight(parts: Uint8Array[]): boolean {
  return parts.length > 1 && parts[0]!.length > 0 && parts[0]!.length <= 5 && parts[1]!.length === 0;
}

/**
 * The readable text in coinbase data: each data push that is entirely text,
 * except the leading block height, or, when the data is not a sequence of pushes, its runs of text of at least
 * four characters.
 */
export function coinbaseText(hex: string): string[] {
  const bytes = hexBytes(hex);
  if (!bytes || bytes.length === 0) return [];
  const parts = pushes(bytes);
  if (parts) return parts.slice(startsWithHeight(parts) ? 1 : 0).map(printableText).filter((text): text is string => text !== null && text.trim().length > 0);
  return lenientUtf8.decode(bytes).split(betweenTextRuns)
    .map(run => run.trim()).filter(run => [...run].length >= MIN_TEXT_RUN);
}

function varint(bytes: Uint8Array, at: number): [number, number] | null {
  const first = bytes[at];
  if (first === undefined) return null;
  const size = first < 0xfd ? 0 : first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
  if (at + 1 + size > bytes.length) return null;
  if (size === 0) return [first, at + 1];
  let value = 0;
  for (let k = size - 1; k >= 0; k--) value = value * 256 + bytes[at + 1 + k]!;
  return Number.isSafeInteger(value) ? [value, at + 1 + size] : null;
}

/**
 * The input script of one input of a legacy-format transaction (version,
 * input count, then per input: outpoint, script length, script, sequence).
 */
export function legacyInputScript(wireHex: string, inputIndex: number): string | null {
  const bytes = hexBytes(wireHex);
  if (!bytes) return null;
  const count = varint(bytes, 4);
  if (!count || inputIndex >= count[0]) return null;
  let at = count[1];
  for (let input = 0; ; input++) {
    const length = varint(bytes, at + 36);
    if (!length) return null;
    const [n, start] = length;
    if (start + n + 4 > bytes.length) return null;
    if (input === inputIndex) return wireHex.slice(start * 2, (start + n) * 2);
    at = start + n + 4;
  }
}
