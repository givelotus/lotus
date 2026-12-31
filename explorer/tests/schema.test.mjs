// Synthetic fixtures conform to the reviewed contract, including full native locations.
import {test} from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client,PendingView,validateRoute,validateStatus,ApiError} from '../dist/client.js';
const h='ab'.repeat(32),x='cd'.repeat(32),loc={block_id:h,height:'0',tx_index:'0'},full={...loc,txid:h,txhash:x};
const out={txid:h,out_idx:'0',flags:'1',value:'1',has_token:true,token_id:h,is_burn:false,branches:[h],paths:[['0']],creation:full,spend:null};
const tx={txid:h,txhash:x,location:loc,status:'confirmed',confirmations:'1',input_count:'1',output_count:'1',wire_size:'2',lock:'0',core_available:true,witness_available:true,wire_available:true,finality:'unknown',accounting:{availability:'unknown'}};
const block={block_id:h,prev_id:h,height:'0',time:'0',size:'134',tx_count:'1',status:'confirmed',confirmations:'1',header_wire:'00'.repeat(134),header:{prev_id:h,bits:'0',time:'0',nonce:'0',version:'0',size:'134',height:'0',tx_root:h,state_root:h},body_availability:'complete',finality:'unknown'};
const asset={token_id:h,first_seen:full,event_count:'1',output_count:'1',metadata:{availability:'unknown',name:null,symbol:null,decimals:null,issuer:null,mint_cap:null},supply:{availability:'unknown'}};
const input={input_index:'0',flags:'1',kind:'spend',prev_txid:h,prev_index:'0',sequence:'0',path_index:'0',witness_count:'1',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'complete',output:Object.fromEntries(Object.entries(out).filter(([k])=>k!=='spend'))}};
const witness={witness_index:'0',script:{offset:'0',length:'1'},siblings:{count:'1',table_ref:{offset:'1',length:'33'},inline:[h]},arguments:{count:'1',table_ref:{offset:'34',length:'2'},inline:[{offset:'35',length:'1'}]}};
const wire={txid:h,txhash:x,total_bytes:'2',offset:'0',bytes_hex:'aabb',next_offset:null};
const event={token_id:h,location:full,spent_units:'1',output_units:'1',explicit_burn_units:'0',minted_units:'0',implicit_burn_units:'0',has_mint_input:false};
const page=items=>({items,next_cursor:null,exhausted:true});
const coverage={from_height:'0',through_height:'0',complete:true,scope:'canonical_confirmed'};
const snapshot={chain_id:h,genesis:h,profile_id:h,tip:h,height:'0',service_epoch:'review',generation:'1'};
const env=data=>({api_version:'1',snapshot_token:'opaque',snapshot,coverage,data});
const status={api_version:'1',ready:true,reason:'ready',indexed_anchor:{block_id:h,height:'0'},authoritative_anchor:{block_id:h,height:'0'},service_epoch:'review',generation:'1',binding:{chain_id:h,genesis:h,profile_id:h},coverage,capabilities:{blocks:true,transactions:true,transaction_wire:true,outputs:true,assets:true,asset_events:true,branches:true,accepted_pool:false,detached_history:false,finality:false},limits:{request_bytes:'32768',response_bytes:'262144',page_size:'100',cursor_bytes:'2048',wire_chunk_bytes:'32768',examined_records:'1024',key_reads:'4096'}};
const routeFixtures=[['/blocks',page([block])],['/blocks/'+h,block],['/blocks/by-height/0',block],['/blocks/'+h+'/transactions',page([tx])],['/transactions/by-id/'+h,tx],['/transactions/by-hash/'+x,tx],['/transactions/by-id/'+h+'/inputs',page([input])],['/transactions/by-id/'+h+'/outputs',page([out])],['/transactions/by-id/'+h+'/witnesses?input_index=0',page([witness])],['/transactions/by-id/'+h+'/wire?offset=0&length=32768',wire],['/outputs/'+h+'/0',out],['/assets',page([asset])],['/assets/'+h,asset],['/assets/'+h+'/events',page([event])],['/assets/'+h+'/outputs?view=history',page([out])],['/assets/'+h+'/outputs?view=unspent',page([out])],['/branches/outputs',{...page([{record:out,matching_positions:['0']}]),posting_reads:'1',work:'1'}],['/branches/utxos',{...page([{record:out,matching_positions:['0']}]),posting_reads:'1',work:'1'}]];
// Each required primitive is mutated independently; validators must reject before rendering.
function leaves(value,path=[]){if(value&&typeof value==='object')return Object.entries(value).flatMap(([k,v])=>leaves(v,[...path,k]));return [[path,value]];}
function set(value,path,replacement){let o=value;for(const k of path.slice(0,-1))o=o[k];o[path.at(-1)]=replacement;}
test('all 18 data routes validate required primitives and reject null/wrong primitive mutations',()=>{
 for(const [route,data] of routeFixtures){validateRoute(route,data);for(const [path,value] of leaves(data)){
  // Optional nulls are deliberately valid; extra block detail fields on block list are ignored.
  if(value===null||route==='/blocks'&&['header_wire','header','body_availability','finality'].includes(path[2])||route.endsWith('/transactions')&&['lock','core_available','witness_available','wire_available','finality','accounting'].includes(path[2]))continue;
  for(const replacement of [null,typeof value==='boolean'?'true':false]){const bad=structuredClone(data);set(bad,path,replacement);assert.throws(()=>validateRoute(route,bad),route+' '+path.join('.')+'='+replacement);}
 }}
});
test('independent review malformed response regressions remain rejected',()=>{
 const cases=[['/outputs/'+h+'/0',{...out,value:null}],['/outputs/'+h+'/0',{...out,out_idx:'4294967296'}],['/outputs/'+h+'/0',{...out,spend:{}}],['/transactions/by-id/'+h+'/inputs',page([{...input,flags:'3',path_index:null,resolved_coin:{availability:'complete'}}])],['/assets/'+h,{...asset,metadata:{availability:'unknown',name:'Trusted issuer',issuer:'verified'}}],['/transactions/by-id/'+x,tx],['/transactions/by-id/'+h+'/wire?offset=0&length=32768',{...wire,total_bytes:'0',offset:'1'}],['/blocks/'+h,{...block,header:false}],['/blocks',{items:[],next_cursor:'x'.repeat(2049),exhausted:true}],['/blocks',{items:[],next_cursor:'cursor',exhausted:true}],['/branches/outputs',page([])],['/outputs/'+h+'/0',{...out,paths:[['1']]}]];
 for(const [route,data] of cases)assert.throws(()=>validateRoute(route,data),route);
 // Raw native outputs preserve the token_id field even when not interpreted as a token.
 validateRoute('/outputs/'+h+'/0',{...out,has_token:false,token_id:h});
 validateRoute('/blocks',{items:[],next_cursor:'next',exhausted:false});
});
test('branch replies keep pending outputs outside confirmed pages',()=>{
 const match=record=>({record,matching_positions:['0']});
 const pending={...out,txid:x,creation:null,tx_status:'frozen'};
 const tracked={...out,unconfirmed_spend:{txid:x,input_index:'0',tx_status:'unconfirmed'}};
 const routes=['/branches/outputs','/branches/utxos'];
 for(const route of routes){
  const data={...page([match(tracked)]),unconfirmed_items:[match(pending)],posting_reads:'1',work:'1'};
  validateRoute(route,data);
  assert.throws(()=>validateRoute(route,data,{cursor:'next'}),/only returned on the first page/);
  assert.throws(()=>validateRoute(route,{...data,items:[match(pending)]}));
  assert.throws(()=>validateRoute(route,{...data,unconfirmed_items:[match({...pending,txid:h})]}),/Duplicate branch output/);
  assert.throws(()=>validateRoute(route,{...data,unconfirmed_items:[match({...pending,creation:full})]}),/Expected null/);
  assert.throws(()=>validateRoute(route,{...data,items:[match({...tracked,unconfirmed_spend:{...tracked.unconfirmed_spend,tx_status:'confirmed'}})]}),/pending transaction status/);
 }
});
test('pending lookup validates identity and pending state separately from confirmed envelopes',async()=>{
 const signal=new AbortController().signal;
 const read=reply=>new Client('http://localhost',async url=>{
  assert.equal(url.pathname,'/api/v1/explorer/transactions/by-id/'+x+'/pending');
  assert.equal(url.search,'');
  return reply;
 }).pendingTransaction(x,signal);
 assert.equal(await read(new Response(null,{status:404})),null);
 assert.deepEqual(await read(Response.json({api_version:'1',txid:x,tx_status:'frozen'})),{txid:x,tx_status:'frozen'});
 await assert.rejects(read(Response.json({api_version:'1',txid:h,tx_status:'unconfirmed'})),/pending transaction identity/);
 await assert.rejects(read(Response.json({api_version:'1',txid:x,tx_status:'confirmed'})),/pending transaction status/);
});
test('waiting transaction parts are checked against its ID and never look confirmed',async()=>{
 const waiting=JSON.parse(readFileSync(new URL('./fixtures/waiting-tx.json',import.meta.url),'utf8'));
 const id=waiting[''].txid,signal=new AbortController().signal,base='/transactions/by-id/'+id;
 const view=change=>new PendingView(new Client('http://localhost',async url=>{
  const reply=structuredClone(waiting[url.pathname.split('/pending')[1]]);change?.(reply.data);return Response.json(reply);
 }),signal,id);
 for(const part of ['/inputs','/outputs','/wire'])assert.deepEqual((await view().get(base+part)).data,waiting[part].data);
 const spent=o=>{Object.assign(o.items[0],{path_index:null,witness_count:null});};
 await view(spent).get(base+'/inputs');
 await assert.rejects(view(o=>{o.items[0].witness_count=null;}).get(base+'/inputs'));
 await assert.rejects(view(o=>{o.items[0].tx_status='confirmed';}).get(base+'/outputs'),/pending transaction status/);
 await assert.rejects(view(o=>{o.items[0].txid=h;}).get(base+'/outputs'),/Wrong output transaction/);
 await assert.rejects(view(o=>{o.txid=h;}).get(base+'/wire'),/Wrong wire identity/);
 const gone=new PendingView(new Client('http://localhost',async()=>new Response(null,{status:404})),signal,id);
 await assert.rejects(gone.get(base+'/inputs'),/no longer waiting/);
});
test('individual confirmed output amounts have an inclusive 2^62 limit', async () => {
  const native = {...out, flags: '0', has_token: false, token_id: '00'.repeat(32)};
  const read = (route, data) => new Client('http://localhost', async () => Response.json(env(data)))
    .request(route, new AbortController().signal);
  const max = '4611686018427387904';
  const aboveMax = '4611686018427387905';
  for (const [route, record] of [
    ['/outputs/' + h + '/0', value => ({...native, value})],
    ['/transactions/by-id/' + h + '/outputs', value => page([{...out, value}])],
    ['/transactions/by-id/' + h + '/inputs', value => page([{
      ...input, resolved_coin: {...input.resolved_coin, output: {...input.resolved_coin.output, value}},
    }])],
  ]) {
    const atLimit = record(max);
    assert.deepEqual((await read(route, atLimit)).data, atLimit, route);
    await assert.rejects(read(route, record(aboveMax)), /Invalid canonical unsigned integer/, route);
  }
});
test('confirmed block summaries accept up to the full transaction-count limit', () => {
  const archive = JSON.parse(readFileSync(new URL('../../tools/lotus-v2-reference/fixtures/regtest_node_blocks.json', import.meta.url)));
  const captured = archive.blocks.find(item => item.height === 115);
  const wire = Buffer.from(captured.wire, 'hex');
  const header = {
    prev_id: wire.subarray(0, 32).toString('hex'), bits: String(wire.readUInt32LE(32)),
    time: String(wire.readUIntLE(36, 6)), nonce: String(wire.readBigUInt64LE(42)), version: String(wire.readUInt32LE(50)),
    size: String(wire.readBigUInt64LE(54)), height: String(wire.readBigUInt64LE(62)),
    tx_root: wire.subarray(70, 102).toString('hex'), state_root: wire.subarray(102, 134).toString('hex'),
  };
  const summary = {...block, prev_id: header.prev_id, height: header.height, time: header.time, size: header.size,
    header_wire: wire.subarray(0, 134).toString('hex'), header, tx_count: String(wire.readUInt32LE(134))};
  assert.equal(summary.tx_count, '2');
  for (const [route, wrap] of [
    ['/blocks', record => page([record])],
    ['/blocks/by-height/115', record => record],
    ['/blocks/' + h, record => record],
  ]) {
    validateRoute(route, wrap(summary));
    validateRoute(route, wrap({...summary, tx_count: '33554432'}));
    assert.throws(() => validateRoute(route, wrap({...summary, tx_count: '33554433'})), /Invalid canonical unsigned integer/, route);
  }
});
test('witness table counts, proof hashes, byte ranges and arguments are strict',()=>{for(const mutate of [w=>w.siblings.inline=['bad'],w=>w.siblings.count='2',w=>w.arguments.inline=['bad'],w=>w.arguments.inline[0].length=null,w=>w.script={offset:'18446744073709551615',length:'1'}]){const w=structuredClone(witness);mutate(w);assert.throws(()=>validateRoute('/transactions/by-id/'+h+'/witnesses',page([w])));}});
test('wire replies fill the requested range up to the confirmed transaction end', () => {
  const path = '/transactions/by-id/' + h + '/wire';
  const first = { ...wire, bytes_hex: 'aa', next_offset: '1' };
  validateRoute(path + '?length=1', first);
  validateRoute(path + '?offset=1&length=32768', { ...wire, offset: '1', bytes_hex: 'bb' });
  validateRoute(path + '?offset=2', { ...wire, offset: '2', bytes_hex: '' });
  assert.throws(() => validateRoute(path + '?length=2', first), /Invalid wire range/);
  assert.throws(() => validateRoute(path, { ...wire, total_bytes: '0', bytes_hex: '' }), /Invalid wire range/);
  const maxOffset = '18446744073709551615';
  assert.throws(() => validateRoute(path + '?offset=' + maxOffset + '&length=1', {
    ...wire, total_bytes: maxOffset, offset: maxOffset, bytes_hex: '',
  }), /Invalid wire range/);
});
test('status requires complete typed anchors/binding/limits/capabilities and known readiness',()=>{
 validateStatus(status);for(const key of Object.keys(status)){const bad=structuredClone(status);delete bad[key];assert.throws(()=>validateStatus(bad),'missing '+key);}
 for(const mutate of [s=>s.reason='invented',s=>s.capabilities.accepted_pool=true,s=>s.capabilities.finality='unknown',s=>s.capabilities.detached_history=true,s=>s.indexed_anchor.height=null,s=>s.authoritative_anchor.block_id=x,s=>s.limits.page_size='101',s=>s.binding.chain_id=null]){const bad=structuredClone(status);mutate(bad);assert.throws(()=>validateStatus(bad));}
 const withFee={...status,fee_rate:{atoms_per_kcu:'14800',height:'1',floor_atoms_per_kcu:'3700',block_id:h}};
 validateStatus(withFee);
 const olderFee=structuredClone(withFee);delete olderFee.fee_rate.block_id;validateStatus(olderFee);
 for(const mutate of [s=>s.fee_rate.block_id='abcd',s=>s.fee_rate.block_id=null,s=>s.fee_rate.atoms_per_kcu=14800,s=>delete s.fee_rate.floor_atoms_per_kcu]){const bad=structuredClone(withFee);mutate(bad);assert.throws(()=>validateStatus(bad));}
 const unavailable={...status,ready:false,reason:'authority_unknown',indexed_anchor:null,authoritative_anchor:null,generation:null,coverage:null};validateStatus(unavailable);
});
test('published finality metadata preserves the confirmed-record checks', () => {
  const detailRoutes = [
    ['/blocks/' + h, block],
    ['/blocks/by-height/0', block],
    ['/transactions/by-id/' + h, tx],
    ['/transactions/by-hash/' + x, tx],
  ];
  for (const [capability, finality] of [[false, 'unknown'], [true, 'unknown'], [true, 'finalized']]) {
    validateStatus({ ...status, capabilities: { ...status.capabilities, finality: capability } });
    for (const [route, record] of detailRoutes) {
      validateRoute(route, { ...record, finality });
    }
  }
  for (const capability of [undefined, null, 1, 'true']) {
    assert.throws(() => validateStatus({ ...status, capabilities: { ...status.capabilities, finality: capability } }));
  }
  for (const [route, record] of detailRoutes) {
    for (const finality of [undefined, null, false, 'final', 'not final', 'FINALIZED', '']) {
      assert.throws(() => validateRoute(route, { ...record, finality }));
    }
    assert.throws(() => validateRoute(route, { ...record, finality: 'finalized', confirmations: '0' }));
    assert.throws(() => validateRoute(route, { ...record, finality: 'finalized', status: 'pending' }));
  }
});
test('status streaming byte limit cancels before consuming oversized stream',async()=>{let chunks=0,cancelled=false;const stream=new ReadableStream({pull(c){chunks++;c.enqueue(new Uint8Array(65536));},cancel(){cancelled=true;}});const client=new Client('http://localhost',async()=>new Response(stream));await assert.rejects(client.status(new AbortController().signal),/256 KiB/);assert.equal(cancelled,true);assert.ok(chunks<=6);});
test('malformed 503 retains unavailable HTTP meaning; mismatched error codes fail',async()=>{for(const body of ['not JSON',JSON.stringify({error:{code:'wrong'}})]){const client=new Client('http://localhost',async()=>new Response(body,{status:503}));await assert.rejects(client.request('/blocks',new AbortController().signal),e=>e instanceof ApiError&&e.status===503);await assert.rejects(client.status(new AbortController().signal),e=>e instanceof ApiError&&e.status===503);}const client=new Client('http://localhost',async()=>Response.json({api_version:'1',error:{code:'stale_cursor',meaning:'Changed'},snapshot,coverage},{status:404}));await assert.rejects(client.request('/blocks',new AbortController().signal),/code\/status/);});
test('non-schema HTTP 500 surfaces clean ApiError instead of raw schema failure',async()=>{
 for(const [body,expected] of [[JSON.stringify({ok:false,error:'RPC boom'}),/HTTP 500.*RPC boom/],[JSON.stringify({ok:false}),/HTTP 500/],['Internal Server Error',/HTTP 500/]]){
  const client=new Client('http://localhost',async()=>new Response(body,{status:500}));
  await assert.rejects(client.request('/blocks',new AbortController().signal),e=>e instanceof ApiError&&e.status===500&&e.code==='index_unavailable'&&expected.test(e.message)&&!/Expected 1/.test(e.message));
 }
});
test('coinbase input descriptors validate with and without coinbase_data wire_ref',()=>{
 const genesis={input_index:'0',flags:'2',kind:'coinbase',prev_txid:'00'.repeat(32),prev_index:'0',sequence:'4294967295',path_index:null,witness_count:'0',resolved_coin:{availability:'not_applicable'}};
 const mined={...genesis,prev_txid:h,prev_index:'1'};
 for(const base of [genesis,mined]){
  validateRoute('/transactions/by-id/'+h+'/inputs',page([{...base,coinbase_data:{present:false,wire_ref:null}}]));
  validateRoute('/transactions/by-id/'+h+'/inputs',page([{...base,coinbase_data:{present:true,wire_ref:{offset:'0',length:'4'}}}]));
 }
});
test('the index kind identifies expired spends irrespective of the numeric flag',()=>{
 const route='/transactions/by-id/'+h+'/inputs';
 const expired={...input,kind:'expired_spend',flags:'6',sequence:'4294967295',path_index:null,witness_count:'0'};
 validateRoute(route,page([expired]));
 validateRoute(route,page([{...expired,flags:'4'}]));
 assert.throws(()=>validateRoute(route,page([{...expired,witness_count:'1'}])));
 validateRoute('/outputs/'+h+'/0',{...out,expiry_height:'263081'});
 validateRoute('/outputs/'+h+'/0',{...out,spend:{transaction:full,input_index:'0',expired:true}});
});
test('read-only inputs validate without a resolved coin or witness and reject invalid fields',()=>{
 const route='/transactions/by-id/'+h+'/inputs';
 const readInput={
  input_index:'1',flags:'7',kind:'read',prev_txid:h,prev_index:'2',
  sequence:'4294967295',path_index:null,witness_count:'0',
  coinbase_data:{present:false,wire_ref:null},
  resolved_coin:{availability:'not_applicable'},
 };
 validateRoute(route,page([readInput]));
 validateRoute(route,page([{...readInput,flags:'5'}]));
 assert.throws(()=>validateRoute(route,page([{...readInput,witness_count:'1'}])),/Expected 0/);
 assert.throws(()=>validateRoute(route,page([{...readInput,sequence:'0'}])),/Expected 4294967295/);
 assert.throws(()=>validateRoute(route,page([{...readInput,sequence:'4294967294'}])),/Expected 4294967295/);
 assert.throws(()=>validateRoute(route,page([{...readInput,path_index:'0'}])),/Expected null/);
 assert.throws(()=>validateRoute(route,page([{...readInput,resolved_coin:{availability:'complete',output:input.resolved_coin.output}}])),/Expected not_applicable/);
 assert.throws(()=>validateRoute(route,page([{...readInput,resolved_coin:{availability:'not_applicable',output:input.resolved_coin.output}}])),/Non-spend has resolved coin/);
});
