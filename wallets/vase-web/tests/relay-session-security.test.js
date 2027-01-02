import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOTUS_TESTNET_CAIP2,
  RelayTransport,
  base64UrlDecode,
  base64UrlEncode,
  browserAttestedOrigin,
  createSessionFromTransport,
  derivePairingKeys,
  generateX25519KeyPair,
  hexToBytes,
  parseRelayPairingUri,
  unverifiedRelayedOrigin,
  utf8Bytes,
  verifyAuthSignature,
} from '@givelotus/browser-connect';
import { createAuthChallenge } from '@givelotus/browser-connect/server';
import { createSeedKeyAccess, createSignInGrantStore } from '../src/sign-in.js';
import { createSessionAllowanceStore } from '../src/session-allowance.js';
import {
  createMemoryRelayStoreBackend,
  createRelaySessionStore,
} from '../src/relay-session-store.js';
import {
  createRelaySessionManager,
  verifyWellKnownDomainAttestation,
} from '../src/relay-wallet-session.js';

const TEST_BRANCH_ROOT = '11'.repeat(32);
const DAPP_PUB_A = 'aa'.repeat(32);
const DAPP_PUB_B = 'bb'.repeat(32);

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

/**
 * In-memory blind WebSocket relay hub for end-to-end dapp <-> wallet tests.
 */
function createMockBlindRelay({ duplicatePublish = () => false, refusePublish = () => '', onAck = () => {} } = {}) {
  const topics = new Map(); // topic -> [{ relaySeq, payload }]
  const subscribers = new Map(); // topic -> Set<socket>
  let seqCounter = 0;

  function deliver(topic, message, peers = subscribers.get(topic) ?? []) {
    for (const peer of peers) {
      queueMicrotask(() => {
        if (peer.readyState === 1) {
          peer.onmessage?.({ data: JSON.stringify({ type: 'message', topic, ...message }) });
        }
      });
    }
  }

  function makeSocket() {
    const subs = new Set();
    const sock = {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(raw) {
        if (sock.readyState !== 1) return;
        const frame = JSON.parse(raw);
        if (frame.type === 'subscribe') {
          subs.add(frame.topic);
          if (!subscribers.has(frame.topic)) subscribers.set(frame.topic, new Set());
          subscribers.get(frame.topic).add(sock);
          const buffered = topics.get(frame.topic) || [];
          for (const message of buffered) deliver(frame.topic, message, [sock]);
          return;
        }
        if (frame.type === 'unsubscribe') {
          subs.delete(frame.topic);
          subscribers.get(frame.topic)?.delete(sock);
          return;
        }
        if (frame.type === 'publish') {
          const code = refusePublish(frame);
          const reply = code ? { type: 'error', id: frame.id, code } : { type: 'ok', id: frame.id };
          queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify(reply) }));
          if (code) return;
          seqCounter += 1;
          const entry = { relaySeq: seqCounter, payload: frame.payload };
          if (!topics.has(frame.topic)) topics.set(frame.topic, []);
          topics.get(frame.topic).push(entry);
          deliver(frame.topic, entry);
          if (duplicatePublish(frame.topic)) deliver(frame.topic, entry);
          return;
        }
        if (frame.type === 'ack') {
          onAck(frame);
          return;
        }
        if (frame.type === 'ping') {
          queueMicrotask(() => {
            if (sock.readyState === 1) {
              sock.onmessage?.({ data: JSON.stringify({ type: 'pong', ts: frame.ts }) });
            }
          });
        }
      },
      close(code = 1000, reason = 'closed') {
        if (sock.readyState === 3) return;
        sock.readyState = 3;
        for (const t of subs) subscribers.get(t)?.delete(sock);
        subs.clear();
        sock.onclose?.({ code, reason });
      },
    };
    queueMicrotask(() => {
      if (sock.readyState === 0) {
        sock.readyState = 1;
        sock.onopen?.({});
      }
    });
    return sock;
  }

  return {
    createWebSocket: () => makeSocket(),
    subscribers,
    topics,
    deliver,
  };
}

