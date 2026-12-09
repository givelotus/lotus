import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listContacts } from '../src/contacts.js';
import { loadCustomerProfile } from '../src/customer-profile.js';
import {
  createPasswordRecipe,
  encryptRecipeVault,
  loadPasswordRecipes,
} from '../src/password-vault.js';
import { backAriaLabelForScreen, backTargetForScreen, isMoreTabScreen } from '../src/wallet-nav.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');
const baseUrl = pathToFileURL(resolve(APP_DIR, 'package.json')).href;
const syncPairingEntry = pathToFileURL(
  resolve(APP_DIR, '../../sdk/typescript/sync-pairing/src/index.ts'),
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@lotus/sync-pairing') {
      return { url: syncPairingEntry, shortCircuit: true };
    }
    if (
      specifier.startsWith('@noble/') &&
      context.parentURL?.includes('/sdk/typescript/sync-pairing/')
    ) {
      return nextResolve(specifier, { ...context, parentURL: baseUrl });
    }
    return nextResolve(specifier, context);
  },
});

const {
  applyVasePairingBundleData,
  DEFAULT_BOUNCER_BASE_URL,
  encodePairingQrUri,
  encodeUniversalPairUrl,
  getStoredBouncerBaseUrl,
  handleWebPairingNavigationMessage,
  parseVasePairingScan,
  receiveVaseDeviceBundle,
  requestWebPairingNavigation,
  sendVaseDeviceBundle,
  setStoredBouncerBaseUrl,
  startVasePairingSenderSession,
  VASE_EXTENSION_PAIR_CHANNEL,
  VASE_PAIRING_SCHEME,
} = await import('../src/device-pairing.js');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

/**
 * In-memory mock implementing the blind pairing bouncer contract
 * (`POST/GET/DELETE /api/v1/pair/:sessionId`).
 */
function createMockBouncerFetch() {
  const sessions = new Map();
  const wireLog = [];

  const mockFetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const match = /^\/api\/v1\/pair\/([0-9a-f]{32})$/.exec(url.pathname);
    if (!match) return new Response(null, { status: 404 });
    const sid = match[1];

    if (method === 'POST') {
      const bodyText = String(init.body ?? '{}');
      wireLog.push(bodyText);
      const body = JSON.parse(bodyText);
      let session = sessions.get(sid);
      if (!session) {
        session = { nextSeq: 1, messages: [] };
        sessions.set(sid, session);
      }
      const seq = session.nextSeq++;
      session.messages.push({
        seq,
        role: body.role,
        kind: body.kind,
        envelope: body.envelope,
      });
      return new Response(JSON.stringify({ ok: true, seq }), { status: 202 });
    }

    if (method === 'GET') {
      const session = sessions.get(sid);
      if (!session) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      const after = Number(url.searchParams.get('after') ?? '0');
      const messages = session.messages.filter((m) => m.seq > after);
      return new Response(JSON.stringify({ messages }), { status: 200 });
    }

    if (method === 'DELETE') {
      sessions.delete(sid);
      return new Response(null, { status: 204 });
    }

    return new Response(null, { status: 405 });
  };

  return { mockFetch, sessions, wireLog };
}

test('bouncer URL defaults to wallet.lotus.net, persists sanitized unified server origins, and rejects unsafe schemes', () => {
  const storage = createMemoryStorage();
  assert.equal(getStoredBouncerBaseUrl(storage), DEFAULT_BOUNCER_BASE_URL);

  assert.equal(
    setStoredBouncerBaseUrl('https://pair.example.org///', storage),
    'https://pair.example.org',
  );
  assert.equal(getStoredBouncerBaseUrl(storage), 'https://pair.example.org');

  assert.throws(() => setStoredBouncerBaseUrl('javascript:alert(1)', storage), /HTTPS server URL/);
  assert.throws(
    () => setStoredBouncerBaseUrl('https://user:pass@pair.example.org', storage),
    /HTTPS server URL/,
  );

  // Clearing restores default
  assert.equal(setStoredBouncerBaseUrl('', storage), DEFAULT_BOUNCER_BASE_URL);
  assert.equal(getStoredBouncerBaseUrl(storage), DEFAULT_BOUNCER_BASE_URL);
});

