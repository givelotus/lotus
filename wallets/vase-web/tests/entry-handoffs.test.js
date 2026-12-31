import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAuthUniversalLink,
  parseAuthFragmentResponse,
} from '@givelotus/browser-connect';
import { verifyAuthSignature } from '@givelotus/browser-connect/wallet';
import { paymentReturnOrigins } from '../src/payment-intent.js';
import {
  clearConsumedPaymentLocation,
  completeDirectAuthRequest,
  consumeAccountHashIntent,
  isOneTimeCheckoutRequest,
  parseAuthEntry,
  parsePairEntry,
  parseSendEntry,
  shouldInvalidateSendOnPageHide,
  signDirectAuthRequest,
} from '../src/entry-handoffs.js';

const PAYMENT_CODE =
  'txpi1z3l6c3cse4w3azkftkhacmuazxv2yd7dmwm597vc657lv20yyh6h745l53dkq0ag6ncc0rwkd944an2sqy20k0lag9gluptah7gd87ucexy8hr4h';
const TOKEN_43 = 'A'.repeat(43);
const PAIR_SESSION = '0123456789abcdef0123456789abcdef';

function mockHistory() {
  const calls = [];
  return {
    calls,
    replaceState(_state, _title, url) {
      calls.push(String(url));
    },
  };
}

function mockLocation(rawUrl) {
  const u = new URL(rawUrl);
  return {
    href: u.href,
    origin: u.origin,
    hostname: u.hostname,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
  };
}

test('parseSendEntry preserves recipient-only /send?to=<payment-code> until unlocked and strips on consume', () => {
  const loc = mockLocation(`https://wallet.lotus.net/send?to=${PAYMENT_CODE}`);
  const hist = mockHistory();

  const entry = parseSendEntry(loc, hist, { returnOrigins: new Set() });
  assert.equal(entry.error, undefined);
  assert.equal(entry.request.kind, 'send');
  assert.equal(entry.request.source, 'universal-link');
  assert.equal(entry.request.recipient, PAYMENT_CODE);
  assert.equal(entry.request.recipientKind, 'payment-code');
  assert.equal(entry.request.amount, '');
  assert.equal(isOneTimeCheckoutRequest(entry.request), false);

  // Query string must NOT be stripped before unlock so a reload/SW-update while locked keeps it.
  assert.deepEqual(hist.calls, []);
  // Must NOT be invalidated on pagehide (e.g. passkey / password manager sheet).
  assert.equal(shouldInvalidateSendOnPageHide(entry.request, '/send'), false);

  // Once unlocked and consumed by LiveWallet, clearConsumedPaymentLocation strips ?to=...
  assert.equal(clearConsumedPaymentLocation(loc, hist), true);
  assert.deepEqual(hist.calls, ['/send']);
});

test('parseSendEntry strips one-time checkout intents immediately and invalidates on pagehide', () => {
  const shopOrigin = 'https://shop.example';
  const shopReceipt = `${shopOrigin}/r/${TOKEN_43}`;
  const loc = mockLocation(
    `https://wallet.lotus.net/send?to=${PAYMENT_CODE}&amount=1.25&return=${encodeURIComponent(shopReceipt)}`,
  );
  const hist = mockHistory();

  const entry = parseSendEntry(loc, hist, { returnOrigins: paymentReturnOrigins(shopOrigin) });
  assert.equal(entry.error, undefined);
  assert.equal(entry.request.source, 'intent');
  assert.equal(entry.request.amount, '1.25');
  assert.equal(isOneTimeCheckoutRequest(entry.request), true);

  // One-time checkout intents MUST be stripped immediately and invalidated on pagehide.
  assert.deepEqual(hist.calls, ['/send']);
  assert.equal(shouldInvalidateSendOnPageHide(entry.request, '/send'), true);
});

test('parseSendEntry strips malformed /send links and returns an error', () => {
  const loc = mockLocation('https://wallet.lotus.net/send?to=not-an-address');
  const hist = mockHistory();

  const entry = parseSendEntry(loc, hist, { returnOrigins: new Set() });
  assert.equal(entry.request, undefined);
  assert.ok(entry.error);
  assert.deepEqual(hist.calls, ['/send']);
});

test('parsePairEntry parses /pair?v=1&scheme=vase-pair:v1&session=... and preserves URL until consumed', () => {
  const loc = mockLocation(
    `https://wallet.lotus.net/pair?v=1&scheme=vase-pair:v1&session=${PAIR_SESSION}&bouncer=${encodeURIComponent('https://wallet.lotus.net')}`,
  );
  const hist = mockHistory();

  const entry = parsePairEntry(loc);
  assert.equal(entry.error, undefined);
  assert.equal(entry.request.kind, 'pair');
  assert.equal(entry.request.session, PAIR_SESSION);
  assert.equal(entry.request.bouncer, 'https://wallet.lotus.net');

  // Once consumed by LiveWallet, clearConsumedPaymentLocation strips the /pair query.
  assert.equal(clearConsumedPaymentLocation(loc, hist), true);
  assert.deepEqual(hist.calls, ['/pair']);
});

