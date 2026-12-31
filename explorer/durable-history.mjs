import {computeReference,rewardBasisFields} from './dist/oracle.js';
import {decimalText,rational} from './dist/exact-decimal.js';
import {datasets,schedules} from './economic-data.mjs';

const uint = /^(0|[1-9][0-9]*)$/;
function integer(v) {
  if (typeof v !== 'string' || v.length > 100 || !uint.test(v)) throw new Error('Invalid durable history integer');
  return BigInt(v);
}
const unknownInteger = v => v === null ? null : integer(v);
function fixed(v, d) { return decimalText(rational(v,d)); }
function average(v, count) { return v === null || count === 0n ? null : (v/count).toString(); }
function validateMetricCoverage(b,count,priced){
  for(const [known,amount,expected] of [
    ['work_known_blocks','expected_work',priced],['payout_known_blocks','gross_coinbase_payout_atoms',priced],
    ['burn_known_blocks','explicit_burn_atoms',count],
  ]){
    const n=integer(b[known]), value=unknownInteger(b[amount]);
    if(n>expected||(value!==null)!==(expected>0n&&n===expected)||(amount==='expected_work'&&value===0n))throw new Error('Invalid durable metric coverage');
  }
}
const supplyFields = ['issuance_atoms','burned_atoms','net_issuance_atoms','miner_atoms','treasury_atoms',
  'cumulative_issuance_atoms','cumulative_burned_atoms','circulating_atoms'];
