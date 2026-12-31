// Deterministic synthetic contract fixtures, for local test use only.
export const priceValue = '0.00000000000002780315144328809483';
export const avuValue = '0.00000000000033098989813438205579';
const id = 'a2'.repeat(32);
const chain = 'b2'.repeat(32);
const genesis = 'c2'.repeat(32);
const profile = 'd2'.repeat(32);
export const snapshot = {chain_id:chain,genesis,profile_id:profile,tip:id,height:'1000',service_epoch:'fixture-epoch',generation:'1'};
export const envelope = data => ({api_version:'1', snapshot_token:'fixture-token',snapshot,coverage:{complete:true,scope:'canonical_confirmed',from_height:'0',through_height:snapshot.height},data});
export const price = {
  asset:'XPI',kind:'energy_spend_reference',methodology_version:'pow-avu-v2',observed_at:'2026-11-24T12:00:00Z',
  window_blocks:'144',avu_per_xpi:avuValue,usd_per_xpi:priceValue,kwh_per_block:'0.00000000165494949494949512509236',
  expected_hashes_per_block:'131072',hashrate_hs:'94',avg_miner_reward_atoms:null,avg_coinbase_payout_atoms:'5000000012',
  qualification:{network:'testnet',commercial_eligible:false,chain:'qualified',assumptions:'model',electricity:'stale',reference_eligible:true,strict_eligible:false},
  assumptions:{reward_basis:'native_coinbase_payout_share',reward_share:{numerator:'1',denominator:'2'},algorithm:'BLAKE3',hardware_profile:'test-only model',
    efficiency_j_per_gh:'45.4545',usd_per_kwh:'0.0952',rate_source:'Synthetic fixture electricity',rate_effective_date:'2026-09-01'},
};
export const stats = {
  observed_at:'2026-11-24T12:00:00Z',window_blocks:'144',difficulty:'0.003181',hashrate_hs:'94',avg_block_interval_secs:'1394.22',
  supply:{circulating_atoms:null,cumulative_burned_atoms:null,gross_issuance_atoms:null,annualized_inflation_pct:null},
  rewards:{total_subsidy_atoms:null,miner_atoms:null,staker_atoms:null,treasury_atoms:null,burned_fees_atoms:null,coinbase_payout_atoms:'5000000012',explicit_burn_atoms:'1234567'},
  accounting:{scope:'genesis_reconciled_native_facts',totals:{gross_coinbase_payout_atoms:'6000000000',explicit_burn_atoms:'1234567',block_count:'1001',priced_block_count:'1000',payout_known_blocks:'1000',burn_known_blocks:'1001'}},
  activity:{non_coinbase_tx_count:'7'},
  mempool:null,mining_pool:null,
};
export const block = {block_id:id,prev_id:genesis,height:snapshot.height,time:String(Math.floor(Date.now()/1000)-3600),size:'134',tx_count:'2',status:'confirmed',confirmations:'1'};
export const page = (items,next=null) => ({items,next_cursor:next,exhausted:next===null});
const DAY = 86400000;
const HOUR = 3600000;
const iso = t => new Date(t).toISOString().replace('.000Z','Z');
export function history(url, options={}) {
  const interval = url.searchParams.get('interval');
  const block = interval === 'block';
  const span = Date.parse(url.searchParams.get('to')) - Date.parse(url.searchParams.get('from'));
  const step = interval === '1h' || (block && span <= DAY) ? HOUR : DAY;
  const to = Date.parse(url.searchParams.get('to') ?? '2026-11-25');
  const from = Date.parse(url.searchParams.get('from') ?? '2025-11-24');
  // One block a period, 37 minutes and 21 seconds in.
  const bucket = (t,i) => block ? ({
    time:String((t+2241000)/1000),from_height:String(i+1),through_height:String(i+1),block_count:'1',
    avg_difficulty:'0.003181',hashrate_hs:i===3?null:'94',avg_block_interval_secs:String(step/1000),
    avg_issuance_atoms:String(10702713423447n+BigInt(i)*1000000000n),avg_miner_atoms:'8027035067586',avg_treasury_atoms:i===3?null:'2675678355861',
  }) : url.pathname.endsWith('/price/history') ? ({
    bucket_start:iso(t),from_height:String(i+1),through_height:String(i+1),block_count:'1',
    avu_per_xpi:avuValue,usd_per_xpi:i===3?null:priceValue,avg_difficulty:'0.003181',hashrate_hs:'94',
    avg_miner_reward_atoms:null,avg_coinbase_payout_atoms:'5000000012',efficiency_j_per_gh:'45.4545',
    usd_per_kwh:'0.0952',reward_basis:'native_coinbase_payout_share',reward_share:{numerator:'1',denominator:'2'},provisional:i===2,
  }) : ({
    bucket_start:iso(t),from_height:String(i+1),through_height:String(i+1),block_count:'1',
    avg_difficulty:'0.003181',hashrate_hs:i===3?null:'94',avg_block_interval_secs:null,non_coinbase_tx_count:'1',
    issuance_atoms:null,burned_atoms:null,cumulative_issuance_atoms:null,cumulative_burned_atoms:null,
    explicit_burn_atoms:'1234567',gross_coinbase_payout_atoms:'5000000012',provisional:i===2,
    metric_coverage:{block_count:'1',priced_block_count:'1',burn_known_blocks:options.partialBurn&&i===0?'0':'1',payout_known_blocks:'1'},
  });
  const allRows = [];
  for(let i=0,t=from;t<to;i++,t+=step) {
    // Explicit missing second bucket and null fourth metric.
    if(i!==1) allRows.push(bucket(t,i));
  }
  const pageSize = options.pageSize ?? 100;
  const offset = Number(url.searchParams.get('cursor') ?? 0);
  const items = allRows.slice(offset,offset+pageSize);
  const next = offset+pageSize<allRows.length ? String(offset+pageSize) : null;
  return {
    ...page(items,next), interval, mode:'revised', dataset_revision:options.datasetRevision ?? 'dataset-1',history_revision:'history-1',
    history_coverage:{scope:'canonical_confirmed',from:interval==='1d'?iso(from).slice(0,10):iso(from),to:interval==='1d'?iso(to).slice(0,10):iso(to),
      complete:false,reason:'recent_window',timestamp_from:String(from/1000),timestamp_through:String((to-step)/1000)},
  };
}
