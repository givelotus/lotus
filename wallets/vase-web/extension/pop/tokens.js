// Prepaid tokens the extension holds. Pure functions over plain JSON records (bigints as decimal
// strings) so the background can keep them in the extension's storage. Spending limits are not
// kept here: the wallet's own per-site allowances decide what may be paid without asking.

/** One token per site it was bought on and origin it works for. */
export function tokenKey(site, aud) {
  return `${site} ${aud}`;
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
