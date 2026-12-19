import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRelayPairingUri,
  bytesToHex,
  generateSymKey,
} from '@givelotus/browser-connect/wallet';
import {
  UNIVERSAL_LINK_HOSTS,
  parseUniversalLink,
} from '../src/payment-intent.js';
import { parseRelayPairingFragment } from '../src/relay-pairing.js';
import {
  AUTO_LOCK_OPTIONS,
  DEFAULT_AUTO_LOCK_MINUTES,
  DEFAULT_AUTO_LOCK_MS,
  getAutoLockMinutes,
  getAutoLockTimeoutMs,
  normalizeAutoLockMinutes,
  setAutoLockMinutes,
  shouldAutoLockOnVisibilityChange,
} from '../src/auto-lock.js';
import {
  attemptReturnToOpener,
  safeReturnOrigin,
} from '../src/connect-return.js';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('parseUniversalLink accepts https://xpi.cash/w#v=1... and https://wallet.lotus.net/connect#v=1... Vase Connect URIs', () => {
  assert.equal(UNIVERSAL_LINK_HOSTS['xpi.cash']['/w'], 'connect');
  assert.equal(UNIVERSAL_LINK_HOSTS['wallet.lotus.net']['/connect'], 'connect');

  const symKey = generateSymKey();
  const xpiCashUri = buildRelayPairingUri({ symKey, relayHost: 'relay.lotus.net' });
  assert.ok(xpiCashUri.startsWith('https://xpi.cash/w#v=1'));

  const parsedShort = parseUniversalLink(xpiCashUri);
  assert.equal(parsedShort.kind, 'connect');
  assert.equal(parsedShort.v, '1');
  assert.equal(parsedShort.relay, 'relay.lotus.net');
  assert.equal(parsedShort.source, 'universal-link');
  assert.ok(parsedShort.fragment.startsWith('#v=1'));

  // Round-trips cleanly into relay-pairing.js / @givelotus/browser-connect/wallet
  const relayPayload = parseRelayPairingFragment(parsedShort.fragment);
  assert.equal(bytesToHex(relayPayload.symKey), bytesToHex(symKey));
  assert.equal(relayPayload.relayHost, 'relay.lotus.net');

  // wallet.lotus.net/connect#v=1... (with and without trailing slash / explicit r=)
  const fragment = xpiCashUri.slice(xpiCashUri.indexOf('#'));
  const walletConnectUri = `https://wallet.lotus.net/connect${fragment}`;
  const parsedFull = parseUniversalLink(walletConnectUri);
  assert.equal(parsedFull.kind, 'connect');
  assert.equal(parsedFull.key, parsedShort.key);
  assert.equal(parsedFull.relay, 'relay.lotus.net');

  const defaultRelayUri = `https://wallet.lotus.net/connect/#v=1&k=${parsedShort.key}`;
  const parsedDefaultRelay = parseUniversalLink(defaultRelayUri);
  assert.equal(parsedDefaultRelay.kind, 'connect');
  assert.equal(parsedDefaultRelay.relay, 'relay.lotus.net');

  // Fail-closed rejections for malformed /w and /connect links
  assert.throws(
    () => parseUniversalLink('https://xpi.cash/w'),
    (err) => err.code === 'INVALID_REQUEST',
  );
  assert.throws(
    () => parseUniversalLink('https://xpi.cash/w#v=2&k=' + parsedShort.key),
    (err) => err.code === 'INVALID_REQUEST',
  );
  assert.throws(
    () => parseUniversalLink('https://wallet.lotus.net/connect#v=1&k=too-short'),
    (err) => err.code === 'INVALID_REQUEST',
  );
  assert.throws(
    () => parseUniversalLink(`https://xpi.cash/w#v=1&k=${parsedShort.key}&r=http://evil.example`),
    (err) => err.code === 'INVALID_REQUEST',
  );
  assert.throws(
    () => parseUniversalLink(`https://xpi.cash/w#v=1&k=${parsedShort.key}&r=javascript:alert(1)`),
    (err) => err.code === 'INVALID_REQUEST',
  );

  // Loopback relay allowed only when allowLoopback is explicitly enabled
  const localRelay = parseUniversalLink(
    `https://xpi.cash/w#v=1&k=${parsedShort.key}&r=http://127.0.0.1:8080`,
    { allowLoopback: true },
  );
  assert.equal(localRelay.kind, 'connect');
  assert.equal(localRelay.relay, 'http://127.0.0.1:8080');
});

