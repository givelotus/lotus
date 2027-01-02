import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { block, envelope, history, page, price, stats, priceValue } from './analytics-fixtures.mjs';

// Fixture-driven browser QA of the built SPA (`npm run build` writes webui/):
// the overview, the price and network charts, ranges, metrics and custom
// dates, at four widths in Chromium and WebKit plus a throttled phone.
// Run with `npm run test:browser`. PLAYWRIGHT_ENTRY may name playwright's
// index.mjs; by default the copy installed for Vase Web is used.
const entry=process.env.PLAYWRIGHT_ENTRY;
const {chromium,webkit}=await import(entry?pathToFileURL(entry).href:new URL('../../wallets/vase-web/node_modules/playwright/index.mjs',import.meta.url));
const webui=fileURLToPath(new URL('../webui/',import.meta.url));
const staticTypes={'.js':'text/javascript','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json'};
const pool={host:'testnet.lotus.net',enabled:true,observed_at:'2026-12-23T12:00:00Z',active_workers:'110',pool_hashrate:'550000000000',
  blocks_found:'9',accepted_shares:'1265034',rejected_shares:'3485',fee_bps:'500',unpaid_recipients:'28',pool_address:'txpi1py0jq8ngnvq3qldrel7475eetpkatnx6w5rxz6yy5pg3m4v68vmqswxdjtnn6'};
const detail={...block,header_wire:'00'.repeat(134),body_availability:'complete',finality:'unknown',
  header:{prev_id:block.prev_id,tx_root:'11'.repeat(32),state_root:'22'.repeat(32),bits:'440870661',time:block.time,nonce:'1',version:'2',size:block.size,height:block.height},
  totals:{spent_atoms:'0',reward_atoms:'5000000012',sent_atoms:'0',burned_atoms:'0'}};
// The block's coinbase, with a message of several lines and a link.
const message='Lotus hoodies are back!\n\tBlack\t45 XPI\r\n\tGold\t60 XPI\n\nOrder at https://shop.example.com/hoodies?ref=block#new.\nNot a link: http://example.com';
const messageHex='6c6f7475733a76616e6974793a763100'+Buffer.from(message).toString('hex');
const coinbase={txid:'33'.repeat(32),txhash:'44'.repeat(32),location:{block_id:block.block_id,height:block.height,tx_index:'0'},status:'confirmed',confirmations:'1',
  input_count:'1',output_count:'0',wire_size:String(59+messageHex.length/2),lock:'0',finality:'unknown',accounting:{availability:'unknown'},core_available:true,wire_available:true,witness_available:true};
const coinbaseRoute='/api/v1/explorer/transactions/by-id/'+coinbase.txid;
const coinbaseInput={input_index:'0',flags:'2',kind:'coinbase',prev_txid:block.prev_id,prev_index:block.height,sequence:'0',path_index:null,witness_count:'0',
  coinbase_data:{present:true,wire_ref:{offset:'59',length:String(messageHex.length/2)}},resolved_coin:{availability:'not_applicable'}};
// A mainnet transaction while it waited for a block, as the server replies.
const waiting=JSON.parse(await readFile(new URL('./fixtures/waiting-tx.json',import.meta.url),'utf8'));
const waitingRoute='/api/v1/explorer/transactions/by-id/'+waiting[''].txid+'/pending';
const waitingTx={txid:'ab12'.repeat(16),total_output_atoms:'2000000',fee_atoms:'1000',size:694,has_token:false,has_covenant:false,is_coinbase:false,tx_status:'unconfirmed'};
// Three blocks in a row before the one above, and a transaction in the last of them
// that moved two tokens. A hold keeps back the replies of the routes that match it.
const chain=[997,998,999].map(height=>({...detail,block_id:height+'a'.repeat(61),prev_id:(height-1)+'a'.repeat(61),height:String(height),confirmations:String(1001-height)}))
  .map(b=>({...b,header:{...b.header,prev_id:b.prev_id,height:b.height}}));
const blockTx=b=>({...coinbase,txid:b.height+'b'.repeat(61),location:{block_id:b.block_id,height:b.height,tx_index:'0'},confirmations:b.confirmations});
const tokenIds=['0a'.repeat(32),'0b'.repeat(32)];
const tokenTx={...blockTx(chain[2]),input_count:'0',totals:{output_atoms:'7000000',fee_atoms:'1000'},
  tokens:[{token_id:tokenIds[0],units:'18446744073709551616'},{token_id:tokenIds[1],units:'9'}]};
const holds=new Set();
const hold=(route,fail=false)=>{let release;const own={route,fail,until:new Promise(resolve=>{release=resolve;})};holds.add(own);return()=>{holds.delete(own);release();};};
let mined=false; // Whether the waiting transaction got into a block.
let watcher; // The last stream opened on /watch-events.
// Lists longer than a page: a block of 98 transactions, 60 tokens, and one of
// them with 60 events and 60 outputs. As at the node, a cursor holds only until
// the next block, which `epoch` counts.
const long={block_id:'98'.repeat(32),height:'1001'};
const longTxs=Array.from({length:98},(_,i)=>({...coinbase,txid:i.toString(16).padStart(64,'e'),location:{...long,tx_index:String(i)}}));
const longTokens=Array.from({length:60},(_,i)=>({token_id:i.toString(16).padStart(64,'a'),first_seen:{...long,txid:longTxs[1].txid,txhash:longTxs[1].txhash,tx_index:'1'},event_count:'60',output_count:'60',
  metadata:{availability:'unknown',name:null,symbol:null,decimals:null,issuer:null,mint_cap:null},supply:{availability:'unknown'}}));
const longToken=longTokens[0].token_id;
const place=i=>({...long,txid:longTxs[i].txid,txhash:longTxs[i].txhash,tx_index:String(i)});
const longLists={
  ['/blocks/'+long.block_id+'/transactions']:longTxs,
  '/assets':longTokens,
  ['/assets/'+longToken+'/events']:longTokens.map((_,i)=>({token_id:longToken,location:place(i),spent_units:'1',output_units:'1',explicit_burn_units:'0',minted_units:'0',implicit_burn_units:'0',has_mint_input:false})),
  ['/assets/'+longToken+'/outputs']:longTokens.map((_,i)=>({txid:longTxs[i].txid,out_idx:'0',flags:'1',value:'1',has_token:true,has_state:false,is_burn:false,token_id:longToken,state_root:'00'.repeat(32),
    branches:['78'.repeat(32)],paths:[['0']],creation:place(i),spend:null,tx_status:'confirmed',expiry_height:'21024000'})),
};
// And a transaction with 60 inputs and 60 outputs.
const longTx={...coinbase,txid:'7e'.repeat(32),location:place(1),input_count:'60',output_count:'60'};
const longCoins=longLists['/assets/'+longToken+'/outputs'].map((coin,i)=>({...coin,txid:longTx.txid,out_idx:String(i),has_token:false,token_id:'00'.repeat(32),value:'1000000'}));
longLists['/transactions/by-id/'+longTx.txid+'/outputs']=longCoins;
longLists['/transactions/by-id/'+longTx.txid+'/inputs']=longCoins.map((coin,i)=>({input_index:String(i),kind:'spend',flags:'0',prev_txid:longTxs[2].txid,prev_index:String(i),sequence:'4294967295',path_index:'0',witness_count:i?'0':'1',
  coinbase_data:{present:false,wire_ref:null},
  resolved_coin:{availability:'complete',output:{...coin,txid:longTxs[2].txid,spend:undefined,tx_status:undefined,expiry_height:undefined}}}));
