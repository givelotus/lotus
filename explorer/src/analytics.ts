import { ApiError, PinnedView, object, type Client, type Envelope, type ObjectValue } from './client.js';
import { nativeTicker, networkBase } from './network-base.js';
import { link, mempoolOverviewCard, node, parseMempool, type MempoolSnapshot } from './records.js';

type Area = 'stats' | 'price';
type PresetRange = '24h' | '7d' | '30d' | '90d' | 'all';
type Range = PresetRange | 'custom';
type Technical = (data: ObjectValue) => HTMLElement;
type Metric = { id: string; label: string; unit: string; current: string[]; history: string; atoms?: boolean; context?: string; explanation: string };
type DateRange = { from: string; to: string };
type Selection = { area: Area; metric: Metric; range: Range; window: string | null; note: string | null; custom?: DateRange };
type Point = { time: number; value: string | null; status: string; provisional: boolean; provenance: string };
type RangeRequest = { route: string; from: number | null; to: number | null; interval: '1h' | '1d' };

const hour = 3_600_000;
const day = 24 * hour;
const rangeLabels: Record<PresetRange, string> = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days', all: 'All available' };
const statsMetrics: readonly Metric[] = [
  { id: 'hashrate', label: 'Estimated hashrate', unit: 'H/s', current: ['hashrate_hs'], history: 'hashrate_hs', explanation: '' },
  { id: 'difficulty', label: 'Difficulty', unit: '', current: ['difficulty'], history: 'avg_difficulty', explanation: 'Current difficulty; history shows average difficulty within each time bucket.' },
  { id: 'interval', label: 'Average block interval', unit: 's', current: ['avg_block_interval_secs'], history: 'avg_block_interval_secs', explanation: 'Observed time between canonical blocks; unavailable when the interval cannot be estimated.' },
  { id: 'transactions', label: 'Transactions (excluding block rewards)', unit: 'transactions', current: ['activity', 'non_coinbase_tx_count'], history: 'non_coinbase_tx_count', explanation: 'Counts non-coinbase transactions only.' },
  { id: 'blocks', label: 'Blocks', unit: 'blocks', current: ['window_blocks'], history: 'block_count', explanation: 'Number of blocks in the current window or each historical bucket.' },
  { id: 'height', label: 'Indexed height', unit: 'blocks', current: [], history: 'through_height', explanation: 'Height at the indexed tip, or through the blocks in the historical bucket; not total block count.' },
  { id: 'supply', label: 'Spendable supply', unit: 'XPI', current: ['supply', 'circulating_atoms'], history: 'circulating_atoms', atoms: true, explanation: 'Reconciled spendable coins only where chain accounting proves them. Lost or inaccessible coins cannot be measured.' },
  { id: 'burned', label: 'Cumulative protocol burns', unit: 'XPI', current: ['supply', 'cumulative_burned_atoms'], history: 'cumulative_burned_atoms', atoms: true, explanation: 'Requires qualified cumulative accounting from genesis. Unknown is not zero.' },
  { id: 'issuance', label: 'Cumulative gross issuance', unit: 'XPI', current: ['supply', 'gross_issuance_atoms'], history: 'cumulative_issuance_atoms', atoms: true, explanation: 'Minted protocol subsidy, excluding transfers and fees; cumulative history needs genesis coverage.' },
  { id: 'period-burns', label: 'Protocol burns', unit: 'XPI', current: ['rewards', 'burned_fees_atoms'], history: 'burned_atoms', atoms: true, explanation: 'Latest block protocol burn, and amount in each time bucket, only when reconciled; not inferred from fees.' },
  { id: 'explicit_burn', label: 'Explicit native burns', unit: 'XPI', current: ['accounting', 'totals', 'explicit_burn_atoms'], history: 'explicit_burn_atoms', atoms: true, context: 'Cumulative through indexed tip', explanation: 'Current cumulative native XPI sent to provably unspendable outputs; history shows period totals. Requires qualified genesis coverage. This does not establish total protocol burns.' },
  { id: 'period-issuance', label: 'Gross issuance', unit: 'XPI', current: ['rewards', 'total_subsidy_atoms'], history: 'issuance_atoms', atoms: true, explanation: 'Latest block minted subsidy and issuance in each time bucket. Gross coinbase payout is not a substitute.' },
  { id: 'net-issuance', label: 'Net issuance', unit: 'XPI', current: ['rewards', 'net_issuance_atoms'], history: 'net_issuance_atoms', atoms: true, explanation: 'Minted subsidy less all qualified protocol burns. Unknown when either input is unavailable.' },
  { id: 'gross_payout', label: 'Gross native coinbase payout', unit: 'XPI', current: ['accounting', 'totals', 'gross_coinbase_payout_atoms'], history: 'gross_coinbase_payout_atoms', atoms: true, context: 'Cumulative through indexed tip', explanation: 'Current cumulative gross native coinbase output payouts excluding genesis, or the total per history bucket. Requires qualified genesis coverage and does not prove allocation, gross issuance or miner income.' },
  { id: 'miner', label: 'Miner reward', unit: 'XPI', current: ['rewards', 'miner_atoms'], history: 'miner_atoms', atoms: true, explanation: 'Latest verified miner allocation; not the gross payout unless allocation is proven.' },
  { id: 'foundation', label: 'Foundation reward', unit: 'XPI', current: ['rewards', 'foundation_atoms'], history: 'foundation_atoms', atoms: true, explanation: 'Only a provable foundation reward is reported; no fund or owner is inferred from the coinbase.' },
  { id: 'treasury', label: 'Treasury reward', unit: 'XPI', current: ['rewards', 'treasury_atoms'], history: 'treasury_atoms', atoms: true, explanation: 'Only a provable treasury reward allocation is reported.' },
];
const priceMetrics: readonly Metric[] = [
  { id: 'usd', label: 'USD energy-spend reference', unit: 'USD/XPI', current: ['usd_per_xpi'], history: 'usd_per_xpi', explanation: 'Estimated energy spend in US dollars per XPI using dated electricity and hardware assumptions. This is not an exchange rate.' },
  { id: 'avu', label: 'Energy-spend reference', unit: 'AVU/XPI', current: ['avu_per_xpi'], history: 'avu_per_xpi', explanation: 'Estimated energy spend per XPI; 1 AVU = 1 kWh. This is a reference, not a redemption value.' },
];
function metrics(area: Area) { return area === 'price' ? priceMetrics : statsMetrics; }
function record(value: unknown): ObjectValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : undefined;
}
function field(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((item, key) => record(item)?.[key], value);
}
function amount(value: unknown, atoms = false): string | null {
  if (typeof value !== 'string' || !/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value) || value.length > 128) return null;
  if (!atoms) return value;
  if (!/^-?(0|[1-9][0-9]*)$/.test(value)) return null;
  const exact = BigInt(value);
  const absolute = exact < 0n ? -exact : exact;
  return (exact < 0n ? '-' : '') + (absolute / 1_000_000n).toString() + '.' + (absolute % 1_000_000n).toString().padStart(6, '0');
}

