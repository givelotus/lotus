import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRelayPairingUri,
  bytesToHex,
  generateSymKey,
} from '@givelotus/browser-connect/wallet';
import {
  consumeRelayPairingFromLocation,
  formatSasCode,
  hasRelayPairingFragment,
} from '../src/relay-pairing.js';
import { createRelayLeader } from '../src/relay-leader.js';
import {
  createMemoryRelayStoreBackend,
  createRelaySessionStore,
} from '../src/relay-session-store.js';

function createMockBroadcastBus() {
  const channels = new Set();
  return {
    createChannel(name) {
      const ch = {
        name,
        onmessage: null,
        closed: false,
        postMessage(data) {
          if (ch.closed) return;
          const cloned = structuredClone(data);
          for (const peer of channels) {
            if (peer !== ch && !peer.closed && peer.name === name) {
              queueMicrotask(() => {
                if (!peer.closed) peer.onmessage?.({ data: cloned });
              });
            }
          }
        },
        close() {
          ch.closed = true;
          channels.delete(ch);
        },
      };
      channels.add(ch);
      return ch;
    },
  };
}

function createMockLocks() {
  const held = new Set();
  return {
    async request(name, options, callback) {
      if (options?.ifAvailable && held.has(name)) {
        return callback(null);
      }
      held.add(name);
      try {
        return await callback({ name, mode: options?.mode || 'exclusive' });
      } finally {
        held.delete(name);
      }
    },
  };
}

test('consumeRelayPairingFromLocation parses #v=1&k=...&r=... and immediately strips fragment', () => {
  const symKey = generateSymKey();
  const uri = buildRelayPairingUri({ symKey, relayHost: 'relay.lotus.net' });
  const hash = uri.slice(uri.indexOf('#'));

  const loc = {
    pathname: '/connect',
    hash,
  };
  const replaceCalls = [];
  const hist = {
    replaceState(state, title, url) {
      replaceCalls.push({ state, title, url });
      loc.hash = '';
    },
  };

  assert.equal(hasRelayPairingFragment(hash), true);
  const result = consumeRelayPairingFromLocation(loc, hist);
  assert.ok(result?.parsed, 'expected valid parsed pairing');
  assert.equal(result.parsed.relayHost, 'relay.lotus.net');
  assert.equal(result.parsed.relayWsUrl, 'wss://relay.lotus.net/api/v1/relay/ws');
  assert.equal(result.parsed.isDefaultRelay, true);
  assert.equal(bytesToHex(result.parsed.symKey), bytesToHex(symKey));

  // Fragment MUST be stripped synchronously via history.replaceState.
  assert.equal(replaceCalls.length, 1);
  assert.equal(replaceCalls[0].url, '/connect');
  assert.equal(loc.hash, '');

  // Invalid relay fragment still strips fragment immediately.
  const badLoc = { pathname: '/connect', hash: '#v=1&k=not-valid-base64url&r=relay.lotus.net' };
  const badCalls = [];
  const badHist = {
    replaceState(_s, _t, url) {
      badCalls.push(url);
      badLoc.hash = '';
    },
  };
  const badResult = consumeRelayPairingFromLocation(badLoc, badHist);
  assert.ok(badResult?.error);
  assert.equal(badCalls.length, 1);
  assert.equal(badLoc.hash, '');

  // Non-relay fragment returns null without touching history.
  const nonRelayLoc = { pathname: '/connect', hash: '#other=1' };
  let touched = false;
  const untouched = consumeRelayPairingFromLocation(nonRelayLoc, {
    replaceState() {
      touched = true;
    },
  });
  assert.equal(untouched, null);
  assert.equal(touched, false);

  assert.equal(formatSasCode('905592'), '905 592');
});

