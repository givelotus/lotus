import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listContacts, getContactNotes } from '../src/contacts.js';
import { loadCustomerProfile } from '../src/customer-profile.js';
import { getAllPaymentAnnotations } from '../src/notes.js';
import { listPendingGifts } from '../src/pending-gifts-store.js';
import { getBlockedSenders } from '../src/payreq-inbox.js';
import {
  createPasswordRecipe,
  encryptRecipeVault,
  loadPasswordRecipes,
} from '../src/password-vault.js';
import { backAriaLabelForScreen, backTargetForScreen, isMoreTabScreen } from '../src/wallet-nav.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');

const {
  applyVasePairingBundleData,
  BouncerPairingClient,
  buildVasePairingBundle,
  buildVaseStateBundleBytes,
  DEFAULT_BOUNCER_BASE_URL,
  encodePairingQrUri,
  encodeUniversalPairUrl,
  generatePairingSessionId,
  getStoredBouncerBaseUrl,
  getStoredWalletName,
  handleWebPairingNavigationMessage,
  isWalletStateBundleFramed,
  normalizeWalletName,
  parseVasePairingBundle,
  parseVasePairingScan,
  parseVaseStateBundleBytes,
  receiveVaseDeviceBundle,
  requestWebPairingNavigation,
  sendVaseDeviceBundle,
  setStoredBouncerBaseUrl,
  setStoredWalletName,
  startVasePairingSenderSession,
  VASE_EXTENSION_PAIR_CHANNEL,
  VASE_PAIRING_BUNDLE_FORMAT,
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
 * (`POST /api/v1/pair/sessions` and `POST/GET/DELETE /api/v1/pair/:sessionId`),
 * including 404 on GET for unregistered sessions (matching Go `pair_bouncer.go`).
 */
function createMockBouncerFetch() {
  const sessions = new Map();
  const wireLog = [];

  const mockFetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();

    if (url.pathname === '/api/v1/pair/sessions' && method === 'POST') {
      const sid = generatePairingSessionId();
      sessions.set(sid, { nextSeq: 1, messages: [] });
      return new Response(
        JSON.stringify({ session_id: sid, expires_in_secs: 120 }),
        { status: 201 },
      );
    }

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
        return new Response(
          JSON.stringify({ error: 'pairing session not found or expired' }),
          { status: 404 },
        );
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
    txNotesImported: 0,
    pendingGiftsImported: 0,
    blockedSendersImported: 0,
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

test('pairing encodes VSB\\x01 protobuf with full state and falls back cleanly to legacy JSON', async () => {
  const checkpoint = 'b'.repeat(64);
  const seed = new Uint8Array(32).map((_, i) => (i + 19) & 0xff);
  const txid = '1'.repeat(64);
  const giftTxid = '2'.repeat(64);
  const framed = buildVasePairingBundle({
    seed,
    checkpoint,
    contactRecords: [
      {
        id: 'xpi1qalice',
        name: 'Alice',
        paymentCode: 'PM8TJTLJbPRGxSbc8EJi42Wrr6QbNSaSSvj5Y3E4pbCYiTHUskHg13935Ubb7q8tx9GVbh2UuRnBc3WSyJHhUrw8KhprKnn9eDznYGieTzFcwQRya4GA',
        addresses: ['xpi1qalice'],
        notes: 'Coffee buddy',
        updatedAtUnixMs: 2000,
      },
    ],
    txNotes: [
      {
        txid,
        note: 'Lunch split',
        tags: ['Expense'],
        updatedAtUnixMs: 2000,
      },
    ],
    pendingGifts: [
      {
        claimId: `${giftTxid}:0`,
        txid: giftTxid,
        vout: 0,
        amountAtoms: 5000000n,
        refundHeight: 123456,
        note: 'Happy bday',
        createdAtUnixMs: 2000,
      },
    ],
    blockedSenders: ['txpi1spammer000000000000000000000000000000000000000000000000'],
    preferences: { activeNetwork: checkpoint, displayUnit: 'XPI', customServerUrl: '' },
    exportedAtMs: 2000,
  });

  assert.equal(isWalletStateBundleFramed(framed), true);
  assert.deepEqual([...framed.subarray(0, 4)], [0x56, 0x53, 0x42, 0x01]);

  const parsedProto = parseVasePairingBundle(framed, checkpoint);
  assert.deepEqual(parsedProto.seed, seed);
  assert.equal(parsedProto.contactRecords[0].notes, 'Coffee buddy');
  assert.equal(parsedProto.txNotes[0].note, 'Lunch split');
  assert.equal(parsedProto.pendingGifts[0].amountAtoms, 5000000n);
  assert.deepEqual(parsedProto.blockedSenders, [
    'txpi1spammer000000000000000000000000000000000000000000000000',
  ]);

  // Legacy JSON fallback (both Uint8Array starting with '{' and plain object)
  const legacyObj = {
    format: VASE_PAIRING_BUNDLE_FORMAT,
    version: 1,
    exportedAtMs: 1500,
    checkpoint,
    seedHex: Buffer.from(seed).toString('hex'),
    contacts: { xpi1qlegacy: 'Legacy Contact' },
  };
  const legacyBytes = new TextEncoder().encode(JSON.stringify(legacyObj));
  assert.equal(legacyBytes[0], 0x7b);
  const parsedFromBytes = parseVasePairingBundle(legacyBytes, checkpoint);
  assert.deepEqual(parsedFromBytes.seed, seed);
  assert.deepEqual(parsedFromBytes.contacts, { xpi1qlegacy: 'Legacy Contact' });

  const parsedFromObj = parseVasePairingBundle(legacyObj, checkpoint);
  assert.deepEqual(parsedFromObj.seed, seed);
  assert.deepEqual(parsedFromObj.contacts, { xpi1qlegacy: 'Legacy Contact' });

  // Merge by ID + updated_at_unix_ms never clobbers newer entries unless replaceWallet: true
  const destStorage = createMemoryStorage();
  const firstApply = await applyVasePairingBundleData(checkpoint, seed, parsedProto, destStorage);
  assert.equal(firstApply.contactsImported, 1);
  assert.equal(firstApply.txNotesImported, 1);
  assert.equal(firstApply.pendingGiftsImported, 1);
  assert.equal(firstApply.blockedSendersImported, 1);
  assert.equal(getContactNotes(checkpoint, 'xpi1qalice', destStorage), 'Coffee buddy');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].note, 'Lunch split');
  assert.equal(listPendingGifts(checkpoint, destStorage).length, 1);
  assert.equal(getBlockedSenders(checkpoint, destStorage).length, 1);

  // Older incoming update (updatedAtUnixMs = 1000 < 2000) MUST NOT overwrite newer local entry
  await applyVasePairingBundleData(
    checkpoint,
    seed,
    {
      contactRecords: [
        {
          id: 'xpi1qalice',
          name: 'Stale Alice',
          addresses: ['xpi1qalice'],
          notes: 'Stale note',
          updatedAtUnixMs: 1000,
        },
      ],
      txNotes: [{ txid, note: 'Stale lunch', tags: ['Gift'], updatedAtUnixMs: 1000 }],
    },
    destStorage,
  );
  assert.equal(listContacts(checkpoint, destStorage)[0].label, 'Alice');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].note, 'Lunch split');

  // Newer incoming update (updatedAtUnixMs = 3000 > 2000) DOES update
  await applyVasePairingBundleData(
    checkpoint,
    seed,
    {
      contactRecords: [
        {
          id: 'xpi1qalice',
          name: 'Alice Updated',
          addresses: ['xpi1qalice'],
          notes: 'Updated note',
          updatedAtUnixMs: 3000,
        },
      ],
      txNotes: [{ txid, note: 'Updated lunch', tags: ['Business'], updatedAtUnixMs: 3000 }],
    },
    destStorage,
  );
  assert.equal(listContacts(checkpoint, destStorage)[0].label, 'Alice Updated');
  assert.equal(getContactNotes(checkpoint, 'xpi1qalice', destStorage), 'Updated note');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].note, 'Updated lunch');
});