// Numeric conversion is for readable estimates and plotting only. The accessible
// table and technical inputs retain the original decimal precision.
export function significant(value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  if (n === 0 && /[1-9]/.test(value)) return value; // never turn positive underflow into zero
  if (n !== 0 && (Math.abs(n) < 0.001 || Math.abs(n) >= 1e12)) {
    return n.toExponential(3).replace(/(\.\d*?[1-9])0+e/, '$1e').replace(/\.0+e/, 'e');
  }
  return new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 }).format(n);
}
function completeNativeMetric(metric: Metric, totals: ObjectValue | undefined): boolean {
  if (metric.id !== 'explicit_burn' && metric.id !== 'gross_payout') return true;
  const expected = totals?.[metric.id === 'explicit_burn' ? 'block_count' : 'priced_block_count'];
  const known = totals?.[metric.id === 'explicit_burn' ? 'burn_known_blocks' : 'payout_known_blocks'];
  return typeof expected === 'string' && /^[1-9][0-9]*$/.test(expected) && known === expected;
}
function currentValue(env: Envelope, metric: Metric) {
  if (metric.id === 'blocks' && env.data.window_blocks === '0') return null;
  if (metric.id === 'explicit_burn' || metric.id === 'gross_payout') {
    const accounting = record(env.data.accounting);
    const totals = record(accounting?.totals);
    if (accounting?.scope !== 'genesis_reconciled_native_facts' || !totals ||
      totals.block_count !== (BigInt(env.snapshot.height) + 1n).toString() ||
      totals.priced_block_count !== env.snapshot.height || !completeNativeMetric(metric, totals)) return null;
  }
  return amount(metric.id === 'height' ? env.snapshot.height : field(env.data, metric.current), metric.atoms);
}
function historyValue(row: ObjectValue | undefined, metric: Metric) {
  if (metric.id === 'explicit_burn' || metric.id === 'gross_payout') {
    const coverage = record(row?.metric_coverage);
    if (!coverage || coverage.block_count !== row?.block_count || !completeNativeMetric(metric, coverage)) return null;
  }
  return amount(row?.[metric.history], metric.atoms);
}
function metricUnit(metric: Metric): string {
  return metric.unit ? metric.unit.replaceAll('XPI', nativeTicker()) : '';
}
function metricExplanation(metric: Metric): string {
  return metric.explanation.replace(/\bXPI\b/g, nativeTicker());
}
// A hashrate is read by its prefix, so "72.26 GH/s" and not eleven digits of H/s.
// The exact figure stays in the accessible table.
const hashratePrefixes = ['k', 'M', 'G', 'T', 'P', 'E', 'Z'];
// Powers of 1000 to divide by: 3 for GH/s. A chart axis uses its maximum's step for every label.
function hashrateStep(n: number): number {
  return !Number.isFinite(n) || n < 1000 ? 0 : Math.min(Math.floor(Math.log10(n) / 3), hashratePrefixes.length);
}
function hashrateUnit(step: number): string {
  return step === 0 ? 'H/s' : hashratePrefixes[step - 1] + 'H/s';
}
export function hashrateText(value: string, step = hashrateStep(Number(value))): string {
  if (step === 0) return significant(value) + ' H/s';
  return significant(String(Number(value) / 1000 ** step)) + ' ' + hashrateUnit(step);
}
function numberWithUnit(value: string | null, metric: Metric): string {
  if (value === null) return 'Unavailable';
  const unit = metricUnit(metric);
  if (unit === 'H/s') return hashrateText(value);
  return significant(value) + (unit ? ' ' + unit : '');
}
function utc(value: unknown): string {
  if (typeof value !== 'string' || !value.endsWith('Z') || !Number.isFinite(Date.parse(value))) return 'Not reported';
  return value.replace('T', ' ').replace(/\.\d+Z$/, 'Z').replace('Z', ' UTC');
}
function utcIso(t: number): string { return new Date(t).toISOString().replace('.000Z', 'Z'); }
function routeFor(area: Area, metric: string, range: Range = '7d', window: string | null = null, custom?: DateRange) {
  const params = new URLSearchParams({ metric, range });
  if (window) params.set('window_blocks', window);
  if (range === 'custom' && custom) { params.set('from', custom.from); params.set('to', custom.to); }
  return '/' + area + '?' + params;
}
export function selectionFor(route: string): Selection {
  const url = new URL(route, 'http://local');
  const area: Area = url.pathname === '/price' ? 'price' : 'stats';
  const rawMetric = url.searchParams.get('metric');
  const rawRange = url.searchParams.get('range');
  const rawWindow = url.searchParams.get('window_blocks');
  const metric = metrics(area).find(m => m.id === rawMetric) ?? metrics(area)[0]!;
  const custom = validatedDates(url.searchParams.get('from'), url.searchParams.get('to'));
  const range: Range = rawRange === 'custom' && custom ? 'custom' : rawRange && Object.hasOwn(rangeLabels, rawRange) ? rawRange as PresetRange : '7d';
  const window = rawWindow && /^[1-9][0-9]{0,2}$/.test(rawWindow) && Number(rawWindow) <= 720 ? rawWindow : null;
  const note = (rawMetric !== null && rawMetric !== metric.id) || (rawRange !== null && rawRange !== range) || (rawWindow !== null && window === null)
    ? 'An unsupported chart option was ignored. Choose a metric, range or supported current window.' : null;
  return { area, metric, range, window, note, ...(range === 'custom' && custom ? { custom } : {}) };
}
export function rangeRequest(selection: Selection, now = Date.now()): RangeRequest {
  const interval = selection.range === '24h' ? '1h' : '1d';
  const step = interval === '1h' ? hour : day;
  const to = selection.custom ? dateBound(selection.custom.to)! : Math.floor(now / step) * step + step;
  const n = selection.range === '24h' ? 24 : selection.range === 'all' || selection.range === 'custom' ? null : Number(selection.range.slice(0, -1));
  const from = selection.custom ? dateBound(selection.custom.from)! : n === null ? null : to - n * step;
  const params = new URLSearchParams({ interval, page_size: '100' });
  if (from !== null) {
    params.set('from', interval === '1d' ? utcIso(from).slice(0, 10) : utcIso(from));
    params.set('to', interval === '1d' ? utcIso(to).slice(0, 10) : utcIso(to));
  }
  return { route: '/' + selection.area + '/history?' + params, from, to: from === null ? null : to, interval };
}
function dateBound(value: unknown): number | null {
  if (typeof value !== 'string' || value.slice(0,4)<'1970' || value.slice(0,4)>'2200' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:00:00(?:\.000)?Z)?$/.test(value)) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) && (value.length === 10 ? utcIso(t).slice(0, 10) === value : utcIso(t) === value.replace('.000Z', 'Z')) ? t : null;
}
function validatedDates(from: unknown, to: unknown): DateRange | null {
  if (typeof from !== 'string' || typeof to !== 'string' || from.length !== 10 || to.length !== 10) return null;
  const start = dateBound(from);
  const end = dateBound(to);
  return start !== null && end !== null && start < end && end - start <= 366 * day ? { from, to } : null;
}
function networkNotice(env?: Envelope): string {
  const qualification = record(env?.data.qualification);
  const profile = document.querySelector('.network-label')?.textContent ?? '';
  if (qualification?.network === 'testnet' || /testnet/i.test(profile)) {
    return 'Lotus testnet · Reference only · No real-money use. Not a market price.';
  }
  return 'Reference only · Not a market price or redemption promise.' +
    (qualification?.chain === 'qualified' ? '' : ' Network qualification not reported.');
}
function card(label: string, value: string, detail: string, route: string, exact?: string | null) {
  const a = link(route, '');
  a.className = 'analytics-card';
  const title = node('span', label);
  title.className = 'analytics-card-title';
  const main = node('strong', value);
  main.className = 'analytics-card-value';
  if (exact) main.title = exact;
  const hint = node('span', detail);
  hint.className = 'analytics-card-detail';
  a.append(title, main, hint);
  return a;
}
function panel(title: string) {
  const section = node('section');
  section.className = 'analytics-panel';
  section.setAttribute('aria-label', title);
  const content = node('div');
  section.append(node('h3', title), content);
  return { section, content };
}
function statusText(text: string) {
  const p = node('p', text);
  p.className = 'analytics-state';
  p.setAttribute('role', 'status');
  p.setAttribute('aria-live', 'polite');
  return p;
}
// Loads one panel. A later call replaces an unfinished one. With `refresh`, the
// previous result stays in place (dimmed) until the new one arrives, so the page
// keeps its height and the reader keeps their place.
function independent(target: HTMLElement, signal: AbortSignal, task: (signal: AbortSignal) => Promise<HTMLElement[]>): (refresh?: boolean) => Promise<void> {
  let current: AbortController | undefined;
  const live = statusText('Loading…');
  const content = node('div');
  target.replaceChildren(live, content);
  return function load(refresh = false): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    current?.abort();
    const own = current = new AbortController();
    const run = AbortSignal.any([signal, own.signal]);
    live.classList.toggle('visually-hidden', refresh);
    live.textContent = 'Loading…';
    content.setAttribute('aria-busy', 'true');
    if (!refresh) content.replaceChildren();
    return task(run).then(elements => {
      if (!run.aborted) {
        live.classList.add('visually-hidden');
        live.textContent = 'Observation loaded.';
        content.replaceChildren(...elements);
      }
    }).catch(error => {
      if (run.aborted) return;
      live.classList.remove('visually-hidden');
      live.textContent = error instanceof ApiError && error.status === 409
        ? 'The indexed snapshot or data revision changed. Reload this panel for a fresh observation.'
        : error instanceof ApiError && error.status === 503
          ? 'Temporarily unavailable. Other network metrics may still be available.'
          : 'Unable to load this observation. No values are assumed.';
      const retry = node('button', 'Retry') as HTMLButtonElement;
      retry.type = 'button';
      retry.addEventListener('click', () => { void load(); });
      content.replaceChildren(retry);
    }).finally(() => {
      if (!run.aborted) content.removeAttribute('aria-busy');
    });
  };
}
function infoTip(label: string, bodyNodes: (string | HTMLElement)[]) {
  const wrap = node('details');
  wrap.className = 'analytics-info-tip';
  const btn = node('summary', '?');
  btn.setAttribute('aria-label', label);
  btn.title = label;
  const body = node('div');
  body.className = 'analytics-info-body';
  for (const item of bodyNodes) {
    body.append(typeof item === 'string' ? node('p', item) : item);
  }
  wrap.append(btn, body);
  return wrap;
}

