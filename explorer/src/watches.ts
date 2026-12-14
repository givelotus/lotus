import { ApiError, hash, object, type Client, type Snapshot } from './client.js';
import { link, node, transactionStatusLabel } from './records.js';
import type { WatchEvents } from './watch-events.js';

export type Observation = { kind: 'confirmed'; height?: string; block?: string }
  | { kind: 'unconfirmed' | 'frozen' }
  | { kind: 'missing' } | { kind: 'unavailable' };
export type TransactionWatch = {
  kind: 'transaction';
  id: string;
  checkedAt: number | null;
  lastBlock: string | null;
  observation: Observation | null;
};
const scopePattern = /^(?:[0-9a-f]{64}:){2}[0-9a-f]{64}$/;
const idPattern = /^[0-9a-f]{64}$/;
const maxWatches = 12;
const interval = 30_000;

function validObservation(value: unknown): value is Observation | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object' || !('kind' in value)) return false;
  if (value.kind === 'missing' || value.kind === 'unavailable'
    || value.kind === 'unconfirmed' || value.kind === 'frozen') return true;
  return value.kind === 'confirmed' && (
    (!('height' in value) && !('block' in value)) ||
    ('height' in value && typeof value.height === 'string' && /^\d{1,20}$/.test(value.height)
      && 'block' in value && typeof value.block === 'string' && idPattern.test(value.block))
  );
}

function validWatch(value: unknown): value is TransactionWatch {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.kind === 'transaction' && typeof v.id === 'string' && idPattern.test(v.id)
    && (v.checkedAt === null || (typeof v.checkedAt === 'number'
      && Number.isSafeInteger(v.checkedAt) && v.checkedAt >= 0 && v.checkedAt <= 8.64e15))
    && (v.lastBlock === null || (typeof v.lastBlock === 'string' && idPattern.test(v.lastBlock)))
    && validObservation(v.observation);
}

export class TransactionWatches {
  private readonly key: string;
  constructor(readonly scope: string, private readonly storage: Storage) {
    if (!scopePattern.test(scope)) throw new Error('A pinned network is required.');
    this.key = 'lotus-explorer-watches-v1:' + scope;
  }
  list(): TransactionWatch[] {
    const raw = this.storage.getItem(this.key);
    if (!raw || raw.length > 12_000) return [];
    let decoded: unknown;
    try { decoded = JSON.parse(raw); } catch { return []; }
    if (!Array.isArray(decoded)) return [];
    return [...new Map(decoded.filter(validWatch).map(watch => [watch.id, watch])).values()].slice(0, maxWatches);
  }
  private save(watches: TransactionWatch[]) {
    this.storage.setItem(this.key, JSON.stringify(watches));
  }
  add(value: string) {
    const id = hash(value.trim().toLowerCase());
    const watches = this.list();
    if (watches.some(watch => watch.id === id)) return;
    if (watches.length === maxWatches) throw new Error('Remove a watch before adding another. The limit is 12.');
    watches.push({kind: 'transaction', id, checkedAt: null, lastBlock: null, observation: null});
    this.save(watches);
  }
  remove(id: string) {
    this.save(this.list().filter(watch => watch.id !== id));
  }
  record(id: string, observation: Observation, checkedAt: number) {
    const watches = this.list();
    const watch = watches.find(entry => entry.id === id);
    if (!watch) return;
    watch.observation = observation;
    watch.checkedAt = checkedAt;
    if (observation.kind === 'confirmed' && observation.block) watch.lastBlock = observation.block;
    this.save(watches);
  }
}

export async function observeTransaction(client: Client, scope: string, id: string, signal: AbortSignal): Promise<Observation> {
  const matches = (snapshot: Snapshot | null) => snapshot !== null
    && [snapshot.chain_id, snapshot.genesis, snapshot.profile_id].join(':') === scope;
  try {
    const response = await client.request('/transactions/by-id/' + id, signal);
    if (!matches(response.snapshot)) return {kind: 'unavailable'};
    const location = object(response.data.location);
    return {kind: 'confirmed', height: String(location.height), block: hash(location.block_id)};
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404 && error.code === 'not_in_covered_chain'
      && error.completeCoverage && matches(error.snapshot))) return {kind: 'unavailable'};
  }
  try {
    const pending = await client.pendingTransaction(id, signal);
    return {kind: pending?.tx_status ?? 'missing'};
  } catch {
    return {kind: 'unavailable'};
  }
}

function describe(watch: TransactionWatch): string {
  if (watch.observation?.kind === 'confirmed') {
    return watch.observation.height === undefined ? 'Confirmed' : 'Included in block ' + watch.observation.height;
  }
  if (watch.observation?.kind === 'unconfirmed' || watch.observation?.kind === 'frozen') {
    return transactionStatusLabel(watch.observation.kind);
  }
  if (watch.observation?.kind === 'missing') {
    return watch.lastBlock
      ? 'Previously seen. Absent from the current indexed chain.'
      : 'No confirmed record in the indexed chain.';
  }
  if (watch.observation?.kind === 'unavailable') return 'Status unavailable.';
  return 'Not checked yet.';
}

