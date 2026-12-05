import {computeReference} from './dist/oracle.js';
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
export function durableSeries(series, identity, snapshot, range) {
  if (!series || !Object.entries(identity).every(([k,v])=>series[k]===v) ||
      series.as_of?.block_id !== snapshot.tip || series.as_of?.height !== snapshot.height ||
      series.fresh !== true || series.coverage?.complete !== true ||
      series.coverage?.through_height !== snapshot.height || series.coverage?.from_height !== '0' ||
      series.from !== range.from || series.to !== range.to || series.interval !== range.interval ||
      typeof series.revision !== 'string' || !uint.test(series.revision) ||
      !Array.isArray(series.items) || series.items.length > range.limit) throw new Error('Durable chain history is not qualified at the live anchor');
  let last = '';
  for (const b of series.items) {
    if (typeof b.bucket_start !== 'string' || b.bucket_start <= last || b.bucket_start < range.from || b.bucket_start >= range.to ||
        !Number.isFinite(Date.parse(b.bucket_start)) || typeof b.provisional !== 'boolean') throw new Error('Invalid durable history bucket');
    last = b.bucket_start;
    const count = integer(b.block_count), priced = integer(b.priced_block_count);
    const first = integer(b.first_height), through = integer(b.last_height);
    if (count === 0n || priced > count || first > through || through > BigInt(snapshot.height)) throw new Error('Invalid durable bucket coverage');
    for (const k of ['work_known_blocks','payout_known_blocks','burn_known_blocks']) if (integer(b[k]) > count) throw new Error('Invalid durable metric coverage');
    for (const k of ['expected_work','gross_coinbase_payout_atoms','explicit_burn_atoms','sum_difficulty_micros']) unknownInteger(b[k]);
    integer(b.first_time); integer(b.last_time); integer(b.non_coinbase_tx_count);
  }
  const earliest=integer(series.timestamp_from), latest=integer(series.timestamp_through);
  if(earliest>latest||latest>281474976710655n)throw new Error('Invalid durable timestamp coverage');
  const sourceData = datasets(series.sources?.electricity,series.sources?.efficiency);
  return {series,sourceData};
}
export function durableItems(series, sourceData, route, testnet, asKnownAt) {
  const options = schedules(sourceData,asKnownAt);
  return series.items.map(b=>{
    const count = integer(b.block_count), priced = integer(b.priced_block_count);
    const difficulty = unknownInteger(b.sum_difficulty_micros);
    const work = unknownInteger(b.expected_work);
    const payout = unknownInteger(b.gross_coinbase_payout_atoms);
    const elapsed=integer(b.last_time)-integer(b.first_time);
    const contiguous = integer(b.last_height)-integer(b.first_height)+1n===count;
    const interval = contiguous && elapsed > 0n && count>1n ? fixed(elapsed,count-1n) : null;
    const hashrate = interval!==null && work!==null && priced===count ? (work*(count-1n)/(count*elapsed)).toString() : null;
    const common = {bucket_start:b.bucket_start, from_height:b.first_height, through_height:b.last_height,
      block_count:b.block_count,provisional:b.provisional,avg_difficulty:difficulty===null?null:fixed(difficulty,count*1_000_000n),
      hashrate_hs:hashrate,avg_block_interval_secs:interval,
      metric_coverage:{block_count:b.block_count,priced_block_count:b.priced_block_count,work_known_blocks:b.work_known_blocks,payout_known_blocks:b.payout_known_blocks,burn_known_blocks:b.burn_known_blocks}};
    if (route==='/stats/history') return {...common,non_coinbase_tx_count:b.non_coinbase_tx_count,
      issuance_atoms:null,burned_atoms:null,cumulative_issuance_atoms:null,cumulative_burned_atoms:null,
      gross_coinbase_payout_atoms:b.gross_coinbase_payout_atoms,explicit_burn_atoms:b.explicit_burn_atoms};
    const ref = computeReference([{time:Date.parse(b.bucket_start)/1000,work,payoutAtoms:testnet?payout:null}],options);
    const e = ref.efficiencies[0], r = ref.rates[0];
    return {...common,avu_per_xpi:ref.avu,usd_per_xpi:ref.usd,
      avg_miner_reward_atoms:null,avg_coinbase_payout_atoms:average(payout,priced),
      reward_basis:testnet?'native_coinbase_payout':'verified_miner_reward',
      efficiency_j_per_gh:e?String(e.efficiencyJPerGh):null,usd_per_kwh:r?String(r.usdPerKwh):null,
      efficiency_observation_id:e?.observationId??null,electricity_observation_id:r?.observationId??null,
      energy_assumption_status:e?.status??'unavailable',gross_coinbase_payout_atoms:b.gross_coinbase_payout_atoms};
  });
}
