// Synthetic contract fixtures only: never exposed through server.mjs or Client.
import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {Window} from 'happy-dom';
const h='12'.repeat(32),x='34'.repeat(32),token='56'.repeat(32),root='78'.repeat(32);
const location={block_id:h,height:'0',tx_index:'0'};
const block={block_id:h,prev_id:'00'.repeat(32),height:'0',time:'1',size:'134',tx_count:'1',status:'confirmed',confirmations:'1'};
const tx={txid:h,txhash:x,location,status:'confirmed',confirmations:'1',input_count:'1',output_count:'1',wire_size:'2',lock:'0',core_available:true,witness_available:true,wire_available:true,finality:'unknown',accounting:{availability:'unknown'}};
const fullLocation={...location,txid:h,txhash:x};
const coinbaseId='90'.repeat(32), coinbaseText='<img src=x onerror=alert(2)>';
const messageHex='6c6f7475733a76616e6974793a763100'+Buffer.from(coinbaseText).toString('hex');
const messageLength=String(messageHex.length/2);
const coinbaseTx={...tx,txid:coinbaseId,wire_size:'150'};
const output={txid:h,out_idx:'0',flags:'1',value:'4611686018427387904',has_token:true,token_id:token,is_burn:false,branches:[root],paths:[['0']],creation:fullLocation,spend:null};
const asset={token_id:token,first_seen:fullLocation,event_count:'1',output_count:'1',metadata:{availability:'unknown',name:null,symbol:null,decimals:null,issuer:null,mint_cap:null},supply:{availability:'unknown'}};
const page=items=>({items,next_cursor:null,exhausted:true});
const env=data=>({api_version:'1',snapshot_token:'test-snapshot',snapshot:{chain_id:h,genesis:h,profile_id:h,tip:h,height:'0',service_epoch:'synthetic-epoch',generation:'1'},coverage:{from_height:'0',through_height:'0',complete:true,scope:'canonical_confirmed'},data});
test('DOM screens, explicit navigation, exact units, escaping, witnesses, wire and stale states',async()=>{
 const stagedCoinbaseId='ab'.repeat(32);
 const pendingID='01'+'ab'.repeat(30)+'02';
 let pendingState='unconfirmed';
 const stagedCoinbaseWire='07000000'+'00'.repeat(8)+'01000100'+
  '00'.repeat(32)+'ffffffffffffffff02'+'01025100'+'02'+'00'.repeat(8)+'01'+root+'00';
 const stagedWireSize=String(stagedCoinbaseWire.length/2);
 const stagedLocation={...location,height:'1'};
 const stagedCoinbaseInput={input_index:'0',flags:'2',kind:'coinbase',prev_txid:'00'.repeat(32),
  prev_index:'4294967295',sequence:'4294967295',path_index:null,witness_count:'0',
  coinbase_data:{present:true,wire_ref:{offset:'59',length:'2'}},resolved_coin:{availability:'not_applicable'}};
 const win=new Window({url:'http://127.0.0.1:9000/?api=http://127.0.0.1:9000'});win.document.write(await readFile('index.html','utf8'));
 win.document.body.dataset.watchScope=[h,h,h].join(':');
 win.document.body.dataset.watchHrp='txpi';
 Object.defineProperty(win.document,'hidden',{value:false});
 for(const k of ['window','document','location','sessionStorage'])globalThis[k]=k==='window'?win:win[k];
 let fail=0,stale=0;let visibleBlocks=[block];const calls=[];
 let pendingOutputs;
 let paymentOutput={...output,expiry_height:'9007199254740993'};
 let transactionDetail=tx;
 const initialWire={txid:h,txhash:x,total_bytes:'2',offset:'0',bytes_hex:'00ff',next_offset:null};
 let transactionWire=()=>initialWire;
 const minerWireData={txid:coinbaseId,txhash:x,total_bytes:'150',offset:'59',bytes_hex:messageHex,next_offset:String(59+Number(messageLength))};
 const validMinerWire=()=>Response.json(env(minerWireData));
 let minerWire=validMinerWire;
 globalThis.fetch=async function(url,options){
  assert.equal(this,globalThis);
  const u=new URL(url),path=u.pathname.replace('/api/v1/explorer','');calls.push({path,url:String(url),options});
  if(fail)return Response.json({api_version:'1',error:{code:'index_unavailable',meaning:'Busy'},snapshot:null,coverage:null},{status:503});
  if(stale>0){stale--;return Response.json({api_version:'1',error:{code:'stale_snapshot',meaning:'Changed'},snapshot:env({}).snapshot,coverage:env({}).coverage},{status:409});}
  if(path==='/status')return Response.json({api_version:'1',ready:true,reason:'ready',indexed_anchor:{block_id:h,height:'0'},authoritative_anchor:{block_id:h,height:'0'},service_epoch:'synthetic-epoch',generation:'1',binding:{chain_id:h,genesis:h,profile_id:h},coverage:env({}).coverage,capabilities:{blocks:true,transactions:true,transaction_wire:true,outputs:true,assets:true,asset_events:true,branches:true,accepted_pool:false,detached_history:false,finality:false},limits:{request_bytes:'32768',response_bytes:'262144',page_size:'100',cursor_bytes:'2048',wire_chunk_bytes:'32768',examined_records:'1024',key_reads:'4096'}});
  if(path==='/blocks'){
   const envelope = env(page(visibleBlocks));
   if (visibleBlocks[0].block_id !== h) {
    envelope.snapshot.tip = visibleBlocks[0].block_id;
    envelope.snapshot.generation = '2';
    envelope.snapshot_token = 'replacement-snapshot';
   }
   return Response.json(envelope);
  }
  if(path==='/blocks/'+h||path==='/blocks/by-height/0')return Response.json(env({...block,header_wire:'00'.repeat(134),header:{prev_id:block.prev_id,bits:'0',time:block.time,nonce:'0',version:'0',size:block.size,height:block.height,tx_root:h,state_root:h},body_availability:'complete',finality:'unknown'}));
  if(path==='/blocks/'+'00'.repeat(32))return Response.json({api_version:'1',error:{code:'not_in_covered_chain',meaning:'Block not found'},snapshot:env({}).snapshot,coverage:env({}).coverage},{status:404});
  if(path.endsWith('/transactions'))return Response.json(env(page([coinbaseTx])));
  if(path==='/transactions/by-id/'+pendingID)return Response.json({
   api_version:'1',error:{code:'not_in_covered_chain',meaning:'Transaction is awaiting confirmation'},
   snapshot:env({}).snapshot,coverage:env({}).coverage,
  },{status:404});
  if(path==='/transactions/by-id/'+pendingID+'/pending')return Response.json({
   api_version:'1',txid:pendingID,tx_status:pendingState,
  });
  if(path==='/transactions/by-id/'+coinbaseId)return Response.json(env(coinbaseTx));
  if(path==='/transactions/by-id/'+coinbaseId+'/inputs') {
   return Response.json(env(page([{input_index:'0',flags:'2',kind:'coinbase',prev_txid:block.prev_id,prev_index:'0',sequence:'0',path_index:null,witness_count:'0',coinbase_data:{present:true,wire_ref:{offset:'59',length:messageLength}},resolved_coin:{availability:'not_applicable'}}])));
  }
  if(path==='/transactions/by-id/'+coinbaseId+'/outputs')return Response.json(env(page([{...output,txid:coinbaseId}])));
  if(path==='/transactions/by-id/'+coinbaseId+'/wire') {
   assert.equal(u.searchParams.get('offset'),'59');
   assert.equal(u.searchParams.get('length'),messageLength);
   return minerWire(options.signal);
  }
  const stagedRoute='/transactions/by-id/'+stagedCoinbaseId;
  if(path===stagedRoute||path.startsWith(stagedRoute+'/')) {
   let data;
   switch(path.slice(stagedRoute.length)) {
    case '': data={...coinbaseTx,location:stagedLocation,txid:stagedCoinbaseId,wire_size:stagedWireSize}; break;
    case '/inputs': data=page([stagedCoinbaseInput]); break;
    case '/outputs': data=page([{...output,txid:stagedCoinbaseId}]); break;
    case '/wire': data={txid:stagedCoinbaseId,txhash:x,total_bytes:stagedWireSize,offset:'0',bytes_hex:stagedCoinbaseWire,next_offset:null}; break;
    default: assert.fail('Unexpected staged coinbase route '+path);
   }
   const reply=env(data);
   reply.snapshot.height='1';
   reply.coverage.through_height='1';
   return Response.json(reply);
  }
  if(path==='/transactions/by-id/'+h||path==='/transactions/by-hash/'+x)return Response.json(env({...transactionDetail,note:'<img src=x onerror=alert(1)>'}));
  if(path.endsWith('/inputs'))return Response.json(env(page([{input_index:'0',flags:'3',kind:'mint',prev_txid:token,prev_index:'0',sequence:'0',path_index:null,witness_count:'1',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}}])));
  if(path.endsWith('/witnesses'))return Response.json(env(page([{witness_index:'0',script:{offset:'0',length:'1'},siblings:{count:'0',table_ref:{offset:'1',length:'1'},inline:[]},arguments:{count:'0',table_ref:{offset:'1',length:'1'},inline:[]}}])));
  if(path.endsWith('/wire'))return Response.json(env(transactionWire(u.searchParams.get('offset'))));
  if(path==='/assets')return Response.json(env(page([asset])));
  if(path==='/assets/'+token)return Response.json(env(asset));
  if(path.endsWith('/events'))return Response.json(env(page([{token_id:token,location:fullLocation,spent_units:'0',output_units:'1',explicit_burn_units:'0',minted_units:'1',implicit_burn_units:'0',has_mint_input:true}])));
  if(path.startsWith('/branches/')){
   const record={...output,unconfirmed_spend:{txid:pendingID,input_index:'0',tx_status:pendingState}};
   const waiting={...output,txid:pendingID,creation:null,tx_status:pendingState};
   return Response.json(env({...page([{record,matching_positions:['0']}]),
    unconfirmed_items:[{record:waiting,matching_positions:['0']}],posting_reads:'1',work:'1'}));
  }
  if(path==='/outputs/'+h+'/0')return Response.json(env(paymentOutput));
  if(path.endsWith('/outputs')){
   if(path.startsWith('/transactions/')) {
    if(pendingOutputs)await pendingOutputs.promise;
    return Response.json(env(page([paymentOutput])));
   }
   return Response.json(env(page([output])));
  }
  throw new Error('Unexpected route '+path);
 };
 await import('../dist/app.js?dom-test');
 const wait=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setTimeout(r,1));};
 const go=async route=>{win.location.hash=route;await wait();};
 await wait();assert.match(win.document.querySelector('#results').textContent,/Latest blocks/);
 assert.match(win.document.querySelector('#results').textContent, /1 block shown · 1 transaction including block rewards/);
 const table=win.document.querySelector('.block-list');
 assert.deepEqual([...table.querySelectorAll('th')].map(x=>x.textContent),['Height','Transactions','Time (UTC)','Block hash']);
 assert.deepEqual([...table.querySelectorAll('tbody td')].map(x=>x.textContent),['0','1','1970-01-01 00:00:01',h]);
 assert.equal(table.querySelector('a').getAttribute('aria-label'),'Block 0');
 await go('/blocks');assert.match(win.document.querySelector('#results').textContent,/Canonical blocks/);assert.ok(win.document.querySelector('a[href="#/blocks/'+h+'"]'));
 await go('/blocks/'+h);assert.match(win.document.querySelector('#results').textContent,/Transactions/);
 const blockResult = win.document.querySelector('#results');
 assert.match(blockResult.textContent, /Block height0Block time1970-01-01 00:00:01 UTCTransactions1Confirmations1/);
 const { blockSummary } = await import('../dist/records.js');
 const { totals } = JSON.parse(await readFile(new URL('../../sdk/fixtures/chronik-block-totals.json', import.meta.url), 'utf8'));
 const [mixedAmounts, note] = blockSummary({ ...block, height:'111', tx_count:'6', totals });
 const displayedTotal = (list, label) => [...list.querySelectorAll('dt')].find(term => term.textContent === label)?.nextElementSibling?.textContent;
 assert.equal(displayedTotal(mixedAmounts, 'Amount spent'), totals.spent_atoms);
 assert.equal(displayedTotal(mixedAmounts, 'Block reward'), totals.reward_atoms);
 assert.equal(displayedTotal(mixedAmounts, 'Transaction outputs (including burns)'), totals.sent_atoms);
 assert.equal(displayedTotal(mixedAmounts, 'Amount burned'), totals.burned_atoms);
 assert.equal(note?.tagName, 'P');
 assert.equal(note?.textContent, 'Totals can include both Lotus amounts and token units.');
 const [rewardOnly, rewardOnlyNote] = blockSummary({ ...block, height:'112', totals:{
  spent_atoms:'0', reward_atoms:totals.reward_atoms, sent_atoms:'0', burned_atoms:'123456',
 } });
 assert.equal(displayedTotal(rewardOnly, 'Amount spent'), '0');
 assert.equal(displayedTotal(rewardOnly, 'Block reward'), totals.reward_atoms);
 assert.equal(displayedTotal(rewardOnly, 'Transaction outputs (including burns)'), '0');
 assert.equal(displayedTotal(rewardOnly, 'Amount burned'), '123456');
 assert.equal(rewardOnlyNote?.textContent, note?.textContent);
 assert.equal(blockResult.querySelector('.block-transactions a').textContent, 'Block reward transaction');
 assert.equal(blockResult.querySelector('.block-transactions a').hash, '#/transactions/by-id/' + coinbaseId);
 const header = [...blockResult.querySelectorAll('details')].find(d => d.querySelector('summary').textContent === 'Block header and technical details');
 assert.equal(header.open, false);
 assert.ok(blockResult.querySelector('.block-transactions').compareDocumentPosition(header) & win.Node.DOCUMENT_POSITION_FOLLOWING);
 const minerMessage=win.document.querySelector('.miner-message-text');
 assert.equal(minerMessage.tagName,'BDI');
 assert.equal(minerMessage.textContent,coinbaseText);
 assert.equal(minerMessage.querySelector('img'),null);
 assert.match(win.document.querySelector('#results').textContent,/Miner message.*Public block data. The author is unverified./);

 minerWire=()=>Response.json({api_version:'1',error:{code:'index_unavailable',meaning:'Busy'},snapshot:null,coverage:null},{status:503});
 await go('/blocks/by-height/0');
 for(let i=0;i<200&&blockResult.getAttribute('aria-busy')==='true';i++)await new Promise(r=>setTimeout(r,10));
 assert.match(blockResult.textContent,/Block height0/);
 assert.ok(blockResult.querySelector('.block-transactions a'));
 assert.equal(blockResult.querySelector('.miner-message-text'),null);
 assert.equal(win.document.querySelector('#notice').textContent,'');

 minerWire=()=>Response.json(env({...minerWireData,txhash:root}));
 await go('/blocks/'+h);
 assert.match(blockResult.textContent,/Block height0/);
 assert.ok(blockResult.querySelector('.block-transactions a'));
 assert.equal(blockResult.querySelector('.miner-message-text'),null);

 minerWire=()=>{
  minerWire=validMinerWire;
  return Response.json({api_version:'1',error:{code:'stale_snapshot',meaning:'Changed'},snapshot:env({}).snapshot,coverage:env({}).coverage},{status:409});
 };
 const beforeStaleMinerWire=calls.length;
 await go('/blocks/by-height/0');
 assert.equal(calls.slice(beforeStaleMinerWire).filter(call=>call.path==='/blocks/by-height/0').length,2);
 assert.equal(blockResult.querySelector('.miner-message-text')?.textContent,coinbaseText);

 const pendingMinerRead=Promise.withResolvers();
 const minerReadStarted=Promise.withResolvers();
 minerWire=signal=>{
  minerReadStarted.resolve(signal);
  return pendingMinerRead.promise;
 };
 win.location.hash='/blocks/'+h;
 const minerReadSignal=await minerReadStarted.promise;
 await go('/blocks');
 assert.equal(minerReadSignal.aborted,true);
 pendingMinerRead.resolve(validMinerWire());
 await wait();
 assert.match(blockResult.textContent,/Canonical blocks/);
 assert.equal(blockResult.querySelector('.miner-message-text'),null);
 minerWire=validMinerWire;

 // Staging's native index normalizes the selector but retains the node's height-one payload 5100.
 await go('/transactions/by-id/'+stagedCoinbaseId);
 const stagedResult=win.document.querySelector('#results');
 const stagedInput=Array.from(stagedResult.querySelectorAll('.flow-card')).find(card=>card.textContent.includes('Block reward'));
 assert.equal(displayedTotal(stagedInput,'Block height'),'1');
 assert.equal(displayedTotal(stagedInput,'Height selector'),undefined);
 assert.match(stagedInput.querySelector('details').textContent,/Prev index4294967295/);
 const indexedWire=Array.from(stagedResult.querySelectorAll('button')).find(button=>button.textContent==='Inspect indexed transaction wire');
 assert.ok(indexedWire);
 indexedWire.click();
 await wait();
 assert.match(stagedResult.textContent,/Indexed wire bytes at 0/);
 assert.equal(stagedCoinbaseWire.slice(59*2,(59+2)*2),'5100');
 assert.ok(stagedResult.textContent.includes(stagedCoinbaseWire));
 await go('/blocks/'+h);
 const query = win.document.querySelector('#query');
 const search = win.document.querySelector('#search');
 const submit = () => search.dispatchEvent(new win.Event('submit', {cancelable:true}));
 assert.equal(win.document.querySelector('#kind').value, 'auto');
 query.value = 'wrong ID';
 const beforeSearch = calls.length;
 submit();
 assert.equal(calls.length, beforeSearch);
 assert.equal(win.document.activeElement, query);
 assert.equal(query.getAttribute('aria-invalid'), 'true');
 assert.match(win.document.querySelector('#query-error').textContent, /Enter a transaction ID/);
 query.value = h;
 const previousBlock=blockResult.textContent;
 pendingOutputs=Promise.withResolvers();
 submit();
 await wait();
 assert.equal(blockResult.getAttribute('aria-busy'),'true');
 assert.equal(blockResult.textContent,previousBlock,'Keep complete data until the entire transaction is ready');
 assert.ok(calls.some(c=>c.path==='/transactions/by-id/'+h+'/inputs'));
 pendingOutputs.resolve();
 pendingOutputs=undefined;
 await wait();
 assert.equal(blockResult.getAttribute('aria-busy'),null);
 assert.deepEqual([...blockResult.querySelectorAll('h3')].map(heading=>heading.textContent),['Overview','Amounts in this transaction','Inputs']);
 assert.equal(win.location.hash, '#/transactions/by-id/' + h);
 assert.equal(query.hasAttribute('aria-invalid'), false);
 assert.equal(win.document.activeElement, query);
 const transactionSections = [...win.document.querySelectorAll('#page-sections a')];
 assert.deepEqual(transactionSections.map(link => link.textContent),
  ['Overview', 'Amounts in this transaction', 'Inputs', 'Index details']);
 transactionSections[2].dispatchEvent(new win.MouseEvent('click', {bubbles:true,cancelable:true,detail:0}));
 assert.equal(win.location.hash, '#/transactions/by-id/' + h);
 assert.equal(win.document.activeElement?.textContent, 'Inputs');
 const watchButton=()=>[...win.document.querySelectorAll('#results button')].find(b=>b.textContent==='Watch transaction'||b.textContent==='Unwatch transaction');
 watchButton().click();
 assert.equal(watchButton().textContent, 'Unwatch transaction');
 await go('/watches');
 assert.equal(win.document.querySelector('.primary-nav a[href="#/watches"]').getAttribute('aria-current'), 'page');
 assert.match(win.document.querySelector('.watch-list').textContent, /Included in block 0.*Last checked/);
 assert.match(win.document.querySelector('#results').textContent, /Follow payments received and spent/);
 win.document.querySelector('.watch-list button').click();
 assert.match(win.document.querySelector('.watch-list').textContent, /No transactions watched/);
 await go('/transactions/by-id/'+h);
 assert.equal(watchButton().textContent, 'Watch transaction');
 const payment = win.document.querySelector('#results').textContent;
 assert.match(payment, /Included in block 0 · 1 confirmation/);
 assert.match(payment, /Network fee unavailable/);
 assert.ok(payment.indexOf('Amounts in this transaction') < payment.indexOf('Mints a native asset'));
 await go('/transactions/by-id/'+h);let content=win.document.querySelector('#results');assert.match(content.textContent,/4611686018427387904 asset units/);assert.match(content.textContent,/<img src=x onerror=alert\(1\)>/);assert.equal(content.querySelector('img'),null);assert.ok(content.querySelector('a[href="#/assets/'+token+'"]'));assert.match(content.textContent,/Spending paths/);assert.match(content.textContent,/Mints a native asset/);assert.match(content.textContent,/Unspent in this snapshot/);
 [...content.querySelectorAll('button')].find(b=>b.textContent==='Witnesses: input 0').click();await wait();assert.match(content.textContent,/Public witnesses/);
 const clickWire=async label=>{[...content.querySelectorAll('button')].find(b=>b.textContent===label).click();await wait();};
 const wireHeadings=()=>[...content.querySelectorAll('h3')].map(heading=>heading.textContent).filter(text=>text.startsWith('Exact wire bytes at '));
 const wireNotice=win.document.querySelector('#notice');
 await clickWire('Inspect exact transaction wire');
 assert.match(content.textContent,/00ff/);
 transactionWire=()=>({...initialWire,total_bytes:'3',bytes_hex:'00ffee'});
 await clickWire('Inspect exact transaction wire');
 assert.match(wireNotice.textContent,/conflicting wire details/);
 assert.deepEqual(wireHeadings(),['Exact wire bytes at 0']);

 transactionDetail={...tx,wire_size:'32769',finality:'finalized'};
 const firstChunk={...initialWire,total_bytes:'32769',bytes_hex:'2a'.repeat(32768),next_offset:'32768'};
 const lastChunk={...firstChunk,offset:'32768',bytes_hex:'5a',next_offset:null};
 transactionWire=offset=>offset==='0'?firstChunk:{...lastChunk,txhash:token};
 await go('/transactions/by-hash/'+x);
 assert.match(content.textContent,/Block finalized/);
 await clickWire('Inspect exact transaction wire');
 await clickWire('Next wire chunk');
 assert.match(wireNotice.textContent,/conflicting wire details/);
 assert.deepEqual(wireHeadings(),['Exact wire bytes at 0']);
 transactionWire=offset=>offset==='0'?firstChunk:lastChunk;
 await clickWire('Next wire chunk');
 assert.deepEqual(wireHeadings(),['Exact wire bytes at 0','Exact wire bytes at 32768']);
 transactionDetail=tx;
 transactionWire=()=>initialWire;
 for(const c of calls.filter(c=>/\/(inputs|outputs|witnesses|wire)$/.test(c.path)))assert.match(c.url,/snapshot_token=test-snapshot/);
 const outputLink=content.querySelector('a[href="#/outputs/'+h+'/0"]');assert.equal(outputLink?.textContent,'Output 0');
 assert.match(content.querySelector('.flow-card').textContent,/Expires at block9007199254740993/);
 await go(outputLink.hash);assert.match(content.textContent,/Historical output/);assert.equal(content.querySelector('a[href="#/outputs/'+h+'/0"]'),null);
 assert.match(content.querySelector('.flow-card').textContent,/Expires at block9007199254740993/);
 paymentOutput={...output,spend:{transaction:{...fullLocation,txid:coinbaseId},input_index:'0',expired:true}};
 for(const route of ['/transactions/by-id/'+h,'/outputs/'+h+'/0']) {
  await go(route);
  const card=content.querySelector('.flow-card');
  assert.match(card.textContent,/Claimed after expiry/);
  assert.doesNotMatch(card.textContent,/Unspent in this snapshot|Expires at block/);
  const spendingLink=card.querySelector('a[aria-label^="Spending transaction "]');
  assert.equal(spendingLink?.hash,'#/transactions/by-id/'+coinbaseId);
 }
 await go('/assets/'+token);assert.match(content.textContent,/mint cap and supply unknown/);assert.match(content.textContent,/Output history including burns/);
 win.document.querySelector('#roots').value=root;win.document.querySelector('#positions').value=JSON.stringify([{position:'0',roots:[root]}]);win.document.querySelector('#branches').dispatchEvent(new win.Event('submit',{cancelable:true}));await wait();assert.match(content.textContent,/Public branch \/ path inspector/);assert.equal(calls.at(-1).options.method,'POST');
 assert.match(content.textContent,/Confirmed snapshot.*A pending transaction spends this output.*Pending spend statusUnconfirmed.*Mempool observations.*Transaction statusUnconfirmed/);
 const pendingOutputLink=content.querySelector('a[href="#/transactions/by-id/'+pendingID+'"]');
 assert.ok(pendingOutputLink);
 assert.equal(content.querySelector('a[href="#/outputs/'+pendingID+'/0"]'),null);
 await go(pendingOutputLink.hash);
 assert.match(content.textContent,/TransactionUnconfirmedTransaction ID/);
 assert.doesNotMatch(content.textContent,/Inspect exact transaction wire|Amounts in this transaction/);
 assert.doesNotMatch(win.document.querySelector('#anchor').textContent,/Indexed through block/);
 pendingState='frozen';
 await go('/blocks');
 await go(pendingOutputLink.hash);
 assert.match(content.textContent,/Frozen by Snowstorm/);
 await go('/blocks');const previous=content.textContent;fail=1;await go('/price');assert.equal(win.document.querySelector('.primary-nav a[aria-current=page]').hash,'#/price');await go('/network');win.document.querySelector('#page-sections a[href=\"#/stats\"]').focus();await go('/stats');assert.equal(win.document.querySelector('.primary-nav a[aria-current=page]').hash,'#/network');for(let i=0;i<200&&!win.document.querySelector('#notice').textContent.includes('temporarily unavailable');i++)await new Promise(r=>setTimeout(r,10));assert.doesNotMatch(content.textContent,/Canonical blocks/);assert.equal(win.document.activeElement?.getAttribute('href'),'#/stats');fail=0;await go('/blocks');fail=1;win.dispatchEvent(new win.Event('hashchange'));await wait();for(let i=0;i<150&&!win.document.querySelector('#notice').textContent.startsWith('Showing the previous result');i++)await new Promise(r=>setTimeout(r,10));assert.equal(content.textContent,previous);assert.ok(content.classList.contains('stale'));assert.match(win.document.querySelector('#notice').textContent,/Showing the previous result/);for(const b of content.querySelectorAll('button'))assert.ok(b.disabled);
 fail=0;stale=20;const start=calls.length;win.document.querySelector('#notice button').click();await wait();assert.ok(calls.length-start<=4);assert.match(win.document.querySelector('#notice').textContent,/Snapshot changed/);assert.equal(content.textContent,'');
 stale=1;
 visibleBlocks=[{...block,block_id:x,tx_count:'3'}];
 win.document.querySelector('#notice button').click();
 await wait();
 assert.match(content.textContent, /1 block shown · 3 transactions including block rewards/);
 assert.equal(content.querySelector('a[href="#/blocks/'+h+'"]'), null);
 assert.ok(content.querySelector('a[href="#/blocks/'+x+'"]'));
 for(const input of win.document.querySelectorAll('input,select,textarea'))assert.ok(input.getAttribute('aria-label')||win.document.querySelector('label[for="'+input.id+'"]')||input.closest('label'));
 assert.ok(win.document.querySelector('[role="status"][aria-live="polite"]'));assert.ok(win.document.querySelector('.skip'));

 // Round 1 QA regressions (#68)
 fail=0;stale=0;
 await go('/assets/'+token);
 assert.equal(win.document.querySelector('.primary-nav a[href="#/assets"]').getAttribute('aria-current'),'page');
 win.document.querySelector('#kind').value='branch';
 query.value=root;
 submit();
 await wait();
 assert.equal(win.location.hash,'#/branches/outputs?root='+root);
 assert.match(content.textContent,/Public branch \/ path inspector/);
 assert.equal(calls.at(-1).options.method,'POST');
 assert.deepEqual(JSON.parse(calls.at(-1).options.body),{any_branch:[root],page_size:'25',include_burn:true});

 // Numeric position normalization & empty #branch-form validation
 win.document.querySelector('#roots').value='';
 win.document.querySelector('#positions').value=JSON.stringify([{position:0,roots:[root]}]);
 win.document.querySelector('#branches').dispatchEvent(new win.Event('submit',{cancelable:true}));
 await wait();
 assert.equal(win.location.hash,'#/branches/outputs');
 assert.deepEqual(JSON.parse(calls.at(-1).options.body).positions,[{position:'0',roots:[root]}]);

 const noticeEl=win.document.querySelector('#notice');
 win.document.querySelector('#roots').value='';
 win.document.querySelector('#positions').value='[]';
 win.document.querySelector('#branches').dispatchEvent(new win.Event('submit',{cancelable:true}));
 assert.ok(noticeEl.classList.contains('error'));
 assert.match(noticeEl.textContent,/Enter at least one branch root or position predicate/);
 assert.doesNotMatch(noticeEl.textContent,/Invalid or unavailable response/);

 // Malformed positions JSON shows friendly validation error without SyntaxError or API error prefix
 win.document.querySelector('#positions').value='{not json';
 win.document.querySelector('#branches').dispatchEvent(new win.Event('submit',{cancelable:true}));
 assert.ok(noticeEl.classList.contains('error'));
 assert.match(noticeEl.textContent,/Position predicates must be valid JSON/);
 assert.doesNotMatch(noticeEl.textContent,/SyntaxError|Invalid or unavailable response/);

 // Unknown hash route clears #results/#anchor and offers Go to Blocks
 await go('/nonexistent-route');
 assert.equal(content.textContent,'');
 assert.equal(win.document.querySelector('#anchor').textContent,'');
 assert.ok(noticeEl.classList.contains('error'));
 const goBlocksBtn=[...noticeEl.querySelectorAll('button')].find(b=>b.textContent==='Go to Blocks');
 assert.ok(goBlocksBtn);
 goBlocksBtn.click();
 await wait();
 assert.equal(win.location.hash,'#/blocks');
 assert.match(content.textContent,/Canonical blocks/);
 assert.equal(noticeEl.classList.contains('error'),false);

 // Round 3 QA regressions: genesis block 0, null coinbase parent link, and 404 handling
 fail=0;stale=0;
 await go('/blocks/by-height/0');
 assert.match(content.textContent,/Block height0/);
 assert.equal(content.querySelector('a[href="#/blocks/'+'00'.repeat(32)+'"]'),null,'Genesis prev_id must not render as a clickable null-block link');
 await go('/transactions/by-id/'+coinbaseId);
 assert.match(content.textContent,/Block reward/);
 assert.match(content.textContent,/None \(coinbase\)/);
 assert.equal(content.querySelector('a[href="#/blocks/'+'00'.repeat(32)+'"]'),null,'Null coinbase parent_block_selector must not render as a clickable block link');
 await go('/blocks/'+'00'.repeat(32));
 assert.ok(noticeEl.classList.contains('error'));
 assert.match(noticeEl.textContent,/No matching record was found in the indexed blocks/);
 assert.equal(noticeEl.querySelector('button'),null,'404 notice should not render a Retry button');

 // #/status renders <h2>Index status</h2> even when status fetch fails
 await go('/unknown-clear');
 fail=1;
 await go('/status');
 for(let i=0;i<150&&!noticeEl.textContent.includes('temporarily unavailable');i++)await new Promise(r=>setTimeout(r,10));
 assert.ok(noticeEl.classList.contains('error'));
 assert.equal(content.querySelector('h2')?.textContent,'Index status');

 // Issue #100 regressions: clear stale search error on tab navigation, polished Assets and Index status views
 fail=0;stale=0;
 await go('/network');
 win.document.querySelector('#kind').value='auto';
 query.value='not-a-valid-search';
 submit();
 assert.equal(win.document.querySelector('#query-error').hidden,false);
 assert.equal(query.getAttribute('aria-invalid'),'true');
 await go('/blocks');
 assert.equal(win.document.querySelector('#query-error').hidden,true,'Search validation error must clear on route change');
 assert.equal(win.document.querySelector('#query-error').textContent,'');
 assert.equal(query.hasAttribute('aria-invalid'),false);
 assert.equal(query.getAttribute('aria-describedby'),'query-format');

 await go('/assets');
 assert.match(content.textContent,/Native assets/);
 assert.match(content.textContent,/1 asset shown/);
 assert.match(content.textContent,/First seen in Block 0/);
 assert.ok(content.querySelector('a[href="#/assets/'+token+'"]'));
 assert.doesNotMatch(content.textContent,/exhausted|next cursor/i);

 await go('/status');
 assert.equal(content.querySelector('h2')?.textContent,'Index status');
 assert.deepEqual([...content.querySelectorAll('h3')].map(heading=>heading.textContent),
  ['Service readiness','Chain anchors & coverage','Network binding','Capabilities','Service limits']);
 const statusLabels=[...content.querySelectorAll('dt')].map(dt=>dt.textContent);
 assert.ok(statusLabels.includes('API version'));
 assert.ok(statusLabels.includes('Service epoch'));
 assert.ok(statusLabels.includes('Indexed anchor'));
 assert.ok(statusLabels.includes('Transaction wire'));
 assert.ok(statusLabels.includes('Max request size'));
 assert.doesNotMatch(content.textContent,/api version|request bytes|wire chunk bytes/);

 win.happyDOM.abort();
});

