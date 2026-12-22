import assert from 'node:assert/strict';
import { test } from 'node:test';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import {
  COARSE_LOCATION_CONSENT_COPY,
  COARSE_LOCATION_PROMPT_DELAY_MS,
  WEB_NOTIFICATION_PROMPT_COOLDOWN_MS,
  addCoarseLocationNoise,
  canRequestWebNotifications,
  computePaymentCodeTopicHash,
  computePushSubscribeProofDigest,
  dismissWebNotificationPrompt,
  getBrowserTimezoneOffsetMinutes,
  getCoarseLocationConsent,
  getOrCreatePushDeviceId,
  haversineMeters,
  isCoarseLocationEnabled,
  isFortunesEnabled,
  registerWebPushSubscription,
  setCoarseLocationConsent,
  setFortunesEnabled,
  shouldPromptCoarseLocation,
  shouldPromptWebNotifications,
  signPushSubscribeProof,
  unregisterWebPushSubscription,
  urlBase64ToUint8Array,
  verifyPushSubscribeProof,
} from '../src/push-client.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('computePaymentCodeTopicHash normalizes compressed and x-only pubkeys identically', () => {
  const sk = new Uint8Array(32).fill(7);
  const xOnly = bytesToHex(schnorr.getPublicKey(sk));
  const compressed = `02${xOnly}`;

  const hashFromXOnly = computePaymentCodeTopicHash(xOnly);
  const hashFromCompressed = computePaymentCodeTopicHash(compressed);
  assert.match(hashFromXOnly, /^[0-9a-f]{64}$/);
  assert.equal(hashFromXOnly, hashFromCompressed);
});

test('BIP-340 Schnorr PoP signs and verifies push subscription proofs', () => {
  const sk = new Uint8Array(32).map((_, i) => i + 1);
  const xOnly = bytesToHex(schnorr.getPublicKey(sk));
  const deviceId = 'vase-0123456789abcdef0123456789abcdef';
  const nonce = 'ab'.repeat(32);

  const proof = signPushSubscribeProof({
    secretKey: sk,
    pubkeyXOnly: xOnly,
    deviceId,
    nonce,
  });

  assert.equal(proof.pubkeyXOnly, xOnly);
  assert.equal(proof.nonce, nonce);
  assert.match(proof.signature, /^[0-9a-f]{128}$/);
  assert.equal(proof.topicHash, computePaymentCodeTopicHash(xOnly));
  assert.equal(verifyPushSubscribeProof({ proof, deviceId }), true);

  // Tampered deviceId or nonce fails verification
  assert.equal(verifyPushSubscribeProof({ proof, deviceId: 'vase-hijacked' }), false);
  assert.equal(
    verifyPushSubscribeProof({ proof: { ...proof, nonce: 'cd'.repeat(32) }, deviceId }),
    false,
  );
  // Digest is 32 bytes
  assert.equal(computePushSubscribeProofDigest(deviceId, proof.topicHash, nonce).byteLength, 32);
});

