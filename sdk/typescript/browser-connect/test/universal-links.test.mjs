import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BrowserConnectError,
  CAIP2_CHAINS,
  DEFAULT_AUTH_UNIVERSAL_BASE,
  DEFAULT_PAYMENT_UNIVERSAL_BASE,
  buildAuthUniversalLink,
  buildPaymentUniversalLink,
  parseAuthFragmentResponse,
} from '../dist/index.js';

test('buildAuthUniversalLink defaults to https://xpi.cash/a and encodes normative params', () => {
  const url = buildAuthUniversalLink({
    origin: 'https://lotus.net',
    callback: 'https://lotus.net/citizens/',
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2026-12-08T00:05:00Z',
    state: 'st_9f8e7d6c5b4a3210fedcba9876543210',
  });

  const parsed = new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, DEFAULT_AUTH_UNIVERSAL_BASE);
  assert.equal(parsed.searchParams.get('v'), '1');
  assert.equal(parsed.searchParams.get('action'), 'login');
  assert.equal(parsed.searchParams.get('origin'), 'https://lotus.net');
  assert.equal(parsed.searchParams.get('callback'), 'https://lotus.net/citizens/');
  assert.equal(parsed.searchParams.get('responseMode'), 'fragment');
  assert.equal(parsed.searchParams.get('nonce'), '0123456789abcdef0123456789abcdef');
  assert.equal(parsed.searchParams.get('state'), 'st_9f8e7d6c5b4a3210fedcba9876543210');
});

test('buildAuthUniversalLink supports payout, responseMode=post, and rejects cross-origin/non-HTTPS callback', () => {
  const qrUrl = buildAuthUniversalLink({
    action: 'payout',
    origin: 'https://pool.example.org',
    callback: 'https://pool.example.org/api/payout',
    responseMode: 'post',
    state: 'st_payout_0123456789abcdef0123456789abcdef',
    chainId: CAIP2_CHAINS.LOTUS_MAINNET,
    destinationKind: 'payment-code',
    expiresAt: new Date(Date.now() + 180_000).toISOString(),
  });
  const parsed = new URL(qrUrl);
  assert.equal(parsed.searchParams.get('action'), 'payout');
  assert.equal(parsed.searchParams.get('responseMode'), 'post');
  assert.equal(parsed.searchParams.get('destinationKind'), 'payment-code');
  assert.equal(parsed.searchParams.get('chainId'), CAIP2_CHAINS.LOTUS_MAINNET);

  assert.throws(
    () =>
      buildAuthUniversalLink({
        origin: 'https://lotus.net',
        callback: 'https://evil.example/cb',
        nonce: '0123456789abcdef0123456789abcdef',
        state: 'st_1234567890abcdef',
      }),
    (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
  );

  assert.throws(
    () =>
      buildAuthUniversalLink({
        origin: 'https://lotus.net',
        callback: 'http://lotus.net/cb',
        nonce: '0123456789abcdef0123456789abcdef',
        state: 'st_1234567890abcdef',
      }),
    (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
  );
});

test('parseAuthFragmentResponse decodes canonical spec vector success and error fragments', () => {
  // Exact canonical Example A fragment from docs/lotus/browser-connect.md
  const okHash =
    '#state=st_9f8e7d6c5b4a3210fedcba9876543210&status=ok&result=eyJzY2hlbWUiOiJicm93c2VyLWNvbm5lY3QtYXV0aC8xIiwicHVia2V5IjoiODc5YjFlNzA2MjY5NzdjZjMwMWFkMTgwNzAxZDg4YjZhOTNlNmJjMjNiYTllZTNjYjU3OGIyNjJmYjVhOTMxYSIsInNpZ25hdHVyZSI6ImMwNjVlM2Y3ZDJiMWRkYTdkMGZhMTBmNmY2ZDRhODc3NjEwZGQyNTIzM2I5ZTYzMDNhYzhlODlhZjY2MGI1Yzg2YjFmNjkxYjE0YmU1MzNmMDI5YmQxODRjZWE5Y2M2NjFjZjkyN2ZjMDYyNmQ3OTlhYTVjZjlmNTllYWI1ZDJmIiwib3JpZ2luIjoiaHR0cHM6Ly9sb3R1cy5uZXQiLCJub25jZSI6IjAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIiwiaXNzdWVkQXQiOiIyMDI2LTEyLTA4VDAwOjAwOjAwWiIsImV4cGlyZXNBdCI6IjIwMjYtMTItMDhUMDA6MDU6MDBaIiwiYWN0aW9uIjoibG9naW4ifQ';

  const parsed = parseAuthFragmentResponse(okHash);
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.state, 'st_9f8e7d6c5b4a3210fedcba9876543210');
  assert.equal(parsed.result.scheme, 'browser-connect-auth/1');
  assert.equal(
    parsed.result.pubkey,
    '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
  );
  assert.equal(parsed.result.action, 'login');

  const errHash = '#state=st_1&status=error&code=USER_REJECTED&message=User%20declined.';
  const errParsed = parseAuthFragmentResponse(errHash);
  assert.equal(errParsed.status, 'error');
  assert.equal(errParsed.state, 'st_1');
  assert.equal(errParsed.code, 'USER_REJECTED');
  assert.equal(errParsed.message, 'User declined.');

  assert.throws(
    () => parseAuthFragmentResponse('#status=unknown'),
    (err) => err instanceof BrowserConnectError && err.code === 'INVALID_RESPONSE',
  );
});

test('buildPaymentUniversalLink defaults to https://xpi.cash/s and validates amount & callback', () => {
  const url = buildPaymentUniversalLink({
    to: 'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n',
    amount: '25.5',
    chainId: CAIP2_CHAINS.LOTUS_MAINNET,
    origin: 'https://shop.example.org',
    callback: 'https://shop.example.org/checkout/receipt',
    state: 'st_pay_1234567890abcdef',
    broadcast: true,
    intentId: 'inv_42',
  });

  const parsed = new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, DEFAULT_PAYMENT_UNIVERSAL_BASE);
  assert.equal(parsed.searchParams.get('amount'), '25.5');
  assert.equal(parsed.searchParams.get('broadcast'), 'true');
  assert.equal(parsed.searchParams.get('intentId'), 'inv_42');
  assert.equal(parsed.searchParams.get('responseMode'), 'fragment');

  assert.throws(
    () =>
      buildPaymentUniversalLink({
        to: 'xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4t7w3n',
        amount: '1.1234567',
      }),
    (err) => err instanceof BrowserConnectError && err.code === 'INVALID_REQUEST',
  );
});
