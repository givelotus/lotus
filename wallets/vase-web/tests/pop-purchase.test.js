// A paid request from the 402 to the reload, through the real background client
// (extension/pop/client.js) and the real wallet entry point (extension/background.js), with a fake
// extension API and a stand-in for the x402-lotus gateway's purchase route.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROTOCOL, SESSION_ALLOWANCE_STORAGE_KEY, VAULT_SESSION_STORAGE_KEY, createBackgroundController,
} from '../extension/background.js';
import { buildExtensionManifest } from '../extension/manifests.mjs';
import { popAvailable } from '../extension/pop/client.js';
import { deserializeRuntimePayload, serializeRuntimePayload } from '../extension/runtime-adapter.js';
import { claimMatches } from '../extension/pop/wire.js';
import {
  area, b64json, event, fakeExtension, lotusAccept, makeGrant, makeQuote, payTo, popOffer, popPurchase,
  purchaseAccept, purchaseQuote, settle, startPopClient,
} from './pop-fixture.js';
import canonicalRegistry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

const site = 'https://api.example.com';
const page = `${site}/fortune`;
const purchaseUrl = `${site}/x402/pop/purchase/p10`;
const txid = 'ab'.repeat(32);
const REGTEST_CAIP2 = canonicalRegistry.profiles[canonicalRegistry.signing_profiles.regtest].caip2;

const offer402 = (tabId, { url = page, type = 'main_frame', initiator, audience = site, error } = {}) => ({
  tabId, frameId: 0, type, method: 'GET', url, initiator, statusCode: 402, timeStamp: Date.now(),
  responseHeaders: [{
    name: 'PAYMENT-REQUIRED',
    value: b64json({
      x402Version: 2,
      accepts: [lotusAccept({ quote: makeQuote({ res: `GET ${new URL(url).pathname}` }) })],
      extensions: popOffer({ audience, purchaseUrl: `${audience}/x402/pop/purchase/p10`, error }),
    }),
  }],
});

/** The gateway's purchase route: a challenge without a payment, a grant for the expected payment. */
function purchaseRoute(t, { aud = site } = {}) {
  const seen = [];
  const quote = purchaseQuote({ res: 'POST /x402/pop/purchase/p10' });
  const challenge = { x402Version: 2, accepts: [purchaseAccept({ quote })], extensions: popPurchase({ aud }) };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init) => {
    const header = init.headers['PAYMENT-SIGNATURE'];
    seen.push({ url, method: init.method, redirect: init.redirect, credentials: init.credentials, payment: header ? JSON.parse(atob(header)) : null });
    if (!header) return new Response(JSON.stringify(challenge), { status: 402, headers: { 'payment-required': b64json(challenge) } });
    return new Response(JSON.stringify(makeGrant({ aud })), { status: 200 });
  };
  return { seen, commitment: challenge.accepts[0].extra.commitment };
}