test('assetList renders clean empty state without raw pagination fields',async()=>{
 const win=new Window({url:'http://127.0.0.1:9000/'});
 globalThis.document=win.document;
 const {assetList,formatFieldLabel}=await import('../dist/records.js');
 const emptyNodes=assetList({items:[],next_cursor:null,exhausted:true});
 const text=emptyNodes.map(n=>n.textContent).join(' ');
 assert.equal(text,'No tokens or assets indexed yet.');
 assert.doesNotMatch(text,/exhausted|next cursor|No records on this page/i);
 assert.equal(formatFieldLabel('api_version'),'API version');
 assert.equal(formatFieldLabel('wire_chunk_bytes'),'Wire chunk bytes');
 win.happyDOM.abort();
});

test('inputCard renders non-null coinbase parent_block_selector as a link and null hash as plain text',async()=>{
 const win=new Window({url:'http://127.0.0.1:9000/'});
 globalThis.document=win.document;
 const {inputCard,node}=await import('../dist/records.js');
 const nullCoinbase={input_index:'0',flags:'2',kind:'coinbase',prev_txid:'00'.repeat(32),prev_index:'0',sequence:'4294967295',path_index:null,witness_count:'0',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}};
 const nullCard=inputCard(nullCoinbase,node('div'),node('div'));
 assert.equal(nullCard.querySelector('a[href^="#/blocks/"]'),null);
 assert.match(nullCard.textContent,/None \(coinbase\)/);

 const linkedCoinbase={...nullCoinbase,prev_txid:h};
 const linkedCard=inputCard(linkedCoinbase,node('div'),node('div'));
 const parentLink=linkedCard.querySelector('a[href="#/blocks/'+h+'"]');
 assert.ok(parentLink);
 assert.equal(parentLink.textContent,h);
 win.happyDOM.abort();
});

