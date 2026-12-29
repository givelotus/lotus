import test from 'node:test';
import assert from 'node:assert/strict';
import {oracleRead} from '../oracle-api.mjs';
import {validateRoute,validateEnvelope} from '../dist/client.js';

const tip = 'a'.repeat(64);
const hash = 'b'.repeat(64);
const snapshot = {chain_id: hash, genesis: hash, profile_id: hash, service_epoch: 'test',
  generation: '7', height: '4', tip};
const coverage = {from_height: '0', through_height: '4', complete: true, scope: 'canonical_confirmed'};
const verified = {generation: '7', service_epoch: 'test', indexed_anchor: {block_id: tip, height: '4'},
  authoritative_anchor: {block_id: tip, height: '4'}};
const calls = [];
let sourceToken = 'pinned';
const source = {
  async collect({windowBlocks}) {
    calls.push(windowBlocks);
    return {snapshot, coverage, snapshot_token: sourceToken,
      blocksAsc: [1n, 2n, 3n, 4n].map((height, i) => ({
        height, time: 1796420000 + i * 86400, bits: 0x1e7fffffn, nonCoinbaseTxCount: 1,
        singleNativeCoinbasePayout: true, grossNativeCoinbasePayoutAtoms: 5_000_000_000n,
      })).slice(-windowBlocks)};
  },
};
const dataset={revision:'fixture',origin:'test',health:{},electricity:[
  {id:'rate',effective_from:'2026-09-01',effective_to:'2026-10-01',first_verified_at:'2026-11-24T00:00:00Z',last_verified_at:'2026-12-01T00:00:00Z',value:'0.0952',status:'reported_preliminary',series_id:'fixture'}
],efficiency:[
  {id:'eff',effective_from:'2026-01-01',first_verified_at:'2026-01-01T00:00:00Z',value:'45.45',status:'scenario',hardware:'fixture',algorithm:'BLAKE3'}
]};
async function request(route, query = '', state = verified, reference = true) {
  const {status, bytes} = await oracleRead(source, route, new URLSearchParams(query),
    state, new AbortController().signal, reference,{dataset});
  return {status, body: JSON.parse(bytes)};
}

test('current oracle routes bind verified snapshot and distinguish qualified payout references', async () => {
  const price = await request('/price', 'window_blocks=2');
  assert.equal(price.status, 200);
  assert.equal(price.body.snapshot_token, 'pinned');
  assert.equal(calls.at(-1), 720, 'its hashrate covers a day, whatever the window');
  assert.equal(price.body.data.window_blocks, '2');
  assert.ok(Number(price.body.data.usd_per_xpi) > 0);
  assert.equal(price.body.data.assumptions.reward_basis, 'native_coinbase_payout_share');
  validateRoute('/price', price.body.data);
  const other = await request('/price', '', verified, false);
  assert.equal(other.body.data.usd_per_xpi, null);

  assert.equal((await request('/stats','strict=true')).status,400);
  const stats = await request('/stats', 'window_blocks=2');
  assert.equal(stats.body.data.activity.non_coinbase_tx_count, '2');
  assert.equal(stats.body.data.rewards.total_subsidy_atoms, null);
  assert.equal(stats.body.data.rewards.coinbase_payout_atoms, '5000000000');
  validateRoute('/stats', stats.body.data);
});

test('oracle refuses changed publication, stale tokens and malformed or unsupported query parameters', async () => {
  assert.equal((await request('/price', '', {...verified, generation: '8'})).status, 503);
  assert.equal((await request('/price', 'snapshot_token=old')).status, 409);
  for (const query of ['window_blocks=-1', 'window_blocks=0', 'window_blocks=721',
    'window_blocks=2&window_blocks=2', 'window_blocks=1e2', 'other=true']) {
    assert.equal((await request('/price', query)).status, 400);
  }
  assert.equal((await request('/stats/history', 'interval=invalid')).status, 400);
});

