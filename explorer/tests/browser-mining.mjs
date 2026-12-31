import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { block as fixture, envelope, page as list, snapshot, stats } from './analytics-fixtures.mjs';

// The Mining cost page of the built SPA (`npm run build` writes webui/) while
// blocks arrive, in Chromium and WebKit. PLAYWRIGHT_ENTRY may name playwright's
// index.mjs; by default the copy installed for Vase Web is used. MINING_SHOTS
// names a folder to save pictures in.
const entry=process.env.PLAYWRIGHT_ENTRY,shots=process.env.MINING_SHOTS;
const playwright=await import(entry?pathToFileURL(entry).href:new URL('../../wallets/vase-web/node_modules/playwright/index.mjs',import.meta.url));
const webui=fileURLToPath(new URL('../webui/',import.meta.url));
const types={'.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json','.webmanifest':'application/manifest+json'};
const index=(await readFile(path.join(webui,'index.html'),'utf8')).replace('data-live-traffic=""','data-live-traffic="1"');

let height,failing,reads,statsLag; // statsLag: how many blocks /stats is behind.
const streams=new Set();
const tip=()=>({...fixture,block_id:height+'a'.repeat(61),height:String(height)});
const say=(type,data)=>{for(const res of streams)res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);};
const state=()=>({height:String(height),block_id:tip().block_id,block_time:1,mempool:null,tps_10s:0,sampled:false,server_time_ms:Date.now()});
const mine=()=>{height++;say('block',{kind:'block',type:'connected',block_id:tip().block_id,height:String(height),timestamp:1});};
const server=http.createServer(async(req,res)=>{
  const {pathname}=new URL(req.url,'http://localhost'),api='/api/v1/explorer',block=tip();
  const send=(data,block=tip())=>{res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({...envelope(data),snapshot_token:'at-'+block.height,snapshot:{...snapshot,tip:block.block_id,height:block.height},coverage:{complete:true,scope:'canonical_confirmed',from_height:'0',through_height:block.height}}));};
  if(pathname===api+'/live-events'){
    res.writeHead(200,{'Content-Type':'text/event-stream'});streams.add(res);res.on('close',()=>streams.delete(res));
    res.write('event: snapshot\ndata: '+JSON.stringify(state())+'\n\n');return;
  }
  if(pathname.startsWith(api)){reads++;if(failing){res.writeHead(400).end();return;}}
  // 70 GH/s and 8,000,000 XPI a block at 241, and 1 GH/s and 100,000 XPI more with each block.
  if(pathname===api+'/stats'){
    const at=height-statsLag;
    return send({...stats,hashrate_hs:String(70e9+(at-241)*1e9),rewards:{...stats.rewards,miner_atoms:String(8e12+(at-241)*1e11)}},{block_id:at+'a'.repeat(61),height:String(at)});
  }
  if(pathname===api+'/blocks')return send(list([block]));
  if(pathname===api+'/blocks/'+block.block_id)return send({...block,header_wire:'00'.repeat(134),body_availability:'complete',finality:'unknown',
    header:{prev_id:block.prev_id,tx_root:'11'.repeat(32),state_root:'22'.repeat(32),bits:'453134472',time:block.time,nonce:'1',version:'2',size:block.size,height:block.height},
    totals:{spent_atoms:'0',reward_atoms:'8000000000000',sent_atoms:'0',burned_atoms:'0'}});
  try{const body=await readFile(path.join(webui,pathname));res.writeHead(200,{'Content-Type':types[path.extname(pathname)]??'application/octet-stream'});res.end(body);}
  catch{res.writeHead(200,{'Content-Type':'text/html'});res.end(index);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;

for(const [name,width] of [['chromium',1440],['chromium',390],['webkit',1440],['webkit',390]]){
  height=241;failing=false;reads=0;statsLag=0;
  const browser=await playwright[name].launch(),page=await browser.newPage({viewport:{width,height:900}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/mining');
  const network=page.getByLabel('Network hashrate (GH/s)'),payout=page.getByLabel('Paid to all miners'),watts=page.getByLabel('Miner’s power use (W)');
  const result=page.locator('.mining-cost__result');
  await page.getByText('Live · block 241').first().waitFor();
  assert.equal(await network.inputValue(),'70');
  const first={result:await result.innerText(),payout:Number(await payout.inputValue())};
  assert.match(first.result,/Expected mining earnings/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no sideways scrolling');
  if(shots)await page.screenshot({path:path.join(shots,`mining-${name}-${width}.png`),fullPage:true});

  // A block while the reader types: every frame has all the results, and the cursor stays.
  await watts.fill('125');await watts.press('ArrowLeft');
  await page.evaluate(()=>{const seen=globalThis.frames_=[];const form=document.querySelector('.mining-cost');globalThis.form_=form;
    (function look(){seen.push(document.querySelectorAll('.mining-cost__result dd').length+':'+form.isConnected+':'+Boolean(document.querySelector('[aria-busy="true"]')));requestAnimationFrame(look);})();});
  mine();
  await page.getByText('Live · block 242').first().waitFor();
  assert.deepEqual([await network.inputValue(),await watts.inputValue()],['71','125']);
  assert.notEqual(await result.innerText(),first.result);
  assert.ok(await watts.evaluate(input=>input===document.activeElement&&globalThis.form_===document.querySelector('.mining-cost')));
  assert.deepEqual(await page.evaluate(()=>[...new Set(globalThis.frames_)]),['3:true:false']);
  await page.keyboard.type('9');
  assert.equal(await watts.inputValue(),'1295');

  // The cursor in a live field: its digits wait, and a typed number stays.
  await network.focus();
  if(name==='chromium')await network.press('Home');
  mine();
  await payout.locator('xpath=ancestor::*[contains(@class,"ui-input__inner")]').getByText('Live · block 243').waitFor();
  assert.equal(await network.inputValue(),'71');
  // Half a number, and its decimal point, survive being typed.
  await network.fill('');
  assert.equal(await network.getAttribute('placeholder'),'72');
  await network.pressSequentially('1.');
  await network.pressSequentially('05e');
  assert.match(await result.innerText(),/Enter positive power/);
  await network.pressSequentially('2');
  assert.equal(Number(await network.inputValue()),105);
  await page.getByText('Your number. Empty it for the live one.').waitFor();
  const perGigahash=Number(await payout.inputValue())/105;
  assert.ok(Math.abs(perGigahash/(first.payout/70*8.2/8)-1)<1e-4,'the payouts follow the typed hashrate');
  mine();
  await assert.doesNotReject(page.waitForFunction(was=>Number(document.querySelector('[name=networkPayoutPerHour]').value)>was,perGigahash*105));
  assert.equal(Number(await network.inputValue()),105);

  // Empty again: the live number is back once the reader moves on.
  await network.fill('');await watts.focus();
  assert.equal(await network.inputValue(),'73');
  await page.locator('.mining-cost [role="status"]',{hasText:'Expected mining earnings'}).waitFor({state:'attached'});

  // A refresh that fails keeps the numbers; the server's next word brings them.
  failing=true;const before=reads;mine();
  while(reads<before+2)await page.waitForTimeout(20);
  await page.waitForTimeout(200);
  assert.equal(await network.inputValue(),'73');
  assert.equal(await page.locator('.mining-cost dd').count(),3);
  failing=false;say('stats',state());
  await page.getByText('Live · block 245').first().waitFor();
  assert.equal(await network.inputValue(),'74');

  // While /stats is a block behind, the last figures and their block stay.
  statsLag=1;const asked=reads;mine();
  while(reads<asked+2)await page.waitForTimeout(20);
  await page.waitForTimeout(200);
  assert.equal(reads,asked+2,'asked once');
  assert.equal(await network.inputValue(),'74');
  assert.equal(await page.getByText('Live · block 245').count()>0,true);
  assert.equal(await page.locator('.mining-cost [role="status"]').textContent(),'','a new block is not read out');
  statsLag=0;say('stats',state());
  await page.getByText('Live · block 246').first().waitFor();
  assert.equal(await network.inputValue(),'75');

  // Nothing goes on after the page is left.
  await page.getByRole('link',{name:'Lotus Explorer'}).first().click();
  await page.waitForURL(url=>url.pathname==='/');
  for(let i=0;streams.size&&i<100;i++)await page.waitForTimeout(20);
  assert.equal(streams.size,0,'the stream is closed');
  assert.deepEqual(errors,[]);
  await browser.close();
  console.log(name,width,'mining cost passed');
}
server.close();server.closeAllConnections();
