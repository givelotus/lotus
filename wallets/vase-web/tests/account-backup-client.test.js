import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createBackupClient,createBackupAssertionPool,createBackupRequestPacer,BackupServiceError} from '../src/account-backup-client.js';
const accountId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const scope={AccountID:accountId,WalletID:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',ProfileID:'lotus-test',
  ChainID:'12'.repeat(32),Genesis:'34'.repeat(32),Checkpoint:'56'.repeat(32)};
const chain={ProfileID:scope.ProfileID,ChainID:scope.ChainID,Genesis:scope.Genesis,Checkpoint:scope.Checkpoint};
const identity={accountId,credentialEpoch:3};
const sessionId='dddddddd-dddd-4ddd-dddd-dddddddddddd';
const account={...identity,sessionId};
const assertion=(token='fixture')=>({...account,token,expiresAt:new Date(Date.now()+300_000).toISOString()});
const owner={account:async()=>account,assertion:async()=>assertion()};
const result={scope,revision:2,credentialEpoch:3,envelope:{Version:1}};
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
test('backup requests use separate scoped bearer and never account cookies',async()=>{
  const observed=[];
  const authority={account:owner.account,assertion:async scopes=>{
    observed.push(scopes); return assertion('fixture-not-a-live-token');
  }};
  const calls=[];
  const api=createBackupClient(authority,identity,chain,{fetchImpl:async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/backup-profiles'))return json({profiles:[chain]});
    if(url.endsWith('/backups'))return json({backups:[{...result,deleted:false}]});
    if(options.method==='DELETE')return json({...result,revision:3,deleted:true});
    return json(result);
  }});
  await api.qualify();
  assert.equal((await api.list())[0].scope.WalletID,scope.WalletID);
  assert.equal((await api.get(scope)).revision,2);
  assert.equal((await api.put(scope,1,result.envelope)).revision,2);
  assert.equal((await api.delete(scope,2)).deleted,true);
  assert.deepEqual(observed,[['wallet-backup:read'],['wallet-backup:write'],['wallet-backup:delete']]);
  for(const {options} of calls){
    assert.equal(options.credentials,'omit');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fixture-not-a-live-token');
  }
  const put=JSON.parse(calls[3].options.body);
  assert.deepEqual(put,{expectedRevision:1,envelope:result.envelope,consent:true});
  assert.deepEqual(JSON.parse(calls[4].options.body),{expectedRevision:2,confirm:true});
});
test('wrong subject, epoch, network or returned record cannot authorize restore or overwrite',async()=>{
  const mismatch=createBackupClient({account:owner.account,assertion:async()=>({...assertion(),credentialEpoch:4})},identity,chain,{
    fetchImpl:async()=>{throw new Error('must not send');}});
  await assert.rejects(mismatch.get(scope),/credentials or session changed/);
  const api=createBackupClient(owner,identity,chain,{fetchImpl:async()=>json({...result,
    scope:{...scope,WalletID:'cccccccc-cccc-4ccc-cccc-cccccccccccc'}})});
  await assert.rejects(api.get(scope),/different wallet/);
  await assert.rejects(api.put({...scope,AccountID:'cccccccc-cccc-4ccc-cccc-cccccccccccc'},1,result.envelope),/different account/);
  await assert.rejects(api.get({...scope,Genesis:'00'.repeat(32)}),/different account or network/);
});
test('no stale CAS retry and backup failure does not disclose server text',async()=>{
  let attempts=0;
  const api=createBackupClient(owner,identity,chain,{fetchImpl:async()=>{
    attempts++;
    return new Response('untrusted server diagnostic',{status:409});
  }});
  await assert.rejects(api.put(scope,1,result.envelope),err=>err instanceof BackupServiceError&&err.status===409&&!err.message.includes('diagnostic'));
  assert.equal(attempts,1);
});

test('scope pool shares only one authenticated operation, refreshes near expiry and clears on session switch',async()=>{
  let wall=1_000_000,monotonic=0,issued=0,currentSession=sessionId;
  const authority={
    account:async()=>({...identity,sessionId:currentSession}),
    assertion:async()=>({...identity,sessionId:currentSession,token:'token-'+(++issued),expiresAt:new Date(wall+300_000).toISOString()}),
  };
  const pool=createBackupAssertionPool(authority,identity,{clock:()=>wall,monotonicClock:()=>monotonic});
  const [first,parallel]=await Promise.all([pool.get('wallet-backup:read'),pool.get('wallet-backup:read')]);
  assert.equal(first,parallel);
  assert.equal(issued,1);
  assert.equal(await pool.get('wallet-backup:write'),'token-2');
  assert.equal(await pool.get('wallet-backup:read'),first);
  // A backwards wall-clock jump must not extend local lifetime.
  monotonic+=286_000;
  wall-=60_000;
  assert.equal(await pool.get('wallet-backup:read'),'token-3');
  // Same account and epoch, but a distinct host-side session.
  currentSession='eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';
  await assert.rejects(pool.get('wallet-backup:read'),/session changed/);
  currentSession=sessionId;
  await assert.rejects(pool.get('wallet-backup:read'),/session changed/);
  assert.equal(issued,3);
});
test('401 and rate backpressure close cached assertions with no automatic request retry',async()=>{
  for(const status of [401,403,429]) {
    let attempts=0;
    const api=createBackupClient(owner,identity,chain,{fetchImpl:async()=>{attempts++;return new Response(null,{status});}});
    await assert.rejects(api.get(scope),err=>err instanceof BackupServiceError&&err.status===status);
    await assert.rejects(api.get(scope),/session changed/);
    assert.equal(attempts,1);
  }
});

test('rotation pacing serializes requests across clients and checks cancellation after a wait',async()=>{
  let now=0,cancelled=false;
  const pacer=createBackupRequestPacer({clock:()=>now,sleep:async ms=>{now+=ms;},check:()=>{
    if(cancelled)throw new Error('cancelled');
  }});
  const starts=[];
  const pool=createBackupAssertionPool(owner,identity);
  const opts={assertionPool:pool,requestPacer:pacer,fetchImpl:async()=>{
    starts.push(now);
    return json(result);
  }};
  const first=createBackupClient(owner,identity,chain,opts);
  const second=createBackupClient(owner,identity,chain,opts);
  await first.get(scope);
  await Promise.all([first.get(scope),second.get(scope),second.get(scope)]);
  assert.deepEqual(starts,[0,260,520,780]);
  cancelled=true;
  await assert.rejects(second.get(scope),/cancelled/);
  assert.equal(starts.length,4);
  pool.clear();
});