test('single-writer async spend mutex prevents concurrent TOCTOU overspend bursts on wake', async () => {
  const fakeNow = 1_765_999_000_000;
  // Simulate slow async extensionSessionStorage flush to maximize TOCTOU race window.
  let saved = {};
  const slowExtStorage = {
    async get() {
      await new Promise((r) => setTimeout(r, 5));
      return saved;
    },
    async set(obj) {
      await new Promise((r) => setTimeout(r, 5));
      saved = obj;
    },
  };
  const store = createSessionAllowanceStore({
    storage: createMemoryStorage(),
    extensionSessionStorage: slowExtStorage,
    now: () => fakeNow,
  });

  // Grant 5 XPI total budget (1 XPI per tx).
  store.grantAllowance(
    'https://samples.lotus.net',
    {
      maxPerTxAtoms: 1_000_000n,
      maxTotalAtoms: 5_000_000n,
      allowedKinds: ['contractCall'],
      allowedBranchRoots: [TEST_BRANCH_ROOT],
      expiresAt: fakeNow + 600_000,
    },
    fakeNow,
    { attestation: browserAttestedOrigin('https://samples.lotus.net') },
  );

  // Fire 20 concurrent 1 XPI spend requests simultaneously (burst on mobile wake).
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      store.checkAndConsumeAllowanceAsync({
        origin: 'https://samples.lotus.net',
        attestation: browserAttestedOrigin('https://samples.lotus.net'),
        kind: 'contractCall',
        netOutflowAtoms: 900_000n,
        maxFeeAtoms: 100_000n,
        branchRoots: [TEST_BRANCH_ROOT],
        walletChecksPassed: true,
        currentNow: fakeNow,
      }),
    ),
  );

  const allowed = results.filter((r) => r.allowed);
  const rejected = results.filter((r) => !r.allowed);
  assert.equal(allowed.length, 5, 'strictly 5 of 20 concurrent spends may succeed');
  assert.equal(rejected.length, 15);
  assert.ok(rejected.every((r) => r.reason === 'total_cap_exceeded'));

  const status = store.getAllowanceStatusForOrigin('https://samples.lotus.net', fakeNow);
  assert.equal(status.spentTotalAtoms, 5_000_000n);
  assert.equal(status.remainingAtoms, 0n);
  assert.equal(status.txCount, 5);
});

