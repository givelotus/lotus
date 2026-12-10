import {
  decodeVaseRecoveryInput,
  encodeVaseRecoveryCode,
  encodeVaseRecoveryShares,
  inspectVaseRecoveryInput,
  isVaseRecoveryCode,
  nextRecoverySharePresetIndex,
  RECOVERY_SHARE_PRESETS,
  verifyVaseRecoveryMatchesSeed,
} from '@givelotus/recovery-code/vase';

export {
  isVaseRecoveryCode,
  nextRecoverySharePresetIndex,
  RECOVERY_SHARE_PRESETS,
};

const invalid = () =>
  new Error('Enter a valid Vase recovery code or the required number of shares.');

export function encodeRecoveryCode(seed, checkpoint) {
  const result = encodeVaseRecoveryCode(seed, checkpoint);
  if (!result.ok) {
    if (result.error.code === 'invalid-seed' || result.error.code === 'invalid-checkpoint') {
      throw invalid();
    }
    throw new Error('Could not create a Vase recovery code.');
  }
  return result.value;
}

/** Local-only Lotus Recovery Code (LRC-1) threshold shares of the original network-bound seed. */
export function encodeRecoveryShares(seed, checkpoint, threshold, count) {
  let random;
  try {
    const result = encodeVaseRecoveryShares({
      seed,
      checkpoint,
      threshold,
      count,
      randomBytes(length) {
        random?.fill(0);
        random = crypto.getRandomValues(new Uint8Array(length));
        return random;
      },
    });
    if (!result.ok) {
      if (
        result.error.code === 'invalid-threshold' ||
        result.error.code === 'invalid-seed' ||
        result.error.code === 'invalid-checkpoint'
      ) {
        throw invalid();
      }
      throw new Error('Could not create Vase recovery shares.');
    }
    return [...result.value];
  } finally {
    random?.fill(0);
  }
}

export function decodeRecoveryCode(text, checkpoint) {
  const result = decodeVaseRecoveryInput(text, { expectedCheckpoint: checkpoint });
  if (!result.ok) {
    if (result.error.code === 'conflicting-wallets') {
      throw new Error('These recovery shares belong to different wallets.');
    }
    if (result.error.code === 'wrong-network') {
      throw new Error('This code belongs to a different Lotus test network.');
    }
    throw invalid();
  }
  return result.value.seed;
}

export function inspectRecoveryInput(text, checkpoint = '') {
  return inspectVaseRecoveryInput(text, checkpoint);
}

export function verifyRecoveryMatchesSeed(text, checkpoint, expectedSeed) {
  return verifyVaseRecoveryMatchesSeed(text, checkpoint, expectedSeed);
}