const bytesAt={offset:'0',length:'1'},noneOf={count:'0',table_ref:{offset:'0',length:'0'},inline:[]};
longLists['/transactions/by-id/'+longTx.txid+'/witnesses']=[{input_index:'0',witness_index:'0',script:bytesAt,siblings:noneOf,arguments:noneOf}];
// Blocks for the lists of all blocks and transactions, newest first. A test
// puts a new one on top. The lists are one block long when `manyBlocks` is null.
const makeBlock=n=>({...block,block_id:n.toString(16).padStart(64,'c'),height:String(n),tx_count:'1'});
const blockOf=id=>manyBlocks?.find(b=>b.block_id===id);
let manyBlocks=null;
// One branch with 60 coins in blocks and one waiting, until it gets into a block too.
const branchRoot='78'.repeat(32),branchMatch=(i,waits=false)=>({matching_positions:['0'],record:{...longLists['/assets/'+longToken+'/outputs'][0],has_token:false,token_id:'00'.repeat(32),value:'1000000',
  txid:i.toString(16).padStart(64,'d'),...waits?{creation:null,expiry_height:undefined,tx_status:'unconfirmed'}:{creation:place(1)}}});
let branchMined=false;
let restless=null; // A route that a new block interrupts at every read.
let epoch=0,failing=null; // `failing`: a route that answers its next pages with an error.
let feesRead=[]; // The transactions whose fee was asked for.
let listed=[]; // The pages asked for, as [route, first row].
let liveStatus=200; // What the server answers the live stream with.
// The pinned testnet boot markers the server writes into index.html.
const index=(await readFile(path.join(webui,'index.html'),'utf8'))
  .replace('LOTUS EXPLORER','TESTNET · LOTUS').replace('aria-label="Network" hidden','aria-label="Network"').replace('<form id="connect">','<form id="connect" hidden>')
  .replace('data-live-traffic=""','data-live-traffic="1"');
