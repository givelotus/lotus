/**
 * Wallet-side `lotus-relay/v1` session engine & active-session manager.
 *
 * Implements the wallet role of `docs/lotus/wallet-relay-connect.md`:
 * - Subscribes to `pairTopic`, decrypts `session_propose` (direction `0x01`).
 * - Computes X25519 shared secret (aborts on all-zero), derives PSK-bound
 *   `sessionTopic`, `kD2W`, `kW2D`, 6-digit `sasCode`, and `kRelayAuth`.
 * - Verifies optional `/.well-known/lotus-connect.json` Ed25519 domain
 *   attestation directly (never via relay); fails closed to `unverified-relayed`.
 * - Prompts user approval with origin badge/warning + 6-digit SAS.
 * - Publishes `session_settle`, rotates exclusively to `sessionTopic`,
 *   unsubscribes from `pairTopic`, and zeroizes all pairing secrets.
 * - Enforces reflection rejection, 64-bit sliding replay window, duplicate-`seq`
 *   kill switch, symmetric key ratchet, and JSON-RPC `request.id` deduplication.
 * - Auto-destroys `(sessionId, dappPub)` allowances and encrypted IDB metadata
 *   on disconnect, 1-tap Revoke, security violation, or wallet lock.
 */

import {
  BROWSER_CONNECT_PROTOCOL,
  DIRECTION_D2W,
  DIRECTION_W2D,
  MAX_EPOCH,
  RATCHET_MAX_EPOCH_MS,
  RATCHET_MAX_MESSAGES,
  RELAY_PROTOCOL_VERSION,
  RelayChunkAssembler,
  ReplayWindow,
  splitRelayPayloadIntoChunks,
  WalletConnectError,
  base64UrlDecode,
  bytesToHex,
  computeRelayAckAuth,
  computeX25519SharedSecret,
  decryptRelayEnvelope,
  derivePairingKeys,
  deriveSessionKeys,
  domainAttestedOrigin,
  encryptRelayEnvelope,
  errorResponse,
  generateX25519KeyPair,
  getX25519PublicKey,
  handleAuthRequest,
  hexToBytes,
  normalizeOrigin,
  parseWireEnvelopeHeader,
  ratchetDirectionalKey,
  unverifiedRelayedOrigin,
  utf8Bytes,
  zeroize,
} from '@givelotus/browser-connect/wallet';
import {
  handleFulfillIntentRequest,
  handleGetFundingOutpointRequest,
  handleSessionAllowanceRequest,
} from './intent-fulfillment.js';
import { handleSignMessageRequest } from './lotus-message-signing.js';
import {
  handleDeriveAppSecretRequest,
  handleSignDataSigRequest,
} from './app-secret-derivation.js';
import { defaultSessionAllowanceStore } from './session-allowance.js';
import { defaultRelaySessionStore } from './relay-session-store.js';

const DEFAULT_PING_INTERVAL_MS = 25_000;
const DEFAULT_RATCHET_GRACE_MS = 30_000;
const DEFAULT_PUBLISH_TTL_SEC = 300;
const REFUSED_PUBLISH_RETRY_MS = 2_000;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 250;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 10_000;
const DEFAULT_MAX_RECONNECT_WINDOW_MS = 15 * 60 * 1000;
const MAX_EPOCH_JUMP = 64;
const SESSION_ALLOWANCE_METHODS = new Set([
  'wallet_requestSessionAllowance',
  'wallet_revokeSessionAllowance',
  'wallet_getSessionAllowanceStatus',
]);
const DOMAIN_ATTEST_PREFIX = utf8Bytes('lotus-relay/v1/domain-attest');
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function generateId(prefix = 'w') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(12);
  globalThis.crypto?.getRandomValues?.(bytes);
  return `${prefix}-${bytesToHex(bytes)}`;
}

function serializeRelayJson(value) {
  return JSON.stringify(value, (_key, val) => {
    if (typeof val === 'bigint') return val.toString(10);
    // `rawTx` as hex, like Vase Mobile. JSON writes each byte as `"123":45`, so an answer with a
    // transaction of 3 KB was sent in parts, and a site with SDK 0.3.0 does not read parts.
    return val instanceof Uint8Array ? bytesToHex(val) : val;
  });
}

