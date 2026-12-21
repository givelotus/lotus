import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {build,loadConfigFromFile} from 'vite';
import registry from '../../../docs/lotus/network-profiles/v1.json' with {type:'json'};
import {selectWalletAccountRealm,resolveWalletOrigin} from '../src/account-realm.js';
import {hostedGatewayIdentity} from './connect-fixture.js';

const stage='https://localhost:18443';
const prod='https://wallet.lotus.net';
const stagePin=Buffer.alloc(32,2).toString('base64url');
const prodPin=Buffer.alloc(32,3).toString('base64url');
const map={
  [stage]:{serverPublicKey:stagePin,rpId:'localhost'},
  [prod]:{serverPublicKey:prodPin,rpId:'lotus.net'},
};
const config=JSON.stringify(map);
const common={hosted:true,sharedAccounts:true,realmConfig:config,legacyHostedOrigin:'https://unqualified.example',
  localOrigin:'http://127.0.0.1:4181'};

test('shared wallet accepts only the exact configured HTTPS origin and valid independent realm pins',()=>{
  assert.deepEqual(selectWalletAccountRealm(config,stage),{...map[stage],origin:stage});
  assert.deepEqual(selectWalletAccountRealm(config,prod),{...map[prod],origin:prod});
  assert.equal(resolveWalletOrigin({...common,currentOrigin:stage}),stage);
  assert.equal(resolveWalletOrigin({...common,currentOrigin:prod}),prod);
  for(const origin of [
    'https://wallet.lotus.net.evil.example','https://wallet.lotus.net:444','http://wallet.lotus.net',
    'https://localhost:18444','https://wallet.lotus.net/','https://unqualified.example',
    'https://lotus.net','null',
  ]) assert.equal(resolveWalletOrigin({...common,currentOrigin:origin}),null);
  assert.equal(resolveWalletOrigin({...common,currentOrigin:prod,realmConfig:'invalid'}),null);
  assert.equal(selectWalletAccountRealm(JSON.stringify({[prod]:{...map[prod],serverPublicKey:'bad'}}),prod),null);
  assert.equal(selectWalletAccountRealm(JSON.stringify({[prod]:{...map[prod],rpId:'other.net'}}),prod),null);
  assert.equal(selectWalletAccountRealm(JSON.stringify({[prod]:{...map[prod],rpId:'otus.net'}}),prod),null);
});
test('non-account hosted and local modes retain the former pinned origin regardless of realm map',()=>{
  assert.equal(resolveWalletOrigin({...common,sharedAccounts:false,currentOrigin:stage}),common.legacyHostedOrigin);
  assert.equal(resolveWalletOrigin({...common,sharedAccounts:false,legacyHostedOrigin:'',currentOrigin:stage}),prod);
  assert.equal(resolveWalletOrigin({...common,hosted:false,currentOrigin:prod}),common.localOrigin);
});