test('wrong 6-digit PIN fails cleanly without mutating local wallet', async () => {
  const { mockFetch } = createMockBouncerFetch();
  const checkpoint = 'c'.repeat(64);
  const seed = new Uint8Array(32).map((_, i) => (i + 31) & 0xff);
  const txid = '3'.repeat(64);

  // Pre-populate destination wallet storage so we can prove zero mutation on failed PIN.
  const destStorage = createMemoryStorage();
  await applyVasePairingBundleData(
    checkpoint,
    seed,
    {
      contactRecords: [
        { id: 'xpi1qexisting', name: 'Existing Contact', addresses: ['xpi1qexisting'], notes: 'Keep me', updatedAtUnixMs: 4000 },
      ],
      txNotes: [{ txid, note: 'Keep tx note', tags: ['Income'], updatedAtUnixMs: 4000 }],
    },
    destStorage,
  );
  const beforeContacts = listContacts(checkpoint, destStorage);
  const beforeNote = getAllPaymentAnnotations(checkpoint, destStorage)[txid];

  const session = await startVasePairingSenderSession({
    bouncerBaseUrl: 'https://wallet.lotus.net',
    fetchImpl: mockFetch,
  });
  const wrongPin = `${(Number(session.pin) + 1) % 1000000}`.padStart(6, '0');
  const senderAbort = new AbortController();

  const senderPromise = sendVaseDeviceBundle({
    client: session.client,
    sessionId: session.sessionId,
    pin: session.pin,
    seed,
    checkpoint,
    contacts: { xpi1qattacker: 'Should Not Import' },
    pollIntervalMs: 5,
    signal: senderAbort.signal,
  });

  const recvRes = await receiveVaseDeviceBundle({
    bouncerBaseUrl: 'https://wallet.lotus.net',
    sessionId: session.sessionId,
    pin: wrongPin,
    expectedCheckpoint: checkpoint,
    fetchImpl: mockFetch,
    pollIntervalMs: 5,
    timeoutMs: 2000,
  });
  senderAbort.abort();
  await senderPromise;

  assert.equal(recvRes.ok, false);
  assert.equal('seed' in recvRes, false);
  assert.deepEqual(listContacts(checkpoint, destStorage), beforeContacts);
  assert.deepEqual(getAllPaymentAnnotations(checkpoint, destStorage)[txid], beforeNote);
});

