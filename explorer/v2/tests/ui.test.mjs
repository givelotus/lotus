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
const output={txid:h,out_idx:'0',flags:'1',value:'340282366920938463463374607431768211455',has_token:true,token_id:token,is_burn:false,branches:[root],paths:[['0']],creation:fullLocation,spend:null};
const asset={token_id:token,first_seen:fullLocation,event_count:'1',output_count:'1',metadata:{availability:'unknown',name:null,symbol:null,decimals:null,issuer:null,mint_cap:null},supply:{availability:'unknown'}};
const page=items=>({items,next_cursor:null,exhausted:true});
const env=data=>({api_version:'1',snapshot_token:'test-snapshot',snapshot:{chain_id:h,genesis:h,profile_id:h,tip:h,height:'0',service_epoch:'synthetic-epoch',generation:'1'},coverage:{from_height:'0',through_height:'0',complete:true,scope:'canonical_confirmed'},data});
test('DOM screens, explicit navigation, exact units, escaping, witnesses, wire and stale states',async()=>{
 const win=new Window({url:'http://127.0.0.1:9000/?api=http://127.0.0.1:9000'});win.document.write(await readFile('index.html','utf8'));
 for(const k of ['window','document','location','sessionStorage'])globalThis[k]=k==='window'?win:win[k];
 let fail=0,stale=0;let holdPayment=false,holdInputs=false,pageOutputs=false,missingPayment=false;let visibleBlocks=[block];const calls=[];
 let paymentSnapshot = 'test-snapshot';
 const paymentEnv = data => ({...env(data), snapshot_token: paymentSnapshot});
 globalThis.fetch=async function(url,options){
  assert.equal(this,globalThis);
  const u=new URL(url),path=u.pathname.replace('/v2/explorer/v1','');calls.push({path,url:String(url),options});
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
  if(path==='/blocks/'+h)return Response.json(env({...block,header_wire:'00'.repeat(134),header:{prev_id:block.prev_id,bits:'0',time:block.time,nonce:'0',version:'0',size:block.size,height:block.height,tx_root:h,state_root:h},body_availability:'complete',finality:'unknown'}));
  if(path.endsWith('/transactions'))return Response.json(env(page([coinbaseTx])));
  if(path==='/transactions/by-id/'+coinbaseId+'/inputs') {
   assert.equal(u.searchParams.get('page_size'),'1');
   return Response.json(env(page([{input_index:'0',flags:'2',kind:'coinbase',prev_txid:block.prev_id,prev_index:'0',sequence:'0',path_index:null,witness_count:'0',coinbase_data:{present:true,wire_ref:{offset:'59',length:messageLength}},resolved_coin:{availability:'not_applicable'}}])));
  }
  if(path==='/transactions/by-id/'+coinbaseId+'/wire') {
   assert.equal(u.searchParams.get('offset'),'59');
   assert.equal(u.searchParams.get('length'),messageLength);
   return Response.json(env({txid:coinbaseId,txhash:x,total_bytes:'150',offset:'59',bytes_hex:messageHex,next_offset:String(59+Number(messageLength))}));
  }
  if (path === '/transactions/by-id/' + h && missingPayment) {
   const {snapshot, coverage} = env({});
   return Response.json({api_version:'1', error:{code:'not_in_covered_chain', meaning:'No confirmed record'}, snapshot, coverage}, {status:404});
  }
  if(path==='/transactions/by-id/'+h && holdPayment) {
   return new Promise((_,reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true}));
  }
  if(path==='/transactions/by-id/'+h||path==='/transactions/by-hash/'+x)return Response.json(paymentEnv({...tx,note:'<img src=x onerror=alert(1)>'}));
  if(path.endsWith('/inputs') && holdInputs) {
   return new Promise((_,reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true}));
  }
  if(path.endsWith('/inputs'))return Response.json(paymentEnv(page([{input_index:'0',flags:'3',kind:'mint',prev_txid:token,prev_index:'0',sequence:'0',path_index:null,witness_count:'1',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}}])));
  if(path.endsWith('/witnesses'))return Response.json(env(page([{witness_index:'0',script:{offset:'0',length:'1'},siblings:{count:'0',table_ref:{offset:'1',length:'1'},inline:[]},arguments:{count:'0',table_ref:{offset:'1',length:'1'},inline:[]}}])));
  if(path.endsWith('/wire'))return Response.json(env({txid:h,txhash:x,total_bytes:'2',offset:'0',bytes_hex:'00ff',next_offset:null}));
  if(path==='/assets')return Response.json(env(page([asset])));
  if(path==='/assets/'+token)return Response.json(env(asset));
  if(path.endsWith('/events'))return Response.json(env(page([{token_id:token,location:fullLocation,spent_units:'0',output_units:'1',explicit_burn_units:'0',minted_units:'1',implicit_burn_units:'0',has_mint_input:true}])));
  if(path.startsWith('/branches/'))return Response.json(env({...page([{record:output,matching_positions:['0']}]),posting_reads:'1',work:'1'}));
  if(path==='/outputs/'+h+'/0')return Response.json(env(output));
  if (path.endsWith('/outputs')) {
   const data = page([output]);
   if (pageOutputs && !u.searchParams.has('cursor')) {
    data.next_cursor = 'more-outputs';
    data.exhausted = false;
   }
   return Response.json(paymentEnv(data));
  }
  throw new Error('Unexpected route '+path);
 };
 await import('../dist/app.js?dom-test');
 const wait=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setTimeout(r,1));};
 const go=async route=>{win.location.hash=route;await wait();};
 await wait();assert.match(win.document.querySelector('#results').textContent,/Latest blocks/);
 assert.match(win.document.querySelector('#results').textContent, /1 block shown · 1 transaction including block rewards/);
 await go('/blocks');assert.match(win.document.querySelector('#results').textContent,/Canonical blocks/);assert.ok(win.document.querySelector('a[href="#/blocks/'+h+'"]'));
 await go('/blocks/'+h);assert.match(win.document.querySelector('#results').textContent,/Transactions/);
 const blockResult = win.document.querySelector('#results');
 assert.match(blockResult.textContent, /Block height0Block time1970-01-01 00:00:01 UTCTransactions1Confirmations1/);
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
 const query = win.document.querySelector('#query');
 const search = win.document.querySelector('#search');
 const submit = () => search.dispatchEvent(new win.Event('submit', {cancelable:true}));
 assert.equal(win.document.querySelector('#kind').value, 'txid');
 query.value = 'wrong ID';
 const beforeSearch = calls.length;
 submit();
 assert.equal(calls.length, beforeSearch);
 assert.equal(win.document.activeElement, query);
 assert.equal(query.getAttribute('aria-invalid'), 'true');
 assert.match(win.document.querySelector('#query-error').textContent, /Copy it again from your wallet/);
 query.value = h;
 missingPayment = true;
 submit();
 await wait();
 assert.equal(win.location.hash, '#/transactions/by-id/' + h);
 assert.equal(query.hasAttribute('aria-invalid'), false);
 assert.match(win.document.querySelector('#notice').textContent, /No confirmed transaction found.*waiting for confirmation/);
 const checkAgain = win.document.activeElement;
 assert.equal(checkAgain.textContent, 'Check again');
 const originalLookup = calls.at(-1);
 const recheckStart = calls.length;
 missingPayment = false;
 checkAgain.click();
 await wait();
 assert.equal(calls[recheckStart].url, originalLookup.url);
 assert.equal(calls[recheckStart].options.method, 'GET');
 assert.equal(win.document.activeElement, win.document.querySelector('#results h2'));
 const payment = win.document.querySelector('#results').textContent;
 assert.match(payment, /Included in block 0 · 1 confirmation/);
 assert.match(payment, /Network fee unavailable/);
 assert.ok(payment.indexOf('Amounts in this transaction') < payment.indexOf('Mints a native asset'));
 assert.equal(checkAgain.hidden, false);
 missingPayment = true;
 const detachStart = calls.length;
 checkAgain.focus();
 checkAgain.click();
 checkAgain.click();
 await wait();
 assert.equal(calls.length, detachStart + 1);
 assert.equal(calls[detachStart].url, originalLookup.url);
 assert.equal(win.document.activeElement, checkAgain);
 const notice = win.document.querySelector('#notice');
 const receipt = win.document.querySelector('#results');
 assert.match(notice.textContent, /No confirmed transaction found/);
 assert.doesNotMatch(receipt.textContent, /Included in block/);
 fail = 1;
 checkAgain.click();
 for(let i=0;i<200&&!notice.querySelector('button');i++)await new Promise(r=>setTimeout(r,10));
 assert.match(notice.textContent, /explorer is temporarily unavailable/);
 assert.doesNotMatch(receipt.textContent, /Included in block/);
 const retryPayment = notice.querySelector('button');
 assert.equal(win.document.activeElement, retryPayment);
 fail = 0;
 missingPayment = false;
 paymentSnapshot = 'restored-payment-snapshot';
 const restoreStart = calls.length;
 retryPayment.click();
 await wait();
 assert.equal(calls[restoreStart].url, originalLookup.url);
 assert.equal(calls.slice(restoreStart).filter(call => new URL(call.url).searchParams.get('snapshot_token') === paymentSnapshot).length, 2);
 assert.match(receipt.textContent, /Included in block 0 · 1 confirmation/);
 assert.equal(win.document.activeElement, receipt.querySelector('h2'));
 assert.equal(checkAgain.hidden, false);
 paymentSnapshot = 'test-snapshot';
 const hashRoute = '/transactions/by-hash/' + x;
 await go(hashRoute + '?snapshot_token=old-snapshot');
 assert.match(receipt.textContent, /Included in block 0 · 1 confirmation/);
 assert.equal(win.document.activeElement, receipt.querySelector('h2'));
 const hashRecheckStart = calls.length;
 checkAgain.click();
 await wait();
 const hashLookups = calls.filter(call => call.path === hashRoute);
 assert.equal(calls[hashRecheckStart].path, hashRoute);
 assert.equal(hashLookups.length, 2);
 for(const call of hashLookups) assert.equal(new URL(call.url).search, '');
 await go('/transactions/by-id/' + h);
 query.focus();
 submit();
 await wait();
 assert.equal(win.document.activeElement, win.document.querySelector('#results h2'));
 await go('/transactions/by-id/'+h);let content=win.document.querySelector('#results');assert.match(content.textContent,/340282366920938463463374607431768211455/);assert.match(content.textContent,/<img src=x onerror=alert\(1\)>/);assert.equal(content.querySelector('img'),null);assert.ok(content.querySelector('a[href="#/assets/'+token+'"]'));assert.match(content.textContent,/Spending paths/);assert.match(content.textContent,/Mints a native asset/);assert.match(content.textContent,/Unspent in this snapshot/);
 content.querySelectorAll('button')[0].click();await wait();assert.match(content.textContent,/Public witnesses/);
 [...content.querySelectorAll('button')].find(b=>b.textContent==='Inspect exact transaction wire').click();await wait();assert.match(content.textContent,/00ff/);
 for(const c of calls.filter(c=>/\/(inputs|outputs|witnesses|wire)$/.test(c.path)))assert.match(c.url,/snapshot_token=(test-snapshot|restored-payment-snapshot)$/);
 const outputLink=content.querySelector('a[href="#/outputs/'+h+'/0"]');assert.equal(outputLink?.textContent,'Output 0');
 await go(outputLink.hash);assert.match(content.textContent,/Historical output/);assert.equal(content.querySelector('a[href="#/outputs/'+h+'/0"]'),null);
 await go('/assets/'+token);assert.match(content.textContent,/mint cap and supply unknown/);assert.match(content.textContent,/Output history including burns/);
 win.document.querySelector('#roots').value=root;win.document.querySelector('#positions').value=JSON.stringify([{position:'0',roots:[root]}]);win.document.querySelector('#branches').dispatchEvent(new win.Event('submit',{cancelable:true}));await wait();assert.match(content.textContent,/Public branch \/ path inspector/);assert.equal(calls.at(-1).options.method,'POST');
 const previous = content.textContent;
 holdPayment = true;
 await go('/transactions/by-id/' + h);
 assert.equal(content.textContent, 'Transaction');
 fail=1;await go('/blocks');for(let i=0;i<150&&!win.document.querySelector('#notice').textContent.startsWith('Showing the previous result');i++)await new Promise(r=>setTimeout(r,10));assert.equal(content.textContent,previous);assert.ok(content.classList.contains('stale'));assert.match(win.document.querySelector('#notice').textContent,/Showing the previous result/);for(const b of content.querySelectorAll('button'))assert.ok(b.disabled);
 fail=0;stale=20;const start=calls.length;win.document.querySelector('#notice button').click();await wait();assert.ok(calls.length-start<=4);assert.match(win.document.querySelector('#notice').textContent,/Snapshot changed/);assert.equal(content.textContent,'');
 stale=1;
 visibleBlocks=[{...block,block_id:x,tx_count:'3'}];
 win.document.querySelector('#notice button').click();
 await wait();
 assert.match(content.textContent, /1 block shown · 3 transactions including block rewards/);
 assert.equal(content.querySelector('a[href="#/blocks/'+h+'"]'), null);
 assert.ok(content.querySelector('a[href="#/blocks/'+x+'"]'));
 const lastCompletedBlocks = content.textContent;
 holdPayment = false;
 holdInputs = true;
 pageOutputs = true;
 await go('/transactions/by-id/' + h);
 content.querySelector('[data-next-page]').click();
 await wait();
 assert.equal(content.querySelectorAll('.flow-card').length, 2);
 fail = 1;
 await go('/blocks');
 for (let i = 0; i < 150 && !win.document.querySelector('#notice').textContent.startsWith('Showing the previous result'); i++) {
  await new Promise(r => setTimeout(r, 10));
 }
 assert.equal(content.textContent, lastCompletedBlocks);
 for(const input of win.document.querySelectorAll('input,select,textarea'))assert.ok(input.getAttribute('aria-label')||win.document.querySelector('label[for="'+input.id+'"]')||input.closest('label'));
 assert.ok(win.document.querySelector('[role="status"][aria-live="polite"]'));assert.ok(win.document.querySelector('.skip'));
 win.happyDOM.abort();
});
