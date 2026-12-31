// Real envelope/local-storage implementation with deterministic synthetic
// authority+transport fixtures. The separate integrated browser suite exercises
// the actual auth and backup HTTP services; this test isolates UI transition
// and failure ordering without making network requests.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import { startVite } from './vite-server.mjs';
import registry from '../../../docs/lotus/network-profiles/v1.json' with {type:'json'};
// The testnet that the reset replaced. Its backups name one chain instance.
const profileId='lotus-public-testnet-2';
const profile=registry.profiles[profileId];
// Every scenario runs twice. A network-bound backup names the network only and
// is kept locally in the slot of whichever chain is being served: here a reset
// testnet whose block 1 no registry records. A chain-bound backup is the older
// form, stored in the slot of the one chain it names.
const anyChain='0'.repeat(64);

test('a passkey from the old testnet cannot restore its backup on the reset network', async t => {
 const server = await startVite();
 const originalFetch = globalThis.fetch;
 const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
 const storage = new Map();
 Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{
   getItem:key => storage.get(key) ?? null, setItem:(key,value) => storage.set(key,value),
 } });
 t.after(async () => {
   globalThis.fetch = originalFetch;
   if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
   else delete globalThis.localStorage;
   await server.close();
 });
 const flow = await server.ssrLoadModule('/src/account-wallet-flow.js');
 const envelope = await server.ssrLoadModule('/src/account-wallet-envelope.js');
 const local = await server.ssrLoadModule('/src/account-wallet-local.js');
 const binding = await server.ssrLoadModule('/src/account-backup-network.js');
 const vault = await server.ssrLoadModule('/src/vault.js');
 const resetProfile = registry.profiles[registry.signing_profiles.testnet];
 const currentChain = binding.networkBackupChain(resetProfile);
 const oldChain = binding.networkBackupChain(profile);
 const accountId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
 const sessionId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
 const auth = { accountId, sessionId, credentialEpoch:1 };
 const password = { kind:'opaque-export', credentialId:'11111111-1111-4111-a111-111111111111',
   keyEpoch:1, secret:new Uint8Array(64).fill(7) };
 const passkey = { kind:'webauthn-prf', credentialId:'22222222-2222-4222-a222-222222222222',
   keyEpoch:1, secret:new Uint8Array(32).fill(3) };
 const seed = new Uint8Array(32).fill(9);
 const makeScope = async chain => {
   const scope = { AccountID:accountId, ...chain };
   return { ...scope, WalletID:await envelope.deriveAccountWalletId(scope, seed) };
 };
 const oldScope = await makeScope(oldChain);
 const resetScope = await makeScope(currentChain);
 assert.notEqual(resetScope.WalletID, oldScope.WalletID);
 assert.equal(binding.belongsToPreviousTestnet(oldScope, currentChain), true);
 assert.equal(binding.belongsToPreviousTestnet(oldScope, oldChain), false);
 assert.equal(binding.belongsToPreviousTestnet({ ...oldScope, ProfileID:'lotus-mainnet' }, currentChain), false);
 const initial = await envelope.createWalletEnvelope(oldScope, seed, password);
 const unlocked = await envelope.unlockWalletEnvelope(oldScope, initial, password);
 const sealed = await envelope.enrollWalletWrap(oldScope, initial, unlocked, passkey);
 flow.clearUnlocked(unlocked);
 flow.clearUnlocked(await envelope.unlockWalletEnvelope(oldScope, sealed, passkey));
 await assert.rejects(envelope.unlockWalletEnvelope(resetScope, sealed, passkey));

 const legacySlot = profile.block_1_rpc_hex;
 const resetSlot = '41' + '8b'.repeat(31);
 let summaries = [{ scope:oldScope, revision:1, deleted:false }];
 const authority = {
   account:async () => auth,
   assertion:async () => ({ ...auth, token:'fixture', expiresAt:new Date(Date.now()+60_000).toISOString() }),
 };
 const requests = [];
 globalThis.fetch = async (url) => {
   requests.push(url);
   if (url === '/api/v1/backup-profiles') return Response.json({ profiles:[currentChain, oldChain] });
   if (url === '/api/v1/backups') return Response.json({ backups:summaries });
   assert.fail('A retired backup must never be fetched or modified');
 };
 assert.deepEqual(await flow.inspectCloudWallets(authority, auth, currentChain), { backups:[], previousTestnet:true });
 assert.deepEqual(await flow.inspectCloudWallets(authority, auth, oldChain), { backups:summaries, previousTestnet:false });
 const resetError = { message: binding.resetTestnetBackupMessage };
 requests.length = 0;
 await assert.rejects(flow.openAccountWallet({ action:'restore', auth, credential:passkey, authority,
   chain:currentChain, checkpoint:resetSlot, selected:summaries[0], ensureCurrent:() => {} }), resetError);
 assert.deepEqual(requests, []);
 assert.equal(local.inspectAccountWallet(resetSlot), null);

 // The old local slot also explains the failure if there was no cloud copy.
 summaries = [];
 flow.clearUnlocked(await local.saveAccountWallet(oldScope, sealed, passkey, {
   slot:legacySlot, expected:null, revision:0, synced:false,
 }));
 assert.deepEqual(await flow.inspectCloudWallets(authority, auth, currentChain), { backups:[], previousTestnet:true });
 assert.equal(local.inspectAccountWallet(legacySlot).scope.WalletID, oldScope.WalletID);
 const filePassword = 'only a local fixture';
 (await vault.openVault(legacySlot, filePassword, 'create')).fill(0);
 const file = vault.backup(legacySlot);
 await assert.rejects(vault.openVault(resetSlot, filePassword, 'restore', file, { chainId:currentChain.ChainID }), resetError);
 await assert.rejects(vault.openVault(resetSlot, 'invalid password', 'restore', file, { chainId:currentChain.ChainID }),
   /Check your password and backup file/);
 assert.equal(vault.vaultStatus(resetSlot), 'create');
 assert.equal(vault.vaultStatus(resetSlot, { chainId:currentChain.ChainID }), 'create');
});