test('tampered CPace confirm-reply ciphertext is rejected cleanly without mutating local wallet', async () => {
  const { mockFetch: baseFetch } = createMockBouncerFetch();
  let tamperedCount = 0;

  const tamperingFetch = async (input, init = {}) => {
    if ((init.method ?? 'GET').toUpperCase() === 'POST' && init.body) {
      const parsed = JSON.parse(String(init.body));
      if (parsed.kind === 'confirm-reply' && parsed.envelope && typeof parsed.envelope === 'object') {
        // Flip a byte inside the base64/hex encrypted bundle payload carried by confirm-reply.
        for (const key of ['ciphertext', 'bundleCiphertext', 'payload', 'encryptedBundle']) {
          const val = parsed.envelope[key];
          if (typeof val === 'string' && val.length > 4) {
            const bytes = Buffer.from(val, 'base64');
            if (bytes.length > 0 && bytes.toString('base64') === val) {
              bytes[0] ^= 0xff;
              parsed.envelope[key] = bytes.toString('base64');
            } else {
              parsed.envelope[key] = (val[0] === 'a' ? 'b' : 'a') + val.slice(1);
            }
            tamperedCount += 1;
            break;
          }
        }
        return baseFetch(input, { ...init, body: JSON.stringify(parsed) });
      }
    }
    return baseFetch(input, init);
  };

  const checkpoint = 'd'.repeat(64);
  const seed = new Uint8Array(32).map((_, i) => (i + 55) & 0xff);
  const session = await startVasePairingSenderSession({
    bouncerBaseUrl: 'https://wallet.lotus.net',
    fetchImpl: tamperingFetch,
  });

  const [, recvRes] = await Promise.all([
    sendVaseDeviceBundle({
      client: session.client,
      sessionId: session.sessionId,
      pin: session.pin,
      seed,
      checkpoint,
      contacts: { xpi1qalice: 'Alice' },
      pollIntervalMs: 5,
      timeoutMs: 2000,
    }),
    receiveVaseDeviceBundle({
      bouncerBaseUrl: 'https://wallet.lotus.net',
      sessionId: session.sessionId,
      pin: session.pin,
      expectedCheckpoint: checkpoint,
      fetchImpl: tamperingFetch,
      pollIntervalMs: 5,
      timeoutMs: 2000,
    }),
  ]);

  assert.equal(tamperedCount, 1, 'expected to intercept and tamper confirm-reply ciphertext');
  assert.equal(recvRes.ok, false);
  assert.equal('seed' in recvRes, false);
});

