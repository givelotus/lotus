import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeCodex32, encodeCodex32 } from '#frank-codex32';

const identifier = 'vase';

export function encodeRecoveryCode(seed, checkpoint) {
  const payload = new Uint8Array(64);
  payload.set(seed);
  payload.set(hexToBytes(checkpoint), 32);
  try {
    const code = encodeCodex32({ threshold: 0, identifier, index: 's', secret: payload });
    if (!code.ok) throw new Error('Could not create a Vase recovery code.');
    return code.value;
  } finally {
    payload.fill(0);
  }
}

export function decodeRecoveryCode(text, checkpoint) {
  if (text.length > 180) throw new Error('Enter a valid Vase recovery code.');
  const code = decodeCodex32(text.trim());
  if (!code.ok) throw new Error('Enter a valid Vase recovery code.');
  const { threshold, identifier: format, index, seed, payload } = code.value;
  try {
    if (threshold !== 0 || format !== identifier || index !== 's' || seed?.length !== 64) {
      throw new Error('Enter a valid Vase recovery code.');
    }
    if (bytesToHex(seed.subarray(32)) !== checkpoint) {
      throw new Error('This code belongs to a different Lotus test network.');
    }
    return seed.slice(0, 32);
  } finally {
    seed?.fill(0);
    payload.fill(0);
  }
}
