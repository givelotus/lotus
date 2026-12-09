import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  decodeRecoveryCode as decodeLrc,
  encodeRecoveryCode as encodeLrc,
  recoverRecoveryCodeExact,
  splitRecoveryCode,
} from '@lotus/recovery-code';

const identifier = 'vase';
const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const indices = [...alphabet].filter(index => index !== 's');
const checkpointPattern = /^[0-9a-f]{64}$/;
const invalid = () => new Error('Enter a valid Vase recovery code or the required number of shares.');

function payloadFor(seed, checkpoint) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32 || typeof checkpoint !== 'string'
      || !checkpointPattern.test(checkpoint)) throw invalid();
  const payload = new Uint8Array(64);
  payload.set(seed);
  payload.set(hexToBytes(checkpoint), 32);
  return payload;
}

function seedFromPayload(payload, checkpoint) {
  if (!(payload instanceof Uint8Array) || payload.length !== 64 || typeof checkpoint !== 'string'
      || !checkpointPattern.test(checkpoint)) throw invalid();
  if (bytesToHex(payload.subarray(32)) !== checkpoint) {
    throw new Error('This code belongs to a different Lotus test network.');
  }
  return payload.slice(0, 32);
}

export function encodeRecoveryCode(seed, checkpoint) {
  const payload = payloadFor(seed, checkpoint);
  try {
    const code = encodeLrc({ threshold: 0, identifier, index: 's', secret: payload });
    if (!code.ok) throw new Error('Could not create a Vase recovery code.');
    return code.value;
  } finally { payload.fill(0); }
}

/** Local-only Lotus Recovery Code (LRC-1) threshold shares of the original network-bound seed. */
export function encodeRecoveryShares(seed, checkpoint, threshold, count) {
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > 9
      || !Number.isInteger(count) || count < threshold || count > indices.length) throw invalid();
  const payload = payloadFor(seed, checkpoint);
  const group = crypto.getRandomValues(new Uint8Array(4));
  let random;
  try {
    const code = splitRecoveryCode({ threshold, identifier: Array.from(group, x => alphabet[x & 31]).join(''),
      indices: indices.slice(0, count), secret: payload,
      randomBytes(length) {
        random?.fill(0);
        random = crypto.getRandomValues(new Uint8Array(length));
        return random;
      } });
    if (!code.ok) throw new Error('Could not create Vase recovery shares.');
    return code.value;
  } finally {
    payload.fill(0);
    group.fill(0);
    random?.fill(0);
  }
}

/**
 * Accept the existing single threshold-0 Vase code or exactly the threshold
 * number of shares pasted on separate lines (whitespace-separated). The
 * recovered 64-byte payload contains unchanged seed bytes and checkpoint.
 * The account vault separately verifies the scoped wallet identity.
 */
export function decodeRecoveryCode(text, checkpoint) {
  if (typeof text !== 'string' || text.length > 9 * 181) throw invalid();
  const codes = text.trim().split(/\s+/);
  if (!codes.length || codes.length > 9 || codes.some(code => code.length > 180)) throw invalid();
  if (codes.length === 1) {
    const code = decodeLrc(codes[0]);
    if (!code.ok) throw invalid();
    const { threshold, identifier: format, index, seed, payload } = code.value;
    try {
      if (threshold !== 0 || format !== identifier || index !== 's') throw invalid();
      return seedFromPayload(seed, checkpoint);
    } finally {
      seed?.fill(0);
      payload.fill(0);
    }
  }
  // The reviewed codec rejects inconsistent groups, duplicate indices,
  // checksum errors and non-exact threshold counts. Never interpolate shares
  // ourselves or send the shares to a service.
  const recovered = recoverRecoveryCodeExact(codes);
  if (!recovered.ok) throw invalid();
  const { secret, payloadSymbols } = recovered.value;
  try { return seedFromPayload(secret, checkpoint); }
  finally { secret.fill(0); payloadSymbols.fill(0); }
}