test('merge conflict regression: older paired bundle preserves newer local notes, while replaceWallet: true replaces cleanly', async () => {
  const checkpoint = 'e'.repeat(64);
  const seed = new Uint8Array(32).fill(0x33);
  const txid = '4'.repeat(64);
  const destStorage = createMemoryStorage();

  // Local device has newer contact note and newer tx note (updatedAtUnixMs = 5000).
  await applyVasePairingBundleData(
    checkpoint,
    seed,
    {
      contactRecords: [
        {
          id: 'xpi1qalice',
          name: 'Alice Local Newer',
          addresses: ['xpi1qalice'],
          notes: 'Newer local contact note',
          updatedAtUnixMs: 5000,
        },
      ],
      txNotes: [
        {
          txid,
          note: 'Newer local tx note',
          tags: ['Income'],
          updatedAtUnixMs: 5000,
        },
      ],
    },
    destStorage,
  );

  // Build an older VSB\x01 paired bundle (updatedAtUnixMs = 2000).
  const olderFramed = buildVasePairingBundle({
    seed,
    checkpoint,
    contactRecords: [
      {
        id: 'xpi1qalice',
        name: 'Alice Older Remote',
        addresses: ['xpi1qalice'],
        notes: 'Older remote contact note',
        updatedAtUnixMs: 2000,
      },
    ],
    txNotes: [
      {
        txid,
        note: 'Older remote tx note',
        tags: ['Expense'],
        updatedAtUnixMs: 2000,
      },
    ],
    exportedAtMs: 2000,
  });
  const olderParsed = parseVasePairingBundle(olderFramed, checkpoint);

  // Default merge (replaceWallet: false) MUST NOT clobber newer local contact note or tx note.
  const mergedResult = await applyVasePairingBundleData(checkpoint, seed, olderParsed, destStorage);
  assert.equal(mergedResult.contactsImported, 0);
  assert.equal(mergedResult.txNotesImported, 0);
  assert.equal(listContacts(checkpoint, destStorage)[0].label, 'Alice Local Newer');
  assert.equal(getContactNotes(checkpoint, 'xpi1qalice', destStorage), 'Newer local contact note');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].note, 'Newer local tx note');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].tag, 'Income');

  // Explicit replaceWallet: true MUST replace cleanly even with older timestamp.
  const replacedResult = await applyVasePairingBundleData(
    checkpoint,
    seed,
    { ...olderParsed, replaceWallet: true },
    destStorage,
  );
  assert.equal(replacedResult.contactsImported, 1);
  assert.equal(replacedResult.txNotesImported, 1);
  assert.equal(listContacts(checkpoint, destStorage)[0].label, 'Alice Older Remote');
  assert.equal(getContactNotes(checkpoint, 'xpi1qalice', destStorage), 'Older remote contact note');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].note, 'Older remote tx note');
  assert.equal(getAllPaymentAnnotations(checkpoint, destStorage)[txid].tag, 'Expense');
});

test('legacy JSON ({...}) and VSB\\x01 protobuf pairing payloads decode cleanly side-by-side and reject invalid magic', () => {
  const checkpoint = 'f'.repeat(64);
  const seed = new Uint8Array(32).map((_, i) => (i * 3 + 1) & 0xff);

  const protoFramed = buildVasePairingBundle({
    seed,
    checkpoint,
    contacts: { xpi1qproto: 'Proto Alice' },
    exportedAtMs: 9000,
  });
  const legacyJsonBytes = new TextEncoder().encode(
    JSON.stringify({
      format: VASE_PAIRING_BUNDLE_FORMAT,
      version: 1,
      exportedAtMs: 8000,
      checkpoint,
      seedHex: Buffer.from(seed).toString('hex'),
      contacts: { xpi1qjson: 'Legacy JSON Bob' },
    }),
  );

  assert.equal(isWalletStateBundleFramed(protoFramed), true);
  assert.equal(isWalletStateBundleFramed(legacyJsonBytes), false);

  const parsedProto = parseVasePairingBundle(protoFramed, checkpoint);
  const parsedLegacy = parseVasePairingBundle(legacyJsonBytes, checkpoint);
  assert.deepEqual(parsedProto.seed, seed);
  assert.deepEqual(parsedLegacy.seed, seed);
  assert.deepEqual(parsedProto.contacts, { xpi1qproto: 'Proto Alice' });
  assert.deepEqual(parsedLegacy.contacts, { xpi1qjson: 'Legacy JSON Bob' });

  // Corrupted magic bytes (neither VSB\x01 nor '{') fail closed.
  assert.throws(
    () => parseVasePairingBundle(new Uint8Array([0x56, 0x53, 0x42, 0x02, 0x00]), checkpoint),
    /Unsupported Vase pairing bundle format/,
  );
});