// Deterministic, read-only fixture server, bound to localhost.
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const send=data=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(envelope(data)));};
  for(const own of holds)if(own.route.test(url.pathname)){
    await own.until;
    if(own.fail){res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({api_version:'1',error:{code:'not_in_covered_chain',meaning:'Not found'},snapshot:envelope({}).snapshot,coverage:envelope({}).coverage}));return;}
  }
  if(url.pathname==='/api/v1/explorer/blocks/'+block.block_id)return send(detail);
  if(url.pathname==='/api/v1/explorer/blocks/'+block.block_id+'/transactions')return send(page([coinbase]));
  const longRoute=url.pathname.startsWith('/api/v1/explorer/')?url.pathname.slice('/api/v1/explorer'.length):'';
  let list=longLists[longRoute],size=25,more={},asks=url.searchParams;
  if(longRoute==='/blocks'){
    if(!manyBlocks)return send(page([block]));
    list=manyBlocks;size=Number(url.searchParams.get('page_size'));
  }else if(longRoute==='/branches/outputs'){
    let body='';for await(const part of req)body+=part;
    asks=new URLSearchParams(Object.entries(JSON.parse(body)).filter(([,value])=>typeof value==='string'));
    if(url.searchParams.has('snapshot_token'))asks.set('snapshot_token',url.searchParams.get('snapshot_token'));
    list=[...Array(60).keys()].map(i=>branchMatch(i)).concat(branchMined?[branchMatch(60)]:[]);
    more={posting_reads:'1',work:'1',unconfirmed_items:branchMined?[]:[branchMatch(60,true)]};
  }else if(longRoute.endsWith('/outputs')&&asks.get('view')==='unspent')list=list?.slice(0,30);
  const answer=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
  const stale=()=>answer(409,{api_version:'1',error:{code:'stale_snapshot',meaning:'The chain moved on'},snapshot:envelope({}).snapshot,coverage:envelope({}).coverage});
  if(list){
    const token='token-'+epoch,[of,from]=(asks.get('cursor')??epoch+':0').split(':'),start=Number(from);
    listed.push([longRoute,start]);
    if(failing===longRoute&&start)return answer(500,{});
    if(restless===longRoute)epoch++;
    if((asks.get('snapshot_token')??token)!==token||of!==String(epoch))
      return stale();
    return answer(200,{...envelope({...page(list.slice(start,start+size),start+size<list.length?epoch+':'+(start+size):null),...more}),snapshot_token:token});
  }
  const [,of,rest]=/^\/blocks\/(\w{64})\/?(transactions)?$/.exec(longRoute)??[],in_=blockOf(of);
  if(in_)return answer(200,{...envelope(rest?page([coinbase,{...coinbase,txid:in_.block_id.replace(/^c+/,c=>'f'.repeat(c.length)),location:{block_id:of,height:in_.height,tx_index:'1'}}].slice(1)):{...detail,...in_}),snapshot_token:'token-'+epoch});
  const feeOf=/^\/transactions\/by-id\/(f{50}\w+)$/.exec(longRoute)?.[1];
  if(feeOf){feesRead.push(feeOf);return send({...coinbase,totals:{fee_atoms:'87310'}});}
  if(longRoute==='/blocks/'+long.block_id)return answer(200,{...envelope({...detail,...long,tx_count:'98',header:{...detail.header,height:long.height}}),snapshot_token:'token-'+epoch});
  if(longRoute==='/transactions/by-id/'+longTx.txid+'/wire'){
    const token='token-'+epoch;
    if((asks.get('snapshot_token')??token)!==token)return stale();
    return answer(200,{...envelope({txid:longTx.txid,txhash:longTx.txhash,total_bytes:longTx.wire_size,offset:'0',bytes_hex:'00'.repeat(Number(longTx.wire_size)),next_offset:null}),snapshot_token:token});
  }
  if(longRoute==='/transactions/by-id/'+longTx.txid)return answer(200,{...envelope(longTx),snapshot_token:'token-'+epoch});
  if(longRoute==='/assets/'+longToken)return answer(200,{...envelope(longTokens[0]),snapshot_token:'token-'+epoch});
  if(mined&&url.pathname===waitingRoute){res.writeHead(404);res.end();return;}
  if(mined&&url.pathname+'/pending'===waitingRoute)return send({...coinbase,txid:waiting[''].txid});
  for(const b of chain){
    const base='/api/v1/explorer/blocks/',tx=blockTx(b),txBase='/api/v1/explorer/transactions/by-id/'+tx.txid;
    if([base+b.block_id,base+'by-height/'+b.height].includes(url.pathname))return send(b);
    if(url.pathname===base+b.block_id+'/transactions')return send(page([tx]));
    if(url.pathname===txBase)return send(b===chain[2]?tokenTx:tx);
    if([txBase+'/inputs',txBase+'/outputs'].includes(url.pathname))return send(page([]));
  }
  if(url.pathname==='/api/v1/explorer/blocks/by-height/1000')return send(detail);
  if(url.pathname===coinbaseRoute)return send(coinbase);
  if(url.pathname===coinbaseRoute+'/inputs')return send(page([coinbaseInput]));
  if(url.pathname===coinbaseRoute+'/outputs')return send(page([]));
  if(url.pathname===coinbaseRoute+'/wire')return send({txid:coinbase.txid,txhash:coinbase.txhash,total_bytes:coinbase.wire_size,offset:'59',bytes_hex:messageHex,next_offset:null});
  if(url.pathname+'/pending'===waitingRoute){res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({api_version:'1',error:{code:'not_in_covered_chain',meaning:'Not found'},snapshot:envelope({}).snapshot,coverage:envelope({}).coverage}));return;}
  if(url.pathname.startsWith(waitingRoute)){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(waiting[url.pathname.slice(waitingRoute.length)]));return;}
  if(url.pathname==='/api/v1/explorer/watch-events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.flushHeaders();watcher=res;return;}
  // One transaction was already waiting when the page opened.
  if(url.pathname==='/api/v1/explorer/live-events'){
    if(liveStatus!==200){res.writeHead(liveStatus);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('event: snapshot\ndata: '+JSON.stringify({height:block.height,block_id:block.block_id,block_time:Number(block.time),mempool:{tx_count:1,bytes:694},tps_10s:0,sampled:false,server_time_ms:0})+'\n\n'+
      'event: waiting\ndata: '+JSON.stringify({txs:[waitingTx]})+'\n\n');
    return;
  }
  if(url.pathname==='/api/v1/explorer/price')return send(price);
  if(url.pathname==='/api/v1/explorer/stats')return send({...stats,mempool:{tx_count:'3',bytes:'1200',min_fee_per_kb_atoms:null}});
  if(['/api/v1/explorer/price/history','/api/v1/explorer/stats/history'].includes(url.pathname))return send(history(url));
  if(url.pathname==='/api/v1/explorer/pool'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({api_version:'1',data:pool}));return;}
  if(url.pathname.startsWith('/api/')){res.writeHead(404);res.end();return;}
  const type=staticTypes[path.extname(url.pathname)];
  if(type){
    try{res.writeHead(200,{'Content-Type':type});res.end(await readFile(path.join(webui,path.normalize(url.pathname))));}
    catch{res.writeHead(404);res.end();}
    return;
  }
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(index);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const route=()=>{const u=new URL(page_.url());return u.pathname+u.search;};
let page_;

async function verify(page, width, height, slow=false) {
  page_=page;
  await page.setViewportSize({width,height});
  const errors=[],bad=[],api=[],code=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('response',response=>{if(response.status()>=400)bad.push(response.status()+': '+response.url());});
  page.on('request',request=>{if(request.url().includes('/api/v1/explorer/'))api.push(new URL(request.url()));if(request.url().includes('/_nuxt/'))code.push(new URL(request.url()).pathname);});
  const noOverflow=async()=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Document overflow at '+width);
    assert.equal(await page.locator('.explorer-main').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'Workspace overflow at '+width);
  };
  const start=Date.now();
  await page.goto(origin);
  const card=page.locator('.analytics-card[href="#/price?metric=usd&range=7d"]');
  await card.waitFor();
  // Hashrate is an at-a-glance tile linking to its chart.
  const hashrate=page.locator('.stat-tile a[href="/stats?metric=hashrate&range=7d"]');
  await hashrate.waitFor();
  assert.match(await card.textContent(),/2.78e-14 USD\/XPI/);
  await page.locator('.stat-tile',{hasText:'Mempool'}).getByText('3 txs').waitFor();
  // The code of the pages its links name waits until one is pointed at: on a slow
  // line it would hold up the figures past the time a request may take.
  assert.deepEqual(code.filter(name=>/\/(live|nodes|pool|addresses)\./.test(name)),[],'Other pages loaded with the first');
  assert.equal(await page.getByText(/Lotus testnet .* No real-money use/).isVisible(),true);
  assert.equal(api.filter(u=>['/api/v1/explorer/blocks','/api/v1/explorer/price','/api/v1/explorer/stats'].includes(u.pathname)).length,3);
  const cols=await page.locator('.analytics-grid').filter({has:card}).evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').filter(value=>parseFloat(value)>0).length);
  assert.equal(cols,width<=390?1:2,'Price grid columns');
  // Every column of the latest blocks is in view, whole. The narrowest phone leaves out the age, which the time covers.
  const cells=await page.locator('.block-list tr').evaluateAll(rows=>rows.map(row=>[...row.children].filter(cell=>getComputedStyle(cell).display!=='none').map(cell=>{
    const box=cell.getBoundingClientRect(),view=cell.closest('.table-scroll').getBoundingClientRect();return {text:cell.innerText.trim(),fits:box.width>0&&box.left>=view.left-1&&box.right<=view.right+1&&cell.scrollWidth<=cell.clientWidth};})));
  assert.deepEqual(cells[0].map(cell=>cell.text.replace(/\W+UTC\W*$/,'')),['Height',...(width<=320?[]:['Age']),'Txs','Size','Reward','Time','Block hash']);
  assert.match(cells[1].at(-2).text,/\d\d-\d\d \d\d:\d\d/,'The time of a block at '+width);
  assert.deepEqual(cells.flat().filter(cell=>!cell.fits),[],'A cut-off column at '+width);
  await noOverflow();
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,320].includes(width)) await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-overview.png'});
  // The mempool card is a record link (`#/live`); it must open the Live page.
  await page.locator('a[href="#/live"]').first().click();
  await page.waitForURL(/\/live$/);
  // It is counted, listed and drawn: calm mode holds its snowflake still, so
  // pointing at its place in the top band names it.
  await page.locator('.stat-tile',{hasText:'Mempool'}).getByText('1 tx',{exact:true}).waitFor();
  assert.equal(await page.locator('.live-activity__item').count(),1);
  assert.equal(await page.getByText('Quiet network').count(),0);
  await noOverflow();
  // Nothing is frozen, and the picture says so. The snowflake keeps blowing
  // about, until the keyboard is on it; Enter opens it.
  await page.getByTestId('live-storm-empty').getByText('Snowstorm runs only when enough nodes take part.').waitFor();
  const held=page.locator('.live-canvas__tooltip');
  const place=async()=>{
    await page.getByTestId('live-scene-keys').focus();
    const style=await held.getAttribute('style');
    await page.waitForTimeout(400);
    assert.equal(await held.getAttribute('style'),style,'The snowflake is held still at '+width);
    await page.getByTestId('live-scene-keys').blur();
    return style;
  };
  const before=await place();
  await page.waitForTimeout(1200);
  assert.notEqual(await place(),before,'The waiting transaction blows about at '+width);
  await page.getByTestId('live-scene-keys').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByText(waitingTx.txid).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'detached'});
  await page.getByTestId('live-scene-keys').blur();
  await page.getByTestId('live-calm-btn').click();
  const scene=page.locator('.live-canvas');
  const box=await scene.boundingBox();
  await scene.scrollIntoViewIfNeeded();
  const tooltip=page.locator('.live-canvas__tooltip');
  let drawnAt=null;
  for(let y=8;y<box.height*0.38&&!drawnAt;y+=12)for(let x=8;x<box.width&&!drawnAt;x+=12){
    await scene.dispatchEvent('pointermove',await scene.evaluate((el,[x,y])=>{const r=el.getBoundingClientRect();return{clientX:r.left+x,clientY:r.top+y};},[x,y]));
    if(await tooltip.count())drawnAt=[x,y];
  }
  assert.ok(drawnAt,'The waiting transaction is drawn in the mempool band at '+width);
  assert.match(await tooltip.textContent(),/ab12ab12ab…12ab12\s*Mempool/);
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,320].includes(width)) await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-live.png'});
  await page.goBack();
  await page.locator('.stat-tile',{hasText:'Mempool'}).waitFor();
  const methodLink=page.getByRole('link',{name:'How this is worked out'});
  assert.equal(await methodLink.getAttribute('href'),'#/price');
  await card.click();
  // Legacy hash links land on their path route.
  await page.waitForURL(/\/economics\?metric=usd&range=7d$/);
  await page.locator('.explorer-nav a[href="/economics"][aria-current="page"]').waitFor();
  assert.equal(await page.locator('.explorer-nav [aria-current="page"]').getAttribute('href'),'/economics');
  const historyPanel=page.locator('section[aria-label$=" history"]');
  await historyPanel.locator('.analytics-plot-area').waitFor();
  await page.getByRole('slider',{name:'Inspect chart point'}).waitFor();
  const slider=page.getByRole('slider',{name:'Inspect chart point'});
  await slider.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  assert.match(await slider.getAttribute('aria-valuetext'),/Provisional/,'arrow keys step over the empty second bucket');
  assert.ok(await page.locator('.analytics-popup').isVisible(),'focus shows the point popup');
  assert.ok((await slider.boundingBox()).height>=44);
  // An open popup must not widen the page when the window narrows or turns.
  const size=page.viewportSize();
  await page.keyboard.press('End');
  await page.setViewportSize({width:320,height:size.height});
  await noOverflow();
  await page.setViewportSize(size);
  // The title opens the chart's own page, with every value; its way back keeps the range.
  await historyPanel.getByRole('link',{name:'USD energy-spend reference history'}).click();
  await page.waitForURL(/\/charts\/usd\?range=7d$/);
  await page.getByRole('table',{name:/USD energy-spend reference/}).waitFor();
  assert.ok(await page.getByRole('cell',{name:priceValue}).first().isVisible());
  assert.ok(await page.getByText('No observation returned',{exact:true}).first().isVisible());
  assert.equal(await page.locator('.explorer-nav [aria-current="page"]').getAttribute('href'),'/economics');
  await noOverflow();
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,320].includes(width)) await page.screenshot({fullPage:true,path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-chart-page.png'});
  await page.locator('.chart-page__back').click();
  // The chart's page stays until the one it goes back to is ready.
  await page.locator('.chart-page__back').waitFor({state:'detached'});
  await page.waitForURL(/\/economics\?metric=usd&range=7d$/);
  await historyPanel.locator('.analytics-plot-area').waitFor();
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,320].includes(width)) await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-chart.png'});
  const range=page.getByRole('navigation',{name:'Chart time range'}).getByRole('link',{name:'24 hours'});
  assert.ok((await range.boundingBox()).height>=44);
  if(width<=390)await range.tap();else await range.click();
  await page.getByRole('navigation',{name:'Chart time range'}).locator('[aria-current]').filter({hasText:'24 hours'}).waitFor();
  await historyPanel.locator('.analytics-plot-area').waitFor();
  assert.equal(route(),'/economics?metric=usd&range=24h');
  assert.equal(api.filter(u=>u.pathname==='/api/v1/explorer/price/history').at(-1).searchParams.get('interval'),'1h');
  assert.equal(api.filter(u=>u.pathname==='/api/v1/explorer/price/history').at(-1).searchParams.has('metric'),false);
  await page.getByRole('link',{name:'Network',exact:true}).click();
  await hashrate.waitFor();
  await hashrate.click();
  await page.waitForURL(/\/stats\?metric=hashrate&range=7d$/);
  await page.locator('.explorer-nav a[href="/"][aria-current="page"]').waitFor();
  assert.equal(await page.locator('.explorer-nav [aria-current="page"]').getAttribute('href'),'/');
  await historyPanel.locator('.analytics-plot-area').waitFor();
  const metric=page.getByLabel('Metric',{exact:true});
  await metric.selectOption('issuance');
  await page.getByRole('heading',{name:'Issuance per block history'}).waitFor();
  assert.equal(await page.locator('.analytics-hero').count(),2);
  await noOverflow();
  await metric.selectOption('burned');
  await page.getByText(/No available protocol burns, total observations/).waitFor();
  await page.getByLabel('From (UTC)',{exact:true}).fill('2026-11-01');
  await page.getByLabel('To (UTC, exclusive)',{exact:true}).fill('2026-11-08');
  await page.getByRole('button',{name:'Apply dates'}).click();
  await page.getByText(/UTC range: 2026-11-01 to 2026-11-08/).waitFor();
  assert.match(route(),/^\/stats\?metric=burned&range=custom&from=2026-11-01&to=2026-11-08$/);
  await noOverflow();
  if(width===320){
    await page.evaluate(()=>{document.documentElement.style.fontSize='200%'});
    await noOverflow();
  }
  // The Pool tab beside Overview and Statistics.
  await page.locator('.explorer-subnav').getByRole('link',{name:'Pool',exact:true}).click();
  await page.waitForURL(/\/pool$/);
  await page.getByText('Pool · testnet.lotus.net').waitFor();
  await page.locator('.stat-tile',{hasText:'Pool hashrate'}).getByText('550 GH/s').waitFor();
  await noOverflow();
  // A coinbase message keeps its lines and tabs, and links its https address only.
  // The throttled run times the first load alone; these are two loads more.
  for(const [path,selector] of slow?[]:[['/block/'+block.block_id,'.miner-message-text'],['/tx/'+coinbase.txid,'.coinbase-data-text']]){
    await page.goto(origin+path);
    const text=page.locator(selector);
    await text.waitFor();
    assert.equal(await text.evaluate(el=>el.textContent),message);
    assert.equal(await text.evaluate(el=>getComputedStyle(el).whiteSpace),'pre-wrap');
    assert.ok((await text.innerText()).split('\n').length>=6,'Lines of the message at '+width);
    assert.deepEqual(await text.locator('a').evaluateAll(all=>all.map(a=>[a.textContent,a.href,a.rel,a.target])),
      [['https://shop.example.com/hoodies?ref=block#new','https://shop.example.com/hoodies?ref=block#new','noopener noreferrer nofollow ugc','_blank']]);
    await noOverflow();
    if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,390].includes(width)) await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-message-'+path.split('/')[1]+'.png'});
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(bad,[]);
  // A waiting transaction reads like a confirmed one, from inputs to outputs.
  if(!slow){
    await page.goto(origin+'/tx/'+waiting[''].txid);
    await page.getByTestId('tx-status').getByText('Waiting for a block',{exact:true}).waitFor();
    const facts=await page.getByTestId('tx-hero').innerText();
    for(const text of ['None yet','9,999.949946 XPI','0.050054 XPI','150,765','332 B'])assert.ok(facts.includes(text),text+' at '+width);
    assert.equal(await page.getByTestId('tx-inputs').locator('a[href^="/address/"]').count(),1);
    assert.equal(await page.getByTestId('tx-outputs').locator('a[href^="/address/"]').count(),3);
    assert.equal(await page.getByTestId('tx-inputs').getByText('Spends',{exact:true}).isVisible(),true);
    await noOverflow();
    if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,390].includes(width)) await page.screenshot({fullPage:true,path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-waiting-tx.png'});
    // It is looked up among the confirmed ones first.
    assert.deepEqual(bad.splice(0),['404: '+origin+waitingRoute.replace('/pending','')]);
    assert.equal(errors.length,1);
  }
  console.log(page.context().browser().browserType().name(),width+'x'+height,slow?'3G':'normal','passed',Date.now()-start+'ms');
}

