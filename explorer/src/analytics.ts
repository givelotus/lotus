import { ApiError, PinnedView, anySignal, movedOn, object, type Client, type Envelope, type ObjectValue } from './client.js';
import { nativeTicker, networkBase } from './network-base.js';
import { MAX_BLOCK_POINTS, TARGET_BLOCK_INTERVAL_SECS } from './oracle.js';
import { link, mempoolOverviewCard, node, parseMempool, type MempoolSnapshot } from './records.js';

type Area = 'stats' | 'price';
type PresetRange = '24h' | '7d' | '30d' | '90d' | 'all';
type Range = PresetRange | 'custom';
type Metric = { id: string; label: string; unit: string; current: string[]; history: string; atoms?: boolean; context?: string; perBlock?: boolean; now?: string; note?: string };
type DateRange = { from: string; to: string };
type Selection = { area: Area; metric: Metric; range: Range; window: string | null; note: string | null; custom?: DateRange };
// `now` names the current value where the chart shows something else, and `note`
// says what a value counts.
// Counts are per hour or day. A metric of the blocks themselves (`perBlock`) is
// drawn at their own times instead.
type Interval = '1h' | '1d' | 'block';
type RangeRequest = { route: string; from: number | null; to: number | null; interval: Interval };

const hour = 3_600_000;
const day = 24 * hour;
const rangeLabels: Record<PresetRange, string> = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days', all: 'All available' };
const statsMetrics: readonly Metric[] = [
  { id: 'hashrate', label: 'Estimated hashrate', unit: 'H/s', current: ['hashrate_hs'], history: 'hashrate_hs', perBlock: true },
  { id: 'difficulty', label: 'Difficulty', unit: '', current: ['difficulty'], history: 'avg_difficulty', perBlock: true },
  { id: 'interval', label: 'Average block interval', unit: 's', current: ['avg_block_interval_secs'], history: 'avg_block_interval_secs', perBlock: true },
  { id: 'transactions', label: 'Transactions (excluding block rewards)', unit: 'transactions', current: ['activity', 'non_coinbase_tx_count'], history: 'non_coinbase_tx_count' },
  { id: 'blocks', label: 'Blocks', unit: 'blocks', current: ['window_blocks'], history: 'block_count' },
  { id: 'height', label: 'Indexed height', unit: 'blocks', current: [], history: 'through_height' },
  { id: 'supply', label: 'Supply', unit: 'XPI', current: ['supply', 'circulating_atoms'], history: 'circulating_atoms', atoms: true, note: 'Includes block rewards that cannot be spent yet' },
  { id: 'burned', label: 'Protocol burns, total', unit: 'XPI', current: ['supply', 'cumulative_burned_atoms'], history: 'cumulative_burned_atoms', atoms: true },
  { id: 'issuance', label: 'Cumulative gross issuance', unit: 'XPI', current: ['supply', 'gross_issuance_atoms'], history: 'cumulative_issuance_atoms', atoms: true },
  { id: 'block-issuance', label: 'Issuance per block', unit: 'XPI', current: ['rewards', 'total_subsidy_atoms'], history: 'avg_issuance_atoms', atoms: true, perBlock: true, now: 'Issuance, latest block' },
  { id: 'period-burns', label: 'Protocol burns per hour or day', unit: 'XPI', current: ['rewards', 'burned_fees_atoms'], history: 'burned_atoms', atoms: true, now: 'Protocol burns, latest block' },
  { id: 'explicit_burn', label: 'Explicit native burns', unit: 'XPI', current: ['accounting', 'totals', 'explicit_burn_atoms'], history: 'explicit_burn_atoms', atoms: true, context: 'Cumulative through indexed tip' },
  { id: 'period-issuance', label: 'Gross issuance per hour or day', unit: 'XPI', current: ['rewards', 'total_subsidy_atoms'], history: 'issuance_atoms', atoms: true, now: 'Gross issuance, latest block' },
  { id: 'net-issuance', label: 'Net issuance per hour or day', unit: 'XPI', current: ['rewards', 'net_issuance_atoms'], history: 'net_issuance_atoms', atoms: true, now: 'Net issuance, latest block' },
  { id: 'gross_payout', label: 'Gross native coinbase payout', unit: 'XPI', current: ['accounting', 'totals', 'gross_coinbase_payout_atoms'], history: 'gross_coinbase_payout_atoms', atoms: true, context: 'Cumulative through indexed tip' },
  { id: 'miner', label: 'Miner reward per block', unit: 'XPI', current: ['rewards', 'miner_atoms'], history: 'avg_miner_atoms', atoms: true, perBlock: true, now: 'Miner reward, latest block' },
  { id: 'treasury', label: 'Treasury share per block', unit: 'XPI', current: ['rewards', 'treasury_atoms'], history: 'avg_treasury_atoms', atoms: true, perBlock: true, now: 'Treasury share, latest block' },
];
const blockIssuance = statsMetrics.find(m => m.id === 'block-issuance')!;
const priceMetrics: readonly Metric[] = [
  { id: 'usd', label: 'USD energy-spend reference', unit: 'USD/XPI', current: ['usd_per_xpi'], history: 'usd_per_xpi' },
  { id: 'avu', label: 'Energy-spend reference', unit: 'AVU/XPI', current: ['avu_per_xpi'], history: 'avu_per_xpi' },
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
  if (n !== 0 && (Math.abs(n) < 1e-9 || Math.abs(n) >= 1e12)) {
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
/** The block a supply or reward value belongs to; it can trail the newest block by a few seconds. */
function moneyBlock(env: Envelope, metric: Metric): string | null {
  if (metric.current[0] !== 'supply' && metric.current[0] !== 'rewards') return null;
  const supply = metric.current[0] === 'supply';
  const height = field(env.data, supply ? ['supply', 'through_height'] : ['rewards', 'height']);
  return typeof height !== 'string' ? supply ? 'Through indexed tip' : 'Latest block' : (supply ? 'Through block ' : 'Block ') + height;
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
// A hashrate is read by its prefix, so "72.26 GH/s" and not eleven digits of H/s.
// The exact figure stays in the accessible table.
const hashratePrefixes = ['k', 'M', 'G', 'T', 'P', 'E', 'Z'];
// Powers of 1000 to divide by: 3 for GH/s. A chart axis uses its maximum's step for every label.
function hashrateStep(n: number): number {
  return !Number.isFinite(n) || n < 1000 ? 0 : Math.min(Math.floor(Math.log10(n) / 3), hashratePrefixes.length);
}
export function hashrateText(value: string, step = hashrateStep(Number(value))): string {
  if (step === 0) return significant(value) + ' H/s';
  return significant(String(Number(value) / 1000 ** step)) + ' ' + hashratePrefixes[step - 1] + 'H/s';
}
function numberWithUnit(value: string | null, metric: Metric): string {
  if (value === null) return 'Unavailable';
  const unit = metricUnit(metric);
  if (unit === 'H/s') return hashrateText(value);
  if (unit === 's') return durationText(Number(value));
  return significant(value) + (unit ? ' ' + unit : '');
}
function utc(value: unknown): string {
  if (typeof value !== 'string' || !value.endsWith('Z') || !Number.isFinite(Date.parse(value))) return 'Not reported';
  return value.replace('T', ' ').replace(/\.\d+Z$/, 'Z').replace('Z', ' UTC');
}
function utcIso(t: number): string { return new Date(t).toISOString().replace('.000Z', 'Z'); }
/** The chart page of one network metric, as the overview's tiles link to it. */
export function statsChart(metric: string, range: PresetRange = '7d'): string { return routeFor('stats', metric, range); }
function routeFor(area: Area, metric: string, range: Range = '7d', window: string | null = null, custom?: DateRange) {
  return '/' + area + '?' + rangeParams({ metric, range }, window, custom);
}
function rangeParams(params: { metric?: string; range: Range }, window: string | null, custom?: DateRange): URLSearchParams {
  const query = new URLSearchParams(params);
  if (window) query.set('window_blocks', window);
  if (params.range === 'custom' && custom) { query.set('from', custom.from); query.set('to', custom.to); }
  return query;
}
/** The route of a metric's own chart page, with the same range as `routeFor`. */
function chartRoute(_area: Area, metric: string, range: Range = '7d', window: string | null = null, custom?: DateRange) {
  return '/charts/' + metric + '?' + rangeParams({ range }, window, custom);
}
/** A link to a client route on this page's own network. */
function pageLink(path: string, text: string): HTMLAnchorElement {
  const a = node('a', text) as HTMLAnchorElement;
  a.href = networkBase() + path;
  return a;
}
const blockChartTitles = { 'block-time': 'Block time', 'block-transactions': 'Transactions per block' } as const;
type BlockChartId = keyof typeof blockChartTitles;
function chartId(route: string): string | undefined {
  return new URL(route, 'http://local').pathname.match(/^\/charts\/([^/]+)$/)?.[1];
}
function blockChartId(route: string): BlockChartId | null {
  const id = chartId(route);
  return id && Object.hasOwn(blockChartTitles, id) ? id as BlockChartId : null;
}
/**
 * The title of a `/charts/<id>` page and the page its chart comes from, at the
 * same range; null for an unknown chart.
 */
export function chartInfo(route: string): { title: string; back: string; backLabel: string } | null {
  const perBlock = blockChartId(route);
  if (perBlock) return { title: blockChartTitles[perBlock], back: '/', backLabel: 'Network overview' };
  const { area, metric, range, window, custom } = selectionFor(route);
  if (metric.id !== chartId(route)) return null;
  const back = routeFor(area, metric.id, range, window, custom);
  return area === 'price'
    ? { title: metric.label, back: back.replace('/price', '/economics'), backLabel: 'Economics' }
    : { title: metric.label, back, backLabel: 'Network statistics' };
}
export function selectionFor(route: string): Selection {
  const url = new URL(route, 'http://local');
  const ownChart = chartId(route);
  const area: Area = url.pathname === '/price' || priceMetrics.some(m => m.id === ownChart) ? 'price' : 'stats';
  const rawMetric = ownChart ?? url.searchParams.get('metric');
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
  const step = selection.range === '24h' ? hour : day;
  const interval = selection.metric.perBlock ? 'block' : step === hour ? '1h' : '1d';
  const to = selection.custom ? dateBound(selection.custom.to)! : Math.floor(now / step) * step + step;
  const n = selection.range === '24h' ? 24 : selection.range === 'all' || selection.range === 'custom' ? null : Number(selection.range.slice(0, -1));
  const from = selection.custom ? dateBound(selection.custom.from)! : n === null ? null : to - n * step;
  const params = new URLSearchParams({ interval, page_size: String(interval === 'block' ? MAX_BLOCK_POINTS : 100) });
  if (from !== null) {
    params.set('from', step === day ? utcIso(from).slice(0, 10) : utcIso(from));
    params.set('to', step === day ? utcIso(to).slice(0, 10) : utcIso(to));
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
    return 'Lotus testnet · No real-money use. Not a market price.';
  }
  return 'Not a market price.';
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
// keeps its height and the reader keeps their place. A panel that a new block
// interrupts is read once more.
function independent(target: HTMLElement, signal: AbortSignal, task: (signal: AbortSignal) => Promise<HTMLElement[]>): (refresh?: boolean) => Promise<void> {
  let current: AbortController | undefined;
  const live = statusText('Loading…');
  const content = node('div');
  target.replaceChildren(live, content);
  return function load(refresh = false): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    current?.abort();
    const own = current = new AbortController();
    const run = anySignal([signal, own.signal]);
    live.classList.toggle('visually-hidden', refresh && content.hasChildNodes());
    live.textContent = 'Loading…';
    content.setAttribute('aria-busy', 'true');
    if (!refresh) content.replaceChildren();
    return task(run).catch(error => {
      if (run.aborted || !movedOn(error)) throw error;
      return task(run);
    }).then(elements => {
      if (!run.aborted) {
        live.classList.add('visually-hidden');
        live.textContent = 'Observation loaded.';
        content.replaceChildren(...elements);
      }
    }).catch(error => {
      if (run.aborted) return;
      live.classList.remove('visually-hidden');
      live.textContent = movedOn(error)
        ? 'The indexed snapshot or data revision changed. Reload this panel for a fresh observation.'
        : error instanceof ApiError && error.status === 503
          ? 'Temporarily unavailable.'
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

/** Published rate series by the name the API gives them. */
const rateNames: Readonly<Record<string, string>> = { 'EIA-EPM-5.3-US-industrial-monthly': 'the U.S. industrial average (EIA)' };
/** "Counts 1/2 of the block payout." from a reported share basis, else ''. */
function shareBasis(owner: ObjectValue | undefined): string {
  const share = record(owner?.reward_share);
  return owner?.reward_basis === 'native_coinbase_payout_share' && typeof share?.numerator === 'string' && typeof share.denominator === 'string'
    ? 'Counts ' + share.numerator + '/' + share.denominator + ' of the block payout.' : '';
}
// What the estimate rests on, and anything wrong with it. The API has every field.
function sourceStatus(env: Envelope): HTMLElement[] {
  const data = env.data;
  const assumptions = record(data.assumptions);
  const q = record(data.qualification);
  const rate = amount(assumptions?.usd_per_kwh), source = assumptions?.rate_source, month = assumptions?.rate_effective_date;
  const line = node('p', [
    rate === null ? 'No electricity price is available.'
      : 'Electricity at $' + rate + ' per kWh' + (typeof source === 'string' ? ', ' + (rateNames[source] ?? source) : '') + (typeof month === 'string' ? ' for ' + month.slice(0, 7) : '') + '.',
    q?.electricity === 'current' ? '' : q?.electricity === 'stale' ? 'That price is out of date.' : 'It is not known if that price is up to date.',
    q?.assumptions === 'measured' ? 'Power use is measured' + (q.hardware_freshness === 'stale' ? ', but the measurement is out of date.' : '.') : q?.assumptions === 'model' ? 'Power use is assumed, not measured.' : 'Power use is not verified.',
    assumptions?.reward_basis === 'verified_miner_reward' ? 'Counts what miners were paid.' : shareBasis(assumptions) || 'The reward it counts is not reported.',
    q?.chain === 'qualified' ? '' : 'The chain data is not verified.',
    'Block ' + env.snapshot.height + ', ' + utc(data.observed_at) + '.',
  ].filter(Boolean).join(' ') + ' ');
  line.className = 'analytics-source-line';
  const methodApi = node('a', 'Method (API)') as HTMLAnchorElement;
  methodApi.href = networkBase() + '/api/v1/explorer/oracle/methodology';
  line.append(methodApi);
  return [line];
}
let scrollChartIntoView = false;

// The overview's own tiles have hashrate, difficulty, block interval and height.
// Supply stands for the gross issuance and the coinbase payout, which are the same
// figure before burns; all three have charts on the statistics page.
const overviewTitles: Readonly<Record<string, string>> = {
  supply: 'Supply', transactions: 'Transactions', 'net-issuance': 'New coins', miner: 'To the miner', treasury: 'To the treasury',
  'period-burns': 'Burned', burned: 'Burned in total', explicit_burn: 'Burned on purpose',
};
/** "1.474B XPI": large amounts read at a glance, the exact one is the title. */
function glance(value: string, metric: Metric): string {
  return metric.atoms && Math.abs(Number(value)) >= 1e6
    ? new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 4 }).format(Number(value)) + ' ' + metricUnit(metric)
    : numberWithUnit(value, metric);
}
function statsCards(env: Envelope): HTMLElement {
  const grid = node('div');
  grid.className = 'analytics-grid analytics-grid--stats';
  const blocks = env.data.window_blocks;
  for (const [id, title] of Object.entries(overviewTitles)) {
    const metric = statsMetrics.find(m => m.id === id)!;
    const value = currentValue(env, metric);
    if (value === null && id === 'explicit_burn') continue; // the node does not report it yet
    const detail = id === 'transactions' ? typeof blocks === 'string' && blocks !== '0' ? 'last ' + blocks + ' blocks' : ''
      : id === 'explicit_burn' ? 'all blocks' : (moneyBlock(env, metric) ?? '').replace(/^Block/, 'block').replace(/^Through/, 'through').replace(/^Latest/, 'latest');
    grid.append(card(title, value === null ? 'Unavailable' : glance(value, metric).replace(/ transactions?$/, ''), detail, routeFor('stats', id), value));
  }
  return grid;
}
function priceCards(env: Envelope, selection?: Selection, chartTarget?: HTMLElement) {
  const grid = node('div');
  grid.className = 'analytics-grid';
  for (const metric of priceMetrics) {
    const value = currentValue(env, metric);
    const isActive = selection?.metric.id === metric.id;
    const item = card(metric.label, numberWithUnit(value, metric), metric.id === 'avu' ? '1 AVU = 1 kWh' : 'Estimate',
      routeFor('price', metric.id, selection?.range, selection?.window, selection?.custom), value);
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

export function networkAnalytics(client: Client, signal: AbortSignal, onMempool?: (mempool: MempoolSnapshot | null) => void, onStats?: (stats: Envelope) => void) {
  const price = panel(nativeTicker() + ' energy-spend reference');
  const stats = panel('Network metrics');
  const grid = node('div');
  grid.className = 'overview-mempool';
  const warning = node('p', networkNotice());
  warning.className = 'analytics-warning';
  price.section.insertBefore(warning, price.content);
  price.content.append(statusText('Loading reference…'));
  stats.content.append(statusText('Loading metrics…'));
  const startPrice = independent(price.content, signal, async () => {
    const env = await new PinnedView(client, signal).get('/price');
    signal.throwIfAborted();
    warning.textContent = networkNotice(env);
    const [source] = sourceStatus(env);
    source!.append(' · ', link('/price', 'How this is worked out'));
    return [priceCards(env), source!];
  });
  const startStats = independent(stats.content, signal, async () => {
    const env = await new PinnedView(client, signal).get('/stats');
    const mempool = parseMempool(env.data.mempool);
    grid.querySelector('[data-mempool-overview="true"]')?.remove();
    if (mempool) grid.prepend(mempoolOverviewCard(mempool));
    onMempool?.(mempool);
    onStats?.(env);
    const note = node('p', 'Supply includes block rewards that cannot be spent yet. ');
    note.className = 'analytics-source-line';
    note.append(link('/stats', 'All statistics'));
    return [statsCards(env), note];
  });
  return { elements: [stats.section, price.section, grid], start: () => Promise.all([startPrice(), startStats()]).then(() => {}) };
}

// The range controls of a chart. A metric's own page (`ownPage`) has no metric
// menu, and its ranges stay on that page.
function chartOptions(selection: Selection, ownPage: boolean) {
  const routeTo = ownPage ? chartRoute : routeFor;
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
    const item = link(routeTo(selection.area, selection.metric.id, range, selection.window), name);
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
    location.hash = routeTo(selection.area, selection.metric.id, 'custom', selection.window, chosen);
  });
  dates.append(form);
  if (!ownPage) controls.append(metricField);
  controls.append(ranges, dates);
  if (selection.note) controls.append(statusText(selection.note));
  return { controls, showDates };
}
// "2026-12-22 07:00 UTC" for a range of hours, "2026-12-22" for one of days.
function rangeText(series: Series): string {
  const hours = series.interval === '1h' || series.from % day !== 0 || series.to % day !== 0;
  const at = (t: number) => hours ? utcIso(t).slice(0, 16).replace('T', ' ') : utcIso(t).slice(0, 10);
  return 'UTC range: ' + at(series.from) + ' to ' + at(series.to) + (hours ? ' UTC' : '') + ' (end exclusive)';
}

type Series = { points: ChartPoint[]; rows: ObjectValue[]; anchor: Envelope; from: number; to: number; interval: Interval; axis?: [number, number] };
async function fetchSeries(client: Client, signal: AbortSignal, selection: Selection, now = Date.now()): Promise<Series> {
  const query = rangeRequest(selection, now);
  const pinned = new PinnedView(client, signal);
  const rows: ObjectValue[] = [];
  const seen = new Set<string>();
  let env = await pinned.get(query.route);
  const first = env;
  const coverage = record(first.data.history_coverage);
  const step = query.interval === '1d' ? day : hour;
  const from = dateBound(coverage?.from) ?? query.from;
  const to = dateBound(coverage?.to) ?? query.to;
  if (from === null || to === null || from >= to || from % step !== 0 || to % step !== 0 || to - from > (query.interval === '1h' ? 7 : 366) * day) {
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
    if (rows.length > (query.interval === 'block' ? MAX_BLOCK_POINTS : 366)) throw new Error('History row bound exceeded.');
    const cursor = env.data.next_cursor;
    if (cursor === null && env.data.exhausted === true) break;
    if (typeof cursor !== 'string' || env.data.exhausted !== false || env.data.items.length===0 || seen.has(cursor)) throw new Error('Invalid history continuation.');
    seen.add(cursor);
    const url = new URL(query.route, 'http://local');
    url.searchParams.set('cursor', cursor);
    env = await pinned.get(url.pathname + url.search);
  }
  const series = { rows, anchor: first, from, to, interval: query.interval };
  if (query.interval === 'block') return { ...series, ...blockSeries(rows, selection.metric, from, to, coverage?.timestamp_from, now) };
  const byTime = new Map<number, ObjectValue>();
  for (const row of rows) {
    const time = dateBound(row.bucket_start);
    if (time === null || time < from || time >= to || time % step !== 0 || byTime.has(time)) throw new Error('Invalid or duplicated history bucket.');
    byTime.set(time, row);
  }
  const points: ChartPoint[] = [];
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
      basis === 'native_coinbase_payout_share' ? shareBasis(row) : basis === 'verified_miner_reward' ? 'Verified miner reward basis.' : '',
    ].filter(Boolean).join(' ') : '';
    const label = step === hour ? utcIso(time).slice(0, 16).replace('T', ' ') + ' UTC' : utcIso(time).slice(0, 10);
    points.push({ key: label, label, tick: step === hour ? label.slice(11, 16) : label.slice(5), value, status, provisional, provenance });
  }
  return { ...series, points };
}
// The blocks of a range at their own times, in time order: timestamps can go
// backwards from one block to the next. The axis leaves out the time before the
// chain's first block and after now.
function blockSeries(rows: ObjectValue[], metric: Metric, from: number, to: number, chainStart: unknown, now: number): { points: ChartPoint[]; axis: [number, number] } {
  const timed = rows.map(row => ({ row, time: Number(row.time) * 1000 })).sort((a, b) => a.time - b.time || Number(a.row.through_height) - Number(b.row.through_height));
  if (timed.some(p => p.time < from || p.time >= to)) throw new Error('Block outside the requested range.');
  const start = typeof chainStart === 'string' ? Math.max(from, Number(chainStart) * 1000) : from;
  const end = Math.max(Math.min(to, now), timed.at(-1)?.time ?? 0);
  const points = timed.map(({ row, time }): ChartPoint => {
    const height = String(row.through_height), at = blockTimeText(String(row.time));
    return {
      key: row.from_height === height ? height : String(row.from_height) + ' to ' + height, path: '/block/' + height,
      label: 'Block ' + height + ' · ' + at.replace(/:\d\d UTC$/, ' UTC'), tick: '', value: historyValue(row, metric), status: at.replace(/ UTC$/, ''),
      provisional: false, provenance: '', detail: metric === blockIssuance ? payoutText(row) : '', at: end > start ? (time - start) / (end - start) : 1,
    };
  });
  return { points, axis: [start, end] };
}
// Who a point's blocks paid, where every one's split is known.
function payoutText(row: ObjectValue): string {
  const miner = amount(row.avg_miner_atoms, true), treasury = amount(row.avg_treasury_atoms, true);
  return miner === null || treasury === null ? '' : 'miner ' + glance(miner, blockIssuance) + ', treasury ' + glance(treasury, blockIssuance);
}
// What a point of a per-block chart stands for, in one or two sentences.
function pointText(metric: Metric, rows: ObjectValue[]): string {
  const size = Number(rows.at(-1)?.block_count);
  if (!size) return '';
  const each = size === 1 ? 'Each point is one block, at that block’s time' : 'Each point covers ' + size + ' blocks in a row, at the time of the last one';
  const value = metric.id === 'hashrate' ? 'Hashrate is the work of the day of blocks up to that time, divided by the time they took.' + (rows.some(row => row.hashrate_hs === null) ? ' Blocks without a full day before them have no estimate.' : '')
    : metric.id === 'interval' ? (size === 1 ? 'The interval is the time since the block before it.' : 'The interval is their average.')
      : size === 1 ? '' : metric.atoms ? 'The amount is their average.' : 'The difficulty is their average.';
  return (each + '. ' + value).trim();
}

const svgNs = 'http://www.w3.org/2000/svg';
function svgPart(tag: string, attrs: Record<string, string | number>) {
  const el = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}
// One plotted value. `key` heads its table row (linked to `path`), `label`
// names it in the readout and `tick` is its short axis label. `at` places it on a
// time axis, from 0 to 1; without it the points are evenly spaced. `detail` follows
// the value in the readout.
type ChartPoint = { key: string; path?: string; label: string; tick: string; value: string | null; status: string; provisional: boolean; provenance: string; at?: number; detail?: string };
// `fit` sets the value axis around the data instead of from zero.
type ChartSpec = {
  name: string; unit: string; keyHeader: string; valueHeader: string; statusHeader: string; inspect: string; empty: string;
  text: (value: string) => string; cell?: (value: string) => string; axis: (n: number, max: number) => string;
  bars?: boolean; reference?: number; ticks?: string[]; fit?: boolean;
};
function metricSpec(metric: Metric, { interval, axis }: Series): ChartSpec {
  const unit = metricUnit(metric);
  const perBlock = interval === 'block';
  return {
    name: metric.label, unit, keyHeader: perBlock ? 'Block' : interval === '1h' ? 'Hour' : 'Date', valueHeader: 'Value', statusHeader: perBlock ? 'Time (UTC)' : 'Status', inspect: 'Inspect chart point',
    empty: 'No available ' + metric.label.toLowerCase() + ' observations in this range.',
    text: value => numberWithUnit(value, metric),
    axis: (n, max) => unit === 'H/s' ? hashrateText(String(n), hashrateStep(max)) : unit === 's' ? durationText(n) : significant(String(n)),
    ...(axis ? { ticks: axisTicks(...axis) } : {}),
    // Issuance and its shares move a little from block to block, which an axis from zero hides.
    ...(perBlock && metric.atoms ? { fit: true, axis: (n: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(n) } : {}),
  };
}
/** The labels at the start, middle and end of a time axis. */
function axisTicks(start: number, end: number): string[] {
  return [start, (start + end) / 2, end].map(t => end - start <= 2 * day ? utcIso(t).slice(11, 16) : utcIso(t).slice(5, 10));
}
/**
 * Round limits just outside `low` and `high`, an even number of round steps apart
 * so that the middle is round too. A single value gets steps of about 1% of it.
 */
export function fitAxis(low: number, high: number): [number, number] {
  const rough = high > low ? (high - low) / 4 : high / 100 || 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find(m => m * power >= rough * (1 - 1e-9))! * power;
  let from = Math.max(0, Math.ceil(low / step) - 1);
  let to = Math.floor(high / step) + 1;
  // An odd count gets one more step on the side with less room.
  if ((to - from) % 2) {
    if (from > 0 && low - from * step < to * step - high) from--;
    else to++;
  }
  return [Number((from * step).toPrecision(12)), Number((to * step).toPrecision(12))];
}
// Every value of a chart, newest first: the readable value, then the exact one
// where the readable one is rounded or in other units.
function valueTable(points: ChartPoint[], spec: ChartSpec) {
  const table = node('table') as HTMLTableElement;
  table.className = 'analytics-table';
  table.createCaption().textContent = spec.name + (spec.unit && !spec.name.toLowerCase().startsWith(spec.unit) ? ' (' + spec.unit + ')' : '') + ' · UTC';
  const headers = table.createTHead().insertRow();
  for (const name of [spec.keyHeader, spec.valueHeader, spec.statusHeader]) {
    const th = node('th', name) as HTMLTableCellElement;
    th.scope = 'col';
    headers.append(th);
  }
  const body = table.createTBody();
  for (const point of [...points].reverse()) {
    const row = body.insertRow();
    const th = node('th') as HTMLTableCellElement;
    th.scope = 'row';
    th.append(point.path ? pageLink(point.path, point.key) : point.key);
    row.append(th);
    const value = row.insertCell();
    const readable = point.value === null ? 'Unavailable' : (spec.cell ?? spec.text)(point.value);
    value.append(node('span', readable));
    if (point.value !== null && readable.replaceAll(',', '').split(' ')[0] !== point.value) {
      const exact = node('span', point.value + (spec.unit ? ' ' + spec.unit : ''));
      exact.className = 'analytics-exact';
      value.append(' ', exact);
    }
    row.insertCell().textContent = point.status;
    // What a value was worked out from takes the full width under it.
    if (point.provenance) {
      const basis = body.insertRow();
      basis.className = 'analytics-basis';
      const cell = basis.insertCell();
      cell.colSpan = 3;
      cell.textContent = point.provenance;
    }
  }
  return table;
}
// Draws a line (time series) or bars (one per block), with a slider to inspect
// each point.
function plotChart(points: ChartPoint[], spec: ChartSpec) {
  const root = node('div');
  root.className = 'analytics-chart';
  // Only points with a value can be selected; empty buckets are only in the table.
  const known = points.flatMap((p, i) => p.value !== null && Number.isFinite(Number(p.value)) ? [i] : []);
  const valid = known.map(i => Number(points[i]!.value));
  if (valid.length === 0) {
    root.append(node('p', spec.empty));
    return root;
  }
  const lowest = Math.min(0, ...valid);
  const highest = Math.max(0, ...valid, spec.reference ?? 0);
  const [min, max] = spec.fit ? fitAxis(Math.min(...valid), Math.max(...valid)) : [lowest, highest === lowest ? lowest + 1 : highest];
  const span = max - min;
  const width = 600, height = 180;
  const n = points.length;
  // Bars keep a margin of half a bar so the outermost ones are not clipped.
  const barWidth = spec.bars ? Math.min(48, (width - 12) / n * 0.72) : 0;
  const pad = spec.bars ? Math.max(6, barWidth / 2 + 1) : 6;
  const x = (i: number) => n === 1 && spec.bars ? width / 2 : pad + (points[i]!.at ?? i / Math.max(1, n - 1)) * (width - 2 * pad);
  const y = (v: number) => height - 6 - (v - min) / span * (height - 12);
  const plot = svgPart('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  for (const v of [min, (min + max) / 2, max]) plot.append(svgPart('line', { x1: 0, x2: width, y1: y(v), y2: y(v), class: 'analytics-gridline' }));
  if (spec.bars) {
    points.forEach((p, i) => {
      const v = p.value === null ? NaN : Number(p.value);
      if (!Number.isFinite(v)) return;
      const top = Math.min(y(v), y(0)), bottom = Math.max(y(v), y(0));
      plot.append(svgPart('rect', { x: x(i) - barWidth / 2, y: top, width: barWidth, height: Math.max(1, bottom - top), class: 'analytics-bar' }));
    });
  } else {
    // One line from each known point straight to the next, across empty buckets.
    const path = known.map((i, k) => (k ? ' L ' : 'M ') + x(i) + ' ' + y(Number(points[i]!.value))).join('');
    plot.append(svgPart('path', { d: path, class: 'analytics-series-line' }));
    // Dots closer together than their own size would only thicken the line.
    if (known.length <= 180) points.forEach((p, i) => {
      if (p.value === null || !Number.isFinite(Number(p.value))) return;
      // A round-capped stroke of no length: a circle however the plot is stretched.
      const dot = (name: string) => plot.append(svgPart('path', { d: 'M ' + x(i) + ' ' + y(Number(p.value)) + ' h .001', class: name }));
      dot(p.provisional ? 'analytics-provisional-dot' : 'analytics-dot');
      if (p.provisional) dot('analytics-provisional-core');
    });
  }
  if (spec.reference !== undefined) {
    const ry = y(spec.reference);
    plot.append(svgPart('line', { x1: 0, x2: width, y1: ry, y2: ry, class: 'analytics-reference' }));
  }
  const cursor = svgPart('line', { x1: 0, x2: 0, y1: 0, y2: height, class: 'analytics-cursor', visibility: 'hidden' });
  plot.append(cursor);
  const layout = node('div');
  layout.className = 'analytics-plot';
  const axis = node('div');
  axis.className = 'analytics-axis';
  const scale = Math.max(Math.abs(max), Math.abs(min));
  for (const v of [max, (max + min) / 2, min]) axis.append(node('span', spec.axis(v, scale)));
  const dates = node('div');
  dates.className = 'analytics-axis-dates';
  const ticks = spec.ticks ?? [...new Set([0, Math.floor((n - 1) / 2), n - 1])].map(i => points[i]!.tick);
  for (const tick of ticks) dates.append(node('span', tick));
  // Pointer, touch and arrow keys select the nearest point with a value; a
  // popup at the point shows its time and value.
  const area = node('div');
  area.className = 'analytics-plot-area';
  area.tabIndex = 0;
  area.setAttribute('role', 'slider');
  area.setAttribute('aria-label', spec.inspect);
  area.setAttribute('aria-valuemin', '0');
  area.setAttribute('aria-valuemax', String(n - 1));
  const popup = node('div');
  popup.className = 'analytics-popup';
  popup.hidden = true;
  area.append(plot, popup);
  let current = known.at(-1)!;
  let hovering = false;
  function select(i: number) {
    current = i;
    const point = points[i]!;
    const exact = point.value + (spec.unit ? ' ' + spec.unit : ''), detail = point.detail ? ' · ' + point.detail : '';
    popup.textContent = point.label + ' · ' + spec.text(point.value!) + detail;
    popup.title = exact;
    const left = x(i) / width * 100;
    // Shifted back by the same share of its own width, the popup stays inside
    // the plot at every point and every window width.
    popup.style.left = left + '%';
    popup.style.setProperty('--shift', -left + '%');
    const top = y(Number(point.value)) / height * 100;
    popup.style.top = top + '%';
    popup.dataset.below = String(top < 30);
    area.setAttribute('aria-valuenow', String(i));
    area.setAttribute('aria-valuetext', point.label + ' · ' + exact + detail + ' · ' + point.status);
    cursor.setAttribute('x1', String(x(i)));
    cursor.setAttribute('x2', String(x(i)));
  }
  function show(visible: boolean) {
    popup.hidden = !visible;
    cursor.setAttribute('visibility', visible ? 'visible' : 'hidden');
  }
  function nearest(clientX: number): number {
    const box = plot.getBoundingClientRect();
    const at = box.width > 0 ? (clientX - box.left) / box.width * width : x(current);
    return known.reduce((best, i) => Math.abs(x(i) - at) < Math.abs(x(best) - at) ? i : best, known[0]!);
  }
  const point = (event: PointerEvent) => { hovering = true; select(nearest(event.clientX)); show(true); };
  area.addEventListener('pointermove', point);
  area.addEventListener('pointerdown', point);
  area.addEventListener('pointerleave', () => { hovering = false; if (document.activeElement !== area) show(false); });
  area.addEventListener('focus', () => { select(current); show(true); });
  area.addEventListener('blur', () => { if (!hovering) show(false); });
  area.addEventListener('keydown', event => {
    const k = known.indexOf(current);
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? known[Math.max(0, k - 1)]
      : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? known[Math.min(known.length - 1, k + 1)]
        : event.key === 'Home' ? known[0] : event.key === 'End' ? known.at(-1) : undefined;
    if (next === undefined) return;
    event.preventDefault();
    select(next);
    show(true);
  });
  select(current);
  layout.append(axis, area, dates);
  root.append(layout);
  return root;
}

// "45s", "2m 5s", "3h 54m", "1d 6h".
export function durationText(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'Unavailable';
  const sign = seconds < 0 ? '-' : '';
  const s = Math.round(Math.abs(seconds));
  if (s < 60) return sign + s + 's';
  if (s < 3600) return sign + Math.floor(s / 60) + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '');
  if (s < 86400) return sign + Math.floor(s / 3600) + 'h' + (Math.floor(s / 60) % 60 ? ' ' + Math.floor(s / 60) % 60 + 'm' : '');
  return sign + Math.floor(s / 86400) + 'd' + (Math.floor(s / 3600) % 24 ? ' ' + Math.floor(s / 3600) % 24 + 'h' : '');
}
function blockTimeText(seconds: string): string {
  const t = Number(seconds) * 1000;
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? utc(utcIso(t)) : seconds + ' Unix seconds';
}
// A per-block bar chart of some blocks (any order): the seconds since the
// previous block, with the target interval marked, or the transactions in each
// block. The oldest block has no previous block here to measure from.
function blockChart(id: BlockChartId, blocks: ObjectValue[]): { points: ChartPoint[]; spec: ChartSpec } {
  const asc = [...blocks].sort((a, b) => Number(a.height) - Number(b.height));
  const point = (b: ObjectValue, value: string | null): ChartPoint => ({
    key: String(b.height), path: '/block/' + String(b.block_id), label: 'Block ' + String(b.height), tick: String(b.height), value,
    status: blockTimeText(String(b.time)).replace(/ UTC$/, ''), provisional: false, provenance: '',
  });
  const base = { name: blockChartTitles[id], keyHeader: 'Block', statusHeader: 'Time (UTC)', bars: true } as const;
  if (id === 'block-time') {
    return {
      points: asc.slice(1).map((b, i) => {
        const prev = asc[i]!;
        return point(b, Number(b.height) === Number(prev.height) + 1 ? String(Number(b.time) - Number(prev.time)) : null);
      }),
      spec: {
        ...base, valueHeader: 'Block time', unit: 's', inspect: 'Inspect block time', empty: asc.length > 1 ? 'No block times available.' : 'No block times yet.',
        reference: TARGET_BLOCK_INTERVAL_SECS, text: v => durationText(Number(v)), axis: v => durationText(v),
      },
    };
  }
  const count = (v: string) => new Intl.NumberFormat('en-US').format(Number(v));
  return {
    points: asc.map(b => point(b, typeof b.tx_count === 'string' ? b.tx_count : null)),
    spec: {
      ...base, valueHeader: 'Transactions', unit: 'transactions', inspect: 'Inspect transactions per block', empty: 'No blocks available.',
      text: v => count(v) + (v === '1' ? ' transaction' : ' transactions'), cell: count, axis: v => significant(String(Math.round(v * 10) / 10)),
    },
  };
}
function targetLegend(): HTMLElement {
  const legend = node('span', 'Target ' + durationText(TARGET_BLOCK_INTERVAL_SECS));
  legend.className = 'analytics-reference-label';
  return legend;
}
function chartLink(path: string, text: string): HTMLAnchorElement {
  const a = pageLink(path, text);
  a.className = 'analytics-chart-link';
  a.title = 'Larger graph and all values';
  return a;
}
/** The block time and transactions charts of some blocks, each titled with a link to its own page. */
export function blockCharts(blocks: ObjectValue[]): HTMLElement[] {
  return (Object.keys(blockChartTitles) as BlockChartId[]).map(id => {
    const { points, spec } = blockChart(id, blocks);
    const { section, content } = panel(spec.name);
    const title = section.querySelector('h3')!;
    title.replaceChildren(chartLink('/charts/' + id, spec.name));
    if (id === 'block-time') title.append(targetLegend());
    content.append(plotChart(points, spec));
    return section;
  });
}

/** Blocks and non-reward transactions in the hourly buckets of the last 24 hours. */
export async function lastDayActivity(client: Client, signal: AbortSignal): Promise<{ blocks: bigint; transactions: bigint }> {
  const series = await fetchSeries(client, signal, selectionFor('/stats?metric=blocks&range=24h'));
  let blocks = 0n, transactions = 0n;
  for (const row of series.rows) {
    const count = amount(row.block_count), txs = amount(row.non_coinbase_tx_count);
    if (count === null || txs === null || count.includes('.') || txs.includes('.')) throw new Error('Invalid history bucket counts.');
    blocks += BigInt(count);
    transactions += BigInt(txs);
  }
  return { blocks, transactions };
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

// One metric's chart over a range, with its range controls. On its own page
// (`ownPage`) every value follows in a table; elsewhere the title links there.
// A chart that follows another's range (`follows`) has no controls of its own.
function historyPanel(initial: Selection, client: Client, signal: AbortSignal, { ownPage = false, follows = false, onLoad }: { ownPage?: boolean; follows?: boolean; onLoad?: (env: Envelope) => void } = {}) {
  let selection = initial;
  const { section, content } = panel('');
  const title = section.querySelector('h3')!;
  let options = chartOptions(selection, ownPage);
  const startHistory = independent(content, signal, async run => {
    const shown = selection, shownOptions = options;
    const series = await fetchSeries(client, run, shown);
    run.throwIfAborted();
    shownOptions.showDates(series.from, series.to);
    onLoad?.(series.anchor);
    const metaRow = node('div');
    metaRow.className = 'analytics-meta-row';
    const rangeSummary = node('span', rangeText(series) + ' · Through block ' + (amount(record(series.anchor.data.history_coverage)?.through_height) ?? series.anchor.snapshot.height) + '.');
    rangeSummary.className = 'analytics-observed';
    metaRow.append(rangeSummary);
    if (scrollChartIntoView) {
      scrollChartIntoView = false;
      queueMicrotask(() => section.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
    if (series.interval === 'block') metaRow.append(node('span', pointText(shown.metric, series.rows)));
    const spec = metricSpec(shown.metric, series);
    return [metaRow, plotChart(series.points, spec), ...(ownPage ? [valueTable(series.points, spec)] : [])];
  });
  const label = () => {
    const name = selection.metric.label + ' history';
    section.setAttribute('aria-label', name);
    if (ownPage) title.remove();
    else title.replaceChildren(chartLink(chartRoute(selection.area, selection.metric.id, selection.range, selection.window, selection.custom), name));
  };
  label();
  if (!follows) section.insertBefore(options.controls, content);
  return {
    section,
    start: () => startHistory(),
    show(chosen: Selection): Promise<void> {
      selection = chosen;
      label();
      const replaced = chartOptions(selection, ownPage);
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
      return startHistory(true);
    },
  };
}

/** A metric's current value, with its name above and what it counts below. */
function headline(env: Envelope, metric: Metric): HTMLElement {
  const value = currentValue(env, metric);
  const hero = node('div');
  hero.className = 'analytics-hero';
  const heroLabel = node('span', metric.now ?? metric.label);
  heroLabel.className = 'analytics-hero-label';
  const heroValue = node('strong', numberWithUnit(value, metric));
  heroValue.className = 'analytics-hero-value';
  if (value !== null) heroValue.title = value;
  hero.append(heroLabel, heroValue);
  const about = [metric.context ?? moneyBlock(env, metric), metric.note].filter(Boolean);
  if (about.length) {
    const context = node('span', about.join('. ') + '.');
    context.className = 'analytics-hero-context';
    hero.append(context);
  }
  return hero;
}

/**
 * The chart page for one metric. `navigate` moves it to another metric or range
 * of the same area in place: the current panel and the chart reload where they
 * are, without rebuilding the page. It returns false for a route it cannot
 * show, which the caller then loads from scratch.
 */
export function analyticsDetail(route: string, client: Client, signal: AbortSignal) {
  let selection = selectionFor(route);
  const current = panel(selection.area === 'price' ? 'Current energy-spend reference' : 'Current network statistics');
  const history = historyPanel(selection, client, signal);
  // Under the running total of issuance: what each block of the same range added.
  // It loads after the first chart, as the server answers only a few statistics
  // reads at a time.
  const withBlocks = () => selection.metric.id === 'issuance';
  const ofBlocks = () => ({ ...selection, metric: blockIssuance });
  const blocks = historyPanel(ofBlocks(), client, signal, { follows: true });
  const showBlocks = async () => { if (withBlocks() && !signal.aborted) await blocks.show(ofBlocks()); };
  const latestBlock = node('div');
  blocks.section.querySelector('h3')!.after(latestBlock);
  // Only the price area carries an intro: its reference-only notice.
  const intro = selection.area === 'price' ? node('p', networkNotice()) : null;
  if (intro) intro.className = 'analytics-warning';
  // Under the chart: how the price is worked out, and a link to the exact figures.
  const footer = node(selection.area === 'price' ? 'section' : 'div'), raw = node('a', 'Raw data') as HTMLAnchorElement;
  footer.className = 'analytics-footer';
  if (selection.area === 'price') {
    footer.append(node('h3', 'How this is worked out'), node('p', `Expected complete nonce trials ÷ 1 billion × the applicable joules per billion trials gives estimated energy in joules. Divide by 3,600,000 for kWh, and by qualified ${nativeTicker()} reward or gross coinbase payout for AVU/${nativeTicker()}. Applying the corresponding dated USD/kWh rate gives the USD reference. A gross payout is not a measured miner reward; neither estimate is a market price.`));
  }
  footer.append(raw);
  const currentPath = () => '/' + selection.area + (selection.window ? '?window_blocks=' + selection.window : '');
  const linkRaw = () => { raw.href = networkBase() + '/api/v1/explorer' + currentPath(); };
  linkRaw();
  // Keep controls present and preserve current route even if an independent request fails.
  current.content.append(statusText('Loading…'));
  const startCurrent = independent(current.content, signal, async run => {
    const shown = selection;
    const env = await new PinnedView(client, run).get(currentPath());
    if (intro) intro.textContent = networkNotice(env);
    latestBlock.replaceChildren(headline(env, blockIssuance));
    const windowLabel = typeof env.data.window_blocks === 'string' && env.data.window_blocks !== '0'
      ? env.data.window_blocks + '-block window'
      : 'unpinned explorer (oracle disabled)';
    let summary: HTMLElement[];
    if (shown.area === 'price') summary = [...sourceStatus(env), priceCards(env, shown, history.section)];
    else {
      const facts = node('div');
      facts.className = 'analytics-grid analytics-facts';
      facts.append(fact('Observed', utc(env.data.observed_at)), fact('Through block', env.snapshot.height), fact('Window', windowLabel));
      summary = [facts];
    }
    return [headline(env, shown.metric), ...summary];
  });
  return {
    get elements() { return [...(intro ? [intro] : []), current.section, history.section, ...(withBlocks() ? [blocks.section] : []), footer]; },
    start: () => Promise.all([startCurrent(), history.start().then(showBlocks)]).then(() => {}),
    navigate(next: string): boolean {
      const chosen = selectionFor(next);
      if (signal.aborted || chosen.area !== selection.area) return false;
      const currentChanged = chosen.metric.id !== selection.metric.id || chosen.window !== selection.window;
      selection = chosen;
      linkRaw();
      if (currentChanged) void startCurrent(true);
      if (withBlocks()) history.section.after(blocks.section);
      else blocks.section.remove();
      void history.show(chosen).then(() => { if (chosen === selection) return showBlocks(); });
      return true;
    },
  };
}

const BLOCK_PAGE = 100;
/** How many of the newest blocks a per-block chart page covers (`?blocks=`). */
function blockCount(route: string): number {
  const value = new URL(route, 'http://local').searchParams.get('blocks');
  return value && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : BLOCK_PAGE;
}
// A per-block chart over the newest blocks, with every value in a table and a
// link that adds older blocks, down to genesis.
function blockChartPanel(id: BlockChartId, client: Client, signal: AbortSignal) {
  const { section, content } = panel(blockChartTitles[id]);
  section.querySelector('h3')!.remove();
  let count = BLOCK_PAGE;
  // Pages read so far, all in one snapshot. A failure drops them.
  let view = new PinnedView(client, signal), blocks: ObjectValue[] = [], cursor: string | null | undefined;
  async function fill(run: AbortSignal): Promise<void> {
    try {
      while (blocks.length < count && cursor !== null) {
        const env = await view.get('/blocks?page_size=' + BLOCK_PAGE + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        run.throwIfAborted();
        const next = env.data.next_cursor as string | null;
        if (!Array.isArray(env.data.items) || !(next === null ? env.data.exhausted === true : typeof next === 'string' && next !== cursor && env.data.items.length > 0)) {
          throw new Error('Invalid page continuation');
        }
        blocks.push(...env.data.items.map(object));
        cursor = next;
      }
    } catch (error) {
      // A newer load owns the pages now.
      if (run.aborted) throw error;
      view = new PinnedView(client, signal);
      blocks = [];
      cursor = undefined;
      throw error;
    }
  }
  const start = independent(content, signal, async run => {
    await fill(run);
    const { points, spec } = blockChart(id, blocks.slice(0, count));
    const metaRow = node('div');
    metaRow.className = 'analytics-meta-row';
    const span = node('span', points.length ? 'Blocks ' + points[0]!.key + ' to ' + points.at(-1)!.key : '');
    span.className = 'analytics-observed';
    metaRow.append(span);
    if (id === 'block-time') metaRow.append(targetLegend());
    const elements = [metaRow, plotChart(points, spec), valueTable(points, spec)];
    if (blocks.length > count || cursor !== null) {
      const older = pageLink('/charts/' + id + '?blocks=' + (count + BLOCK_PAGE), 'Show ' + BLOCK_PAGE + ' older blocks');
      older.className = 'analytics-older';
      elements.push(older);
    }
    return elements;
  });
  return {
    section,
    async show(next: number, refresh: boolean) {
      const asked = document.activeElement?.className === 'analytics-older', shown = content.querySelectorAll('tbody tr').length;
      count = next;
      await start(refresh);
      // The link that asked for older blocks is gone: go on from the first of them.
      if (asked) content.querySelectorAll<HTMLElement>('tbody a')[shown]?.focus({ preventScroll: true });
    },
  };
}

/**
 * The page of one chart (`/charts/<id>`, see `chartInfo`): the graph and every
 * value in it. `navigate` changes its range in place, as in `analyticsDetail`.
 */
export function chartDetail(route: string, client: Client, signal: AbortSignal) {
  const perBlock = blockChartId(route);
  if (perBlock) {
    const chart = blockChartPanel(perBlock, client, signal);
    return {
      elements: [chart.section],
      start: () => chart.show(blockCount(route), false),
      navigate(next: string): boolean {
        if (signal.aborted || blockChartId(next) !== perBlock) return false;
        void chart.show(blockCount(next), true);
        return true;
      },
    };
  }
  const initial = selectionFor(route);
  const notice = node('p', networkNotice());
  notice.className = 'analytics-warning';
  const history = historyPanel(initial, client, signal, { ownPage: true, onLoad: env => { notice.textContent = networkNotice(env); } });
  return {
    elements: [...(initial.area === 'price' ? [notice] : []), history.section],
    start: () => history.start(),
    navigate(next: string): boolean {
      const chosen = selectionFor(next);
      if (signal.aborted || chosen.metric !== initial.metric) return false;
      void history.show(chosen);
      return true;
    },
  };
}