test('BouncerPairingClient.createSession registers session via POST /api/v1/pair/sessions and fails closed on errors', async () => {
  const { mockFetch, sessions } = createMockBouncerFetch();
  const client = new BouncerPairingClient('https://wallet.lotus.net', mockFetch);

  const created = await client.createSession();
  assert.match(created.sessionId, /^[0-9a-f]{32}$/);
  assert.equal(created.expiresInSecs, 120);
  assert.equal(sessions.has(created.sessionId), true);

  // Immediately polling the registered session returns 200 (never 404/expired).
  const polled = await client.pollMessages(created.sessionId, 'sender', 0);
  assert.equal(polled.status, 200);
  assert.deepEqual(polled.messages, []);

  // Non-2xx response throws.
  const failingClient = new BouncerPairingClient(
    'https://wallet.lotus.net',
    async () => new Response(JSON.stringify({ error: 'busy' }), { status: 429 }),
  );
  await assert.rejects(() => failingClient.createSession(), /Failed to create pairing session \(429\)/);

  // Malformed session_id throws.
  const malformedClient = new BouncerPairingClient(
    'https://wallet.lotus.net',
    async () => new Response(JSON.stringify({ session_id: 'not-hex' }), { status: 201 }),
  );
  await assert.rejects(() => malformedClient.createSession(), /malformed session id/i);
});

test('WalletStateBundle round-trips encrypted walletName extension field and local storage helpers', async () => {
  const storage = createMemoryStorage();
  const checkpoint = 'a'.repeat(64);
  const seed = new Uint8Array(32).fill(9);

  assert.equal(normalizeWalletName('  Mining   Rig\n#1  '), 'Mining Rig #1');
  assert.equal(getStoredWalletName(checkpoint, storage), '');
  assert.equal(setStoredWalletName(checkpoint, '  Main   Wallet  ', storage), 'Main Wallet');
  assert.equal(getStoredWalletName(checkpoint, storage), 'Main Wallet');

  const stateBytes = buildVaseStateBundleBytes({
    checkpoint,
    walletName: 'Mining Rig',
    contacts: { xpi1qalice: 'Alice' },
  });
  const parsed = parseVaseStateBundleBytes(stateBytes, checkpoint);
  assert.equal(parsed.walletName, 'Mining Rig');
  assert.deepEqual(parsed.contacts, { xpi1qalice: 'Alice' });

  const applied = await applyVasePairingBundleData(checkpoint, seed, parsed, storage);
  assert.equal(applied.walletName, 'Mining Rig');
  assert.equal(getStoredWalletName(checkpoint, storage), 'Mining Rig');

  // Switching to an unnamed wallet with replaceWallet: true clears the old name.
  const unnamedBytes = buildVaseStateBundleBytes({ checkpoint });
  const parsedUnnamed = parseVaseStateBundleBytes(unnamedBytes, checkpoint);
  assert.equal(parsedUnnamed.walletName, '');
  await applyVasePairingBundleData(checkpoint, seed, { ...parsedUnnamed, replaceWallet: true }, storage);
  assert.equal(getStoredWalletName(checkpoint, storage), '');
});

test('A3a: the copy of the wallet always has a claimed swap whose own lock nobody took', () => {
  const checkpoint = 'ab'.repeat(32);
  const txNotes = Array.from({ length: 1_000 }, (_, i) => ({ txid: i.toString(16).padStart(64, '0'), note: 'n'.repeat(240), tags: ['shop'], updatedAtUnixMs: i + 1 }));
  const swap = {
    v: 2, role: 'initiator', swapId: 'swap_1', hashLockHex: '11'.repeat(32),
    ownChain: 'bitcoin', theirChain: 'lotus', createdAtMs: 1, lockTxid: 'cd'.repeat(32), claimDeepAtMs: 5,
  };
  const copy = parseVaseStateBundleBytes(buildVaseStateBundleBytes({ checkpoint, pendingSwaps: [swap], txNotes }), checkpoint);
  assert.deepEqual(copy.pendingSwaps, [swap], 'A3a copy: another device of the user does not know the lock, and cannot take the coins back');
});

