import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { ApiError, Client } from '../dist/client.js';
import { analyticsDetail, chartDetail, fitAxis, chartInfo, networkAnalytics, hashrateText, rangeRequest, selectionFor, significant } from '../dist/analytics.js';
import { priceValue, price, stats, envelope, history } from './analytics-fixtures.mjs';

const mount = () => {
  const window = new Window({url:'http://127.0.0.1:9090/#/network'});
  window.document.body.innerHTML='<p class="network-label">TESTNET · LOTUS</p><main></main>';
  globalThis.document=window.document;
  globalThis.location=window.location;
  return window;
};
const wait = async predicate => {
  for (let i=0;i<150;i++) {
    if(predicate()) return;
    await new Promise(r=>setTimeout(r,5));
  }
  assert.ok(predicate(),'Timed out waiting for analytics state');
};
function clientFor(calls, options={}) {
  return new Client('http://127.0.0.1:9090', async (url) => {
    const u=new URL(url);
    const path=u.pathname.replace('/api/v1/explorer','');
    calls.push({path, params:u.searchParams});
    if(options.delay && path===options.delay.path) await options.delay.promise;
    if(path===options.fail) return Response.json({api_version:'1',error:{code:'index_unavailable',meaning:'Synthetic unavailable'},snapshot:null,coverage:null},{status:503});
    if(path==='/price') return Response.json(envelope(price));
    if(path==='/stats') return Response.json(envelope(options.stats ?? stats));
    if(path.endsWith('/history')) {
      const requested=new URL(u);
      if(options.recent){requested.searchParams.set('from','2026-11-21');requested.searchParams.set('to','2026-11-25');}
      const data=history(requested,{
        pageSize:options.pageSize,partialBurn:options.partialBurn,
        datasetRevision:options.changeRevision&&u.searchParams.has('cursor')?'dataset-2':'dataset-1',
      });
      if(options.recent)data.history_coverage={...data.history_coverage,scope:'recent_window',complete:false,reason:'Only a bounded recent canonical block window; not durable date-range history.'};
      return Response.json(envelope(data));
    }
    throw new Error('Unexpected path '+path);
  },{backoffMs:[]});
}

test('route ranges are bounded, UTC-aligned and separate from current window',()=>{
  const now=Date.parse('2026-11-24T12:13:14Z');
  const sel=selectionFor('/price?metric=avu&range=24h&window_blocks=12&snapshot_token=not-forwarded');
  const request=rangeRequest(sel,now);
  assert.equal(sel.metric.id,'avu');assert.equal(sel.window,'12');
  assert.equal(request.to-request.from,24*3600000);
  assert.equal(request.route,'/price/history?interval=1h&page_size=100&from=2026-11-23T13%3A00%3A00Z&to=2026-11-24T13%3A00%3A00Z');
  const daily=rangeRequest(selectionFor('/stats?metric=hashrate&range=90d'),now);
  assert.equal(daily.to-daily.from,90*86400000);
  assert.equal(daily.route,'/stats/history?interval=block&page_size=720&from=2026-08-27&to=2026-11-25');
  assert.equal(rangeRequest(selectionFor('/stats?metric=interval&range=24h'),now).route,'/stats/history?interval=block&page_size=720&from=2026-11-23T13%3A00%3A00Z&to=2026-11-24T13%3A00%3A00Z');
  for(const id of ['blocks','transactions'])assert.match(rangeRequest(selectionFor('/stats?metric='+id+'&range=24h'),now).route,/interval=1h&/);
  assert.equal(rangeRequest(selectionFor('/stats?metric=blocks&range=all'),now).route,'/stats/history?interval=1d&page_size=100');
  const custom=selectionFor('/stats?metric=explicit_burn&range=custom&from=2026-10-01&to=2026-10-04');
  assert.equal(rangeRequest(custom,now).route,'/stats/history?interval=1d&page_size=100&from=2026-10-01&to=2026-10-04');
  assert.match(selectionFor('/stats?range=custom&from=2026-02-30&to=2026-03-01').note,/unsupported/);
  assert.match(selectionFor('/stats?metric=invalid&range=999d&window_blocks=721').note,/unsupported/);
  assert.equal(significant(priceValue),'2.78e-14');
  assert.equal(significant('0'),'0');
  assert.equal(significant('10000000'),'10,000,000');
  assert.equal(hashrateText('94'),'94 H/s');
  assert.equal(hashrateText('72264505492'),'72.26 GH/s');
  assert.equal(hashrateText('15000000000000'),'15 TH/s');
  assert.equal(hashrateText('1500'),'1.5 kH/s');
  assert.equal(hashrateText('5011000000',3),'5.011 GH/s','an axis keeps one prefix');
  assert.equal(hashrateText('0',3),'0 GH/s');
});