// Going from one record to the next, every frame shows a whole page: the one
// before with the sign that the next is loading, then the next one.
async function verifySwap(page) {
  const watch=()=>page.evaluate(()=>{
    const frames=globalThis.frames_=[],text=(selector)=>document.querySelector(selector)?.textContent.trim()??'';
    const look=()=>{
      if(globalThis.frames_!==frames)return;
      const frame=JSON.stringify({path:location.pathname,shown:text('.explorer-hero__height')||text('[data-testid="tx-hero"] .hash-value .mono, [data-testid="tx-hero"] .hash-value code'),
        listed:text('.block-transactions .tx-col-id a, [data-testid="tx-outputs"] h3'),busy:!!document.querySelector('.explorer-loading.is-busy'),top:scrollY===0});
      if(frames.at(-1)?.frame!==frame)frames.push({frame,at:performance.now()});
      requestAnimationFrame(look);
    };
    look();
  });
  const frames=async()=>(await page.evaluate(async()=>{for(let i=0;i<2;i++)await new Promise(requestAnimationFrame);const all=globalThis.frames_;globalThis.frames_=null;return all;})).map(({frame,at})=>({...JSON.parse(frame),at}));
  const height=page.locator('.explorer-hero__height');
  await page.goto(origin+'/block/'+chain[0].block_id);
  await height.getByText('#997').waitFor();
  // Slow: the address changes at once, the old block stays, dimmed and with the word.
  let release=hold(/998a+\/transactions$/);
  await page.evaluate(()=>scrollTo(0,40));
  await watch();
  await page.getByRole('link',{name:'Next block'}).click();
  await page.waitForURL(/\/block\/998$/);
  await page.getByTestId('explorer-loading').getByText('Loading…').waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.explorer-page')).opacity<0.7);
  assert.equal(await height.textContent(),'#997');
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS)await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-loading.png'});
  release();
  await height.getByText('#998').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.explorer-loading.is-busy'));
  const slow=await frames();
  // At normal speed, on to a transaction, and back with the browser's button.
  await watch();
  await page.getByRole('link',{name:'Next block'}).click();
  await height.getByText('#999').waitFor();
  await page.locator('.block-transactions .tx-col-id a').first().click();
  await page.getByTestId('tx-hero').waitFor();
  const quick=await frames();
  await watch();
  await page.goBack();
  await height.getByText('#999').waitFor();
  const back=await frames();
  // The browser changes the address a moment before it tells the page of a step
  // back, so there the sign may come a moment after.
  for(const frame of [...slow,...quick,...back.filter((frame,i)=>back[i-1]?.path===frame.path||!(back[i+1]?.at-frame.at<100))]){
    assert.ok(frame.shown&&frame.listed,'An empty page: '+JSON.stringify(frame));
    const shown=frame.shown.replace('#',''),own=frame.path.startsWith('/block/')?frame.path.startsWith('/block/'+shown.slice(0,3))&&shown.length===3:frame.path==='/tx/'+shown;
    assert.ok(own||frame.busy,'An old page without a sign: '+JSON.stringify(frame));
    assert.ok(frame.listed.startsWith(shown.slice(0,3))||shown.length>3,'Parts of two blocks: '+JSON.stringify(frame));
  }
  assert.deepEqual([...new Set(slow.map(frame=>frame.shown))],['#997','#998']);
  assert.ok(slow.filter(frame=>frame.shown==='#998').every(frame=>frame.top),'The next block starts at its top');
  assert.ok(slow.filter(frame=>frame.shown==='#997').every(frame=>!frame.top),'The block before stays where it was');
  // Another link while the first is still loading: the last one wins.
  release=hold(/by-height\/1000$/);
  await page.getByRole('link',{name:'Next block'}).click();
  await page.waitForURL(/\/block\/1000$/);
  await page.getByRole('link',{name:'Previous block'}).click();
  await height.getByText('#998').waitFor();
  release();
  await page.waitForTimeout(300);
  assert.equal(await height.textContent(),'#998');
  assert.equal(await page.locator('.explorer-loading.is-busy').count(),0);
  // A block that cannot be had: the error stands alone, not under the old block.
  await page.route('**/blocks/by-height/999',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({api_version:'1',error:{code:'index_unavailable',meaning:'Unavailable'},snapshot:null,coverage:null})}));
  await page.getByRole('link',{name:'Next block'}).click();
  await page.getByTestId('explorer-notice').getByText('The explorer is temporarily unavailable.').waitFor();
  assert.equal(await height.count(),0);
  assert.equal(await page.locator('.explorer-loading.is-busy').count(),0);
  await page.unroute('**/blocks/by-height/999');
  await page.getByRole('button',{name:'Retry'}).click();
  await height.getByText('#999').waitFor();
  // Tokens have rows of their own, and stay out of the XPI total.
  await page.goto(origin+'/tx/'+tokenTx.txid);
  const rows=page.getByTestId('tx-tokens').locator('li');
  await rows.first().waitFor();
  assert.deepEqual(await rows.locator('a').evaluateAll(all=>all.map(a=>[a.textContent,a.getAttribute('href')])),tokenIds.map(id=>[id,'/token/'+id]));
  assert.deepEqual(await rows.locator('.lotus-tabular').allTextContents(),['18,446,744,073,709,551,616 units','9 units']);
  assert.equal(await rows.getByRole('button',{name:/copy/i}).count(),2);
  assert.match(await page.getByTestId('tx-hero').innerText(),/\b7 T?XPI/);
  await page.goto(origin+'/tx/'+coinbase.txid);
  await page.getByTestId('tx-hero').waitFor();
  assert.equal(await page.getByTestId('tx-tokens').count(),0);
  console.log(page.context().browser().browserType().name(),'whole pages while navigating passed');
}

