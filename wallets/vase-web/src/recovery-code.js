import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeCodex32, encodeCodex32, recoverCodex32Exact, splitCodex32 } from '#frank-codex32';

const identifier = 'vase';
const shareIndices = 'qpzry9x8g';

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

export function encodeRecoveryShares(seed, checkpoint, threshold = 2, count = 3, randomBytes = secureRandomBytes) {
  if (!Number.isInteger(threshold) || !Number.isInteger(count) || threshold < 2 || threshold > count || count > shareIndices.length) {
    throw new Error('Choose a threshold from 2 to the number of shares, with no more than 9 shares.');
  }
  const payload = new Uint8Array(64);
  payload.set(seed);
  payload.set(hexToBytes(checkpoint), 32);
  try {
    const result = splitCodex32({
      threshold, identifier, indices: [...shareIndices.slice(0, count)], secret: payload, randomBytes,
    });
    if (!result.ok) throw new Error(`Could not create Vase recovery shares (${result.error.code}).`);
    return result.value;
  } finally {
    payload.fill(0);
  }
}

function secureRandomBytes(length) {
  const output = new Uint8Array(length);
  try {
    globalThis.crypto.getRandomValues(output);
    return output;
  } catch {
    output.fill(0);
    throw new Error('Secure randomness is unavailable.');
  }
}

export function decodeRecoveryShares(shares, checkpoint) {
  if (!Array.isArray(shares) || shares.length < 1 || shares.length > 9) {
    throw new Error('Enter valid Vase recovery shares.');
  }
  let threshold;
  try {
    for (const text of shares) {
      if (typeof text !== 'string' || text.length > 180) throw new Error('Enter valid Vase recovery shares.');
      const parsed = decodeCodex32(text.trim());
      if (!parsed.ok) throw new Error('Enter valid Vase recovery shares.');
      try {
        if (parsed.value.identifier !== identifier || parsed.value.threshold < 2 || parsed.value.index === 's') {
          throw new Error('These are not Vase recovery shares.');
        }
        if (threshold === undefined) threshold = parsed.value.threshold;
        if (parsed.value.threshold !== threshold) throw new Error('The recovery shares use different thresholds.');
      } finally {
        parsed.value.seed?.fill(0);
        parsed.value.payload.fill(0);
      }
    }
    if (threshold === undefined || shares.length < threshold) {
      throw new Error(`Add at least ${threshold ?? 2} matching shares to restore this wallet.`);
    }
    if (shares.length !== threshold) throw new Error(`Enter exactly ${threshold} matching shares.`);
    const recovered = recoverCodex32Exact(shares.map(text => text.trim()));
    if (!recovered.ok) throw new Error('These recovery shares are invalid or inconsistent.');
    const secret = recovered.value.secret;
    try {
      if (secret.length !== 64) throw new Error('These are not Vase recovery shares.');
      if (bytesToHex(secret.subarray(32)) !== checkpoint) {
        throw new Error('These shares belong to a different Lotus test network.');
      }
      return secret.slice(0, 32);
    } finally {
      secret.fill(0);
      recovered.value.payloadSymbols.fill(0);
    }
  } catch (error) {
    throw error instanceof Error ? error : new Error('Enter valid Vase recovery shares.');
  }
}