function concatBytes(...parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function lenPrefixedUtf8(str) {
  const bytes = utf8Bytes(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >>> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function defaultCreateWebSocket(url) {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('WebSocket is not available in this environment.');
  }
  return new globalThis.WebSocket(url);
}

const DEFAULT_WELL_KNOWN_PROXY_PATH = '/api/v1/well-known-connect';

function resolveDefaultWellKnownProxyPath(fetchFn) {
  const loc = globalThis.location;
  if (
    loc
    && (loc.protocol === 'https:' || loc.protocol === 'http:')
    && loc.hostname !== 'tauri.localhost'
    && fetchFn === globalThis.fetch
  ) {
    return DEFAULT_WELL_KNOWN_PROXY_PATH;
  }
  return null;
}

/**
 * Verify a dapp's optional `/.well-known/lotus-connect.json` Ed25519 domain
 * attestation (spec §6.1). In web origins where `connect-src` CSP is locked
 * down, fetches the key document via the same-origin SSRF-hardened proxy path
 * (`/api/v1/well-known-connect?origin=...`) while verifying the Ed25519
 * signature locally in WebCrypto. Fails closed to `null` on any network,
 * redirect, schema, or signature error.
 */
export async function verifyWellKnownDomainAttestation({
  domainAttestation,
  pairTopicBytes,
  dappPubBytes,
  fetchFn = globalThis.fetch,
  cryptoApi = globalThis.crypto,
  wellKnownProxyPath = resolveDefaultWellKnownProxyPath(fetchFn),
}) {
  if (!domainAttestation || typeof domainAttestation !== 'object') return null;
  if (typeof fetchFn !== 'function' || !cryptoApi?.subtle) return null;
  const { origin: rawOrigin, keyId, signature } = domainAttestation;
  if (
    typeof rawOrigin !== 'string' ||
    typeof keyId !== 'string' ||
    !keyId.trim() ||
    typeof signature !== 'string' ||
    !signature.trim()
  ) {
    return null;
  }
  let origin;
  try {
    origin = normalizeOrigin(rawOrigin);
  } catch {
    return null;
  }
  // Must be HTTPS for .well-known domain attestation.
  if (!origin.startsWith('https://')) return null;

  try {
    const useProxy = typeof wellKnownProxyPath === 'string' && wellKnownProxyPath.startsWith('/');
    const wellKnownUrl = useProxy
      ? `${wellKnownProxyPath}?origin=${encodeURIComponent(origin)}`
      : `${origin}/.well-known/lotus-connect.json`;
    const response = await fetchFn(wellKnownUrl, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    });
    if (!response || response.status !== 200) return null;
    const contentType = response.headers?.get?.('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) return null;
    const doc = await response.json();
    if (!doc || doc.version !== 1 || !Array.isArray(doc.keys)) return null;
    const keyEntry = doc.keys.find(
      (k) =>
        k &&
        k.kid === keyId.trim() &&
        k.alg === 'Ed25519' &&
        typeof k.publicKey === 'string',
    );
    if (!keyEntry) return null;

    const pubBytes = base64UrlDecode(keyEntry.publicKey);
    const sigBytes = base64UrlDecode(signature);
    if (pubBytes.length !== 32 || sigBytes.length !== 64) return null;

    const imported = await cryptoApi.subtle.importKey(
      'raw',
      pubBytes,
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const message = concatBytes(
      DOMAIN_ATTEST_PREFIX,
      pairTopicBytes,
      dappPubBytes,
      lenPrefixedUtf8(origin),
    );
    const valid = await cryptoApi.subtle.verify('Ed25519', imported, sigBytes, message);
    if (!valid) return null;
    return domainAttestedOrigin(origin, keyId.trim());
  } catch {
    return null;
  }
}

/**
 * Create a single wallet-side `lotus-relay/v1` session for a parsed pairing URI.
 */
export function createRelayWalletSession({
  parsedPairing,
  walletPrivateKey = undefined,
  getOptions,
  onPropose,
  onSettled,
  onSecurityViolation,
  onClosed,
  allowanceStore = defaultSessionAllowanceStore,
  sessionStore = defaultRelaySessionStore,
  createWebSocket = defaultCreateWebSocket,
  fetchFn = globalThis.fetch,
  wellKnownProxyPath = undefined,
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
  reconnectBaseDelayMs = DEFAULT_RECONNECT_BASE_DELAY_MS,
  reconnectMaxDelayMs = DEFAULT_RECONNECT_MAX_DELAY_MS,
  maxReconnectWindowMs = DEFAULT_MAX_RECONNECT_WINDOW_MS,
  ratchetMaxMessages = RATCHET_MAX_MESSAGES,
  ratchetMaxEpochMs = RATCHET_MAX_EPOCH_MS,
  ratchetGraceMs = DEFAULT_RATCHET_GRACE_MS,
  now = () => Date.now(),
}) {
  const symKey =
    parsedPairing.symKey instanceof Uint8Array
      ? new Uint8Array(parsedPairing.symKey)
      : base64UrlDecode(parsedPairing.symKeyBase64Url);
  const pairingKeys = derivePairingKeys(symKey);
  const { pairTopic, pairTopicBytes } = pairingKeys;
  const relayHost = parsedPairing.relayHost;
  const relayOrigin = parsedPairing.relayOrigin;
  const relayWsUrl = parsedPairing.relayWsUrl;
  const isDefaultRelay = Boolean(parsedPairing.isDefaultRelay);

  const effectiveReconnectBaseDelayMs = Math.max(0, reconnectBaseDelayMs);
  const effectiveReconnectMaxDelayMs = Math.max(effectiveReconnectBaseDelayMs, reconnectMaxDelayMs);
  const effectiveMaxReconnectWindowMs = Math.max(0, maxReconnectWindowMs);

  let ws = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let reconnectWindowStartedAt = null;
  const outboundQueue = [];
  let lifecycleListenersAttached = false;
  let closed = false;
  let settled = false;
  let handlingPropose = false;
  let controller = new AbortController();

  // Ephemeral secrets zeroized on settle or close.
  let symKeyBuf = symKey;
  let pairingKeySet = pairingKeys;
  let walletPriv = walletPrivateKey ? new Uint8Array(walletPrivateKey) : undefined;
  let walletPub = walletPriv ? getX25519PublicKey(walletPriv) : undefined;

  // Session state populated upon settle.
  let sessionTopicBytes;
  let sessionTopic;
  let sasCode;
  let dappPubHex;
  let claimedOrigin = '';
  let attestation = null;
  let dappMetadata;
  let approvedChains = [];
  let approvedMethods = [];
  let outboundKey;
  let outboundEpoch = 0;
  let outboundSeq = 0n;
  let outboundEpochStartedAt = 0;
  let outboundEpochMsgCount = 0;
  const inboundEpochKeys = new Map();
  let highestInboundEpoch = 0;
  let relayAuthKey;
  const replayWindow = new ReplayWindow();
  const chunkAssembler = new RelayChunkAssembler();
  const seenRequestIds = new Set();

  function sendFrame(frame) {
    if (!ws || ws.readyState !== 1) return;
    ws.send(JSON.stringify(frame));
  }

  // The relay keeps every message of a session for its TTL, acked or not, and refuses a new one while
  // 32 messages or 256 KiB are kept. A refused answer is lost unless it is sent again: the payment
  // is then mined and the site never learns it. Older messages expire, so there is room within a TTL.
  const unconfirmedPublishes = new Map();

  function publishSessionFrame(frame) {
    unconfirmedPublishes.set(frame.id, { frame, until: now() + DEFAULT_PUBLISH_TTL_SEC * 1000 });
    sendFrame(frame);
  }

  function handlePublishReply({ type, id, code }) {
    const entry = unconfirmedPublishes.get(id);
    if (!entry) return;
    const refusedForNow = code === 'QUOTA_EXCEEDED' || code === 'RATE_LIMITED';
    if (type === 'ok' || !refusedForNow || now() >= entry.until) {
      unconfirmedPublishes.delete(id);
      return;
    }
    const timer = setTimeout(() => {
      if (closed) return;
      if (ws?.readyState === 1) {
        sendFrame(entry.frame);
      } else {
        outboundQueue.push(entry.frame);
      }
    }, REFUSED_PUBLISH_RETRY_MS);
    timer?.unref?.();
  }

  function zeroizePairingSecrets() {
    zeroize(symKeyBuf);
    symKeyBuf = undefined;
    if (pairingKeySet) {
      zeroize(pairingKeySet.kPairD2W);
      zeroize(pairingKeySet.kPairW2D);
      zeroize(pairingKeySet.kPairRelayAuth);
      pairingKeySet = undefined;
    }
    zeroize(walletPriv);
    walletPriv = undefined;
  }

  function zeroizeSessionSecrets() {
    zeroize(outboundKey);
    outboundKey = undefined;
    for (const entry of inboundEpochKeys.values()) {
      if (entry.graceTimer) clearTimeout(entry.graceTimer);
      zeroize(entry.key);
    }
    inboundEpochKeys.clear();
    zeroize(relayAuthKey);
    relayAuthKey = undefined;
    replayWindow.clear();
    seenRequestIds.clear();
    unconfirmedPublishes.clear();
  }

  function getSnapshot() {
    return {
      sessionId: sessionTopic || pairTopic,
      sessionTopic: sessionTopic || null,
      pairTopic,
      dappPub: dappPubHex || null,
      relayHost,
      relayOrigin,
      relayWsUrl,
      isDefaultRelay,
      claimedOrigin,
      attestation,
      sasCode: sasCode || null,
      dappMetadata: dappMetadata || null,
      approvedChains: [...approvedChains],
      approvedMethods: [...approvedMethods],
      settled,
      closed,
    };
  }

  async function encryptAndPublishSingleSessionFrame(plaintext) {
    if (closed || !settled || !outboundKey || !sessionTopicBytes || !sessionTopic) {
      return;
    }
    const currentNow = now();
    if (
      outboundEpochMsgCount >= ratchetMaxMessages ||
      currentNow - outboundEpochStartedAt >= ratchetMaxEpochMs
    ) {
      const nextEpoch = outboundEpoch + 1;
      if (nextEpoch > MAX_EPOCH) {
        await closeInternal('Relay session epoch limit reached.', { notifyPeer: false });
        return;
      }
      const nextKey = ratchetDirectionalKey({
        currentKey: outboundKey,
        sessionTopicBytes,
        direction: DIRECTION_W2D,
        nextEpoch,
      });
      zeroize(outboundKey);
      outboundKey = nextKey;
      outboundEpoch = nextEpoch;
      outboundSeq = 0n;
      outboundEpochStartedAt = currentNow;
      outboundEpochMsgCount = 0;
    }

    const seq = outboundSeq;
    outboundSeq += 1n;
    outboundEpochMsgCount += 1;

    const encrypted = await encryptRelayEnvelope({
      key: outboundKey,
      topicBytes: sessionTopicBytes,
      direction: DIRECTION_W2D,
      epoch: outboundEpoch,
      seq,
      plaintext,
    });
    if (closed) return;
    const frame = {
      type: 'publish',
      id: generateId('pub'),
      topic: sessionTopic,
      payload: encrypted.wireEnvelopeBase64Url,
      ttlSec: DEFAULT_PUBLISH_TTL_SEC,
    };
    if (ws && ws.readyState === 1) {
      publishSessionFrame(frame);
    } else {
      outboundQueue.push(frame);
    }
  }

  async function encryptAndPublishSessionPayload(payload) {
    const jsonText = serializeRelayJson(payload);
    const chunks = splitRelayPayloadIntoChunks(jsonText, generateId('chk'));
    if (!chunks) {
      await encryptAndPublishSingleSessionFrame(utf8Bytes(jsonText));
      return;
    }
    for (const chunk of chunks) {
      await encryptAndPublishSingleSessionFrame(utf8Bytes(JSON.stringify(chunk)));
    }
  }

  function resolveInboundKeyForEpoch(epoch) {
    const existing = inboundEpochKeys.get(epoch);
    if (existing) return existing.key;
    if (epoch < highestInboundEpoch || epoch > MAX_EPOCH) return null;
    if (epoch - highestInboundEpoch > MAX_EPOCH_JUMP) return null;
    if (!sessionTopicBytes) return null;

    const baseEntry = inboundEpochKeys.get(highestInboundEpoch);
    if (!baseEntry) return null;

    let cursorKey = new Uint8Array(baseEntry.key);
    for (let e = highestInboundEpoch + 1; e <= epoch; e += 1) {
      const nextKey = ratchetDirectionalKey({
        currentKey: cursorKey,
        sessionTopicBytes,
        direction: DIRECTION_D2W,
        nextEpoch: e,
      });
      zeroize(cursorKey);
      cursorKey = nextKey;
      inboundEpochKeys.set(e, { key: new Uint8Array(cursorKey) });
    }
    zeroize(cursorKey);

    for (const [oldEpoch, entry] of inboundEpochKeys.entries()) {
      if (oldEpoch < epoch && !entry.graceTimer) {
        entry.graceTimer = setTimeout(() => {
          zeroize(entry.key);
          inboundEpochKeys.delete(oldEpoch);
        }, ratchetGraceMs);
      }
    }

    highestInboundEpoch = epoch;
    return inboundEpochKeys.get(epoch)?.key ?? null;
  }

  function stopHeartbeat() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function detachSocket(sock) {
    sock.onopen = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
  }

  function onVisibilityChange() {
    if (
      typeof globalThis.document !== 'undefined' &&
      globalThis.document.visibilityState === 'visible'
    ) {
      triggerImmediateReconnect();
    }
  }

  function onWindowOnline() {
    triggerImmediateReconnect();
  }

  function attachLifecycleListeners() {
    if (lifecycleListenersAttached || closed) return;
    lifecycleListenersAttached = true;
    if (typeof globalThis.document?.addEventListener === 'function') {
      globalThis.document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('online', onWindowOnline);
    }
  }

  function detachLifecycleListeners() {
    if (!lifecycleListenersAttached) return;
    lifecycleListenersAttached = false;
    if (typeof globalThis.document?.removeEventListener === 'function') {
      globalThis.document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('online', onWindowOnline);
    }
  }

  async function closeInternal(reason = 'closed', { notifyPeer = true } = {}) {
    if (closed) return;
    const activeId = sessionTopic;
    const activeDappPub = dappPubHex;
    closed = true;

    stopHeartbeat();
    clearReconnectTimer();
    detachLifecycleListeners();
    outboundQueue.length = 0;

    if (notifyPeer && settled && ws && ws.readyState === 1) {
      await encryptAndPublishSessionPayload({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'connection-closed',
        reason,
      }).catch(() => {});
    }

    if (ws && ws.readyState === 1) {
      sendFrame({
        type: 'unsubscribe',
        id: generateId('unsub'),
        topic: activeId || pairTopic,
      });
    }

    controller.abort();
    zeroizePairingSecrets();
    zeroizeSessionSecrets();

    // Hard invariant (spec §6.2): destroy allowances bound to this relayed session.
    if (activeId && allowanceStore?.revokeRelayedSession) {
      allowanceStore.revokeRelayedSession(activeId, activeDappPub);
    }
    if (activeId && sessionStore?.deleteSession) {
      await sessionStore.deleteSession(activeId).catch(() => {});
    }

    if (ws) {
      const sock = ws;
      ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, reason);
      } catch {
        // Ignore already-closed WebSocket.
      }
    }

    try {
      onClosed?.({ sessionId: activeId || pairTopic, reason });
    } catch {
      // Isolate listener errors.
    }
  }

  async function killForSecurityViolation(code, message) {
    const activeId = sessionTopic || pairTopic;
    try {
      onSecurityViolation?.({ sessionId: activeId, code, message });
    } catch {
      // Isolate listener errors.
    }
    await closeInternal(message, { notifyPeer: false });
  }

  async function handlePairingMessage(wireEnvelope, relaySeq) {
    if (closed || settled || handlingPropose || !pairingKeySet || !symKeyBuf) return;

    let header;
    try {
      header = parseWireEnvelopeHeader(wireEnvelope);
    } catch {
      return;
    }
    // Reflection check: wallet only accepts D2W (0x01) on pairTopic.
    if (header.direction !== DIRECTION_D2W) return;

    let decrypted;
    try {
      decrypted = await decryptRelayEnvelope({
        key: pairingKeySet.kPairD2W,
        topicBytes: pairTopicBytes,
        expectedDirection: DIRECTION_D2W,
        wireEnvelope,
      });
    } catch {
      return;
    }

    let propose;
    try {
      const parsed = JSON.parse(textDecoder.decode(decrypted.plaintext));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      propose = parsed;
    } catch {
      return;
    }

    if (
      propose.type !== 'session_propose' ||
      propose.version !== RELAY_PROTOCOL_VERSION ||
      typeof propose.dappPub !== 'string' ||
      !/^[0-9a-fA-F]{64}$/.test(propose.dappPub)
    ) {
      return;
    }

    handlingPropose = true;

    if (typeof relaySeq === 'number' || typeof relaySeq === 'bigint') {
      sendFrame({
        type: 'ack',
        topic: pairTopic,
        relaySeq: Number(relaySeq),
        auth: computeRelayAckAuth(pairingKeySet.kPairRelayAuth, pairTopicBytes, relaySeq),
      });
    }

    const dappPubBytes = hexToBytes(propose.dappPub);
    dappPubHex = propose.dappPub.toLowerCase();
    claimedOrigin = typeof propose.claimedOrigin === 'string' ? propose.claimedOrigin : '';
    dappMetadata = propose.metadata && typeof propose.metadata === 'object' ? propose.metadata : undefined;

    if (!walletPriv || !walletPub) {
      const kp = generateX25519KeyPair();
      walletPriv = kp.privateKey;
      walletPub = kp.publicKey;
    }

    let ss;
    let schedule;
    try {
      ss = computeX25519SharedSecret(walletPriv, dappPubBytes);
      schedule = deriveSessionKeys({
        symKey: symKeyBuf,
        sharedSecret: ss,
        pairTopicBytes,
        dappPub: dappPubBytes,
        walletPub,
        relayOrigin,
        claimedOrigin,
      });
    } catch (err) {
      zeroize(ss);
      await closeInternal(
        err instanceof Error ? err.message : 'Failed to derive relay session keys.',
        { notifyPeer: false },
      );
      return;
    }
    zeroize(ss);

    // Evaluate OriginAttestation (.well-known Ed25519 check, never via relay).
    const verifiedDomain = await verifyWellKnownDomainAttestation({
      domainAttestation: propose.domainAttestation,
      pairTopicBytes,
      dappPubBytes,
      fetchFn,
      ...(wellKnownProxyPath !== undefined ? { wellKnownProxyPath } : {}),
    });
    if (closed) return;

    attestation = verifiedDomain || unverifiedRelayedOrigin(schedule.sessionTopic, claimedOrigin || undefined);
    sasCode = schedule.sasCode;

    const requestedChains = Array.isArray(propose.requestedChains) ? [...propose.requestedChains] : [];
    const requestedMethods = Array.isArray(propose.requestedMethods) ? [...propose.requestedMethods] : [];

    const decision = await onPropose?.({
      sessionId: schedule.sessionTopic,
      pairTopic,
      dappPub: dappPubHex,
      claimedOrigin,
      attestation,
      sasCode: schedule.sasCode,
      relayHost,
      relayOrigin,
      isDefaultRelay,
      requestedChains,
      requestedMethods,
      metadata: dappMetadata,
    });

    if (closed || !decision?.approved) {
      await closeInternal('User rejected relayed pairing.', { notifyPeer: false });
      return;
    }

    // Activate session keys & rotate to sessionTopic.
    sessionTopicBytes = schedule.sessionTopicBytes;
    sessionTopic = schedule.sessionTopic;
    outboundKey = schedule.kW2D;
    outboundEpoch = 0;
    outboundSeq = 0n;
    outboundEpochStartedAt = now();
    outboundEpochMsgCount = 0;
    inboundEpochKeys.set(0, { key: schedule.kD2W });
    highestInboundEpoch = 0;
    relayAuthKey = schedule.kRelayAuth;
    approvedChains = Array.isArray(decision.approvedChains)
      ? [...decision.approvedChains]
      : requestedChains;
    approvedMethods = Array.isArray(decision.approvedMethods)
      ? [...decision.approvedMethods]
      : requestedMethods;

    // Subscribe to sessionTopic before publishing session_settle so we never miss early RPCs.
    sendFrame({
      type: 'subscribe',
      id: generateId('sub'),
      topic: sessionTopic,
      afterSeq: 0,
    });

    const settlePayload = {
      type: 'session_settle',
      version: RELAY_PROTOCOL_VERSION,
      walletPub: bytesToHex(walletPub),
      approvedChains,
      approvedMethods,
      ...(Array.isArray(decision.accounts) ? { accounts: decision.accounts } : {}),
      walletId: 'vase-web',
      name: 'Vase',
    };

    const encryptedSettle = await encryptRelayEnvelope({
      key: pairingKeySet.kPairW2D,
      topicBytes: pairTopicBytes,
      direction: DIRECTION_W2D,
      epoch: 0,
      seq: 0n,
      plaintext: utf8Bytes(JSON.stringify(settlePayload)),
    });
    if (closed) return;

    // Persist encrypted session metadata in IndexedDB before notifying peer (never sessionStorage!).
    if (sessionStore?.saveSession) {
      await sessionStore
        .saveSession({
          sessionId: sessionTopic,
          sessionTopic,
          dappPub: dappPubHex,
          relayHost,
          relayOrigin,
          relayWsUrl,
          claimedOrigin,
          attestation,
          sasCode,
          approvedChains,
          approvedMethods,
          dappMetadata: dappMetadata || null,
          createdAt: Math.floor(now()),
        })
        .catch(() => {});
    }
    if (closed) return;

    sendFrame({
      type: 'publish',
      id: generateId('pub'),
      topic: pairTopic,
      payload: encryptedSettle.wireEnvelopeBase64Url,
      ttlSec: DEFAULT_PUBLISH_TTL_SEC,
    });

    // Mandatory topic rotation & zeroization of pairing secrets + ephemeral walletPriv.
    sendFrame({
      type: 'unsubscribe',
      id: generateId('unsub'),
      topic: pairTopic,
    });
    zeroizePairingSecrets();
    settled = true;
    attachLifecycleListeners();

    try {
      onSettled?.(getSnapshot());
    } catch {
      // Isolate listener errors.
    }
  }

  async function dispatchRpcRequest(request) {
    const id =
      typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
        ? request.id
        : '';
    if (!id) return;

    // Spec §5.4: reject duplicate JSON-RPC request.id values per session.
    if (seenRequestIds.has(id)) {
      await encryptAndPublishSessionPayload(
        errorResponse(id, new WalletConnectError('invalid_request', 'Duplicate request id.'), 'Vase'),
      );
      return;
    }
    seenRequestIds.add(id);

    if (!approvedMethods.includes(request.method)) {
      await encryptAndPublishSessionPayload(
        errorResponse(id, new WalletConnectError('unauthorized', 'This connection did not approve that request.'), 'Vase'),
      );
      return;
    }

    const options = getOptions?.();
    if (!options) {
      await encryptAndPublishSessionPayload(
        errorResponse(id, new WalletConnectError('wallet_locked'), 'Vase'),
      );
      return;
    }

    const requestContext = {
      originAttestation: attestation,
      ...(attestation?.kind === 'domain-attested' ? { verifiedOrigin: attestation.origin } : {}),
      dappPub: dappPubHex,
      sasCode,
      signal: controller.signal,
    };

    let response;
    if (SESSION_ALLOWANCE_METHODS.has(request.method) && options.fulfillIntent) {
      response = await handleSessionAllowanceRequest(request, requestContext, {
        walletName: 'Vase',
        assertLive: options.assertLive,
        approveAllowance: options.fulfillIntent.approve,
        allowanceStore,
        ...options.fulfillIntent,
      });
    } else if (request.method === 'wallet_getFundingOutpoint' && options.fulfillIntent) {
      response = await handleGetFundingOutpointRequest(request, requestContext, {
        walletName: 'Vase',
        assertLive: options.assertLive,
        ...options.fulfillIntent,
      });
    } else if (request.method === 'wallet_fulfillIntent' && options.fulfillIntent) {
      response = await handleFulfillIntentRequest(request, requestContext, {
        walletName: 'Vase',
        assertLive: options.assertLive,
        allowanceStore,
        ...options.fulfillIntent,
      });
    } else if (request.method === 'wallet_signMessage' && options.signMessage) {
      response = await handleSignMessageRequest(
        request,
        requestContext,
        { walletName: 'Vase', assertLive: options.assertLive, ...options.signMessage },
      );
    } else if (request.method === 'wallet_deriveAppSecret' && options.appSecret) {
      response = await handleDeriveAppSecretRequest(
        request,
        requestContext,
        { walletName: 'Vase', assertLive: options.assertLive, ...options.appSecret },
      );
    } else if (request.method === 'wallet_signDataSig' && options.appSecret) {
      response = await handleSignDataSigRequest(
        request,
        requestContext,
        {
          walletName: 'Vase',
          assertLive: options.assertLive,
          sessionAuthorized:
            attestation?.kind === 'domain-attested' &&
            approvedMethods.includes('wallet_signDataSig'),
          ...options.appSecret,
        },
      );
    } else {
      response = await handleAuthRequest(request, requestContext, {
        walletName: 'Vase',
        ...options,
      });
    }

    if (!closed) {
      await encryptAndPublishSessionPayload(response);
    }
  }

  function acknowledgeSessionMessage(relaySeq) {
    if ((typeof relaySeq === 'number' || typeof relaySeq === 'bigint') && relayAuthKey) {
      sendFrame({
        type: 'ack',
        topic: sessionTopic,
        relaySeq: Number(relaySeq),
        auth: computeRelayAckAuth(relayAuthKey, sessionTopicBytes, relaySeq),
      });
    }
  }

  async function rejectSessionReplay(verdict, header, relaySeq) {
    if (verdict === 'duplicate_identical') {
      acknowledgeSessionMessage(relaySeq);
    } else if (verdict === 'kill_conflict') {
      await killForSecurityViolation(
        'DUPLICATE_SEQ_CONFLICT',
        `Conflicting duplicate seq ${header.seq} in epoch ${header.epoch} (possible key cloning).`,
      );
    }
  }

  async function handleSessionMessage(wireEnvelope, relaySeq) {
    if (closed || !settled || !sessionTopicBytes || !sessionTopic) return;

    let header;
    try {
      header = parseWireEnvelopeHeader(wireEnvelope);
    } catch {
      return;
    }

    // Reflection rejection: wallet only accepts D2W (0x01) messages.
    if (header.direction !== DIRECTION_D2W) return;

    const verdict = replayWindow.checkBeforeDecrypt(header.epoch, header.seq, wireEnvelope);
    if (verdict !== 'accept') {
      await rejectSessionReplay(verdict, header, relaySeq);
      return;
    }

    const decryptKey = resolveInboundKeyForEpoch(header.epoch);
    if (!decryptKey) return;

    let decrypted;
    try {
      decrypted = await decryptRelayEnvelope({
        key: decryptKey,
        topicBytes: sessionTopicBytes,
        expectedDirection: DIRECTION_D2W,
        wireEnvelope,
      });
    } catch {
      return;
    }

    if (closed || !inboundEpochKeys.has(header.epoch)) return;
    // Decryption yields. Another delivery may have committed this sequence
    // while this frame was waiting for authentication.
    const authenticatedVerdict = replayWindow.checkBeforeDecrypt(header.epoch, header.seq, wireEnvelope);
    if (authenticatedVerdict !== 'accept') {
      await rejectSessionReplay(authenticatedVerdict, header, relaySeq);
      return;
    }
    replayWindow.commitAccepted(header.epoch, header.seq, wireEnvelope);
    acknowledgeSessionMessage(relaySeq);

    let payload;
    try {
      const parsed = JSON.parse(textDecoder.decode(decrypted.plaintext));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      payload = parsed;
    } catch {
      return;
    }

    const chunked = chunkAssembler.feed(payload, now());
    if (chunked !== null) {
      if (!chunked.complete) return;
      payload = chunked.payload;
    }

    if (payload.protocol === BROWSER_CONNECT_PROTOCOL && payload.type === 'connection-closed') {
      await closeInternal('Remote app closed the relayed session.', { notifyPeer: false });
      return;
    }

    await dispatchRpcRequest(payload);
  }

  function startHeartbeat() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (closed) return;
      sendFrame({ type: 'ping', ts: now() });
    }, pingIntervalMs);
    pingTimer?.unref?.();
  }

  function scheduleReconnect() {
    if (closed || !settled || ws || reconnectTimer) return;
    if (effectiveMaxReconnectWindowMs <= 0) {
      void closeInternal('Relay WebSocket closed.', { notifyPeer: false });
      return;
    }
    const nowMs = now();
    if (reconnectWindowStartedAt === null) {
      reconnectWindowStartedAt = nowMs;
    }
    if (nowMs - reconnectWindowStartedAt >= effectiveMaxReconnectWindowMs) {
      void closeInternal('Relay reconnect window exhausted.', { notifyPeer: false });
      return;
    }
    const delayMs = Math.min(
      effectiveReconnectMaxDelayMs,
      effectiveReconnectBaseDelayMs * (2 ** reconnectAttempt),
    );
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
    reconnectTimer?.unref?.();
  }

  function triggerImmediateReconnect() {
    if (closed || !settled) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    clearReconnectTimer();
    reconnectAttempt = 0;
    connect();
  }

  function handleTransientSocketDrop(sock) {
    if (closed || sock !== ws) return;
    detachSocket(sock);
    ws = null;
    stopHeartbeat();
    if (sock.readyState === 0 || sock.readyState === 1) {
      try {
        sock.close(1000, 'reconnecting');
      } catch {
        // Ignore already-closed WebSocket.
      }
    }
    if (!settled) return;
    scheduleReconnect();
  }

  function connect() {
    if (closed || ws) return;
    if (
      settled &&
      reconnectWindowStartedAt !== null &&
      now() - reconnectWindowStartedAt >= effectiveMaxReconnectWindowMs
    ) {
      void closeInternal('Relay reconnect window exhausted.', { notifyPeer: false });
      return;
    }
    let sock;
    try {
      sock = createWebSocket(relayWsUrl);
    } catch (err) {
      if (settled) {
        scheduleReconnect();
        return;
      }
      void closeInternal(
        err instanceof Error ? err.message : 'Failed to open relay WebSocket.',
        { notifyPeer: false },
      );
      return;
    }
    ws = sock;
    sock.onopen = () => {
      if (closed || ws !== sock) return;
      reconnectAttempt = 0;
      reconnectWindowStartedAt = null;
      sendFrame({
        type: 'subscribe',
        id: generateId('sub'),
        topic: settled && sessionTopic ? sessionTopic : pairTopic,
        afterSeq: 0,
      });
      startHeartbeat();
      while (outboundQueue.length > 0 && ws === sock && sock.readyState === 1 && !closed) {
        const frame = outboundQueue.shift();
        if (frame) publishSessionFrame(frame);
      }
    };
    sock.onmessage = (event) => {
      if (closed || ws !== sock || typeof event?.data !== 'string') return;
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (frame?.type === 'ok' || frame?.type === 'error') {
        handlePublishReply(frame);
        return;
      }
      if (!frame || frame.type !== 'message') return;
      if (typeof frame.topic !== 'string' || typeof frame.payload !== 'string') return;
      let wireEnvelope;
      try {
        wireEnvelope = base64UrlDecode(frame.payload);
      } catch {
        return;
      }
      if (!settled && frame.topic === pairTopic) {
        void handlePairingMessage(wireEnvelope, frame.relaySeq);
      } else if (settled && frame.topic === sessionTopic) {
        void handleSessionMessage(wireEnvelope, frame.relaySeq);
      }
    };
    sock.onerror = () => {
      if (closed || ws !== sock) return;
      if (!settled) {
        void closeInternal('Relay WebSocket error during pairing.', { notifyPeer: false });
        return;
      }
      handleTransientSocketDrop(sock);
    };
    sock.onclose = (ev) => {
      if (closed || ws !== sock) return;
      if (!settled) {
        void closeInternal(ev?.reason || 'Relay WebSocket closed.', { notifyPeer: false });
        return;
      }
      handleTransientSocketDrop(sock);
    };
  }

  return {
    pairTopic,
    connect,
    getSnapshot,
    revoke: (reason = 'user_revoked') => closeInternal(reason, { notifyPeer: true }),
    close: (reason = 'closed') => closeInternal(reason, { notifyPeer: true }),
  };
}