test('A3b: the copy of the wallet always has an open swap with two locks of the other side, and drops pre-update records', () => {
  const checkpoint = 'ab'.repeat(32);
  const txNotes = Array.from({ length: 1_000 }, (_, i) => ({ txid: i.toString(16).padStart(64, '0'), note: 'n'.repeat(240), tags: ['shop'], updatedAtUnixMs: i + 1 }));
  const lock = (txid) => ({ chain: 'bitcoin', hashLockHex: '22'.repeat(32), txid: txid.repeat(32), vout: 0, amountAtoms: '200000' });
  const swap = {
    v: 2, role: 'initiator', swapId: 'swap_1', hashLockHex: '22'.repeat(32),
    ownChain: 'lotus', theirChain: 'bitcoin', createdAtMs: 1, lockTxid: 'cd'.repeat(32),
    theirLocks: [lock('01'), lock('02')],
  };
  const copyOf = (record) => parseVaseStateBundleBytes(buildVaseStateBundleBytes({ checkpoint, pendingSwaps: [record], txNotes }), checkpoint).pendingSwaps;
  assert.deepEqual(copyOf(swap), [swap], 'A3b copy: another device of the user does not know the lock, and cannot claim it');
  const paid = { ...swap, theirLocks: [lock('01')], claimDeepAtMs: 5 };
  assert.deepEqual(copyOf(paid), [paid], 'A3a copy: nobody took the own lock yet, and another device cannot take it back');
  assert.deepEqual(copyOf({ ...swap, settledAtMs: 10 }), [], 'a finished swap does not take the place of a note');
  const preUpdate = { swapId: 'old_swap', foreignChain: 'bitcoin', state: 'responder_locked', createdAtMs: 1, lockTxid: 'cd'.repeat(32) };
  assert.deepEqual(copyOf(preUpdate), [], 'pre-update swaps from older Vase are not synced to another device');
});

test('the copy of the wallet always has the swaps with locked money, and then the newest notes', () => {
  const checkpoint = 'ab'.repeat(32);
  const coins = (n) => Array.from({ length: n }, (_, i) => ({ txid: i.toString(16).padStart(64, '0'), vout: 0, valueAtoms: '5000' }));
  const swap = (i, n, extra = {}) => ({
    v: 2, role: 'initiator', swapId: `swap_${i}`, hashLockHex: (i + 1).toString(16).padStart(64, '0'),
    ownChain: 'bitcoin', theirChain: 'lotus', createdAtMs: i, lockTxid: 'cd'.repeat(32), lockInputs: coins(n), ...extra,
  });
  const note = (i) => ({ txid: i.toString(16).padStart(64, '0'), note: 'n'.repeat(240), tags: ['shop'], updatedAtUnixMs: i + 1 });
  const copyOf = (pendingSwaps, notes) => parseVaseStateBundleBytes(
    buildVaseStateBundleBytes({ checkpoint, pendingSwaps, txNotes: Array.from({ length: notes }, (_, i) => note(i)) }), checkpoint);
  const ids = (copy) => copy.pendingSwaps.map((row) => row.swapId).sort();

  for (const notes of [700, 760, 786, 800, 1_000]) {
    const copy = copyOf([swap(1, 1), swap(2, 300)], notes);
    assert.deepEqual(ids(copy), ['swap_1', 'swap_2'], `${notes} notes: a swap with locked money is missing in the copy`);
    assert.equal(copy.pendingSwaps.find((row) => row.swapId === 'swap_2').lockInputs.length, 300);
    assert.ok(copy.txNotes.length > 600, `${copy.txNotes.length} notes are in the copy`);
    assert.ok(copy.txNotes.some((row) => row.txid === note(notes - 1).txid), 'the newest note is in the copy');
  }
  // The coins of the locks alone are too long: then the swaps go without them.
  const many = copyOf(Array.from({ length: 20 }, (_, i) => swap(i, 256)), 100);
  assert.equal(many.pendingSwaps.length, 20, 'every swap with locked money is in the copy');
  assert.equal(many.txNotes.length, 100);
  // A long finished swap never takes the place of a shorter one.
  const done = copyOf([swap(3, 4_000, { settledAtMs: 5 }), swap(1, 1, { settledAtMs: 5 })], 0);
  assert.deepEqual(ids(done), ['swap_1']);
});