test('unverified-relayed isolation: never shares origin grants, forbids payment/burn, binds to (sessionId, dappPub), enforces velocity cap', () => {
  const fakeNow = 1_765_999_000_000;
  const storage = createMemoryStorage();
  const store = createSessionAllowanceStore({
    storage,
    extensionSessionStorage: null,
    now: () => fakeNow,
  });

  // 1. Grant a browser-attested allowance for https://samples.lotus.net.
  store.grantAllowance(
    'https://samples.lotus.net',
    {
      maxPerTxAtoms: 2_000_000n,
      maxTotalAtoms: 10_000_000n,
      allowedKinds: ['payment', 'contractCall'],
      allowedBranchRoots: [TEST_BRANCH_ROOT],
      expiresAt: fakeNow + 600_000,
    },
    fakeNow,
    { attestation: browserAttestedOrigin('https://samples.lotus.net') },
  );

  // 2. An unverified-relayed session claiming https://samples.lotus.net MUST NOT share it!
  const unverifiedAttestA = unverifiedRelayedOrigin('session-A', 'https://samples.lotus.net');
  const crossOriginTry = store.checkAndConsumeAllowance({
    origin: 'https://samples.lotus.net',
    attestation: unverifiedAttestA,
    dappPub: DAPP_PUB_A,
    kind: 'contractCall',
    netOutflowAtoms: 500_000n,
    maxFeeAtoms: 10_000n,
    branchRoots: [TEST_BRANCH_ROOT],
    walletChecksPassed: true,
    currentNow: fakeNow,
  });
  assert.equal(crossOriginTry.allowed, false);
  assert.equal(crossOriginTry.reason, 'no_allowance');

  // 3. Unverified-relayed FORBIDS silent payment and burn allowances.
  assert.throws(
    () =>
      store.grantAllowance(
        'https://samples.lotus.net',
        {
          maxPerTxAtoms: 1_000_000n,
          maxTotalAtoms: 5_000_000n,
          allowedKinds: ['payment'],
          allowedBranchRoots: [TEST_BRANCH_ROOT],
          expiresAt: fakeNow + 600_000,
        },
        fakeNow,
        { attestation: unverifiedAttestA, dappPub: DAPP_PUB_A },
      ),
    /forbidden/i,
  );

  assert.throws(
    () =>
      store.grantAllowance(
        'https://samples.lotus.net',
        {
          maxPerTxAtoms: 1_000_000n,
          maxTotalAtoms: 5_000_000n,
          allowedKinds: ['burn'],
          allowedBranchRoots: [TEST_BRANCH_ROOT],
          expiresAt: fakeNow + 600_000,
        },
        fakeNow,
        { attestation: unverifiedAttestA, dappPub: DAPP_PUB_A },
      ),
    /forbidden/i,
  );

  // 4. Granting scoped contractCall allowance bound to (session-A, DAPP_PUB_A) succeeds in memory ONLY.
  store.grantAllowance(
    'https://samples.lotus.net',
    {
      maxPerTxAtoms: 1_000_000n,
      maxTotalAtoms: 5_000_000n,
      allowedKinds: ['contractCall'],
      allowedBranchRoots: [TEST_BRANCH_ROOT],
      expiresAt: fakeNow + 600_000,
    },
    fakeNow,
    { attestation: unverifiedAttestA, dappPub: DAPP_PUB_A, maxTxPerMinute: 2 },
  );

  // Must NEVER be persisted in sessionStorage or exportSerializedMap!
  const rawStored = storage.getItem('vase.sessionAllowances.v1') || '';
  assert.equal(rawStored.includes('session-A'), false);
  assert.equal(rawStored.includes(DAPP_PUB_A), false);
  assert.equal(Object.keys(store.exportSerializedMap(fakeNow)).some((k) => k.startsWith('relayed:')), false);

  // Payment/burn check on unverified-relayed fails closed with unverified_origin_kind_forbidden.
  const payTry = store.checkAndConsumeAllowance({
    origin: 'https://samples.lotus.net',
    attestation: unverifiedAttestA,
    dappPub: DAPP_PUB_A,
    kind: 'payment',
    netOutflowAtoms: 100_000n,
    maxFeeAtoms: 1_000n,
    currentNow: fakeNow,
  });
  assert.equal(payTry.allowed, false);
  assert.equal(payTry.reason, 'unverified_origin_kind_forbidden');

  // Different dappPub on same sessionId MUST NOT match.
  const wrongPubTry = store.checkAndConsumeAllowance({
    origin: 'https://samples.lotus.net',
    attestation: unverifiedAttestA,
    dappPub: DAPP_PUB_B,
    kind: 'contractCall',
    netOutflowAtoms: 100_000n,
    maxFeeAtoms: 1_000n,
    branchRoots: [TEST_BRANCH_ROOT],
    walletChecksPassed: true,
    currentNow: fakeNow,
  });
  assert.equal(wrongPubTry.allowed, false);
  assert.equal(wrongPubTry.reason, 'no_allowance');

  // Matching (session-A, DAPP_PUB_A) succeeds up to velocity cap (2/min), then rejects 3rd!
  for (let i = 0; i < 2; i += 1) {
    const ok = store.checkAndConsumeAllowance({
      origin: 'https://samples.lotus.net',
      attestation: unverifiedAttestA,
      dappPub: DAPP_PUB_A,
      kind: 'contractCall',
      netOutflowAtoms: 100_000n,
      maxFeeAtoms: 1_000n,
      branchRoots: [TEST_BRANCH_ROOT],
      walletChecksPassed: true,
      currentNow: fakeNow,
    });
    assert.equal(ok.allowed, true);
  }
  const velBlocked = store.checkAndConsumeAllowance({
    origin: 'https://samples.lotus.net',
    attestation: unverifiedAttestA,
    dappPub: DAPP_PUB_A,
    kind: 'contractCall',
    netOutflowAtoms: 100_000n,
    maxFeeAtoms: 1_000n,
    branchRoots: [TEST_BRANCH_ROOT],
    walletChecksPassed: true,
    currentNow: fakeNow,
  });
  assert.equal(velBlocked.allowed, false);
  assert.equal(velBlocked.reason, 'velocity_cap_exceeded');

  // Revoking relayed session destroys it while leaving browser-attested allowance intact.
  assert.equal(store.revokeRelayedSession('session-A', DAPP_PUB_A), true);
  assert.equal(
    store.getAllowanceForOrigin('https://samples.lotus.net', fakeNow, {
      attestation: unverifiedAttestA,
      dappPub: DAPP_PUB_A,
    }),
    null,
  );
  assert.ok(store.getAllowanceForOrigin('https://samples.lotus.net', fakeNow));
});

