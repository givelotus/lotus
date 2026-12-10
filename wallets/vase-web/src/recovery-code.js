import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  decodeRecoveryCode as decodeLrc,
  encodeRecoveryCode as encodeLrc,
  recoverRecoveryCodeExact,
  splitRecoveryCode,
  validateRecoveryCodeChecksum,
} from '@givelotus/recovery-code';

const identifier = 'vase';
const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const indices = [...alphabet].filter(index => index !== 's');
const checkpointPattern = /^[0-9a-f]{64}$/;
const invalid = () => new Error('Enter a valid Vase recovery code or the required number of shares.');

export const RECOVERY_SHARE_PRESETS = Object.freeze([
  Object.freeze({ threshold: 2, count: 3, label: '2 of 3' }),
  Object.freeze({ threshold: 3, count: 5, label: '3 of 5' }),
  Object.freeze({ threshold: 5, count: 7, label: '5 of 7' }),
  Object.freeze({ threshold: 6, count: 10, label: '6 of 10' }),
]);

export function nextRecoverySharePresetIndex(currentIndex) {
  const index = Number.isInteger(currentIndex) ? currentIndex : 0;
  const len = RECOVERY_SHARE_PRESETS.length;
  return (((index + 1) % len) + len) % len;
}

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

/**
 * Incrementally inspect a Recovery Code (k = 0) or threshold Recovery Shares
 * (k = 2..9) for live checksum validation and arbitrary-threshold auto-detection.
 * Never retains decoded secret bytes.
 */
