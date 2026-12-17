import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SNAPSHOT_RETRY_DELAYS_MS,
  LotusSnapshotExpired,
  isTransientSnapshotError,
  runWithSnapshotRetry,
} from "../src/index.ts";

void test("isTransientSnapshotError matches stale_snapshot / snapshot-expired errors only", () => {
  assert.equal(isTransientSnapshotError(new LotusSnapshotExpired()), true);

  const named = new Error("The confirmed index snapshot expired");
  named.name = "LotusSnapshotExpired";
  assert.equal(isTransientSnapshotError(named), true);

  assert.equal(isTransientSnapshotError({ code: "stale_snapshot" }), true);
  assert.equal(isTransientSnapshotError({ error: { code: "stale_snapshot" } }), true);
  assert.equal(isTransientSnapshotError(new Error("HTTP 409 stale_snapshot")), true);

  // Genuine chain/genesis/checkpoint mismatches must NOT be treated as transient
  assert.equal(
    isTransientSnapshotError(
      new Error("The Lotus node is not on the checkpoint chain (block 1 is deadbeef)")
    ),
    false
  );
  assert.equal(
    isTransientSnapshotError(new Error("Lotus Chronik returned an unbound native snapshot")),
    false
  );
  assert.equal(isTransientSnapshotError(null), false);
});

void test("runWithSnapshotRetry silently retries transient stale_snapshot errors with backoff", async () => {
  let attempts = 0;
  const slept: number[] = [];

  const result = await runWithSnapshotRetry(
    async () => {
      attempts += 1;
      if (attempts <= 2) {
        throw new LotusSnapshotExpired();
      }
      return { balance: 2743090n };
    },
    {
      maxRetries: 3,
      sleep: async (ms) => {
        slept.push(ms);
      },
    }
  );

  assert.deepEqual(result, { balance: 2743090n });
  assert.equal(attempts, 3);
  assert.deepEqual(slept, DEFAULT_SNAPSHOT_RETRY_DELAYS_MS.slice(0, 2));
});

void test("runWithSnapshotRetry rethrows after exhausting maxRetries", async () => {
  let attempts = 0;
  const slept: number[] = [];

  await assert.rejects(
    () =>
      runWithSnapshotRetry(
        async () => {
          attempts += 1;
          throw new LotusSnapshotExpired("stale_snapshot");
        },
        {
          maxRetries: 3,
          sleep: async (ms) => {
            slept.push(ms);
          },
        }
      ),
    /stale_snapshot/
  );

  assert.equal(attempts, 4);
  assert.deepEqual(slept, [...DEFAULT_SNAPSHOT_RETRY_DELAYS_MS]);
});

void test("runWithSnapshotRetry does not retry genuine checkpoint or chain mismatches", async () => {
  let attempts = 0;
  const slept: number[] = [];

  await assert.rejects(
    () =>
      runWithSnapshotRetry(
        async () => {
          attempts += 1;
          throw new Error("The Lotus node is not on the checkpoint chain (block 1 is 0000)");
        },
        {
          maxRetries: 3,
          sleep: async (ms) => {
            slept.push(ms);
          },
        }
      ),
    /not on the checkpoint chain/
  );

  assert.equal(attempts, 1);
  assert.deepEqual(slept, []);
});

void test("runWithSnapshotRetry respects AbortSignal", async () => {
  const controller = new AbortController();
  let attempts = 0;

  await assert.rejects(
    () =>
      runWithSnapshotRetry(
        async () => {
          attempts += 1;
          controller.abort(new Error("cancelled"));
          throw new LotusSnapshotExpired();
        },
        {
          maxRetries: 3,
          signal: controller.signal,
          sleep: async () => {
            throw new Error("should not sleep after abort");
          },
        }
      ),
    /cancelled/
  );

  assert.equal(attempts, 1);
});
