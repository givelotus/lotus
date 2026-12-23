import { decimal, hash, object } from './client.js';
import { networkBase } from './network-base.js';
import { node } from './records.js';

const dayMillis = 86_400_000;
const maxDays = 31;
export const historyPath = '/api/v1/stats/daily';

function dayTime(day: string): number {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day) || day.startsWith('0000')) return NaN;
  const time = Date.parse(day);
  return Number.isFinite(time) && utcDay(time) === day ? time : NaN;
}

function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

// Matches the Go endpoint's inclusive start and exclusive end.
export function validDailyRange(from: string, to: string): boolean {
  const span = dayTime(to) - dayTime(from);
  return span >= dayMillis && span <= maxDays * dayMillis;
}

function readAnchor(value: unknown) {
  const anchor = object(value);
  return { height: decimal(anchor.height), id: hash(anchor.block_id) };
}

function readTimestamp(value: unknown) {
  if (typeof value !== 'string' || !value.endsWith('Z') || !Number.isFinite(Date.parse(value))) {
    throw new Error('Invalid UTC timestamp');
  }
  return value;
}

function readSeries(value: unknown, from: string, to: string) {
  const series = object(value);
  const asOf = readAnchor(series.as_of);
  const sourceTip = readAnchor(series.last_observed_source_tip);
  const coverage = object(series.coverage);
  const revision = decimal(series.revision);
  if (series.from !== from || series.to !== to || revision === '0' ||
      coverage.from_height !== '0' || coverage.through_height !== asOf.height ||
      coverage.complete !== true || coverage.scope !== 'canonical_confirmed' ||
      typeof series.profile !== 'string' || typeof series.freshness !== 'string' ||
      typeof series.fresh !== 'boolean' || series.fresh !== (series.freshness === 'current') ||
      (series.fresh && (asOf.height !== sourceTip.height || asOf.id !== sourceTip.id)) ||
      !Array.isArray(series.buckets) || series.buckets.length > maxDays) {
    throw new Error('Invalid daily statistics');
  }
  let previous = '';
  const buckets = series.buckets.map(value => {
    const bucket = object(value);
    const { day, provisional } = bucket;
    if (typeof day !== 'string' || !Number.isFinite(dayTime(day)) ||
        day < from || day >= to || day <= previous || typeof provisional !== 'boolean') {
      throw new Error('Invalid daily bucket');
    }
    previous = day;
    return { day, blocks: decimal(bucket.blocks), transactions: decimal(bucket.transactions), provisional };
  });
  return {
    asOf, sourceTip, buckets, revision, profile: series.profile, freshness: series.freshness,
    observedAt: readTimestamp(series.observed_at), validatedAt: readTimestamp(series.validated_at),
  };
}

function count(value: string): string {
  return BigInt(value).toLocaleString();
}

function utcTimestamp(value: string): HTMLElement {
  const time = document.createElement('time');
  time.dateTime = value;
  time.textContent = value.replace('T', ' ').replace('Z', ' UTC');
  return time;
}

function freshnessLabel(freshness: string): string {
  switch (freshness) {
    case 'current': return 'Current at last verification.';
    case 'catching_up': return 'Catching up. Counts cover only the blocks indexed so far.';
    case 'rebuilding': return 'Stale. Showing the previous revision while the index rebuilds.';
    default: return 'Stale. Showing the last published counts.';
  }
}

function dailyTable(buckets: ReturnType<typeof readSeries>['buckets']): HTMLTableElement {
  const table = document.createElement('table');
  table.className = 'history-table';
  table.createCaption().textContent = 'Confirmed daily activity (UTC)';
  const headings = table.createTHead().insertRow();
  for (const heading of ['UTC day', 'Blocks', 'Transactions', 'Day status']) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = heading;
    headings.append(cell);
  }
  const rows = table.createTBody();
  for (const bucket of buckets) {
    const row = rows.insertRow();
    const day = document.createElement('th');
    day.scope = 'row';
    day.textContent = bucket.day;
    row.append(day);
    row.insertCell().textContent = count(bucket.blocks);
    row.insertCell().textContent = count(bucket.transactions);
    row.insertCell().textContent = bucket.provisional ? 'Provisional' : '—';
  }
  return table;
}