test('auto-lock defaults to 15 minutes, supports 5/15/30 min settings, and never locks immediately on mobile tab switch', () => {
  assert.equal(DEFAULT_AUTO_LOCK_MINUTES, 15);
  assert.equal(DEFAULT_AUTO_LOCK_MS, 15 * 60 * 1000);
  assert.deepEqual(
    AUTO_LOCK_OPTIONS.map((o) => o.minutes),
    [5, 15, 30],
  );

  const storage = makeMemoryStorage();
  assert.equal(getAutoLockMinutes(storage), 15);
  assert.equal(getAutoLockTimeoutMs(storage), 15 * 60 * 1000);

  assert.equal(setAutoLockMinutes(5, storage), 5);
  assert.equal(getAutoLockMinutes(storage), 5);
  assert.equal(getAutoLockTimeoutMs(storage), 5 * 60 * 1000);

  assert.equal(setAutoLockMinutes(30, storage), 30);
  assert.equal(getAutoLockMinutes(storage), 30);

  // Invalid values normalize safely back to 15 minutes
  assert.equal(normalizeAutoLockMinutes(0), 15);
  assert.equal(normalizeAutoLockMinutes(999), 15);
  assert.equal(normalizeAutoLockMinutes('nope'), 15);
  assert.equal(setAutoLockMinutes('invalid', storage), 15);
  assert.equal(getAutoLockMinutes(storage), 15);

  const now = 1_700_000_000_000;
  const deadline = now + DEFAULT_AUTO_LOCK_MS;

  // Brief tab switch (document.hidden === true) MUST NOT lock on mobile or desktop
  assert.equal(
    shouldAutoLockOnVisibilityChange({ hidden: true, now, deadline, busy: false }),
    false,
  );
  assert.equal(
    shouldAutoLockOnVisibilityChange({ hidden: true, now: deadline + 60_000, deadline, busy: false }),
    false,
  );

  // Returning before the 15-minute deadline keeps wallet unlocked
  assert.equal(
    shouldAutoLockOnVisibilityChange({ hidden: false, now: now + 5 * 60 * 1000, deadline, busy: false }),
    false,
  );

  // Returning at or after the 15-minute deadline locks the wallet (unless busy)
  assert.equal(
    shouldAutoLockOnVisibilityChange({ hidden: false, now: deadline, deadline, busy: false }),
    true,
  );
  assert.equal(
    shouldAutoLockOnVisibilityChange({ hidden: false, now: deadline + 1000, deadline, busy: false }),
    true,
  );
  assert.equal(
    shouldAutoLockOnVisibilityChange({ hidden: false, now: deadline + 1000, deadline, busy: true }),
    false,
  );
});

test('connect-return validates requesting origins and handles mobile window.close() fallback cleanly', () => {
  assert.equal(safeReturnOrigin('https://xpi.win'), 'https://xpi.win');
  assert.equal(safeReturnOrigin('https://xpi.win/path'), '');
  assert.equal(safeReturnOrigin('http://xpi.win'), '');
  assert.equal(safeReturnOrigin('javascript:alert(1)'), '');
  assert.equal(safeReturnOrigin('http://localhost:3000'), '');
  assert.equal(safeReturnOrigin('http://localhost:3000', { allowLoopback: true }), 'http://localhost:3000');

  // Case 1: Desktop / cooperative browser where window.close() succeeds
  let focused = false;
  let closeCalled = false;
  const cooperativeWin = {
    closed: false,
    opener: {
      closed: false,
      focus() { focused = true; },
    },
    close() {
      closeCalled = true;
      this.closed = true;
    },
    location: {
      assign() { throw new Error('should not navigate when window closed'); },
    },
  };
  const desktopResult = attemptReturnToOpener(cooperativeWin, {
    origin: 'https://xpi.win',
    navigateFallback: true,
  });
  assert.equal(focused, true);
  assert.equal(closeCalled, true);
  assert.equal(desktopResult.closed, true);
  assert.equal(desktopResult.navigated, false);

  // Case 2: Mobile browser blocks window.close() — automatic onClose does NOT force navigate,
  // allowing the completion card ("Approved for xpi.win") to render.
  let navigatedTo = '';
  const mobileWin = {
    closed: false,
    opener: {
      closed: false,
      focus() { /* ignored on mobile */ },
    },
    close() { /* silently blocked by mobile Safari/Chrome */ },
    location: {
      assign(url) { navigatedTo = url; },
    },
  };
  const autoResult = attemptReturnToOpener(mobileWin, {
    origin: 'https://xpi.win',
    navigateFallback: false,
  });
  assert.equal(autoResult.closed, false);
  assert.equal(autoResult.navigated, false);
  assert.equal(navigatedTo, '');

  // Case 3: User taps "Return to xpi.win" button on mobile completion card -> navigates back
  const tapResult = attemptReturnToOpener(mobileWin, {
    origin: 'https://xpi.win',
    navigateFallback: true,
  });
  assert.equal(tapResult.closed, false);
  assert.equal(tapResult.navigated, true);
  assert.equal(tapResult.target, 'https://xpi.win');
  assert.equal(navigatedTo, 'https://xpi.win');

  // Case 4: Untrusted origin never triggers fallback navigation
  navigatedTo = '';
  const untrustedResult = attemptReturnToOpener(mobileWin, {
    origin: 'javascript:alert(1)',
    navigateFallback: true,
  });
  assert.equal(untrustedResult.navigated, false);
  assert.equal(navigatedTo, '');
});
