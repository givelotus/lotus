import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from '../../wallets/vase-web/node_modules/playwright/index.mjs';
import { block, envelope, history, page, price, stats, priceValue } from './analytics-fixtures.mjs';

// Deterministic, read-only fixture server, bound to localhost for browser QA.
// It serves only known Explorer resources and synthetic contract responses.
const staticTypes=new Map([
  ['/','text/html'],['/style.css','text/css'],['/favicon.png','image/png'],['/icon-512.png','image/png'],
  ['/manifest.webmanifest','application/manifest+json'],
  ...['app','analytics','client','history','records','mempool-cloud','address-codec','address-watches','address-view','watches','mining-cost','miner-message','oracle','shared-xpiaddr'].map(name=>['/dist/'+name+'.js','text/javascript']),
]);
const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const send=data=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(envelope(data)));};
  if(url.pathname==='/api/v1/explorer/blocks')return send(page([block]));
  if(url.pathname==='/api/v1/explorer/price')return send(price);
  if(url.pathname==='/api/v1/explorer/stats')return send(stats);
  if(['/api/v1/explorer/price/history','/api/v1/explorer/stats/history'].includes(url.pathname))return send(history(url));
  const type=staticTypes.get(url.pathname) ?? (/^\/dist\/[a-z0-9-]+\.js$/.test(url.pathname) ? 'text/javascript' : undefined);
  if(!type){res.writeHead(404);res.end();return;}
  try{
    let body=await readFile(new URL('../'+(url.pathname==='/'?'index.html':url.pathname.slice(1)),import.meta.url));
    if(url.pathname==='/')body=body.toString().replace('LOTUS EXPLORER','TESTNET · LOTUS').replace('<form id="connect">','<form id="connect" hidden>');
    res.writeHead(200,{'Content-Type':type});res.end(body);
  }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;

async function verify(page, width, height, slow=false) {
  await page.setViewportSize({width,height});
  const errors=[],bad=[],api=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('response',response=>{if(response.status()>=400)bad.push(response.status()+': '+response.url());});
  page.on('request',request=>{if(request.url().includes('/api/v1/explorer/'))api.push(new URL(request.url()));});
  const noOverflow=async()=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Document overflow at '+width);
    assert.equal(await page.locator('.workspace-content').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'Workspace overflow at '+width);
  };
  const start=Date.now();
  await page.goto(origin);
  const card=page.locator('.analytics-card[href="#/price?metric=usd&range=7d"]');
  await card.waitFor();
  await page.locator('.analytics-card[href="#/stats?metric=hashrate&range=7d"]').waitFor();
  assert.match(await card.textContent(),/2.78e-14 USD\/XPI/);
  assert.equal(await page.getByText(/Lotus testnet .* Reference only .* No real-money use/).isVisible(),true);
  assert.equal(api.filter(u=>['/api/v1/explorer/blocks','/api/v1/explorer/price','/api/v1/explorer/stats'].includes(u.pathname)).length,3);
  const cols=await page.locator('.analytics-grid').first().evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').filter(value=>parseFloat(value)>0).length);
  assert.equal(cols,width<=390?1:2,'Price grid columns');
  await noOverflow();
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,320].includes(width)) await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-overview.png'});
  const methodLink=page.getByRole('link',{name:'View method, assumptions and charts'});
  assert.equal(await methodLink.getAttribute('href'),'#/price');
  await card.click();
  assert.equal(new URL(page.url()).hash,'#/price?metric=usd&range=7d');
  await page.locator('.primary-nav a[href="#/price"][aria-current="page"]').waitFor();
  assert.equal(await page.locator('.primary-nav [aria-current="page"]').getAttribute('href'),'#/price');
  await page.locator('.analytics-table-details').waitFor();
  await page.getByRole('slider',{name:'Inspect chart point'}).waitFor();
  const slider=page.getByRole('slider',{name:'Inspect chart point'});
  await slider.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  assert.match(await slider.getAttribute('aria-valuetext'),/Provisional/,'arrow keys step over the empty second bucket');
  assert.ok(await page.locator('.analytics-popup').isVisible());
  assert.ok((await slider.boundingBox()).height>=44);
  await page.getByText(/View exact data table/).click();
  assert.ok(await page.getByRole('table',{name:/USD energy-spend reference/}).isVisible());
  assert.ok(await page.getByRole('cell',{name:priceValue,exact:true}).first().isVisible());
  assert.ok(await page.getByText('No observation returned',{exact:true}).first().isVisible());
  await noOverflow();
  if(process.env.LOTUS_ANALYTICS_SCREENSHOTS && [1440,320].includes(width)) await page.screenshot({path:process.env.LOTUS_ANALYTICS_SCREENSHOTS+'/'+page.context().browser().browserType().name()+'-'+width+'-chart.png'});
  const range=page.getByRole('navigation',{name:'Chart time range'}).getByRole('link',{name:'24 hours'});
  assert.ok((await range.boundingBox()).height>=44);
  if(width<=390)await range.tap();else await range.click();
  await page.getByRole('navigation',{name:'Chart time range'}).locator('[aria-current]').filter({hasText:'24 hours'}).waitFor();
  await page.locator('.analytics-table-details').waitFor();
  assert.equal(new URL(page.url()).hash,'#/price?metric=usd&range=24h');
  assert.equal(api.filter(u=>u.pathname==='/api/v1/explorer/price/history').at(-1).searchParams.get('interval'),'1h');
  assert.equal(api.filter(u=>u.pathname==='/api/v1/explorer/price/history').at(-1).searchParams.has('metric'),false);
  await page.getByRole('link',{name:'Network',exact:true}).click();
  const hashrate=page.locator('.analytics-card[href="#/stats?metric=hashrate&range=7d"]');
  await hashrate.waitFor();
  await hashrate.click();
  await page.locator('.primary-nav a[href="#/network"][aria-current="page"]').waitFor();
  assert.equal(await page.locator('.primary-nav [aria-current="page"]').getAttribute('href'),'#/network');
  await page.locator('.analytics-table-details').waitFor();
  const metric=page.getByLabel('Metric',{exact:true});
  await metric.selectOption('burned');
  await page.getByText(/No available cumulative protocol burns observations/).waitFor();
  await page.getByLabel('From (UTC)',{exact:true}).fill('2026-11-01');
  await page.getByLabel('To (UTC, exclusive)',{exact:true}).fill('2026-11-08');
  await page.getByRole('button',{name:'Apply dates'}).click();
  await page.getByText(/UTC range: 2026-11-01 to 2026-11-08/).waitFor();
  assert.match(new URL(page.url()).hash,/range=custom&from=2026-11-01&to=2026-11-08/);
  await noOverflow();
  if(width===320){
    await page.evaluate(()=>{document.documentElement.style.fontSize='200%'});
    await noOverflow();
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(bad,[]);
  console.log(page.context().browser().browserType().name(),width+'x'+height,slow?'3G':'normal','passed',Date.now()-start+'ms');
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
