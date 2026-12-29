import test from 'node:test';
import assert from 'node:assert/strict';
import {rewardBasisFor} from '../oracle-api.mjs';
import {bundledDatasets} from '../economic-data.mjs';
import {durableSeries,durableItems} from '../durable-history.mjs';
const baseline=await bundledDatasets();
const snapshot={tip:'a'.repeat(64),height:'1'};
const identity={profile:'fixture',genesis:'b'.repeat(64),signing_chain_id:'c'.repeat(64),index_profile_id:'d'.repeat(64),block_one:snapshot.tip};
const range={from:'2026-12-03T00:00:00Z',to:'2026-12-05T00:00:00Z',interval:'1d',limit:2};
const timestamp=String(Date.parse('2026-12-03T00:02:00Z')/1000);
const facts={priced_block_count:'1',work_known_blocks:'1',payout_known_blocks:'1',expected_work:'131072',gross_coinbase_payout_atoms:'5000000000',explicit_burn_atoms:'0',non_coinbase_tx_count:'0'};
const health={status:'current',fresh:true,failures:'0'};
const good={...identity,from:range.from,to:range.to,interval:range.interval,economic_version:'1',difficulty_scale:'1000000000000000000',
  revision:'1',source_revision:'1',as_of:{height:snapshot.height,block_id:snapshot.tip},last_observed_source_tip:{height:snapshot.height,block_id:snapshot.tip},
  fresh:true,coverage:{from_height:'0',through_height:'1',complete:true,scope:'canonical_confirmed'},timestamp_from:timestamp,timestamp_through:timestamp,
  totals:{...facts,block_count:'2',burn_known_blocks:'2'},
  items:[{...facts,block_count:'1',burn_known_blocks:'1',first_height:'1',last_height:'1',first_time:timestamp,last_time:timestamp,bucket_start:'2026-12-03T00:00:00Z',sum_difficulty_scaled:'100',hashrate_hs:null,provisional:false}],
  sources:{electricity:{revision:'1',observations:baseline.electricity,health},efficiency:{revision:'1',observations:baseline.efficiency,health:{status:'baseline',fresh:false,failures:'0'}}}};
test('durable adapter verifies exact canonical bucket geometry and nonzero revision',()=>{
  const check=series=>durableSeries(series,identity,snapshot,range);
  const valid=check(good);
  assert.ok(Number(durableItems(valid.series,valid.sourceData,'/price/history',rewardBasisFor(true),null)[0].usd_per_xpi)>0);
  for(const change of [
    {revision:'0'}, {source_revision:'2'},
    {items:[{...good.items[0],bucket_start:'2026-12-03T12:00:00Z'}]},
    {items:[{...good.items[0],first_height:'1',last_height:'1',block_count:'3',priced_block_count:'3'}]},
    {items:[{...good.items[0],first_time:'1'}]},
    {items:[{...good.items[0],expected_work:'0'}]},
    {totals:{...good.totals,priced_block_count:'2'}},
  ])assert.throws(()=>check({...good,...change}));
});
test('durable adapter passes on known supply, and an earlier block only when asked',()=>{
  const supply={issuance_atoms:'100',burned_atoms:'5',net_issuance_atoms:'-1',miner_atoms:null,treasury_atoms:'24',
    cumulative_issuance_atoms:'100',cumulative_burned_atoms:'5',circulating_atoms:'95'};
  const known={...good,
    supply:{through_height:'1',circulating_atoms:'95',cumulative_burned_atoms:'5',gross_issuance_atoms:'100',annualized_inflation_pct:null},
    rewards:{height:'1',total_subsidy_atoms:'100',miner_atoms:null,staker_atoms:null,treasury_atoms:null,net_issuance_atoms:'95',burned_fees_atoms:'5',coinbase_payout_atoms:'95'},
    items:[{...good.items[0],supply}]};
  const items=series=>{const v=durableSeries(series,identity,snapshot,range);return durableItems(v.series,v.sourceData,'/stats/history',rewardBasisFor(true),null)[0];};
  const pick=item=>Object.fromEntries(Object.keys(supply).map(k=>[k,item[k]]));
  assert.deepEqual(pick(items(known)),supply);
  assert.deepEqual(pick(items(good)),Object.fromEntries(Object.keys(supply).map(k=>[k,null])));
  for(const change of [{items:good.items},{items:[{...good.items[0],supply:{...supply,circulating_atoms:null}}]},
    {supply:{...known.supply,through_height:'0'}},{rewards:{...known.rewards,net_issuance_atoms:'1.5'}}])
    assert.throws(()=>items({...known,...change}));
  const live={tip:'e'.repeat(64),height:'2'};
  assert.throws(()=>durableSeries(known,identity,live,range));
  assert.ok(durableSeries(known,identity,live,range,true));
  assert.throws(()=>durableSeries(known,identity,{tip:'e'.repeat(64),height:'1'},range,true));
});
