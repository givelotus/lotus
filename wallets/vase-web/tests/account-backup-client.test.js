import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createBackupClient,BackupServiceError} from '../src/account-backup-client.js';
const accountId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const scope={AccountID:accountId,WalletID:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',ProfileID:'lotus-test',
  ChainID:'12'.repeat(32),Genesis:'34'.repeat(32),Checkpoint:'56'.repeat(32)};
const chain={ProfileID:scope.ProfileID,ChainID:scope.ChainID,Genesis:scope.Genesis,Checkpoint:scope.Checkpoint};
const identity={accountId,credentialEpoch:3};
const result={scope,revision:2,credentialEpoch:3,envelope:{Version:1}};
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
test('backup requests use separate scoped bearer and never account cookies',async()=>{
  const observed=[];
  const authority={assertion:async scopes=>{
    observed.push(scopes); return {...identity,token:'fixture-not-a-live-token'};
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
  assert.deepEqual(observed,[['wallet-backup:read'],['wallet-backup:read'],['wallet-backup:read'],['wallet-backup:write'],['wallet-backup:delete']]);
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
  const mismatch=createBackupClient({assertion:async()=>({...identity,credentialEpoch:4,token:'fixture'})},identity,chain,{
    fetchImpl:async()=>{throw new Error('must not send');}});
  await assert.rejects(mismatch.get(scope),/credentials changed/);
  const api=createBackupClient({assertion:async()=>({...identity,token:'fixture'})},identity,chain,{fetchImpl:async()=>json({...result,
    scope:{...scope,WalletID:'cccccccc-cccc-4ccc-cccc-cccccccccccc'}})});
  await assert.rejects(api.get(scope),/different wallet/);
  await assert.rejects(api.put({...scope,AccountID:'cccccccc-cccc-4ccc-cccc-cccccccccccc'},1,result.envelope),/different account/);
  await assert.rejects(api.get({...scope,Genesis:'00'.repeat(32)}),/different account or network/);
});
test('no stale CAS retry and backup failure does not disclose server text',async()=>{
  let attempts=0;
  const api=createBackupClient({assertion:async()=>({...identity,token:'fixture'})},identity,chain,{fetchImpl:async()=>{
    attempts++;
    return new Response('untrusted server diagnostic',{status:409});
  }});
  await assert.rejects(api.put(scope,1,result.envelope),err=>err instanceof BackupServiceError&&err.status===409&&!err.message.includes('diagnostic'));
  assert.equal(attempts,1);
});