function sourceStatus(env: Envelope): HTMLElement[] {
  const data = env.data;
  const assumptions = record(data.assumptions);
  const q = record(data.qualification);
  const basis = assumptions?.reward_basis;
  const provenance = [
    q?.chain === 'qualified' ? 'Qualified chain observation.' : 'Chain qualification status not reported.',
    q?.assumptions === 'measured' ? (q.hardware_freshness==='stale'?'Measured hardware input is stale.':'Measured hardware input.') : q?.assumptions === 'model' ? 'Declared hardware model; not measured Lotus fleet efficiency.' : 'Hardware verification status not reported or unavailable.',
    q?.source_origin === 'bundled' ? 'Bundled verified baseline; not a live provider poll.' : q?.source_origin === 'persistent' ? 'Persistent source history.' : '',
    q?.electricity === 'current' ? 'Electricity source current at last verification.' : q?.electricity === 'stale' ? 'Electricity source is stale.' : 'Electricity source freshness unverified or unavailable.',
    q?.strict_eligible === false || q?.reference_eligible === false ? 'Reference is not qualified for strict consumers.' : '',
    basis === 'native_coinbase_payout' ? 'Uses gross coinbase payout; miner allocation unavailable.' : basis === 'verified_miner_reward' ? 'Uses verified miner reward.' : 'Reward basis not reported.',
  ].filter(Boolean).join(' ');
  const source = node('p', provenance);
  source.className = 'analytics-source-line';
  const rate = assumptions?.rate_source;
  const effective = assumptions?.rate_effective_date;
  if (typeof rate === 'string') source.append(document.createTextNode(' Electricity: ' + rate + (typeof effective === 'string' ? ' (effective ' + effective + ')' : '') + (assumptions?.rate_carried_forward===true?' — latest prior reported period.':'.')));
  const metaRow = node('div');
  metaRow.className = 'analytics-meta-row';
  const observed = node('span', 'Observed ' + utc(data.observed_at) + ' · Through block ' + env.snapshot.height + '.');
  observed.className = 'analytics-observed';
  const methodApi = node('a', 'Versioned methodology API') as HTMLAnchorElement;
  methodApi.href = networkBase() + '/api/v1/explorer/oracle/methodology';
  metaRow.append(observed, infoTip('Methodology and source notes', [source, methodApi]));
  return [metaRow];
}
let scrollChartIntoView = false;

