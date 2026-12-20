import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  SNOWSTORM_MIN_PEERS,
  createReceiptAutoPoller,
  getSnowstormProgress,
  isSnowstormActiveForIdentity,
  resolveReceiptSettlementStatus,
} from '../src/snowstorm-progress.js';

const SAMPLE_TXID = 'a'.repeat(64);
const OTHER_TXID = 'b'.repeat(64);

test('resolveReceiptSettlementStatus normalizes pending, unconfirmed, frozen, confirmed, and maturing receipts', () => {
  assert.equal(resolveReceiptSettlementStatus(null), null);
  assert.equal(resolveReceiptSettlementStatus({ status: 'pending' }), 'unconfirmed');
  assert.equal(resolveReceiptSettlementStatus({ status: 'unconfirmed' }), 'unconfirmed');
  assert.equal(resolveReceiptSettlementStatus({ status: 'pending', record: { txStatus: 'frozen' } }), 'frozen');
  assert.equal(resolveReceiptSettlementStatus({ status: 'frozen' }), 'frozen');
  assert.equal(resolveReceiptSettlementStatus({ status: 'confirmed' }), 'confirmed');
  assert.equal(resolveReceiptSettlementStatus({ status: 'confirmed', record: { maturing: true } }), 'maturing');
  assert.equal(resolveReceiptSettlementStatus({ status: 'checking' }), 'checking');
  assert.equal(resolveReceiptSettlementStatus({ status: 'unavailable' }), 'unavailable');
});

test('getSnowstormProgress returns 3-step live progression from Broadcast -> Frozen by Snowstorm -> Confirmed', () => {
  const unconfirmed = getSnowstormProgress({ txid: SAMPLE_TXID, status: 'pending' });
  assert.equal(unconfirmed.visible, true);
  assert.equal(unconfirmed.shouldPoll, true);
  assert.deepEqual(
    unconfirmed.steps.map((s) => [s.id, s.label, s.state]),
    [
      ['broadcast', 'Broadcast', 'done'],
      ['frozen', 'Frozen by Snowstorm', 'active'],
      ['confirmed', 'Confirmed', 'upcoming'],
    ],
  );

  const frozen = getSnowstormProgress({ txid: SAMPLE_TXID, status: 'frozen' });
  assert.equal(frozen.visible, true);
  assert.equal(frozen.shouldPoll, true);
  assert.deepEqual(
    frozen.steps.map((s) => [s.id, s.label, s.state]),
    [
      ['broadcast', 'Broadcast', 'done'],
      ['frozen', 'Frozen by Snowstorm', 'done'],
      ['confirmed', 'Confirming', 'active'],
    ],
  );

  const confirmedLive = getSnowstormProgress({ txid: SAMPLE_TXID, status: 'confirmed' }, { wasLive: true });
  assert.equal(confirmedLive.visible, true);
  assert.equal(confirmedLive.shouldPoll, false);
  assert.deepEqual(
    confirmedLive.steps.map((s) => [s.id, s.state]),
    [
      ['broadcast', 'done'],
      ['frozen', 'done'],
      ['confirmed', 'done'],
    ],
  );

  const alreadyConfirmed = getSnowstormProgress({ txid: SAMPLE_TXID, status: 'confirmed' });
  assert.equal(alreadyConfirmed.visible, false);
  assert.equal(alreadyConfirmed.shouldPoll, false);

  const maturing = getSnowstormProgress({ txid: SAMPLE_TXID, status: 'confirmed', record: { maturing: true } }, { wasLive: true });
  assert.equal(maturing.visible, false);
  assert.equal(maturing.shouldPoll, false);
});

test('isSnowstormActiveForIdentity requires daemon enabled (when reported) and at least 15 peers', () => {
  assert.equal(SNOWSTORM_MIN_PEERS, 15);
  assert.equal(isSnowstormActiveForIdentity(null), false);
  assert.equal(isSnowstormActiveForIdentity({}), false);
  assert.equal(isSnowstormActiveForIdentity({ peerCount: 1 }), false);
  assert.equal(isSnowstormActiveForIdentity({ peerCount: 14 }), false);
  assert.equal(isSnowstormActiveForIdentity({ peerCount: 15 }), true);
  assert.equal(isSnowstormActiveForIdentity({ peerCount: 20, snowstorm: { enabled: false } }), false);
  assert.equal(isSnowstormActiveForIdentity({ peerCount: 14, snowstorm: { enabled: true } }), false);
  assert.equal(isSnowstormActiveForIdentity({ peerCount: 15, snowstorm: { enabled: true } }), true);
  assert.equal(isSnowstormActiveForIdentity({ snowstorm: { enabled: true } }), true);
});

