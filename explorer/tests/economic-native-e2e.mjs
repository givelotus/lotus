// Opt-in end-to-end gate started by the Go PostgreSQL/native fixture. The
// browser's production Client validates the real HTTP wire response, not a
// synthetic JS object. The only network access is to the supplied loopback.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import http from 'node:http';
import {Readable} from 'node:stream';
import {ApiError,Client,sameSnapshot} from '../dist/client.js';

const [base,kind,revision,expectedBuckets,staleFile,phase='baseline',nativeWork,nativePayout] = process.argv.slice(2);
assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(['regtest','captured-testnet'].includes(kind));
const testnet=kind==='captured-testnet';
if(!testnet){
  assert.match(nativeWork,/^[0-9]+$/);
  assert.match(nativePayout,/^[0-9]+$/);
}
const fetcher=(url,init)=>{
  assert.equal(new URL(url).origin,base);
  const headers=new Headers(init?.headers);
  if(testnet)headers.set('Host','explorer.lotus.net');
  // Node fetch normalizes Host; the local canonical-host fixture needs an
  // explicit Host header without DNS or any public network request.
  if(!testnet)return fetch(url,{...init,headers});
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{method:init?.method??'GET',headers:Object.fromEntries(headers),signal:init?.signal},res=>
      resolve(new Response(Readable.toWeb(res),{status:res.statusCode,headers:res.headers})));
    req.on('error',reject);req.end();
  });
};
const client=new Client(base,fetcher,{deadlineMs:10000,backoffMs:[]});
const signal=AbortSignal.timeout(30000);
const get=(route,token)=>client.request(route,signal,token);
const network=testnet?'testnet':'other';
const from=testnet?'2026-10-19':'2026-11-28';
const range=`from=${from}&to=2026-12-02&interval=1d&page_size=1`;
assert.ok(['baseline','verified-poll'].includes(phase));
const ready=await fetcher(base+'/economic-readyz',{signal});
assert.equal(ready.status,phase==='baseline'?503:200,await ready.text());
if(phase==='verified-poll'){
  // Same chain snapshot, actual Go publication from a synthetic provider
  // fixture. Readiness may now pass; old source-vintage cursor must not.
  const audit=await get('/electricity/history?from=2026-09-01&to=2026-10-01&revisions=all');
  assert.equal(audit.data.mode,'all_revisions');
  assert.equal(audit.data.health.electricity.status,'current');
  assert.equal(audit.data.health.electricity.fresh,true);
  assert.equal(audit.data.items.length,1); // Historical observed source unchanged.
  assert.equal(audit.data.items[0].value,'0.0952');
  const old=JSON.parse(await readFile(staleFile,'utf8'));
  assert.equal(audit.data.items[0].id,old.electricityID);
  assert.equal(audit.snapshot_token,old.token);
  assert.notEqual(audit.data.dataset_revision,old.datasetRevision);
  await assert.rejects(get('/stats/history?'+range+'&cursor='+encodeURIComponent(old.cursor),old.token),
    error=>error instanceof ApiError&&error.status===409&&error.code==='stale_snapshot');
  await assert.rejects(get('/price?strict=true'),error=>error instanceof ApiError&&error.status===503);
  console.log(JSON.stringify({kind,phase,ready:'accepted after verified synthetic poll',sourceRevision:audit.data.dataset_revision,
    historicalElectricityID:audit.data.items[0].id,sourceCursor:'stale',strict:'refused'}));
  process.exit(0);
}
const status=await client.status(signal);
assert.equal(status.ready,true);
assert.equal(status.indexed_anchor.height,testnet?'1':'3');
const price=await get('/price?window_blocks=1');
assert.equal(price.data.qualification.network,network);
assert.equal(price.data.qualification.commercial_eligible,false);
assert.equal(price.data.qualification.strict_eligible,false);
assert.equal(price.data.qualification.source_origin,'persistent');
assert.equal(price.data.dataset_revision,'1');
assert.equal(typeof price.data.source_health.electricity.failures,'string');
assert.match(price.data.assumptions.electricity_observations[0].id,/^[a-f0-9]{64}$/);
assert.match(price.data.assumptions.efficiency_observations[0].id,/^[a-f0-9]{64}$/);
assert.equal(price.data.assumptions.efficiency_observations[0].status,'scenario');
if(testnet){
  assert.equal(price.data.assumptions.reward_basis,'native_coinbase_payout_share');
  assert.equal(price.data.avg_coinbase_payout_atoms,'5000000000');
  assert.equal(price.data.expected_hashes_per_block,'131072');
  assert.ok(Number(price.data.avu_per_xpi)>0);
  assert.ok(Number(price.data.usd_per_xpi)>0);
}else{
  assert.equal(price.data.assumptions.reward_basis,'verified_miner_reward');
  assert.equal(price.data.avu_per_xpi,null);
  assert.equal(price.data.usd_per_xpi,null);
}
await assert.rejects(get('/price?strict=true'),error=>error instanceof ApiError&&error.status===503&&error.code==='index_unavailable');
const stats=await get('/stats?window_blocks=1');
assert.ok(sameSnapshot(price,stats));
assert.equal(stats.data.accounting.scope,'genesis_reconciled_native_facts');
assert.equal(stats.data.accounting.history_revision,revision);
assert.equal(stats.data.accounting.totals.expected_work,testnet?'131072':nativeWork);
assert.equal(stats.data.accounting.totals.explicit_burn_atoms,'0');
assert.equal(stats.data.accounting.totals.gross_coinbase_payout_atoms,testnet?'5000000000':nativePayout);
// The real node has its supply indexed from genesis; the captured blocks do not.
for(const amount of [stats.data.supply.circulating_atoms,stats.data.rewards.total_subsidy_atoms]){
  if(testnet)assert.equal(amount,null);else assert.match(amount,/^[1-9][0-9]*$/);
}
const electricity=await get('/electricity/history?from=2026-09-01&to=2026-10-01');
assert.equal(electricity.data.origin,'persistent');
assert.equal(electricity.data.items.length,1);
assert.equal(electricity.data.items[0].value,'0.0952');
assert.equal(typeof electricity.data.health.electricity.failures,'string');
assert.equal(electricity.data.items[0].id,price.data.assumptions.electricity_observations[0].id);
const audit=await get('/electricity/history?from=2026-09-01&to=2026-10-01&revisions=all');
assert.equal(audit.data.mode,'all_revisions');
assert.equal(audit.data.items.length,1);
assert.equal(audit.data.items[0].id,electricity.data.items[0].id);
const efficiency=await get('/mining/efficiency/history');
assert.equal(efficiency.data.origin,'persistent');
assert.equal(efficiency.data.items.length,1);
assert.equal(efficiency.data.items[0].id,price.data.assumptions.efficiency_observations[0].id);
assert.equal(efficiency.data.items[0].kind,'scenario');
const method=await get('/oracle/methodology');
assert.equal(method.data.market_price,false);
assert.equal(method.data.network_qualification.commercial_eligible,false);
const first=await get('/stats/history?'+range);
assert.equal(first.data.history_revision,revision);
assert.equal(first.data.dataset_revision,'1');
assert.equal(first.data.history_coverage.scope,'canonical_timestamp_buckets');
assert.equal(first.data.history_coverage.chain_complete,true);
assert.equal(first.data.history_coverage.complete,false); // Requested end beyond final bucket.
assert.equal(first.data.items.length,1);
assert.equal(first.data.qualification.commercial_eligible,false);
assert.equal(typeof first.data.source_health.electricity.failures,'string');
let page=first,all=[...page.data.items];
while(!page.data.exhausted){
  page=await get('/stats/history?'+range+'&cursor='+encodeURIComponent(page.data.next_cursor),first.snapshot_token);
  assert.ok(sameSnapshot(first,page));
  all.push(...page.data.items);
  assert.ok(all.length<=Number(expectedBuckets));
}
assert.equal(all.length,Number(expectedBuckets));
assert.ok(all.every(row=>testnet?row.issuance_atoms===null&&row.burned_atoms===null:/^[0-9]+$/.test(row.issuance_atoms)&&/^[0-9]+$/.test(row.burned_atoms)));
assert.ok(all.every(row=>row.explicit_burn_atoms==='0'));
assert.ok(all.every(row=>Number(row.avg_difficulty)>0));
const priceHistory=await get(`/price/history?from=${from}&to=2026-12-02&interval=1d`);
assert.equal(priceHistory.data.history_revision,revision);
assert.equal(priceHistory.data.items.length,Number(expectedBuckets));
assert.equal(priceHistory.data.qualification.commercial_eligible,false);
const last=priceHistory.data.items.at(-1);
assert.match(last.electricity_observation_id,/^[a-f0-9]{64}$/);
assert.match(last.efficiency_observation_id,/^[a-f0-9]{64}$/);
assert.equal(last.energy_assumption_status,'scenario');
assert.equal(last.electricity_observation_id,electricity.data.items[0].id);
assert.equal(last.efficiency_observation_id,efficiency.data.items[0].id);
if(testnet){
  assert.equal(priceHistory.data.items[0].avu_per_xpi,null); // Genesis excluded.
  assert.equal(priceHistory.data.items[0].gross_coinbase_payout_atoms,null);
  assert.equal(last.usd_per_xpi,price.data.usd_per_xpi);
  assert.equal(last.avu_per_xpi,price.data.avu_per_xpi);
}else assert.ok(priceHistory.data.items.every(row=>row.avu_per_xpi===null&&row.usd_per_xpi===null));
const asKnown=await get(`/price/history?from=${from}&to=2026-12-02&interval=1d&as_known_at=2026-01-01T00:00:00Z`);
assert.equal(asKnown.data.mode,'as_known');
assert.ok(asKnown.data.items.every(row=>row.usd_per_xpi===null&&row.electricity_observation_id===null));
if(staleFile){
  if(revision!=='1') {
    const old=JSON.parse(await readFile(staleFile,'utf8'));
    await assert.rejects(get('/stats/history?'+range+'&cursor='+encodeURIComponent(old.cursor),old.token),
      error=>error instanceof ApiError&&error.status===409&&error.code==='stale_snapshot');
  }
  assert.ok(first.data.next_cursor);
  await writeFile(staleFile,JSON.stringify({token:first.snapshot_token,cursor:first.data.next_cursor,
    datasetRevision:first.data.dataset_revision,electricityID:electricity.data.items[0].id}));
}
console.log(JSON.stringify({kind,revision,buckets:all.length,tip:price.snapshot.tip,sourceRevision:price.data.dataset_revision,
  electricityID:electricity.data.items[0].id,efficiencyID:efficiency.data.items[0].id,usd:price.data.usd_per_xpi,
  strict:'refused',browserSchema:'validated',commercialEligible:false,baselineReadiness:'refused'}));