test('BroadcastChannel + navigator.locks leader election hands off /connect pairing to existing leader tab', async () => {
  const bus = createMockBroadcastBus();
  const locks = createMockLocks();
  const leaderReceived = [];
  const followerReceived = [];
  const revokedOnLeader = [];
  let lockedOnFollower = false;

  const tabA = createRelayLeader({
    tabId: 'tab-A',
    handoffTimeoutMs: 60,
    createChannel: bus.createChannel,
    locks,
    onPairingHandoff: (pairing) => leaderReceived.push(pairing),
    onRevokeSession: (id) => revokedOnLeader.push(id),
  });

  const acquiredA = await tabA.tryAcquireLeadership();
  assert.equal(acquiredA, true);
  assert.equal(tabA.isLeader(), true);

  // Newly opened /connect#... tab B hands off pairing to tab A instead of opening a second WS.
  const tabB = createRelayLeader({
    tabId: 'tab-B',
    handoffTimeoutMs: 60,
    createChannel: bus.createChannel,
    locks,
    onPairingHandoff: (pairing) => followerReceived.push(pairing),
    onWalletLocked: () => {
      lockedOnFollower = true;
    },
  });

  const symKey = generateSymKey();
  const uri = buildRelayPairingUri({ symKey, relayHost: 'relay.lotus.net' });
  const parsed = consumeRelayPairingFromLocation(
    { pathname: '/connect', hash: uri.slice(uri.indexOf('#')) },
    { replaceState() {} },
  ).parsed;

  const outcome = await tabB.handoffOrBecomeLeader(parsed);
  assert.equal(outcome.role, 'follower');
  assert.equal(outcome.handedOff, true);
  assert.equal(outcome.handledLocally, false);
  assert.equal(outcome.leaderTabId, 'tab-A');
  assert.equal(tabB.isLeader(), false);
  assert.equal(followerReceived.length, 0);
  assert.equal(leaderReceived.length, 1);
  assert.equal(leaderReceived[0].symKeyBase64Url, parsed.symKeyBase64Url);

  // Cross-tab revoke & lock broadcasts propagate cleanly.
  tabB.broadcastRevoke('session-123');
  tabA.broadcastWalletLocked();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(revokedOnLeader, ['session-123']);
  assert.equal(lockedOnFollower, true);

  // Closing leader tab A releases the exclusive lock so tab C can become leader.
  tabA.close();
  const tabCReceived = [];
  const tabC = createRelayLeader({
    tabId: 'tab-C',
    handoffTimeoutMs: 40,
    createChannel: bus.createChannel,
    locks,
    onPairingHandoff: (p) => tabCReceived.push(p),
  });
  const outcomeC = await tabC.handoffOrBecomeLeader(parsed);
  assert.equal(outcomeC.role, 'leader');
  assert.equal(outcomeC.handedOff, false);
  assert.equal(outcomeC.handledLocally, true);
  assert.equal(tabC.isLeader(), true);
  assert.equal(tabCReceived.length, 1);

  tabB.close();
  tabC.close();
});

test('RelaySessionStore encrypts metadata with non-extractable WebCrypto key and never leaks plaintext', async () => {
  let fakeNow = 1_765_999_000_000;
  const backend = createMemoryRelayStoreBackend();
  const store = createRelaySessionStore({
    backend,
    now: () => fakeNow,
  });

  const sessionRecord = {
    sessionId: 'cae4034c30777958d0f1f2523f8a243dbd4be50e7ba175ed688357c1eebfbcf4',
    sessionTopic: 'cae4034c30777958d0f1f2523f8a243dbd4be50e7ba175ed688357c1eebfbcf4',
    dappPub: '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
    relayHost: 'relay.lotus.net',
    claimedOrigin: 'https://samples.lotus.net',
    sasCode: '905592',
    expiresAt: fakeNow + 60_000,
  };

  await store.saveSession(sessionRecord);

  // Wrapping key MUST be non-extractable.
  const wrappingKey = backend._inspectKey();
  assert.ok(wrappingKey, 'expected wrapping CryptoKey stored in IDB');
  assert.equal(wrappingKey.extractable, false);
  await assert.rejects(() => globalThis.crypto.subtle.exportKey('raw', wrappingKey));

  // Raw persisted blob MUST NOT contain plaintext sensitive fields.
  const rawRecords = backend._inspectRawRecords();
  assert.equal(rawRecords.length, 1);
  const raw = rawRecords[0];
  assert.equal(raw.id, sessionRecord.sessionId);
  assert.ok(raw.iv instanceof Uint8Array && raw.iv.length === 12);
  assert.ok(raw.ciphertext instanceof Uint8Array && raw.ciphertext.length > 0);
  const rawText = Buffer.from(raw.ciphertext).toString('utf8');
  assert.equal(rawText.includes('905592'), false);
  assert.equal(rawText.includes('samples.lotus.net'), false);
  assert.equal(rawText.includes(sessionRecord.dappPub), false);

  // Round-trip decryption succeeds.
  const loaded = await store.getSession(sessionRecord.sessionId);
  assert.equal(loaded.sasCode, '905592');
  assert.equal(loaded.dappPub, sessionRecord.dappPub);
  assert.equal((await store.listSessions()).length, 1);

  // Expiry prunes automatically.
  fakeNow += 61_000;
  assert.equal(await store.getSession(sessionRecord.sessionId), null);
  assert.equal(backend._inspectRawRecords().length, 0);

  await store.close();
});
