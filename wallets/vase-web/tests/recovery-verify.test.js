import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  encodeRecoveryCode,
  encodeRecoveryShares,
} from '../src/recovery-code.js';
import {
  RECOVERY_VERIFY_MATCH_MESSAGE,
  RECOVERY_VERIFY_MISMATCH_MESSAGE,
  inspectRecoveryBackupInput,
  normalizeRecoveryEntries,
  verifyRecoveryBackup,
} from '../src/recovery-verify.js';

const here = dirname(fileURLToPath(import.meta.url));
const CHECKPOINT = '23'.repeat(32);
const OTHER_CHECKPOINT = '32'.repeat(32);

function makeSeed(fillByte) {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = (fillByte + i * 7) & 0xff;
  }
  return bytes;
}

test('exact Recovery Code matches unlocked wallet', () => {
  const seed = makeSeed(0x11);
  const code = encodeRecoveryCode(seed, CHECKPOINT);

  const result = verifyRecoveryBackup({
    input: code,
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });

  assert.equal(result.status, 'match');
  assert.equal(result.matched, true);
  assert.equal(result.kind, 'code');
  assert.equal(result.message, RECOVERY_VERIFY_MATCH_MESSAGE);
  assert.equal(result.message, 'Matches this wallet ✓');

  // Tolerates surrounding whitespace and uppercase normalization
  const upperResult = verifyRecoveryBackup({
    input: `  ${code.toUpperCase()}  \n`,
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(upperResult.status, 'match');
  assert.equal(upperResult.matched, true);
});

test('valid Recovery Shares combine to match unlocked wallet (string and array input)', () => {
  const seed = makeSeed(0x22);
  const shares = encodeRecoveryShares(seed, CHECKPOINT, 3, 5);

  // Passed as newline-separated string
  const fromString = verifyRecoveryBackup({
    input: [shares[0], shares[2], shares[4]].join('\n'),
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(fromString.status, 'match');
  assert.equal(fromString.matched, true);
  assert.equal(fromString.kind, 'shares');
  assert.equal(fromString.threshold, 3);
  assert.equal(fromString.message, 'Matches this wallet ✓');

  // Passed as array of individual share inputs (from "+ Add Recovery Share" UI)
  const fromArray = verifyRecoveryBackup({
    input: [`  ${shares[1]}  `, '', shares[3], shares[4]],
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(fromArray.status, 'match');
  assert.equal(fromArray.matched, true);
  assert.equal(fromArray.kind, 'shares');
  assert.equal(fromArray.message, 'Matches this wallet ✓');
});

test('different wallet Recovery Code and Recovery Shares return mismatch without throwing', () => {
  const activeSeed = makeSeed(0x33);
  const otherSeed = makeSeed(0x77);
  const otherCode = encodeRecoveryCode(otherSeed, CHECKPOINT);
  const otherShares = encodeRecoveryShares(otherSeed, CHECKPOINT, 2, 3);

  const codeResult = verifyRecoveryBackup({
    input: otherCode,
    checkpoint: CHECKPOINT,
    expectedSeed: activeSeed,
  });
  assert.equal(codeResult.status, 'mismatch');
  assert.equal(codeResult.matched, false);
  assert.equal(codeResult.kind, 'code');
  assert.equal(codeResult.message, RECOVERY_VERIFY_MISMATCH_MESSAGE);
  assert.equal(codeResult.message, 'Does not match this wallet');

  const sharesResult = verifyRecoveryBackup({
    input: [otherShares[0], otherShares[2]],
    checkpoint: CHECKPOINT,
    expectedSeed: activeSeed,
  });
  assert.equal(sharesResult.status, 'mismatch');
  assert.equal(sharesResult.matched, false);
  assert.equal(sharesResult.kind, 'shares');
  assert.equal(sharesResult.message, 'Does not match this wallet');
});

test('invalid or corrupted checksum returns clear validation error without throwing', () => {
  const seed = makeSeed(0x44);
  const code = encodeRecoveryCode(seed, CHECKPOINT);
  const corrupted = code.slice(0, -1) + (code.endsWith('q') ? 'p' : 'q');

  const checksumResult = verifyRecoveryBackup({
    input: corrupted,
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(checksumResult.status, 'invalid');
  assert.equal(checksumResult.matched, false);
  assert.match(checksumResult.message, /checksum|valid/i);

  const garbageResult = verifyRecoveryBackup({
    input: 'not-a-valid-recovery-code',
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(garbageResult.status, 'invalid');
  assert.equal(garbageResult.matched, false);
  assert.ok(garbageResult.message.length > 0);

  const wrongNetResult = verifyRecoveryBackup({
    input: code,
    checkpoint: OTHER_CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(wrongNetResult.status, 'invalid');
  assert.equal(wrongNetResult.matched, false);
  assert.match(wrongNetResult.message, /network/i);
});

test('incomplete shares, empty input, and locked wallet return structured statuses', () => {
  const seed = makeSeed(0x55);
  const shares = encodeRecoveryShares(seed, CHECKPOINT, 2, 3);

  const incomplete = verifyRecoveryBackup({
    input: [shares[0]],
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.matched, false);
  assert.equal(incomplete.entered, 1);
  assert.equal(incomplete.threshold, 2);
  assert.match(incomplete.message, /1 of 2 Recovery Shares/);

  const empty = verifyRecoveryBackup({
    input: ['   ', '\n'],
    checkpoint: CHECKPOINT,
    expectedSeed: seed,
  });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.matched, false);

  const locked = verifyRecoveryBackup({
    input: encodeRecoveryCode(seed, CHECKPOINT),
    checkpoint: CHECKPOINT,
    expectedSeed: null,
  });
  assert.equal(locked.status, 'locked');
  assert.equal(locked.matched, false);

  assert.equal(normalizeRecoveryEntries([' a \n b ', '', ' c ']), 'a\nb\nc');
  assert.equal(inspectRecoveryBackupInput({ input: '' }).state, 'empty');
});

test('verification performs zero mutation of active wallet storage, seed bytes, or console logs', () => {
  const seed = makeSeed(0x66);
  const seedSnapshot = new Uint8Array(seed);
  const otherSeed = makeSeed(0x88);
  const matchingCode = encodeRecoveryCode(seed, CHECKPOINT);
  const otherCode = encodeRecoveryCode(otherSeed, CHECKPOINT);

  const backingStore = new Map([
    [`vase-vault:1:${CHECKPOINT}`, '{"ciphertext":"existing-encrypted-vault"}'],
    ['vase-wallet-meta', '{"active":true}'],
  ]);
  const initialStoreSnapshot = [...backingStore.entries()];
  let storageWrites = 0;
  let storageRemovals = 0;

  const previousLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (key) => backingStore.get(key) ?? null,
    setItem: (key, value) => {
      storageWrites += 1;
      backingStore.set(key, String(value));
    },
    removeItem: (key) => {
      storageRemovals += 1;
      backingStore.delete(key);
    },
    clear: () => {
      storageRemovals += 1;
      backingStore.clear();
    },
  };

  const logged = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const origInfo = console.info;
  console.log = (...args) => logged.push(args);
  console.warn = (...args) => logged.push(args);
  console.error = (...args) => logged.push(args);
  console.info = (...args) => logged.push(args);

  try {
    const matchRes = verifyRecoveryBackup({
      input: matchingCode,
      checkpoint: CHECKPOINT,
      expectedSeed: seed,
    });
    const mismatchRes = verifyRecoveryBackup({
      input: otherCode,
      checkpoint: CHECKPOINT,
      expectedSeed: seed,
    });
    const invalidRes = verifyRecoveryBackup({
      input: 'ms10vasescorrupted!',
      checkpoint: CHECKPOINT,
      expectedSeed: seed,
    });

    assert.equal(matchRes.matched, true);
    assert.equal(mismatchRes.matched, false);
    assert.equal(invalidRes.matched, false);

    // Zero storage mutations
    assert.equal(storageWrites, 0);
    assert.equal(storageRemovals, 0);
    assert.deepEqual([...backingStore.entries()], initialStoreSnapshot);

    // Active seed bytes untouched
    assert.deepEqual(seed, seedSnapshot);

    // Zero logging of entered Recovery Codes
    assert.equal(logged.length, 0);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    console.info = origInfo;
    if (previousLocalStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = previousLocalStorage;
    }
  }
});

test('RecoveryVerifyCard and recovery-verify obey Lotus naming policy and auto-clear lifecycle', () => {
  const helperSource = readFileSync(resolve(here, '../src/recovery-verify.js'), 'utf8');
  const componentSource = readFileSync(resolve(here, '../src/RecoveryVerifyCard.vue'), 'utf8');

  for (const source of [helperSource, componentSource]) {
    assert.doesNotMatch(source, /\b(codex32|bip-?93|shamir)\b/i);
    assert.doesNotMatch(source, /\bv2\b/i);
  }

  assert.match(componentSource, /Verify my Recovery Code/);
  assert.match(componentSource, /Add Recovery Share/);
  assert.match(componentSource, /onBeforeUnmount/);
  assert.match(componentSource, /data-testid="verify-recovery-clear"/);
  assert.match(componentSource, /data-testid="verify-recovery-submit"/);
  assert.match(componentSource, /data-testid="verify-recovery-result"/);
});