test('bounded history uses a pinned cursor rather than dropping older buckets', async () => {
  const page = await request('/stats/history', 'interval=1d&page_size=2');
  assert.equal(page.status, 200);
  assert.equal(page.body.data.items.length, 2);
  assert.equal(page.body.data.exhausted, false);
  assert.equal(page.body.data.items[0].issuance_atoms, null);
  assert.equal(page.body.data.history_coverage.scope,'recent_window');
  assert.match(page.body.data.history_coverage.from,/T00:00:00Z$/);
  assert.equal(calls.at(-1), 720);
  validateRoute('/stats/history', page.body.data);
  const next = page.body.data.next_cursor;
  assert.equal((await request('/stats/history', 'cursor=' + next)).status, 400);
  sourceToken = 'new-valid-token';
  try {
    const current = await request('/stats/history', 'snapshot_token=new-valid-token');
    assert.equal(current.status, 200);
    assert.equal((await request('/stats/history', 'interval=1d&page_size=2&cursor=' + next + '&snapshot_token=new-valid-token')).status, 400);
  } finally { sourceToken = 'pinned'; }
  assert.equal((await request('/stats/history', 'interval=1h&cursor=' + next + '&snapshot_token=pinned')).status, 400);
  const second = await request('/stats/history', 'interval=1d&page_size=2&cursor=' + next + '&snapshot_token=pinned');
  assert.equal(second.status, 200);
  assert.equal(second.body.data.exhausted, true);
  assert.equal(second.body.data.next_cursor, null);
  assert.notEqual(second.body.data.items[0].bucket_start, page.body.data.items[0].bucket_start);
  const points = await request('/stats/history', 'interval=block');
  assert.equal(points.status, 200);
  assert.ok(points.body.data.items.length > 0 && points.body.data.items.every(p => !('bucket_start' in p)));
  validateRoute('/stats/history?interval=block', points.body.data);
  assert.equal((await request('/stats/history', 'interval=block&page_size=721')).status, 400);
  assert.equal((await request('/price/history', 'interval=block')).status, 400);
  const prices = await request('/price/history');
  assert.equal(prices.status, 200);
  validateRoute('/price/history', prices.body.data);
});

