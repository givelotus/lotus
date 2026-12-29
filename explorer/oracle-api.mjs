import {createHash} from 'node:crypto';
import {
  DEFAULT_WINDOW_BLOCKS, MAX_BLOCK_POINTS, MAX_WINDOW_BLOCKS, METHODOLOGY_VERSION, blockPoints, computeEnergyPriceSnapshot,
  computeEnergyPriceHistory, computeNetworkStatsSnapshot, computeNetworkStatsHistory, REWARD_SHARE, rewardBasisFields,
} from './dist/oracle.js';
import {bundledDatasets,datasets,schedules,qualify,validDate} from './economic-data.mjs';
import {durableSeries,durableItems} from './durable-history.mjs';

const oracleRoutes = new Set(['/stats', '/stats/history', '/price', '/price/history',
  '/electricity/history','/mining/efficiency/history','/oracle/methodology']);
export const isOracleRoute = route => oracleRoutes.has(route);
const digits = /^(0|[1-9][0-9]*)$/;
const nativeHistory = new Set(['/stats/history','/price/history']);
const sourceHistory = new Set(['/electricity/history','/mining/efficiency/history']);
const day = 86400000;
const MAX_RESPONSE_BYTES = 262144;

function result(status, data, observation) {
  const json = status === 200
    ? {api_version: '1', snapshot_token: observation.snapshot_token,
        snapshot: observation.snapshot, coverage: observation.coverage, data}
    : {api_version: '1', error: data, snapshot: observation?.snapshot ?? null,
        coverage: observation?.coverage ?? null};
  return {status, bytes: Buffer.from(JSON.stringify(json))};
}
const invalid = meaning => result(400,{code:'invalid_request',meaning});
const unavailable = meaning => result(503,{code:'index_unavailable',meaning});
const stale = (meaning,observation) => result(409,{code:'stale_snapshot',meaning},observation);