test('block and transaction overviews reflect the published block finalization', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.document = win.document;
  const {blockSummary, transactionSummary} = await import('../dist/records.js');
  for (const [finality, blockStatus, transactionStatus] of [
    ['unknown', 'Unknown', 'Block finalization unknown'],
    ['finalized', 'Yes', 'Block finalized'],
  ]) {
    const [status, fee] = transactionSummary(
      {...tx, confirmations: '20', finality}, win.document.createElement('pre'),
    );
    assert.equal(status.textContent, 'Included in block 0 · 20 confirmations · ' + transactionStatus);
    assert.equal(fee.textContent, 'Network fee unavailable.');

    const [summary] = blockSummary({...block, confirmations: '20', finality});
    const label = [...summary.querySelectorAll('dt')].find(label => label.textContent === 'Block finalized');
    assert.equal(label?.nextElementSibling?.textContent, blockStatus);
  }
});

test('recentBlockActivity strip toggle persists preference and renders block cards', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {recentBlockActivity} = await import('../dist/records.js');
  const withReward = {...block, height: '42', tx_count: '5', size: '2048', totals: {reward_atoms: '260000000'}};
  const [bar, strip, table] = recentBlockActivity([withReward]);
  const toggle = bar.querySelector('.block-strip-toggle');
  assert.equal(toggle.textContent, 'Block strip: Off');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(strip.hidden, true);
  assert.ok(table.querySelector('.copy-btn'));
  assert.equal(table.querySelector('.copy-btn').textContent, '');

  toggle.click();
  assert.equal(toggle.textContent, 'Block strip: On');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(strip.hidden, false);
  assert.equal(win.localStorage.getItem('lotus-explorer-block-strip'), 'on');
  const card = strip.querySelector('.block-strip-card');
  assert.ok(card.classList.contains('is-latest'));
  assert.match(card.textContent, /#42/);
  assert.match(card.textContent, /5 txs/);
  assert.match(card.textContent, /2\.0 kB/);
  assert.match(card.textContent, /260 XPI/);

  // Second render respects saved preference
  const [bar2, strip2] = recentBlockActivity([withReward]);
  assert.equal(bar2.querySelector('.block-strip-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(strip2.hidden, false);
});

test('flow cards render Coinbase, Token, Burn, Contract badges and inline copy feedback', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {inputCard, outputCard, node} = await import('../dist/records.js');

  const coinbase = {input_index:'0',flags:'2',kind:'coinbase',prev_txid:'00'.repeat(32),prev_index:'4294967295',sequence:'4294967295',path_index:null,witness_count:'0',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}};
  const cbCard = inputCard(coinbase, node('div'), node('div'), '7');
  assert.equal(cbCard.querySelector('.tx-badge-coinbase')?.textContent, 'Coinbase');

  const burnContractOut = {
    ...output,
    is_burn: true,
    has_token: true,
    branches: [root, h],
    paths: [['0', '1']],
  };
  const outCard = outputCard(burnContractOut, node('div'));
  assert.equal(outCard.querySelector('.tx-badge-burn')?.textContent, 'Burn');
  assert.equal(outCard.querySelector('.tx-badge-token')?.textContent, 'Token');
  assert.equal(outCard.querySelector('.tx-badge-contract')?.textContent, 'Contract');
  assert.equal(outCard.querySelector('.flow-card-amount')?.textContent, '4611686018427387904 asset units');

  const copyBtn = outCard.querySelector('.copy-btn');
  assert.ok(copyBtn);
  copyBtn.click();
  assert.equal(copyBtn.dataset.copied, 'true');
});

