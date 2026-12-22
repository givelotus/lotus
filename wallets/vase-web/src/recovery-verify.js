import { inspectRecoveryInput, verifyRecoveryMatchesSeed } from './recovery-code.js';

export const RECOVERY_VERIFY_MATCH_MESSAGE = 'Matches this wallet ✓';
export const RECOVERY_VERIFY_MISMATCH_MESSAGE = 'Does not match this wallet';

const SEED_BYTE_LENGTH = 32;

function isValidSeed(value) {
  return value instanceof Uint8Array && value.byteLength === SEED_BYTE_LENGTH;
}

/**
 * Normalize a Recovery Code string or an array of Recovery Share strings into
 * a single newline-delimited string without storing, mutating, or logging it.
 */
export function normalizeRecoveryEntries(input) {
  const parts = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? [input]
      : [];
  const lines = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    for (const rawLine of part.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (trimmed) lines.push(trimmed);
    }
  }
  return lines.join('\n');
}

/**
 * Inspect entered Recovery Code or Recovery Shares for syntax, checksum, and
 * threshold progress without mutating any wallet state.
 */
export function inspectRecoveryBackupInput({ input, checkpoint = '', chainId } = {}) {
  const normalized = normalizeRecoveryEntries(input);
  if (!normalized) {
    return Object.freeze({
      state: 'empty',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: '',
    });
  }
  try {
    const status = inspectRecoveryInput(normalized, checkpoint, { chainId });
    return Object.freeze({
      state: status?.state ?? 'invalid',
      kind: status?.kind ?? null,
      threshold: status?.threshold ?? null,
      entered: status?.entered ?? 0,
      identifier: status?.identifier ?? null,
      message: status?.message || 'Enter a valid Recovery Code or Recovery Shares.',
    });
  } catch {
    return Object.freeze({
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: 'Enter a valid Recovery Code or Recovery Shares.',
    });
  }
}

/**
 * Non-destructive, read-only verification that a user-entered Recovery Code
 * or set of Recovery Shares derives the exact same 32-byte wallet seed as the
 * currently unlocked wallet (using constant-time comparison).
 *
 * Never wipes, mutates, stores, or logs the entered code or wallet state.
 */
export function verifyRecoveryBackup({ input, checkpoint = '', expectedSeed, chainId } = {}) {
  const normalized = normalizeRecoveryEntries(input);
  if (!normalized) {
    return Object.freeze({
      status: 'empty',
      matched: false,
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: 'Enter your Recovery Code or Recovery Shares to verify.',
    });
  }

  if (!isValidSeed(expectedSeed)) {
    return Object.freeze({
      status: 'locked',
      matched: false,
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: 'Unlock your wallet to verify your Recovery Code.',
    });
  }

  const inspection = inspectRecoveryBackupInput({
    input: normalized,
    checkpoint,
    chainId,
  });

  if (inspection.state === 'incomplete') {
    return Object.freeze({
      status: 'incomplete',
      matched: false,
      kind: inspection.kind,
      threshold: inspection.threshold,
      entered: inspection.entered,
      identifier: inspection.identifier,
      message: inspection.message,
    });
  }

  if (inspection.state !== 'valid') {
    return Object.freeze({
      status: 'invalid',
      matched: false,
      kind: inspection.kind,
      threshold: inspection.threshold,
      entered: inspection.entered,
      identifier: inspection.identifier,
      message: inspection.message,
    });
  }

  try {
    const matched = verifyRecoveryMatchesSeed(normalized, checkpoint, expectedSeed);
    return Object.freeze({
      status: matched ? 'match' : 'mismatch',
      matched,
      kind: inspection.kind,
      threshold: inspection.threshold,
      entered: inspection.entered,
      identifier: inspection.identifier,
      message: matched ? RECOVERY_VERIFY_MATCH_MESSAGE : RECOVERY_VERIFY_MISMATCH_MESSAGE,
    });
  } catch {
    return Object.freeze({
      status: 'invalid',
      matched: false,
      kind: inspection.kind,
      threshold: inspection.threshold,
      entered: inspection.entered,
      identifier: inspection.identifier,
      message: 'Enter a valid Recovery Code or Recovery Shares.',
    });
  }
}