test('a 402 with a token offer: one wallet payment, the grant stored, the tab reloaded once with the token', async (t) => {
  const route = purchaseRoute(t);
  const fake = fakeExtension({ local: area(), session: area(), tabs: [{ id: 1, url: page }] });
  const payments = [];
  await startPopClient(fake, { pay: async (payment) => { payments.push(payment); return { txid }; } });
  const { chrome, state } = fake;

  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 1, frameId: 0, url: page, timeStamp: Date.now() });
  chrome.webRequest.onHeadersReceived.fire(offer402(1));
  await settle();

  // The wallet was asked once, in the name of the site the tab shows, with the quote's commitment.
  assert.equal(payments.length, 1);
  const [payment] = payments;
  assert.equal(payment.origin, site);
  assert.equal(payment.network, 'regtest');
  assert.equal(payment.payTo, payTo);
  assert.equal(payment.amountAtoms, 15_000n);
  assert.equal(payment.commitment, route.commitment);
  assert.equal(payment.memo, 'Prepaid access to api.example.com: 10 requests, valid 60 minutes');
  assert.ok(payment.expiresAtMs > Date.now() && payment.expiresAtMs < Date.now() + 3600_000, 'the wallet must sign before the quote runs out');
  // What the PR's own approval offered as a default: this price each time, five purchases, one day.
  assert.equal(payment.allowance.maxPerTxAtoms, 15_000n);
  assert.equal(payment.allowance.maxTotalAtoms, 75_000n);
  assert.ok(Math.abs(payment.allowance.expiresAtMs - (Date.now() + 86_400_000)) < 5_000);

  // The purchase route saw the challenge request, then the payment with the claim hash only.
  assert.deepEqual(route.seen.map(call => [call.url, call.method, call.redirect, call.credentials]),
    [[purchaseUrl, 'POST', 'error', 'omit'], [purchaseUrl, 'POST', 'error', 'omit']]);
  const sent = route.seen[1].payment;
  assert.deepEqual(sent.payload, { quote: sent.accepted.extra.quote, txid, vout: 0 });
  assert.equal(sent.extensions.pop.info.claimSecret, undefined);
  assert.equal(sent.extensions.pop.info.productId, 'p10');

  const [purchase] = fake.chrome.storage.local.data['pop.purchases'];
  assert.equal(purchase.state, 'granted');
  assert.equal(purchase.claimHash, sent.extensions.pop.info.claimHash);
  assert.equal(purchase.claimSecret, undefined, 'the claim secret is dropped once the grant arrived');
  const [token] = fake.chrome.storage.local.data['pop.tokens'];
  assert.equal(token.site, site);
  assert.equal(token.aud, site);

  // The reload waits for the navigation that got the 402 to commit, and happens once.
  assert.deepEqual(state.reloads, []);
  chrome.webNavigation.onCommitted.fire({ tabId: 1, frameId: 0, url: page, transitionType: 'link', timeStamp: Date.now() });
  await settle();
  assert.deepEqual(state.reloads, [1]);
  const reloadRule = state.rules.find(rule => rule.condition.resourceTypes?.length === 1 && rule.condition.resourceTypes[0] === 'main_frame');
  assert.deepEqual(reloadRule.condition.tabIds, [1]);
  assert.equal(reloadRule.action.requestHeaders[0].value, token.token);

  // A second 402 with a live token buys nothing.
  chrome.webRequest.onHeadersReceived.fire(offer402(1, { url: `${site}/api/next`, type: 'xmlhttprequest', initiator: site }));
  await settle();
  assert.equal(payments.length, 1);
});

test('a declined payment leaves no purchase behind and is not asked again during that visit', async (t) => {
  purchaseRoute(t);
  const fake = fakeExtension({ local: area(), session: area(), tabs: [{ id: 1, url: page }] });
  let asked = 0;
  await startPopClient(fake, {
    pay: async () => { asked += 1; throw Object.assign(new Error('declined'), { code: 'user_rejected' }); },
  });
  const { chrome } = fake;
  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 1, frameId: 0, url: page, timeStamp: Date.now() });
  chrome.webRequest.onHeadersReceived.fire(offer402(1));
  await settle();
  chrome.webRequest.onHeadersReceived.fire(offer402(1));
  await settle();
  assert.equal(asked, 1);
  assert.deepEqual(chrome.storage.local.data['pop.purchases'], []);
  assert.equal(chrome.storage.local.data['pop.tokens'], undefined);

  // The next visit asks again.
  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 1, frameId: 0, url: page, timeStamp: Date.now() });
  await settle();
  chrome.webRequest.onHeadersReceived.fire(offer402(1));
  await settle();
  assert.equal(asked, 2);
});

