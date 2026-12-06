// Auto-pay grants and token budgets. Pure functions over plain JSON records (bigints as
// decimal strings) so the background can keep them in chrome.storage.
//
// A grant follows the bounded micro-budget model of docs/lotus-v2/browser-connect.md
// ("Scoped session keys and bounded micro-budgets"): one approval sets `maxSpendAtoms`
// and `expiresAtUnix`. It adds a per-purchase ceiling and is keyed per initiating site and
// per audience (POP v2 P-64). Only POP purchases can be paid under a grant; plain x402
// per-request payments always need an approval.

export const GRANT_LIMITS = Object.freeze({
  maxTtlSeconds: 7 * 24 * 3600,
  // 100 XPI: the most a single grant can ever spend in this regtest preview.
  maxSpendAtoms: 100_000_000n,
});

export function grantKey(site, aud) {
  return `${site} ${aud}`;
}

function atoms(value, field) {
  const parsed = typeof value === 'bigint' ? value
    : typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) ? BigInt(value) : -1n;
  if (parsed < 0n) throw new Error(`${field} must be a whole number of atoms.`);
  return parsed;
}

/** A new grant, validated against the preview limits. */
export function newGrant({ site, aud, network, maxPerPurchaseAtoms, maxSpendAtoms, ttlSeconds, nowUnix }) {
  const perPurchase = atoms(maxPerPurchaseAtoms, 'maxPerPurchaseAtoms');
  const total = atoms(maxSpendAtoms, 'maxSpendAtoms');
  if (perPurchase === 0n) throw new Error('The per-purchase limit must be positive.');
  if (total < perPurchase) throw new Error('The total limit must be at least the per-purchase limit.');
  if (total > GRANT_LIMITS.maxSpendAtoms) throw new Error('The total limit exceeds the preview maximum.');
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > GRANT_LIMITS.maxTtlSeconds) {
    throw new Error('The grant must expire within seven days.');
  }
  if (!site || !aud || !network) throw new Error('A grant needs a site, an audience and a network.');
  return {
    id: grantKey(site, aud),
    site,
    aud,
    network,
    maxPerPurchaseAtoms: perPurchase.toString(),
    maxSpendAtoms: total.toString(),
    spentAtoms: '0',
    createdAtUnix: nowUnix,
    expiresAtUnix: nowUnix + ttlSeconds,
  };
}

/** Whether `amountAtoms` may be paid silently under `grant`. */
export function checkGrant(grant, { site, aud, network, amountAtoms, nowUnix }) {
  if (!grant) return { ok: false, reason: 'no-grant' };
  if (grant.site !== site || grant.aud !== aud) return { ok: false, reason: 'other-site' };
  if (grant.network !== network) return { ok: false, reason: 'other-network' };
  if (nowUnix >= grant.expiresAtUnix) return { ok: false, reason: 'expired' };
  const amount = atoms(amountAtoms, 'amountAtoms');
  if (amount === 0n || amount > BigInt(grant.maxPerPurchaseAtoms)) return { ok: false, reason: 'over-per-purchase' };
  if (BigInt(grant.spentAtoms) + amount > BigInt(grant.maxSpendAtoms)) return { ok: false, reason: 'over-total' };
  return { ok: true };
}

/** The grant after paying `amountAtoms` under it. The debit happens before broadcast. */
export function debitGrant(grant, request) {
  const check = checkGrant(grant, request);
  if (!check.ok) throw new Error(`The grant does not cover this purchase (${check.reason}).`);
  return { ...grant, spentAtoms: (BigInt(grant.spentAtoms) + BigInt(request.amountAtoms)).toString() };
}

/** The grant after counting an approved purchase made at the same time as the grant. */
export function countApproved(grant, amountAtoms) {
  const spent = BigInt(grant.spentAtoms) + atoms(amountAtoms, 'amountAtoms');
  if (spent > BigInt(grant.maxSpendAtoms)) throw new Error('The approved purchase exceeds the new total limit.');
  return { ...grant, spentAtoms: spent.toString() };
}

export function pruneGrants(grants, nowUnix) {
  return grants.filter(grant => nowUnix < grant.expiresAtUnix);
}

/**
 * A stored token is live for a site and audience while it is unexpired and its last known
 * remaining budget covers the route cost (P-63: no re-buy while such a token exists).
 */
export function liveToken(tokens, { site, aud, cost = 1n, nowUnix }) {
  const token = tokens.find(entry => entry.site === site && entry.aud === aud);
  if (!token || nowUnix >= token.exp) return null;
  return BigInt(token.remaining) >= BigInt(cost) ? token : null;
}

/** Store a new token, replacing any other for the same site and audience (one token per request). */
export function putToken(tokens, { site, aud, grant, cost, nowUnix }) {
  return [
    ...tokens.filter(entry => !(entry.site === site && entry.aud === aud)),
    {
      site,
      aud,
      scope: grant.scope,
      token: grant.token,
      units: grant.units.toString(),
      remaining: grant.units.toString(),
      cost: BigInt(cost).toString(),
      exp: grant.exp,
      boughtAtUnix: nowUnix,
    },
  ];
}

export function dropToken(tokens, site, aud) {
  return tokens.filter(entry => !(entry.site === site && entry.aud === aud));
}

export function setRemaining(tokens, site, aud, remaining) {
  return tokens.map(entry => entry.site === site && entry.aud === aud
    ? { ...entry, remaining: BigInt(remaining).toString() } : entry);
}

export function pruneTokens(tokens, nowUnix) {
  return tokens.filter(entry => nowUnix < entry.exp && BigInt(entry.remaining) > 0n);
}