function currentCards(env: Envelope, area: Area, selection?: Selection, chartTarget?: HTMLElement) {
  const grid = node('div');
  grid.className = 'analytics-grid';
  const selectedMetrics = area === 'price' ? priceMetrics : statsMetrics.filter(m => ['hashrate','difficulty','interval','transactions','supply','burned','issuance','net-issuance','period-burns','explicit_burn','gross_payout','miner','foundation'].includes(m.id));
  for (const metric of selectedMetrics) {
    const value = currentValue(env, metric);
    const window = metric.context ?? (metric.current[0] === 'rewards' ? 'Latest block' : metric.current[0] === 'supply' ? 'Through indexed tip' : metric.id === 'difficulty' ? 'Indexed tip' : 'Current window');
    const isActive = selection?.metric.id === metric.id;
    const item = card(metric.label, numberWithUnit(value, metric), value === null ? 'Not established by this source' : area === 'price' ? metric.id === 'avu' ? '1 AVU = 1 kWh · View chart' : 'Estimate · View chart' : window + ' · View chart',
      routeFor(area, metric.id, selection?.range, selection?.window, selection?.custom), value);
    if (selection && chartTarget) {
      if (isActive) item.setAttribute('aria-current', 'true');
      item.addEventListener('click', event => {
        if (isActive) {
          event.preventDefault();
          chartTarget.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          scrollChartIntoView = true;
        }
      });
    }
    grid.append(item);
  }
  return grid;
}

export function networkAnalytics(client: Client, signal: AbortSignal, blockEnvelope: Envelope, blocks: ObjectValue[], onMempool?: (mempool: MempoolSnapshot | null) => void) {
  const price = panel(nativeTicker() + ' energy-spend reference');
  const stats = panel('Network metrics');
  const grid = node('div');
  grid.className = 'analytics-grid';
  grid.append(card('Indexed height', new Intl.NumberFormat('en-US').format(BigInt(blockEnvelope.snapshot.height)), 'Canonical index · View history', routeFor('stats', 'height')));
  const latest = blocks[0];
  if (latest) {
    const time = typeof latest.time === 'string' ? Number(latest.time) * 1000 : NaN;
    grid.append(card('Latest block', Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? utc(utcIso(time)) : 'Timestamp unavailable', 'View block details', '/blocks/' + latest.block_id));
    const total = blocks.reduce((sum, block) => sum + BigInt(String(block.tx_count)), 0n);
    grid.append(card('Transactions in latest ' + (blocks.length === 1 ? 'block' : blocks.length + ' blocks'), new Intl.NumberFormat('en-US').format(total), 'Includes block rewards · View recent blocks', '/blocks'));
  }
  const warning = node('p', networkNotice());
  warning.className = 'analytics-warning';
  price.section.insertBefore(warning, price.content);
  price.content.append(statusText('Loading reference…'));
  stats.content.append(statusText('Loading metrics…'));
  const startPrice = independent(price.content, signal, async () => {
    const env = await new PinnedView(client, signal).get('/price');
    signal.throwIfAborted();
    warning.textContent = networkNotice(env);
    return [currentCards(env, 'price'), ...sourceStatus(env), link('/price', 'View method, assumptions and charts')];
  });
  const startStats = independent(stats.content, signal, async () => {
    const env = await new PinnedView(client, signal).get('/stats');
    const mempool = parseMempool(env.data.mempool);
    grid.querySelector('[data-mempool-overview="true"]')?.remove();
    if (mempool) grid.prepend(mempoolOverviewCard(mempool));
    onMempool?.(mempool);
    const windowLabel = typeof env.data.window_blocks === 'string' && env.data.window_blocks !== '0'
      ? env.data.window_blocks + '-block window'
      : 'unpinned explorer (oracle disabled)';
    return [node('p', 'Observed ' + utc(env.data.observed_at) + ' · Through block ' + env.snapshot.height + ' · ' + windowLabel + '. Missing values are not zero.'), currentCards(env, 'stats'), link('/stats', 'View all network and accounting metrics')];
  });
  const freshness = node('p');
  freshness.append(link('/status', 'Index status'));
  return { elements: [price.section, grid, freshness, stats.section], start: () => Promise.all([startPrice(), startStats()]).then(() => {}) };
}