test('an unknown wallet outcome keeps the purchase and its claim secret; another origin gets no allowance offer', async (t) => {
  const aud = 'https://pay.example.net';
  purchaseRoute(t, { aud });
  const fake = fakeExtension({ local: area(), session: area(), tabs: [{ id: 1, url: page }] });
  const payments = [];
  await startPopClient(fake, {
    pay: async (payment) => { payments.push(payment); throw Object.assign(new Error('The node did not answer.'), { code: 'invalid_request' }); },
  });
  const { chrome } = fake;
  // The page's own request to another origin, which answers with an offer for itself.
  chrome.webRequest.onHeadersReceived.fire(offer402(1, { url: `${aud}/api/fortune`, type: 'xmlhttprequest', initiator: site, audience: aud }));
  await settle();
  assert.equal(payments.length, 1);
  assert.equal(payments[0].origin, site, 'the approval names the site the tab shows');
  assert.equal(payments[0].allowance, null);
  const [purchase] = chrome.storage.local.data['pop.purchases'];
  assert.equal(purchase.state, 'unknown');
  assert.equal(purchase.error, 'The node did not answer.');
  assert.equal(claimMatches(purchase.claimSecret, purchase.claimHash), true);
});

// ---- the wallet entry point (background.js) ----

function backgroundHarness({ allowance } = {}) {
  let clock = 1_800_000_000_000;
  const sessionState = {
    [VAULT_SESSION_STORAGE_KEY]: { version: 1, seedHex: '11'.repeat(32), checkpoint: 'cc'.repeat(32), expiresAt: clock + 600_000 },
    ...(allowance ? { [SESSION_ALLOWANCE_STORAGE_KEY]: { [site]: allowance(clock) } } : {}),
  };
  const counts = { windows: 0, offscreen: 0 };
  const onConnect = event();
  const api = {
    runtime: { id: 'vase-test', getURL: path => `chrome-extension://vase-test/${path}`, onConnect },
    storage: {
      session: {
        get: async keys => Object.fromEntries([keys].flat().map(key => [key, sessionState[key]])),
        set: async values => Object.assign(sessionState, values),
        remove: async key => { delete sessionState[key]; },
      },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    alarms: { create: () => {}, onAlarm: event() },
    windows: {
      create: async () => { counts.windows += 1; return { id: 500, tabs: [{ id: 900 }] }; },
      update: async () => {}, remove: async () => {}, onRemoved: event(),
    },
    tabs: { onRemoved: event(), onReplaced: event(), onUpdated: event(), update: async () => {} },
    offscreen: {
      createDocument: async () => { counts.offscreen += 1; },
      hasDocument: async () => false,
      closeDocument: async () => {},
    },
  };
  const controller = createBackgroundController(api, { now: () => clock });
  return { api, controller, counts, onConnect, advance: ms => { clock += ms; }, now: () => clock };
}

const purchasePayment = now => ({
  origin: site, network: 'regtest', payTo, amountAtoms: 15_000n, commitment: 'cd'.repeat(32),
  memo: 'Prepaid access to api.example.com: 10 requests, valid 60 minutes', expiresAtMs: now + 60_000,
  allowance: { maxPerTxAtoms: 15_000n, maxTotalAtoms: 75_000n, expiresAtMs: now + 86_400_000, label: 'Prepaid access to api.example.com' },
});

test('the wallet entry point asks for approval with the allowance offer, as a page request would', async () => {
  const harness = backgroundHarness();
  assert.equal(popAvailable(harness.api), false, 'without the manifest permissions the client is never installed');
  const outcome = harness.controller.requestPayment(purchasePayment(harness.now())).then(result => ({ result }), error => ({ error }));
  await settle();
  const [pending] = harness.controller.getPendingRequests();
  assert.equal(pending.origin, site);
  const { request } = pending;
  assert.equal(request.protocol, PROTOCOL);
  assert.equal(request.method, 'wallet_fulfillIntent');
  assert.equal(request.caip2, REGTEST_CAIP2);
  assert.equal(request.broadcast, true);
  assert.deepEqual({ ...request.intent }, {
    kind: 'payment', recipient: payTo, amountAtoms: 15_000n, commitmentHex: 'cd'.repeat(32),
    memo: 'Prepaid access to api.example.com: 10 requests, valid 60 minutes', expiresAt: harness.now() + 60_000,
  });
  assert.deepEqual([...request.sessionAllowance.allowedKinds], ['payment']);
  assert.equal(request.sessionAllowance.maxPerTxAtoms, 15_000n);
  assert.equal(request.sessionAllowance.maxTotalAtoms, 75_000n);
  assert.equal(harness.counts.windows, 1, 'the approval window opens');
  assert.equal(harness.counts.offscreen, 0);

  // One request at a time, for pages and for the extension alike.
  await assert.rejects(harness.controller.requestPayment(purchasePayment(harness.now())), { code: 'busy', sent: false });

  // Nobody answers: the request runs out like any other.
  harness.advance(91_000);
  harness.controller.sweepExpired();
  assert.equal((await outcome).error.code, 'expired');
  assert.deepEqual(harness.controller.getPendingRequests(), []);
});

test('within an allowance the user gave the site, the wallet pays without a window', async () => {
  const harness = backgroundHarness({
    allowance: clock => ({
      origin: site, caip2: REGTEST_CAIP2, maxPerTxAtoms: '20000', maxTotalAtoms: '100000', spentTotalAtoms: '0', txCount: 0,
      allowedKinds: ['payment'], grantedAt: clock - 1000, expiresAt: clock + 3_600_000,
    }),
  });
  const outcome = harness.controller.requestPayment(purchasePayment(harness.now()));
  await settle();
  assert.equal(harness.counts.offscreen, 1);
  assert.equal(harness.counts.windows, 0);
  const [{ request }] = harness.controller.getPendingRequests();
  assert.equal(request.sessionAllowance, undefined, 'no new allowance is offered while one covers the payment');

  // The hidden wallet page takes the request and answers it.
  const sent = [];
  const listeners = [];
  harness.onConnect.fire({
    name: 'vase-silent',
    sender: { id: 'vase-test', url: 'chrome-extension://vase-test/index.html?extMode=silent' },
    onMessage: { addListener: fn => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    postMessage: message => sent.push(deserializeRuntimePayload(message)),
    disconnect: () => {},
  });
  await settle();
  assert.equal(sent[0].requests[0].id, request.id);
  for (const fn of listeners) fn(serializeRuntimePayload({ id: request.id, approved: true, result: { txid: 'ab'.repeat(32), broadcast: true } }));
  assert.equal((await outcome).txid, 'ab'.repeat(32));
});

test('a payment the wallet cannot be asked for is refused before anything is sent', async () => {
  const harness = backgroundHarness();
  const payment = purchasePayment(harness.now());
  await assert.rejects(harness.controller.requestPayment({ ...payment, network: 'somewhere' }), { code: 'invalid_request', sent: false });
  await assert.rejects(harness.controller.requestPayment({ ...payment, expiresAtMs: harness.now() - 1 }), { code: 'expired', sent: false });
  await assert.rejects(harness.controller.requestPayment({ ...payment, commitment: 'zz' }), { code: 'invalid_request', sent: false });
  // A mainnet address on a regtest offer never reaches the approval window.
  await assert.rejects(
    harness.controller.requestPayment({ ...payment, payTo: 'xpi1qtfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfdqexample' }),
    { code: 'invalid_request', sent: false },
  );
  assert.deepEqual(harness.controller.getPendingRequests(), []);
});

test('only the development Chrome package asks for what paid requests need', () => {
  const needed = ['declarativeNetRequestWithHostAccess', 'webRequest', 'webNavigation'];
  const has = manifest => needed.filter(permission => manifest.permissions.includes(permission));
  assert.deepEqual(has(buildExtensionManifest('chrome')), needed);
  assert.deepEqual(has(buildExtensionManifest('chrome', { storeRelease: true })), []);
  assert.deepEqual(has(buildExtensionManifest('chrome', { localOrigin: 'http://127.0.0.1:4181' })), []);
  assert.deepEqual(has(buildExtensionManifest('firefox')), []);
  assert.deepEqual(has(buildExtensionManifest('safari')), []);
});