test('pre-reset testnet local vault in localStorage never triggers Wallet storage changed trap on new testnet', async t => {
 const server = await startVite();
 const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
 const storage = new Map();
 Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{
   get length() { return storage.size; },
   key(index) { return [...storage.keys()][index] ?? null; },
   getItem:key => storage.get(key) ?? null,
   setItem:(key,value) => storage.set(key, String(value)),
   removeItem:key => storage.delete(key),
   clear:() => storage.clear(),
 } });
 t.after(async () => {
   if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
   else delete globalThis.localStorage;
   await server.close();
 });
 const vault = await server.ssrLoadModule('/src/vault.js');
 const resetProfile = registry.profiles[registry.signing_profiles.testnet];
 const newTestnetChainId = resetProfile.signing_chain_id_hex;
 const newTestnetCheckpoint = resetProfile.block_1_rpc_hex;
 const oldTestnetCheckpoint = profile.block_1_rpc_hex;

 // Seed localStorage with a retired pre-reset testnet vault (vase-vault:1:<old_checkpoint>).
 const oldSeed = await vault.openVault(oldTestnetCheckpoint, 'old-testnet-password', 'create');
 oldSeed.fill(0);
 assert.ok(storage.has(`vase-vault:1:${oldTestnetCheckpoint}`), 'retired checkpoint writes to per-checkpoint key');
 assert.equal(storage.has('vase-vault:wallet:1'), false, 'retired checkpoint must not populate unified key');
 // Explicit queries against the retired checkpoint itself still work.
 assert.equal(vault.vaultStatus(oldTestnetCheckpoint), 'unlock');

 // On the new testnet checkpoint, vaultStatus returns 'create' BOTH with and without { chainId }.
 assert.equal(vault.vaultStatus(newTestnetCheckpoint), 'create');
 assert.equal(vault.vaultStatus(newTestnetCheckpoint, { chainId: newTestnetChainId }), 'create');

 // Creating a fresh wallet on the new testnet succeeds without throwing "Wallet storage changed".
 const created = await vault.openVault(
   newTestnetCheckpoint,
   'correct-horse-battery',
   'create',
   '',
   { chainId: newTestnetChainId },
 );
 assert.equal(created.length, 32);
 created.fill(0);
 assert.equal(vault.vaultStatus(newTestnetCheckpoint, { chainId: newTestnetChainId }), 'unlock');
 assert.equal(vault.vaultStatus(newTestnetCheckpoint), 'unlock');
});