function queryValue(search,key,fallback,max) {
  const raw=search.get(key);
  if(raw===null)return fallback;
  if(!digits.test(raw))return null;
  const value=Number(raw);
  return Number.isSafeInteger(value)&&value>=1&&value<=max?value:null;
}
function digest(v){return createHash('sha256').update(v).digest('hex');}
function decodeCursor(cursor) {
  if(!cursor||cursor.length>2048)return null;
  try {
    const v=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
    return v && typeof v.query==='string' && typeof v.snapshot==='string' &&
      typeof v.revision==='string' && Number.isSafeInteger(v.offset) && v.offset>=1 && v.offset<=1200 &&
      typeof v.from==='string' && typeof v.to==='string' ? v:null;
  }catch{return null;}
}
function dateTime(value, step) {
  if (validDate(value)) value += 'T00:00:00Z';
  if(typeof value!=='string'||value.slice(0,4)<'1970'||value.slice(0,4)>'2200'||!/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(value))return null;
  const n=Date.parse(value);
  return Number.isFinite(n)&&new Date(n).toISOString().replace('.000Z','Z')===value&&n%step===0?n:null;
}
const INTERVALS='Use 1h or 1d, or block for /stats/history.';
const validInterval=(route,interval)=>interval==='1h'||interval==='1d'||(interval==='block'&&route==='/stats/history');
function iso(n){return new Date(n).toISOString().replace('.000Z','Z');}
function rangeFor(search, interval, cursor, now=Date.now()){
  const step=interval==='1d'?day:3600000,limit={'1h':168,'1d':366,block:366*24}[interval];
  const fromValue=search.get('from'),toValue=search.get('to');
  const upper=toValue!==null?dateTime(toValue,step):cursor?dateTime(cursor.to,step):Math.floor(now/step)*step+step;
  const lower=fromValue!==null?dateTime(fromValue,step):cursor?dateTime(cursor.from,step):upper===null?null:upper-limit*step;
  return lower===null||upper===null||lower<Date.UTC(1970,0,1)||upper>=Date.UTC(2201,0,1)||lower>=upper||upper-lower>limit*step?null:{from:iso(lower),to:iso(upper),interval,limit};
}
function optionsFor(search,context){
  const raw=search.get('as_known_at');
  if(raw!==null&&(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(raw)||!Number.isFinite(Date.parse(raw))||
    iso(Date.parse(raw))!==raw||raw<'1900-01-01T00:00:00Z'||Date.parse(raw)>(context.now?.()??Date.now())))return null;
  return {asKnownAt:raw};
}
function isVerified(observation,verified){
  const {snapshot,coverage}=observation;
  return snapshot.service_epoch===verified.service_epoch&&snapshot.generation===verified.generation&&
    snapshot.tip===verified.indexed_anchor?.block_id&&snapshot.height===verified.indexed_anchor?.height&&
    snapshot.tip===verified.authoritative_anchor?.block_id&&snapshot.height===verified.authoritative_anchor?.height&&coverage.complete;
}
async function loadDatasets(context, signal, asKnownAt, sourceRange=null, allRevisions=false){
  if(context.dataset) return context.dataset;
  if(!context.readStats){if(allRevisions)throw new Error('Persistent source audit unavailable');return bundledDatasets();}
  const query=new URLSearchParams();
  if(asKnownAt)query.set('as_known_at',asKnownAt);
  if(sourceRange){query.set('from',sourceRange.from);query.set('to',sourceRange.to);}
  if(allRevisions)query.set('revisions','all');
  const suffix=query.size?'?'+query:'';
  const [electricity,efficiency]=await Promise.all([
    context.readStats('/api/v1/stats/sources/electricity'+suffix,signal),
    context.readStats('/api/v1/stats/sources/efficiency'+suffix,signal),
  ]);
  return datasets(electricity,efficiency);
}
/** What the energy-spend reference divides by: the payout share on priced networks. */
export function rewardBasisFor(priced){
  return {rewardBasis:priced?'native_coinbase_payout_share':'verified_miner_reward'};
}
function methodology(testnet,identity,basis=rewardBasisFor(testnet)){
  const priced=basis.rewardBasis!=='verified_miner_reward';
  return {...rewardBasisFields(basis.rewardBasis),
    ...(priced?{reward_basis_rule:`matching_reward_atoms = floor(sum of priced native coinbase payout atoms × ${REWARD_SHARE.numerator}/${REWARD_SHARE.denominator}); genesis excluded.`}:{}),
    methodology_version:METHODOLOGY_VERSION,kind:'energy_spend_reference',market_price:false,
    sources:{electricity:{series_id:'EIA-EPM-5.3-US-industrial-monthly',provider:'U.S. Energy Information Administration',unit:'USD/kWh',
      source_url:'https://www.eia.gov/electricity/monthly/xls/table_5_03.xlsx',provenance_url:'https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_03',kind:'industrial retail, not wholesale'},
      efficiency:{series_id:'lotus-blake3-nonce-trial-efficiency',unit:'J/GH',method:'Curated measured complete Lotus nonce trials and same-boundary energy, or separately labeled versioned testnet scenario; generic BLAKE3 and SHA-256 benchmarks are not comparable.'}},
    network_qualification:{network:testnet?'testnet':'other',commercial_eligible:false,profile:identity?.profile??null,block_one:identity?.block_one??null},
    formulas:{expected_work:'floor(2^256 / (target + 1)) complete Lotus PoW nonce trials',
      energy_kwh:'sum(expected_work × efficiency_j_per_gh / 3600000000000000)',
      avu_per_xpi:'energy_kwh × 1000000 / matching_reward_atoms',
      usd_per_xpi:'sum(block_energy_kwh × dated_usd_per_kwh) × 1000000 / matching_reward_atoms'},
    units:{avu:'1 kWh',xpi:'1000000 atoms',efficiency:'joules per billion complete Lotus PoW nonce trials'},
    precision:'Exact integer/rational arithmetic, rounded once to 24 significant decimal digits, no exponent notation.',
    historical_selection:'UTC native block timestamp; revised observations by default, optional as_known_at restricts to recorded verified availability. Latest prior observation is used with effective date and freshness visible; no future backfill.',
    source_freshness:'Monthly retail observation current if effective period end age <=100 days, verified age <=14 days, and persistent source health permits. Baseline is not live ingestion. Measured complete-trial efficiency requires curated source health and an effective date at most 365 days old. Model assumptions are not measured benchmarks.',
    limits:'Native coinbase payout share excludes genesis; not miner reward allocation or gross issuance. Unknown accounting remains null.',
    merchant_policy:'No market, guarantee, redemption, acceptance discount, markup, treasury limit or quote lock is set by this oracle. Public testnet is noncommercial.'};
}
function metricsFrom(blocksAsc){
  return blocksAsc.map(block=>({
    height:block.height,time:block.time,bits:block.bits,nonCoinbaseTxCount:block.nonCoinbaseTxCount,
    coinbasePayoutAtoms:block.height>0n?block.grossNativeCoinbasePayoutAtoms:null,
    totalSubsidyAtoms:null,minerRewardAtoms:null,stakerRewardAtoms:null,treasuryRewardAtoms:null,burnedAtoms:null,
  }));
}
export async function oracleRead(source,route,search,verified,signal,testnetReference,context={}){
  const history=nativeHistory.has(route), observations=sourceHistory.has(route), paged=history||observations;
  const allowed=new Set(route==='/oracle/methodology'?['snapshot_token']:paged
    ?['interval','page_size','cursor','snapshot_token','from','to','as_known_at']
    :route==='/stats'?['window_blocks','snapshot_token']:['window_blocks','snapshot_token','as_known_at','strict']);
  if(observations)allowed.add('revisions');
  for(const key of search.keys())if(!allowed.has(key)||search.getAll(key).length!==1)return invalid('Unsupported or repeated oracle query parameter.');
  if(observations&&search.has('interval'))return invalid('Source observations are dated records, not interval aggregates.');
  const selection=optionsFor(search,context);
  if(!selection)return invalid('Invalid as_known_at UTC timestamp.');
  const {asKnownAt}=selection;
  const strict=search.get('strict');
  if(strict!==null&&strict!=='true'&&strict!=='false')return invalid('strict must be true or false.');
  const token=search.get('snapshot_token');
  if(token!==null&&(!token||token.length>2048))return invalid('Invalid snapshot token.');
  const interval=search.get('interval')??'1d';
  const maxPage=interval==='block'?MAX_BLOCK_POINTS:100;
  const pageSize=paged?queryValue(search,'page_size',maxPage,maxPage):maxPage;
  if(!validInterval(route,interval))return invalid(INTERVALS);
  if(pageSize===null)return invalid(`Use a page_size in 1..${maxPage}.`);
  const cursorRaw=search.get('cursor'),cursor=cursorRaw===null?null:decodeCursor(cursorRaw);
  if(cursorRaw!==null&&(!cursor||!token||cursor.snapshot!==digest(token)))return invalid('Invalid history cursor.');
  const range=history?rangeFor(search,interval,cursor,context.now?.()??Date.now()):null;
  if(history&&!range)return invalid('Use aligned UTC from/to between 1970 and 2200, at most 168 hours or 366 days; to is exclusive.');
  const sourceFrom=observations?(search.get('from')??(cursor?.from||null)):null;
  const sourceTo=observations?(search.get('to')??(cursor?.to||null)):null;
  const allRevisions=observations&&search.get('revisions')==='all';
  if(observations&&search.has('revisions')&&!allRevisions)return invalid('Use revisions=all for an explicit source audit.');
  let sourceRange=null;
  if(observations&&(sourceFrom!==null||sourceTo!==null)){
    const valid=s=>validDate(s)&&s>='1900-01-01'&&s<='2200-12-31';
    if(!valid(sourceFrom)||!valid(sourceTo)||sourceFrom>=sourceTo)return invalid('Use inclusive from and exclusive to UTC dates between 1900 and 2200.');
    const start=new Date(sourceFrom),limit=new Date(start);
    limit.setUTCFullYear(start.getUTCFullYear()+(allRevisions?2:20));
    if(Date.parse(sourceTo)>limit.getTime())return invalid('Source range exceeds its bounded query interval.');
    sourceRange={from:sourceFrom,to:sourceTo};
  }
  if(allRevisions&&(!sourceRange||asKnownAt))return invalid('All revisions require an explicit range up to two years without as_known_at.');
  const requestedRange=search.has('from')||search.has('to');
  const durable=history&&!!context.readStats;
  // Preserve legacy recent-window history when no persistent source is configured.
  // An explicit requested range must not silently return the recent window.
  if(history&&requestedRange&&!durable)return unavailable('Durable chain history is not configured.');
  const windowBlocks=history?(durable?1:MAX_WINDOW_BLOCKS):observations||route==='/oracle/methodology'?1:queryValue(search,'window_blocks',DEFAULT_WINDOW_BLOCKS,MAX_WINDOW_BLOCKS);
  if(windowBlocks===null)return invalid('window_blocks must be in 1..720.');
  const qkey=digest(JSON.stringify({route,interval,range:history?range:null,sourceFrom,sourceTo,allRevisions,asKnownAt,method:METHODOLOGY_VERSION}));
  if(cursor&&cursor.query!==qkey)return invalid('History cursor does not match this query.');
  // The hashrate in /stats and /price covers a day, whatever the window.
  const observation=await source.collect({windowBlocks:route==='/stats'||route==='/price'?MAX_WINDOW_BLOCKS:windowBlocks,signal});
  if(!isVerified(observation,verified))return unavailable('Chronik changed publication while calculating statistics.');
  if(token!==null&&token!==observation.snapshot_token)return stale('The oracle snapshot changed.',observation);
  const basis=rewardBasisFor(testnetReference||context.mainnet===true);
  if(route==='/oracle/methodology')return result(200,methodology(testnetReference,context.identity,basis),observation);
  let dataset, data, items, historyCoverage, historyRevision;
  const observedAt=new Date(context.now?.()??Date.now()).toISOString();
  try{
    if(durable){
      const query=new URLSearchParams({from:range.from,to:range.to,interval});
      if(asKnownAt)query.set('as_known_at',asKnownAt);
      const raw=await context.readStats('/api/v1/stats/economic?'+query,signal);
      const validated=durableSeries(raw,context.identity,observation.snapshot,range);
      dataset=validated.sourceData;
      historyRevision=raw.revision;
      items=durableItems(raw,dataset,route,basis,asKnownAt);
      const step=interval==='1d'?day:3600000;
      const earliest=Math.floor(Number(raw.timestamp_from)*1000/step)*step;
      const latest=Math.floor(Number(raw.timestamp_through)*1000/step)*step;
      const rangeObserved=Date.parse(range.from)>=earliest&&Date.parse(range.to)<=latest;
      historyCoverage={scope:'canonical_timestamp_buckets',from:range.from,to:range.to,
        complete:rangeObserved,chain_complete:true,
        reason:rangeObserved?'Canonical nonempty native timestamp buckets; future blocks may carry earlier timestamps.'
          :'Requested dates extend beyond observed complete timestamp buckets; canonical heights are covered, gaps are not zero values.',
        timestamp_from:raw.timestamp_from,timestamp_through:raw.timestamp_through};
    }else if(route==='/stats'){
      data=computeNetworkStatsSnapshot(metricsFrom(observation.blocksAsc),{windowBlocks,observedAt});
      data.accounting={scope:'bounded_native_window',reason:'Native reward allocation, protocol burns and reconciled monetary supply unavailable.'};
      if(context.readStats){
        const now=context.now?.()??Date.now();
        const to=Math.floor(now/day)*day+day;
        const range={from:iso(to-day),to:iso(to),interval:'1d',limit:1};
        try{
          const raw=await context.readStats('/api/v1/stats/economic?'+new URLSearchParams({from:range.from,to:range.to,interval:range.interval}),signal);
          durableSeries(raw,context.identity,observation.snapshot,range,true);
          if(raw.supply){
            data.supply=raw.supply;data.rewards=raw.rewards;
            data.accounting.reason='Supply includes block rewards that cannot be spent yet.';
          }
          if(raw.as_of.block_id!==observation.snapshot.tip)data.accounting.history_unavailable=true;
          else data.accounting={...data.accounting,history_revision:raw.revision,totals:raw.totals??null,scope:'genesis_reconciled_native_facts'};
        }catch(error){
          if(signal.aborted)throw error;
          data.accounting.history_unavailable=true;
        }
      }
    }else{
      dataset=await loadDatasets(context,signal,asKnownAt,sourceRange,allRevisions);
      if(observations){
        const kind=route==='/electricity/history'?'electricity':'efficiency';
        items=dataset[kind].filter(r=>(!sourceFrom||r.effective_from>=sourceFrom)&&(!sourceTo||r.effective_from<sourceTo)&&
          (!asKnownAt||Date.parse(r.first_verified_at)<=Date.parse(asKnownAt)))
          .sort((a,b)=>a.effective_from.localeCompare(b.effective_from)||a.first_verified_at.localeCompare(b.first_verified_at)||a.id.localeCompare(b.id));
      }else{
        const metrics=metricsFrom(observation.blocksAsc),options={...schedules(dataset,asKnownAt),...basis};
        if(route==='/price') {
          data=computeEnergyPriceSnapshot(metrics,{...options,windowBlocks,observedAt});
          data.qualification=qualify(data,testnetReference,dataset,context.now?.()??Date.now(),basis.rewardBasis!=='verified_miner_reward');
          data.qualification.profile=context.identity?.profile??null;
          data.qualification.block_one=context.identity?.block_one??null;
          data.dataset_revision=dataset.revision;
          data.mode=asKnownAt?'as_known':'revised';
          data.as_known_at=asKnownAt;
          data.source_health=dataset.health;
          if(strict==='true'&&!data.qualification.strict_eligible)return unavailable('Strict verified commercial reference is unavailable.');
        }else{
          const byBlock=interval==='block',hourly=byBlock?'1h':interval;
          items=route==='/stats/history'?computeNetworkStatsHistory(metrics,{interval:hourly}):computeEnergyPriceHistory(metrics,{...options,interval});
          const step=interval==='1d'?day:3600000;
          historyCoverage={scope:'recent_window',
            from:items.length?items[0].bucket_start:null,to:items.length?iso(Date.parse(items.at(-1).bucket_start)+step):null,complete:false,
            reason:'Only a bounded recent canonical block window; not durable date-range history.',
            from_height:metrics[0]?.height.toString()??null,through_height:metrics.at(-1)?.height.toString()??null};
          if(byBlock)items=blockPoints(metrics);
        }
      }
    }
    if(context.recheck&&!(await context.recheck(observation.snapshot,signal)))return unavailable('Chronik changed publication while reading the economic data.');
  }catch(error){
    if(signal.aborted)throw error;
    return unavailable('Qualified economic source or chain history is temporarily unavailable.');
  }
  if(paged){
    const revision=digest(JSON.stringify({dataset:dataset?.revision??null,history:historyRevision??null,method:METHODOLOGY_VERSION,
      content:digest(JSON.stringify(items))}));
    if(cursor&&cursor.revision!==revision)return stale('The economic dataset revision changed.',observation);
    const offset=cursor?.offset??0;
    if(offset>=items.length&&offset!==0)return invalid('History cursor exceeds the observation.');
    // A caller may ask for up to 100 items, but long provenance records
    // cannot exceed the Explorer's bounded 256KiB response envelope.
    let take=pageSize;
    for(;;){
      const next=offset+take,exhausted=next>=items.length;
      const page={items:items.slice(offset,next),exhausted,next_cursor:exhausted?null:Buffer.from(JSON.stringify({
        query:qkey,snapshot:digest(observation.snapshot_token),revision,offset:next,
        from:history?range.from:sourceFrom??'',to:history?range.to:sourceTo??'',
      })).toString('base64url'),
        dataset_revision:dataset?.revision??null,history_revision:historyRevision??null,
        mode:allRevisions?'all_revisions':asKnownAt?'as_known':'revised',as_known_at:asKnownAt};
      if(history)Object.assign(page,{history_coverage:historyCoverage,source_health:dataset?.health??null,qualification:{network:testnetReference?'testnet':'other',commercial_eligible:false,chain:'qualified'}});
      if(observations)Object.assign(page,{series:route==='/electricity/history'?'electricity':'efficiency',origin:dataset.origin,health:dataset.health});
      const response=result(200,page,observation);
      if(response.bytes.length<=MAX_RESPONSE_BYTES)return response;
      if(take<=1)return unavailable('A source observation exceeds the public response bound.');
      take=Math.max(1,Math.floor(take/2));
    }
  }
  const response=result(200,data,observation);
  if(response.bytes.length>MAX_RESPONSE_BYTES)return unavailable('Economic response exceeds its public size bound.');
  return response;

}

