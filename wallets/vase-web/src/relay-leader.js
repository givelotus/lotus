/**
 * Same-origin `BroadcastChannel` + `navigator.locks` leader election inside
 * `wallet.lotus.net` so only ONE tab holds the active WSS relay connection(s).
 *
 * When a newly opened `/connect#v=1&k=...&r=...` tab opens while another
 * `wallet.lotus.net` tab is already open, it forwards the parsed pairing
 * payload over the same-origin `BroadcastChannel` to the leader tab and avoids
 * opening a duplicate relay WebSocket.
 */

export const RELAY_LEADER_CHANNEL_NAME = 'vase-relay-leader-v1';
export const RELAY_LEADER_LOCK_NAME = 'vase-relay-leader-lock-v1';
const DEFAULT_HANDOFF_TIMEOUT_MS = 350;

function randomId(prefix) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(12);
  globalThis.crypto?.getRandomValues?.(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex || Math.random().toString(36).slice(2)}`;
}

function defaultCreateChannel(name) {
  if (typeof globalThis.BroadcastChannel !== 'function') return null;
  return new globalThis.BroadcastChannel(name);
}

function defaultGetLocks() {
  if (typeof globalThis.navigator !== 'undefined' && globalThis.navigator?.locks?.request) {
    return globalThis.navigator.locks;
  }
  return null;
}

/**
 * Serialize a parsed relay pairing payload for same-origin `BroadcastChannel`
 * transfer (avoids transferring mutable `Uint8Array` views directly across tabs
 * while keeping `symKeyBase64Url` + validated relay metadata intact).
 */
export function serializePairingForHandoff(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    version: parsed.version,
    symKeyBase64Url: parsed.symKeyBase64Url,
    relayHost: parsed.relayHost,
    relayOrigin: parsed.relayOrigin,
    relayWsUrl: parsed.relayWsUrl,
    isDefaultRelay: Boolean(parsed.isDefaultRelay),
  };
}

/**
 * Create a same-origin relay leader controller for `wallet.lotus.net`.
 */
export function createRelayLeader({
  channelName = RELAY_LEADER_CHANNEL_NAME,
  lockName = RELAY_LEADER_LOCK_NAME,
  tabId = randomId('tab'),
  handoffTimeoutMs = DEFAULT_HANDOFF_TIMEOUT_MS,
  createChannel = defaultCreateChannel,
  locks = defaultGetLocks(),
  onPairingHandoff,
  onRevokeSession,
  onWalletLocked,
  onLeaderChange,
} = {}) {
  let closed = false;
  let leader = false;
  let releaseLock = null;
  let channel = null;
  const pendingHandoffs = new Map();
  const pendingPings = new Map();

  function setLeader(next) {
    if (leader === next) return;
    leader = next;
    try {
      onLeaderChange?.(leader);
    } catch {
      // Isolate listener errors.
    }
  }

  function post(message) {
    if (closed || !channel) return;
    try {
      channel.postMessage(message);
    } catch {
      // Ignore closed channel errors.
    }
  }

  function handleMessage(event) {
    if (closed) return;
    const data = event?.data;
    if (!data || typeof data !== 'object' || data.tabId === tabId) return;

    if (data.type === 'ping' && leader) {
      post({
        type: 'pong',
        tabId,
        leaderTabId: tabId,
        requestId: data.requestId,
      });
      return;
    }

    if (data.type === 'pong' && typeof data.requestId === 'string') {
      const waiter = pendingPings.get(data.requestId);
      if (waiter) {
        pendingPings.delete(data.requestId);
        clearTimeout(waiter.timer);
        waiter.resolve(data.leaderTabId || data.tabId);
      }
      return;
    }

    if (data.type === 'handoff-pairing' && leader) {
      const pairing = data.pairing;
      let accepted = false;
      if (pairing && typeof pairing === 'object' && typeof pairing.symKeyBase64Url === 'string') {
        accepted = true;
        try {
          onPairingHandoff?.(pairing);
        } catch {
          // Isolate handler errors.
        }
      }
      post({
        type: 'handoff-ack',
        tabId,
        leaderTabId: tabId,
        requestId: data.requestId,
        accepted,
      });
      return;
    }

    if (data.type === 'handoff-ack' && typeof data.requestId === 'string') {
      const waiter = pendingHandoffs.get(data.requestId);
      if (waiter && data.accepted) {
        pendingHandoffs.delete(data.requestId);
        clearTimeout(waiter.timer);
        waiter.resolve({
          accepted: true,
          leaderTabId: data.leaderTabId || data.tabId,
        });
      }
      return;
    }

    if (data.type === 'revoke-session' && typeof data.sessionId === 'string') {
      try {
        onRevokeSession?.(data.sessionId);
      } catch {
        // Isolate handler errors.
      }
      return;
    }

    if (data.type === 'wallet-locked') {
      try {
        onWalletLocked?.();
      } catch {
        // Isolate handler errors.
      }
    }
  }

  channel = createChannel(channelName);
  if (channel) {
    channel.onmessage = handleMessage;
  }

  function probeExistingLeader() {
    if (closed || !channel) return Promise.resolve(null);
    const requestId = randomId('ping');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingPings.delete(requestId);
        resolve(null);
      }, handoffTimeoutMs);
      pendingPings.set(requestId, { resolve, timer });
      post({ type: 'ping', tabId, requestId });
    });
  }

  /**
   * Attempt to acquire the exclusive `navigator.locks` leader lock (non-blocking
   * via `ifAvailable: true`). Falls back to `BroadcastChannel` probe when
   * `navigator.locks` is unavailable.
   */
  async function tryAcquireLeadership() {
    if (closed) return false;
    if (leader) return true;

    if (locks && typeof locks.request === 'function') {
      return new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (!settled) {
            settled = true;
            resolve(val);
          }
        };
        const reqPromise = locks.request(
          lockName,
          { mode: 'exclusive', ifAvailable: true },
          (lock) => {
            if (!lock || closed) {
              finish(false);
              return;
            }
            setLeader(true);
            finish(true);
            return new Promise((release) => {
              releaseLock = () => {
                releaseLock = null;
                setLeader(false);
                release();
              };
            });
          },
        );
        Promise.resolve(reqPromise).catch(() => finish(false));
      });
    }

    // Fallback without navigator.locks: probe over BroadcastChannel first.
    const existingLeader = await probeExistingLeader();
    if (existingLeader || closed) return false;
    setLeader(true);
    return true;
  }

  /**
   * Forward a parsed pairing payload to an already-open leader tab if one exists;
   * otherwise become the leader tab and handle the pairing locally.
   */
  async function handoffOrBecomeLeader(parsedPairing) {
    if (closed) {
      return { role: 'closed', handedOff: false, handledLocally: false };
    }
    const serialized = serializePairingForHandoff(parsedPairing);
    if (!serialized) {
      throw new Error('Invalid relay pairing payload for leader handoff.');
    }

    if (leader) {
      onPairingHandoff?.(serialized);
      return { role: 'leader', handedOff: false, handledLocally: true, leaderTabId: tabId };
    }

    // Try handing off to an already-running leader tab first.
    if (channel) {
      const requestId = randomId('handoff');
      const ack = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingHandoffs.delete(requestId);
          resolve(null);
        }, handoffTimeoutMs);
        pendingHandoffs.set(requestId, { resolve, timer });
        post({
          type: 'handoff-pairing',
          tabId,
          requestId,
          pairing: serialized,
        });
      });

      if (ack?.accepted) {
        return {
          role: 'follower',
          handedOff: true,
          handledLocally: false,
          leaderTabId: ack.leaderTabId,
        };
      }
    }

    // No active leader acknowledged — acquire leadership and handle locally.
    const acquired = await tryAcquireLeadership();
    if (acquired) {
      onPairingHandoff?.(serialized);
      return { role: 'leader', handedOff: false, handledLocally: true, leaderTabId: tabId };
    }

    // Rare race: another tab acquired the lock simultaneously — retry handoff once.
    if (channel) {
      const requestId = randomId('handoff-retry');
      const retryAck = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingHandoffs.delete(requestId);
          resolve(null);
        }, handoffTimeoutMs);
        pendingHandoffs.set(requestId, { resolve, timer });
        post({
          type: 'handoff-pairing',
          tabId,
          requestId,
          pairing: serialized,
        });
      });
      if (retryAck?.accepted) {
        return {
          role: 'follower',
          handedOff: true,
          handledLocally: false,
          leaderTabId: retryAck.leaderTabId,
        };
      }
    }

    return { role: 'follower', handedOff: false, handledLocally: false };
  }

  function broadcastRevoke(sessionId) {
    if (!sessionId) return;
    post({ type: 'revoke-session', tabId, sessionId });
  }

  function broadcastWalletLocked() {
    post({ type: 'wallet-locked', tabId });
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const waiter of pendingHandoffs.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    pendingHandoffs.clear();
    for (const waiter of pendingPings.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    pendingPings.clear();
    if (releaseLock) {
      releaseLock();
    } else {
      setLeader(false);
    }
    if (channel) {
      channel.onmessage = null;
      try {
        channel.close?.();
      } catch {
        // Ignore already-closed channel.
      }
      channel = null;
    }
  }

  return {
    tabId,
    isLeader: () => leader,
    tryAcquireLeadership,
    handoffOrBecomeLeader,
    broadcastRevoke,
    broadcastWalletLocked,
    close,
  };
}