const variants=[
  {name:'network-bound backup on a reset chain',slot:'42'+'8b'.repeat(29)+'0000',
    chain:{ProfileID:'lotus-testnet',ChainID:profile.signing_chain_id_hex,Genesis:anyChain,Checkpoint:anyChain}},
  {name:'chain-bound backup',slot:profile.block_1_rpc_hex,
    chain:{ProfileID:profileId,ChainID:profile.signing_chain_id_hex,Genesis:profile.genesis_chronik_hex,Checkpoint:profile.block_1_rpc_hex}},
];
for(const {name,chain,slot} of variants){
const accountId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const oldId='11111111-1111-4111-a111-111111111111';
const newId='22222222-2222-4222-a222-222222222222';
const auth={accountId,credentialId:oldId,keyEpoch:1,credentialEpoch:1,exportKey:new Uint8Array(64).fill(7)};
const future={accountId,credentialId:newId,keyEpoch:1,credentialEpoch:2,exportKey:new Uint8Array(64).fill(8)};
function localStorageFixture(){
 const all=new Map();
 return {getItem:k=>all.get(k)??null,setItem:(k,v)=>all.set(k,String(v)),removeItem:k=>all.delete(k),clear:()=>all.clear(),keys:()=>[...all.keys()]};
}
test(name+': wallet backup, clean-device restoration and staged rotation preserve identity',async t=>{
 const server=await startVite();
 const originalFetch=globalThis.fetch;
 const originalStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 Object.defineProperty(globalThis,'localStorage',{value:localStorageFixture(),configurable:true,writable:true});
 const records=new Map();
 let epoch=1, currentCredential=oldId,activated=false,failWrite=false,preparations=0,cancellations=0;
 let conflictRecovery=false,deleteCount=0,writeAttempts=0;
 let sessionId='dddddddd-dddd-4ddd-dddd-dddddddddddd',issued=0,issuedDuringRotation=0;
 const issuedTokens=new Map();
 let forceTimeout=false,rotationClock=0;
 // Advance a monotonic virtual clock for pacing instead of wall sleeping;
 // include actual AEAD/runtime overhead in the projected operation time.
 // The real server limiter starts with 20 tokens and replenishes 5/s.
 let virtualTime=0;
 const testStarted=performance.now();
 const pacedClock=()=>virtualTime+performance.now()-testStarted;
 let bucket={tokens:20,updatedAt:pacedClock()},rateDenied=0;
 const paceOptions={rotationClock:pacedClock,rotationPacing:{clock:pacedClock,sleep:async milliseconds=>{virtualTime+=milliseconds;}}};
 let paced=false,preparedAt=0,pendingElapsed=0;
 const pacedCalls=[];
 const passkeyId='33333333-3333-4333-a333-333333333333';
 const passkeySecret=new Uint8Array(32).fill(5);
 let passkeySupported=false;
 const logs=[];
 const authority={
  assertion:async scopes=>{
    assert.ok(issued<64,'simulated authority active token cap');
    const token='synthetic-'+(++issued);
    issuedTokens.set(token,{sessionId,epoch,scopes});
    if(preparations>1&&!activated)issuedDuringRotation++;
    return {token,accountId,sessionId,credentialEpoch:epoch,expiresAt:new Date(Date.now()+300_000).toISOString()};
  },
  account:async()=>({accountId,sessionId,credentialEpoch:epoch,opaqueCredentialId:currentCredential,authenticatedAt:new Date().toISOString()}),
  listPasskeys:async()=>passkeySupported?[{credentialId:passkeyId}]:[],
  registerPasskey:async()=>({accountId,credentialEpoch:epoch,credentialId:passkeyId,publicCredentialId:'YQ',keyEpoch:1,...(passkeySupported?{prfKey:passkeySecret.slice()}: {})}),
  evaluatePasskeyPRF:async()=>undefined,
  prepareOpaqueRegistration:async()=>{preparations++;preparedAt=pacedClock();if(forceTimeout)rotationClock+=166_000;return {...future,exportKey:future.exportKey.slice(),cancel:async()=>{cancellations++;},activate:async()=>{
    assert.equal([...records.values()].every(record=>record.envelope.Wraps.some(w=>w.CredentialID===newId)),true,'every backup has a candidate wrap before activation');
    pendingElapsed=pacedClock()-preparedAt;
    activated=true;epoch=2;currentCredential=newId;sessionId='eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';logs.push('activate');
  }}},
  loginOpaque:async()=>({...future,exportKey:future.exportKey.slice()}),
 };
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=async(path,options)=>{
  // Non-rotation setup/management calls happen with idle time between user
  // actions. The deterministic rate fixture covers every backup request in
  // each paced rotation, including preflight and write/readback.
  if(paced) {
    const now=pacedClock();
    bucket.tokens=Math.min(20,bucket.tokens+(now-bucket.updatedAt)*5/1000);
    bucket.updatedAt=now;
    if(bucket.tokens<1){rateDenied++;return json({},429);}
    bucket.tokens-=1;
    pacedCalls.push({now,prepared:preparations,method:options.method});
  }
  const token=options.headers.Authorization.slice('Bearer '.length);
  const live=issuedTokens.get(token);
  assert.ok(live&&live.sessionId===sessionId&&live.epoch===epoch,'server checks the bearer and live session on each request');
  const expectedScope=options.method==='PUT'?'wallet-backup:write':options.method==='DELETE'?'wallet-backup:delete':'wallet-backup:read';
  assert.deepEqual(live.scopes,[expectedScope]);
  if(path==='/api/v1/backup-profiles')return json({profiles:[chain]});
  if(path==='/api/v1/backups')return json({backups:[...records.values()].map(({envelope,corrupt,...record})=>({...record,deleted:record.deleted??false}))});
  if(!path.startsWith('/api/v1/backups/'))throw new Error('Unexpected fixture route');
  const walletId=path.split('/').at(-1);
  const existing=records.get(walletId);
  if(options.method==='GET'){
    if(!existing)return json({},404);
    if(existing.deleted)return json({scope:existing.scope,revision:existing.revision,deleted:true},410);
    if(existing.corrupt)return json({},503);
    return json(existing);
  }
  if(options.method==='PUT'){
    writeAttempts++;
    if(failWrite)return json({},503);
    const body=JSON.parse(options.body);
    assert.equal(body.consent,true);
    if(body.expectedRevision!==(existing?.revision??0))return json({},409);
    if(conflictRecovery){
      conflictRecovery=false;
      records.set(walletId,{...existing,revision:existing.revision+1});
      return json({},409);
    }
    if(existing?.corrupt&&!existing.deleted)return json({},503);
    const record={scope:{...chain,WalletID:walletId,AccountID:accountId},revision:body.expectedRevision+1,
      credentialEpoch:epoch,envelope:body.envelope};
    records.set(walletId,record);logs.push('put');
    return json(record);
  }
  if(options.method==='DELETE'){
    const body=JSON.parse(options.body);
    assert.equal(body.confirm,true);
    if(!existing||body.expectedRevision!==existing.revision)return json({},409);
    deleteCount++;
    const tombstone={scope:existing.scope,revision:existing.revision+1,credentialEpoch:epoch,deleted:true};
    records.set(walletId,tombstone);
    return json(tombstone);
  }
  throw new Error('Unexpected fixture method');
 };
 try{
  const flow=await server.ssrLoadModule('/src/account-wallet-flow.js');
  const local=await server.ssrLoadModule('/src/account-wallet-local.js');
  const credential=flow.walletCredential(auth,'opaque-export');
  const base={auth,credential,authority,chain,checkpoint:slot,ensureCurrent:()=>{}};
  const rotate=async options=>{
    // Independent user attempts start after nonrotation time; avoid
    // relying on a reset of rate bucket within any one rotation.
    virtualTime+=4_000;
    bucket={tokens:Math.min(20,bucket.tokens+(pacedClock()-bucket.updatedAt)*5/1000),updatedAt:pacedClock()};
    paced=true;
    try{return await flow.manageAccountWallet({...base,...paceOptions,action:'change-password',seed,
      confirm:true,newPassword:'synthetic-new-password',email:'fixture@example.test',...options});}
    finally{paced=false;}
  };

  const opened=await flow.openAccountWallet({...base,action:'create'});
  const seed=opened.seed.slice();
  flow.clearUnlocked(opened);
  const first=local.inspectAccountWallet(slot);
  assert.equal(first.revision,1,'new account wallets are automatically backed up and verified on creation');
  assert.equal(records.size,1,'initial encrypted backup is uploaded on wallet creation');
  assert.equal(await flow.manageAccountWallet({...base,action:'backup',seed}),2);
  const backed=local.inspectAccountWallet(slot);
  assert.equal(backed.revision,2);
  const legacySeedKey='vase-regtest-disposable-seed:'+slot;
  globalThis.localStorage.setItem(legacySeedKey,Buffer.from(seed).toString('hex'));
  const resumed=await flow.openAccountWallet({...base,action:'unlock'});
  assert.deepEqual(resumed.seed,seed);flow.clearUnlocked(resumed);
  assert.equal(globalThis.localStorage.getItem(legacySeedKey),null,'verified unlock finishes interrupted plaintext migration');
  globalThis.localStorage=localStorageFixture();
  const restored=await flow.openAccountWallet({...base,action:'restore',selected:records.get(first.scope.WalletID)});
  assert.deepEqual(restored.seed,seed);
  flow.clearUnlocked(restored);
  assert.equal(local.inspectAccountWallet(slot).scope.WalletID,first.scope.WalletID);

  const envelopeModule=await server.ssrLoadModule('/src/account-wallet-envelope.js');
  const secondSeed=new Uint8Array(32).fill(19);
  const binding={AccountID:accountId,...chain};
  const secondScope={...binding,WalletID:await envelopeModule.deriveAccountWalletId(binding,secondSeed)};
  const unrelatedCredential={...credential,secret:new Uint8Array(64).fill(99)};
  const corruptForCurrent=await envelopeModule.createWalletEnvelope(secondScope,secondSeed,unrelatedCredential);
  records.set(secondScope.WalletID,{scope:secondScope,revision:1,credentialEpoch:1,envelope:corruptForCurrent});
  await assert.rejects(rotate({}));
  assert.equal(preparations,0,'all other account backups must decrypt before rotation preparation');
  const secondEnvelope=await envelopeModule.createWalletEnvelope(secondScope,secondSeed,credential);
  records.set(secondScope.WalletID,{scope:secondScope,revision:1,credentialEpoch:1,envelope:secondEnvelope});
  // Real AEAD envelopes at the service's documented maximum, including the
  // two wallets already present. Every live backup must be rewrapped.
  for(let i=0;i<126;i++){
    const extraSeed=new Uint8Array(32).fill(220);extraSeed[0]=i;
    const extraScope={...binding,WalletID:await envelopeModule.deriveAccountWalletId(binding,extraSeed)};
    const envelope=await envelopeModule.createWalletEnvelope(extraScope,extraSeed,credential);
    records.set(extraScope.WalletID,{scope:extraScope,revision:1,credentialEpoch:1,envelope});
    extraSeed.fill(0);
  }
  assert.equal(records.size,128);

  // An unavailable backup service must not activate the new credential.
  failWrite=true;
  await assert.rejects(rotate({}),/unavailable/);
  assert.equal(activated,false);
  assert.equal(cancellations,1);
  assert.ok(local.inspectAccountWallet(slot).envelope.Wraps.some(w=>w.CredentialID===oldId));
  failWrite=false;
  forceTimeout=true;
  await assert.rejects(rotate({rotationClock:()=>rotationClock}),/timed out/);
  assert.equal(activated,false);
  assert.equal(cancellations,2);
  forceTimeout=false;
  issuedDuringRotation=0;
  const issuedBeforeRotation=issued;
  const callsBeforeRotation=pacedCalls.length;
  const status=await rotate({});
  assert.match(status,/password changed/);
  assert.equal(activated,true);
  assert.equal(logs.at(-1),'activate');
  assert.ok(issuedDuringRotation<=2,'account-wide rotation must stay within the actual active token cap');
  assert.equal(issued-issuedBeforeRotation,2,'full 128-wallet rotation reuses exactly one read and one write assertion');
  assert.equal(rateDenied,0,'5/s burst-20 verified-account server limiter must not deny any paced request');
  assert.ok(pendingElapsed<=165_000,'write/readback of every wallet must finish before conservative pending rotation deadline');
  assert.ok(pendingElapsed>=63_000,'fixture accounts for pacing of 256 write/readbacks');
  const successfulCalls=pacedCalls.slice(callsBeforeRotation);
  t.diagnostic('128-wallet rotation: '+successfulCalls.length+' backup requests, '+(issued-issuedBeforeRotation)+' scoped assertions, '+Math.ceil(pendingElapsed/1000)+'s projected pending duration, '+rateDenied+' rate denials');
  assert.ok(successfulCalls.length>=386,'preflight + 128 writes and readbacks use the same pacer');
  for(let i=1;i<successfulCalls.length;i++)assert.ok(successfulCalls[i].now-successfulCalls[i-1].now>=250,
    'request starts stay within four requests/second');
  const otherRecord=records.get(secondScope.WalletID);
  const otherRestore=await envelopeModule.unlockWalletEnvelope(secondScope,otherRecord.envelope,flow.walletCredential(future,'opaque-export'));
  assert.deepEqual(otherRestore.seed,secondSeed);flow.clearUnlocked(otherRestore);secondSeed.fill(0);
  const current=local.inspectAccountWallet(slot);
  const newerBase={...base,auth:future,credential:flow.walletCredential(future,'opaque-export')};
  // A stale local device with only the old wrapper cannot silently unlock
  // with the new credential, but may explicitly retrieve the verified latest
  // encrypted backup for the exact wallet without replacing an unrelated key.
  const updatedLocal=beforeLocalSnapshot();
  const otherDevice=localStorageFixture();
  otherDevice.setItem('vase-account-vault:1:'+slot,JSON.stringify(backed));
  const activeLocal=globalThis.localStorage;
  globalThis.localStorage=otherDevice;
  await assert.rejects(flow.openAccountWallet({...newerBase,action:'unlock'}));
  const refreshed=await flow.openAccountWallet({...newerBase,action:'restore-current',confirm:true});
  assert.deepEqual(refreshed.seed,seed);flow.clearUnlocked(refreshed);
  globalThis.localStorage=activeLocal;
  function beforeLocalSnapshot(){return local.inspectAccountWallet(slot);}
  assert.equal(updatedLocal.scope.WalletID,first.scope.WalletID);
  const beforeUnsupported=JSON.stringify(local.inspectAccountWallet(slot));
  assert.match(await flow.manageAccountWallet({...newerBase,action:'enroll-passkey',seed}),/sign-in only/);
  assert.equal(JSON.stringify(local.inspectAccountWallet(slot)),beforeUnsupported);
  passkeySupported=true;
  assert.match(await flow.manageAccountWallet({...newerBase,action:'enroll-passkey',seed}),/unlock is set up and synced/);
  assert.equal(local.inspectAccountWallet(slot).passkeyCredentials[0].credentialId,passkeyId);
  assert.equal(records.get(first.scope.WalletID).revision,4,'enroll-passkey auto-syncs the updated encrypted backup');
  assert.equal(records.get(first.scope.WalletID).envelope.Wraps.some(w=>w.CredentialID===passkeyId),true);
  const passkeyAuth={accountId,credentialEpoch:2,credentialId:passkeyId,keyEpoch:1,prfKey:passkeySecret.slice()};
  const passkeyOpened=await flow.openAccountWallet({...base,auth:passkeyAuth,credential:flow.walletCredential(passkeyAuth,'webauthn-prf'),action:'unlock'});
  assert.deepEqual(passkeyOpened.seed,seed);flow.clearUnlocked(passkeyOpened);
  assert.equal(await flow.manageAccountWallet({...newerBase,action:'backup',seed,confirm:true}),5);
  const latest=records.get(first.scope.WalletID);
  assert.equal(latest.envelope.Wraps.some(w=>w.CredentialID===oldId),false,'retired OPAQUE wrappers are not re-uploaded');
  assert.equal(latest.envelope.Wraps.some(w=>w.CredentialID===passkeyId),true);

  globalThis.localStorage.setItem('vase-account-vault-previous:1:'+slot,JSON.stringify(local.inspectAccountWallet(slot)));
  globalThis.localStorage.setItem('vase-account-vault:1:'+slot,'corrupt-active-fixture');
  const previous=local.inspectPreviousAccountWallet(slot);
  assert.ok(previous,'verified local previous copy exists');
  await assert.rejects(flow.openAccountWallet({...newerBase,action:'recover-previous'}),/Confirm/);
  const recoveredPrevious=await flow.openAccountWallet({...newerBase,action:'recover-previous',confirm:true});
  assert.deepEqual(recoveredPrevious.seed,seed);flow.clearUnlocked(recoveredPrevious);
  const reopened=await flow.openAccountWallet({...newerBase,action:'unlock'});
  assert.deepEqual(reopened.seed,seed);
  flow.clearUnlocked(reopened);
  assert.equal(current.scope.WalletID,first.scope.WalletID);

  // A password reset invalidates old OPAQUE wrappers. Recovering a stale
  // local revision must reconcile the latest exact server copy, not try to
  // refresh it using the inaccessible old credential or stale CAS.
  const recoveryModule=await server.ssrLoadModule('/src/recovery-code.js');
  const recoveryCode=recoveryModule.encodeRecoveryCode(seed,slot);
  const resetId='44444444-4444-4444-a444-444444444444';
  const resetAuth={accountId,credentialId:resetId,keyEpoch:1,credentialEpoch:3,exportKey:new Uint8Array(64).fill(3)};
  epoch=3;currentCredential=resetId;sessionId='ffffffff-ffff-4fff-ffff-ffffffffffff';passkeySupported=false;
  const resetBase={...base,auth:resetAuth,credential:flow.walletCredential(resetAuth,'opaque-export'),recoveryCode};
  globalThis.localStorage=localStorageFixture();
  globalThis.localStorage.setItem('vase-account-vault:1:'+slot,JSON.stringify(backed));
  await assert.rejects(flow.openAccountWallet({...resetBase,action:'restore-current',confirm:true}));
  await assert.rejects(flow.openAccountWallet({...resetBase,action:'recover-account-server'}),/Confirm/);
  assert.equal(records.get(first.scope.WalletID).revision,latest.revision);
  conflictRecovery=true;
  const beforeConflict=writeAttempts;
  await assert.rejects(flow.openAccountWallet({...resetBase,action:'recover-account-server',confirm:true}),/changed on another device/);
  assert.equal(writeAttempts-beforeConflict,1,'a recovery CAS conflict must never retry a write');
  const locallyRecovered=await flow.openAccountWallet({...resetBase,action:'unlock'});
  assert.deepEqual(locallyRecovered.seed,seed);flow.clearUnlocked(locallyRecovered);
  const resolved=await flow.openAccountWallet({...resetBase,action:'recover-account-server',confirm:true});
  assert.deepEqual(resolved.seed,seed);flow.clearUnlocked(resolved);
  const syncedAfterReset=local.inspectAccountWallet(slot);
  assert.equal(syncedAfterReset.revision,latest.revision+2);
  assert.equal(records.get(first.scope.WalletID).revision,syncedAfterReset.revision);
  const restoredRemote=await envelopeModule.unlockWalletEnvelope(first.scope,records.get(first.scope.WalletID).envelope,resetBase.credential);
  assert.deepEqual(restoredRemote.seed,seed);flow.clearUnlocked(restoredRemote);
  const archives=globalThis.localStorage.keys().filter(key=>key.startsWith('vase-account-vault-archived:'));
  assert.ok(archives.some(key=>JSON.parse(globalThis.localStorage.getItem(key)).revision===backed.revision),'old local ciphertext retained');
  assert.ok(archives.some(key=>JSON.parse(globalThis.localStorage.getItem(key)).revision===latest.revision),'readable old server ciphertext retained');

  // A clean device with a structurally unreadable old remote envelope can
  // still recover locally. Destroying that server record requires BOTH an
  // explicit confirmation and a correct scoped recovery code.
  const readableLatest=records.get(first.scope.WalletID);
  const corrupt={...readableLatest,envelope:{unreadable:true},corrupt:true};
  records.set(first.scope.WalletID,corrupt);
  const selectedCorrupt={scope:corrupt.scope,revision:corrupt.revision,credentialEpoch:epoch,deleted:false};
  globalThis.localStorage=localStorageFixture();
  const localOnly=await flow.openAccountWallet({...resetBase,action:'recover-account',selected:selectedCorrupt});
  assert.deepEqual(localOnly.seed,seed);flow.clearUnlocked(localOnly);
  assert.equal(deleteCount,0);
  assert.equal(records.get(first.scope.WalletID).corrupt,true);
  globalThis.localStorage=localStorageFixture();
  await assert.rejects(flow.openAccountWallet({...resetBase,action:'recover-account-server',selected:selectedCorrupt,confirm:true}),/explicitly confirm deletion/);
  assert.equal(deleteCount,0);
  const wrongCode=recoveryModule.encodeRecoveryCode(new Uint8Array(32).fill(77),slot);
  await assert.rejects(flow.openAccountWallet({...resetBase,recoveryCode:wrongCode,action:'recover-account-server',
    selected:selectedCorrupt,confirm:true,allowUnreadableReplacement:true}),/different wallet/);
  assert.equal(deleteCount,0);
  const repaired=await flow.openAccountWallet({...resetBase,action:'recover-account-server',
    selected:selectedCorrupt,confirm:true,allowUnreadableReplacement:true});
  assert.deepEqual(repaired.seed,seed);flow.clearUnlocked(repaired);
  assert.equal(deleteCount,1);
  assert.equal(records.get(first.scope.WalletID).revision,corrupt.revision+2,'exact DELETE + new PUT revisions');
  assert.equal(records.get(first.scope.WalletID).corrupt,undefined);
  const repairedRemote=await envelopeModule.unlockWalletEnvelope(first.scope,records.get(first.scope.WalletID).envelope,resetBase.credential);
  assert.deepEqual(repairedRemote.seed,seed);flow.clearUnlocked(repairedRemote);

  // If DELETE is explicitly confirmed and succeeds but recreation fails,
  // the verified local wallet survives with the exact tombstone revision.
  const last=records.get(first.scope.WalletID);
  const againCorrupt={...last,envelope:{unreadable:true},corrupt:true};
  records.set(first.scope.WalletID,againCorrupt);
  const selectedAgainCorrupt={scope:last.scope,revision:last.revision,credentialEpoch:epoch,deleted:false};
  globalThis.localStorage=localStorageFixture();
  failWrite=true;
  const attemptedRecreation=writeAttempts;
  await assert.rejects(flow.openAccountWallet({...resetBase,action:'recover-account-server',selected:selectedAgainCorrupt,
    confirm:true,allowUnreadableReplacement:true}),/unavailable/);
  assert.equal(deleteCount,2);
  assert.equal(writeAttempts-attemptedRecreation,1,'failed recreation is not retried');
  const tombstone=records.get(first.scope.WalletID);
  assert.equal(tombstone.deleted,true);
  assert.equal(tombstone.revision,last.revision+1);
  const retainedLocal=local.inspectAccountWallet(slot);
  assert.equal(retainedLocal.revision,tombstone.revision);
  assert.equal(retainedLocal.deleted,true);
  const retainedUnlock=await flow.openAccountWallet({...resetBase,action:'unlock'});
  assert.deepEqual(retainedUnlock.seed,seed);flow.clearUnlocked(retainedUnlock);
  failWrite=false;

  // Existing deletion does not imply consent to recreate server storage.
  globalThis.localStorage=localStorageFixture();
  const beforeTombstoneWrites=writeAttempts;
  const deletedRecovery=await flow.openAccountWallet({...resetBase,action:'recover-account-server',selected:tombstone,confirm:true});
  assert.deepEqual(deletedRecovery.seed,seed);flow.clearUnlocked(deletedRecovery);
  assert.equal(local.inspectAccountWallet(slot).revision,tombstone.revision);
  assert.equal(local.inspectAccountWallet(slot).deleted,true);
  assert.equal(records.get(first.scope.WalletID).deleted,true);
  assert.equal(writeAttempts,beforeTombstoneWrites);
  seed.fill(0);
 }finally{
  globalThis.fetch=originalFetch;
  if(originalStorage)Object.defineProperty(globalThis,'localStorage',originalStorage);
  else delete globalThis.localStorage;
  await server.close();
 }
});

test(name+': adversarial backup/restore: CAS 409 conflict, wrong OPAQUE/PRF keys, and StateCiphertext round-trip/tamper fail closed',async ()=>{
 const server=await startVite();
 const originalFetch=globalThis.fetch;
 const originalStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 const storage=localStorageFixture();
 Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true,writable:true});
 const records=new Map();
 const passkeyId='55555555-5555-4555-a555-555555555555';
 const passkeySecret=new Uint8Array(32).fill(9);
 const sessionId='dddddddd-dddd-4ddd-dddd-dddddddddddd';
 let issued=0,putAttempts=0;
 const authority={
  assertion:async scopes=>({token:'synthetic-'+(++issued),accountId,sessionId,credentialEpoch:1,expiresAt:new Date(Date.now()+300_000).toISOString(),scopes}),
  account:async()=>({accountId,sessionId,credentialEpoch:1,opaqueCredentialId:oldId,authenticatedAt:new Date().toISOString()}),
  listPasskeys:async()=>[{credentialId:passkeyId}],
  registerPasskey:async()=>({accountId,credentialEpoch:1,credentialId:passkeyId,publicCredentialId:'YQ',keyEpoch:1,prfKey:passkeySecret.slice()}),
  evaluatePasskeyPRF:async()=>undefined,
 };
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 globalThis.fetch=async(path,options)=>{
  if(path==='/api/v1/backup-profiles')return json({profiles:[chain]});
  if(path==='/api/v1/backups')return json({backups:[...records.values()].map(({envelope,...record})=>({...record,deleted:record.deleted??false}))});
  if(!path.startsWith('/api/v1/backups/'))throw new Error('Unexpected route: '+path);
  const walletId=path.split('/').at(-1);
  const existing=records.get(walletId);
  if(options.method==='GET'){
    if(!existing)return json({},404);
    return json(existing);
  }
  if(options.method==='PUT'){
    putAttempts++;
    const body=JSON.parse(options.body);
    if(body.expectedRevision!==(existing?.revision??0))return json({},409);
    const record={scope:{...chain,WalletID:walletId,AccountID:accountId},revision:body.expectedRevision+1,credentialEpoch:1,envelope:body.envelope};
    records.set(walletId,record);
    return json(record);
  }
  throw new Error('Unexpected method: '+options.method);
 };
 const snapshotStorage=store=>Object.fromEntries(store.keys().sort().map(k=>[k,store.getItem(k)]));
 try{
  const flow=await server.ssrLoadModule('/src/account-wallet-flow.js');
  const local=await server.ssrLoadModule('/src/account-wallet-local.js');
  const envelopeModule=await server.ssrLoadModule('/src/account-wallet-envelope.js');
  const pairingModule=await server.ssrLoadModule('/src/device-pairing.js');

  const credential=flow.walletCredential(auth,'opaque-export');
  const base={auth,credential,authority,chain,checkpoint:slot,ensureCurrent:()=>{}};

  // 1. Create wallet (explicitly deferring upload with backupNow: false), attach state & passkey, then back up at rev 1
  const created=await flow.openAccountWallet({...base,action:'create',backupNow:false});
  const seed=created.seed.slice();
  const txid='fe'.repeat(32);
  const giftTxid='dc'.repeat(32);
  const stateBundleBytes=pairingModule.buildVaseStateBundleBytes({
    checkpoint:slot,
    contactRecords:[{id:'xpi1qalice',name:'Alice',addresses:['xpi1qalice'],notes:'VIP',updatedAtUnixMs:1765300100000}],
    txNotes:[{txid,note:'Coffee',tags:['Food'],updatedAtUnixMs:1765300101000}],
    pendingGifts:[{claimId:`${giftTxid}:0`,txid:giftTxid,vout:0,amountAtoms:1000000n,refundHeight:12345,note:'Hi',createdAtUnixMs:1765300102000}],
    blockedSenders:['txpi1spam00000000000000000000000000000000000000000000000000'],
    preferences:{activeNetwork:slot,displayUnit:'XPI',customServerUrl:'https://custom.wallet.example'},
    exportedAtMs:1765300103000,
  });
  const localBeforeState=local.inspectAccountWallet(slot);
  const envWithState=await envelopeModule.updateWalletEnvelopeState(localBeforeState.scope,localBeforeState.envelope,created,stateBundleBytes);
  const savedWithState=await local.saveAccountWallet(localBeforeState.scope,envWithState,credential,{expected:localBeforeState,revision:0,synced:false,slot});
  flow.clearUnlocked(created);
  flow.clearUnlocked(savedWithState);

  assert.match(await flow.manageAccountWallet({...base,action:'enroll-passkey',seed}),/unlock is set up/);
  assert.equal(await flow.manageAccountWallet({...base,action:'backup',seed,confirm:true}),1);
  const walletId=local.inspectAccountWallet(slot).scope.WalletID;

  // 2. Wrong OPAQUE export key and wrong WebAuthn PRF output fail closed without mutating localStorage
  const beforeWrongAuth=snapshotStorage(globalThis.localStorage);
  const wrongOpaqueCred={...credential,secret:new Uint8Array(64).fill(0x55)};
  await assert.rejects(flow.openAccountWallet({...base,credential:wrongOpaqueCred,action:'unlock'}));
  const wrongPrfCred={kind:'webauthn-prf',credentialId:passkeyId,keyEpoch:1,secret:new Uint8Array(32).fill(0xaa)};
  await assert.rejects(flow.openAccountWallet({...base,credential:wrongPrfCred,action:'unlock'}));
  assert.deepEqual(snapshotStorage(globalThis.localStorage),beforeWrongAuth,'failed unlock must never mutate localStorage');

  // 3. CAS 409 Conflict: newer server revision 2 must NOT be overwritten by stale local revision 1
  const serverRecordRev1=records.get(walletId);
  const newerStateBytes=pairingModule.buildVaseStateBundleBytes({
    checkpoint:slot,
    contactRecords:[{id:'xpi1qbob',name:'Bob Newer Device',addresses:['xpi1qbob'],notes:'Rev2',updatedAtUnixMs:1765300200000}],
    exportedAtMs:1765300200000,
  });
  const openedForRev2=await envelopeModule.unlockWalletEnvelope(serverRecordRev1.scope,serverRecordRev1.envelope,credential);
  const envRev2=await envelopeModule.updateWalletEnvelopeState(serverRecordRev1.scope,serverRecordRev1.envelope,openedForRev2,newerStateBytes);
  flow.clearUnlocked(openedForRev2);
  records.set(walletId,{...serverRecordRev1,revision:2,envelope:envRev2});

  const beforeConflictStorage=snapshotStorage(globalThis.localStorage);
  const putsBeforeConflict=putAttempts;
  await assert.rejects(
    flow.manageAccountWallet({...base,action:'backup',seed,confirm:true}),
    /changed on another device/,
  );
  assert.equal(putAttempts-putsBeforeConflict,1,'CAS 409 must never retry or blindly overwrite');
  assert.equal(records.get(walletId).revision,2,'newer server revision must remain intact');
  assert.deepEqual(records.get(walletId).envelope,envRev2,'newer server envelope must remain intact');
  assert.deepEqual(snapshotStorage(globalThis.localStorage),beforeConflictStorage,'CAS 409 must not mutate local wallet');

  // 4. Clean device restore with StateCiphertext round-trips seed + WalletStateBundle
  const cleanStorage=localStorageFixture();
  globalThis.localStorage=cleanStorage;
  // Wrong credential on clean device restore fails closed and leaves storage completely empty
  await assert.rejects(flow.openAccountWallet({...base,credential:wrongOpaqueCred,action:'restore',selected:records.get(walletId)}));
  assert.deepEqual(cleanStorage.keys(),[],'failed clean-device restore must not write local state');

  // Tampered StateCiphertext on server fails closed and leaves clean device storage empty
  const validRev2=records.get(walletId);
  const tamperedEnv=JSON.parse(JSON.stringify(validRev2.envelope));
  const rawStateCipher=Uint8Array.from(Buffer.from(tamperedEnv.StateCiphertext,'base64'));
  rawStateCipher[0]^=0xff;
  tamperedEnv.StateCiphertext=Buffer.from(rawStateCipher).toString('base64');
  records.set(walletId,{...validRev2,envelope:tamperedEnv});
  await assert.rejects(flow.openAccountWallet({...base,action:'restore',selected:records.get(walletId)}));
  assert.deepEqual(cleanStorage.keys(),[],'tampered StateCiphertext restore must fail closed without writing local state');

  // Restore valid rev 2 succeeds and preserves full WalletStateBundle
  records.set(walletId,validRev2);
  const restored=await flow.openAccountWallet({...base,action:'restore',selected:validRev2});
  assert.deepEqual(restored.seed,seed);
  const parsedRestored=pairingModule.parseVaseStateBundleBytes(restored.stateBundle,slot);
  assert.equal(parsedRestored.contactRecords.length,1);
  assert.equal(parsedRestored.contactRecords[0].name,'Bob Newer Device');
  assert.equal(parsedRestored.contactRecords[0].notes,'Rev2');
  flow.clearUnlocked(restored);
  seed.fill(0);
 }finally{
  globalThis.fetch=originalFetch;
  if(originalStorage)Object.defineProperty(globalThis,'localStorage',originalStorage);
  else delete globalThis.localStorage;
  await server.close();
 }
});

