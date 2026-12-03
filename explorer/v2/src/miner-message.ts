// Lotus V2 CoinbaseData display convention v1. The wire reference already
// excludes the container's count and length.
const prefix = '6c6f7475733a76616e6974793a763100';
export const MIN_MINER_MESSAGE_BYTES = prefix.length / 2 + 1;
export const MAX_MINER_MESSAGE_BYTES = prefix.length / 2 + 256;

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const unsupportedText = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

export function decodeMinerMessage(payloadHex: string): string | null {
  if (!payloadHex.startsWith(prefix)
    || payloadHex.length < MIN_MINER_MESSAGE_BYTES * 2
    || payloadHex.length > MAX_MINER_MESSAGE_BYTES * 2
    || !/^(?:[0-9a-f]{2})+$/.test(payloadHex)) return null;

  const payload = payloadHex.slice(prefix.length);
  const bytes = new Uint8Array(payload.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(payload.slice(i * 2, i * 2 + 2), 16);
  }
  try {
    const text = decoder.decode(bytes);
    return unsupportedText.test(text) ? null : text;
  } catch {
    return null;
  }
}