test('nav icons, mobile more drawer, smart search block fallback, and branch address decode', async t => {
  const blockOnlyHash = 'ee'.repeat(32);
  const {encodeTyped} = await import('../../wallets/node-pwa/src/lib/xpiaddr.js');
  const {nativeAddress} = await import('../dist/address-codec.js');
  const sampleAddr = encodeTyped('txpi', new Uint8Array(32).fill(0x2a), 1);
  const expectedBranchRoot = nativeAddress(sampleAddr, 'txpi', false).root;

  const win = new Window({url: 'http://127.0.0.1:9000/?api=http://127.0.0.1:9000'});
  t.after(() => win.happyDOM.abort());
  win.document.write(await readFile('index.html', 'utf8'));
  win.document.body.dataset.watchScope = [h, h, h].join(':');
  win.document.body.dataset.watchHrp = 'txpi';
  for (const k of ['window', 'document', 'location', 'sessionStorage']) globalThis[k] = k === 'window' ? win : win[k];

  // Every primary nav link has an inline SVG icon
  const navLinks = [...win.document.querySelectorAll('.primary-nav a')];
  assert.equal(navLinks.length, 9);
  for (const a of navLinks) assert.ok(a.querySelector('svg.nav-icon'), 'Missing icon on ' + a.href);

  const calls = [];
  globalThis.fetch = async function(url, options) {
    const u = new URL(url);
    const path = u.pathname.replace('/api/v1/explorer', '');
    calls.push({path, options});
    if (path === '/blocks') return Response.json(env(page([block])));
    if (path === '/blocks/' + blockOnlyHash) {
      return Response.json(env({...block, block_id: blockOnlyHash, header_wire: '00'.repeat(134), header: {prev_id: block.prev_id, bits: '0', time: block.time, nonce: '0', version: '0', size: block.size, height: block.height, tx_root: h, state_root: h}, body_availability: 'complete', finality: 'unknown'}));
    }
    if (path === '/transactions/by-id/' + blockOnlyHash || path === '/transactions/by-id/' + blockOnlyHash + '/pending') {
      return Response.json({api_version: '1', error: {code: 'not_in_covered_chain', meaning: 'Not found'}, snapshot: env({}).snapshot, coverage: env({}).coverage}, {status: 404});
    }
    if (path === '/blocks/' + blockOnlyHash + '/transactions') {
      return Response.json(env(page([{...coinbaseTx, location: {...location, block_id: blockOnlyHash}}])));
    }
    if (path.endsWith('/transactions')) return Response.json(env(page([coinbaseTx])));
    if (path.endsWith('/inputs')) return Response.json(env(page([{input_index:'0',flags:'2',kind:'coinbase',prev_txid:block.prev_id,prev_index:'0',sequence:'0',path_index:null,witness_count:'0',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}}])));
    if (path === '/transactions/by-id/' + coinbaseId + '/outputs') {
      return Response.json(env(page([{...output, txid: coinbaseId}])));
    }
    if (path.endsWith('/outputs')) return Response.json(env(page([output])));
    if (path.startsWith('/branches/')) return Response.json(env({...page([{record: output, matching_positions: ['0']}]), posting_reads: '1', work: '1'}));
    throw new Error('Unexpected route ' + path);
  };

  await import('../dist/app.js?polish-test');
  const wait = async () => { for (let i = 0; i < 25; i++) await new Promise(r => setTimeout(r, 1)); };
  await wait();

  // Mobile More drawer toggles cleanly
  const moreBtn = win.document.querySelector('#mobile-nav-more');
  const drawer = win.document.querySelector('#mobile-nav-drawer');
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');
  moreBtn.click();
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(drawer.classList.contains('is-open'));
  moreBtn.click();
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(drawer.classList.contains('is-open'), false);

  // Smart search live detection + 64-hex block fallback
  const query = win.document.querySelector('#query');
  const detect = win.document.querySelector('#search-detect');
  query.value = '1234';
  query.dispatchEvent(new win.Event('input', {bubbles: true}));
  assert.equal(detect.textContent, 'Block height');
  query.value = sampleAddr;
  query.dispatchEvent(new win.Event('input', {bubbles: true}));
  assert.equal(detect.textContent, 'Address');
  query.value = blockOnlyHash.toUpperCase();
  query.dispatchEvent(new win.Event('input', {bubbles: true}));
  assert.equal(detect.textContent, 'Tx / Block');
  win.document.querySelector('#search').dispatchEvent(new win.Event('submit', {cancelable: true}));
  await wait();
  assert.equal(win.location.hash, '#/blocks/' + blockOnlyHash);
  assert.match(win.document.querySelector('#results').textContent, /Block height0/);

  // Branch inspector auto-decodes txpi1... address to its 64-hex branch root
  win.location.hash = '#/branches';
  await wait();
  win.document.querySelector('#roots').value = sampleAddr;
  win.document.querySelector('#positions').value = '[]';
  win.document.querySelector('#branches').dispatchEvent(new win.Event('submit', {cancelable: true}));
  await wait();
  const branchCall = calls.findLast(c => c.path === '/branches/outputs');
  assert.deepEqual(JSON.parse(branchCall.options.body).any_branch, [expectedBranchRoot]);

  // "Try latest block coinbase" fills #roots with the latest coinbase branch root and queries it
  win.document.querySelector('#roots').value = '';
  win.document.querySelector('#branch-try-sample').click();
  await wait();
  assert.equal(win.document.querySelector('#roots').value, root);
  const sampleCall = calls.findLast(c => c.path === '/branches/outputs');
  assert.deepEqual(JSON.parse(sampleCall.options.body).any_branch, [root]);
});