function chartOptions(selection: Selection) {
  const controls = node('div');
  controls.className = 'analytics-controls';
  const metricField = node('div');
  metricField.className = 'analytics-metric-field';
  const label = node('label', 'Metric') as HTMLLabelElement;
  const select = node('select') as HTMLSelectElement;
  select.id = 'analytics-metric-select';
  label.htmlFor = select.id;
  for (const metric of metrics(selection.area)) {
    const option = node('option', metric.label) as HTMLOptionElement;
    option.value = metric.id;
    select.append(option);
  }
  select.value = selection.metric.id;
  select.addEventListener('change', () => { location.hash = routeFor(selection.area, select.value, selection.range, selection.window, selection.custom); });
  metricField.append(label, select);
  const ranges = node('nav');
  ranges.className = 'analytics-ranges';
  ranges.setAttribute('aria-label', 'Chart time range');
  for (const [range, name] of Object.entries(rangeLabels) as [PresetRange, string][]) {
    const item = link(routeFor(selection.area, selection.metric.id, range, selection.window), name);
    if (selection.range === range) item.setAttribute('aria-current', 'page');
    ranges.append(item);
  }
  const dates = node('div');
  dates.className = 'analytics-custom-dates';
  const form = node('form') as HTMLFormElement;
  form.className = 'history-dates analytics-dates-inline';
  let edited = false;
  const field = (text: string) => {
    const dateLabel = node('label', text);
    const input = node('input') as HTMLInputElement;
    input.type = 'date'; input.required = true;
    input.addEventListener('input', () => { edited = true; });
    dateLabel.append(input);
    form.append(dateLabel);
    return input;
  };
  const from = field('From (UTC)');
  const to = field('To (UTC, exclusive)');
  // The date inputs show the UTC days of the range on the chart, so applying
  // them unchanged keeps the same days. Until the reader edits them.
  const showDates = (start: number, end: number) => {
    if (edited) return;
    from.value = utcIso(Math.floor(start / day) * day).slice(0, 10);
    to.value = utcIso(Math.ceil(end / day) * day).slice(0, 10);
  };
  const requested = rangeRequest(selection);
  const defaultTo = Math.floor(Date.now() / day) * day + day;
  showDates(requested.from ?? defaultTo - 7 * day, requested.to ?? defaultTo);
  const apply = node('button', 'Apply dates') as HTMLButtonElement;
  apply.type = 'submit';
  const validation = statusText('');
  form.append(apply, validation);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const chosen = validatedDates(from.value, to.value);
    if (!chosen) { validation.textContent = 'Choose a UTC date range between 1970 and 2200, of 1–366 days, with the end date after the start.'; return; }
    validation.textContent = '';
    location.hash = routeFor(selection.area, selection.metric.id, 'custom', selection.window, chosen);
  });
  dates.append(form);
  controls.append(metricField, ranges, dates);
  if (selection.note) controls.append(statusText(selection.note));
  return { controls, showDates };
}
// "2026-12-22 07:00 UTC" for hourly charts, "2026-12-22" for daily ones.
function rangeText(series: Series): string {
  const at = (t: number) => series.interval === '1h' ? utcIso(t).slice(0, 16).replace('T', ' ') : utcIso(t).slice(0, 10);
  return 'UTC range: ' + at(series.from) + ' to ' + at(series.to) + (series.interval === '1h' ? ' UTC' : '') + ' (end exclusive)';
}

