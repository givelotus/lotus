// BIP21-style payment URIs for Lotus ("lotus:") and eCash ("ecash:").
//
// An eCash cashaddr already carries its prefix, so its URI is the address
// itself followed by an optional query. A Lotus address has no ":" and is
// framed as "lotus:<address>", which Vase reads; "xpi:" is still accepted.
// QR codes use the uppercase "LOTUS:<ADDRESS>" form when there are no
// parameters (alphanumeric QR mode is denser).

import { looksLikeXpi } from './xpiaddr.js';

const KNOWN_KEYS = new Set(['amount', 'label', 'message']);

/**
 * @typedef {{address: string, amount?: string, label?: string, message?: string,
 *            params: Record<string, string>, scheme: string}} PaymentUri
 */

/**
 * Parse a pasted address or payment URI. Never validates the address itself;
 * the node does that.
 * @param {string} input
 * @returns {PaymentUri}
 */
export function parseUri(input) {
  let s = String(input).trim();
  const q = s.indexOf('?');
  const query = q >= 0 ? s.slice(q + 1) : '';
  s = q >= 0 ? s.slice(0, q) : s;
  let scheme = '';
  let address = s;
  const colon = s.indexOf(':');
  if (colon >= 0) {
    scheme = s.slice(0, colon).toLowerCase();
    const rest = s.slice(colon + 1).replace(/^\/\//, '');
    // "lotus:" is also the prefix of a Lotus cashaddr, which keeps it.
    if (scheme === 'xpi' || scheme === 'web+xpi' || (scheme === 'lotus' && looksLikeXpi(rest))) {
      address = rest;
    } else if (scheme === 'web+ecash') {
      address = 'ecash:' + rest;
      scheme = 'ecash';
    }
  }
  if (scheme === 'web+xpi') scheme = 'xpi';
  /** @type {PaymentUri} */
  const out = { scheme, address, params: {} };
  if (query) {
    for (const part of query.split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      const key = decodeComponent(eq >= 0 ? part.slice(0, eq) : part);
      const value = decodeComponent(eq >= 0 ? part.slice(eq + 1) : '');
      if (Object.hasOwn(out.params, key)) throw new Error(`duplicate URI parameter "${key}"`);
      if (key.startsWith('req-')) throw new Error(`unsupported required URI parameter "${key}"`);
      out.params[key] = value;
      if (KNOWN_KEYS.has(key)) out[key] = value;
    }
  }
  if (out.amount !== undefined && !/^\d*\.?\d+$|^\d+\.$/.test(out.amount)) {
    throw new Error('URI amount is not a decimal number');
  }
  return out;
}

function decodeComponent(s) {
  return decodeURIComponent(s.replace(/\+/g, ' '));
}

/**
 * @param {{address: string, amount?: string, label?: string, message?: string}} req
 * @param {{qr?: boolean}} [opts] qr: prefer the uppercase form when possible
 */
export function buildUri(req, opts = {}) {
  const params = [];
  for (const key of ['amount', 'label', 'message']) {
    const v = req[key];
    if (v !== undefined && v !== null && v !== '') params.push(`${key}=${encodeURIComponent(v)}`);
  }
  const query = params.length ? '?' + params.join('&') : '';
  if (looksLikeXpi(req.address)) {
    if (!query && opts.qr) return 'LOTUS:' + req.address.toUpperCase();
    return 'lotus:' + req.address.toLowerCase() + query;
  }
  return req.address + query;
}