function validateAmounts(o, names, nullable) {
  for(const k of names)if(!(nullable.includes(k)&&o[k]===null)&&!(k==='net_issuance_atoms'?/^-?(0|[1-9][0-9]*)$/:uint).test(o[k]))throw new Error('Invalid durable supply');
}
// With `behind`, the series may end before the live anchor: its supply names its own block.
export function durableSeries(series, identity, live, range, behind=false) {
  const snapshot = behind&&uint.test(series?.as_of?.height)&&BigInt(series.as_of.height)<BigInt(live.height)
    ? {tip:series.as_of.block_id,height:series.as_of.height} : live;
  if (!series || !Object.entries(identity).every(([k,v])=>series[k]===v) ||
      series.as_of?.block_id !== snapshot.tip || series.as_of?.height !== snapshot.height ||
      series.last_observed_source_tip?.block_id !== snapshot.tip || series.last_observed_source_tip?.height !== snapshot.height ||
      series.fresh !== true || series.coverage?.complete !== true || series.coverage?.scope !== 'canonical_confirmed' || series.economic_version !== '1' ||
      series.coverage?.through_height !== snapshot.height || series.coverage?.from_height !== '0' ||
      series.difficulty_scale !== '1000000000000000000' || series.from !== range.from || series.to !== range.to || series.interval !== range.interval ||
      typeof series.revision !== 'string' || !/^[1-9][0-9]*$/.test(series.revision) ||
      !Array.isArray(series.items) || series.items.length > range.limit) throw new Error('Durable chain history is not qualified at the live anchor');
  const earliest=integer(series.timestamp_from), latest=integer(series.timestamp_through);
  if(earliest>latest||latest>281474976710655n)throw new Error('Invalid durable timestamp coverage');
  const step=range.interval==='1d'?86400:3600;
  let last = '';
  for (const b of series.items) {
    const time=Date.parse(b.bucket_start);
    if (typeof b.bucket_start !== 'string' || b.bucket_start <= last || b.bucket_start < range.from || b.bucket_start >= range.to ||
        !Number.isFinite(time) || new Date(time).toISOString().replace('.000Z','Z')!==b.bucket_start ||
        time%(step*1000)!==0 || typeof b.provisional !== 'boolean') throw new Error('Invalid durable history bucket');
    last = b.bucket_start;
    const count = integer(b.block_count), priced = integer(b.priced_block_count);
    const first = integer(b.first_height), through = integer(b.last_height);
    if (count === 0n || priced!==count-(first===0n?1n:0n) || first > through ||
        count>through-first+1n || through > BigInt(snapshot.height)) throw new Error('Invalid durable bucket coverage');
    validateMetricCoverage(b,count,priced);
    if(unknownInteger(b.sum_difficulty_scaled)===0n)throw new Error('Invalid known difficulty');
    const start=BigInt(time/1000);
    for(const endpoint of [integer(b.first_time),integer(b.last_time)]){
      if(endpoint<start||endpoint>=start+BigInt(step)||endpoint<earliest||endpoint>latest)throw new Error('Native timestamp outside durable bucket');
    }
    integer(b.non_coinbase_tx_count);
    if(!!b.supply!==!!series.supply)throw new Error('Invalid durable supply');
    if(b.supply)validateAmounts(b.supply,supplyFields,['miner_atoms','treasury_atoms']);
    unknownInteger(b.hashrate_hs);
  }
  if((range.interval==='block')!==(series.points!==undefined))throw new Error('Invalid block series');
  for(const p of series.points??[]){
    if(integer(p.from_height)>integer(p.through_height)||integer(p.through_height)>BigInt(snapshot.height)||
      integer(p.time)<earliest||integer(p.time)>latest)throw new Error('Invalid block point');
  }
  if(series.supply){
    if(series.supply.through_height!==snapshot.height||series.rewards?.height!==snapshot.height)throw new Error('Invalid durable supply');
    validateAmounts(series.supply,['circulating_atoms','cumulative_burned_atoms','gross_issuance_atoms'],[]);
    const split=['miner_atoms','staker_atoms','treasury_atoms','coinbase_payout_atoms'];
    validateAmounts(series.rewards,['total_subsidy_atoms','net_issuance_atoms','burned_fees_atoms',...split],split);
  }
  const totals=series.totals;
  if(!totals||integer(totals.block_count)!==BigInt(snapshot.height)+1n||integer(totals.priced_block_count)!==BigInt(snapshot.height))throw new Error('Invalid lifetime native coverage');
  validateMetricCoverage(totals,integer(totals.block_count),integer(totals.priced_block_count));
  integer(totals.non_coinbase_tx_count);
  const sourceData = datasets(series.sources?.electricity,series.sources?.efficiency);
  if(series.source_revision!==sourceData.revision)throw new Error('History source revision differs');
  return {series,sourceData};
}
// basis is rewardBasisFor() from oracle-api.mjs.
export function durableItems(series, sourceData, route, basis, asKnownAt) {
  if(series.interval==='block')return series.points;
  const options = {...schedules(sourceData,asKnownAt),...basis};
  const usesPayout = basis.rewardBasis!=='verified_miner_reward';
  return series.items.map(b=>{
    const count = integer(b.block_count), priced = integer(b.priced_block_count);
    const difficulty = unknownInteger(b.sum_difficulty_scaled);
    const work = unknownInteger(b.expected_work);
    const payout = unknownInteger(b.gross_coinbase_payout_atoms);
    const elapsed=integer(b.last_time)-integer(b.first_time);
    const contiguous = integer(b.last_height)-integer(b.first_height)+1n===count;
    const interval = contiguous && elapsed > 0n && count>1n ? fixed(elapsed,count-1n) : null;
    const common = {bucket_start:b.bucket_start, from_height:b.first_height, through_height:b.last_height,
      block_count:b.block_count,provisional:b.provisional,avg_difficulty:difficulty===null?null:fixed(difficulty,count*1_000_000_000_000_000_000n),
      hashrate_hs:b.hashrate_hs,avg_block_interval_secs:interval,
      metric_coverage:{block_count:b.block_count,priced_block_count:b.priced_block_count,work_known_blocks:b.work_known_blocks,payout_known_blocks:b.payout_known_blocks,burn_known_blocks:b.burn_known_blocks}};
    if (route==='/stats/history') return {...common,non_coinbase_tx_count:b.non_coinbase_tx_count,
      ...Object.fromEntries(supplyFields.map(k=>[k,b.supply?.[k]??null])),
      gross_coinbase_payout_atoms:b.gross_coinbase_payout_atoms,explicit_burn_atoms:b.explicit_burn_atoms};
    const ref = computeReference([{time:Date.parse(b.bucket_start)/1000,work,payoutAtoms:usesPayout?payout:null}],options);
    const e = ref.efficiencies[0], r = ref.rates[0];
    return {...common,avu_per_xpi:ref.avu,usd_per_xpi:ref.usd,expected_work:b.expected_work,matching_reward_atoms:ref.payout?.toString()??null,
      avg_miner_reward_atoms:null,avg_coinbase_payout_atoms:average(payout,priced),
      ...rewardBasisFields(basis.rewardBasis),
      efficiency_j_per_gh:e?String(e.efficiencyJPerGh):null,usd_per_kwh:r?String(r.usdPerKwh):null,
      efficiency_observation_id:e?.observationId??null,electricity_observation_id:r?.observationId??null,
      energy_assumption_status:e?.status??'unavailable',
      efficiency_effective_date:e?.effectiveDate??null,rate_effective_date:r?.effectiveDate??null,
      rate_effective_to:r?.effectiveTo??null,rate_source_status:r?.status??'unavailable',
      rate_carried_forward:r?.effectiveTo?Date.parse(b.bucket_start)>=Date.parse(r.effectiveTo):null,
      electricity_observations:ref.rates.map(x=>({id:x.observationId??null,effective_date:x.effectiveDate,effective_to:x.effectiveTo??null,
        first_verified_at:x.firstVerifiedAt??null,last_verified_at:x.lastVerifiedAt??null,source_url:x.sourceUrl??null,decimal_value:String(x.usdPerKwh),status:x.status??'unspecified'})),
      efficiency_observations:ref.efficiencies.map(x=>({id:x.observationId??null,effective_date:x.effectiveDate,first_verified_at:x.firstVerifiedAt??null,
        source_url:x.sourceUrl??null,decimal_value:String(x.efficiencyJPerGh),exact_ratio:x.exactRatio??null,status:x.status??'unspecified'})),
      gross_coinbase_payout_atoms:b.gross_coinbase_payout_atoms};
  });
}