test(name+': multiple named wallets can be backed up, listed with decrypted names, created, and switched cleanly', async()=>{
 const server=await startVite();
 const originalFetch=globalThis.fetch;
 const originalStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 const storage=localStorageFixture();
 Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true,writable:true});
 const sessionId='eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';
 let issued=0;
 const authority={
  assertion:async scopes=>({token:'synthetic-'+(++issued),accountId,sessionId,credentialEpoch:1,expiresAt:new Date(Date.now()+300_000).toISOString(),scopes}),
  account:async()=>({accountId,sessionId,credentialEpoch:1,opaqueCredentialId:oldId,authenticatedAt:new Date().toISOString()}),
  listPasskeys:async()=>[],
 };
 try{
  const flow=await server.ssrLoadModule('/src/account-wallet-flow.js');
  const local=await server.ssrLoadModule('/src/account-wallet-local.js');
  const pairing=await server.ssrLoadModule('/src/device-pairing.js');
  const credential=flow.walletCredential(auth,'opaque-export');
  const checkpoint=slot;
  const base={auth,credential,authority,chain,checkpoint,ensureCurrent:()=>{}};
  const remote=new Map();
  globalThis.fetch=async(url,init={})=>{
   const path=new URL(url,'https://wallet.lotus.net').pathname;
   if(path==='/api/v1/backup-profiles') return new Response(JSON.stringify({profiles:[chain]}),{status:200});
   if(path==='/api/v1/backups') return new Response(JSON.stringify({backups:[...remote.values()].map(item=>({
    scope:item.scope,revision:item.revision,credentialEpoch:1,deleted:false,
   }))}),{status:200});
   if(path.startsWith('/api/v1/backups/')){
    const id=path.split('/').pop();
    if(init.method==='PUT'){
     const body=JSON.parse(init.body);
     const existing=remote.get(id);
     const nextRevision=(existing?.revision??0)+1;
     const scope={AccountID:accountId,WalletID:id,...chain};
     const saved={scope,envelope:body.envelope,revision:nextRevision,credentialEpoch:1,deleted:false};
     remote.set(id,saved);
     return new Response(JSON.stringify(saved),{status:200});
    }
    const found=remote.get(id);
    if(!found) return new Response(JSON.stringify({error:'not found'}),{status:404});
    return new Response(JSON.stringify(found),{status:200});
   }
   throw new Error('Unexpected URL '+url);
  };

  // 1. Create first wallet (auto-backed up at rev 1), then name & sync it at rev 2.
  const first=await flow.openAccountWallet({...base,action:'create'});
  const firstSeed=new Uint8Array(first.seed);
  const firstRecord=local.inspectAccountWallet(checkpoint);
  assert.equal(firstRecord.revision,1);
  assert.equal(await flow.manageAccountWallet({...base,action:'backup',seed:firstSeed,walletName:'Main Wallet'}),2);
  assert.equal(pairing.getStoredWalletName(checkpoint),'Main Wallet');

  // 2. Create a second named wallet under the same Lotus account while unlocked.
  const second=await flow.openAccountWallet({...base,action:'create-named',confirm:true,walletName:'Mining Rig'});
  const secondSeed=new Uint8Array(second.seed);
  const secondRecord=local.inspectAccountWallet(checkpoint);
  assert.notEqual(secondRecord.scope.WalletID,firstRecord.scope.WalletID);
  assert.equal(secondRecord.revision,1);
  assert.equal(pairing.getStoredWalletName(checkpoint),'Mining Rig');

  // 3. Listing cloud wallets with credential returns decrypted names, default addresses, and payment codes.
  const listed=await flow.inspectCloudWallets(authority,auth,chain,{credential});
  assert.equal(listed.backups.length,2);
  const byId=new Map(listed.backups.map(item=>[item.scope.WalletID,item]));
  const firstListed=byId.get(firstRecord.scope.WalletID);
  const secondListed=byId.get(secondRecord.scope.WalletID);
  assert.equal(firstListed?.walletName,'Main Wallet');
  assert.equal(secondListed?.walletName,'Mining Rig');
  assert.match(firstListed?.defaultAddress || '', /^txpi1[a-z0-9]+$/);
  assert.match(secondListed?.defaultAddress || '', /^txpi1[a-z0-9]+$/);
  assert.notEqual(firstListed?.defaultAddress, secondListed?.defaultAddress);
  assert.match(firstListed?.paymentCode || '', /^txpi1z[a-z0-9]+$/);
  assert.match(secondListed?.paymentCode || '', /^txpi1z[a-z0-9]+$/);
  assert.notEqual(firstListed?.paymentCode, secondListed?.paymentCode);

  // 4. Switch back to the first wallet cleanly.
  const switched=await flow.openAccountWallet({
   ...base,
   action:'switch-wallet',
   confirm:true,
   selected:byId.get(firstRecord.scope.WalletID),
  });
  assert.deepEqual(switched.seed,firstSeed);
  assert.equal(local.inspectAccountWallet(checkpoint).scope.WalletID,firstRecord.scope.WalletID);
  assert.equal(pairing.getStoredWalletName(checkpoint),'Main Wallet');

  flow.clearUnlocked(first);
  flow.clearUnlocked(second);
  flow.clearUnlocked(switched);
  firstSeed.fill(0);
  secondSeed.fill(0);
 }finally{
  globalThis.fetch=originalFetch;
  if(originalStorage)Object.defineProperty(globalThis,'localStorage',originalStorage);
  else delete globalThis.localStorage;
  await server.close();
 }
});

