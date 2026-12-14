import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { blake3 } from '@noble/hashes/blake3';
import {compileContract} from '../dist/generic.js';
import { hex, uint, unhex } from '../dist/compiler.js';
import { contractMintIntent, encodeAssetOutput, finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { relayFee, transactionCost } from '../dist/fees.js';
import {pythonWith, referencePython} from './support.mjs';
import {buildPolicy,assertPolicyArtifact,selectPolicyWitnesses,selectMintWitness,programArtifactDigest,canonicalPolicyJson,spendPolicyBranch,requireEveryPath,preparePolicySpend} from '../dist/policy.js';
const policyPython=pythonWith(['blake3']);
const metadata={target:'P01-P02-P03-candidate-2026-10-14',targetDigest:'11'.repeat(32),profileDigest:'22'.repeat(32),compilerRevision:'lc03-test',optimizerMode:'off',constructor:[],bindings:{},provenance:{}};
function program(n){return compileContract(`contract A { entry run() { require(${n} == ${n}); } }`,{contract:'A',bindings:{},optimize:false,languageVersion:1});}
const a=program(1),b=program(2);
const branch=(name,index,a)=>({name,index,kind:'spend',root:a.policy.root,artifactDigest:programArtifactDigest(a)});
const spec={name:'Escrow',branches:[branch('owner',0,a),branch('rules',1,b),{name:'state',index:2,kind:'data',root:'33'.repeat(32)}],paths:[{name:'all',branches:['rules','owner']},{name:'ownerOnly',branches:['owner']}]};
const witness=(name,a)=>({branchName:name,artifact:a,methodName:'run',arguments:{}});
function py(op, payload) {
  const python = `import sys
import json
sys.path.insert(0, 'python')
from lotus_v2_policy_lc03 import assert_policy_artifact, build_policy, select_mint_witness, select_policy_witnesses
from lotus_v2_transaction_runtime import contract_mint_intent, finalize_transaction_call, prepare_transaction_call

def restore(value):
    if isinstance(value, dict):
        if set(value) == {'__lc03bytes'}:
            return bytes.fromhex(value['__lc03bytes'])
        if set(value) == {'__lc03int'}:
            return int(value['__lc03int'])
        return {key: restore(item) for key, item in value.items()}
    if isinstance(value, list):
        return [restore(item) for item in value]
    return value

p = restore(json.load(sys.stdin))
try:
    if p['op'] == 'build':
        out = build_policy(p['spec'], p['metadata'])
    elif p['op'] == 'load':
        out = assert_policy_artifact(p['artifact'])
    elif p['op'] == 'select':
        out = select_policy_witnesses(p['artifact'], p['path'], p['witnesses'])
    elif p['op'] == 'mint':
        profile = [p['commitmentProfile']] if 'commitmentProfile' in p else []
        out = select_mint_witness(p['witness'], *profile)
    elif p['op'] == 'mint-plan':
        witness, context = p['witness'], p['context']
        selected = select_mint_witness(witness, context.get('commitmentProfile', 'commissioned'))
        intent = contract_mint_intent(witness['artifact'], selected['methodName'], context, witness['arguments'])
        plan = prepare_transaction_call(intent)
        final = finalize_transaction_call(plan, p['signatures'])
        out = dict(intent=plan.intent, requests=plan.requests, unsignedWire=plan.unsigned_wire.hex(),
                   wire=final['wire'].hex(), txid=final['txid'], txhash=final['txhash'])
    print(json.dumps({'ok': out}, sort_keys=True))
except ValueError as error:
    print(json.dumps({'error': str(error)}))`;
  const result = spawnSync(policyPython, ['-c', python], {
    input: JSON.stringify({ op, ...payload }, (_key, value) =>
      value instanceof Uint8Array ? { __lc03bytes: hex(value) } :
        typeof value === 'bigint' ? { __lc03int: value.toString() } : value),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function parityError(s,error){assert.throws(()=>buildPolicy(s,metadata),{message:error});if(policyPython)assert.deepEqual(py('build',{spec:s,metadata}),{error});}
test('LC03 canonical policy bytes and named paths ignore declaration order',t=>{if(!policyPython)t.diagnostic('Python policy parity requires blake3');const p=buildPolicy(spec,metadata);assertPolicyArtifact(p);if(policyPython)assert.deepEqual(py('build',{spec,metadata}),{ok:p});assert.equal(p.policyEncoding,`03${a.policy.root}${b.policy.root}${'33'.repeat(32)}020100020001`);assert.deepEqual(p.paths.map(p=>[p.name,p.pathIndex,p.slots]),[['ownerOnly',0,[0]],['all',1,[0,1]]]);for(const branches of [spec.branches,[...spec.branches].reverse()])for(const paths of [spec.paths,[...spec.paths].reverse()])assert.deepEqual(buildPolicy({...spec,branches,paths},metadata),p);assert.equal(buildPolicy({...spec,name:'Renamed'},metadata).policyDigest,p.policyDigest);});
test('LC03 invalid slots roots paths data and bounds reject identically',()=>{const mutate=fn=>{const s=structuredClone(spec);fn(s);return s;};parityError(mutate(s=>s.branches[2].index=3),'policy slots');parityError(mutate(s=>s.branches[2].index=1),'policy slots');parityError(mutate(s=>s.branches[2].root=s.branches[0].root),'duplicate branch root');parityError(mutate(s=>s.paths[0].branches=['state']),'data branch in path');parityError(mutate(s=>s.paths[0].branches=['owner','owner']),'duplicate path slot');parityError(mutate(s=>s.paths[0].branches=['owner']),'duplicate path');parityError(mutate(s=>s.paths=[]),'policy branch/path count');parityError(mutate(s=>s.branches=Array(17).fill(s.branches[0])),'policy branch/path count');parityError(mutate(s=>s.paths=Array(17).fill(s.paths[0])),'policy branch/path count');});
test('LC03 named witnesses exact membership and canonical branch order',()=>{const p=buildPolicy(spec,metadata),ws=[witness('rules',b),witness('owner',a)],result=selectPolicyWitnesses(p,'all',ws);assert.deepEqual(result.witnesses.map(w=>w.branchIndex),[0,1]);if(policyPython)assert.deepEqual(py('select',{artifact:p,path:'all',witnesses:ws}),{ok:result});for(const [w,error] of [[[ws[0]],'policy witness membership'],[[...ws,witness('extra',a)],'policy witness membership'],[[ws[0],ws[0]],'duplicate named witness']]){assert.throws(()=>selectPolicyWitnesses(p,'all',w),{message:error});if(policyPython)assert.deepEqual(py('select',{artifact:p,path:'all',witnesses:w}),{error});}});
test('LC03 loaded artifacts and witness proofs/identities/kinds are checked',()=>{const p=buildPolicy(spec,metadata);const cases=[['proof',w=>w.artifact.methods[0].proof=['44'.repeat(32)],'policy program artifact'],['root',w=>w.artifact=b,'policy program identity'],['kind',w=>w.artifact.methods[0].invocation='mint','policy invocation kind'],['method',w=>w.methodName='missing','policy method'],['args',w=>w.arguments.extra=true,'policy arguments']];for(const [label,mutate,error] of cases){const w=structuredClone(witness('owner',a));mutate(w);assert.throws(()=>selectPolicyWitnesses(p,'ownerOnly',[w]),{message:error},label);if(policyPython)assert.deepEqual(py('select',{artifact:p,path:'ownerOnly',witnesses:[w]}),{error});}for(const mutate of [p=>p.policyEncoding='00',p=>p.policyDigest='00'.repeat(32),p=>p.paths[0].pathIndex=9,p=>p.branches.reverse()]){const q=structuredClone(p);mutate(q);assert.throws(()=>assertPolicyArtifact(q));if(policyPython)assert.ok(py('load',{artifact:q}).error);}});
test('LC03 mint has no output slot/path and rejects spend programs',()=>{const mint=compileContract('token A { mint run(delta: Amount) { require(delta > 0); } }',{contract:'A',bindings:{},languageVersion:1});const w={artifact:mint,methodName:'run',arguments:{}};const result=selectMintWitness(w);assert.equal(result.tokenId,mint.policy.root);assert.equal('branchIndex' in result,false);assert.equal('pathIndex' in result,false);if(policyPython)assert.deepEqual(py('mint',{witness:w}),{ok:result});assert.throws(()=>selectMintWitness(witness('owner',a)),{message:'policy invocation kind'});});
test('LC03 canonical JSON rejects ambiguous diagnostic encodings',()=>{assert.equal(canonicalPolicyJson({b:1,a:'x'}),'{"a":"x","b":1}');for(const value of [1.5,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>canonicalPolicyJson(value),{message:'policy JSON number'});assert.throws(()=>canonicalPolicyJson('é'),{message:'policy JSON string'});});

test('LC03 exact 16 branch/path bound and declaration permutations',()=>{
 const branches=Array.from({length:16},(_,i)=>({name:`b${i}`,index:i,kind:'spend',root:i.toString(16).padStart(64,'0'),artifactDigest:'44'.repeat(32)}));
 const full={name:'Bound',branches,paths:branches.map(b=>({name:`p${b.index}`,branches:[b.name]}))};
 const policy=buildPolicy(full,metadata);assertPolicyArtifact(policy);if(policyPython)assert.deepEqual(py('build',{spec:full,metadata}),{ok:policy});
 const permute=xs=>xs.length?xs.flatMap((x,i)=>permute(xs.filter((_,j)=>i!==j)).map(rest=>[x,...rest])):[[]];
 const expected=buildPolicy(spec,metadata);for(const branches of permute(spec.branches))for(const paths of permute(spec.paths))assert.deepEqual(buildPolicy({...spec,branches,paths},metadata),expected);
 const renamed=structuredClone(spec);renamed.branches[0].name='holder';renamed.paths.forEach(p=>p.branches=p.branches.map(n=>n==='owner'?'holder':n));assert.equal(buildPolicy(renamed,metadata).policyEncoding,expected.policyEncoding);
});
test('LC03 typed spend branch rejects mint and mandatory branch assertion is explicit',()=>{
 assert.deepEqual(spendPolicyBranch('owner',0,a),spec.branches[0]);
 const mint=compileContract('token A { mint run(delta: Amount) { require(delta > 0); } }',{contract:'A',bindings:{},languageVersion:1});assert.throws(()=>spendPolicyBranch('mint',0,mint),{message:'policy invocation kind'});
 const p=buildPolicy(spec,metadata);requireEveryPath(p,'owner');for(const n of ['rules','state','unknown'])assert.throws(()=>requireEveryPath(p,n),{message:'policy every path'});
});

test('LC03 named argument encoding/order and malformed loaded artifacts parity',()=>{
 const artifact=compileContract('contract Args { entry run(n: Int, z: Bytes32) { require(n == n); require(z == z); } }',{contract:'Args',bindings:{},optimize:false,languageVersion:1});
 const policy=buildPolicy({name:'Args',branches:[spendPolicyBranch('args',0,artifact)],paths:[{name:'call',branches:['args']}]},metadata);
 const w={branchName:'args',artifact,methodName:'run',arguments:{z:new Uint8Array(32),n:123n}};
 const result=selectPolicyWitnesses(policy,'call',[w]);assert.deepEqual(result.witnesses[0].argumentNames,['n','z']);assert.equal(result.witnesses[0].argumentOrder[0],'7b'+'00'.repeat(15));if(policyPython)assert.deepEqual(py('select',{artifact:policy,path:'call',witnesses:[w]}),{ok:result});
 w.arguments.z=new Uint8Array(31);assert.throws(()=>selectPolicyWitnesses(policy,'call',[w]),{message:'policy argument value'});if(policyPython)assert.deepEqual(py('select',{artifact:policy,path:'call',witnesses:[w]}),{error:'policy argument value'});
 for(const malformed of [null,{}, {...policy,paths:[{name:'x',slots:[false]}]}]){assert.throws(()=>assertPolicyArtifact(malformed),{message:'policy artifact structure'});if(policyPython)assert.deepEqual(py('load',{artifact:malformed}),{error:'policy artifact structure'});}
 const mint=compileContract('token A { mint run(delta: Amount) { require(delta > 0); } }',{contract:'A',bindings:{},languageVersion:1});const mw={artifact:mint,methodName:'run',arguments:{},branchIndex:0};assert.throws(()=>selectMintWitness(mw),{message:'mint policy selector'});if(policyPython)assert.deepEqual(py('mint',{witness:mw}),{error:'mint policy selector'});
});

test('LC03 malformed index types reject before sorting with exact peer errors',()=>{
 for(const index of [null,true,'0',0.5,-1,16]) {const invalid=structuredClone(spec);invalid.branches[1].index=index;parityError(invalid,'policy slots');}
});
test('LC03 closed schema rejects unknown fields at builder and loader boundaries',()=>{
 for(const mutate of [s=>s.extra=1,s=>s.branches[0].extra=1,s=>s.paths[0].extra=1]) {const invalid=structuredClone(spec);mutate(invalid);parityError(invalid,'policy unknown field');}
 const policy=buildPolicy(spec,metadata);
 for(const mutate of [p=>p.extra=1,p=>p.branches[0].extra=1,p=>p.paths[0].extra=1]) {const invalid=structuredClone(policy);mutate(invalid);assert.throws(()=>assertPolicyArtifact(invalid),{message:'policy unknown field'});if(policyPython)assert.deepEqual(py('load',{artifact:invalid}),{error:'policy unknown field'});}
 const extra={...metadata,extra:1};assert.throws(()=>buildPolicy(spec,extra),{message:'policy unknown field'});if(policyPython)assert.deepEqual(py('build',{spec,metadata:extra}),{error:'policy unknown field'});
});
test('LC03 real LC02 guard artifacts select and independently execute under both invocation kinds',t=>{
 const fixtures=[];
 for(const optimize of [false,true]) {
  const spend=compileContract('contract C { entry use(x: Int) { require(x > 0); } }',{contract:'C',bindings:{},languageVersion:1,optimize});
  const mint=compileContract('token C { mint issue(delta: Amount, x: Int) { require(x > 0); require(delta > 0); } }',{contract:'C',bindings:{},languageVersion:1,optimize});
  const policy=buildPolicy({name:'RealGuard',branches:[spendPolicyBranch('spend',0,spend)],paths:[{name:'call',branches:['spend']}]},metadata);
  const witnesses=[{branchName:'spend',artifact:spend,methodName:'use',arguments:{x:1n}}];
  const result=selectPolicyWitnesses(policy,'call',witnesses);if(policyPython)assert.deepEqual(py('select',{artifact:policy,path:'call',witnesses}),{ok:result});
  const witness={artifact:mint,methodName:'issue',arguments:{x:1n}};if(policyPython)assert.deepEqual(py('mint',{witness}),{ok:selectMintWitness(witness)});
  for(const [kind,artifact] of [['spend',spend],['mint',mint]]) {assert.equal(artifact.methods[0].sourceMap[0].op,'INVOCATIONKIND');fixtures.push({kind,method:artifact.methods[0]});}
 }
 const vm=referencePython();
 if(!vm){t.diagnostic('set LOTUS_V2_PYTHON to a Python with the reference VM requirements');return;}
 const run=spawnSync(vm.python,[new URL('./lc02-vm.py',import.meta.url).pathname],{input:JSON.stringify(fixtures),encoding:'utf8',env:{...process.env,PYTHONPATH:vm.reference}});
 assert.equal(run.status,0,run.stderr||run.stdout);assert.match(run.stdout,/16 cases passed/);
});

function signedPolicy(commitmentProfile) {
  const profile = commitmentProfile ? { commitmentProfile } : {};
  const source = 'contract Guard<key: PublicKey> { entry run(signature: Signature) { require(checksig(signature, key)); } }';
  const secrets = [1, 2].map(n => unhex(n.toString(16).padStart(64, '0')));
  const programs = secrets.map(secret => compileContract(source, {
    contract: 'Guard',
    bindings: { Guard: { key: hex(schnorr.getPublicKey(secret)) } },
    languageVersion: 1,
    ...profile,
  }));
  const witnesses = [witness('owner', programs[0]), witness('rules', programs[1])].map(item => ({
    ...item, arguments: { signature: null },
  }));
  const spec = {
    name: 'NamedSpend',
    branches: [
      spendPolicyBranch('rules', 1, programs[1]),
      { name: 'memo', index: 2, kind: 'data', root: '33'.repeat(32) },
      spendPolicyBranch('owner', 0, programs[0]),
    ],
    paths: [{ name: 'both', branches: ['rules', 'owner'] }, { name: 'ownerOnly', branches: ['owner'] }],
  };
  const policyMetadata = { ...metadata, ...profile };
  const policy = buildPolicy(spec, policyMetadata);
  const coin = { flags: 0, value: 100_000n, branches: policy.branches.map(b => b.root), paths: policy.paths.map(p => p.slots) };
  const context = {
    ...profile, chainId: '44'.repeat(32), prevTxid: '11'.repeat(32), prevIndex: 0,
    coin, outputs: [{ flags: 0, value: 90_000n, branches: [programs[0].policy.root], paths: [[0]] }],
    fee: { parameters: { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n } },
  };
  const plan = preparePolicySpend(JSON.parse(JSON.stringify(policy)), 'both', [...witnesses].reverse(), context);
  const { coin: resolvedCoin, prevTxid, prevIndex, ...intent } = context;
  const baseline = prepareTransactionCall({
    ...intent,
    profile: programs[0].target,
    inputs: [{
      kind: 'spend', coin: resolvedCoin, prevTxid, prevIndex, sequence: 0xffffffff, pathIndex: 1,
      witnesses: witnesses.map(({ artifact, methodName, arguments: args }) => ({ artifact, methodName, args })),
    }],
  });
  assert.deepEqual(plan.intent, baseline.intent);
  assert.deepEqual(plan.unsignedWire, baseline.unsignedWire);
  assert.deepEqual(plan.requests, baseline.requests);
  assert.deepEqual(plan.requests.map(request => request.branchIndex), [0, 1]);
  const signatures = Object.fromEntries(plan.requests.map((request, index) => [
    request.key, schnorr.sign(unhex(request.digest), secrets[index], new Uint8Array(32)),
  ]));
  const final = finalizeTransactionCall(plan, signatures);
  assert.deepEqual(final, finalizeTransactionCall(baseline, signatures));
  assert.equal(hex(encodeAssetOutput(coin)).slice(18), policy.policyEncoding);
  const prefix = commitmentProfile === 'reset' ? 'Lotus/' : 'Lotus/v2/';
  const policyPreimage = Buffer.concat([Buffer.from(`${prefix}app/policy/1\0`), unhex(policy.policyEncoding)]);
  assert.equal(policy.policyDigest, hex(blake3(policyPreimage)));
  return { policy, witnesses, context, plan, final, spec, policyMetadata, signatures };
}

test('LC03 named spend keeps commissioned encoding and plans with explicit reset commitments', () => {
  const commissioned = signedPolicy();
  const reset = signedPolicy('reset');
  assert.deepEqual(signedPolicy().final, commissioned.final);
  assert.equal(commissioned.policy.commitmentProfile, undefined);
  assert.deepEqual(reset.policy.branches.map(branch => branch.commitmentProfile), ['reset', 'reset', undefined]);
  assert.notEqual(reset.policy.policyDigest, commissioned.policy.policyDigest);

  assert.throws(() => preparePolicySpend(reset.policy, 'both', reset.witnesses, commissioned.context), /policy commitment profile/);
  assert.throws(() => preparePolicySpend(reset.policy, 'both', [reset.witnesses[0], commissioned.witnesses[1]], reset.context), /program commitment profile/);
  const wrongLayout = { ...reset.context, coin: { ...reset.context.coin, paths: [[0, 1]] } };
  assert.throws(() => preparePolicySpend(reset.policy, 'both', reset.witnesses, wrongLayout), /resolved coin/);
  const relabeled = { ...commissioned.policy, commitmentProfile: 'reset' };
  assert.throws(() => assertPolicyArtifact(relabeled), /branch commitment profile/);
  const badProof = structuredClone(reset.witnesses);
  badProof[0].artifact.methods[0].proof.push('55'.repeat(32));
  assert.throws(() => preparePolicySpend(reset.policy, 'both', badProof, reset.context), /policy program artifact/);
});

test('LC03 Python matches both named spend profiles and rejects inconsistent metadata', t => {
  if (!policyPython) return t.skip('Python policy parity requires blake3');
  const commissioned = signedPolicy();
  const reset = signedPolicy('reset');
  const cases = [commissioned, reset, commissioned].map(({ policy, witnesses, context, plan, final, spec, policyMetadata, signatures }) => ({
    policy, context, spec, metadata: policyMetadata, witnesses: [...witnesses].reverse(),
    signatures: Object.fromEntries(Object.entries(signatures).map(([key, bytes]) => [key, hex(bytes)])),
    expected: {
      policyJson: canonicalPolicyJson(policy),
      selection: selectPolicyWitnesses(policy, 'both', witnesses, context.commitmentProfile),
      intent: plan.intent, requests: plan.requests, projectedFullBytes: plan.projectedFullBytes,
      unsignedWire: hex(plan.unsignedWire), wire: hex(final.wire), txid: final.txid, txhash: final.txhash,
    },
  }));

  const { policy, witnesses, context } = reset;
  const { commitmentProfile: _, ...unmarkedContext } = context;
  const wrongProof = structuredClone(witnesses);
  wrongProof[0].artifact.methods[0].proof.push('55'.repeat(32));
  const rejected = [
    [policy, witnesses, unmarkedContext, 'policy commitment profile does not match call context'],
    [policy, witnesses, { ...context, commitmentProfile: 'commissioned' }, 'policy commitment profile does not match call context'],
    [commissioned.policy, commissioned.witnesses, context, 'policy commitment profile does not match call context'],
    [policy, [witnesses[0], commissioned.witnesses[1]], context, 'policy program commitment profile'],
    [policy, wrongProof, context, 'policy program artifact'],
    [policy, witnesses, { ...context, coin: { ...context.coin, branches: [...context.coin.branches].reverse() } }, 'policy does not match resolved coin'],
    [policy, witnesses, { ...context, coin: { ...context.coin, paths: [[0, 1]] } }, 'policy does not match resolved coin'],
    [policy, witnesses, { ...context, coin: { ...context.coin, paths: [[0], [0, true]] } }, 'policy does not match resolved coin'],
    [{ ...commissioned.policy, commitmentProfile: 'reset' }, commissioned.witnesses, context, 'policy branch commitment profile'],
    [{ ...policy, branches: policy.branches.map(b => b.kind === 'data' ? { ...b, commitmentProfile: 'reset' } : b) }, witnesses, context, 'data commitment profile'],
  ].map(([policy, witnesses, context, error]) => {
    assert.throws(() => preparePolicySpend(policy, 'both', witnesses, context), { message: error });
    return { policy, witnesses, context, expected: { error } };
  });
  const input = JSON.stringify([...cases, ...rejected].map(({ expected, ...item }) => item),
    (_key, value) => typeof value === 'bigint' ? Number(value) : value);
  const runner = fileURLToPath(new URL('./lc03-named-spend.py', import.meta.url));
  const result = spawnSync(policyPython, [runner], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const expected = JSON.stringify([...cases, ...rejected].map(item => item.expected),
    (_key, value) => typeof value === 'bigint' ? Number(value) : value);
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(expected));
});

test('LC03 independent VMs authenticate both signatures only in the matching domain', t => {
  const vm = referencePython(['blake3', 'coincurve']);
  if (!vm) return t.skip('reference VM and Python signature dependencies are required');
  const resetReference = fileURLToPath(new URL('../../lotus-v2-reference/', import.meta.url));
  const runner = fileURLToPath(new URL('./reference-signing.py', import.meta.url));
  for (const [profile, matching, opposite] of [
    [undefined, vm.reference, resetReference],
    ['reset', resetReference, vm.reference],
  ]) {
    const { context, plan, final } = signedPolicy(profile);
    const payload = {
      wire: hex(final.wire), chain: context.chainId,
      coins: [{ ...context.coin, value: context.coin.value.toString() }],
      messages: [[0, 0, 0, null], [0, 1, 0, null]],
      run: [[0, 0], [0, 1]],
    };
    const evaluate = reference => {
      const check = spawnSync(vm.python, [runner], {
        input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, PYTHONPATH: reference },
      });
      assert.equal(check.status, 0, check.stderr);
      return JSON.parse(check.stdout);
    };
    const valid = evaluate(matching);
    assert.deepEqual(valid.messages, plan.requests.map(request => request.digest));
    assert.deepEqual(valid.run.map(result => result.status), ['accepted', 'accepted']);
    assert.deepEqual(evaluate(opposite).run.map(result => result.status), ['rejected', 'rejected']);
  }
});

const mintSource = `token Issued<issuer: PublicKey> {
  mint issue(amount: Amount, signature: Signature, approved: Bool) {
    require(amount > 0);
    require(approved);
    require(checksig(signature, issuer));
  }
}`;
const mintKey = unhex('00'.repeat(31) + '03');
const issuer = hex(schnorr.getPublicKey(mintKey));

function namedMint(commitmentProfile) {
  return {
    artifact: compileContract(mintSource, {
      contract: 'Issued', bindings: { Issued: { issuer } }, languageVersion: 1,
      ...(commitmentProfile ? { commitmentProfile } : {}),
    }),
    methodName: 'issue',
    arguments: { approved: true, signature: null },
  };
}

test('LC03 reset mint requires explicit profile and preserves the named selector shape', t => {
  const commissioned = namedMint();
  const reset = namedMint('reset');
  const before = selectMintWitness(commissioned);
  const selected = selectMintWitness(reset, 'reset');
  if (policyPython) {
    assert.deepEqual(py('mint', { witness: commissioned }), { ok: before });
    assert.deepEqual(py('mint', { witness: reset, commitmentProfile: 'reset' }), { ok: selected });
  } else {
    t.diagnostic('Python policy parity requires blake3');
  }
  assert.deepEqual(Object.keys(selected), Object.keys(before));
  assert.equal(selected.tokenId, reset.artifact.policy.root);
  assert.equal(selected.leaf, reset.artifact.methods[0].leaf);
  assert.deepEqual(selected.argumentNames, ['signature', 'approved']);
  assert.deepEqual(selected.argumentOrder, [null, '01' + '00'.repeat(15)]);
  const reject = (witness, commitmentProfile, error) => {
    assert.throws(() => selectMintWitness(witness, commitmentProfile), { message: error });
    if (policyPython) assert.deepEqual(py('mint', { witness, commitmentProfile }), { error });
  };
  reject(reset, undefined, 'policy program commitment profile');
  reject(reset, 'commissioned', 'policy program commitment profile');
  reject(commissioned, 'reset', 'policy program commitment profile');
  reject(reset, 'unknown', 'unsupported commitment profile');
  for (const field of ['branchName', 'branchIndex', 'pathName', 'pathIndex']) {
    assert.equal(Object.hasOwn(selected, field), false);
    reject({ ...reset, [field]: 0 }, 'reset', 'mint policy selector');
  }
  reject({ ...reset, arguments: { ...reset.arguments, amount: 1n } }, 'reset', 'policy arguments');
  reject({ ...reset, arguments: { signature: null } }, 'reset', 'policy arguments');
  reject({ ...reset, arguments: { ...reset.arguments, approved: 1n } }, 'reset', 'policy argument value');
  reject({ ...reset, methodName: 'missing' }, 'reset', 'policy method');
  const tampered = structuredClone(reset);
  tampered.artifact.methods[0].proof.push('11'.repeat(32));
  reject(tampered, 'reset', 'policy program artifact');
});

test('LC03 reset named mint signs with the shared mint fee and selector rules', t => {
  const vectors = JSON.parse(readFileSync(new URL('../../lotus-v2-reference/vectors/fee_vectors.json', import.meta.url)));
  assert.equal(vectors.schema, 'lotus/fee-vectors/11');
  const row = vectors.vectors.find(vector => vector.name === 'token-mint');
  assert.ok(row);
  const rates = {
    relayAtomsPerKcu: BigInt(row.rate_per_kcu),
    floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
    dustLimitAtoms: BigInt(row.inputs.dust_limit_atoms),
  };
  const referenceCost = transactionCost(row.size_bytes, row.cost.invocation_charges_cu.map(BigInt));
  const referenceFee = relayFee(referenceCost, row.token_outputs, row.coins_spent, row.coins_created, rates);
  assert.equal(referenceFee.minimumFeeAtoms, BigInt(row.relay_fee_atoms));
  assert.equal(referenceFee.tokenOutputBurnAtoms, BigInt(row.token_burn_atoms));

  // The shared wire uses the original mint method. The named method has an invocation guard.
  const legacyMint = compileContract(
    'token Issued<issuer: PublicKey> { function issue(amount: Amount, signature: Signature) { require(checksig(signature, issuer)); } }',
    { contract: 'Issued', bindings: { Issued: { issuer } }, commitmentProfile: 'reset' },
  );
  assert.equal(legacyMint.policy.root, row.spent_coins.find(input => input.kind === 'mint').token_id);
  assert.ok(row.transaction_hex.includes(legacyMint.methods[0].scriptHex));

  const mint = namedMint('reset');
  const selected = selectMintWitness(mint, 'reset');
  const funding = compileContract(
    'contract Funding<owner: PublicKey> { entry spend(signature: Signature) { require(checksig(signature, owner)); } }',
    { contract: 'Funding', bindings: { Funding: { owner: issuer } }, languageVersion: 1, commitmentProfile: 'reset' },
  );
  const spent = row.spent_coins.find(input => input.kind === 'v2');
  const coin = { flags: 0, value: BigInt(spent.value), branches: [funding.policy.root], paths: [[0]] };
  const { value, ...change } = coin;
  const delta = 1_000_000n;
  const context = {
    commitmentProfile: 'reset',
    chainId: vectors.profile.chain_id,
    fee: { parameters: rates },
    inputs: [{
      kind: 'spend', prevTxid: spent.outpoint_txid, prevIndex: spent.outpoint_index,
      sequence: 0xffffffff, coin, pathIndex: 0,
      witnesses: [{ artifact: funding, methodName: 'spend', args: { signature: null } }],
    }],
    outputs: [{ ...change, flags: 1, value: delta, tokenId: selected.tokenId }],
    change: { output: change },
  };
  const plan = prepareTransactionCall(contractMintIntent(mint.artifact, selected.methodName, context, mint.arguments));
  const request = plan.requests.find(item => item.inputIndex === 1);
  assert.deepEqual([request.mode, request.branchIndex, request.tokenId, request.positiveDelta, request.leaf],
    [0, undefined, selected.tokenId, delta, selected.leaf]);
  assert.equal(plan.feeRequirement.tokenOutputBurnAtoms, BigInt(row.token_burn_atoms));
  assert.equal(plan.feeAtoms, plan.requiredFeeAtoms);
  const signatures = Object.fromEntries(plan.requests.map(item => [
    item.key, schnorr.sign(unhex(item.digest), mintKey, new Uint8Array(32)),
  ]));
  const final = finalizeTransactionCall(plan, signatures);
  if (policyPython) {
    const unsignedWire = hex(plan.unsignedWire);
    const { txid, txhash } = final;
    const expected = JSON.parse(JSON.stringify({
      intent: plan.intent, requests: plan.requests, unsignedWire, wire: hex(final.wire), txid, txhash,
    }, (_key, value) => {
      if (typeof value !== 'bigint') return value;
      const number = Number(value);
      assert.ok(Number.isSafeInteger(number));
      return number;
    }));
    assert.deepEqual(py('mint-plan', { witness: mint, context, signatures }), { ok: expected });
  }

  const reference = fileURLToPath(new URL('../../lotus-v2-reference/', import.meta.url));
  const python = pythonWith(['lotus_v2_reference', 'blake3', 'coincurve'], reference);
  if (!python) {
    t.diagnostic('reset reference VM and Python signature dependencies are required for the independent check');
    return;
  }
  const runner = fileURLToPath(new URL('./reference-signing.py', import.meta.url));
  const run = spawnSync(python, [runner], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: reference },
    input: JSON.stringify({
      wire: hex(final.wire), chain: vectors.profile.chain_id,
      coins: [{ ...coin, value: value.toString() }, null],
      messages: [[0, 0, 0, null], [1, 0, 0, hex(uint(delta, 16))]],
      run: [[0, 0], [1, 0]],
    }),
  });
  assert.equal(run.status, 0, run.stderr);
  const observed = JSON.parse(run.stdout);
  assert.deepEqual(observed.messages, plan.requests.map(item => item.digest));
  assert.deepEqual(observed.run.map(result => result.status), ['accepted', 'accepted']);
});
