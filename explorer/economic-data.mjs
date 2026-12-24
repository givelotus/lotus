// Bounded trusted-origin adapter. The database remains responsible for
// source qualification, transactional observations and durable chain history;
// Explorer verifies returned identity, shape and exact numeric units again.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parseDecimal} from './dist/exact-decimal.js';

const MAX_OBSERVATIONS = 1200;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const decimal = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const hashPattern = /^[a-f0-9]{64}$/;
export function validDate(s) {
  return typeof s === 'string' && !s.startsWith('0000') && datePattern.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}
function boundedText(v, max = 512) {
  return typeof v === 'string' && v.length > 0 && v.length <= max;
}
function positiveDecimal(v) {
  return typeof v === 'string' && v.length <= 128 && decimal.test(v) && /[1-9]/.test(v);
}
function validUTC(v) {
  return typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(v) && Number.isFinite(Date.parse(v));
}
function validateRecord(record, kind) {
  const unit = kind === 'electricity' ? 'USD/kWh' : 'J/GH';
  const seriesID=kind==='electricity'?'EIA-EPM-5.3-US-industrial-monthly':'lotus-blake3-nonce-trial-efficiency';
  if (!record || typeof record !== 'object' || !hashPattern.test(record.id??'') ||
      record.series!==kind || record.series_id!==seriesID ||
      !validDate(record.effective_from) || (record.effective_to !== null && record.effective_to !== undefined && (!validDate(record.effective_to) || record.effective_to <= record.effective_from)) ||
      !positiveDecimal(record.value) || record.unit !== unit ||
      !validUTC(record.first_verified_at) || !validUTC(record.last_verified_at) ||
      Date.parse(record.first_verified_at) > Date.parse(record.last_verified_at) ||
      !boundedText(record.status,64) || !boundedText(record.source_url,2048) ||
      !hashPattern.test(record.sha256 ?? '')) throw new Error('Invalid economic source observation');
  const url=new URL(record.source_url);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw new Error('Invalid economic provenance origin');
  if(kind==='electricity'){
    if(record.kind!=='industrial_retail'||!['reported_final','reported_preliminary','reported_status_unknown'].includes(record.status)||
      record.region!=='US (50 states and DC)'||!record.effective_to||
      record.source_url!=='https://www.eia.gov/electricity/monthly/xls/table_5_03.xlsx')throw new Error('Wrong electricity series');
    if(record.original_unit!=='cents/kWh'||!positiveDecimal(record.original_value)||
      !record.effective_from.endsWith('-01')||!validDate(record.published_at)||
      record.published_at<record.effective_to||record.published_at>record.first_verified_at.slice(0,10)||
      record.source_release!==record.published_at)throw new Error('Invalid electricity period or publication');
    const next=new Date(record.effective_from);
    next.setUTCMonth(next.getUTCMonth()+1);
    const original=parseDecimal(record.original_value),normalized=parseDecimal(record.value);
    if(next.toISOString().slice(0,10)!==record.effective_to||
      original.n>=1000n*original.d||normalized.n*100n*original.d!==original.n*normalized.d)
      throw new Error('Electricity unit or monthly normalization mismatch');
  }else{
    if(record.algorithm!=='BLAKE3'||!['measured','scenario'].includes(record.kind)||record.kind!==record.status||
      !boundedText(record.hardware,200)||!boundedText(record.methodology,4096)||
      !/^[1-9][0-9]{0,127}$/.test(record.numerator??'')||! /^[1-9][0-9]{0,127}$/.test(record.denominator??''))throw new Error('Wrong reference mining benchmark');
    const n=BigInt(record.numerator),d=BigInt(record.denominator),v=parseDecimal(record.value);
    const discrepancy=n*v.d-v.n*d;
    if((discrepancy<0n?-discrepancy:discrepancy)*2n*10n**18n>d*v.d)throw new Error('Benchmark ratio differs from published decimal');
    if(record.kind==='measured'){
      if(record.effective_from>record.first_verified_at.slice(0,10)||
          (record.published_at!==null&&record.published_at!==undefined&&(!validDate(record.published_at)||record.published_at<record.effective_from||record.published_at>record.first_verified_at.slice(0,10))))throw new Error('Invalid measured benchmark date');
      if(!/^[1-9][0-9]{0,19}$/.test(record.trial_count??'')||
          !positiveDecimal(record.energy_joules)||!positiveDecimal(record.elapsed_seconds)||
          !['whole_device_wall','whole_device_dc'].includes(record.power_boundary)||
          !/^[0-9a-f]{40}$/.test(record.software_revision??'')||record.methodology.length<20)throw new Error('Measured benchmark evidence incomplete');
      const seconds=parseDecimal(record.elapsed_seconds),energy=parseDecimal(record.energy_joules);
      if(seconds.n<30n*seconds.d||seconds.n>86400n*seconds.d||
        n*10n**9n<d||n>d*10n**9n||
        energy.n*10n**9n*d!==n*energy.d*BigInt(record.trial_count))throw new Error('Measured benchmark ratio differs from whole-device evidence');
    }
  }
  return record;
}
function validateHealth(health){
  if(!health||typeof health!=='object'||typeof health.fresh!=='boolean'||
    !boundedText(health.status,64)||typeof health.failures!=='string'||! /^(0|[1-9][0-9]*)$/.test(health.failures))throw new Error('Invalid economic source health');
  return health;
}
function sourceSeries(records, kind) {
  if (!Array.isArray(records) || records.length > MAX_OBSERVATIONS) throw new Error('Economic source series limit');
  return records.map(r => validateRecord(r, kind));
}
export function datasets(electricity, efficiency, origin = 'persistent') {
  if (!electricity || !efficiency || !boundedText(electricity.revision,128) || electricity.revision !== efficiency.revision || (origin==='persistent'&&!/^[1-9][0-9]*$/.test(electricity.revision))) {
    throw new Error('Economic source revisions disagree');
  }
  return {revision:electricity.revision, origin,
    electricity:sourceSeries(electricity.observations,'electricity'),
    efficiency:sourceSeries(efficiency.observations,'efficiency'),
    health:{electricity:origin==='persistent'?validateHealth(electricity.health):null,efficiency:origin==='persistent'?validateHealth(efficiency.health):null}};
}
let baselinePromise;
export async function bundledDatasets() {
  baselinePromise ??= (async () => {
    try {
      const raw = await readFile(new URL('./stats/source-baseline.json', import.meta.url));
      if (raw.length > 1_048_576) throw new Error('Baseline exceeds limit');
      const data = JSON.parse(raw);
      const revision = data.revision ?? createHash('sha256').update(raw).digest('hex');
      return datasets({revision,observations:data.electricity},{revision,observations:data.efficiency},'bundled');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return {revision:'unavailable',origin:'missing',electricity:[],efficiency:[],health:{electricity:null,efficiency:null}};
    }
  })();
  return baselinePromise;
}
export function schedules(dataset, asKnownAt = null) {
  function select(records) {
    // Revisions are selected by actual verified availability, not inferred
    // from the effective date. Last verified is health, not a new vintage.
    const byDate = new Map();
    for (const row of records) {
      if (asKnownAt && Date.parse(row.first_verified_at) > Date.parse(asKnownAt)) continue;
      const previous = byDate.get(row.effective_from);
      if (previous?.kind==='measured' && row.kind!=='measured') continue;
      if (!previous || (row.kind==='measured' && previous.kind!=='measured') || Date.parse(row.first_verified_at) > Date.parse(previous.first_verified_at) ||
          (row.first_verified_at === previous.first_verified_at && row.id > previous.id)) byDate.set(row.effective_from,row);
    }
    return [...byDate.values()].sort((a,b)=>a.effective_from.localeCompare(b.effective_from));
  }
  const normal = row => ({effectiveDate:row.effective_from,effectiveUnix:Date.parse(row.effective_from)/1000,
    observationId:row.id,status:row.status,effectiveTo:row.effective_to??null,firstVerifiedAt:row.first_verified_at,lastVerifiedAt:row.last_verified_at,sourceUrl:row.source_url});
  return {
    electricitySchedule:select(dataset.electricity).map(r=>({...normal(r),usdPerKwh:r.value,rateSource:r.series_id ?? 'EIA industrial retail'})),
    efficiencySchedule:select(dataset.efficiency).map(r=>({...normal(r),efficiencyJPerGh:r.value,algorithm:r.algorithm,
      hardwareProfile:r.hardware ?? r.series_id ?? 'declared scenario',
      ...(r.numerator && r.denominator ? {exactRatio:{numerator:r.numerator,denominator:r.denominator}} : {})})),
  };
}
// A source observation may remain usable, but a strict client must distinguish
// a stale historical observation, an unmeasured scenario and live chain state.
export function qualify(data, testnet, dataset, now = Date.now(), priced = testnet) {
  const rates = data.assumptions?.electricity_observations ?? [];
  const efficiencies = data.assumptions?.efficiency_observations ?? [];
  const latest = rates.map(r=>dataset.electricity.find(x=>x.id===r.id)).filter(Boolean);
  // Source freshness describes the selected dated observations independently
  // of whether the reward denominator or other calculation input is available.
  const observed = latest.length > 0;
  const withinAge = latest.every(r => {
    const end = Date.parse(r.effective_to ?? '');
    const verifiedAt = Date.parse(r.last_verified_at);
    return Number.isFinite(end) && now-end<=100*86400000 &&
      Number.isFinite(verifiedAt) && verifiedAt<=now && now-verifiedAt<=14*86400000;
  });
  const health=dataset.health?.electricity;
  // Persistent publisher owns live source health; a failed latest poll
  // invalidates current qualification even while the last value is retained.
  const healthCurrent=dataset.origin==='persistent'
    ? health?.fresh===true && ['current','baseline'].includes(health.status)
    : dataset.origin==='bundled' || dataset.origin==='test';
  const electricity = !observed ? 'unavailable' : withinAge && healthCurrent ? 'current' : 'stale';
  const assumptions = !efficiencies.length ? 'unavailable'
    : efficiencies.every(e=>e.status === 'measured') ? 'measured' : 'model';
  const measured=efficiencies.map(e=>dataset.efficiency.find(x=>x.id===e.id)).filter(Boolean);
  const measuredAge=measured.length>0&&measured.every(e=>{
    const effective=Date.parse(e.effective_from);return effective<=now&&now-effective<=365*86400000;
  });
  const hardware_freshness=assumptions==='unavailable'?'unavailable':assumptions==='model'?'model':
    measuredAge&&(dataset.origin!=='persistent'||(dataset.health?.efficiency?.fresh===true&&dataset.health?.efficiency?.status==='curated'))?'current':'stale';
  return {network:testnet?'testnet':'other',chain:'qualified',commercial_eligible:false,
    assumptions,electricity,hardware_freshness,source_origin:dataset.origin,reference_eligible:
      priced && electricity==='current' && (hardware_freshness==='current'||hardware_freshness==='model') &&
        data.avu_per_xpi !== null && data.usd_per_xpi !== null,
    strict_eligible:false};
}
