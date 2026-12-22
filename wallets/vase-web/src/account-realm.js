// Shared account mode uses one immutable public realm map, with the exact
// qualified wallet origins and their independent OPAQUE/RP trust pins baked
// into the same staging and production artifact. The browser's origin is a
// selector into that allowlist, never an authority for creating a new entry.
function canonicalPublicKey(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return false;
  try {
    const raw = atob(key.replace(/-/g,'+').replace(/_/g,'/')+'=');
    return raw.length === 32 && btoa(raw).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_') === key;
  } catch {
    return false;
  }
}
function canonicalRpId(value, host) {
  if (typeof value !== 'string' || !value || value.length > 253
      || !/^[a-z0-9.-]+$/.test(value) || value.startsWith('.') || value.endsWith('.')
      || value.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  // RP must be the exact host or a label-boundary parent configured in the
  // pinned realm. Native WebAuthn enforcement also rejects public suffixes.
  return host === value || host.endsWith('.' + value);
}
export function selectWalletAccountRealm(config, origin) {
  if (typeof config !== 'string' || !config || config.length > 65_536 || typeof origin !== 'string') return null;
  try {
    const url = new URL(origin);
    if (url.origin !== origin || url.protocol !== 'https:' || url.username || url.password) return null;
    const realms = JSON.parse(config);
    if (!realms || typeof realms !== 'object' || Array.isArray(realms) || !Object.hasOwn(realms,origin)) return null;
    const realm = realms[origin];
    if (!realm || typeof realm !== 'object' || Array.isArray(realm)
        || !canonicalRpId(realm.rpId,url.hostname) || !canonicalPublicKey(realm.serverPublicKey)) return null;
    return Object.freeze({origin,rpId:realm.rpId,serverPublicKey:realm.serverPublicKey});
  } catch {
    return null;
  }
}
export function resolveWalletOrigin({hosted,sharedAccounts,realmConfig,currentOrigin,legacyHostedOrigin,localOrigin}) {
  // Non-account and local modes retain their previous exact-origin rule;
  // an account realm map cannot broaden those modes.
  if (!hosted) return localOrigin;
  if (!sharedAccounts) return legacyHostedOrigin || 'https://wallet.lotus.net';
  // A malformed or unmatched account realm MUST NOT fall back to production,
  // even if the legacy override names the currently visited origin.
  return selectWalletAccountRealm(realmConfig,currentOrigin)?.origin ?? null;
}