test('auth-only relay signs once, rejects unapproved methods and stale replay, and closes on conflict', { timeout: 10_000 }, async (t) => {
  let sessionTopic;
  let duplicateNext = false;
  let firstAckCount = 0;
  let confirmDuplicate;
  const duplicated = new Promise((resolve) => { confirmDuplicate = resolve; });
  const relay = createMockBlindRelay({
    duplicatePublish(topic) {
      if (topic !== sessionTopic || !duplicateNext) return false;
      duplicateNext = false;
      return true;
    },
    onAck(frame) {
      if (frame.topic === sessionTopic && frame.relaySeq === relay.topics.get(sessionTopic)[0].relaySeq) {
        firstAckCount += 1;
        if (firstAckCount === 2) confirmDuplicate();
      }
    },
  });
  const origin = 'https://parlor.example';
  const dapp = new RelayTransport({
    claimedOrigin: origin,
    requestedMethods: ['wallet_authenticate'],
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 2_000,
  });
  const manager = createRelaySessionManager({
    sessionStore: createRelaySessionStore({ backend: createMemoryRelayStoreBackend() }),
  });
  t.after(async () => {
    dapp.close();
    await manager.revokeAll();
  });
  const seed = new Uint8Array(32).fill(0x33);
  const keys = createSeedKeyAccess(() => seed);
  const grants = createSignInGrantStore('a'.repeat(64), 'relay-test', createMemoryStorage());
  let approvals = 0;
  let optionsRead = 0;
  let recordConflict;
  const conflict = new Promise((resolve) => { recordConflict = resolve; });
  const pending = createSessionFromTransport(dapp, { requestTimeoutMs: 2_000 });
  manager.startPairingSession({
    parsedPairing: parseRelayPairingUri(dapp.pairingUri),
    createWebSocket: relay.createWebSocket,
    onPropose: () => ({ approved: true }),
    onSecurityViolation: recordConflict,
    getOptions() {
      optionsRead += 1;
      return {
        keys,
        grants,
        approve: () => {
          approvals += 1;
          return { approved: true };
        },
      };
    },
  });
  const session = await pending;
  sessionTopic = dapp.sessionTopic;
  duplicateNext = true;
  const proof = await session.authenticate(createAuthChallenge({ origin }));
  await duplicated;
  assert.equal(verifyAuthSignature(proof), true);
  assert.equal(proof.origin, origin);
  assert.equal(approvals, 1);
  const firstFrame = relay.topics.get(sessionTopic)[0];

  const requestUnapproved = (method) => assert.rejects(
    session.request({ method }),
    { code: 'WALLET_ERROR', message: 'This connection did not approve that request.' },
  );
  await requestUnapproved('wallet_fulfillIntent');
  await requestUnapproved('wallet_signMessage');
  // Advance within the current epoch until the first sequence is outside its replay window.
  for (let i = 2; i < 64; i += 1) await requestUnapproved('wallet_fulfillIntent');
  relay.deliver(sessionTopic, firstFrame);
  await requestUnapproved('wallet_fulfillIntent');
  assert.equal(firstAckCount, 2, 'a stale sequence must not be acknowledged');
  assert.equal(approvals, 1, 'neither duplicate nor stale replay prompts for approval');
  assert.equal(optionsRead, 1, 'unenrolled methods must not reach wallet dispatch');

  const frames = relay.topics.get(sessionTopic);
  const recentRequest = frames.at(-2);
  const differentEnvelope = base64UrlDecode(recentRequest.payload);
  differentEnvelope[differentEnvelope.length - 1] ^= 1;
  relay.deliver(sessionTopic, { ...recentRequest, payload: base64UrlEncode(differentEnvelope) });
  assert.equal((await conflict).code, 'DUPLICATE_SEQ_CONFLICT');
  assert.equal(manager.listActiveSessions().length, 0);
});