// A page that is being left does nothing more: whatever it was loading, or
// starts to, the sign and the notice belong to the page that comes next.
async function verifyLeaving(page) {
  const height=page.locator('.explorer-hero__height'),busy=page.locator('.explorer-loading.is-busy'),notice=page.getByTestId('explorer-notice');
  const old=/\/blocks\/(by-height\/997|997a+)$/,next=/\/blocks\/by-height\/998$/;
  const search=async()=>{
    await page.getByRole('searchbox').fill('998');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/block\/998$/);
  };
  // Only the next page's sign is there, through and after the reply to the old one.
  const quiet=async()=>{
    for(let i=0;i<10;i++){
      assert.equal(await busy.count(),1,'The next page is still loading');
      assert.equal(await notice.count(),0,'No notice of the page being left');
      await page.waitForTimeout(50);
    }
  };
  // The site opens on a block. A search or the menu leaves before it has loaded, and it then comes or fails.
  for(const [fail,menu] of [[false,false],[true,false],[false,true],[true,true]]){
    const releaseOld=hold(old,fail),releaseNext=hold(menu?/\/explorer\/blocks$/:next);
    await page.goto(origin+'/block/997');
    await busy.waitFor();
    if(menu){
      await page.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Blocks',exact:true}).click();
      await page.waitForURL(/\/blocks$/);
    }else await search();
    releaseOld();
    await quiet();
    assert.equal(await height.count(),0,'The block being left does not turn up');
    releaseNext();
    await (menu?page.locator('.block-page tbody a').first():height.getByText('#998')).waitFor();
    await busy.waitFor({state:'detached'});
    assert.equal(await notice.count(),0);
  }
  // Its Retry goes with it.
  let release;
  await page.route('**/blocks/by-height/997',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({api_version:'1',error:{code:'index_unavailable',meaning:'Unavailable'},snapshot:null,coverage:null})}));
  await page.goto(origin+'/block/997');
  await page.getByRole('button',{name:'Retry'}).waitFor();
  release=hold(next);
  await search();
  await quiet();
  release();
  await height.getByText('#998').waitFor();
  await page.unroute('**/blocks/by-height/997');
  // A waiting transaction gets into a block just as its page is being left.
  await page.goto(origin+'/tx/'+waiting[''].txid);
  await page.getByTestId('tx-status').getByText('Waiting for a block',{exact:true}).waitFor();
  await page.waitForTimeout(200);
  release=hold(next);
  await search();
  mined=true;
  try{
    watcher.write('data: '+JSON.stringify({kind:'status',txid:waiting[''].txid,status:'confirmed'})+'\n\n');
    await quiet();
  }finally{mined=false;}
  release();
  await height.getByText('#998').waitFor();
  // Back before the next page is there: the page works as before.
  release=hold(/\/blocks\/by-height\/999$/);
  await page.getByRole('link',{name:'Next block'}).click();
  await page.waitForURL(/\/block\/999$/);
  await page.goBack();
  await height.getByText('#998').waitFor();
  await busy.waitFor({state:'detached'});
  release();
  await page.waitForTimeout(300);
  assert.equal(await height.textContent(),'#998');
  await page.getByRole('link',{name:'Next block'}).click();
  await height.getByText('#999').waitFor();
  assert.equal(await busy.count(),0);
  console.log(page.context().browser().browserType().name(),'leaving a page passed');
}