type Series = { points: Point[]; notes: string; anchor: Envelope; from: number; to: number; interval: '1h' | '1d' };
async function fetchSeries(client: Client, signal: AbortSignal, selection: Selection, now = Date.now()): Promise<Series> {
  const query = rangeRequest(selection, now);
  const pinned = new PinnedView(client, signal);
  const rows: ObjectValue[] = [];
  const seen = new Set<string>();
  let env = await pinned.get(query.route);
  const first = env;
  const coverage = record(first.data.history_coverage);
  const step = query.interval === '1h' ? hour : day;
  const from = dateBound(coverage?.from) ?? query.from;
  const to = dateBound(coverage?.to) ?? query.to;
  if (from === null || to === null || from >= to || from % step !== 0 || to % step !== 0 || (to - from) / step > (query.interval === '1h' ? 168 : 366)) {
    throw new Error('History range or coverage is not established.');
  }
  if ((query.from !== null && from !== query.from) || (query.to !== null && to !== query.to)) throw new Error('History response changed the requested range.');
  for (let page = 0; ; page++) {
    // Public API may shrink pages to keep long source provenance under
    // 256KiB. The date and row bounds remain hard; allow a bounded number
    // of adaptive continuations rather than assuming 100 rows per page.
    if (page >= 16 || !Array.isArray(env.data.items)) throw new Error('History page bound exceeded.');
    if (JSON.stringify(env.data.history_coverage) !== JSON.stringify(first.data.history_coverage) ||
      env.data.dataset_revision !== first.data.dataset_revision || env.data.history_revision !== first.data.history_revision) throw new ApiError(409, 'stale_snapshot', 'History revision changed.');
    rows.push(...env.data.items.map(object));
    if (rows.length > 366) throw new Error('History row bound exceeded.');
    const cursor = env.data.next_cursor;
    if (cursor === null && env.data.exhausted === true) break;
    if (typeof cursor !== 'string' || env.data.exhausted !== false || env.data.items.length===0 || seen.has(cursor)) throw new Error('Invalid history continuation.');
    seen.add(cursor);
    const url = new URL(query.route, 'http://local');
    url.searchParams.set('cursor', cursor);
    env = await pinned.get(url.pathname + url.search);
  }
  const byTime = new Map<number, ObjectValue>();
  for (const row of rows) {
    const time = dateBound(row.bucket_start);
    if (time === null || time < from || time >= to || time % step !== 0 || byTime.has(time)) throw new Error('Invalid or duplicated history bucket.');
    byTime.set(time, row);
  }
  const points: Point[] = [];
  for (let time = from; time < to; time += step) {
    const row = byTime.get(time);
    const value = historyValue(row, selection.metric);
    const provisional = row?.provisional === true || time + step > now;
    const status = !row ? 'No observation returned' : value === null ? 'Metric unavailable' : provisional ? 'Provisional' : row.provisional === false && (coverage?.complete === true || coverage?.chain_complete === true) ? 'Reported' : 'Coverage not established';
    const rate = amount(row?.usd_per_kwh);
    const hardware = amount(row?.efficiency_j_per_gh);
    const basis = row?.reward_basis;
    const provenance = selection.area === 'price' && row ? [
      rate !== null ? 'Electricity: ' + rate + ' USD/kWh' + (typeof row.rate_effective_date==='string'?' · effective '+row.rate_effective_date:'') + (row.rate_carried_forward===true?' · carried-forward prior period':'') + (row.rate_source_status==='reported_preliminary'?' · preliminary EIA rate':row.rate_source_status==='reported_final'?' · final EIA rate':'') + '.' : 'Electricity input unavailable.',
      hardware !== null ? 'Hardware: ' + hardware + ' J per billion Lotus trials' + (row.energy_assumption_status==='scenario'?' · declared scenario':row.energy_assumption_status==='measured'?' · measured device':'') + '.' : 'Hardware input unavailable.',
      basis === 'native_coinbase_payout' ? 'Gross coinbase basis.' : basis === 'verified_miner_reward' ? 'Verified miner reward basis.' : '',
    ].filter(Boolean).join(' ') : '';
    points.push({ time, value, status, provisional, provenance });
  }
  const reason = coverage?.reason === 'history_unavailable' ? ' Long-range index is unavailable.' :
    coverage?.reason === 'catching_up' ? ' The history index is catching up.' :
    coverage?.reason === 'recent_window' ? ' Only recent indexed blocks are available.' :
    typeof coverage?.reason === 'string' && coverage.reason.length <= 300 && coverage.reason.includes(' ') ? ' ' + coverage.reason : '';
  const notes = coverage?.complete === true ? 'Source reports complete coverage for the requested range; blank metrics remain unknown.' :
    coverage?.complete === false ? 'Partial history coverage. Missing buckets and unavailable metrics are not zero.' + reason :
      'History range completeness is not reported. Missing buckets and unavailable metrics are not zero.';
  return { points, notes, anchor: first, from, to, interval: query.interval };
}

const svgNs = 'http://www.w3.org/2000/svg';
function svgPart(tag: string, attrs: Record<string, string | number>) {
  const el = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}
