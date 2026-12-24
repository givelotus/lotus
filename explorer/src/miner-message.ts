import { hexBytes, printableText } from './coinbase-data.js';

// Lotus CoinbaseData display convention v1. The wire reference already
// excludes the container's count and length.
const prefix = '6c6f7475733a76616e6974793a763100';
export const MIN_MINER_MESSAGE_BYTES = prefix.length / 2 + 1;
export const MAX_MINER_MESSAGE_BYTES = prefix.length / 2 + 256;

export function decodeMinerMessage(payloadHex: string): string | null {
  if (!payloadHex.startsWith(prefix)
    || payloadHex.length < MIN_MINER_MESSAGE_BYTES * 2
    || payloadHex.length > MAX_MINER_MESSAGE_BYTES * 2) return null;
  const bytes = hexBytes(payloadHex.slice(prefix.length));
  return bytes ? printableText(bytes) : null;
}