test('registerWebPushSubscription performs VAPID PushManager subscribe + challenge + BIP-340 PoP over /api/v1/push/*', async () => {
  const sk = new Uint8Array(32).map((_, i) => (i + 11) & 0xff);
  const storage = createMemoryStorage();
  const calls = [];
  const expectedNonce = '99'.repeat(32);

  const mockFetch = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const parsedUrl = new URL(String(url));
    calls.push({ method, pathname: parsedUrl.pathname, body: init.body ? JSON.parse(init.body) : null });

    if (method === 'GET' && parsedUrl.pathname === '/api/v1/push/vapid-public-key') {
      return new Response(
        JSON.stringify({ vapidPublicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U', transports: ['vapid'] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'POST' && parsedUrl.pathname === '/api/v1/push/challenge') {
      return new Response(
        JSON.stringify({ nonce: expectedNonce, expiresAt: '2026-12-09T10:00:00Z' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'POST' && parsedUrl.pathname === '/api/v1/push/subscriptions') {
      const payload = JSON.parse(init.body);
      // Verify strict JSON schema & PoP validity
      assert.equal(payload.transport, 'vapid');
      assert.equal(payload.endpoint, 'https://push.example.org/sub/123');
      assert.equal(payload.p256dh, 'p256dh-key-b64');
      assert.equal(payload.authSecret, 'auth-secret-b64');
      assert.equal(verifyPushSubscribeProof({ proof: payload.proof, deviceId: payload.deviceId }), true);
      assert.deepEqual(payload.topics, [payload.proof.topicHash]);
      return new Response(
        JSON.stringify({ deviceId: payload.deviceId, topics: payload.topics.length, expiresAt: '2027-01-09T00:00:00Z' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'DELETE' && parsedUrl.pathname.startsWith('/api/v1/push/subscriptions/')) {
      return new Response(JSON.stringify({ deleted: 1 }), { status: 200 });
    }
    return new Response(null, { status: 404 });
  };

  let subscribeCalledWith = null;
  const mockRegistration = {
    pushManager: {
      getSubscription: async () => null,
      subscribe: async (opts) => {
        subscribeCalledWith = opts;
        return {
          toJSON: () => ({
            endpoint: 'https://push.example.org/sub/123',
            keys: { p256dh: 'p256dh-key-b64', auth: 'auth-secret-b64' },
          }),
        };
      },
    },
  };

  const res = await registerWebPushSubscription({
    serverOrigin: 'https://wallet.lotus.net',
    registration: mockRegistration,
    secretKey: sk,
    storage,
    fetchImpl: mockFetch,
  });

  assert.equal(subscribeCalledWith.userVisibleOnly, true);
  assert.ok(subscribeCalledWith.applicationServerKey instanceof Uint8Array);
  assert.equal(res.topics, 1);
  assert.equal(res.deviceId, getOrCreatePushDeviceId(storage));
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.pathname}`),
    [
      'GET /api/v1/push/vapid-public-key',
      'POST /api/v1/push/challenge',
      'POST /api/v1/push/subscriptions',
    ],
  );

  // Unregister cleanly
  const deleted = await unregisterWebPushSubscription({
    serverOrigin: 'https://wallet.lotus.net',
    deviceId: res.deviceId,
    topicHash: res.topicHash,
    fetchImpl: mockFetch,
  });
  assert.equal(deleted, 1);
});

test('Coarse Location is OFF by default, defers prompt for 3 days, uses exact copy, and adds 5-15 km noise', () => {
  assert.equal(
    COARSE_LOCATION_CONSENT_COPY,
    'Lotus Vase would like to send coarse location data for you to help protect your wallet from teleportation, and also to send out localized notifications.',
  );

  const storage = createMemoryStorage();
  assert.equal(getCoarseLocationConsent(storage), null);
  assert.equal(isCoarseLocationEnabled(storage), false);

  const day0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  // Day 0 records firstSeenAt and does not prompt
  assert.equal(shouldPromptCoarseLocation({ storage, now: day0 }), false);
  // Day 2 (< 3 days) still does not prompt
  assert.equal(
    shouldPromptCoarseLocation({ storage, now: day0 + COARSE_LOCATION_PROMPT_DELAY_MS - 1000 }),
    false,
  );
  // Day 3 (>= 3 days) prompts once
  assert.equal(
    shouldPromptCoarseLocation({ storage, now: day0 + COARSE_LOCATION_PROMPT_DELAY_MS }),
    true,
  );

  // Answering Deny persists false and never re-prompts
  setCoarseLocationConsent(false, storage);
  assert.equal(isCoarseLocationEnabled(storage), false);
  assert.equal(
    shouldPromptCoarseLocation({ storage, now: day0 + COARSE_LOCATION_PROMPT_DELAY_MS * 2 }),
    false,
  );

  // Enabling manually sets true
  setCoarseLocationConsent(true, storage);
  assert.equal(isCoarseLocationEnabled(storage), true);

  // Noise stays strictly within 5–15 km (5000–15000 m)
  const rawLat = 30.2672;
  const rawLon = -97.7431;
  for (let i = 0; i < 25; i += 1) {
    const noised = addCoarseLocationNoise({ lat: rawLat, lon: rawLon });
    const dist = haversineMeters(rawLat, rawLon, noised.lat, noised.lon);
    assert.ok(dist >= 4990 && dist <= 15010, `expected 5-15 km noise, got ${dist} m`);
  }

  // urlBase64ToUint8Array helper decodes base64url cleanly
  assert.deepEqual(urlBase64ToUint8Array('AQID'), new Uint8Array([1, 2, 3]));
});

test('web notifications prompt works outside installed PWA and respects 14-day cooldown', () => {
  const storage = createMemoryStorage();
  const mockEnv = {
    Notification: { permission: 'default', requestPermission: async () => 'granted' },
    navigator: { serviceWorker: {} },
    PushManager: function PushManager() {},
  };

  assert.equal(canRequestWebNotifications(mockEnv), true);
  assert.equal(isFortunesEnabled(storage), true);
  setFortunesEnabled(false, storage);
  assert.equal(isFortunesEnabled(storage), false);
  setFortunesEnabled(true, storage);
  assert.equal(isFortunesEnabled(storage), true);

  const day0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  assert.equal(shouldPromptWebNotifications(storage, day0, mockEnv), true);
  dismissWebNotificationPrompt(storage, day0);
  assert.equal(shouldPromptWebNotifications(storage, day0 + 1000, mockEnv), false);
  assert.equal(
    shouldPromptWebNotifications(storage, day0 + WEB_NOTIFICATION_PROMPT_COOLDOWN_MS, mockEnv),
    true,
  );

  const tz = getBrowserTimezoneOffsetMinutes();
  assert.ok(tz >= -720 && tz <= 840);
});

test('registerWebPushSubscription supports fortune-only VAPID registration without payment code keys', async () => {
  const storage = createMemoryStorage();
  let postedBody = null;
  const fakeFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v1/push/subscriptions' && init.method === 'POST') {
      postedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          deviceId: postedBody.deviceId,
          topics: 1,
          fortunesEnabled: postedBody.fortunesEnabled,
          expiresAt: '2027-01-14T00:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`unexpected fetch: ${init.method} ${url}`);
  };

  const res = await registerWebPushSubscription({
    serverOrigin: 'https://wallet.lotus.net',
    deviceId: 'web-browser-9999',
    endpoint: 'https://push.example.com/sub/xyz',
    p256dh: 'BOr7_fake_p256dh_key_123456',
    authSecret: 'fake_auth_secret_123456',
    fortunesEnabled: true,
    tzOffsetMinutes: -480,
    storage,
    fetchImpl: fakeFetch,
  });

  assert.equal(res.deviceId, 'web-browser-9999');
  assert.equal(res.fortunesEnabled, true);
  assert.equal(postedBody.fortunesEnabled, true);
  assert.equal(postedBody.tzOffsetMinutes, -480);
  assert.equal(postedBody.topics, undefined);
  assert.equal(postedBody.proof, undefined);
});