// The target changes, more than once, while pages are still loading: the last
// whole page stays through all of it, and then comes the final target.
async function verifyQuickChanges(page) {
  const height=page.locator('.explorer-hero__height'),busy=page.locator('.explorer-loading.is-busy');
  const watch=()=>page.evaluate(()=>{
    const frames=globalThis.frames_=[];
    const look=()=>{
      if(globalThis.frames_!==frames)return;
      const all=[...document.querySelectorAll('.explorer-hero__height')].map(el=>el.textContent.trim()).join();
      const frame=JSON.stringify([location.pathname.split('/').at(-1).slice(0,3),all,document.querySelector('.block-transactions .tx-col-id a')?.textContent.trim().slice(0,3)??'',!!document.querySelector('.explorer-loading.is-busy')]);
      if(frames.at(-1)!==frame)frames.push(frame);
      requestAnimationFrame(look);
    };
    look();
  });
  // Every frame shows one whole block, under its own address or with the sign.
  const passed=async(...shown)=>{
    await busy.waitFor({state:'detached'});
    const frames=(await page.evaluate(async()=>{for(let i=0;i<2;i++)await new Promise(requestAnimationFrame);const all=globalThis.frames_;globalThis.frames_=null;return all;})).map(frame=>JSON.parse(frame));
    for(const [at,block,listed,loading] of frames){
      assert.match(block,/^#\d+$/,'Not one whole page: '+JSON.stringify(frames));
      assert.equal(listed,block.slice(1),'Parts of two blocks: '+JSON.stringify(frames));
      // The browser moves the address back a moment before it tells the page.
      assert.ok(loading||at===block.slice(1)||back,'An old page without a sign: '+JSON.stringify(frames));
    }
    assert.deepEqual(frames.map(frame=>frame[1]).filter((block,i,all)=>block!==all[i-1]),shown);
  };
  let back=false;
  const search=async text=>{
    await page.getByRole('searchbox').fill(text);
    await page.keyboard.press('Enter');
    await page.waitForURL(origin+'/block/'+text);
  };
  await page.goto(origin+'/block/997');
  await height.getByText('#997').waitFor();
  // Two searches in a row; the reply to the first comes last.
  let first=hold(/by-height\/998$/),second=hold(/by-height\/999$/);
  await watch();
  await search('998');
  await page.waitForTimeout(100);
  await search('999');
  await page.waitForTimeout(100);
  second();
  await height.getByText('#999').waitFor();
  first();
  await page.waitForTimeout(200);
  await passed('#997','#999');
  // Back twice, with slow replies. 998 was never on the screen.
  first=hold(/by-height\/998$/);second=hold(/by-height\/997$/);
  await watch();
  back=true;
  await page.goBack();
  await busy.waitFor();
  await page.waitForURL(origin+'/block/998');
  await page.waitForTimeout(100);
  await page.goBack();
  await page.waitForURL(origin+'/block/997');
  await page.waitForTimeout(100);
  first();
  await page.waitForTimeout(100);
  assert.equal(await height.textContent(),'#999');
  assert.equal(await busy.count(),1);
  second();
  await height.getByText('#997').waitFor();
  await passed('#999','#997');
  back=false;
  // Away and back to the block still on the screen: it loads again, in place.
  first=hold(/by-height\/998$/);
  await watch();
  await search('998');
  await search('997');
  first();
  await passed('#997');
  // Quick clicks on "Next block", as fast as they can be made, up to the third block.
  await watch();
  await page.evaluate(()=>new Promise(resolve=>{
    const click=()=>{
      if(document.querySelector('.explorer-hero__height')?.textContent.trim()==='#999')return resolve();
      [...document.querySelectorAll('.explorer-hero__nav a')].find(a=>a.textContent.includes('Next block'))?.click();
      setTimeout(click,5);
    };
    click();
  }));
  await passed('#997','#998','#999');
  // The same while the replies are slow, and with a search between the clicks.
  await page.goto(origin+'/block/997');
  await height.getByText('#997').waitFor();
  first=hold(/by-height\/998$/);second=hold(/by-height\/999$/);
  await watch();
  const next=page.getByRole('link',{name:'Next block'});
  await next.click();
  await next.click();
  await search('999');
  await next.click();
  await page.waitForURL(origin+'/block/998');
  first();
  second();
  await height.getByText('#998').waitFor();
  await passed('#997','#998');
  // To a page of another kind, and on before it has come.
  first=hold(/\/explorer\/blocks$/);
  await watch();
  await page.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Blocks',exact:true}).click();
  await page.waitForURL(origin+'/blocks');
  await search('999');
  await height.getByText('#999').waitFor();
  first();
  await passed('#998','#999');
  console.log(page.context().browser().browserType().name(),'quick changes of target passed');
}

// Lists longer than a page: the rest comes by scrolling or by the button, every
// row once and in order.
async function verifyLongLists(browser) {
  const block={path:'/block/'+long.block_id,route:'/blocks/'+long.block_id+'/transactions',rows:'.block-transactions tbody tr .tx-col-id a',ids:longTxs.map(tx=>tx.txid)};
  const tokens={path:'/tokens',route:'/assets',rows:'.record-list .hash-value a',ids:longTokens.map(token=>token.token_id)};
  const open=async(list,{height=700,observer=true}={})=>{
    const page=await browser.newPage({viewport:{width:1280,height}});
    if(!observer)await page.addInitScript(()=>{delete globalThis.IntersectionObserver;});
    listed=[];
    await page.goto(origin+list.path);
    await page.locator(list.rows).nth(24).waitFor();
    return page;
  };
  const rows=(page,list)=>page.locator(list.rows).evaluateAll(all=>all.map(a=>a.textContent.trim()));
  const asked=list=>listed.filter(([route])=>route===list.route).map(([,start])=>start);
  const outputCoins=page=>page.getByTestId('token-outputs').locator('.coin');
  const more=page=>page.locator('[data-next-page]'),alert=page=>page.locator('.explorer-more [role=alert]');
  const toEnd=async page=>{
    for(let i=0;i<100&&await more(page).count()&&!await alert(page).count();i++){
      await page.mouse.wheel(0,400);
      await page.waitForTimeout(40);
    }
  };
  const whole=async(page,list)=>{
    assert.deepEqual(await rows(page,list),list.ids);
    assert.equal(await more(page).count(),0,'Nothing is left to load');
    assert.equal(await page.getByTestId('explorer-notice').count(),0);
  };
  for(const list of [block,tokens]){
    const starts=list.ids.flatMap((_,i)=>i%25?[]:[i]);
    // Only the first page until the end comes near, then one after the other.
    let page=await open(list);
    await page.mouse.move(640,400);
    await page.waitForTimeout(200);
    if(list===block)assert.deepEqual(asked(list),[0],'Nothing more is read far from the end');
    await toEnd(page);
    await whole(page,list);
    assert.deepEqual(asked(list),starts,'Every page is read once');
    if(list===block){
      assert.equal(await page.locator('.block-transactions').count(),1);
      assert.equal(await page.locator('.block-transactions thead').count(),1);
      assert.deepEqual((await page.locator('.block-transactions tbody .tx-col-label').allTextContents()).slice(23,28).map(text=>text.trim()),['#23','#24','#25','#26','#27']);
      // A fee is read when its row is seen.
      await page.locator('.block-transactions tbody tr').last().scrollIntoViewIfNeeded();
      await page.waitForFunction(()=>!/…/.test(document.querySelector('.block-transactions tbody tr:last-child .tx-col-fee').textContent));
    }
    await page.close();
    // A screen larger than the whole list fills by itself.
    page=await open(list,{height:9000});
    await more(page).waitFor({state:'detached'});
    await whole(page,list);
    await page.close();
    // The button alone, from the keyboard.
    page=await open(list,{observer:false});
    await more(page).focus();
    for(const start of starts.slice(1)){
      assert.equal((await rows(page,list)).length,start);
      assert.equal(await more(page).evaluate(el=>el===document.activeElement),true,'The button keeps the focus');
      await page.keyboard.press('Enter');
      await page.locator(list.rows).nth(start).waitFor();
    }
    await whole(page,list);
    await page.close();
    // A page that fails says so at the end of the list, and waits for the button.
    page=await open(list);
    await page.mouse.move(640,400);
    failing=list.route;
    await toEnd(page);
    await alert(page).getByText('The next page did not load.').waitFor();
    const before=asked(list).length,had=(await rows(page,list)).length;
    await page.mouse.wheel(0,-3000);
    await page.waitForTimeout(200);
    await page.mouse.wheel(0,3000);
    await page.waitForTimeout(500);
    assert.equal(asked(list).length,before,'A failed page does not load again by itself');
    assert.equal((await rows(page,list)).length,had);
    failing=null;
    await more(page).click();
    await page.locator(list.rows).nth(had).waitFor();
    assert.equal(await alert(page).count(),0);
    await toEnd(page);
    await whole(page,list);
    await page.close();
    // A new block ends the cursor: the list goes on, and keeps its rows meanwhile.
    page=await open(list,{observer:false});
    await more(page).click();
    await page.locator(list.rows).nth(49).waitFor();
    epoch++;
    const release=hold(new RegExp(list.route+'$'));
    await more(page).click();
    await page.waitForTimeout(100);
    assert.equal((await rows(page,list)).length,50);
    release();
    await page.locator(list.rows).nth(list.ids.length>75?74:59).waitFor();
    if(await more(page).count())await more(page).click();
    await more(page).waitFor({state:'detached'});
    await whole(page,list);
    await page.close();
  }
  // A page that is being left reads no further.
  let page=await open(block);
  await page.mouse.move(640,400);
  const release=hold(/\/explorer\/blocks$/);
  await page.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Blocks',exact:true}).click();
  await page.waitForURL(/\/blocks$/);
  await page.mouse.wheel(0,9000);
  await page.waitForTimeout(400);
  assert.deepEqual(asked(block),[0]);
  release();
  await page.close();
  // Two lists on one page: only the last one loads by itself, so that it can be reached.
  const events={path:'/token/'+longToken,route:'/assets/'+longToken+'/events',rows:'[data-testid="token-events"] .coin'},outputs={route:'/assets/'+longToken+'/outputs'};
  page=await open(events);
  const eventsMore=page.getByTestId('token-events').locator('[data-next-page]'),coins=outputCoins(page);
  await eventsMore.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  assert.deepEqual(asked(events),[0],'A list with another below it waits for its button');
  for(let i=0;i<6&&await coins.count()<60;i++){await page.keyboard.press('End');await page.waitForTimeout(300);}
  assert.equal(await coins.count(),60,'The last list is reached with the End key');
  assert.deepEqual([asked(events),asked(outputs)],[[0],[0,25,50]]);
  await eventsMore.click();
  await page.locator(events.rows).nth(25).waitFor();
  await page.close();
  // So it is with a transaction's inputs, on a phone, where they come before its outputs.
  const inputs={path:'/tx/'+longTx.txid,route:'/transactions/by-id/'+longTx.txid+'/inputs',rows:'[data-testid="tx-inputs"] .coin'};
  page=await open(inputs);
  await page.setViewportSize({width:390,height:700});
  const paidOut=page.getByTestId('tx-outputs').locator('.coin');
  for(let i=0;i<6&&await paidOut.count()<60;i++){await page.keyboard.press('End');await page.waitForTimeout(300);}
  assert.equal(await paidOut.count(),60);
  assert.deepEqual(asked(inputs),[0]);
  await page.getByTestId('tx-inputs').locator('[data-next-page]').click();
  await page.locator(inputs.rows).nth(25).waitFor();
  await page.close();
  // "Unspent only" while a page is loading: the new list starts without the old cursor.
  page=await open(events);
  await page.locator('[data-testid="token-outputs"] .coin').first().waitFor();
  const slow=hold(/\/outputs$/);
  await page.getByTestId('token-outputs').locator('[data-next-page]').click();
  await page.getByRole('checkbox',{name:'Unspent only'}).click();
  await page.getByTestId('token-outputs').locator('[data-next-page]').waitFor({state:'detached'});
  listed=[];
  slow();
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="token-outputs"] .coin').length===25);
  for(let i=0;i<4&&await outputCoins(page).count()<30;i++){await page.keyboard.press('End');await page.waitForTimeout(300);}
  assert.equal(await outputCoins(page).count(),30);
  assert.equal(await alert(page).count(),0);
  assert.equal(await page.getByTestId('explorer-notice').count(),0);
  await page.close();
  // The same after a new block: the list is read again by itself, and says so
  // only when blocks keep coming in between.
  page=await open(events);
  epoch++;
  await page.getByRole('checkbox',{name:'Unspent only'}).click();
  for(let i=0;i<4&&await outputCoins(page).count()!==30;i++){await page.waitForTimeout(300);await page.keyboard.press('End');}
  await page.waitForTimeout(300);
  assert.equal(await outputCoins(page).count(),30);
  assert.equal(await page.getByTestId('explorer-notice').count(),0);
  restless=outputs.route;
  await page.getByRole('checkbox',{name:'Unspent only'}).click();
  await page.getByTestId('explorer-notice').getByRole('button',{name:'Retry'}).waitFor();
  restless=null;
  await page.getByTestId('explorer-notice').getByRole('button',{name:'Retry'}).click();
  await page.getByTestId('explorer-notice').waitFor({state:'detached'});
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="token-outputs"] .coin').length!==30);
  await page.close();
  // So do a transaction's witnesses and its raw data.
  page=await open(inputs);
  epoch++;
  await page.getByRole('button',{name:'Show witness of input 0'}).click();
  await page.locator('.witnesses').getByText('Script').waitFor();
  epoch++;
  await page.getByRole('button',{name:'Show raw data'}).click();
  await page.getByTestId('tx-wire').waitFor();
  assert.equal(await page.getByTestId('explorer-notice').count(),0);
  await page.close();
  // A coin that gets into a block while the reader is on the page is in one list only.
  page=await browser.newPage({viewport:{width:1280,height:700}});
  await page.goto(origin+'/branches?root='+branchRoot);
  await page.locator('.coin').nth(25).waitFor();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.coin').count(),26,'The coins in blocks wait for their button while others are listed below');
  branchMined=true;epoch++;
  await more(page).click();
  await page.getByRole('heading',{name:'Waiting for a block'}).waitFor({state:'detached'});
  await page.mouse.move(640,400);
  await toEnd(page);
  await more(page).waitFor({state:'detached'});
  const outs=await page.locator('.coin a[href^="/output/"]').evaluateAll(all=>all.map(a=>a.pathname));
  assert.deepEqual([await page.locator('.coin').count(),new Set(outs).size],[61,61]);
  branchMined=false;
  await page.close();
  // A new block between two pages of transactions, and of blocks: the rows stay
  // where they are, and no fee is read twice.
  for(const [at,row] of [['/transactions','.block-transactions tbody tr'],['/blocks','.block-page tbody tr']]){
    manyBlocks=Array.from({length:60},(_,i)=>makeBlock(3000-i));
    feesRead=[];listed=[];
    page=await browser.newPage({viewport:{width:1280,height:400}});
    await page.goto(origin+at);
    const all=page.locator(row);
    await all.first().waitFor();
    await page.waitForTimeout(500);
    const size=await all.count();
    const releaseMore=hold(/\/explorer\/blocks$/);
    const asks=page.waitForRequest(request=>/\/blocks\?.*cursor=/.test(request.url()));
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    await asks;
    await page.waitForTimeout(500);
    // A row in the middle of the screen, marked: it has to stay that very row, there.
    const markAt=()=>page.evaluate(()=>Math.round(document.querySelector('[data-mark]').getBoundingClientRect().top));
    await page.evaluate(sel=>[...document.querySelectorAll(sel)].find(el=>el.getBoundingClientRect().top>=100).setAttribute('data-mark',''),row);
    const was=await markAt(),fees=feesRead.length;
    manyBlocks=[makeBlock(3001),...manyBlocks];epoch++;
    releaseMore();
    await all.nth(size+1).waitFor();
    await page.waitForTimeout(400);
    assert.ok(Math.abs(await markAt()-was)<=1,at+': the reader stays at the same row, '+was+' '+await markAt());
    assert.match(await all.first().textContent(),/3,?001/);
    if(at==='/transactions')assert.ok(fees>0);
    assert.equal(new Set(feesRead).size,feesRead.length,'No fee is read twice');
    await page.close();
  }
  // Going back brings the rows that were there, and the place.
  page=await open(block);
  await page.mouse.move(640,400);
  while(await page.locator(block.rows).count()<98){await page.mouse.wheel(0,400);await page.waitForTimeout(40);}
  await page.locator(block.rows).nth(80).scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const place80=await page.evaluate(()=>scrollY);
  await page.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Tokens',exact:true}).evaluate(a=>a.click());
  await page.locator(tokens.rows).first().waitFor();
  await page.goBack();
  await page.locator(block.rows).nth(80).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.locator(block.rows).count(),98);
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-place80)<=2,'Back at row 80');
  // A new visit to a page starts at its first page.
  await page.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Tokens',exact:true}).evaluate(a=>a.click());
  await page.locator(tokens.rows).first().waitFor();
  assert.equal(await page.locator(tokens.rows).count(),25);
  await page.close();
  manyBlocks=null;
  console.log(browser.browserType().name(),'lists longer than a page passed');
}