test('dashboard links price and metrics without making claims for missing accounting',async()=>{
  const win=mount();const calls=[];const controller=new AbortController();
  try {
    const view=networkAnalytics(clientFor(calls),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);
    assert.match(main.querySelector('.analytics-warning').textContent,/Not a market price/);
    assert.doesNotMatch(main.textContent,/Reference only/i,'the panel title already says reference');
    assert.match(main.textContent,/Loading/);
    view.start();
    await wait(()=>main.querySelector('a[href="#/price?metric=usd&range=7d"]'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,1);
    assert.match(main.querySelector('a[href="#/price?metric=usd&range=7d"]').textContent,/2.78e-14 USD\/XPI/);
    assert.match(main.textContent,/That price is out of date/);
    assert.match(main.textContent,/Power use is assumed, not measured/);
    assert.match(main.textContent,/Counts 1\/2 of the block payout/);
    assert.match(main.querySelector('a[href="#/stats?metric=supply&range=7d"]').textContent,/Unavailable/);
    assert.match(main.querySelector('a[href="#/stats?metric=miner&range=7d"]').textContent,/Unavailable/);
    // Hashrate, difficulty, block interval, height and latest block are the overview's tiles, not cards here.
    for (const metric of ['hashrate','difficulty','interval','height']) assert.equal(main.querySelector('a[href="#/stats?metric='+metric+'&range=7d"]'),null);
    const titles=[...main.querySelectorAll('.analytics-card-title')].map(t=>t.textContent);
    for (const title of ['Indexed height','Latest block','Estimated hashrate','Difficulty','Average block interval']) assert.ok(!titles.includes(title),title);
    assert.match(main.querySelector('a[href="#/stats?metric=transactions&range=7d"]').textContent,/Transactions7/);
    assert.match(main.querySelector('a[href="#/stats?metric=explicit_burn&range=7d"]').textContent,/1.235 XPI.*all blocks/);
    // Supply stands for these two, which are the same figure before burns; their charts are in the statistics menu.
    for (const metric of ['issuance','gross_payout']) assert.equal(main.querySelector('a[href="#/stats?metric='+metric+'&range=7d"]'),null);
    assert.deepEqual(calls.map(c=>c.path).sort(),['/price','/stats']);
  } finally {controller.abort();await win.happyDOM.close();}
});

test('range chart pages one snapshot, preserves exact values and gaps with keyboard/touch selection',async()=>{
  const win=mount();const calls=[];const controller=new AbortController();
  try {
    const view=analyticsDetail('/price?metric=usd&range=7d&window_blocks=12',clientFor(calls,{pageSize:3}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-chart'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,1);
    const currentRequest=calls.find(c=>c.path==='/price');
    assert.equal(currentRequest.params.get('window_blocks'),'12');
    const histories=calls.filter(c=>c.path==='/price/history');
    assert.equal(histories.length,2);
    assert.equal(histories[0].params.has('metric'),false);
    assert.equal(histories[0].params.has('range'),false);
    assert.equal(histories[0].params.has('window_blocks'),false);
    assert.equal(histories[1].params.get('snapshot_token'),'fixture-token');
    assert.equal(histories[1].params.get('cursor'),'3');
    assert.equal(main.querySelector('table'),null,'the values are on the chart\'s own page');
    assert.equal(main.querySelector('h3 .analytics-chart-link').getAttribute('href'),'/charts/usd?range=7d&window_blocks=12');
    assert.ok(main.querySelector('svg[role=img]'));
    const path=main.querySelector('.analytics-series-line').getAttribute('d');
    assert.equal((path.match(/M /g)||[]).length,1,'one line across the missing and null buckets');
    assert.equal((path.match(/ L /g)||[]).length,4,'five known points, four segments');
    assert.equal(main.querySelectorAll('.analytics-dot, .analytics-provisional-dot').length,5,'no dots for empty buckets');
    assert.equal(main.querySelector('.analytics-slider, .analytics-selected'),null,'no slider or readout row');
    assert.equal(main.textContent.includes('History coverage and source revisions'),false);
    // Keyboard: the plot is the slider; arrows step over empty buckets.
    const plot=main.querySelector('.analytics-plot-area');
    const popup=plot.querySelector('.analytics-popup');
    assert.equal(plot.getAttribute('role'),'slider');
    assert.equal(plot.getAttribute('aria-label'),'Inspect chart point');
    assert.equal(popup.hidden,true,'no popup until hovered or focused');
    plot.dispatchEvent(new win.FocusEvent('focus'));
    assert.equal(popup.hidden,false);
    assert.equal(plot.getAttribute('aria-valuenow'),'6');
    const key=k=>plot.dispatchEvent(new win.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
    key('Home');
    assert.equal(plot.getAttribute('aria-valuenow'),'0');
    key('ArrowRight');
    assert.equal(plot.getAttribute('aria-valuenow'),'2','skips the missing second bucket');
    assert.match(plot.getAttribute('aria-valuetext'),/Provisional/);
    key('ArrowRight');
    assert.equal(plot.getAttribute('aria-valuenow'),'4','skips the null fourth bucket');
    assert.match(popup.textContent,/^\d{4}-\d{2}-\d{2} · /);
    plot.dispatchEvent(new win.FocusEvent('blur'));
    assert.equal(popup.hidden,true);
    assert.equal(main.querySelector('.analytics-ranges [aria-current]').textContent,'7 days');
    assert.match(main.querySelector('.analytics-ranges a').hash,/range=24h/);
    assert.equal(main.querySelector('a[href="/api/v1/explorer/oracle/methodology"]').textContent,'Method (API)');
  } finally {controller.abort();await win.happyDOM.close();}
});

test('current unavailable does not hide valid history, stale pages never render a partial chart',async()=>{
  const win=mount();const controller=new AbortController();
  try {
    const main=win.document.querySelector('main');
    const calls=[];
    const first=analyticsDetail('/stats?metric=explicit_burn&range=7d',clientFor(calls,{fail:'/stats'}),controller.signal);
    main.append(...first.elements);first.start();
    await wait(()=>main.querySelector('.analytics-chart'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,0);
    assert.match(main.textContent,/Temporarily unavailable/);
    assert.ok(main.querySelector('.analytics-panel button'));
    assert.ok(main.querySelector('.analytics-series-line'));
    main.replaceChildren();
    const second=analyticsDetail('/price?range=7d',clientFor([],{pageSize:3,changeRevision:true}),controller.signal);
    main.append(...second.elements);second.start();
    await wait(()=>main.textContent.includes('The indexed snapshot or data revision changed'));
    assert.equal(main.querySelector('.analytics-chart'),null);
    assert.match(main.textContent,/2.78e-14/);
  } finally {controller.abort();await win.happyDOM.close();}
});

test('a new block between the pages of a history does not stop the chart',async()=>{
  const win=mount();const controller=new AbortController();
  try {
    const client=clientFor([],{pageSize:3}),request=client.request.bind(client);
    let interrupted=0;
    client.request=async(route,...rest)=>{
      if(route.includes('cursor=')&&!interrupted++)throw new ApiError(409,'stale_snapshot','The chain moved on');
      return request(route,...rest);
    };
    const main=win.document.querySelector('main');
    const view=analyticsDetail('/price?range=7d',client,controller.signal);
    main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-chart'));
    assert.ok(interrupted>1);
    assert.doesNotMatch(main.textContent,/revision changed/);
  } finally {controller.abort();await win.happyDOM.close();}
});

test('all available shows explicit bounded history with at most four pages',async()=>{
  const win=mount();const controller=new AbortController();const calls=[];
  try {
    const view=chartDetail('/charts/burned?range=all',clientFor(calls),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-table'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,0);
    assert.equal(calls.filter(c=>c.path==='/stats/history').length,4);
    assert.equal(main.querySelectorAll('table tbody tr:not(.analytics-basis)').length,366);
    assert.match(main.textContent,/No available protocol burns, total observations/);
    assert.equal(main.querySelector('svg'),null);
  } finally {controller.abort();await win.happyDOM.close();}
});

test('aborted navigation ignores late results',async()=>{
  const win=mount();const controller=new AbortController();
  let release;
  try {
    const delay={path:'/price',promise:new Promise(r=>{release=r;})};
    const view=analyticsDetail('/price',clientFor([],{delay}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    controller.abort();release();
    await new Promise(r=>setTimeout(r,25));
    assert.equal(main.querySelector('.analytics-hero-value'),null);
  } finally {controller.abort();await win.happyDOM.close();}
});

test('supply and reward cards name their block, tell the two burns apart and say what the supply counts',async()=>{
  const win=mount();const controller=new AbortController();
  try {
    const known={...stats,
      supply:{through_height:'999',circulating_atoms:'1186469496804567',cumulative_burned_atoms:'41873',gross_issuance_atoms:'1186469496846440',annualized_inflation_pct:null},
      rewards:{height:'999',total_subsidy_atoms:'10702713423447',miner_atoms:'8027035067586',staker_atoms:'0',treasury_atoms:'2675678355861',net_issuance_atoms:'10702713423447',burned_fees_atoms:'0',coinbase_payout_atoms:'10702713423447'}};
    const main=win.document.querySelector('main');
    const view=networkAnalytics(clientFor([],{stats:known}),controller.signal);
    main.append(...view.elements);view.start();
    const card=id=>main.querySelector('a[href="#/stats?metric='+id+'&range=7d"]');
    await wait(()=>card('supply'));
    const shown=id=>[...card(id).children].map(e=>e.textContent);
    assert.deepEqual(shown('supply'),['Supply','1.186B XPI','through block 999']);
    assert.equal(card('supply').querySelector('strong').title,'1186469496.804567');
    assert.deepEqual(shown('burned'),['Burned in total','0.04187 XPI','through block 999']);
    assert.deepEqual(shown('period-burns'),['Burned','0 XPI','block 999']);
    assert.match(main.textContent,/Supply includes block rewards that cannot be spent yet/);
    assert.deepEqual(shown('net-issuance').slice(1),['10.7M XPI','block 999']);
    assert.deepEqual(shown('miner').slice(0,2),['To the miner','8.027M XPI']);
    assert.deepEqual(shown('treasury').slice(0,2),['To the treasury','2.676M XPI']);
    assert.doesNotMatch(main.textContent,/Foundation/);
    main.replaceChildren();
    const detail=analyticsDetail('/stats?metric=supply&range=7d',clientFor([],{stats:known}),controller.signal);
    main.append(...detail.elements);detail.start();
    await wait(()=>main.querySelector('.analytics-hero-context'));
    assert.equal(main.querySelector('.analytics-hero-context').textContent,'Through block 999. Includes block rewards that cannot be spent yet.');
  } finally {controller.abort();await win.happyDOM.close();}
});

test('partial genesis-known counts cannot establish cumulative native payout or explicit burns',async()=>{
  const win=mount();const controller=new AbortController();
  try {
    const partial=structuredClone(stats);
    partial.accounting.totals.burn_known_blocks='1000';
    const view=networkAnalytics(clientFor([],{stats:partial}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('a[href="#/stats?metric=supply&range=7d"]'));
    assert.equal(main.querySelector('a[href="#/stats?metric=explicit_burn&range=7d"]'),null,'the overview leaves out what the node does not report');
    for (const [metric,shown] of [['explicit_burn',/^Unavailable$/],['gross_payout',/^6,000 XPI$/]]) {
      main.replaceChildren();
      const detail=analyticsDetail('/stats?metric='+metric+'&range=7d',clientFor([],{stats:partial}),controller.signal);
      main.append(...detail.elements);detail.start();
      await wait(()=>main.querySelector('.analytics-hero-value'));
      assert.match(main.querySelector('.analytics-hero-value').textContent,shown);
    }
  } finally {controller.abort();await win.happyDOM.close();}
});

test('unqualified bucket metric coverage cannot turn a partial native burn into a period total',async()=>{
  const win=mount();const controller=new AbortController();
  try {
    const view=chartDetail('/charts/explicit_burn?range=7d',clientFor([],{partialBurn:true}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-table'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,0);
    const rows=[...main.querySelectorAll('table tbody tr')].reverse(); // newest first
    const first=rows[0];
    assert.equal(first.cells[1].textContent,'Unavailable');
    assert.match(first.textContent,/Metric unavailable/);
    assert.equal(rows[2].cells[1].textContent,'1.235 XPI 1.234567 XPI');
  } finally {controller.abort();await win.happyDOM.close();}
});

test('All available renders valid offline recent-window history without claiming complete coverage',async()=>{
  const win=mount();const calls=[];const controller=new AbortController();
  try{
    const view=chartDetail('/charts/usd?range=all',clientFor(calls,{recent:true}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-table'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,1);
    assert.equal(main.textContent.includes('History coverage and source revisions'),false,'no coverage panel');
    assert.ok([...main.querySelectorAll('table tbody tr')].every(r=>!/Reported/.test(r.textContent)),'recent-window rows never read as reported');
    assert.equal(main.querySelectorAll('table tbody tr:not(.analytics-basis)').length,4);
    assert.equal(calls.find(c=>c.path==='/price/history').params.has('from'),false);
  }finally{controller.abort();await win.happyDOM.close();}
});

test('All available accepts bounded adaptive pages with long provenance',async()=>{
  const win=mount();const calls=[];const controller=new AbortController();
  try{
    const view=chartDetail('/charts/usd?range=all',clientFor(calls,{pageSize:50}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-table'));
    assert.equal(main.querySelectorAll('.analytics-warning').length,1);
    assert.equal(main.querySelectorAll('table tbody tr:not(.analytics-basis)').length,366);
    assert.equal(calls.filter(c=>c.path==='/price/history').length,8);
  }finally{controller.abort();await win.happyDOM.close();}
});

test('navigate redraws the chart in place and refuses another area',async()=>{
  const win=mount();const calls=[];const controller=new AbortController();
  try{
    const view=analyticsDetail('/price?metric=usd&range=7d',clientFor(calls),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-chart'));
    const [, , history]=view.elements;
    assert.equal(view.navigate('/price?metric=avu&range=30d'),true);
    assert.ok(main.querySelector('.analytics-chart'),'previous chart stays while loading');
    await wait(()=>main.querySelector('.analytics-plot-area')?.getAttribute('aria-valuemax')==='29');
    assert.equal(view.elements[2],history);
    assert.equal(history.querySelector('h3').textContent,'Energy-spend reference history');
    assert.equal(history.querySelector('h3 a').getAttribute('href'),'/charts/avu?range=30d','the link keeps the metric and range on show');
    assert.equal(main.querySelector('.analytics-ranges [aria-current]').textContent,'30 days');
    assert.match(history.querySelector('.analytics-observed').textContent,/^UTC range: \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2} \(end exclusive\) · Through block 1000\.$/);
    const [from,to]=[...main.querySelectorAll('.analytics-dates-inline input')].map(input=>input.value);
    assert.match(history.querySelector('.analytics-observed').textContent,new RegExp(from+' to '+to));
    assert.equal(calls.filter(c=>c.path==='/price').length,2,'metric change reloads the current figure');
    assert.equal(view.navigate('/stats?metric=hashrate'),false);
  }finally{controller.abort();await win.happyDOM.close();}
});

test('statistics page has no intro line, and the hashrate chart reads in the headline unit',async()=>{
  const win=mount();const controller=new AbortController();
  try{
    const view=analyticsDetail('/stats?metric=hashrate&range=7d',clientFor([]),controller.signal);
    assert.deepEqual(view.elements.map(e=>e.className),['analytics-panel','analytics-panel','analytics-footer']);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('.analytics-chart'));
    assert.doesNotMatch(main.textContent,/Current Lotus canonical observations|not measured miner telemetry|Gaps are missing values|Not established by this source/);
    const plot=main.querySelector('.analytics-plot-area');plot.dispatchEvent(new win.FocusEvent('focus'));
    assert.doesNotMatch(plot.querySelector('.analytics-popup').textContent,/Coverage not established/);
    assert.equal(main.querySelector('.analytics-info-tip'),null,'no notes button by the range line');
    assert.deepEqual([...main.querySelectorAll('.analytics-axis span')].map(s=>s.textContent),['94 H/s','47 H/s','0 H/s']);
    assert.equal(main.querySelector('.analytics-hero-value').textContent,'94 H/s');
  }finally{controller.abort();await win.happyDOM.close();}
});

test('a chart page lists every value newest first, readable and exact, and names the way back',async()=>{
  const win=mount();const calls=[];const controller=new AbortController();
  try{
    const route='/charts/usd?range=7d&window_blocks=12';
    assert.deepEqual(chartInfo(route),{title:'USD energy-spend reference',back:'/economics?metric=usd&range=7d&window_blocks=12',backLabel:'Economics'});
    const view=chartDetail(route,clientFor(calls,{pageSize:3}),controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);view.start();
    await wait(()=>main.querySelector('table'));
    assert.equal(main.querySelector('details'),null,'nothing folded');
    assert.match(main.querySelector('.analytics-warning').textContent,/No real-money use/);
    assert.deepEqual(calls.map(c=>c.path),['/price/history','/price/history']);
    const rows=[...main.querySelectorAll('table tbody tr:not(.analytics-basis)')];
    assert.equal(rows.length,7);
    assert.match(rows[6].nextElementSibling.textContent,/^Electricity: 0\.0952 USD\/kWh/);
    const days=rows.map(r=>r.cells[0].textContent);
    assert.deepEqual(days,[...days].sort().reverse());
    assert.equal(rows[6].cells[1].textContent,'2.78e-14 USD/XPI '+priceValue+' USD/XPI');
    assert.match(rows[5].textContent,/Unavailable.*No observation returned/);
    assert.match(rows[4].textContent,/Provisional/);
    assert.match(rows[3].textContent,/Metric unavailable/);
    assert.equal(main.querySelector('select'),null);
    assert.equal(main.querySelector('.analytics-ranges a').getAttribute('href'),'#/charts/usd?range=24h&window_blocks=12');
    assert.equal(view.navigate('/charts/usd?range=30d'),true);
    await wait(()=>main.querySelectorAll('table tbody tr:not(.analytics-basis)').length===30);
    assert.equal(view.navigate('/charts/avu?range=30d'),false);
  }finally{controller.abort();await win.happyDOM.close();}
});

test('chart pages carry custom dates back and refuse unknown charts',()=>{
  assert.deepEqual(chartInfo('/charts/interval?range=custom&from=2026-12-01&to=2026-12-05'),
    {title:'Average block interval',back:'/stats?metric=interval&range=custom&from=2026-12-01&to=2026-12-05',backLabel:'Network statistics'});
  assert.deepEqual(chartInfo('/charts/block-time?blocks=300'),{title:'Block time',back:'/',backLabel:'Network overview'});
  for(const route of ['/charts/nope','/charts/','/charts/constructor','/stats?metric=interval']) assert.equal(chartInfo(route),null,route);
});

// A chart page over the given per-block rows of one day.
async function blockPage(metric,rows,check,coverage={}){
  const win=mount();const controller=new AbortController();
  try{
    const from=Date.parse('2026-12-28T00:00:00Z');
    const client=new Client('http://127.0.0.1:9090',async()=>Response.json(envelope({items:rows,next_cursor:null,exhausted:true,dataset_revision:'d',history_revision:'h',
      history_coverage:{scope:'canonical_timestamp_buckets',from:'2026-12-28T00:00:00Z',to:'2026-12-29T00:00:00Z',complete:true,timestamp_from:String(from/1000),...coverage}})),{backoffMs:[]});
    const view=chartDetail('/charts/'+metric+'?range=custom&from=2026-12-28&to=2026-12-29',client,controller.signal);
    const main=win.document.querySelector('main');main.append(...view.elements);await view.start();
    await check(main,win);
  }finally{controller.abort();await win.happyDOM.close();}
}
const blockRow=(height,seconds,more={})=>({time:String(Date.parse('2026-12-28T00:00:00Z')/1000+seconds),from_height:String(height),through_height:String(height),block_count:'1',
  avg_difficulty:'1',hashrate_hs:'1000',avg_block_interval_secs:'60',...more});

test('a chart names the block its values end at, not a newer one the history has yet to reach',async()=>{
  await blockPage('hashrate',[blockRow(1,60),blockRow(2,180)],main=>assert.match(main.querySelector('.analytics-observed').textContent,/Through block 998\.$/),{through_height:'998'});
});

test('a per-block chart draws each block at its own time, in time order',async()=>{
  // Two blocks 37 seconds apart, one alone, and a timestamp that goes backwards.
  const rows=[blockRow(1,21600,{avg_block_interval_secs:null,hashrate_hs:null}),blockRow(2,21637,{avg_block_interval_secs:'37'}),blockRow(3,64800,{avg_block_interval_secs:'43163'}),blockRow(4,64700,{avg_block_interval_secs:'-100'})];
  await blockPage('interval',rows,main=>{
    const xs=[...main.querySelectorAll('.analytics-dot')].map(d=>Number(d.getAttribute('d').split(' ')[1]));
    const at=s=>6+s/86400*588;
    assert.equal(xs.length,3);
    [21637,64700,64800].forEach((s,i)=>assert.ok(Math.abs(xs[i]-at(s))<1e-6,xs[i]+' is not at '+s+' s'));
    assert.deepEqual([...main.querySelectorAll('.analytics-axis-dates span')].map(s=>s.textContent),['00:00','12:00','00:00']);
    assert.deepEqual([...main.querySelectorAll('tbody tr')].map(r=>[...r.children].map(c=>c.textContent)),[
      ['3','11h 59m 43163 s','2026-12-28 18:00:00'],['4','-1m 40s -100 s','2026-12-28 17:58:20'],['2','37s 37 s','2026-12-28 06:00:37'],['1','Unavailable','2026-12-28 06:00:00']]);
    assert.match(main.querySelector('.analytics-meta-row').textContent,/Each point is one block, at that block’s time\. The interval is the time since the block before it\./);
    assert.match(main.querySelector('.analytics-popup').textContent,/^Block 3 · 2026-12-28 18:00 UTC · 11h 59m$/);
  });
});

test('fitted axis limits are round, just outside the data and never negative',()=>{
  assert.deepEqual(fitAxis(10.62e6,11.74e6),[10e6,12e6]);
  assert.deepEqual(fitAxis(10.62e6,40e6),[10e6,50e6]);
  assert.deepEqual(fitAxis(10e6,12e6),[9.5e6,12.5e6]);
  assert.deepEqual(fitAxis(0.1,0.3),[0.05,0.35]);
  assert.deepEqual(fitAxis(0,0),[0,2]);
  for(const [low,high] of [[1,1],[7,7.000001],[10.62e6,10.63e6],[3,9e12]]){
    const [from,to]=fitAxis(low,high);
    assert.ok(from>=0&&from<low&&to>high,[low,high,from,to].join(' '));
  }
});

test('a per-block chart of many blocks says how many each point covers',async()=>{
  const rows=[blockRow(1,60),blockRow(6,900,{from_height:'2',block_count:'5'}),blockRow(11,1800,{from_height:'7',block_count:'5'})];
  for(const [metric,text] of [['hashrate','Hashrate is the work of the day of blocks up to that time, divided by the time they took.'],['difficulty','The difficulty is their average.'],['interval','The interval is their average.']]){
    await blockPage(metric,rows,main=>{
      assert.ok(main.querySelector('.analytics-meta-row').textContent.endsWith('Each point covers 5 blocks in a row, at the time of the last one. '+text));
      assert.deepEqual([...main.querySelectorAll('tbody th')].map(t=>t.textContent),['7 to 11','2 to 6','1']);
      assert.equal(main.querySelector('tbody a').getAttribute('href'),'/block/11');
    });
  }
  // Issuance is each block's own amount, with who was paid in the readout.
  const paid=(height,seconds,atoms,more={})=>blockRow(height,seconds,{avg_issuance_atoms:atoms,avg_miner_atoms:'8027035067586',avg_treasury_atoms:'2675678355861',...more});
  await blockPage('block-issuance',[paid(1,60,'10702713423447'),paid(2,900,'10802713423447',{avg_miner_atoms:null})],main=>{
    assert.ok(main.querySelector('.analytics-meta-row').textContent.endsWith('Each point is one block, at that block’s time.'));
    assert.deepEqual([...main.querySelectorAll('tbody .analytics-exact')].map(e=>e.textContent),['10802713.423447 XPI','10702713.423447 XPI']);
    const area=main.querySelector('.analytics-plot-area'),popup=main.querySelector('.analytics-popup');
    assert.match(popup.textContent,/^Block 2 · 2026-12-28 00:15 UTC · [0-9.,]+ XPI$/);
    area.dispatchEvent(new main.ownerDocument.defaultView.KeyboardEvent('keydown',{key:'ArrowLeft'}));
    assert.match(popup.textContent,/^Block 1 · .* XPI · miner 8\.027M XPI, treasury 2\.676M XPI$/);
    assert.match(area.getAttribute('aria-valuetext'),/ · miner 8\.027M XPI, treasury 2\.676M XPI · /);
  });
  await blockPage('block-issuance',[paid(1,60,'5'),paid(6,900,'7',{from_height:'2',block_count:'5'})],main=>
    assert.ok(main.querySelector('.analytics-meta-row').textContent.endsWith('Each point covers 5 blocks in a row, at the time of the last one. The amount is their average.')));
  // So are the miner's and the treasury's shares of it: what each block paid, not a day's sum.
  for(const [metric,name,exact,sum] of [['miner','Miner reward per block','8027035.067586 XPI','miner_atoms'],['treasury','Treasury share per block','2675678.355861 XPI','treasury_atoms']]){
    await blockPage(metric,[paid(1,60,'10702713423447',{[sum]:'9'}),paid(2,900,'10702713423447',{[sum]:'9'})],main=>{
      assert.ok(main.querySelector('caption').textContent.startsWith(name));
      assert.ok(main.querySelector('.analytics-meta-row').textContent.endsWith('Each point is one block, at that block’s time.'));
      assert.deepEqual([...main.querySelectorAll('tbody .analytics-exact')].map(e=>e.textContent),[exact,exact]);
      assert.notEqual([...main.querySelectorAll('.analytics-axis span')].at(-1).textContent,'0');
    });
  }
  // The axis goes around the data, with its exact limits; the other charts start at zero.
  const axis=main=>[...main.querySelectorAll('.analytics-axis span')].map(s=>s.textContent);
  const two=[paid(1,60,'11740000000000'),paid(2,900,'10624108206043')];
  await blockPage('block-issuance',[blockRow(0,1),...two],main=>assert.deepEqual(axis(main),['12,000,000','11,000,000','10,000,000']));
  await blockPage('difficulty',two,main=>assert.equal(axis(main).at(-1),'0'));
  // One block sits inside a band around it, not on its edge.
  await blockPage('block-issuance',[paid(2,900,'10624108206043')],main=>{
    assert.deepEqual(axis(main),['10,800,000','10,600,000','10,400,000']);
    assert.equal(main.querySelectorAll('.analytics-dot').length,1);
  });
  // A server that does not report it yet.
  await blockPage('block-issuance',[blockRow(1,60)],main=>assert.match(main.textContent,/No available issuance per block observations/));
  await blockPage('hashrate',[blockRow(1,60,{hashrate_hs:null}),blockRow(2,900)],main=>assert.match(main.querySelector('.analytics-meta-row').textContent,/ Blocks without a full day before them have no estimate\.$/));
  await blockPage('hashrate',[],main=>assert.match(main.textContent,/No available estimated hashrate observations/));
  await blockPage('hashrate',[blockRow(1,86400)],main=>assert.match(main.textContent,/Unable to load/));
});