test('getSnowstormProgress collapses to 2 steps (Broadcast -> Confirmed) when Snowstorm is inactive', () => {
  const unconfirmed = getSnowstormProgress(
    { txid: SAMPLE_TXID, status: 'unconfirmed' },
    { snowstormEnabled: false },
  );
  assert.equal(unconfirmed.visible, true);
  assert.equal(unconfirmed.shouldPoll, true);
  assert.equal(unconfirmed.summary, 'Broadcast to network · Waiting for block confirmation…');
  assert.deepEqual(
    unconfirmed.steps.map((s) => [s.id, s.label, s.state]),
    [
      ['broadcast', 'Broadcast', 'done'],
      ['confirmed', 'Confirming', 'active'],
    ],
  );

  const confirmedLive = getSnowstormProgress(
    { txid: SAMPLE_TXID, status: 'confirmed' },
    { wasLive: true, snowstormEnabled: false },
  );
  assert.equal(confirmedLive.visible, true);
  assert.equal(confirmedLive.shouldPoll, false);
  assert.deepEqual(
    confirmedLive.steps.map((s) => [s.id, s.state]),
    [
      ['broadcast', 'done'],
      ['confirmed', 'done'],
    ],
  );

  // If a transaction actually reports frozen, always show the 3-step Snowstorm view.
  const frozen = getSnowstormProgress(
    { txid: SAMPLE_TXID, status: 'frozen' },
    { snowstormEnabled: false },
  );
  assert.equal(frozen.steps.length, 3);
  assert.equal(frozen.steps[1].id, 'frozen');
  assert.equal(frozen.steps[1].state, 'done');
});

test('createReceiptAutoPoller ticks when eligible, prevents overlap, and cleans up timers on stop/switch', async () => {
  let nextTimerId = 1;
  const timers = new Map();
  const cleared = [];
  const ticks = [];
  let allowTick = true;
  let releasePendingTick;

  const poller = createReceiptAutoPoller({
    intervalMs: 2500,
    canTick: () => allowTick,
    onTick: (txid) => {
      ticks.push(txid);
      if (txid === SAMPLE_TXID && ticks.length === 1) {
        return new Promise((resolve) => {
          releasePendingTick = resolve;
        });
      }
      return undefined;
    },
    setIntervalFn: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearIntervalFn: (id) => {
      cleared.push(id);
      timers.delete(id);
    },
  });

  // Invalid txid does not start a timer
  poller.start('not-a-txid');
  assert.equal(poller.isRunning(), false);
  assert.equal(timers.size, 0);

  // Start valid txid
  poller.start(SAMPLE_TXID);
  assert.equal(poller.isRunning(), true);
  assert.equal(poller.activeTxid(), SAMPLE_TXID);
  assert.equal(timers.size, 1);

  const firstTimer = timers.get(1);
  assert.equal(firstTimer.ms, 2500);

  // First tick starts and stays in-flight
  firstTimer.fn();
  await Promise.resolve();
  assert.deepEqual(ticks, [SAMPLE_TXID]);

  // Second tick while first is still in-flight is skipped (no overlap)
  firstTimer.fn();
  await Promise.resolve();
  assert.deepEqual(ticks, [SAMPLE_TXID]);

  // Release first tick and flush microtask
  releasePendingTick();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Disabled canTick skips tick
  allowTick = false;
  firstTimer.fn();
  await Promise.resolve();
  assert.deepEqual(ticks, [SAMPLE_TXID]);

  // Re-enabled canTick fires
  allowTick = true;
  firstTimer.fn();
  await Promise.resolve();
  assert.deepEqual(ticks, [SAMPLE_TXID, SAMPLE_TXID]);

  // Switching txid clears previous timer and starts new one
  poller.start(OTHER_TXID);
  assert.deepEqual(cleared, [1]);
  assert.equal(poller.activeTxid(), OTHER_TXID);
  assert.equal(timers.size, 1);

  // Stop cleans up timer completely
  poller.stop();
  assert.deepEqual(cleared, [1, 2]);
  assert.equal(poller.isRunning(), false);
  assert.equal(timers.size, 0);
});

test('LiveWallet.vue wires SnowstormStepper and cleans up receiptAutoPoller on unmount', () => {
  const source = readFileSync(new URL('../src/LiveWallet.vue', import.meta.url), 'utf8');
  assert.match(source, /<SnowstormStepper/);
  assert.match(source, /receiptAutoPoller\.start\(/);
  assert.match(source, /receiptAutoPoller\.stop\(\)/);
});
