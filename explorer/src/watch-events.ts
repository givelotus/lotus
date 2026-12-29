import { networkBase } from './network-base.js';

export type WatchStatus = 'unconfirmed' | 'frozen' | 'confirmed';
export type WatchEvent = {kind: 'status'; txid: string; status: WatchStatus}
  | {kind: 'refresh'; txid?: string};
type Selection = {txids?: readonly string[]; branches?: readonly string[]};
const idPattern = /^[0-9a-f]{64}$/;

function parseEvent(raw: string): WatchEvent | undefined {
  try {
    const event = JSON.parse(raw);
    if (!event || (event.txid !== undefined && (typeof event.txid !== 'string' || !idPattern.test(event.txid)))) return;
    if (event.kind === 'refresh') return event;
    if (event.kind === 'status' && typeof event.txid === 'string'
      && ['unconfirmed', 'frozen', 'confirmed'].includes(event.status)) return event;
  } catch { /* Ignore an unreadable or unrecognized event. */ }
}

// One connection per view. Selecting or removing a watch replaces the
// subscription as a unit, and an open event always starts a fresh HTTP read.
export class WatchEvents {
  private readonly listeners = new Set<{
    selection: Selection;
    onEvent: (event: WatchEvent) => void;
    reload: () => void;
  }>();
  private source?: EventSource;
  private path = '';
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly signal: AbortSignal) {
    signal.addEventListener('abort', () => {
      clearTimeout(this.timer);
      const source = this.source;
      this.source = undefined;
      source?.close();
      this.listeners.clear();
    }, {once: true});
  }

  track(onEvent: (event: WatchEvent) => void, reload: () => void): (selection: Selection) => void {
    const listener = {selection: {} as Selection, onEvent, reload};
    if (!this.signal.aborted) this.listeners.add(listener);
    return selection => {
      listener.selection = selection;
      const queries = new URLSearchParams();
      const selected = [...this.listeners].map(item => item.selection);
      for (const id of [...new Set(selected.flatMap(item => item.txids ?? []))].sort()) queries.append('txid', id);
      for (const root of [...new Set(selected.flatMap(item => item.branches ?? []))].sort()) queries.append('branch', root);
      const path = queries.size ? networkBase() + '/api/v1/explorer/watch-events?' + queries : '';
      if (path === this.path) return;
      this.path = path;
      this.connect();
    };
  }

  /** Whether changes arrive by themselves. */
  get connected(): boolean {
    return this.source?.readyState === 1;
  }

  private connect() {
    clearTimeout(this.timer);
    const previous = this.source;
    this.source = undefined;
    previous?.close();
    if (!this.path || this.signal.aborted || typeof window.EventSource !== 'function') return;
    let source: EventSource;
    try { source = new window.EventSource(this.path); } catch { return; }
    this.source = source;
    source.onopen = () => {
      if (this.source === source) for (const listener of this.listeners) listener.reload();
    };
    source.onmessage = ({data}) => {
      if (this.source !== source || typeof data !== 'string') return;
      const event = parseEvent(data);
      if (event) for (const listener of this.listeners) listener.onEvent(event);
    };
    source.onerror = () => {
      // EventSource retries a lost stream itself. Retry an initial HTTP
      // rejection too, without replacing the independently qualified polls.
      if (this.source === source && source.readyState === 2) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.connect(), 30000);
      }
    };
  }
}
