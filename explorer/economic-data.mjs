// Bounded trusted-origin adapter. The database remains responsible for
// source qualification, transactional observations and durable chain history;
// Explorer verifies returned identity, shape and exact numeric units again.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const MAX_OBSERVATIONS = 1200;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const decimal = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const hashPattern = /^[a-f0-9]{64}$/;
export function validDate(s) {
  return typeof s === 'string' && datePattern.test(s) &&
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
  if (!record || typeof record !== 'object' || !boundedText(record.id,128) ||
      !validDate(record.effective_from) || (record.effective_to != null && (!validDate(record.effective_to) || record.effective_to <= record.effective_from)) ||
      !positiveDecimal(record.value) || record.unit !== unit ||
      !validUTC(record.first_verified_at) || !validUTC(record.last_verified_at) ||
      Date.parse(record.first_verified_at) > Date.parse(record.last_verified_at) ||
      !boundedText(record.status,64) || !boundedText(record.source_url,1024) ||
      !hashPattern.test(record.sha256 ?? '')) throw new Error('Invalid economic source observation');
  if (kind === 'efficiency' && record.algorithm !== 'BLAKE3') throw new Error('Wrong reference mining algorithm');
  return record;
}
function sourceSeries(records, kind) {
  if (!Array.isArray(records) || records.length > MAX_OBSERVATIONS) throw new Error('Economic source series limit');
  return records.map(r => validateRecord(r, kind));
}
export function datasets(electricity, efficiency, origin = 'persistent') {
  if (!electricity || !efficiency || !boundedText(electricity.revision,128) || electricity.revision !== efficiency.revision) {
    throw new Error('Economic source revisions disagree');
  }
  return {revision:electricity.revision, origin,
    electricity:sourceSeries(electricity.observations,'electricity'),
    efficiency:sourceSeries(efficiency.observations,'efficiency'),
    health:{electricity:electricity.health ?? null,efficiency:efficiency.health ?? null}};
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
      if (!previous || Date.parse(row.first_verified_at) > Date.parse(previous.first_verified_at) ||
          (row.first_verified_at === previous.first_verified_at && row.id > previous.id)) byDate.set(row.effective_from,row);
    }
    return [...byDate.values()].sort((a,b)=>a.effective_from.localeCompare(b.effective_from));
  }
  const normal = row => ({effectiveDate:row.effective_from,effectiveUnix:Date.parse(row.effective_from)/1000,
    observationId:row.id,status:row.status});
  return {
    electricitySchedule:select(dataset.electricity).map(r=>({...normal(r),usdPerKwh:r.value,rateSource:r.series_id ?? 'EIA industrial retail'})),
    efficiencySchedule:select(dataset.efficiency).map(r=>({...normal(r),efficiencyJPerGh:r.value,algorithm:r.algorithm,
      hardwareProfile:r.hardware ?? r.series_id ?? 'declared scenario',
      ...(r.numerator && r.denominator ? {exactRatio:{numerator:r.numerator,denominator:r.denominator}} : {})})),
  };
}
// A source observation may remain usable, but a strict client must distinguish
// a stale historical observation, an unmeasured scenario and live chain state.
export function qualify(data, testnet, dataset, now = Date.now()) {
  const rates = data.assumptions?.electricity_observations ?? [];
  const efficiencies = data.assumptions?.efficiency_observations ?? [];
  const latest = rates.map(r=>dataset.electricity.find(x=>x.id===r.id)).filter(Boolean);
  const observed = latest.length > 0;
  // Monthly EIA publication typically follows the measured period by ~2
  // months. A 120-day threshold is deliberately explicit, not a market quote.
  const electricity = !observed ? 'unavailable' : latest.every(r =>
    now - Date.parse(r.effective_from) <= 120 * 86400000 &&
    now - Date.parse(r.last_verified_at) <= 45 * 86400000) ? 'current' : 'stale';
  const assumptions = !efficiencies.length ? 'unavailable'
    : efficiencies.every(e=>e.status === 'measured') ? 'measured' : 'model';
  return {network:testnet?'testnet':'other',chain:'qualified',commercial_eligible:false,
    assumptions,electricity,source_origin:dataset.origin,reference_eligible:
      testnet && data.avu_per_xpi !== null && data.usd_per_xpi !== null,
    strict_eligible:false};
}