export function watchTransactionButton(store: TransactionWatches, id: string): HTMLElement {
  const status = node('span');
  status.setAttribute('role', 'status');
  const control = node('button') as HTMLButtonElement;
  control.type = 'button';
  let watching = false;
  const sync = () => {
    watching = store.list().some(watch => watch.id === id);
    control.textContent = watching ? 'Unwatch transaction' : 'Watch transaction';
  };
  try { sync(); } catch {
    status.textContent = 'Watches are unavailable in this browser.';
    return status;
  }
  control.addEventListener('click', () => {
    try {
      if (watching) store.remove(id);
      else store.add(id);
      sync();
      status.textContent = watching ? 'Added to Watches.' : 'Removed from Watches.';
    } catch (error) { status.textContent = String(error instanceof Error ? error.message : error); }
  });
  const actions = node('div');
  actions.className = 'watch-actions';
  actions.append(control, link('/watches', 'View watches'), status);
  return actions;
}

export function watchPanel(client: Client, store: TransactionWatches | undefined, signal: AbortSignal, feed?: WatchEvents): HTMLElement {
  const section = node('section');
  const status = node('p');
  status.setAttribute('role', 'status');
  const list = node('ul');
  list.className = 'watch-list';
  if (!store) {
    section.append(node('h3', 'Transactions'), node('p', 'Watches require browser storage and a pinned network.'));
    return section;
  }
  const form = node('form') as HTMLFormElement;
  const label = node('label', 'Transaction ID') as HTMLLabelElement;
  label.htmlFor = 'watch-transaction-id';
  const input = node('input') as HTMLInputElement;
  input.id = label.htmlFor;
  input.required = true;
  input.maxLength = 64;
  input.autocomplete = 'off';
  input.spellcheck = false;
  const row = node('div');
  row.className = 'row';
  row.append(input, node('button', 'Watch transaction'));
  form.append(label, row);
  let running = false;
  let again = false;
  let reconnectQueued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let streamGeneration = 0;
  const revisions = new Map<string, number>();
  const labels = new Map<string, HTMLElement>();
  const showObservation = (watch: TransactionWatch) => {
    const label = labels.get(watch.id);
    if (!label) return;
    const checked = watch.checkedAt === null ? ''
      : ' · Last checked ' + new Date(watch.checkedAt).toLocaleString();
    label.textContent = describe(watch) + checked;
  };
  const render = () => {
    labels.clear();
    const watches = store.list();
    track?.({txids: watches.map(watch => watch.id)});
    list.replaceChildren();
    if (!watches.length) list.append(node('li', 'No transactions watched on this network.'));
    for (const watch of watches) {
      const item = node('li');
      const observation = node('p');
      labels.set(watch.id, observation);
      const remove = node('button', 'Remove') as HTMLButtonElement;
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove transaction ' + watch.id);
      remove.addEventListener('click', () => {
        try {
          store.remove(watch.id);
          revisions.delete(watch.id);
          streamGeneration++;
          render();
          status.textContent = 'Watch removed.';
          input.focus();
        } catch { status.textContent = 'The watch could not be removed.'; }
      });
      item.append(link('/transactions/by-id/' + watch.id, watch.id), observation, remove);
      list.append(item);
      showObservation(watch);
    }
  };
  const refresh = async (reconnect = false) => {
    clearTimeout(timer);
    if (signal.aborted || (document.hidden && !reconnect)) return;
    if (running) { again = true; reconnectQueued ||= reconnect; return; }
    running = true;
    try {
      const watches = store.list();
      for (let offset = 0; offset < watches.length && !signal.aborted; offset += 3) {
        await Promise.all(watches.slice(offset, offset + 3).map(async watch => {
          const revision = revisions.get(watch.id);
          const generation = streamGeneration;
          const observation = await observeTransaction(client, store.scope, watch.id, signal);
          if (!signal.aborted && generation === streamGeneration && revision === revisions.get(watch.id)) {
            store.record(watch.id, observation, Date.now());
          }
        }));
      }
      if (!signal.aborted) store.list().forEach(showObservation);
    } catch { if (!signal.aborted) status.textContent = 'Watches are unavailable in this browser.'; }
    finally {
      running = false;
      const force = reconnectQueued;
      reconnectQueued = false;
      if (!signal.aborted && (!document.hidden || force)) timer = setTimeout(() => void refresh(force), again ? 0 : interval);
      again = false;
    }
  };
  const track = feed?.track(event => {
    if (event.kind === 'refresh') {
      if (!event.txid || labels.has(event.txid)) void refresh();
      return;
    }
    if (!labels.has(event.txid)) return;
    try {
      revisions.set(event.txid, (revisions.get(event.txid) ?? 0) + 1);
      store.record(event.txid, {kind: event.status}, Date.now());
      const saved = store.list().find(watch => watch.id === event.txid);
      if (saved) showObservation(saved);
    } catch { status.textContent = 'Watches are unavailable in this browser.'; }
  }, () => {
    streamGeneration++;
    revisions.clear();
    void refresh(true);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (!idPattern.test(input.value.trim().toLowerCase())) {
        status.textContent = 'Enter the 64-character transaction ID.';
        input.focus();
        return;
      }
      store.add(input.value);
      input.value = '';
      render();
      status.textContent = 'Transaction is on your watch list.';
      void refresh();
    } catch (error) { status.textContent = String(error instanceof Error ? error.message : error); }
  });
  const wake = () => void refresh();
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', wake);
  }, {once: true});
  section.append(node('h3', 'Transactions'), node('p', 'Saved in this browser for the current network.'), form, status, list);
  try { render(); } catch { status.textContent = 'Watches are unavailable in this browser.'; }
  void refresh();
  return section;
}