test('parseVasePairingScan accepts https://xpi.cash/p short links and vase-pair:v1 URIs while rejecting secrets-in-URL and cross-app schemes', () => {
  const sid = '0123456789abcdef0123456789abcdef';
  const shortUrl = encodeUniversalPairUrl({
    sessionId: sid,
    bouncerUrl: 'https://pair.example.org',
  });
  assert.equal(
    shortUrl,
    `https://xpi.cash/p?v=1&s=${sid}&b=https%3A%2F%2Fpair.example.org`,
  );
  assert.deepEqual(parseVasePairingScan(shortUrl), {
    sessionId: sid,
    pin: '',
    scheme: 'vase-pair:v1',
    relayBaseUrl: 'https://pair.example.org',
    isUniversalLink: true,
  });

  // Zero-secret invariant on universal links
  assert.throws(
    () => parseVasePairingScan(`https://xpi.cash/p?v=1&s=${sid}&p=482910`),
    /embeds a PIN in the URL/,
  );

  const vaseQr = encodePairingQrUri({
    scheme: VASE_PAIRING_SCHEME,
    sessionId: sid,
    pin: '482910',
    host: 's',
    relayBaseUrl: 'https://pair.example.org',
  });
  assert.deepEqual(parseVasePairingScan(vaseQr), {
    sessionId: sid,
    pin: '482910',
    scheme: 'vase-pair:v1',
    host: 's',
    relayBaseUrl: 'https://pair.example.org',
  });

  const otherAppQr = encodePairingQrUri({
    scheme: 'other-wallet-pair:v1',
    sessionId: sid,
    pin: '482910',
    host: 's',
  });
  assert.throws(
    () => parseVasePairingScan(otherAppQr),
    /belongs to another app \(other-wallet-pair:v1\)/,
  );
});

test('full Vase encrypted device pairing transfers seed, contacts, and Shipping & Contact over /api/v1/pair/:sessionId', async () => {
  const { mockFetch, sessions, wireLog } = createMockBouncerFetch();
  const checkpoint = 'a'.repeat(64);
  const seed = new Uint8Array(32).map((_, i) => (i + 7) & 0xff);
  const contacts = { xpi1qalicecontact: 'Alice', xpi1qbobcontact: 'Bob' };
  const shippingProfile = {
    name: 'Alice Lotus',
    email: 'alice@lotus.net',
    shippingAddress: {
      line1: '123 Lotus Way',
      city: 'Austin',
      postalCode: '78701',
      country: 'US',
    },
  };

  const passwordRecipesVault = await encryptRecipeVault(seed, [
    createPasswordRecipe({ origin: 'github.com', username: 'alice@lotus.net' }),
  ]);

  const session = await startVasePairingSenderSession({
    bouncerBaseUrl: 'https://wallet.lotus.net',
    fetchImpl: mockFetch,
  });
  assert.ok(session.qrUri.startsWith('vase-pair:v1?'));
  assert.equal(session.universalPairUrl, `https://xpi.cash/p?v=1&s=${session.sessionId}`);

  const [sendRes, recvRes] = await Promise.all([
    sendVaseDeviceBundle({
      client: session.client,
      sessionId: session.sessionId,
      pin: session.pin,
      seed,
      checkpoint,
      contacts,
      shippingProfile,
      passwordRecipesVault,
      pollIntervalMs: 5,
    }),
    receiveVaseDeviceBundle({
      bouncerBaseUrl: 'https://wallet.lotus.net',
      sessionId: session.sessionId,
      pin: session.pin,
      expectedCheckpoint: checkpoint,
      fetchImpl: mockFetch,
      pollIntervalMs: 5,
    }),
  ]);

  assert.deepEqual(sendRes, { ok: true, phase: 'paired' });
  assert.equal(recvRes.ok, true);
  assert.deepEqual(recvRes.seed, seed);
  assert.deepEqual(recvRes.contacts, contacts);
  assert.equal(recvRes.shippingProfile.name, 'Alice Lotus');
  assert.equal(recvRes.shippingProfile.email, 'alice@lotus.net');
  // Session cleaned up on completion
  assert.equal(sessions.has(session.sessionId), false);

  // Wire traffic never leaks plaintext seed, contacts, or shipping details
  const wireText = wireLog.join('\n');
  assert.equal(wireText.includes('Alice Lotus'), false);
  assert.equal(wireText.includes('xpi1qalicecontact'), false);
  assert.equal(wireText.includes('0708090a'), false);

  // Applying bundle data saves contacts + encrypted shipping profile + encrypted password recipes
  const destStorage = createMemoryStorage();
  const applied = await applyVasePairingBundleData(
    checkpoint,
    recvRes.seed,
    recvRes,
    destStorage,
  );
  assert.deepEqual(applied, {
    contactsImported: 2,
    shippingImported: true,
    passwordRecipesImported: true,
  });
  assert.equal(listContacts(checkpoint, destStorage).length, 2);
  const loadedProfile = await loadCustomerProfile(recvRes.seed, checkpoint, destStorage);
  assert.equal(loadedProfile.name, 'Alice Lotus');
  assert.equal(loadedProfile.shippingAddress.city, 'Austin');
  const loadedRecipes = await loadPasswordRecipes(recvRes.seed, checkpoint, destStorage);
  assert.equal(loadedRecipes.length, 1);
  assert.equal(loadedRecipes[0].origin, 'github.com');
});

