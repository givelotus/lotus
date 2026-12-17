import { parseRelayPairingUri } from '@givelotus/browser-connect/wallet';

/**
 * Format a 6-digit Short Authentication String (SAS) as `XXX XXX` for display.
 */
export function formatSasCode(sasCode) {
  const digits = typeof sasCode === 'string' ? sasCode.replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(digits)) return digits;
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/**
 * Check whether a URL hash fragment looks like a `lotus-relay/v1` pairing payload
 * (`#v=1&k=...` or `#k=...`).
 */
export function hasRelayPairingFragment(hash) {
  if (typeof hash !== 'string') return false;
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!trimmed) return false;
  const params = new URLSearchParams(trimmed);
  return params.has('k') || params.get('v') === '1';
}

/**
 * Parse a `lotus-relay/v1` pairing URI or `#v=1&k=...&r=...` fragment.
 */
export function parseRelayPairingFragment(hashOrUri, { allowInsecureLocalhost = false } = {}) {
  return parseRelayPairingUri(hashOrUri, { allowInsecureLocalhost });
}

/**
 * Synchronously read `#v=1&k=...&r=...` from `location.hash` and **immediately**
 * strip the fragment via `history.replaceState(null, '', location.pathname)`
 * before any async I/O so `symKey` never lingers in browser history or `location.hash`.
 *
 * Returns:
 * - `null` when no relay pairing fragment is present
 * - `{ parsed }` when valid
 * - `{ error }` when a relay fragment was present but invalid
 */
export function consumeRelayPairingFromLocation(
  loc,
  hist,
  { allowInsecureLocalhost = false } = {},
) {
  if (!loc || typeof loc.hash !== 'string' || !hasRelayPairingFragment(loc.hash)) {
    return null;
  }
  const rawHash = loc.hash;
  const cleanPath = typeof loc.pathname === 'string' && loc.pathname ? loc.pathname : '/connect';
  // Mandatory secret hygiene (spec §2.2): strip fragment synchronously before parsing/async I/O.
  try {
    hist?.replaceState?.(null, '', cleanPath);
  } catch {
    // Ignore restricted history API contexts (e.g. opaque origins in tests).
  }
  try {
    const parsed = parseRelayPairingUri(rawHash, { allowInsecureLocalhost });
    return { parsed };
  } catch (err) {
    return {
      error: err instanceof Error && err.message ? err.message : 'Invalid relay pairing link.',
    };
  }
}
