import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  decodeRecoveryCode as decodeLrc,
  encodeRecoveryCode as encodeLrc,
  generateRecoveryIdentifier,
  recoverRecoveryCodeFromPool,
  splitRecoveryCode,
  validateRecoveryCodeChecksum,
} from '@givelotus/recovery-code';

const identifier = 'vase';
const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const indices = [...alphabet].filter(index => index !== 's');
const checkpointPattern = /^[0-9a-f]{64}$/;
const MAX_POOL_TOKENS = 64;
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
  let random;
  try {
    const idResult = generateRecoveryIdentifier(length => {
      random?.fill(0);
      random = crypto.getRandomValues(new Uint8Array(length));
      return random;
    });
    if (!idResult.ok) throw new Error('Could not create Vase recovery shares.');
    const code = splitRecoveryCode({ threshold, identifier: idResult.value,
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
    random?.fill(0);
  }
}

/**
 * Accept a single threshold-0 Vase Recovery Code or a pool of Recovery Shares
 * pasted on separate lines (whitespace-separated), including mixed split
 * generations (and legacy 'vase' splits) or extra shares. The recovered 64-byte
 * payload contains unchanged seed bytes and checkpoint. Conflicting wallets
 * fail closed. The account vault separately verifies the scoped wallet identity.
 */
export function decodeRecoveryCode(text, checkpoint) {
  if (typeof text !== 'string' || text.length > MAX_POOL_TOKENS * 181) throw invalid();
  if (typeof checkpoint !== 'string' || !checkpointPattern.test(checkpoint)) throw invalid();
  const codes = text.trim().split(/\s+/).filter(Boolean);
  if (!codes.length || codes.length > MAX_POOL_TOKENS || codes.some(code => code.length > 180)) throw invalid();
  let wrongNetwork = false;
  const recovered = recoverRecoveryCodeFromPool(codes, {
    validateSecret(secret) {
      if (!(secret instanceof Uint8Array) || secret.length !== 64) return false;
      if (bytesToHex(secret.subarray(32)) !== checkpoint) {
        wrongNetwork = true;
        return false;
      }
      return true;
    },
  });
  if (!recovered.ok) {
    if (recovered.error.code === 'conflicting-wallets') {
      throw new Error('These recovery shares belong to different wallets.');
    }
    if (wrongNetwork) {
      throw new Error('This code belongs to a different Lotus test network.');
    }
    throw invalid();
  }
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
  if (text.length > MAX_POOL_TOKENS * 181) {
    return {
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: `Enter a valid Recovery Code or up to ${MAX_POOL_TOKENS} Recovery Shares.`,
    };
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length > MAX_POOL_TOKENS || tokens.some(token => token.length > 180)) {
    return {
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: tokens.length,
      identifier: null,
      message: `Enter a valid Recovery Code or up to ${MAX_POOL_TOKENS} Recovery Shares.`,
    };
  }

  const checkNetwork = typeof checkpoint === 'string' && checkpointPattern.test(checkpoint);

  let wrongNetwork = false;
  const poolResult = recoverRecoveryCodeFromPool(tokens, {
    validateSecret(secret) {
      if (!(secret instanceof Uint8Array) || secret.length !== 64) return false;
      if (checkNetwork && bytesToHex(secret.subarray(32)) !== checkpoint) {
        wrongNetwork = true;
        return false;
      }
      return true;
    },
  });
  if (poolResult.ok) {
    const { secret, payloadSymbols, threshold, identifier: groupId, usedCount } = poolResult.value;
    secret.fill(0);
    payloadSymbols.fill(0);
    if (threshold === 0) {
      return {
        state: 'valid',
        kind: 'code',
        threshold: 0,
        entered: usedCount,
        identifier: groupId,
        message: 'Valid Recovery Code',
      };
    }
    return {
      state: 'valid',
      kind: 'shares',
      threshold,
      entered: usedCount,
      identifier: groupId,
      message: `${usedCount} of ${threshold} Recovery Shares ready (ID ${groupId})`,
    };
  }
  if (poolResult.error.code === 'conflicting-wallets') {
    return {
      state: 'invalid',
      kind: 'shares',
      threshold: null,
      entered: tokens.length,
      identifier: null,
      message: 'Conflicting recovery shares from different wallets.',
    };
  }
  if (wrongNetwork) {
    return {
      state: 'invalid',
      kind: tokens.length === 1 ? 'code' : 'shares',
      threshold: null,
      entered: tokens.length,
      identifier: null,
      message: 'This code belongs to a different Lotus test network.',
    };
  }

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

  return {
    state: 'invalid',
    kind: 'shares',
    threshold: first.threshold,
    entered: tokens.length,
    identifier: first.identifier,
    message: 'Shares do not match or cannot be combined.',
  };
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