export function unpinnedOracleRead(route, search, observation, context = {}) {
  const history = nativeHistory.has(route), observations = sourceHistory.has(route), paged = history || observations;
  const allowed = new Set(route === '/oracle/methodology' ? ['snapshot_token'] : paged
    ? ['interval', 'page_size', 'cursor', 'snapshot_token', 'from', 'to', 'as_known_at']
    : route === '/stats' ? ['window_blocks', 'snapshot_token'] : ['window_blocks', 'snapshot_token', 'as_known_at', 'strict']);
  if (observations) allowed.add('revisions');
  for (const key of search.keys()) {
    if (!allowed.has(key) || search.getAll(key).length !== 1) return invalid('Unsupported or repeated oracle query parameter.');
  }
  if (observations && search.has('interval')) return invalid('Source observations are dated records, not interval aggregates.');
  const selection = optionsFor(search, context);
  if (!selection) return invalid('Invalid as_known_at UTC timestamp.');
  const {asKnownAt} = selection;
  const strict = search.get('strict');
  if (strict !== null && strict !== 'true' && strict !== 'false') return invalid('strict must be true or false.');
  const token = search.get('snapshot_token');
  if (token !== null && (!token || token.length > 2048)) return invalid('Invalid snapshot token.');
  const interval = search.get('interval') ?? '1d';
  const maxPage = interval === 'block' ? MAX_BLOCK_POINTS : 100;
  if (!validInterval(route, interval)) return invalid(INTERVALS);
  if (paged && queryValue(search, 'page_size', maxPage, maxPage) === null) return invalid(`Use a page_size in 1..${maxPage}.`);
  if (search.get('cursor') !== null) return invalid('Invalid history cursor.');
  const now = context.now?.() ?? Date.now();
  const range = history ? rangeFor(search, interval, null, now) : null;
  if (history && !range) return invalid('Use aligned UTC from/to between 1970 and 2200, at most 168 hours or 366 days; to is exclusive.');
  const sourceFrom = observations ? search.get('from') : null;
  const sourceTo = observations ? search.get('to') : null;
  const allRevisions = observations && search.get('revisions') === 'all';
  if (observations && search.has('revisions') && !allRevisions) return invalid('Use revisions=all for an explicit source audit.');
  if (observations && (sourceFrom !== null || sourceTo !== null)) {
    const valid = s => validDate(s) && s >= '1900-01-01' && s <= '2200-12-31';
    if (!valid(sourceFrom) || !valid(sourceTo) || sourceFrom >= sourceTo) {
      return invalid('Use inclusive from and exclusive to UTC dates between 1900 and 2200.');
    }
    const start = new Date(sourceFrom), limit = new Date(start);
    limit.setUTCFullYear(start.getUTCFullYear() + (allRevisions ? 2 : 20));
    if (Date.parse(sourceTo) > limit.getTime()) return invalid('Source range exceeds its bounded query interval.');
  }
  if (allRevisions && (sourceFrom === null || sourceTo === null || asKnownAt)) {
    return invalid('All revisions require an explicit range up to two years without as_known_at.');
  }
  const windowBlocks = history || observations || route === '/oracle/methodology'
    ? 1 : queryValue(search, 'window_blocks', DEFAULT_WINDOW_BLOCKS, MAX_WINDOW_BLOCKS);
  if (windowBlocks === null) return invalid('window_blocks must be in 1..720.');
  if (token !== null && token !== observation.snapshot_token) return stale('The oracle snapshot changed.', observation);
  if (allRevisions) return unavailable('Persistent source audit unavailable.');
  if (route === '/oracle/methodology') return result(200, methodology(false, null), observation);
  if (route === '/price' && strict === 'true') return unavailable('Strict verified commercial reference is unavailable.');

  const observedAt = new Date(now).toISOString();
  if (route === '/price') {
    return result(200, {
      asset: 'XPI',
      kind: 'energy_spend_reference',
      methodology_version: METHODOLOGY_VERSION,
      observed_at: observedAt,
      window_blocks: '0',
      oracle_enabled: false,
      avu_per_xpi: null,
      usd_per_xpi: null,
      kwh_per_block: null,
      expected_hashes_per_block: null,
      hashrate_hs: null,
      avg_miner_reward_atoms: null,
      qualification: {
        network: 'other',
        chain: 'unpinned',
        assumptions: 'unavailable',
        electricity: 'unavailable',
        commercial_eligible: false,
        strict_eligible: false,
        reference_eligible: false,
        profile: null,
        block_one: null,
      },
      dataset_revision: null,
      mode: asKnownAt ? 'as_known' : 'revised',
      as_known_at: asKnownAt,
      source_health: null,
      assumptions: {
        reward_basis: 'verified_miner_reward',
        algorithm: 'BLAKE3',
        hardware_profile: 'unavailable',
        efficiency_j_per_gh: null,
        usd_per_kwh: null,
        rate_source: null,
        rate_effective_date: null,
      },
    }, observation);
  }
  if (route === '/stats') {
    return result(200, {
      observed_at: observedAt,
      window_blocks: '0',
      oracle_enabled: false,
      difficulty: null,
      hashrate_hs: null,
      avg_block_interval_secs: null,
      supply: {
        circulating_atoms: null,
        cumulative_burned_atoms: null,
        gross_issuance_atoms: null,
        annualized_inflation_pct: null,
      },
      rewards: {
        total_subsidy_atoms: null,
        miner_atoms: null,
        staker_atoms: null,
        treasury_atoms: null,
        net_issuance_atoms: null,
        burned_fees_atoms: null,
      },
      activity: {non_coinbase_tx_count: null},
      accounting: {
        scope: 'unpinned',
        reason: 'Price and statistics oracle is not enabled on an unpinned explorer.',
      },
      mempool: null,
      mining_pool: null,
    }, observation);
  }
  if (history) {
    return result(200, {
      items: [],
      exhausted: true,
      next_cursor: null,
      dataset_revision: null,
      history_revision: null,
      mode: asKnownAt ? 'as_known' : 'revised',
      as_known_at: asKnownAt,
      history_coverage: {
        scope: 'unpinned',
        from: range.from,
        to: range.to,
        complete: false,
        reason: 'Price and statistics oracle is not enabled on an unpinned explorer.',
        from_height: null,
        through_height: null,
      },
      source_health: null,
      qualification: {network: 'other', commercial_eligible: false, chain: 'unpinned'},
    }, observation);
  }
  return result(200, {
    items: [],
    exhausted: true,
    next_cursor: null,
    dataset_revision: null,
    history_revision: null,
    mode: asKnownAt ? 'as_known' : 'revised',
    as_known_at: asKnownAt,
    series: route === '/electricity/history' ? 'electricity' : 'efficiency',
    origin: 'unpinned',
    health: {},
  }, observation);
}