function bucketLabel(point: Point, interval: Series['interval']) {
  return interval === '1h' ? utcIso(point.time).slice(0, 16).replace('T', ' ') + ' UTC' : utcIso(point.time).slice(0, 10);
}
function exactTable(series: Series, metric: Metric) {
  const details = node('details');
  details.className = 'analytics-table-details';
  const table = node('table') as HTMLTableElement;
  table.className = 'analytics-table';
  const unit = metricUnit(metric);
  table.createCaption().textContent = metric.label + (unit ? ' (' + unit + ')' : '') + ' · UTC';
  const headers = table.createTHead().insertRow();
  for (const name of [series.interval === '1h' ? 'Hour' : 'Date', 'Exact value', 'Status']) {
    const th = node('th', name) as HTMLTableCellElement;
    th.scope = 'col';
    headers.append(th);
  }
  const body = table.createTBody();
  for (const point of series.points) {
    const row = body.insertRow();
    const th = node('th', bucketLabel(point, series.interval)) as HTMLTableCellElement;
    th.scope = 'row';
    row.append(th);
    row.insertCell().textContent = point.value ?? 'Unavailable';
    const status = row.insertCell();
    status.textContent = point.status;
    if (point.provenance) status.append(node('p', point.provenance));
  }
  details.append(node('summary', 'View exact data table (' + series.points.length + ' buckets)'), table);
  return details;
}
function chart(series: Series, metric: Metric) {
  const root = node('div');
  root.className = 'analytics-chart';
  const valid = series.points.map(p => p.value === null ? null : Number(p.value)).filter((n): n is number => n !== null && Number.isFinite(n));
  if (valid.length === 0) {
    root.append(node('p', 'No available ' + metric.label.toLowerCase() + ' observations in this range.'), exactTable(series, metric));
    return root;
  }
  const min = Math.min(0, ...valid);
  const highest = Math.max(0, ...valid);
  const max = highest === min ? min + 1 : highest;
  const span = max - min;
  const width = 600, height = 180;
  const x = (i: number) => 6 + i / Math.max(1, series.points.length - 1) * (width - 12);
  const y = (n: number) => height - 6 - (n - min) / span * (height - 12);
  const plot = svgPart('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': metric.label + ' · time series; use slider or exact data table for values.', preserveAspectRatio: 'none' });
  for (const n of [min, (min + max) / 2, max]) plot.append(svgPart('line', { x1: 0, x2: width, y1: y(n), y2: y(n), class: 'analytics-gridline' }));
  let path = '', last: Point | undefined;
  series.points.forEach((p, i) => {
    const number = p.value === null ? NaN : Number(p.value);
    if (!Number.isFinite(number)) {
      last = undefined;
      return;
    }
    path += (last ? ' L ' : ' M ') + x(i) + ' ' + y(number);
    last = p;
  });
  plot.append(svgPart('path', { d: path, class: 'analytics-series-line' }));
  series.points.forEach((p, i) => {
    if (p.value === null || !Number.isFinite(Number(p.value))) return;
    plot.append(svgPart('circle', { cx: x(i), cy: y(Number(p.value)), r: p.provisional ? 4 : 2.6, class: p.provisional ? 'analytics-provisional-dot' : 'analytics-dot' }));
  });
  const cursor = svgPart('line', { x1: 0, x2: 0, y1: 0, y2: height, class: 'analytics-cursor' });
  plot.append(cursor);
  const layout = node('div');
  layout.className = 'analytics-plot';
  const axis = node('div');
  axis.className = 'analytics-axis';
  const hashrate = metricUnit(metric) === 'H/s';
  const step = hashrate ? hashrateStep(Math.max(Math.abs(max), Math.abs(min))) : 0;
  for (const n of [max, (max + min) / 2, min]) axis.append(node('span', hashrate ? hashrateText(String(n), step) : significant(String(n))));
  const dates = node('div');
  dates.className = 'analytics-axis-dates';
  for (const i of [0, Math.floor((series.points.length - 1) / 2), series.points.length - 1]) {
    const point = series.points[i]!;
    const label = series.interval === '1h' ? utcIso(point.time).slice(11, 16) : utcIso(point.time).slice(5, 10);
    dates.append(node('span', label));
  }
  const picker = node('label', 'Inspect chart point') as HTMLLabelElement;
  picker.className = 'analytics-slider';
  const slider = node('input') as HTMLInputElement;
  slider.type = 'range';
  slider.min = '0'; slider.max = String(series.points.length - 1); slider.step = '1';
  slider.value = String(series.points.reduce((last, p, i) => p.value === null ? last : i, 0));
  const selected = node('div');
  selected.className = 'analytics-selected analytics-meta-row';
  selected.setAttribute('aria-live', 'polite');
  function update() {
    const i = Number(slider.value);
    const point = series.points[i]!;
    const unit = metricUnit(metric);
    const description = bucketLabel(point, series.interval) + ' · ' + (point.value === null ? 'Unavailable' : point.value + (unit ? ' ' + unit : '')) + ' · ' + point.status;
    const compact = node('span', bucketLabel(point, series.interval) + ' · ' + (point.value === null ? 'Unavailable' : numberWithUnit(point.value, metric)) + ' · ' + point.status);
    if (point.value !== null) compact.title = point.value + (unit ? ' ' + unit : '');
    selected.replaceChildren(compact);
    if (point.provenance) selected.append(infoTip('Point provenance notes', [point.provenance]));
    slider.setAttribute('aria-valuetext', description);
    cursor.setAttribute('x1', String(x(i)));
    cursor.setAttribute('x2', String(x(i)));
  }
  slider.addEventListener('input', update);
  picker.append(slider);
  update();
  // The date labels and the slider sit in the plot's own column, so the slider
  // spans the plot and its thumb lines up with the point it selects.
  layout.append(axis, plot, dates, picker);
  const legend = node('p', 'UTC · ' + (hashrate ? hashrateUnit(step) : metricUnit(metric) || 'Difficulty') + ' · Gaps are missing values; hollow points are provisional.');
  legend.className = 'analytics-legend';
  root.append(layout, selected, legend, exactTable(series, metric));
  return root;
}

function fact(label: string, value: string) {
  const item = node('div');
  item.className = 'analytics-card analytics-fact';
  const title = node('span', label);
  title.className = 'analytics-card-title';
  const main = node('strong', value);
  main.className = 'analytics-card-value';
  item.append(title, main);
  return item;
}

/**
 * The chart page for one metric. `navigate` moves it to another metric or range
 * of the same area in place: the current panel and the chart reload where they
 * are, without rebuilding the page. It returns false for a route it cannot
 * show, which the caller then loads from scratch.
 */