test(name+': passkey enroll/remove auto-sync cloud backup, fall back locally on network error, and surface plain-English unlinked-passkey guidance', async()=>{
 const server=await startVite();
 const originalFetch=globalThis.fetch;
 const originalStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 const storage=localStorageFixture();
 Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true,writable:true});
 const sessionId='abababab-abab-4bab-abab-abababababab';
 const passkeyId='66666666-6666-4666-a666-666666666666';
 const secondPasskeyId='77777777-7777-4777-a777-777777777777';
 const unlinkedPasskeyId='88888888-8888-4888-a888-888888888888';
 const passkeySecret=new Uint8Array(32).fill(41);
 const secondPasskeySecret=new Uint8Array(32).fill(42);
 const unlinkedPasskeySecret=new Uint8Array(32).fill(43);
 let issued=0, failPut=false, nextPasskey=0;
 const registeredPasskeys=[];
 const authority={
  assertion:async scopes=>({token:'synthetic-'+(++issued),accountId,sessionId,credentialEpoch:1,expiresAt:new Date(Date.now()+300_000).toISOString(),scopes}),
  account:async()=>({accountId,sessionId,credentialEpoch:1,opaqueCredentialId:oldId,authenticatedAt:new Date().toISOString()}),
  listPasskeys:async()=>registeredPasskeys.map(id=>({credentialId:id})),
  registerPasskey:async()=>{
    nextPasskey++;
    const id=nextPasskey===1?passkeyId:secondPasskeyId;
    const secret=nextPasskey===1?passkeySecret:secondPasskeySecret;
    registeredPasskeys.push(id);
    return {accountId,credentialEpoch:1,credentialId:id,publicCredentialId:'pk-'+nextPasskey,keyEpoch:1,prfKey:secret.slice()};
  },
  evaluatePasskeyPRF:async()=>undefined,
 };
 const remote=new Map();
 globalThis.fetch=async(url,init={})=>{
  const path=new URL(url,'https://wallet.lotus.net').pathname;
  if(path==='/api/v1/backup-profiles') return new Response(JSON.stringify({profiles:[chain]}),{status:200});
  if(path==='/api/v1/backups') return new Response(JSON.stringify({backups:[...remote.values()].map(item=>({
   scope:item.scope,revision:item.revision,credentialEpoch:1,deleted:false,
  }))}),{status:200});
  if(path.startsWith('/api/v1/backups/')){
   const id=path.split('/').pop();
   if(init.method==='PUT'){
    if(failPut) return new Response(JSON.stringify({error:'unavailable'}),{status:503});
    const body=JSON.parse(init.body);
    const existing=remote.get(id);
    if(body.expectedRevision!==(existing?.revision??0)) return new Response(JSON.stringify({error:'conflict'}),{status:409});
    const nextRevision=(existing?.revision??0)+1;
    const scope={AccountID:accountId,WalletID:id,...chain};
    const saved={scope,envelope:body.envelope,revision:nextRevision,credentialEpoch:1,deleted:false};
    remote.set(id,saved);
    return new Response(JSON.stringify(saved),{status:200});
   }
   const found=remote.get(id);
   if(!found) return new Response(JSON.stringify({error:'not found'}),{status:404});
   return new Response(JSON.stringify(found),{status:200});
  }
  throw new Error('Unexpected URL '+url);
 };
 try{
  const flow=await server.ssrLoadModule('/src/account-wallet-flow.js');
  const local=await server.ssrLoadModule('/src/account-wallet-local.js');
  const credential=flow.walletCredential(auth,'opaque-export');
  const base={auth,credential,authority,chain,checkpoint:slot,ensureCurrent:()=>{}};

  const created=await flow.openAccountWallet({...base,action:'create'});
  const seed=new Uint8Array(created.seed);
  flow.clearUnlocked(created);
  const walletId=local.inspectAccountWallet(slot).scope.WalletID;
  assert.equal(remote.get(walletId).revision,1);

  // 1. Unlinked passkey unlock fails with plain-English guidance (no raw envelope/credential jargon).
  const unlinkedAuth={accountId,credentialEpoch:1,credentialId:unlinkedPasskeyId,keyEpoch:1,prfKey:unlinkedPasskeySecret.slice()};
  await assert.rejects(
   flow.openAccountWallet({...base,auth:unlinkedAuth,credential:flow.walletCredential(unlinkedAuth,'webauthn-prf'),action:'unlock'}),
   err=>{
    assert.match(err.message,/passkey isn’t linked to your wallet yet/i);
    assert.match(err.message,/Lotus Account password/i);
    assert.doesNotMatch(err.message,/wallet envelope|selected credential/i);
    return true;
   },
  );
  // Extension restore with an unlinked passkey also returns plain-English guidance.
  const extStorage=localStorageFixture();
  const prevStorage=globalThis.localStorage;
  globalThis.localStorage=extStorage;
  await assert.rejects(
   flow.restoreExtensionAccountWallet({
    session:{token:'ext-token',accountId,sessionId,credentialEpoch:1,expiresAt:new Date(Date.now()+300_000).toISOString()},
    credential:{kind:'webauthn-prf',credentialId:unlinkedPasskeyId,keyEpoch:1,secret:unlinkedPasskeySecret.slice()},
    chain,
    checkpoint:slot,
    serverOrigin:'https://wallet.lotus.net',
   }),
   err=>{
    assert.match(err.message,/passkey isn’t linked to your wallet yet/i);
    assert.doesNotMatch(err.message,/wallet envelope|selected credential/i);
    return true;
   },
  );
  globalThis.localStorage=prevStorage;

  // 2. Enrolling a passkey automatically uploads the updated encrypted backup to the server (rev 2).
  const enrollMsg=await flow.manageAccountWallet({...base,action:'enroll-passkey',seed});
  assert.match(enrollMsg,/unlock is set up and synced/i);
  assert.equal(local.inspectAccountWallet(slot).revision,2);
  assert.equal(remote.get(walletId).revision,2);
  assert.equal(remote.get(walletId).envelope.Wraps.some(w=>w.CredentialID===passkeyId),true);

  // Another device / extension can now immediately restore with that newly enrolled passkey.
  globalThis.localStorage=localStorageFixture();
  const extRestored=await flow.restoreExtensionAccountWallet({
   session:{token:'ext-token',accountId,sessionId,credentialEpoch:1,expiresAt:new Date(Date.now()+300_000).toISOString()},
   credential:{kind:'webauthn-prf',credentialId:passkeyId,keyEpoch:1,secret:passkeySecret.slice()},
   chain,
   checkpoint:slot,
   serverOrigin:'https://wallet.lotus.net',
  });
  assert.deepEqual(extRestored.seed,seed);
  flow.clearUnlocked(extRestored);
  globalThis.localStorage=prevStorage;

  // 3. When network upload fails during enroll-passkey, local wrap is preserved with local-only notice.
  failPut=true;
  const fallbackMsg=await flow.manageAccountWallet({...base,action:'enroll-passkey',seed});
  assert.match(fallbackMsg,/set up on this browser/i);
  assert.equal(local.inspectAccountWallet(slot).revision,2);
  assert.equal(local.inspectAccountWallet(slot).envelope.Wraps.some(w=>w.CredentialID===secondPasskeyId),true);
  assert.equal(remote.get(walletId).revision,2);
  failPut=false;

  // 4. Removing a passkey also auto-syncs the updated encrypted backup to the server (rev 3).
  const removeMsg=await flow.manageAccountWallet({...base,action:'remove-passkey',seed,confirm:true,removeCredentialId:passkeyId});
  assert.match(removeMsg,/removed from this wallet and synced/i);
  assert.equal(local.inspectAccountWallet(slot).revision,3);
  assert.equal(remote.get(walletId).revision,3);
  assert.equal(remote.get(walletId).envelope.Wraps.some(w=>w.CredentialID===passkeyId),false);

  seed.fill(0);
 }finally{
  globalThis.fetch=originalFetch;
  if(originalStorage)Object.defineProperty(globalThis,'localStorage',originalStorage);
  else delete globalThis.localStorage;
  await server.close();
 }
});
}
