// Browser boundary for the separate encrypted Vase backup service. All paths
// use canonical `/api/v1/backups*` endpoints, bearer-only, and never cached.
// Authority/session cookies are deliberately omitted. The caller retains custody of wrapping keys.
import { sanitizeVaseServerOrigin } from './server-config.js';
const actionScope = {
  list: 'wallet-backup:read', profiles: 'wallet-backup:read', get: 'wallet-backup:read',
  put: 'wallet-backup:write', delete: 'wallet-backup:delete',
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const profile = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const digest = /^[a-f0-9]{64}$/;
const scopeFields = ['AccountID', 'WalletID', 'ProfileID', 'ChainID', 'Genesis', 'Checkpoint'];
const chainFields = scopeFields.slice(2);
export function sameWalletScope(a, b) {
  return Boolean(a && b && scopeFields.every(field => a[field] === b[field]));
}
export function validateWalletScope(scope) {
  if (!scope || !uuid.test(scope.AccountID) || !uuid.test(scope.WalletID) || !profile.test(scope.ProfileID)
      || !['ChainID','Genesis','Checkpoint'].every(key => digest.test(scope[key]))) {
    throw new Error('Invalid account wallet identity.');
  }
  return Object.fromEntries(scopeFields.map(field => [field,scope[field]]));
}
export function matchWalletChain(scope, chain) {
  return chainFields.every(field => scope[field] === chain[field]);
}
function assertSummary(value, accountId, chain) {
  const scope = validateWalletScope(value?.scope);
  if (scope.AccountID !== accountId || !matchWalletChain(scope, chain)
      || !Number.isSafeInteger(value.revision) || value.revision < 1
      || !Number.isSafeInteger(value.credentialEpoch) || value.credentialEpoch < 1
      || (value.deleted !== undefined && typeof value.deleted !== 'boolean')) {
    throw new Error('The backup service returned an invalid wallet identity or revision.');
  }
  return value;
}
function recordPath(scope) {
  validateWalletScope(scope);
  return '/api/v1/backups/' + encodeURIComponent(scope.ProfileID) + '/' + encodeURIComponent(scope.WalletID);
}
export class BackupServiceError extends Error {
  constructor(status) {
    super(({401:'Sign in again to use account backups.',403:'Authenticate again to authorize this backup action.',429:'The account service is temporarily rate limited. Wait before trying again.',
      404:'No encrypted backup exists.',409:'The backup changed on another device. Do not overwrite it.',
      410:'This server backup was deleted.',503:'The backup service is unavailable.'})[status] || 'The backup request could not be completed.');
    this.status = status;
  }
}
// An operation may traverse every wallet in an account. Requesting a new
// assertion for each read/write would exhaust the authority's bounded active
// token quota. Pool only exact-scope assertions in memory for this authenticated
// operation, never share across a new login, and verify the current authority
// cookie session before each reuse. The backup service still introspects every
// bearer online, including revocation and current credential state.
export function createBackupAssertionPool(authority, identity, {
  clock = Date.now, monotonicClock = () => globalThis.performance.now(),
} = {}) {
  const cached = new Map();
  const pending = new Map();
  let sessionId = null;
  let closed = false;
  let generation = 0;
  function clear() {
    generation++;
    cached.clear();
    pending.clear();
    sessionId = null;
    closed = true;
  }
  function changed() {
    clear();
    return new Error('Account credentials or session changed. Sign in again.');
  }
  function check(identityResponse) {
    if (closed || identityResponse?.accountId !== identity.accountId
        || identityResponse.credentialEpoch !== identity.credentialEpoch
        || typeof identityResponse.sessionId !== 'string' || !uuid.test(identityResponse.sessionId)
        || (identity.sessionId && identity.sessionId !== identityResponse.sessionId)
        || (sessionId !== null && sessionId !== identityResponse.sessionId)) {
      throw changed();
    }
    sessionId = identityResponse.sessionId;
  }
  function usable(assertion) {
    return assertion && assertion.expiresAt - clock() > 10_000 && assertion.localDeadline - monotonicClock() > 0;
  }
  async function get(scope) {
    if (closed || !Object.values(actionScope).includes(scope)) throw changed();
    let account;
    try { account = await authority.account(); }
    catch (failure) { clear(); throw failure; }
    check(account);
    const existing = cached.get(scope);
    if (usable(existing)) return existing.token;
    cached.delete(scope);
    const before = generation;
    let issued = pending.get(scope);
    if (!issued) {
      issued = (async () => {
        try {
          const result = await authority.assertion([scope]);
          if (closed || before !== generation) throw changed();
          check(result);
          const expiry = typeof result.expiresAt === 'string' ? Date.parse(result.expiresAt) : NaN;
          const deadline = monotonicClock() + Math.min(285_000, expiry - clock() - 10_000);
          const assertion = { token: result.token, expiresAt: expiry, localDeadline: deadline };
          if (typeof assertion.token !== 'string' || !assertion.token || /[\r\n]/.test(assertion.token)
              || !Number.isFinite(expiry) || !usable(assertion)) throw changed();
          cached.set(scope, assertion);
          return assertion;
        } catch (failure) { clear(); throw failure; }
      })();
      pending.set(scope, issued);
    }
    try {
      const result = await issued;
      if (closed || generation !== before || !usable(result)) throw changed();
      return result.token;
    } finally {
      if (pending.get(scope) === issued) pending.delete(scope);
    }
  }
  return Object.freeze({ get, clear, matches: (owner, account) => owner === authority && account === identity });
}
// The verified-account backup budget is 5 requests/second, burst 20.
// Account-wide rotation deliberately uses at most four request starts per
// second and does not depend on idle burst capacity. One pacer is shared
// across preflight, all profile clients, writes and explicit readback. It
// never retries denied or ambiguous mutations.
export function createBackupRequestPacer({
  clock = () => globalThis.performance.now(),
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  check = () => {},
} = {}) {
  // A small scheduling margin preserves a full 250 ms between actual fetch
  // starts even when browser dispatch overhead varies.
  const minimumInterval = 260;
  let nextStartAt = -Infinity;
  let tail = Promise.resolve();
  return Object.freeze({
    run(action) {
      const turn = tail.then(async () => {
        check();
        // Recheck after waking: browsers can suspend a timer in background
        // tabs, and early timer delivery must not shrink the interval.
        for (;;) {
          const remaining = nextStartAt - clock();
          if (remaining <= 0) break;
          await sleep(Math.ceil(remaining));
          check();
        }
        check();
        // Invoke the fetch in this very turn and anchor the interval after
        // dispatch, rather than resolving a timer and leaving a scheduling
        // gap before the caller's fetch. A delayed dispatch must not bunch
        // the next request immediately behind it.
        let dispatched;
        try { dispatched = action(); }
        finally { nextStartAt = clock() + minimumInterval; }
        return dispatched;
      });
      // A cancelled turn does not poison the queue. Later turns still have
      // their own guards and cannot turn cancellation into another request.
      tail = turn.catch(() => {});
      return turn;
    },
  });
}
export function createBackupClient(authority, identity, chain, {fetchImpl = globalThis.fetch, assertionPool, requestPacer, serverOrigin} = {}) {
  const pool = assertionPool ?? createBackupAssertionPool(authority, identity);
  if (!pool.matches(authority,identity)) throw new Error('Invalid account assertion scope.');
  let basePrefix = '';
  if (serverOrigin !== undefined && serverOrigin !== null && String(serverOrigin).trim() !== '') {
    const clean = sanitizeVaseServerOrigin(String(serverOrigin));
    if (!clean) throw new Error('Invalid backup server origin.');
    basePrefix = clean;
  }

  async function request(action, path, method='GET', body) {
    const token = await pool.get(actionScope[action]);
    const url = basePrefix ? `${basePrefix}${path}` : path;
    const dispatch = async () => {
      try {
        return await fetchImpl(url, { method, cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(20_000),
          headers:{Authorization:'Bearer '+token,...(body && {'Content-Type':'application/json'})},
          ...(body && {body:JSON.stringify(body)}) });
      } catch { throw new Error('The encrypted backup service is unavailable.'); }
    };
    const response = requestPacer ? await requestPacer.run(dispatch) : await dispatch();
    if (!response.ok) {
      if ([401,403,429].includes(response.status)) pool.clear();
      throw new BackupServiceError(response.status);
    }
    try { return await response.json(); } catch { throw new Error('The encrypted backup response is invalid.'); }
  }
  function scoped(scope) {
    validateWalletScope(scope);
    if (scope.AccountID !== identity.accountId || !matchWalletChain(scope,chain)) throw new Error('This wallet belongs to a different account or network.');
    return recordPath(scope);
  }
  function validated(value, scope) {
    const record = assertSummary(value,identity.accountId,chain);
    if (!sameWalletScope(record.scope,scope)) throw new Error('The encrypted backup belongs to a different wallet.');
    return record;
  }
  return {
    close() { if (!assertionPool) pool.clear(); },
    async qualify() {
      const data = await request('profiles','/api/v1/backup-profiles');
      if (!Array.isArray(data.profiles) || !data.profiles.some(item => matchWalletChain(item,chain))) {
        throw new Error('This network is not qualified for account backups.');
      }
    },
    async listAllScopes() {
      const data=await request('list','/api/v1/backups');
      if(!Array.isArray(data.backups)||data.backups.length>128)throw new Error('The backup list is invalid.');
      return data.backups.map(item=>{
        const scope=validateWalletScope(item?.scope);
        if(scope.AccountID!==identity.accountId || !Number.isSafeInteger(item.revision)||item.revision<1 || typeof item.deleted!=='boolean') throw new Error('Invalid account backup list.');
        return item;
      });
    },
    async list() {
      const data = await request('list','/api/v1/backups');
      if (!Array.isArray(data.backups)||data.backups.length>128) throw new Error('The backup list is invalid.');
      // Other qualified networks may be present, but no data from them can be used.
      for(const item of data.backups) {
        const scope=validateWalletScope(item?.scope);
        if(scope.AccountID!==identity.accountId)throw new Error('Invalid account backup list.');
      }
      return data.backups.filter(item => matchWalletChain(item.scope,chain))
        .map(item => assertSummary(item,identity.accountId,chain));
    },
    async get(scope) { return validated(await request('get', scoped(scope)),scope); },
    async put(scope,expectedRevision,envelope) {
      if (!Number.isSafeInteger(expectedRevision)||expectedRevision<0||!envelope) throw new Error('Invalid backup revision.');
      const record=validated(await request('put',scoped(scope),'PUT',{expectedRevision,envelope,consent:true}),scope);
      if (record.revision!==expectedRevision+1 || record.deleted) throw new Error('The backup revision did not advance as expected.');
      return record;
    },
    async delete(scope,expectedRevision) {
      if (!Number.isSafeInteger(expectedRevision)||expectedRevision<1) throw new Error('No backup revision to delete.');
      const record=validated(await request('delete',scoped(scope),'DELETE',{expectedRevision,confirm:true}),scope);
      if(record.revision!==expectedRevision+1 || !record.deleted) throw new Error('The backup deletion was not verified.');
      return record;
    },
  };
}
