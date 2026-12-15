export const RECEIPT_AUTO_REFRESH_MS = 3000;

export const SNOWSTORM_STEPS = Object.freeze([
  Object.freeze({ id: 'broadcast', label: 'Broadcast' }),
  Object.freeze({ id: 'frozen', label: 'Frozen by Snowstorm' }),
  Object.freeze({ id: 'confirmed', label: 'Confirmed' }),
]);

/**
 * Resolves the effective settlement status for a payment receipt.
 * @param {object | null | undefined} receipt
 * @returns {'unconfirmed' | 'frozen' | 'confirmed' | 'maturing' | 'checking' | 'unknown' | 'unavailable' | null}
 */
export function resolveReceiptSettlementStatus(receipt) {
  if (!receipt || typeof receipt !== 'object') return null;
  if (receipt.record?.maturing) return 'maturing';

  const primary = typeof receipt.status === 'string' ? receipt.status.toLowerCase() : '';
  const recordStatus = typeof receipt.record?.txStatus === 'string' ? receipt.record.txStatus.toLowerCase() : '';

  if (primary === 'confirmed' || recordStatus === 'confirmed') return 'confirmed';
  if (primary === 'frozen' || recordStatus === 'frozen') return 'frozen';
  if (
    primary === 'unconfirmed'
    || primary === 'pending'
    || recordStatus === 'unconfirmed'
    || recordStatus === 'pending'
  ) {
    return 'unconfirmed';
  }
  if (primary === 'checking') return 'checking';
  if (primary === 'unavailable') return 'unavailable';
  if (primary === 'unknown') return 'unknown';
  return null;
}

/**
 * Computes the 3-step Snowstorm live progress state for Payment Details.
 *
 * Visible for unconfirmed and Snowstorm-frozen payments, and remains visible
 * in its completed 3/3 state when a payment transitioned to confirmed while
 * the user was watching it (`wasLive === true`).
 *
 * @param {object | null | undefined} receipt
 * @param {{ wasLive?: boolean }} [options]
 */
export function getSnowstormProgress(receipt, { wasLive = false } = {}) {
  const effectiveStatus = resolveReceiptSettlementStatus(receipt);

  if (effectiveStatus === 'unconfirmed') {
    return {
      visible: true,
      shouldPoll: true,
      effectiveStatus,
      activeIndex: 1,
      completedCount: 1,
      summary: 'Broadcast to network · Waiting for Snowstorm finality…',
      steps: [
        { ...SNOWSTORM_STEPS[0], state: 'done' },
        { ...SNOWSTORM_STEPS[1], state: 'active' },
        { ...SNOWSTORM_STEPS[2], state: 'upcoming' },
      ],
    };
  }

  if (effectiveStatus === 'frozen') {
    return {
      visible: true,
      shouldPoll: true,
      effectiveStatus,
      activeIndex: 2,
      completedCount: 2,
      summary: 'Frozen by Snowstorm · Waiting for block confirmation…',
      steps: [
        { ...SNOWSTORM_STEPS[0], state: 'done' },
        { ...SNOWSTORM_STEPS[1], state: 'done' },
        { ...SNOWSTORM_STEPS[2], state: 'active' },
      ],
    };
  }

  if (effectiveStatus === 'confirmed' && wasLive) {
    return {
      visible: true,
      shouldPoll: false,
      effectiveStatus,
      activeIndex: 3,
      completedCount: 3,
      summary: 'Confirmed on-chain',
      steps: [
        { ...SNOWSTORM_STEPS[0], state: 'done' },
        { ...SNOWSTORM_STEPS[1], state: 'done' },
        { ...SNOWSTORM_STEPS[2], state: 'done' },
      ],
    };
  }

  return {
    visible: false,
    shouldPoll: false,
    effectiveStatus,
    activeIndex: -1,
    completedCount: 0,
    summary: '',
    steps: SNOWSTORM_STEPS.map((step) => ({ ...step, state: 'upcoming' })),
  };
}

/**
 * Creates a clean, re-entrancy-safe background poller for live Payment Details.
 * Always guarantees timer teardown when stopped or unmounted.
 *
 * @param {{
 *   intervalMs?: number,
 *   onTick: (txid: string) => Promise<void> | void,
 *   canTick?: () => boolean,
 *   setIntervalFn?: typeof setInterval,
 *   clearIntervalFn?: typeof clearInterval,
 * }} config
 */
export function createReceiptAutoPoller({
  intervalMs = RECEIPT_AUTO_REFRESH_MS,
  onTick,
  canTick = () => true,
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
}) {
  let timerId = undefined;
  let activeTxid = '';
  let inFlight = false;

  function stop() {
    if (timerId !== undefined) {
      clearIntervalFn(timerId);
      timerId = undefined;
    }
    activeTxid = '';
  }

  function start(txid) {
    if (typeof txid !== 'string' || !/^[0-9a-f]{64}$/i.test(txid)) {
      stop();
      return;
    }
    if (timerId !== undefined && activeTxid === txid) return;
    stop();
    activeTxid = txid;
    timerId = setIntervalFn(() => {
      if (!activeTxid || inFlight || !canTick()) return;
      const target = activeTxid;
      inFlight = true;
      Promise.resolve()
        .then(() => onTick(target))
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
  }

  return {
    start,
    stop,
    isRunning: () => timerId !== undefined,
    activeTxid: () => activeTxid,
  };
}