test('the live build refuses shared accounts without a complete trusted realm map',async t=>{
  const keys=['VITE_VASE_HOSTED_TESTNET','VITE_VASE_HOSTED_PAYMENTS','VITE_VASE_TESTNET_REVIEW_PROFILE',
    'VITE_VASE_SHARED_ACCOUNT','VITE_LOTUS_ACCOUNT_REALMS'];
  const original=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  t.after(()=>{
    for(const [key,value] of Object.entries(original)) {
      if(value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  });
  Object.assign(process.env,{
    VITE_VASE_HOSTED_TESTNET:'1',
    VITE_VASE_HOSTED_PAYMENTS:'1',
    VITE_VASE_TESTNET_REVIEW_PROFILE:registry.active_profiles.testnet,
    VITE_VASE_SHARED_ACCOUNT:'1',
  });
  const load=()=>loadConfigFromFile({command:'build',mode:'production'},resolve('vite.live.config.js'),undefined,'silent');
  delete process.env.VITE_LOTUS_ACCOUNT_REALMS;
  await assert.rejects(load(),/VITE_LOTUS_ACCOUNT_REALMS/);
  for(const invalid of ['{}','not JSON',
    JSON.stringify({[prod+'/']:map[prod]}),
    JSON.stringify({[stage]:map[stage],[prod]:{...map[prod],rpId:'other.net'}}),
    JSON.stringify({[prod]:{...map[prod],serverPublicKey:'invalid'}}),
  ]) {
    process.env.VITE_LOTUS_ACCOUNT_REALMS=invalid;
    await assert.rejects(load(),/VITE_LOTUS_ACCOUNT_REALMS/);
  }
  for(const valid of [{[stage]:map[stage]}, {[prod]:map[prod]}, map]) {
    process.env.VITE_LOTUS_ACCOUNT_REALMS=JSON.stringify(valid);
    assert.ok(await load());
  }
  delete process.env.VITE_VASE_SHARED_ACCOUNT;
  delete process.env.VITE_LOTUS_ACCOUNT_REALMS;
  assert.ok(await load());
});

test('one immutable compiled wallet-profile module selects both qualified environments and rejects every other origin',async()=>{
  const profileId=registry.active_profiles.testnet;
  // The chain is a reset the registry has never recorded; the build is given
  // no checkpoint and learns the chain from its gateway.
  const reset={genesis:'14'+'c3'.repeat(27)+'00000000',indexProfile:'16'+'9e'.repeat(31),checkpoint:'42'+'8b'.repeat(29)+'0000'};
  const checkpoint=reset.checkpoint;
  assert.notEqual(checkpoint,registry.profiles[profileId].block_1_rpc_hex);
  const gateway=hostedGatewayIdentity(registry.profiles[profileId],profileId,reset);
  const environment={
    VITE_VASE_HOSTED_PAYMENTS:'1',
    VITE_VASE_HOSTED_TESTNET:'1',
    VITE_VASE_TESTNET_REVIEW_PROFILE:profileId,
    VITE_VASE_SHARED_ACCOUNT:'1',
    VITE_LOTUS_ACCOUNT_REALMS:config,
    // Shared mode must *not* accept the legacy override as another origin.
    VITE_VASE_WALLET_ORIGIN:'https://unqualified.example',
  };
  const original=Object.fromEntries(Object.keys(environment).map(key=>[key,process.env[key]]));
  const previousLocation=Object.getOwnPropertyDescriptor(globalThis,'location');
  const previousFetch=globalThis.fetch;
  let fetchCalls=0;
  try {
    Object.assign(process.env,environment);
    const compiled=await build({
      configFile:false,logLevel:'silent',
      build:{write:false,minify:false,lib:{entry:resolve('src/wallet-profile.js'),formats:['es'],fileName:'wallet-profile'},
        rollupOptions:{output:{inlineDynamicImports:true}}},
    });
    const outputs=(Array.isArray(compiled)?compiled:[compiled]).flatMap(item=>item.output??[]);
    const chunks=outputs.filter(item=>item.type==='chunk');
    assert.equal(chunks.length,1,'build exactly one immutable module');
    assert.equal(chunks[0].code.includes(checkpoint),false,'the bundle does not contain the served checkpoint');
    const artifact='data:text/javascript;base64,'+Buffer.from(chunks[0].code).toString('base64');
    globalThis.fetch=async()=>{fetchCalls++;throw new Error('fixture network not requested');};
    const evaluate=async(origin,index)=>{
      Object.defineProperty(globalThis,'location',{value:{origin},configurable:true,writable:true});
      // Same compiled bytes; fragment permits separate module evaluation for
      // different browser locations without rebuilding or replacing config.
      return import(artifact+'#'+index);
    };
    const stageBuild=await evaluate(stage,'stage');
    assert.equal(stageBuild.walletOrigin,stage);
    // Nothing is qualified until this page's gateway has verified its chain.
    assert.throws(()=>stageBuild.qualifiedAccountWalletChain(checkpoint),/not qualified/);
    assert.throws(()=>stageBuild.verifiedChainProfile(),/not verified/);
    let served=gateway;
    globalThis.fetch=async url=>{assert.equal(url,'/node-profile');return Response.json(served);};
    assert.equal((await stageBuild.walletCheckpoint()).hash,checkpoint);
    // The backup profile names the network and its signing domain only, so
    // this reset, and the next one, need no backup change.
    const anyChain='0'.repeat(64);
    const networkBackup={ProfileID:'lotus-testnet',ChainID:registry.profiles[profileId].signing_chain_id_hex,Genesis:anyChain,Checkpoint:anyChain};
    assert.deepEqual(stageBuild.qualifiedAccountWalletChain(checkpoint),networkBackup);
    assert.equal(chunks[0].code.includes(reset.genesis),false,'the bundle does not contain the served genesis');
    // A wallet this browser connected to an account on this very chain under
    // the older chain-bound form keeps opening under that identity.
    // It names the genesis as the index reports it.
    const chainBound={ProfileID:profileId,ChainID:networkBackup.ChainID,Genesis:gateway.explorer.binding.genesis,Checkpoint:checkpoint};
    assert.deepEqual(stageBuild.qualifiedAccountWalletChain(checkpoint,{scope:{...chainBound,AccountID:'a',WalletID:'w'}}),chainBound);
    // One made on an earlier chain is not this chain's wallet.
    assert.deepEqual(stageBuild.qualifiedAccountWalletChain(checkpoint,{scope:{...chainBound,
      Genesis:registry.profiles[profileId].genesis_chronik_hex,Checkpoint:registry.profiles[profileId].block_1_rpc_hex}}),networkBackup);
    assert.equal(stageBuild.verifiedChainProfile().chronik_index_profile_id,reset.indexProfile);
    assert.throws(()=>stageBuild.qualifiedAccountWalletChain(registry.profiles[profileId].block_1_rpc_hex),/not qualified/);
    const prodBuild=await evaluate(prod,'prod');
    assert.equal(prodBuild.walletOrigin,prod);
    // The client refuses when the gateway fails, withholds payments, names no
    // chain, or reports a node that differs from the chain it was configured for.
    for(const refused of [
      ()=>Response.json({error:'The pinned network checkpoint cannot be verified.'},{status:503}),
      ()=>Response.json({...gateway,walletPayments:false}),
      ()=>Response.json({...gateway,profileId:'lotus-other-testnet'}),
      ()=>Response.json({...gateway,expectedIdentity:undefined}),
      ()=>Response.json(hostedGatewayIdentity(registry.profiles[profileId],profileId,reset,{genesis:'aa'.repeat(32)})),
      ()=>Response.json(hostedGatewayIdentity(registry.profiles[profileId],profileId,reset,{checkpoint:'cc'.repeat(32)})),
    ]){
      globalThis.fetch=async()=>refused();
      await assert.rejects(prodBuild.walletCheckpoint(),/could not verify|does not match/);
      assert.throws(()=>prodBuild.qualifiedAccountWalletChain(checkpoint),/not qualified/);
    }
    globalThis.fetch=async()=>Response.json(served);
    assert.equal((await prodBuild.walletCheckpoint()).hash,checkpoint);
    assert.deepEqual(prodBuild.qualifiedAccountWalletChain(checkpoint),networkBackup);
    globalThis.fetch=async()=>{fetchCalls++;throw new Error('fixture network not requested');};
    for(const [i,origin] of ['https://localhost:18444','https://unqualified.example','https://wallet.lotus.net.evil.example'].entries()){
      const invalid=await evaluate(origin,'invalid-'+i);
      assert.equal(invalid.walletOrigin,null);
      assert.throws(()=>invalid.qualifiedAccountWalletChain(checkpoint),/not qualified/);
      await assert.rejects(invalid.walletCheckpoint(),/configured address/);
    }
    assert.equal(fetchCalls,0,'unqualified origin rejects before network access');
  } finally {
    for(const [key,value] of Object.entries(original)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    if(previousLocation)Object.defineProperty(globalThis,'location',previousLocation);else delete globalThis.location;
    globalThis.fetch=previousFetch;
  }
});
