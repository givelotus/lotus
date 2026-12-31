import { signAuthChallenge } from '@givelotus/browser-connect/wallet';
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
 * Read the one-time link the wallet was opened with, by path: a payment
 * request, a pairing, a sign-in or a gift claim. Reading strips what works
 * only once from the address.
 */
export function readOneTimeLinks(locationLike, historyLike, { returnOrigins, allowLoopback = false, claim } = {}) {
  const pathname = locationLike?.pathname ?? '';
  const links = {};
  if (pathname === '/send') links.paymentEntry = parseSendEntry(locationLike, historyLike, { returnOrigins, allowLoopback });
  if (pathname === '/pair') links.pairEntry = parsePairEntry(locationLike, { allowLoopback });
  if (pathname === '/auth') links.authEntry = parseAuthEntry(locationLike, historyLike, { allowLoopback });
  if (claim && /^\/(?:c|claim)(?:\/[A-Za-z0-9_-]{6,32})?\/?$/.test(pathname)) {
    try {
      const parsed = claim.consume(locationLike, historyLike);
      links.claimEntry = parsed ? { parsed } : { error: 'Missing gift claim payload in link.' };
    } catch (error) {
      links.claimEntry = { error: claim.redact(error?.message || 'Invalid gift claim link.') };
    }
  }
  return links;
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

function encodeBase64UrlUtf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Build the callback redirect URL for a direct `/auth` universal link
 * (`responseMode === 'fragment'` or `'query'`), matching
 * `@givelotus/browser-connect`'s `parseAuthFragmentResponse` format.
 */
export function buildDirectAuthCallbackUrl(authRequest, outcome) {
  if (!authRequest?.callback) return null;
  const target = new URL(authRequest.callback);
  const params = new URLSearchParams();
  if (authRequest.state) params.set('state', authRequest.state);
  if (outcome?.status === 'ok' && outcome.result && typeof outcome.result === 'object') {
    params.set('status', 'ok');
    params.set('result', encodeBase64UrlUtf8(JSON.stringify(outcome.result)));
  } else {
    params.set('status', 'error');
    params.set('code', outcome?.code || 'USER_REJECTED');
    params.set('message', outcome?.message || 'Sign-in cancelled.');
  }
  if (authRequest.responseMode === 'query') {
    for (const [k, v] of params.entries()) target.searchParams.set(k, v);
  } else {
    target.hash = params.toString();
  }
  return target.toString();
}

/**
 * Sign a direct `/auth` universal link challenge using the wallet seed's
 * SLIP-0013/BIP-340 identity key for `authRequest.origin`.
 *
 * `@givelotus/browser-connect`'s `signAuthChallenge()` only accepts base
 * identity actions (`'login' | 'signup' | 'link'`), while universal links can
 * request `'login+payout'` or `'payout'`. Normalize payout-bearing actions to
 * `'login'` when signing the identity challenge.
 */
export function signDirectAuthRequest(authRequest, seed) {
  const action =
    authRequest.action === 'login+payout' || authRequest.action === 'payout'
      ? 'login'
      : authRequest.action;
  return signAuthChallenge({
    seed,
    origin: authRequest.origin,
    nonce: authRequest.nonce,
    issuedAt: authRequest.issuedAt,
    expiresAt: authRequest.expiresAt,
    action,
    index: 0,
  });
}

/**
 * Complete a direct `/auth` universal link approval or cancellation, either by
 * redirecting to `callback` (`fragment`/`query`) or POSTing JSON (`post`).
 */
export async function completeDirectAuthRequest(
  authRequest,
  seed,
  { approved, fetchImpl = globalThis.fetch, navigate } = {},
) {
  if (!authRequest?.callback) {
    throw new Error('Sign-in link is missing a callback URL.');
  }
  const domain = (() => {
    try { return new URL(authRequest.origin).host; } catch { return authRequest.origin || ''; }
  })();

  if (!approved) {
    if (authRequest.responseMode === 'post') {
      try {
        await fetchImpl(authRequest.callback, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          body: JSON.stringify({
            protocol: 'browser-connect/1',
            ...(authRequest.state ? { state: authRequest.state } : {}),
            status: 'error',
            error: { code: 'USER_REJECTED', message: 'Sign-in cancelled.' },
          }),
        });
      } catch {
        // Best-effort cancellation notice.
      }
      return { status: 'rejected', domain, returnUrl: authRequest.origin };
    }
    const redirectUrl = buildDirectAuthCallbackUrl(authRequest, {
      status: 'error',
      code: 'USER_REJECTED',
      message: 'Sign-in cancelled.',
    });
    if (redirectUrl && typeof navigate === 'function') navigate(redirectUrl);
    return { status: 'rejected', domain, redirectUrl };
  }

  const result = signDirectAuthRequest(authRequest, seed);
  if (authRequest.responseMode === 'post') {
    const res = await fetchImpl(authRequest.callback, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify({
        protocol: 'browser-connect/1',
        ...(authRequest.state ? { state: authRequest.state } : {}),
        status: 'ok',
        result,
      }),
    });
    if (!res.ok) {
      throw new Error(`The site rejected the sign-in response (HTTP ${res.status}).`);
    }
    let verificationCode = '';
    try {
      const payload = await res.json();
      if (
        typeof payload?.verificationCode === 'string' &&
        /^[0-9]{6}$/.test(payload.verificationCode.trim())
      ) {
        verificationCode = payload.verificationCode.trim();
      }
    } catch {
      // Legacy relying parties may return an empty or non-JSON 200 body.
    }
    return {
      status: 'approved',
      domain,
      result,
      returnUrl: authRequest.origin,
      ...(verificationCode ? { verificationCode } : {}),
    };
  }

  const redirectUrl = buildDirectAuthCallbackUrl(authRequest, { status: 'ok', result });
  if (redirectUrl && typeof navigate === 'function') navigate(redirectUrl);
  return { status: 'approved', domain, result, redirectUrl };
}