test('E2E relayed pairing, 1-tap Revoke, and wallet-lock auto-revoke destroy sessions, IDB records, and relayed allowances', async () => {
  const relay = createMockBlindRelay();
  const fakeNow = 1_765_999_000_000;
  const allowanceStore = createSessionAllowanceStore({
    storage: createMemoryStorage(),
    extensionSessionStorage: null,
    now: () => fakeNow,
  });
  const sessionStore = createRelaySessionStore({
    backend: createMemoryRelayStoreBackend(),
    now: () => fakeNow,
  });
  const manager = createRelaySessionManager({
    allowanceStore,
    sessionStore,
  });

  // 1. Dapp creates RelayTransport (synchronously generates symKey + pairingUri).
  const dapp = new RelayTransport({
    relayUrl: 'relay.lotus.net',
    claimedOrigin: 'https://parlor.example',
    requestedChains: ['bip122:00000003bcd153666757a5cfe795200b'],
    requestedMethods: ['wallet_authenticate', 'wallet_fulfillIntent'],
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 5_000,
    pingIntervalMs: 60_000,
  });

  const parsedPairing = parseRelayPairingUri(dapp.pairingUri);
  let walletProposal = null;

  const dappConnectPromise = dapp.connect();
  manager.startPairingSession({
    parsedPairing,
    createWebSocket: relay.createWebSocket,
    fetchFn: async () => ({ status: 404 }),
    pingIntervalMs: 60_000,
    onPropose: async (proposal) => {
      walletProposal = proposal;
      return { approved: true };
    },
  });

  const ack = await dappConnectPromise;
  assert.equal(ack.walletId, 'vase-web');
  assert.ok(walletProposal, 'wallet should receive session_propose');
  assert.equal(walletProposal.attestation.kind, 'unverified-relayed');
  assert.equal(walletProposal.sasCode, dapp.sasCode, 'dapp and wallet SAS codes must match 1:1');

  // Verify active session + encrypted IDB metadata exist.
  const activeSessions = manager.listActiveSessions();
  assert.equal(activeSessions.length, 1);
  const sessionId = activeSessions[0].sessionId;
  assert.equal(sessionId, dapp.sessionTopic);
  assert.ok(await sessionStore.getSession(sessionId));

  // Grant a relayed allowance bound to (sessionId, dappPub).
  allowanceStore.grantAllowance(
    'https://parlor.example',
    {
      maxPerTxAtoms: 1_000_000n,
      maxTotalAtoms: 5_000_000n,
      allowedKinds: ['contractCall'],
      allowedBranchRoots: [TEST_BRANCH_ROOT],
      expiresAt: fakeNow + 600_000,
    },
    fakeNow,
    {
      attestation: walletProposal.attestation,
      dappPub: walletProposal.dappPub,
    },
  );
  assert.ok(
    allowanceStore.getAllowanceForOrigin('https://parlor.example', fakeNow, {
      attestation: walletProposal.attestation,
      dappPub: walletProposal.dappPub,
    }),
  );

  // 1-tap Revoke destroys session, IDB record, AND relayed allowance!
  await manager.revokeSession(sessionId, 'user_revoked');
  assert.equal(manager.listActiveSessions().length, 0);
  assert.equal(await sessionStore.getSession(sessionId), null);
  assert.equal(
    allowanceStore.getAllowanceForOrigin('https://parlor.example', fakeNow, {
      attestation: walletProposal.attestation,
      dappPub: walletProposal.dappPub,
    }),
    null,
  );
  dapp.close();

  // Verify wallet-lock auto-revoke wipes all active sessions & allowances.
  const dapp2 = new RelayTransport({
    relayUrl: 'relay.lotus.net',
    claimedOrigin: 'https://parlor.example',
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 5_000,
    pingIntervalMs: 60_000,
  });
  const parsed2 = parseRelayPairingUri(dapp2.pairingUri);
  let proposal2 = null;
  const connect2 = dapp2.connect();
  manager.startPairingSession({
    parsedPairing: parsed2,
    createWebSocket: relay.createWebSocket,
    fetchFn: async () => ({ status: 404 }),
    pingIntervalMs: 60_000,
    onPropose: async (p) => {
      proposal2 = p;
      return { approved: true };
    },
  });
  await connect2;
  allowanceStore.grantAllowance(
    'https://parlor.example',
    {
      maxPerTxAtoms: 1_000_000n,
      maxTotalAtoms: 5_000_000n,
      allowedKinds: ['contractCall'],
      allowedBranchRoots: [TEST_BRANCH_ROOT],
      expiresAt: fakeNow + 600_000,
    },
    fakeNow,
    { attestation: proposal2.attestation, dappPub: proposal2.dappPub },
  );
  assert.equal(manager.listActiveSessions().length, 1);

  await manager.revokeAll('wallet_locked');
  assert.equal(manager.listActiveSessions().length, 0);
  assert.equal((await sessionStore.listSessions()).length, 0);
  assert.equal(
    allowanceStore.getAllowanceForOrigin('https://parlor.example', fakeNow, {
      attestation: proposal2.attestation,
      dappPub: proposal2.dappPub,
    }),
    null,
  );
  dapp2.close();
  await sessionStore.close();
});

test('verifyWellKnownDomainAttestation verifies valid Ed25519 .well-known proof and fails closed on invalid proof', async () => {
  const kp = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ]);
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', kp.publicKey));
  const origin = 'https://samples.lotus.net';
  const symKey = hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  const { pairTopicBytes } = derivePairingKeys(symKey);
  const dappPubBytes = hexToBytes(DAPP_PUB_A);

  const originBytes = utf8Bytes(origin);
  const prefix = utf8Bytes('lotus-relay/v1/domain-attest');
  const msg = new Uint8Array(prefix.length + pairTopicBytes.length + dappPubBytes.length + 2 + originBytes.length);
  let off = 0;
  msg.set(prefix, off); off += prefix.length;
  msg.set(pairTopicBytes, off); off += pairTopicBytes.length;
  msg.set(dappPubBytes, off); off += dappPubBytes.length;
  msg[off] = (originBytes.length >>> 8) & 0xff;
  msg[off + 1] = originBytes.length & 0xff;
  off += 2;
  msg.set(originBytes, off);

  const sigBytes = new Uint8Array(await globalThis.crypto.subtle.sign('Ed25519', kp.privateKey, msg));

  const mockFetch = async (url) => {
    assert.equal(url, 'https://samples.lotus.net/.well-known/lotus-connect.json');
    return {
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({
        version: 1,
        keys: [{ kid: 'k1', alg: 'Ed25519', publicKey: base64UrlEncode(rawPub) }],
      }),
    };
  };

  const verified = await verifyWellKnownDomainAttestation({
    domainAttestation: {
      origin,
      keyId: 'k1',
      signature: base64UrlEncode(sigBytes),
    },
    pairTopicBytes,
    dappPubBytes,
    fetchFn: mockFetch,
  });
  assert.deepEqual(verified, {
    kind: 'domain-attested',
    origin: 'https://samples.lotus.net',
    keyId: 'k1',
  });

  // Tampered signature fails closed to null (falls back to unverified-relayed).
  const badSig = new Uint8Array(sigBytes);
  badSig[0] ^= 0xff;
  const failed = await verifyWellKnownDomainAttestation({
    domainAttestation: {
      origin,
      keyId: 'k1',
      signature: base64UrlEncode(badSig),
    },
    pairTopicBytes,
    dappPubBytes,
    fetchFn: mockFetch,
  });
  assert.equal(failed, null);
});

