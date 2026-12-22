import assert from 'node:assert/strict';
import test from 'node:test';
import { readActivity } from '../src/activity.js';
import {
  formatPaymentTimestamp,
  normalizeTimestampMs,
  paymentTimestampMs,
} from '../src/payment-time.js';

test('normalizeTimestampMs converts Unix seconds and milliseconds and ignores practice sequence IDs', () => {
  assert.equal(normalizeTimestampMs(1765234440), 1765234440000);
  assert.equal(normalizeTimestampMs(1765234440000), 1765234440000);
  assert.equal(normalizeTimestampMs('1765234440'), 1765234440000);
  assert.equal(normalizeTimestampMs(1765234440n), 1765234440000);
  assert.equal(normalizeTimestampMs(1), null);
  assert.equal(normalizeTimestampMs(42), null);
  assert.equal(normalizeTimestampMs(0), null);
  assert.equal(normalizeTimestampMs(undefined), null);
  assert.equal(normalizeTimestampMs('not-a-time'), null);
});

test('paymentTimestampMs prefers on-chain timestamp and falls back to recordedAt', () => {
  assert.equal(
    paymentTimestampMs({ timestamp: 1765234440, recordedAt: 1765234000000 }),
    1765234440000,
  );
  assert.equal(
    paymentTimestampMs({ recordedAt: 1765234000000 }),
    1765234000000,
  );
  assert.equal(paymentTimestampMs({ recordedAt: 3 }), null);
  assert.equal(paymentTimestampMs(null), null);
});

test('formatPaymentTimestamp formats Today, same-year, and prior-year dates in local timezone', () => {
  // 2026-12-08T22:54:00Z === 2026-12-08 2:54 PM America/Los_Angeles
  const nowMs = Date.UTC(2026, 11, 8, 23, 30, 0);
  const todaySec = Math.floor(Date.UTC(2026, 11, 8, 22, 54, 0) / 1000);
  const sameYearSec = Math.floor(Date.UTC(2026, 10, 14, 17, 5, 0) / 1000); // Nov 14, 9:05 AM PST
  const priorYearSec = Math.floor(Date.UTC(2025, 11, 8, 22, 54, 0) / 1000);

  const today = formatPaymentTimestamp(todaySec, {
    now: nowMs,
    locale: 'en-US',
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(today.short, 'Today, 2:54 PM');
  assert.match(today.full, /Dec 8, 2026.*2:54\s*PM/);
  assert.equal(today.iso, '2026-12-08T22:54:00.000Z');

  const sameYear = formatPaymentTimestamp(sameYearSec, {
    now: nowMs,
    locale: 'en-US',
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(sameYear.short, 'Nov 14, 9:05 AM');
  assert.match(sameYear.full, /Nov 14, 2026.*9:05\s*AM/);

  const priorYear = formatPaymentTimestamp(priorYearSec, {
    now: nowMs,
    locale: 'en-US',
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(priorYear.short, 'Dec 8, 2025, 2:54 PM');
  assert.match(priorYear.full, /Dec 8, 2025.*2:54\s*PM/);

  const empty = formatPaymentTimestamp(undefined, { now: nowMs });
  assert.deepEqual(empty, { short: '', full: '', iso: '' });
});

test('readActivity preserves timestamp and maturing fields and keeps pending items first', () => {
  const rows = readActivity([
    {
      txid: 'a'.repeat(64),
      direction: 'received',
      value: 5000000000n,
      state: 'confirmed',
      height: 120,
      timestamp: 1765234000,
      maturing: true,
    },
    {
      txid: 'b'.repeat(64),
      direction: 'sent',
      value: 100000000n,
      state: 'pending',
      recordedAt: 1765234500000,
    },
  ]);

  assert.equal(rows[0].txid, 'b'.repeat(64));
  assert.equal(rows[0].state, 'pending');
  assert.equal(rows[0].recordedAt, 1765234500000);

  assert.equal(rows[1].txid, 'a'.repeat(64));
  assert.equal(rows[1].timestamp, 1765234000);
  assert.equal(rows[1].maturing, true);
});
