// Browser boundary for the separate encrypted Vase backup service. All paths
// are same-origin, bearer-only, and never cached. Authority/session cookies
// are deliberately omitted. The caller retains custody of wrapping keys.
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
    super(({401:'Sign in again to use account backups.',403:'Authenticate again to authorize this backup action.',
      404:'No encrypted backup exists.',409:'The backup changed on another device. Do not overwrite it.',
      410:'This server backup was deleted.',503:'The backup service is unavailable.'})[status] || 'The backup request could not be completed.');
    this.status = status;
  }
}
export function createBackupClient(authority, identity, chain, {fetchImpl = globalThis.fetch} = {}) {
  async function request(action, path, method='GET', body) {
    const assertion = await authority.assertion([actionScope[action]]);
    if (assertion.accountId !== identity.accountId || assertion.credentialEpoch !== identity.credentialEpoch
        || typeof assertion.token !== 'string' || !assertion.token || /[\r\n]/.test(assertion.token)) {
      throw new Error('Account credentials changed. Sign in again.');
    }
    let response;
    try {
      response = await fetchImpl(path, { method, cache:'no-store', credentials:'omit', redirect:'error',
        headers:{Authorization:'Bearer '+assertion.token,...(body && {'Content-Type':'application/json'})},
        ...(body && {body:JSON.stringify(body)}) });
    } catch { throw new Error('The encrypted backup service is unavailable.'); }
    if (!response.ok) throw new BackupServiceError(response.status);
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
    async qualify() {
      const data = await request('profiles','/api/v1/backup-profiles');
      if (!Array.isArray(data.profiles) || !data.profiles.some(item => matchWalletChain(item,chain))) {
        throw new Error('This network is not qualified for account backups.');
      }
    },
    async listAllScopes() {
      const data=await request('list','/api/v1/backups');
      if(!Array.isArray(data.backups))throw new Error('The backup list is invalid.');
      return data.backups.map(item=>{
        const scope=validateWalletScope(item?.scope);
        if(scope.AccountID!==identity.accountId || !Number.isSafeInteger(item.revision)||item.revision<1 || typeof item.deleted!=='boolean') throw new Error('Invalid account backup list.');
        return item;
      });
    },
    async list() {
      const data = await request('list','/api/v1/backups');
      if (!Array.isArray(data.backups)) throw new Error('The backup list is invalid.');
      // Other qualified networks may be present, but no data from them can be used.
      return data.backups.filter(item => item?.scope?.AccountID === identity.accountId && matchWalletChain(item.scope,chain))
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
