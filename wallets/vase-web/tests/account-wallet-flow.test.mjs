// Real envelope/local-storage implementation with deterministic synthetic
// authority+transport fixtures. The separate integrated browser suite exercises
// the actual auth and backup HTTP services; this test isolates UI transition
// and failure ordering without making network requests.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'vite';
import registry from '../../../docs/lotus-v2/network-profiles/v1.json' with {type:'json'};
const profileId=registry.active_profiles.testnet;
const profile=registry.profiles[profileId];
const chain={ProfileID:profileId,ChainID:profile.signing_chain_id_hex,Genesis:profile.genesis_chronik_hex,Checkpoint:profile.block_1_rpc_hex};
const accountId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const oldId='11111111-1111-4111-a111-111111111111';
const newId='22222222-2222-4222-a222-222222222222';
const auth={accountId,credentialId:oldId,keyEpoch:1,credentialEpoch:1,exportKey:new Uint8Array(64).fill(7)};
const future={accountId,credentialId:newId,keyEpoch:1,credentialEpoch:2,exportKey:new Uint8Array(64).fill(8)};
function localStorageFixture(){
 const all=new Map();
 return {getItem:k=>all.get(k)??null,setItem:(k,v)=>all.set(k,String(v)),removeItem:k=>all.delete(k),clear:()=>all.clear()};
}
test('wallet backup, clean-device restoration and staged rotation preserve identity',async()=>{
 const server=await createServer({configFile:'vite.live.config.js',server:{middlewareMode:true,watch:null},appType:'custom'});
 const originalFetch=globalThis.fetch;
 const originalStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 Object.defineProperty(globalThis,'localStorage',{value:localStorageFixture(),configurable:true,writable:true});
 const records=new Map();
 let epoch=1, currentCredential=oldId,activated=false,failWrite=false;
 const passkeyId='33333333-3333-4333-a333-333333333333';
 const passkeySecret=new Uint8Array(32).fill(5);
 let passkeySupported=false;
 const logs=[];
 const authority={
  assertion:async()=>({token:'synthetic',accountId,credentialEpoch:epoch}),
  account:async()=>({accountId,credentialEpoch:epoch,opaqueCredentialId:currentCredential}),
  listPasskeys:async()=>passkeySupported?[{credentialId:passkeyId}]:[],
  registerPasskey:async()=>({accountId,credentialEpoch:epoch,credentialId:passkeyId,publicCredentialId:'YQ',keyEpoch:1,...(passkeySupported?{prfKey:passkeySecret.slice()}: {})}),
  evaluatePasskeyPRF:async()=>undefined,
  prepareOpaqueRegistration:async()=>({...future,exportKey:future.exportKey.slice(),activate:async()=>{
    assert.equal([...records.values()].every(record=>record.envelope.Wraps.some(w=>w.CredentialID===newId)),true,'every backup has a candidate wrap before activation');
    activated=true;epoch=2;currentCredential=newId;logs.push('activate');
  }}),
  loginOpaque:async()=>({...future,exportKey:future.exportKey.slice()}),
 };
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=async(path,options)=>{
  if(path==='/api/v1/backup-profiles')return json({profiles:[chain]});
  if(path==='/api/v1/backups')return json({backups:[...records.values()].map(({envelope,...record})=>({...record,deleted:false}))});
  if(!path.startsWith('/api/v1/backups/'))throw new Error('Unexpected fixture route');
  const walletId=path.split('/').at(-1);
  const existing=records.get(walletId);
  if(options.method==='GET')return existing?json(existing):json({},404);
  if(options.method==='PUT'){
    if(failWrite)return json({},503);
    const body=JSON.parse(options.body);
    assert.equal(body.consent,true);
    if(body.expectedRevision!==(existing?.revision??0))return json({},409);
    const record={scope:{...chain,WalletID:walletId,AccountID:accountId},revision:body.expectedRevision+1,
      credentialEpoch:epoch,envelope:body.envelope};
    records.set(walletId,record);logs.push('put');
    return json(record);
  }
  throw new Error('Unexpected fixture method');
 };
 try{
  const flow=await server.ssrLoadModule('/src/account-wallet-flow.js');
  const local=await server.ssrLoadModule('/src/account-wallet-local.js');
  const credential=flow.walletCredential(auth,'opaque-export');
  const base={auth,credential,authority,chain,checkpoint:chain.Checkpoint,ensureCurrent:()=>{}};
  const opened=await flow.openAccountWallet({...base,action:'create'});
  const seed=opened.seed.slice();
  flow.clearUnlocked(opened);
  const first=local.inspectAccountWallet(chain.Checkpoint);
  assert.equal(first.revision,0);
  assert.equal(records.size,0,'new wallets are not backed up without consent');
  await assert.rejects(flow.manageAccountWallet({...base,action:'backup',seed}),/Choose to back up/);
  assert.equal(await flow.manageAccountWallet({...base,action:'backup',seed,confirm:true}),1);
  const backed=local.inspectAccountWallet(chain.Checkpoint);
  assert.equal(backed.revision,1);
  globalThis.localStorage=localStorageFixture();
  const restored=await flow.openAccountWallet({...base,action:'restore',selected:records.get(first.scope.WalletID)});
  assert.deepEqual(restored.seed,seed);
  flow.clearUnlocked(restored);
  assert.equal(local.inspectAccountWallet(chain.Checkpoint).scope.WalletID,first.scope.WalletID);

  // An unavailable backup service must not activate the new credential.
  failWrite=true;
  await assert.rejects(flow.manageAccountWallet({...base,action:'change-password',seed,confirm:true,newPassword:'synthetic-new-password',email:'fixture@example.test'}),/unavailable/);
  assert.equal(activated,false);
  assert.ok(local.inspectAccountWallet(chain.Checkpoint).envelope.Wraps.some(w=>w.CredentialID===oldId));
  failWrite=false;
  const status=await flow.manageAccountWallet({...base,action:'change-password',seed,confirm:true,newPassword:'synthetic-new-password',email:'fixture@example.test'});
  assert.match(status,/password changed/);
  assert.equal(activated,true);
  assert.equal(logs.at(-1),'activate');
  const current=local.inspectAccountWallet(chain.Checkpoint);
  const newerBase={...base,auth:future,credential:flow.walletCredential(future,'opaque-export')};
  const beforeUnsupported=JSON.stringify(local.inspectAccountWallet(chain.Checkpoint));
  assert.match(await flow.manageAccountWallet({...newerBase,action:'enroll-passkey',seed}),/sign-in only/);
  assert.equal(JSON.stringify(local.inspectAccountWallet(chain.Checkpoint)),beforeUnsupported);
  passkeySupported=true;
  assert.match(await flow.manageAccountWallet({...newerBase,action:'enroll-passkey',seed}),/unlock is set up/);
  assert.equal(local.inspectAccountWallet(chain.Checkpoint).passkeyCredentials[0].credentialId,passkeyId);
  const passkeyAuth={accountId,credentialEpoch:2,credentialId:passkeyId,keyEpoch:1,prfKey:passkeySecret.slice()};
  const passkeyOpened=await flow.openAccountWallet({...base,auth:passkeyAuth,credential:flow.walletCredential(passkeyAuth,'webauthn-prf'),action:'unlock'});
  assert.deepEqual(passkeyOpened.seed,seed);flow.clearUnlocked(passkeyOpened);
  assert.equal(await flow.manageAccountWallet({...newerBase,action:'backup',seed,confirm:true}),3);
  const latest=records.get(first.scope.WalletID);
  assert.equal(latest.envelope.Wraps.some(w=>w.CredentialID===oldId),false,'retired OPAQUE wrappers are not re-uploaded');
  assert.equal(latest.envelope.Wraps.some(w=>w.CredentialID===passkeyId),true);

  const reopened=await flow.openAccountWallet({...newerBase,action:'unlock'});
  assert.deepEqual(reopened.seed,seed);
  flow.clearUnlocked(reopened);seed.fill(0);
  assert.equal(current.scope.WalletID,first.scope.WalletID);
 }finally{
  globalThis.fetch=originalFetch;
  if(originalStorage)Object.defineProperty(globalThis,'localStorage',originalStorage);
  else delete globalThis.localStorage;
  await server.close();
 }
});