test('parseAuthEntry parses valid /auth links and strips one-time auth query immediately', () => {
  const now = Date.parse('2026-12-08T00:01:00Z');
  const authQuery = 'v=1&action=login&origin=https%3A%2F%2Flotus.net&nonce=0123456789abcdef0123456789abcdef'
    + '&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z'
    + '&callback=https%3A%2F%2Flotus.net%2Fapi%2Fv1%2Fauth%2Fverify&state=st_9f8e7d6c5b4a3210';
  const loc = mockLocation(`https://wallet.lotus.net/auth?${authQuery}`);
  const hist = mockHistory();

  const entry = parseAuthEntry(loc, hist, { now });
  assert.equal(entry.error, undefined);
  assert.equal(entry.request.kind, 'auth');
  assert.equal(entry.request.origin, 'https://lotus.net');
  assert.deepEqual(hist.calls, ['/auth']);
});

test('consumeAccountHashIntent handles both #enroll= and #signin= and ignores invalid tokens', () => {
  const enrollLoc = mockLocation(`https://wallet.lotus.net/#enroll=${TOKEN_43}`);
  const enrollHist = mockHistory();
  assert.deepEqual(consumeAccountHashIntent(enrollLoc, enrollHist), {
    kind: 'enroll',
    token: TOKEN_43,
  });
  assert.deepEqual(enrollHist.calls, ['/']);

  const signinLoc = mockLocation(`https://wallet.lotus.net/#signin=${TOKEN_43}`);
  const signinHist = mockHistory();
  assert.deepEqual(consumeAccountHashIntent(signinLoc, signinHist), {
    kind: 'signin',
    token: TOKEN_43,
  });
  assert.deepEqual(signinHist.calls, ['/']);

  const badLoc = mockLocation('https://wallet.lotus.net/#signin=short');
  const badHist = mockHistory();
  assert.equal(consumeAccountHashIntent(badLoc, badHist), null);
  assert.deepEqual(badHist.calls, []);
});

test('clearConsumedPaymentLocation strips #pay= hash only when consumed', () => {
  const loc = mockLocation(`https://wallet.lotus.net/#pay=${PAYMENT_CODE}&amount=5`);
  const hist = mockHistory();

  assert.equal(clearConsumedPaymentLocation(loc, hist), true);
  assert.deepEqual(hist.calls, ['/']);

  // Non-payment hashes (like #mine) are left untouched.
  const mineLoc = mockLocation('https://wallet.lotus.net/#mine');
  const mineHist = mockHistory();
  assert.equal(clearConsumedPaymentLocation(mineLoc, mineHist), false);
  assert.deepEqual(mineHist.calls, []);
});

test('direct /auth universal link completes full sign-in round-trip compatible with booby-trap and verifyAuthResponse', async () => {
  const origin = 'https://samples.lotus.net';
  const callback = 'https://samples.lotus.net/booby-trap/';
  const nonce = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const state = 'auth_abcdef1234567890abcdef12';
  const now = Date.now();
  const universal = buildAuthUniversalLink({
    action: 'login',
    origin,
    callback,
    nonce,
    state,
    responseMode: 'fragment',
    now,
  });
  // Simulate xpi.cash/a -> wallet.lotus.net/auth redirect preserving query string.
  const universalUrl = new URL(universal);
  const loc = mockLocation(`https://wallet.lotus.net/auth${universalUrl.search}`);
  const hist = mockHistory();

  const entry = parseAuthEntry(loc, hist, { now });
  assert.equal(entry.error, undefined);
  assert.equal(entry.request.kind, 'auth');
  assert.equal(entry.request.origin, origin);
  assert.equal(entry.request.callback, callback);
  assert.deepEqual(hist.calls, ['/auth']);

  const seed = new Uint8Array(32).fill(7);
  let navigatedTo = '';
  const approved = await completeDirectAuthRequest(entry.request, seed, {
    approved: true,
    navigate: (url) => { navigatedTo = url; },
  });
  assert.equal(approved.status, 'approved');
  assert.ok(navigatedTo.startsWith(`${callback}#`));

  const parsedFragment = parseAuthFragmentResponse(new URL(navigatedTo).hash);
  assert.equal(parsedFragment.status, 'ok');
  assert.equal(parsedFragment.state, state);
  assert.equal(parsedFragment.result.origin, origin);
  assert.equal(parsedFragment.result.nonce, nonce);
  assert.equal(parsedFragment.result.action, 'login');
  assert.match(parsedFragment.result.pubkey, /^[0-9a-f]{64}$/);
  assert.match(parsedFragment.result.signature, /^[0-9a-f]{128}$/);

  assert.equal(verifyAuthSignature(parsedFragment.result), true);

  // Cancellation redirects with USER_REJECTED error fragment.
  let cancelNav = '';
  const cancelled = await completeDirectAuthRequest(entry.request, seed, {
    approved: false,
    navigate: (url) => { cancelNav = url; },
  });
  assert.equal(cancelled.status, 'rejected');
  const parsedCancel = parseAuthFragmentResponse(new URL(cancelNav).hash);
  assert.equal(parsedCancel.status, 'error');
  assert.equal(parsedCancel.state, state);
  assert.equal(parsedCancel.code, 'USER_REJECTED');
});