test('durable history validates identity, revision, bounded dates and same-snapshot source vintages',async()=>{
  const identity={profile:'testnet',genesis:hash,signing_chain_id:hash,index_profile_id:hash,block_one:hash};
  let supply=null, asOf={block_id:tip,height:'4'};
  let revision='1', rateRevision='1', badIdentity=false, sourceFresh=true, sourceAuditSeen=false;
  const sourceRows={electricity:[{id:'1'.repeat(64),series:'electricity',series_id:'EIA-EPM-5.3-US-industrial-monthly',kind:'industrial_retail',region:'US (50 states and DC)',unit:'USD/kWh',value:'0.0952',
    effective_from:'2026-09-01',effective_to:'2026-10-01',first_verified_at:'2026-11-24T00:00:00Z',last_verified_at:'2026-12-01T00:00:00Z',
    status:'reported_preliminary',original_unit:'cents/kWh',original_value:'9.52',published_at:'2026-11-24',source_release:'2026-11-24',source_url:'https://www.eia.gov/electricity/monthly/xls/table_5_03.xlsx',sha256:hash}],
    efficiency:[{id:'2'.repeat(64),series:'efficiency',series_id:'lotus-blake3-nonce-trial-efficiency',kind:'scenario',unit:'J/GH',value:'45.454545454545454545',effective_from:'2026-01-01',
      first_verified_at:'2026-12-01T00:00:00Z',last_verified_at:'2026-12-01T00:00:00Z',status:'scenario',
      source_url:'https://example.invalid',sha256:hash,algorithm:'BLAKE3',hardware:'synthetic',methodology:'Synthetic scenario',numerator:'500',denominator:'11'}]};
  const sourceEnvelope = kind=>({revision:rateRevision,observations:sourceRows[kind],health:{status:sourceFresh?'current':'upstream_failed',fresh:sourceFresh,failures:sourceFresh?'0':'1'}});
  const context={identity,now:()=>Date.parse('2026-12-05T19:00:00Z'),recheck:async()=>true,
    readStats:async(path)=>{
      const url=new URL(path,'http://localhost');
      if(url.pathname.includes('/sources/')){
        if(url.searchParams.get('revisions')==='all')sourceAuditSeen=true;
        return sourceEnvelope(url.pathname.split('/').at(-1));
      }
      const from=url.searchParams.get('from'),to=url.searchParams.get('to'),interval=url.searchParams.get('interval');
      return {...identity,profile:badIdentity?'other':'testnet',from,to,interval,revision,economic_version:'1',source_revision:rateRevision,difficulty_scale:'1000000000000000000',as_of:asOf,last_observed_source_tip:asOf,fresh:true,
        coverage:{complete:true,scope:'canonical_confirmed',from_height:'0',through_height:asOf.height},timestamp_from:String(Date.parse('2026-12-03T00:00:00Z')/1000),timestamp_through:String(Date.parse('2026-12-04T00:00:00Z')/1000+100),
        totals:{block_count:'5',priced_block_count:'4',work_known_blocks:'4',payout_known_blocks:'4',burn_known_blocks:'5',expected_work:'524288',gross_coinbase_payout_atoms:'20000000000',explicit_burn_atoms:'4',non_coinbase_tx_count:'2'},
        sources:{electricity:sourceEnvelope('electricity'),efficiency:sourceEnvelope('efficiency')},
        items:['2026-12-03T00:00:00Z','2026-12-04T00:00:00Z'].map((bucket_start,i)=>({
          bucket_start,first_height:String(i*2+1),last_height:String(i*2+2),first_time:String(Date.parse(bucket_start)/1000),last_time:String(Date.parse(bucket_start)/1000+100),
          block_count:'2',priced_block_count:'2',work_known_blocks:'2',payout_known_blocks:'2',burn_known_blocks:'2',
          expected_work:'262144',gross_coinbase_payout_atoms:'10000000000',explicit_burn_atoms:'2',sum_difficulty_scaled:'2',
          non_coinbase_tx_count:'1',hashrate_hs:null,provisional:false,
        })),
        ...(interval==='block'?{items:[],points:[{time:String(Date.parse('2026-12-03T07:12:13Z')/1000),from_height:'4',through_height:'4',block_count:'1',avg_difficulty:'1',hashrate_hs:'9',avg_block_interval_secs:'37'}]}:{}),...supply};
    }};
  async function get(route,query=''){
    const r=await oracleRead(source,route,new URLSearchParams(query),verified,new AbortController().signal,true,context);
    return {status:r.status,body:JSON.parse(r.bytes)};
  }
  const query='from=2026-12-03&to=2026-12-05&interval=1d&page_size=1';
  const first=await get('/price/history',query);
  assert.equal(first.status,200);
  assert.equal(first.body.data.history_coverage.scope,'canonical_timestamp_buckets');
  assert.ok(Number(first.body.data.items[0].usd_per_xpi)>0);
  validateRoute('/price/history',first.body.data);
  const byBlock=await get('/stats/history','from=2026-12-03T07:00:00Z&to=2026-12-05&interval=block');
  assert.equal(byBlock.status,200);
  assert.deepEqual(byBlock.body.data.items.map(p=>p.time),[String(Date.parse('2026-12-03T07:12:13Z')/1000)]);
  validateRoute('/stats/history?interval=block',byBlock.body.data);
  const continuation=query+'&snapshot_token=pinned&cursor='+first.body.data.next_cursor;
  assert.equal((await get('/price/history',continuation)).status,200);
  rateRevision='2';
  assert.equal((await get('/price/history',continuation)).status,409);
  rateRevision='1';
  sourceRows.electricity[0].id='3'.repeat(64);
  assert.equal((await get('/price/history',continuation)).status,409);
  sourceRows.electricity[0].id='1'.repeat(64);
  revision='2';
  assert.equal((await get('/price/history',continuation)).status,409);
  assert.equal((await get('/price/history','from=2025-01-01&to=2026-12-05')).status,400);
  assert.equal((await get('/price/history','from=1969-12-31&to=1970-01-01')).status,400);
  assert.equal((await get('/price/history','to=1970-01-02')).status,400);
  assert.equal((await get('/price/history','from=2200-12-31&to=2201-01-01')).status,400);
  assert.equal((await get('/price/history','from=2026-12-03T01:00:00Z&to=2026-12-05')).status,400);
  assert.equal((await get('/price','strict=true')).status,503);
  const current=await get('/price');
  assert.equal(current.body.data.qualification.electricity,'current');
  validateEnvelope(current.body);
  assert.equal(current.body.data.qualification.reference_eligible,true);
  sourceFresh=false;
  const old=await get('/price');
  assert.equal(old.body.data.qualification.electricity,'stale');
  assert.equal(old.body.data.qualification.reference_eligible,false);
  assert.ok(Number(old.body.data.usd_per_xpi)>0);
  sourceFresh=true;
  const observation=await get('/electricity/history');
  assert.equal(observation.status,200);
  assert.equal(observation.body.data.items[0].value,'0.0952');
  validateRoute('/electricity/history',observation.body.data);
  assert.equal((await get('/electricity/history','from=')).status,400);
  assert.equal((await get('/electricity/history','from=2026-09-01')).status,400);
  assert.equal((await get('/electricity/history','revisions=all')).status,400);
  const audit=await get('/electricity/history','from=2026-09-01&to=2026-10-01&revisions=all');
  assert.equal(audit.status,200);
  assert.equal(audit.body.data.mode,'all_revisions');
  assert.equal(sourceAuditSeen,true);
  const known=await get('/price','as_known_at=2026-11-01T00:00:00Z');
  assert.equal(known.body.data.usd_per_xpi,null);
  supply={items:[]};
  const unknown=await get('/stats');
  assert.equal(unknown.body.data.supply.circulating_atoms,null);
  assert.ok(unknown.body.data.accounting.totals);
  for(const height of ['4','3']){
    asOf={block_id:height==='4'?tip:'8'.repeat(64),height};
    supply={supply:{through_height:height,circulating_atoms:'9',cumulative_burned_atoms:'1',gross_issuance_atoms:'10',annualized_inflation_pct:null},
      rewards:{height,total_subsidy_atoms:'10',miner_atoms:'7',staker_atoms:'0',treasury_atoms:'2',net_issuance_atoms:'9',burned_fees_atoms:'1',coinbase_payout_atoms:'9'},
      totals:{block_count:String(+height+1),priced_block_count:height,work_known_blocks:height,payout_known_blocks:height,burn_known_blocks:String(+height+1),expected_work:'1',gross_coinbase_payout_atoms:'1',explicit_burn_atoms:'0',non_coinbase_tx_count:'0'},
      items:[]};
    const stats=await get('/stats');
    validateRoute('/stats',stats.body.data);
    assert.deepEqual(stats.body.data.supply,supply.supply);
    assert.deepEqual(stats.body.data.rewards,supply.rewards);
    // An earlier block's supply stays; its lifetime totals and history wait for the tip.
    assert.equal('totals' in stats.body.data.accounting,height==='4');
    assert.equal((await get('/stats/history',query)).status,height==='4'?200:503);
  }
  asOf={block_id:tip,height:'4'};supply=null;
  badIdentity=true;
  assert.equal((await get('/price/history',query)).status,503);
});