/**
 * Reactive manager for all active wallet-side relayed sessions.
 * Drives `RelaySessionBanner.vue` and handles 1-tap Revoke & wallet-lock auto-revoke.
 */
export function createRelaySessionManager({
  allowanceStore = defaultSessionAllowanceStore,
  sessionStore = defaultRelaySessionStore,
} = {}) {
  const sessions = new Map();
  const listeners = new Set();

  function listActiveSessions() {
    const out = [];
    for (const session of sessions.values()) {
      const snap = session.getSnapshot();
      if (!snap.closed && snap.settled) {
        out.push(snap);
      }
    }
    return out;
  }

  function notify() {
    const snapshot = listActiveSessions();
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch {
        // Isolate listener errors.
      }
    }
  }

  function startPairingSession(options) {
    let key = options.parsedPairing?.pairTopic || generateId('pair');
    const session = createRelayWalletSession({
      ...options,
      allowanceStore,
      sessionStore,
      onSettled: (snap) => {
        sessions.delete(key);
        key = snap.sessionId;
        sessions.set(key, session);
        notify();
        options.onSettled?.(snap);
      },
      onClosed: (info) => {
        sessions.delete(key);
        if (info?.sessionId) sessions.delete(info.sessionId);
        notify();
        options.onClosed?.(info);
      },
    });
    sessions.set(key, session);
    session.connect();
    return session;
  }

  async function revokeSession(sessionId, reason = 'user_revoked') {
    const session = sessions.get(sessionId);
    if (session) {
      sessions.delete(sessionId);
      await session.revoke(reason);
      notify();
      return true;
    }
    // Even if not live in memory, ensure allowances + IDB metadata are wiped.
    allowanceStore?.revokeRelayedSession?.(sessionId);
    await sessionStore?.deleteSession?.(sessionId).catch(() => {});
    notify();
    return false;
  }

  async function revokeAll(reason = 'wallet_locked') {
    const all = [...sessions.values()];
    sessions.clear();
    await Promise.all(all.map((s) => s.revoke(reason).catch(() => {})));
    allowanceStore?.revokeAllRelayedSessions?.();
    await sessionStore?.clearAll?.().catch(() => {});
    notify();
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    startPairingSession,
    revokeSession,
    revokeAll,
    listActiveSessions,
    subscribe,
  };
}

export const defaultRelaySessionManager = createRelaySessionManager();