test('relay-wallet-session silently auto-reconnects on transient ws.onclose after settle and tears down on explicit close/lock', async () => {
  const relay = createMockBlindRelay();
  const fakeNow = 1_765_999_500_000;
  const allowanceStore = createSessionAllowanceStore({
    storage: createMemoryStorage(),
    now: () => fakeNow,
  });
  const sessionStore = createRelaySessionStore({
    backend: createMemoryRelayStoreBackend(),
    wrapKeyBytes: new Uint8Array(32).fill(0x22),
  });
  const manager = createRelaySessionManager({ allowanceStore, sessionStore });

  const keyBytes = hexToBytes('33'.repeat(32));
  const keyAccess = createSeedKeyAccess(() => keyBytes);
  const grants = createSignInGrantStore('a'.repeat(64), 'relay-reconnect-test', createMemoryStorage());

  const dapp = new RelayTransport({
    relayUrl: 'relay.lotus.net',
    claimedOrigin: 'https://parlor.example',
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 5_000,
    pingIntervalMs: 60_000,
    reconnectBaseDelayMs: 15,
  });
  const parsed = parseRelayPairingUri(dapp.pairingUri);

  const walletSockets = [];
  let closedCalls = 0;
  const connectPromise = dapp.connect();
  const walletSession = manager.startPairingSession({
    parsedPairing: parsed,
    createWebSocket: (url) => {
      const sock = relay.createWebSocket(url);
      walletSockets.push(sock);
      return sock;
    },
    fetchFn: async () => ({ status: 404 }),
    pingIntervalMs: 25_000,
    reconnectBaseDelayMs: 15,
    reconnectMaxDelayMs: 40,
    onPropose: async () => ({ approved: true }),
    onClosed: () => {
      closedCalls += 1;
    },
    getOptions: () => ({
      keys: keyAccess,
      grants,
      approve: () => ({ approved: true }),
    }),
  });

  await connectPromise;
  const snapBefore = walletSession.getSnapshot();
  assert.equal(snapBefore.settled, true);
  assert.equal(snapBefore.closed, false);
  assert.equal(walletSockets.length, 1);
  assert.ok(await sessionStore.getSession(snapBefore.sessionId));

  // Simulate transient WebSocket drop on the wallet side (e.g. mobile background suspend).
  walletSockets[0].close(1006, 'tab_suspended');
  assert.equal(walletSession.getSnapshot().closed, false);
  assert.equal(closedCalls, 0);
  assert.equal(manager.listActiveSessions().length, 1);
  assert.ok(await sessionStore.getSession(snapBefore.sessionId));

  // Wait for silent auto-reconnect.
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(walletSockets.length, 2, 'wallet session should open a replacement WebSocket');
  assert.equal(walletSession.getSnapshot().closed, false);
  assert.equal(closedCalls, 0);

  // Verify the session still services encrypted dApp RPCs seamlessly after reconnect.
  const session = await createSessionFromTransport(dapp);
  const authRes = await session.authenticate(createAuthChallenge({ origin: 'https://parlor.example' }));
  assert.equal(authRes.scheme, 'browser-connect-auth/1');

  // Drop wallet socket again AND send an RPC while wallet socket is down; verify response queues & flushes!
  walletSockets[1].close(1006, 'wifi_switch');
  const authRes2 = await session.authenticate(createAuthChallenge({ origin: 'https://parlor.example' }));
  assert.equal(authRes2.scheme, 'browser-connect-auth/1');
  assert.equal(walletSockets.length, 3);

  // Explicit wallet lock tears down immediately without reconnecting.
  await manager.revokeAll('wallet_locked');
  assert.equal(walletSession.getSnapshot().closed, true);
  assert.equal(closedCalls, 1);
  assert.equal(manager.listActiveSessions().length, 0);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(walletSockets.length, 3, 'must not reconnect after explicit lock');

  dapp.close();
  await sessionStore.close();
});

