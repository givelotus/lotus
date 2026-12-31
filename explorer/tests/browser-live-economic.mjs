// Read-only live acceptance against the staged candidate or exact-digest prod.
// Run in a pinned Playwright environment; a loopback Host-header adapter is
// used only for the CI port-forward, never for an arbitrary remote host.
// When the Explorer serves several networks, name the one with a price and
// history by its path: LOTUS_EXPLORER_URL=https://explorer.lotus.net/testnet.
import assert from 'node:assert/strict';
import http from 'node:http';
import {pathToFileURL} from 'node:url';
const origin=new URL(process.env.LOTUS_EXPLORER_URL??'https://explorer.lotus.net');
const network=origin.pathname==='/'?'':origin.pathname;
if (origin.username||origin.password||!/^(|\/[a-z][a-z0-9]{0,15})$/.test(network)||origin.search||origin.hash||
  !((origin.protocol==='https:'&&origin.hostname==='explorer.lotus.net')||
    (origin.protocol==='http:'&&origin.hostname==='127.0.0.1'))) throw new Error('Use the approved public Explorer or a local candidate port-forward');
const entry=process.env.PLAYWRIGHT_ENTRY;
const {chromium,webkit}=await import(entry?pathToFileURL(entry).href:new URL('../../wallets/vase-web/node_modules/playwright/index.mjs',import.meta.url));
let proxy,base=origin.origin;
if(origin.hostname==='127.0.0.1'){
  proxy=http.createServer(async(req,res)=>{
    if(req.method!=='GET'||!req.url.startsWith('/')||req.url.startsWith('//')){res.writeHead(405).end();return;}
    try {
      const url=new URL(req.url,origin);
      if(url.origin!==origin.origin){res.writeHead(400).end();return;}
      // Node fetch normalizes Host; the native public-testnet server
      // strictly requires the canonical Host even on a port-forward.
      const upstream=await new Promise((resolve,reject)=>{
        const outgoing=http.request({hostname:origin.hostname,port:origin.port||80,
          path:url.pathname+url.search,method:'GET',headers:{Host:'explorer.lotus.net'},timeout:20000},incoming=>{
          const parts=[];let size=0;
          incoming.on('data',chunk=>{
            size+=chunk.length;
            if(size>2_097_152){outgoing.destroy(new Error('Response exceeds live smoke bound'));return;}
            parts.push(chunk);
          });
          incoming.on('error',reject);
          incoming.on('end',()=>resolve({status:incoming.statusCode,headers:incoming.headers,body:Buffer.concat(parts)}));
        });
        outgoing.on('timeout',()=>outgoing.destroy(new Error('Candidate request timeout')));
        outgoing.on('error',reject);
        res.on('close',()=>outgoing.destroy());
        outgoing.end();
      });
      const headers={};
      for(const key of ['content-type','cache-control','content-security-policy','x-content-type-options'])if(upstream.headers[key])headers[key]=upstream.headers[key];
      res.writeHead(upstream.status,headers).end(upstream.body);
    }catch{res.writeHead(502).end();}
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+proxy.address().port;
}
// Cloudflare adds its analytics script to the pages of lotus.net's hosts, and the
// Explorer's policy blocks it. The owner decided on 2026-12-31 to keep both, so
// this one refusal, as Chromium and as WebKit word it, is no error.
const cloudflareScriptBlocked=/^(Loading the script 'https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/[^']+' violates the following Content Security Policy directive: "script-src |Refused to load https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/\S+ because it does not appear in the script-src directive of the Content Security Policy\.$)/;
// It also has the browser preload the page behind a link, and refuses that with a
// 503 (the owner keeps this too). A click asks again and gets the page. So only a
// refused preload of a page of ours is no failure.
const preloadRefused=async response=>{
  const sent=await response.request().allHeaders();
  return response.status()===503&&'cf-speculation-refused' in response.headers()&&
    sent['sec-purpose']==='prefetch'&&sent['sec-fetch-dest']==='document'&&new URL(response.url()).origin===new URL(base).origin;
};
const viewports=[[1440,900],[768,900],[390,844],[320,568]];
try{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const context=await browser.newContext();
      const page=await context.newPage();
      const errors=[],failed=[],requests=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error'&&!cloudflareScriptBlocked.test(message.text()))errors.push(message.text()+' '+message.location().url);});
      page.on('response',response=>{
        if(response.status()>=400)failed.push(response);
        if(response.url().includes('/api/v1/explorer/'))requests.push(response.url());
      });
      page.setDefaultTimeout(40000);
      await page.setViewportSize({width:1440,height:900});
      // Every network counts its node's mempool; a dash means the read failed.
      for(const at of new Set(['/',network||'/'])){
        await page.goto(base+at);
        await page.locator('.stat-tile a[href$="/live"]',{hasText:/^\s*[0-9][0-9,]* txs?\b/}).waitFor();
      }
      const card=page.locator('.analytics-card[href="#/price?metric=usd&range=7d"]');
      await card.waitFor();
      // Hashrate is an at-a-glance tile linking to its chart.
      const hashrate=page.locator('.stat-tile a[href$="/stats?metric=hashrate&range=7d"]');
      await hashrate.waitFor();
      const exact=await card.locator('.analytics-card-value').getAttribute('title');
      assert.match(exact??'',/^(0|[1-9][0-9]*)(\.[0-9]+)?$/,'Price card must retain the exact decimal');
      assert.ok(Number(exact)>0,'Price card must show a positive qualified reference');
      assert.match(await card.locator('.analytics-card-value').textContent(),/USD\/(t|r)?XPI/);
      assert.doesNotMatch(await card.textContent(),/Unknown|Unavailable/i);
      await page.getByText(/Lotus testnet.*No real-money use/).waitFor();
      async function checkWidths(label){
        for(const [width,height] of viewports){
          await page.setViewportSize({width,height});
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,label+' document overflow '+width);
          assert.equal(await page.locator('.explorer-main').evaluate(el=>el.scrollWidth<=el.clientWidth),true,label+' workspace overflow '+width);
        }
      }
      await checkWidths('overview');
      // Navigate via the actual shareable card link, then inspect the chart's
      // exact text alternative. A missing-history panel is not a pass.
      await page.setViewportSize({width:1440,height:900});
      await card.click();
      await page.waitForURL(/\/economics\?metric=usd&range=7d$/);
      // The overview has per-block charts too; wait for the history chart itself.
      const historyChart=page.locator('section[aria-label$=" history"] .analytics-chart');
      await historyChart.waitFor();
      // The plot is the slider: focus and End select the latest point and show its popup.
      const slider=page.getByRole('slider',{name:'Inspect chart point'});
      await slider.waitFor();
      await slider.focus();
      await page.keyboard.press('End');
      await page.locator('.analytics-popup').first().waitFor();
      await checkWidths('price chart');
      await page.setViewportSize({width:1440,height:900});
      await page.locator('.analytics-chart-link').click();
      await page.waitForURL(/\/charts\/usd\?range=7d$/);
      await page.getByRole('table',{name:/USD energy-spend reference/}).waitFor();
      await checkWidths('price chart page');
      await page.setViewportSize({width:1440,height:900});
      await page.getByRole('link',{name:'Network',exact:true}).click();
      await hashrate.waitFor();
      await hashrate.click();
      await page.waitForURL(/\/stats\?metric=hashrate&range=7d$/);
      await historyChart.waitFor();
      await page.getByRole('slider',{name:'Inspect chart point'}).waitFor();
      await checkWidths('network chart');
      await page.setViewportSize({width:1440,height:900});
      await page.locator('.analytics-chart-link').click();
      await page.waitForURL(/\/charts\/hashrate\?range=7d$/);
      await page.getByRole('table').waitFor();
      await checkWidths('network chart page');
      // Genesis: its outputs are not reward, and its coinbase data is readable.
      await page.goto(base+network+'/block/0');
      await page.locator('dt',{hasText:'Genesis outputs'}).waitFor();
      assert.equal(await page.locator('dt',{hasText:'Block reward'}).count(),0);
      await page.getByRole('link',{name:'Genesis transaction'}).click();
      await page.waitForURL(/\/tx\/[0-9a-f]{64}$/);
      await page.locator('[data-testid="tx-hero"] .fact',{hasText:'Fee'}).getByText('Coinbase').waitFor();
      const coinbaseHex=page.locator('[data-testid="tx-inputs"] .fact',{hasText:'Data'}).locator('code');
      await coinbaseHex.waitFor();
      assert.match(await coinbaseHex.textContent(),/^[0-9a-f]+$/);
      await checkWidths('genesis coinbase');
      await page.setViewportSize({width:1440,height:900});
      assert.ok(requests.some(url=>url.includes('/price/history?')));
      assert.ok(requests.some(url=>url.includes('/stats/history?')));
      const bad=[];
      for(const response of failed){
        if(!await preloadRefused(response)){bad.push(response.status()+' '+response.url());continue;}
        // WebKit reports each refused preload in the console as well, once.
        const at=errors.indexOf('Failed to load resource: the server responded with a status of 503 () '+response.url());
        if(at>=0)errors.splice(at,1);
      }
      assert.deepEqual(errors,[]);
      assert.deepEqual(bad,[]);
      console.log(engine.name(),origin.origin,'overview, both history charts and the genesis pages pass at all four viewports');
      await context.close();
    }finally{await browser.close();}
  }
}finally{if(proxy)await new Promise(resolve=>proxy.close(resolve));}
