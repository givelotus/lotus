import { parseSendEntryLocation, parseUniversalLink } from './payment-intent.js';

const ACCOUNT_HASH_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function isOneTimeCheckoutRequest(request) {
  if (!request || typeof request !== 'object') return false;
  return request.source === 'intent' || Boolean(request.returnTo || request.callback || request.amount);
}

export function shouldInvalidateSendOnPageHide(request, pathname) {
  if (!request || pathname !== '/send') return false;
  return request.source === 'intent' || Boolean(request.returnTo || request.callback);
}

/**
 * Parse a `/send` entry navigation.
 *
 * One-time checkout intents (carrying `returnTo`, `callback`, `amount`, or
 * `source === 'intent'`) are immediately stripped from `location.search` so a
 * reload cannot replay a checkout handoff. Simple recipient-only links
 * (`/send?to=...`) remain in the URL until the wallet unlocks and consumes
 * them, so a service-worker update or tab reload while locked does not discard
 * the recipient.
 */
export function parseSendEntry(locationLike, historyLike, options = {}) {
  const { search = '', href = '', hostname = '', pathname = '' } = locationLike ?? {};
  if (pathname !== '/send') return undefined;
  try {
    const request = parseSendEntryLocation({ href, search, hostname }, options);
    if (isOneTimeCheckoutRequest(request)) {
      try { historyLike?.replaceState?.(null, '', '/send'); } catch { /* ignore */ }
    }
    return { request };
  } catch (error) {
    try { historyLike?.replaceState?.(null, '', '/send'); } catch { /* ignore */ }
    return { error: error?.message || 'Invalid payment link.' };
  }
}

/**
 * Parse a `/pair?...` universal link navigation (`https://xpi.cash/p?...` ->
 * `https://wallet.lotus.net/pair?...`). Preserves the URL until consumed so a
 * reload while locked does not drop the pairing session.
 */
export function parsePairEntry(locationLike, options = {}) {
  const { href = '', pathname = '' } = locationLike ?? {};
  if (pathname !== '/pair') return undefined;
  try {
    const parsed = parseUniversalLink(href, options);
    if (parsed.kind !== 'pair') {
      return { error: 'Invalid device pairing link.' };
    }
    return { request: parsed };
  } catch (error) {
    return { error: error?.message || 'Invalid device pairing link.' };
  }
}

/**
 * Parse a `/auth?...` direct auth link (`https://xpi.cash/a?...` ->
 * `https://wallet.lotus.net/auth?...`). Auth nonces are one-time, so strip
 * query parameters immediately after reading into memory.
 */
export function parseAuthEntry(locationLike, historyLike, options = {}) {
  const { href = '', pathname = '' } = locationLike ?? {};
  if (pathname !== '/auth') return undefined;
  try {
    const parsed = parseUniversalLink(href, options);
    try { historyLike?.replaceState?.(null, '', '/auth'); } catch { /* ignore */ }
    if (parsed.kind !== 'auth') {
      return { error: 'Invalid sign-in link.' };
    }
    return { request: parsed };
  } catch (error) {
    try { historyLike?.replaceState?.(null, '', '/auth'); } catch { /* ignore */ }
    return { error: error?.message || 'Invalid sign-in link.' };
  }
}

/**
 * Read and strip one-time account email fragments (`#enroll=<token>` or
 * `#signin=<token>`) from `location.hash`.
 */
export function consumeAccountHashIntent(locationLike, historyLike) {
  const rawHash = typeof locationLike?.hash === 'string' ? locationLike.hash : '';
  if (!rawHash) return null;
  const hashParams = new URLSearchParams(rawHash.replace(/^#/, ''));
  const cleanUrl = `${locationLike.pathname || '/'}${locationLike.search || ''}`;

  const enrollToken = hashParams.get('enroll');
  if (enrollToken && ACCOUNT_HASH_TOKEN_RE.test(enrollToken)) {
    try { historyLike?.replaceState?.(null, '', cleanUrl); } catch { /* ignore */ }
    return { kind: 'enroll', token: enrollToken };
  }

  const signinToken = hashParams.get('signin');
  if (signinToken && ACCOUNT_HASH_TOKEN_RE.test(signinToken)) {
    try { historyLike?.replaceState?.(null, '', cleanUrl); } catch { /* ignore */ }
    return { kind: 'signin', token: signinToken };
  }

  return null;
}

/**
 * Clean up `/send?to=...`, `/pair?...`, or `#pay=...` from the browser URL
 * once the unlocked wallet has consumed the handoff into component state.
 */
export function clearConsumedPaymentLocation(locationLike, historyLike) {
  if (!locationLike || typeof historyLike?.replaceState !== 'function') return false;
  const pathname = locationLike.pathname || '/';
  const search = locationLike.search || '';
  const hash = locationLike.hash || '';

  if ((pathname === '/send' || pathname === '/pair') && search) {
    try {
      historyLike.replaceState(null, '', pathname);
      return true;
    } catch {
      return false;
    }
  }
  if (hash && hash.includes('pay=')) {
    try {
      historyLike.replaceState(null, '', `${pathname}${search}`);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
