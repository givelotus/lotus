export const RECEIPT_AUTO_REFRESH_MS = 3000;
export const SNOWSTORM_MIN_PEERS = 15;

export const SNOWSTORM_STEPS = Object.freeze([
  Object.freeze({ id: 'broadcast', label: 'Broadcast' }),
  Object.freeze({ id: 'frozen', label: 'Frozen by Snowstorm' }),
  Object.freeze({ id: 'confirmed', label: 'Confirmed' }),
]);

export const DIRECT_CONFIRMATION_STEPS = Object.freeze([
  Object.freeze({ id: 'broadcast', label: 'Broadcast' }),
  Object.freeze({ id: 'confirmed', label: 'Confirmed' }),
]);

/**
 * Determines whether Snowstorm pre-consensus is active for a `/node-profile`
 * identity payload. Snowstorm requires both the daemon host to be enabled (when
 * reported) and at least `SNOWSTORM_MIN_PEERS` (15) connected peers.
 *
 * @param {object | null | undefined} identity
 * @param {{ minPeers?: number }} [options]
 * @returns {boolean}
 */
export function isSnowstormActiveForIdentity(identity, { minPeers = SNOWSTORM_MIN_PEERS } = {}) {
  if (!identity || typeof identity !== 'object') return false;
  if (identity.snowstorm?.enabled === false) return false;
  if (typeof identity.peerCount === 'number' && Number.isSafeInteger(identity.peerCount)) {
    return identity.peerCount >= minPeers;
  }
  return identity.snowstorm?.enabled === true;
}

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
 * Computes the live settlement progress state for Payment Details.
 *
 * When Snowstorm is active (or the transaction itself reports `frozen`), shows
 * the 3-step progression (`Broadcast` -> `Frozen by Snowstorm` -> `Confirmed`).
 * When Snowstorm is inactive on the network (e.g. fewer than 15 peers or
 * disabled on the node), skips the Snowstorm step and shows the 2-step
 * progression (`Broadcast` -> `Confirmed`).
 *
 * Remains visible in its completed state when a payment transitioned to
 * confirmed while the user was watching it (`wasLive === true`).
 *
 * @param {object | null | undefined} receipt
 * @param {{ wasLive?: boolean, snowstormEnabled?: boolean }} [options]
 */
export function getSnowstormProgress(receipt, { wasLive = false, snowstormEnabled = true } = {}) {
  const effectiveStatus = resolveReceiptSettlementStatus(receipt);
  const useSnowstorm = snowstormEnabled || effectiveStatus === 'frozen';

  if (effectiveStatus === 'unconfirmed') {
    if (!useSnowstorm) {
      return {
        visible: true,
        shouldPoll: true,
        effectiveStatus,
        activeIndex: 1,
        completedCount: 1,
        summary: 'Broadcast to network · Waiting for block confirmation…',
        steps: [
          { ...DIRECT_CONFIRMATION_STEPS[0], state: 'done' },
          { ...DIRECT_CONFIRMATION_STEPS[1], label: 'Confirming', state: 'active' },
        ],
      };
    }
    return {
      visible: true,
      shouldPoll: true,
      effectiveStatus,
      activeIndex: 1,
      completedCount: 1,
      summary: 'Broadcast to network · Waiting for Snowstorm agreement…',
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
        { ...SNOWSTORM_STEPS[2], label: 'Confirming', state: 'active' },
      ],
    };
  }

  if (effectiveStatus === 'confirmed' && wasLive) {
    if (!useSnowstorm) {
      return {
        visible: true,
        shouldPoll: false,
        effectiveStatus,
        activeIndex: 2,
        completedCount: 2,
        summary: 'Confirmed on-chain',
        steps: [
          { ...DIRECT_CONFIRMATION_STEPS[0], state: 'done' },
          { ...DIRECT_CONFIRMATION_STEPS[1], state: 'done' },
        ],
      };
    }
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

  const baseSteps = useSnowstorm ? SNOWSTORM_STEPS : DIRECT_CONFIRMATION_STEPS;
  return {
    visible: false,
    shouldPoll: false,
    effectiveStatus,
    activeIndex: -1,
    completedCount: 0,
    summary: '',
    steps: baseSteps.map((step) => ({ ...step, state: 'upcoming' })),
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