export function inspectRecoveryInput(text, checkpoint = '') {
  if (typeof text !== 'string') {
    return { state: 'empty', kind: null, threshold: null, entered: 0, identifier: null, message: '' };
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return { state: 'empty', kind: null, threshold: null, entered: 0, identifier: null, message: '' };
  }
  if (text.length > 9 * 181) {
    return {
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: 'Enter a valid Recovery Code or up to 9 Recovery Shares.',
    };
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length > 9 || tokens.some(token => token.length > 180)) {
    return {
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: tokens.length,
      identifier: null,
      message: 'Enter a valid Recovery Code or up to 9 Recovery Shares.',
    };
  }

  const checkNetwork = typeof checkpoint === 'string' && checkpointPattern.test(checkpoint);

  if (tokens.length === 1) {
    const token = tokens[0];
    if (!validateRecoveryCodeChecksum(token)) {
      return {
        state: 'invalid',
        kind: null,
        threshold: null,
        entered: 1,
        identifier: null,
        message: 'Invalid Recovery Code checksum.',
      };
    }
    const decoded = decodeLrc(token);
    if (!decoded.ok) {
      return {
        state: 'invalid',
        kind: null,
        threshold: null,
        entered: 1,
        identifier: null,
        message: 'Invalid Recovery Code format.',
      };
    }
    const { threshold, identifier: groupId, index, seed, payload } = decoded.value;
    try {
      if (threshold === 0 && index === 's') {
        if (groupId !== identifier || !(seed instanceof Uint8Array) || seed.length !== 64) {
          return {
            state: 'invalid',
            kind: 'code',
            threshold: 0,
            entered: 1,
            identifier: groupId,
            message: 'Invalid Recovery Code format.',
          };
        }
        if (checkNetwork && bytesToHex(seed.subarray(32)) !== checkpoint) {
          return {
            state: 'invalid',
            kind: 'code',
            threshold: 0,
            entered: 1,
            identifier: groupId,
            message: 'This code belongs to a different Lotus test network.',
          };
        }
        return {
          state: 'valid',
          kind: 'code',
          threshold: 0,
          entered: 1,
          identifier: groupId,
          message: 'Valid Recovery Code',
        };
      }
      if (threshold >= 2 && threshold <= 9 && index !== 's') {
        return {
          state: 'incomplete',
          kind: 'shares',
          threshold,
          entered: 1,
          identifier: groupId,
          message: `1 of ${threshold} Recovery Shares entered (ID ${groupId})`,
        };
      }
      return {
        state: 'invalid',
        kind: null,
        threshold,
        entered: 1,
        identifier: groupId,
        message: 'Invalid Recovery Code format.',
      };
    } finally {
      seed?.fill(0);
      payload.fill(0);
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    if (!validateRecoveryCodeChecksum(tokens[i])) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: null,
        entered: tokens.length,
        identifier: null,
        message: `Share ${i + 1} has an invalid checksum.`,
      };
    }
  }

  const parsed = [];
  for (let i = 0; i < tokens.length; i++) {
    const decoded = decodeLrc(tokens[i]);
    if (!decoded.ok) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: null,
        entered: tokens.length,
        identifier: null,
        message: `Share ${i + 1} has an invalid format.`,
      };
    }
    const { threshold, identifier: groupId, index, seed, payload } = decoded.value;
    parsed.push({ threshold, identifier: groupId, index, payloadLength: payload.length });
    seed?.fill(0);
    payload.fill(0);
  }

  const first = parsed[0];
  if (first.threshold === 0) {
    return {
      state: 'invalid',
      kind: 'code',
      threshold: 0,
      entered: tokens.length,
      identifier: first.identifier,
      message: 'A Recovery Code cannot be combined with Recovery Shares.',
    };
  }
  if (first.threshold < 2 || first.threshold > 9) {
    return {
      state: 'invalid',
      kind: 'shares',
      threshold: first.threshold,
      entered: tokens.length,
      identifier: first.identifier,
      message: 'Invalid Recovery Share threshold.',
    };
  }

  const seenIndices = new Set();
  for (const share of parsed) {
    if (
      share.threshold !== first.threshold ||
      share.identifier !== first.identifier ||
      share.payloadLength !== first.payloadLength
    ) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: `Mismatched share ID "${share.identifier}" (expected ID ${first.identifier}).`,
      };
    }
    if (share.index === 's') {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: 'Unexpected secret share index "s".',
      };
    }
    if (seenIndices.has(share.index)) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: `Duplicate share index "${share.index}".`,
      };
    }
    seenIndices.add(share.index);
  }

  if (tokens.length < first.threshold) {
    return {
      state: 'incomplete',
      kind: 'shares',
      threshold: first.threshold,
      entered: tokens.length,
      identifier: first.identifier,
      message: `${tokens.length} of ${first.threshold} Recovery Shares entered (ID ${first.identifier})`,
    };
  }

  if (tokens.length > first.threshold) {
    return {
      state: 'invalid',
      kind: 'shares',
      threshold: first.threshold,
      entered: tokens.length,
      identifier: first.identifier,
      message: `Too many shares: enter exactly ${first.threshold} Recovery Shares (ID ${first.identifier}).`,
    };
  }

  const recovered = recoverRecoveryCodeExact(tokens);
  if (!recovered.ok) {
    return {
      state: 'invalid',
      kind: 'shares',
      threshold: first.threshold,
      entered: tokens.length,
      identifier: first.identifier,
      message: 'Shares do not match or cannot be combined.',
    };
  }
  const { secret, payloadSymbols } = recovered.value;
  try {
    if (!(secret instanceof Uint8Array) || secret.length !== 64) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: 'Invalid Recovery Share payload.',
      };
    }
    if (checkNetwork && bytesToHex(secret.subarray(32)) !== checkpoint) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: 'This code belongs to a different Lotus test network.',
      };
    }
    return {
      state: 'valid',
      kind: 'shares',
      threshold: first.threshold,
      entered: tokens.length,
      identifier: first.identifier,
      message: `${tokens.length} of ${first.threshold} Recovery Shares ready (ID ${first.identifier})`,
    };
  } finally {
    secret.fill(0);
    payloadSymbols.fill(0);
  }
}

/**
 * Constant-time check that a pasted Recovery Code or Recovery Shares recover
 * the currently unlocked wallet seed for this checkpoint.
 */
export function verifyRecoveryMatchesSeed(text, checkpoint, expectedSeed) {
  if (!(expectedSeed instanceof Uint8Array) || expectedSeed.length !== 32) return false;
  let recovered;
  try {
    recovered = decodeRecoveryCode(text, checkpoint);
    if (!(recovered instanceof Uint8Array) || recovered.length !== expectedSeed.length) return false;
    let diff = 0;
    for (let i = 0; i < expectedSeed.length; i++) {
      diff |= recovered[i] ^ expectedSeed[i];
    }
    return diff === 0;
  } catch {
    return false;
  } finally {
    recovered?.fill(0);
  }
}