test('spoofed unattested relay session claiming https://xpi.win cannot silently derive app secrets or sign data digests; domain-attested session succeeds', { timeout: 10_000 }, async (t) => {
  const relay = createMockBlindRelay();
  const sessionStore = createRelaySessionStore({ backend: createMemoryRelayStoreBackend() });
  const manager = createRelaySessionManager({ sessionStore });
  const seed = Uint8Array.from({ length: 64 }, (_, i) => (i * 19 + 5) & 0xff);
  const digestHex = 'ab'.repeat(32);

  // 1. Unattested relay session claiming https://xpi.win with default WalletAccess appSecret options (no approve).
  const spoofDapp = new RelayTransport({
    relayUrl: 'relay.lotus.net',
    claimedOrigin: 'https://xpi.win',
    requestedMethods: ['wallet_deriveAppSecret', 'wallet_signDataSig'],
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 2_000,
    pingIntervalMs: 60_000,
  });
  t.after(async () => {
    spoofDapp.close();
    await manager.revokeAll();
    await sessionStore.close();
  });

  let spoofSeedReads = 0;
  const spoofPending = createSessionFromTransport(spoofDapp, { requestTimeoutMs: 2_000 });
  manager.startPairingSession({
    parsedPairing: parseRelayPairingUri(spoofDapp.pairingUri),
    createWebSocket: relay.createWebSocket,
    fetchFn: async () => ({ status: 404 }),
    pingIntervalMs: 60_000,
    onPropose: (proposal) => {
      assert.equal(proposal.attestation.kind, 'unverified-relayed');
      return { approved: true };
    },
    getOptions: () => ({
      appSecret: {
        getSeed: () => {
          spoofSeedReads += 1;
          return seed;
        },
      },
    }),
  });
  const spoofSession = await spoofPending;

  await assert.rejects(
    spoofSession.deriveAppSecret({ domain: 'parlor/ludo-dice/v1', context: 'table-1:turn-0' }),
    {
      code: 'WALLET_ERROR',
      message: 'Origin attestation or explicit user approval is required to derive an application secret.',
    },
  );
  await assert.rejects(
    spoofSession.signDataSig({ digestHex, domain: 'parlor/sra/v1' }),
    {
      code: 'WALLET_ERROR',
      message: 'Origin attestation or explicit user approval is required to sign a data digest.',
    },
  );
  assert.equal(spoofSeedReads, 0, 'unattested relay must never silently access seed');
  spoofDapp.close();
  await manager.revokeAll();

  // 2. Domain-attested relay session for https://xpi.win succeeds silently.
  const kp = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', kp.publicKey));
  const attestedOrigin = 'https://xpi.win';
  const symKey = hexToBytes('102030405060708090a0b0c0d0e0f000112233445566778899aabbccddeeff00');
  const dappKp = generateX25519KeyPair();
  const { pairTopicBytes } = derivePairingKeys(symKey);

  const originBytes = utf8Bytes(attestedOrigin);
  const prefix = utf8Bytes('lotus-relay/v1/domain-attest');
  const msg = new Uint8Array(prefix.length + pairTopicBytes.length + dappKp.publicKey.length + 2 + originBytes.length);
  let off = 0;
  msg.set(prefix, off); off += prefix.length;
  msg.set(pairTopicBytes, off); off += pairTopicBytes.length;
  msg.set(dappKp.publicKey, off); off += dappKp.publicKey.length;
  msg[off] = (originBytes.length >>> 8) & 0xff;
  msg[off + 1] = originBytes.length & 0xff;
  off += 2;
  msg.set(originBytes, off);
  const sigBytes = new Uint8Array(await globalThis.crypto.subtle.sign('Ed25519', kp.privateKey, msg));

  const attestedDapp = new RelayTransport({
    relayUrl: 'relay.lotus.net',
    claimedOrigin: attestedOrigin,
    symKey,
    dappPrivateKey: dappKp.privateKey,
    domainAttestation: {
      origin: attestedOrigin,
      keyId: 'xpi-k1',
      signature: base64UrlEncode(sigBytes),
    },
    requestedMethods: ['wallet_deriveAppSecret', 'wallet_signDataSig'],
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 2_000,
    pingIntervalMs: 60_000,
  });
  t.after(() => attestedDapp.close());

  const mockFetch = async (url) => {
    assert.equal(url, 'https://xpi.win/.well-known/lotus-connect.json');
    return {
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => ({
        version: 1,
        keys: [{ kid: 'xpi-k1', alg: 'Ed25519', publicKey: base64UrlEncode(rawPub) }],
      }),
    };
  };

  let sawDomainAttestedProposal = false;
  const attestedPending = createSessionFromTransport(attestedDapp, { requestTimeoutMs: 2_000 });
  manager.startPairingSession({
    parsedPairing: parseRelayPairingUri(attestedDapp.pairingUri),
    createWebSocket: relay.createWebSocket,
    fetchFn: mockFetch,
    pingIntervalMs: 60_000,
    onPropose: (proposal) => {
      assert.equal(proposal.attestation.kind, 'domain-attested');
      assert.equal(proposal.attestation.origin, attestedOrigin);
      sawDomainAttestedProposal = true;
      return { approved: true };
    },
    getOptions: () => ({
      appSecret: { getSeed: () => seed },
    }),
  });
  const attestedSession = await attestedPending;
  assert.equal(sawDomainAttestedProposal, true);
  const derived = await attestedSession.deriveAppSecret({
    domain: 'parlor/ludo-dice/v1',
    context: 'table-1:turn-0',
  });
  assert.match(derived.secretHex, /^[0-9a-f]{64}$/);
  assert.equal(derived.origin, attestedOrigin);
  const dataSig = await attestedSession.signDataSig({ digestHex, domain: 'parlor/sra/v1' });
  assert.match(dataSig.signature, /^[0-9a-f]{128}$/);
  assert.equal(dataSig.origin, attestedOrigin);
});

