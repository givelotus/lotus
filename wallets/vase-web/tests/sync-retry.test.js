import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_SNAPSHOT_RETRY_DELAYS_MS,
  isTransientSnapshotError,
  runWithSnapshotRetry,
} from '../src/sync-retry.js';

test('isTransientSnapshotError matches stale_snapshot / snapshot-expired errors only', () => {
  const expired = new Error('The confirmed index snapshot expired');
  expired.name = 'LotusV2SnapshotExpired';
  assert.equal(isTransientSnapshotError(expired), true);

  assert.equal(isTransientSnapshotError({ code: 'stale_snapshot' }), true);
  assert.equal(isTransientSnapshotError({ error: { code: 'stale_snapshot' } }), true);
  assert.equal(isTransientSnapshotError(new Error('HTTP 409 stale_snapshot')), true);

  // Genuine chain/genesis/checkpoint mismatches must NOT be treated as transient
  assert.equal(
    isTransientSnapshotError(new Error('The Lotus node is not on the checkpoint chain (block 1 is deadbeef)')),
    false,
  );
  assert.equal(isTransientSnapshotError(new Error('Reopen Vase on the verified network.')), false);
  assert.equal(isTransientSnapshotError(new Error('Lotus Chronik returned an unbound native snapshot')), false);
  assert.equal(isTransientSnapshotError(new Error('Stored Lotus wallet record belongs to another chain')), false);
  assert.equal(isTransientSnapshotError(null), false);
});

test('runWithSnapshotRetry silently retries transient stale_snapshot errors with backoff', async () => {
  let attempts = 0;
  const slept = [];

  const result = await runWithSnapshotRetry(
    async () => {
      attempts += 1;
      if (attempts <= 2) {
        const err = new Error('The confirmed index snapshot expired');
        err.name = 'LotusV2SnapshotExpired';
        throw err;
      }
      return { balance: 2743090n };
    },
    {
      maxRetries: 3,
      sleep: async (ms) => {
        slept.push(ms);
      },
    },
  );

  assert.deepEqual(result, { balance: 2743090n });
  assert.equal(attempts, 3);
  assert.deepEqual(slept, DEFAULT_SNAPSHOT_RETRY_DELAYS_MS.slice(0, 2));
});

test('runWithSnapshotRetry rethrows after exhausting maxRetries', async () => {
  let attempts = 0;
  const slept = [];

  await assert.rejects(
    () => runWithSnapshotRetry(
      async () => {
        attempts += 1;
        const err = new Error('stale_snapshot');
        err.code = 'stale_snapshot';
        throw err;
      },
      {
        maxRetries: 3,
        sleep: async (ms) => {
          slept.push(ms);
        },
      },
    ),
    /stale_snapshot/,
  );

  assert.equal(attempts, 4); // 1 initial + 3 retries
  assert.deepEqual(slept, [...DEFAULT_SNAPSHOT_RETRY_DELAYS_MS]);
});

test('runWithSnapshotRetry does not retry genuine checkpoint or chain mismatches', async () => {
  let attempts = 0;
  const slept = [];

  await assert.rejects(
    () => runWithSnapshotRetry(
      async () => {
        attempts += 1;
        throw new Error('The Lotus node is not on the checkpoint chain (block 1 is 0000)');
      },
      {
        maxRetries: 3,
        sleep: async (ms) => {
          slept.push(ms);
        },
      },
    ),
    /not on the checkpoint chain/,
  );

  assert.equal(attempts, 1);
  assert.deepEqual(slept, []);
});

test('runWithSnapshotRetry respects AbortSignal', async () => {
  const controller = new AbortController();
  let attempts = 0;

  await assert.rejects(
    () => runWithSnapshotRetry(
      async () => {
        attempts += 1;
        controller.abort(new Error('cancelled'));
        const err = new Error('stale_snapshot');
        err.code = 'stale_snapshot';
        throw err;
      },
      {
        maxRetries: 3,
        signal: controller.signal,
        sleep: async () => {
          throw new Error('should not sleep after abort');
        },
      },
    ),
    /cancelled/,
  );

  assert.equal(attempts, 1);
});