test('direct /auth universal link with responseMode=post submits signed proof via POST', async () => {
  const origin = 'https://samples.lotus.net';
  const callback = 'https://samples.lotus.net/api/v1/auth/verify';
  const nonce = 'fedcba9876543210fedcba9876543210fedcba9876543210';
  const state = 'auth_post_state_123456';
  const now = Date.now();
  const universal = buildAuthUniversalLink({
    action: 'login',
    origin,
    callback,
    nonce,
    state,
    responseMode: 'post',
    now,
  });
  const loc = mockLocation(`https://wallet.lotus.net/auth${new URL(universal).search}`);
  const entry = parseAuthEntry(loc, mockHistory(), { now });
  assert.equal(entry.request.responseMode, 'post');

  const seed = new Uint8Array(32).fill(9);
  const posted = [];
  const outcome = await completeDirectAuthRequest(entry.request, seed, {
    approved: true,
    fetchImpl: async (url, init) => {
      posted.push({ url, method: init.method, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
  });
  assert.equal(outcome.status, 'approved');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, callback);
  assert.equal(posted[0].method, 'POST');
  assert.equal(posted[0].body.protocol, 'browser-connect/1');
  assert.equal(posted[0].body.status, 'ok');
  assert.equal(posted[0].body.state, state);
  assert.equal(posted[0].body.result.origin, origin);
  assert.equal(outcome.verificationCode, undefined);
});

test('completeDirectAuthRequest surfaces 6-digit anti-relay verificationCode returned by POST callback and ignores malformed codes', async () => {
  const origin = 'https://xpi.win';
  const callback = 'https://xpi.win/api/v1/auth/verify';
  const nonce = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const state = 'auth_relay_guard_1';
  const now = Date.now();
  const universal = buildAuthUniversalLink({
    action: 'login',
    origin,
    callback,
    nonce,
    state,
    responseMode: 'post',
    now,
  });
  const loc = mockLocation(`https://wallet.lotus.net/auth${new URL(universal).search}`);
  const entry = parseAuthEntry(loc, mockHistory(), { now });
  const seed = new Uint8Array(32).fill(7);

  const valid = await completeDirectAuthRequest(entry.request, seed, {
    approved: true,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { ok: true, mode: 'callback', verificationCode: '482913' };
      },
    }),
  });
  assert.equal(valid.status, 'approved');
  assert.equal(valid.verificationCode, '482913');

  const malformed = await completeDirectAuthRequest(entry.request, seed, {
    approved: true,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { ok: true, mode: 'callback', verificationCode: 'abc123!' };
      },
    }),
  });
  assert.equal(malformed.status, 'approved');
  assert.equal(malformed.verificationCode, undefined);
});

test('direct /auth universal link with action=login+payout or payout normalizes action to login when signing', async () => {
  const origin = 'https://xpi.win';
  const callback = 'https://xpi.win/api/v1/auth/verify';
  const nonce = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const state = 'auth_login_payout_123456';
  const now = Date.now();
  const universal = buildAuthUniversalLink({
    action: 'login+payout',
    origin,
    callback,
    nonce,
    state,
    chainId: 'lotus:mainnet',
    responseMode: 'post',
    now,
  });
  const loc = mockLocation(`https://wallet.lotus.net/auth${new URL(universal).search}`);
  const entry = parseAuthEntry(loc, mockHistory(), { now });
  assert.equal(entry.error, undefined);
  assert.equal(entry.request.action, 'login+payout');

  const seed = new Uint8Array(32).fill(11);
  const directSigned = signDirectAuthRequest(entry.request, seed);
  assert.equal(directSigned.action, 'login');
  assert.equal(directSigned.origin, origin);
  assert.equal(directSigned.nonce, nonce);
  assert.equal(verifyAuthSignature(directSigned), true);

  const payoutSigned = signDirectAuthRequest({ ...entry.request, action: 'payout' }, seed);
  assert.equal(payoutSigned.action, 'login');
  assert.equal(verifyAuthSignature(payoutSigned), true);

  const posted = [];
  const outcome = await completeDirectAuthRequest(entry.request, seed, {
    approved: true,
    fetchImpl: async (url, init) => {
      posted.push({ url, method: init.method, body: JSON.parse(init.body) });
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  assert.equal(outcome.status, 'approved');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.status, 'ok');
  assert.equal(posted[0].body.result.action, 'login');
  assert.equal(verifyAuthSignature(posted[0].body.result), true);
});