// A site that pays over the relay, and everything the wallet and the site published on the session.
async function payOverRelay(t, { rawTx, refusePublish }) {
  const published = [];
  const relay = createMockBlindRelay({
    refusePublish(frame) {
      published.push(frame);
      return refusePublish?.(frame, published) ?? '';
    },
  });
  const dapp = new RelayTransport({
    claimedOrigin: 'https://shop.example',
    requestedMethods: ['wallet_fulfillIntent'],
    createWebSocket: relay.createWebSocket,
    handshakeTimeoutMs: 2_000,
  });
  const manager = createRelaySessionManager({
    sessionStore: createRelaySessionStore({ backend: createMemoryRelayStoreBackend() }),
  });
  t.after(async () => {
    dapp.close();
    await manager.revokeAll();
  });
  let sent = 0;
  const wallet = {
    planSend: async () => ({ fee: 1_000n }),
    async sendNative() {
      sent += 1;
      return { txid: 'dd'.repeat(32), rawTx, broadcast: true };
    },
  };
  const pending = createSessionFromTransport(dapp, { requestTimeoutMs: 8_000 });
  manager.startPairingSession({
    parsedPairing: parseRelayPairingUri(dapp.pairingUri),
    createWebSocket: relay.createWebSocket,
    onPropose: () => ({ approved: true }),
    getOptions: () => ({
      fulfillIntent: {
        expectedCaip2: LOTUS_TESTNET_CAIP2,
        getWallet: () => wallet,
        allowanceStore: null,
        approve: async () => ({ approved: true }),
      },
    }),
  });
  const session = await pending;
  const answer = await session
    .request({
      method: 'wallet_fulfillIntent',
      caip2: LOTUS_TESTNET_CAIP2,
      intent: { kind: 'payment', recipient: 'txpi1qmerchantaddress', amountAtoms: '500000' },
    })
    .catch((error) => ({ error: error.message }));
  return { answer, sent, frames: published.filter((f) => f.topic === dapp.sessionTopic) };
}

test('an answer with a transaction of 7 KB goes over the relay in one message', async (t) => {
  const rawTx = new Uint8Array(7_361).fill(200);
  const { answer, sent, frames } = await payOverRelay(t, { rawTx });
  assert.equal(sent, 1);
  assert.equal(answer.txid, 'dd'.repeat(32), `the site gets ${JSON.stringify(answer).slice(0, 200)}`);
  // One request and one answer: sites with SDK 0.3.0 do not read an answer in parts.
  assert.equal(frames.length, 2, `the payment took ${frames.length - 1} messages to answer`);
  assert.equal(answer.rawTx, 'c8'.repeat(7_361));
});

test('an answer that the relay refuses for lack of room is sent again', { timeout: 15_000 }, async (t) => {
  for (const code of ['QUOTA_EXCEEDED', 'RATE_LIMITED']) {
    const { answer, sent, frames } = await payOverRelay(t, {
      rawTx: new Uint8Array(40_000).fill(200),
      // The third message of the session is the second part of the answer.
      refusePublish: (frame, all) =>
        frame.topic !== all[0].topic && all.indexOf(frame) === all.length - 1 &&
        all.filter((f) => f.topic === frame.topic).length === 3 ? code : '',
    });
    assert.equal(sent, 1);
    assert.equal(
      answer.txid,
      'dd'.repeat(32),
      `${code}: the payment is sent and the site gets ${JSON.stringify(answer).slice(0, 200)}`,
    );
    assert.equal(new Set(frames.map((f) => f.id)).size, frames.length - 1, 'the same message is sent twice');
  }
});