function renderSeries(series: ReturnType<typeof readSeries>): HTMLElement {
  const content = node('div');
  content.className = 'history-series';
  const through = node('p', 'Counts through block ' + count(series.asOf.height));
  through.className = 'history-through';
  content.append(through);
  if (series.buckets.length) {
    content.append(dailyTable(series.buckets),
      node('p', 'Transaction counts include block rewards. Today’s counts can still change.'));
  }
  const details = document.createElement('details');
  const anchors = node('dl');
  for (const [label, value] of [
    ['Network profile', series.profile],
    ['Revision', series.revision],
    ['Revision observed at', utcTimestamp(series.observedAt)],
    ['Last verified at', utcTimestamp(series.validatedAt)],
  ] as const) {
    const detail = node('dd');
    detail.append(value);
    anchors.append(node('dt', label), detail);
  }
  for (const [label, block] of [
    ['Counts through block', series.asOf],
    ['Last observed source block', series.sourceTip],
  ] as const) {
    const detail = node('dd');
    detail.append(count(block.height) + ' · ', node('code', block.id));
    anchors.append(node('dt', label), detail);
  }
  details.append(node('summary', 'Observation details'), anchors);
  content.append(details);
  return content;
}

export function historyView(enabled: boolean, navigation: AbortSignal): HTMLElement[] {
  const title = node('h2', 'Chain history');
  if (!enabled) return [title, node('p', 'Chain history is unavailable on this Explorer.')];

  const form = document.createElement('form');
  const dates = node('div');
  dates.className = 'history-dates';
  const today = new Date();
  const from = document.createElement('input');
  const to = document.createElement('input');
  for (const [input, id, label, date] of [
    [from, 'history-from', 'First UTC day', utcDay(today.getTime() - 6 * dayMillis)],
    [to, 'history-to', 'Last UTC day', utcDay(today.getTime())],
  ] as const) {
    const field = node('div');
    field.className = 'history-field';
    const name = document.createElement('label');
    name.htmlFor = id;
    name.textContent = label;
    input.id = id;
    input.type = 'date';
    input.required = true;
    input.value = date;
    input.setAttribute('aria-describedby', 'history-range-hint');
    field.append(name, input);
    dates.append(field);
  }
  const hint = node('p', 'Choose up to 31 UTC days, including both dates.');
  hint.id = 'history-range-hint';
  hint.className = 'history-hint';
  const submit = node('button', 'Show history');
  dates.append(submit);
  form.className = 'history-form';
  form.append(dates, hint);
  const status = node('p');
  status.className = 'history-status';
  status.setAttribute('role', 'status');
  const data = node('div');
  const panel = node('section');
  panel.className = 'history-panel';
  panel.setAttribute('aria-labelledby', 'history-title');
  title.id = 'history-title';
  let active: AbortController | undefined;
  let lastVerified: { start: string; end: string; series: ReturnType<typeof readSeries> } | undefined;

  async function load() {
    active?.abort();
    const requestController = new AbortController();
    active = requestController;
    const signal = AbortSignal.any([requestController.signal, navigation, AbortSignal.timeout(16_000)]);
    data.replaceChildren();
    const start = from.value;
    const lastDay = to.value;
    const last = dayTime(lastDay);
    const end = Number.isFinite(last) ? utcDay(last + dayMillis) : '';
    if (lastVerified && (lastVerified.start !== start || lastVerified.end !== end)) lastVerified = undefined;
    if (!validDailyRange(start, end)) {
      status.textContent = 'Choose a valid range of 1 to 31 UTC days.';
      return;
    }
    const range = start === lastDay ? start : start + ' through ' + lastDay;
    status.textContent = 'Loading chain history…';
    const request = new URL(networkBase() + historyPath, location.origin);
    request.search = new URLSearchParams({from: start, to: end}).toString();
    try {
      const response = await fetch(request, { signal, cache: 'no-store' });
      const body: unknown = await response.json();
      signal.throwIfAborted();
      if (!response.ok) {
        const envelope = object(body);
        const error = object(envelope.error);
        if (error.code === 'stats_identity_mismatch') {
          lastVerified = undefined;
          status.textContent = 'Chain history is unavailable because the data source does not match this Explorer’s network.';
          return;
        }
        if (lastVerified && response.status === 503 && envelope.api_version === '1' &&
            error.code === 'index_unavailable' && typeof error.meaning === 'string' &&
            error.meaning.length > 0 && envelope.snapshot === null && envelope.coverage === null) {
          data.replaceChildren(renderSeries(lastVerified.series));
          status.textContent = 'UTC dates ' + range + '. Stale. Refresh is temporarily unavailable. Showing the last verified counts.';
          return;
        }
        throw new Error('Statistics unavailable');
      }
      const series = readSeries(body, start, end);
      data.replaceChildren(renderSeries(series));
      lastVerified = { start, end, series };
      status.textContent = 'UTC dates ' + range + '. ' + freshnessLabel(series.freshness) +
        (series.buckets.length ? '' : ' No blocks were recorded for these UTC days within the indexed range.');
    } catch {
      if (!navigation.aborted && active === requestController) {
        lastVerified = undefined;
        status.textContent = 'Chain history is temporarily unavailable. Try again.';
      }
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    void load();
  });
  void load();
  panel.append(form, status, data);
  return [title, panel];
}