test('public observation pages shrink to preserve byte bound and continue exactly',async()=>{
  const data={revision:'synthetic-many',origin:'test',health:{},electricity:[],
    efficiency:Array.from({length:100},(_,i)=>({id:String(i).padStart(4,'0'),
      effective_from:'2026-01-01',first_verified_at:'2026-01-01T00:00:00Z',methodology:'x'.repeat(4096)}))};
  const request=async query=>{
    const result=await oracleRead(source,'/mining/efficiency/history',new URLSearchParams(query),
      verified,new AbortController().signal,true,{dataset:data});
    assert.equal(result.status,200);
    assert.ok(result.bytes.length<=262144);
    return JSON.parse(result.bytes);
  };
  const first=await request('page_size=100');
  assert.ok(first.data.items.length<100);
  assert.equal(first.data.exhausted,false);
  const second=await request('page_size=100&snapshot_token=pinned&cursor='+first.data.next_cursor);
  assert.equal(second.data.items[0].id,String(first.data.items.length).padStart(4,'0'));
});

test('mainnet and testnet divide by half of each priced coinbase payout, rounding an odd total down', async () => {
  const odd = {async collect({windowBlocks}) {
    return {snapshot, coverage, snapshot_token: 'pinned', blocksAsc: [0n, 1n, 2n].map((height, i) => ({
      height, time: 1796420000 + i * 120, bits: 0x1e7fffffn, nonCoinbaseTxCount: 0, singleNativeCoinbasePayout: true,
      grossNativeCoinbasePayoutAtoms: height === 2n ? 5_000_000_001n : 5_000_000_000n,
    })).slice(-windowBlocks)};
  }};
  const read = async (route, testnet, mainnet) => JSON.parse((await oracleRead(odd, route, new URLSearchParams(''),
    verified, new AbortController().signal, testnet, {dataset, mainnet})).bytes).data;
  const half = await read('/price', false, true);
  const testnet = await read('/price', true, false);
  for (const key of ['avu_per_xpi', 'usd_per_xpi', 'assumptions', 'calculation_coverage']) assert.deepEqual(testnet[key], half[key], 'testnet uses the same basis: ' + key);
  assert.equal(half.assumptions.reward_basis, 'native_coinbase_payout_share');
  assert.deepEqual(half.assumptions.reward_share, {numerator: '1', denominator: '2'});
  // Genesis excluded; floor((5000000000 + 5000000001) / 2).
  assert.equal(half.calculation_coverage.matching_reward_atoms, '5000000000');
  assert.equal(half.avg_coinbase_payout_atoms, '5000000000');
  const method = await read('/oracle/methodology', true, false);
  assert.match(method.reward_basis_rule, /× 1\/2\); genesis excluded\.$/);
  assert.equal(method.reward_basis, 'native_coinbase_payout_share');
  assert.deepEqual(method.reward_share, {numerator: '1', denominator: '2'});
  const unobserved = await read('/price', false, false);
  assert.equal(unobserved.avu_per_xpi, null);
  assert.equal(unobserved.assumptions.reward_basis, 'verified_miner_reward');
});