// A restarting node makes the server refuse the stream: the page says it is
// reconnecting, and recovers without a reload.
async function verifyLiveRecovery(page) {
  const badge=page.getByTestId('live-status-badge');
  liveStatus=503;
  try{
    await page.goto(origin+'/live');
    await badge.getByText('Reconnecting…').waitFor();
    await page.evaluate(()=>{globalThis.notReloaded=true;});
    await page.waitForResponse(res=>res.url().endsWith('/live-events')&&res.status()===503);
    assert.equal(await badge.textContent().then(text=>text.trim()),'Reconnecting…');
    liveStatus=404;
    await badge.getByText('No live stream').waitFor();
  }finally{liveStatus=200;}
  await badge.getByText('Connected',{exact:true}).waitFor({timeout:45000});
  await page.locator('.stat-tile',{hasText:'Mempool'}).getByText('1 tx',{exact:true}).waitFor();
  assert.equal(await page.locator('.live-activity__item').count(),1);
  assert.equal(await page.evaluate(()=>globalThis.notReloaded),true);
  console.log(page.context().browser().browserType().name(),'live stream recovery passed');
}

try{
  for (const engine of [chromium,webkit]) {
    const browser=await engine.launch();
    try{
      for(const [width,height] of [[1440,900],[768,900],[390,844],[320,568]]){
        const context=await browser.newContext({hasTouch:width<=390});
        const page=await context.newPage();
        try{await verify(page,width,height);}finally{await context.close();}
      }
      const recovery=await browser.newContext();
      try{await verifyLiveRecovery(await recovery.newPage());}finally{await recovery.close();}
      const swap=await browser.newContext({viewport:{width:1280,height:500}});
      try{await verifySwap(await swap.newPage());await verifyLeaving(await swap.newPage());await verifyQuickChanges(await swap.newPage());}finally{await swap.close();}
      await verifyLongLists(browser);
      if(engine===chromium){
        const context=await browser.newContext({hasTouch:true});
        try{
          const page=await context.newPage(), cdp=await context.newCDPSession(page);
          await cdp.send('Network.enable');
          await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:160*1024/8,uploadThroughput:96*1024/8});
          await verify(page,390,844,true);
        }finally{await context.close();}
      }
    }finally{await browser.close();}
  }
}finally{await new Promise(resolve=>server.close(resolve));}