test('navigation-only extension pairing hint validates origin and top-frame', async () => {
  let sentMsg = null;
  const mockExtScope = {
    chrome: {
      runtime: {
        id: 'vase-ext-id',
        sendMessage: async (msg) => {
          sentMsg = msg;
          return { ok: true };
        },
      },
    },
  };
  assert.equal(await requestWebPairingNavigation(mockExtScope), true);
  assert.deepEqual(sentMsg, {
    channel: VASE_EXTENSION_PAIR_CHANNEL,
    type: 'open-web-pairing',
  });

  let opened = 0;
  const fakeWin = { location: { origin: 'https://wallet.lotus.net' } };
  fakeWin.top = fakeWin;

  // Rejects wrong origin
  assert.equal(
    handleWebPairingNavigationMessage(
      {
        source: fakeWin,
        origin: 'https://evil.example',
        data: {
          channel: VASE_EXTENSION_PAIR_CHANNEL,
          direction: 'to-pwa',
          type: 'open-pairing-ui',
        },
      },
      () => { opened += 1; },
      fakeWin,
    ),
    false,
  );
  assert.equal(opened, 0);

  // Accepts valid same-origin top-frame navigation hint
  assert.equal(
    handleWebPairingNavigationMessage(
      {
        source: fakeWin,
        origin: 'https://wallet.lotus.net',
        data: {
          channel: VASE_EXTENSION_PAIR_CHANNEL,
          direction: 'to-pwa',
          type: 'open-pairing-ui',
        },
      },
      () => { opened += 1; },
      fakeWin,
    ),
    true,
  );
  assert.equal(opened, 1);
});

test('wallet-nav routes more-pairing under More', () => {
  assert.equal(isMoreTabScreen('more-pairing'), true);
  assert.equal(backTargetForScreen('more-pairing'), 'more');
  assert.equal(backAriaLabelForScreen('more-pairing'), 'Back to More');
});

test('WalletPairing.vue renders Send Wallet | Receive Wallet toggle, overwrite warning, and zero per-screen bouncer URL input', () => {
  const vue = readFileSync(resolve(APP_DIR, 'src/WalletPairing.vue'), 'utf8');
  assert.match(vue, /Send Wallet/);
  assert.match(vue, /Receive Wallet/);
  assert.match(vue, /data-testid="pairing-overwrite-warning"/);
  assert.match(vue, /data-testid="pairing-overwrite-confirm"/);
  assert.match(vue, /session\.universalPairUrl/);
  assert.equal(/Pairing bouncer URL/i.test(vue), false);
});