export function analyticsDetail(route: string, client: Client, signal: AbortSignal, technical: Technical) {
  let selection = selectionFor(route);
  const current = panel(selection.area === 'price' ? 'Current energy-spend reference' : 'Current network statistics');
  const history = panel('');
  const historyTitle = history.section.querySelector('h3')!;
  const description = node('p');
  // Only the price area carries an intro: its reference-only notice.
  const intro = selection.area === 'price' ? node('p', networkNotice()) : null;
  if (intro) intro.className = 'analytics-warning';
  // Keep controls present and preserve current route even if an independent request fails.
  current.content.append(statusText('Loading…'));
  history.content.append(statusText('Loading…'));
  const startCurrent = independent(current.content, signal, async run => {
    const shown = selection;
    const query = shown.window ? '?window_blocks=' + shown.window : '';
    const env = await new PinnedView(client, run).get('/' + shown.area + query);
    if (intro) intro.textContent = networkNotice(env);
    const value = currentValue(env, shown.metric);
    const hero = node('div');
    hero.className = 'analytics-hero';
    const heroLabel = node('span', shown.metric.label);
    heroLabel.className = 'analytics-hero-label';
    const heroValue = node('strong', numberWithUnit(value, shown.metric));
    heroValue.className = 'analytics-hero-value';
    if (value !== null) heroValue.title = value;
    hero.append(heroLabel, heroValue);
    if (shown.metric.context) {
      const context = node('span', shown.metric.context + '.');
      context.className = 'analytics-hero-context';
      hero.append(context);
    }
    const details = node('details');
    details.append(node('summary', shown.area === 'price' ? 'Method, assumptions and exact inputs' : 'Technical details and exact amounts'));
    if (shown.area === 'price') details.append(node('p', `Expected complete nonce trials ÷ 1 billion × the applicable joules per billion trials gives estimated energy in joules. Divide by 3,600,000 for kWh, and by qualified ${nativeTicker()} reward or gross coinbase payout for AVU/${nativeTicker()}. Applying the corresponding dated USD/kWh rate gives the USD reference. A gross payout is not a measured miner reward; neither estimate is a market price.`));
    details.append(technical(env.data), node('h4', 'Canonical snapshot'), technical(env.snapshot), node('h4', 'Index coverage'), technical(env.coverage));
    const windowLabel = typeof env.data.window_blocks === 'string' && env.data.window_blocks !== '0'
      ? env.data.window_blocks + '-block window'
      : 'unpinned explorer (oracle disabled)';
    let summary: HTMLElement[];
    if (shown.area === 'price') summary = [...sourceStatus(env), currentCards(env, shown.area, shown, history.section)];
    else {
      const facts = node('div');
      facts.className = 'analytics-grid analytics-facts';
      facts.append(fact('Observed', utc(env.data.observed_at)), fact('Through block', env.snapshot.height), fact('Window', windowLabel));
      summary = [facts];
    }
    if (shown.area === 'price') {
      const method = node('a', 'Versioned methodology API') as HTMLAnchorElement;
      method.href = networkBase() + '/api/v1/explorer/oracle/methodology';
      details.append(method);
    }
    return [hero, ...summary, details];
  });
  let options = chartOptions(selection);
  const startHistory = independent(history.content, signal, async run => {
    const shown = selection, shownOptions = options;
    const series = await fetchSeries(client, run, shown);
    run.throwIfAborted();
    shownOptions.showDates(series.from, series.to);
    const note = shown.range === 'all' ? 'All available in the latest bounded range (up to 366 days). ' : '';
    const vintage = series.anchor.data.mode === 'revised' ? ' Uses revised source observations, not necessarily what was known at the time.' :
      series.anchor.data.mode === 'as_known' ? ' Uses observations verified as of ' + utc(series.anchor.data.as_known_at) + '.' : '';
    const provenance = node('details');
    provenance.append(node('summary', 'History coverage and source revisions'));
    const historyCoverage = record(series.anchor.data.history_coverage);
    if (historyCoverage) provenance.append(technical(historyCoverage));
    const health=record(series.anchor.data.source_health);
    if (health) provenance.append(node('h4','Current source health (separate from historical applicability)'),technical(health));
    const revisions = node('dl');
    for (const [label, value] of [['History revision', series.anchor.data.history_revision], ['Dataset revision', series.anchor.data.dataset_revision]]) {
      revisions.append(node('dt', String(label)), node('dd', typeof value === 'string' ? value : 'Not reported'));
    }
    provenance.append(revisions, technical(series.anchor.snapshot));
    const metaRow = node('div');
    metaRow.className = 'analytics-meta-row';
    const rangeSummary = node('span', note + rangeText(series) + ' · Through block ' + series.anchor.snapshot.height + '.');
    rangeSummary.className = 'analytics-observed';
    metaRow.append(rangeSummary, infoTip('Coverage and revision notes', [series.notes + vintage, 'History snapshot: indexed through block ' + series.anchor.snapshot.height + '.']));
    if (scrollChartIntoView) {
      scrollChartIntoView = false;
      queueMicrotask(() => history.section.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
    return [metaRow, chart(series, shown.metric), provenance];
  });
  const label = () => {
    historyTitle.textContent = selection.metric.label + ' history';
    history.section.setAttribute('aria-label', historyTitle.textContent);
    description.textContent = metricExplanation(selection.metric);
    description.hidden = description.textContent === '';
  };
  label();
  history.section.insertBefore(description, history.content);
  history.section.insertBefore(options.controls, history.content);
  return {
    elements: [...(intro ? [intro] : []), current.section, history.section],
    start: () => Promise.all([startCurrent(), startHistory()]).then(() => {}),
    navigate(next: string): boolean {
      const chosen = selectionFor(next);
      if (signal.aborted || chosen.area !== selection.area) return false;
      const currentChanged = chosen.metric.id !== selection.metric.id || chosen.window !== selection.window;
      selection = chosen;
      label();
      const replaced = chartOptions(selection);
      // Keep keyboard focus on the same control across the rebuild.
      const active = document.activeElement as HTMLElement | null;
      const focused = active && options.controls.contains(active) ? active : null;
      options.controls.replaceWith(replaced.controls);
      options = replaced;
      if (focused) {
        const same = focused.id ? replaced.controls.querySelector<HTMLElement>('#' + focused.id)
          : Array.from(replaced.controls.querySelectorAll<HTMLElement>(focused.tagName)).find(el => el.textContent === focused.textContent);
        same?.focus();
      }
      if (currentChanged) void startCurrent(true);
      void startHistory(true);
      return true;
    },
  };
}
