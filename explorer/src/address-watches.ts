import { DEFAULT_NODE_HASH_ORDER, nativeAddress, rootAddress, type NodeHashOrder } from './address-codec.js';
import { anySignal, decimal, hash, object, pendingStatus, PinnedView, type Client, type Json, type ObjectValue } from './client.js';
import { copyableWrap, link, node } from './records.js';
import { nativeTickerForHrp } from './network-base.js';
import type { WatchEvents, WatchStatus } from './watch-events.js';

export { DEFAULT_NODE_HASH_ORDER, nativeAddress, type NodeHashOrder };

export type AddressEvent = {
  direction: 'in' | 'out' | 'burn';
  amount: bigint;
  txid: string;
  height: string | null;
  txIndex: string | null;
  outIdx: string;
  inputIndex?: string;
  status: WatchStatus;
};

/** Within one transaction: coins spent, then burned, then received. */
const directionOrder = { out: 0, burn: 1, in: 2 } as const;

export type AddressHistoryResult = {
  confirmedBalance: bigint;
  pendingDelta: bigint;
  totalReceived: bigint;
  /** XPI in blocks that was burned under this root. Burned coins are never received or spendable. */
  totalBurned: bigint;
  utxoCount: number;
  /** What `totalReceived` and `utxoCount` gain or lose once every waiting transaction is in a block. */
  pendingReceived: bigint;
  pendingUtxos: number;
  pendingCount: number;
  truncated: boolean;
  events: AddressEvent[];
};

function isDirectAddressOutput(output: ObjectValue, root: string): boolean {
  const branches = output.branches as Json[];
  const paths = output.paths as Json[][];
  return output.flags === '0' && output.has_token === false && output.is_burn === false &&
    branches.length === 1 && branches[0] === root && paths.length === 1 &&
    paths[0]?.length === 1 && paths[0][0] === '0';
}

/** An XPI burn that names the root. Burned tokens are left out, like token payments. */
function isBurnOf(output: ObjectValue, root: string): boolean {
  return output.is_burn === true && output.has_token === false && (output.branches as Json[]).includes(root);
}

/** The address of an ordinary payment output, or null for any other output. */
export function outputAddress(output: ObjectValue, hrp: string, hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER): string | null {
  const root = (output.branches as Json[])[0];
  return typeof root === 'string' && isDirectAddressOutput(output, root) ? rootAddress(root, hrp, hashOrder) : null;
}

export async function addressHistory(view: PinnedView, root: string, maxPages = 12): Promise<AddressHistoryResult> {
  let confirmedBalance = 0n;
  let pendingDelta = 0n;
  let totalReceived = 0n;
  let totalBurned = 0n;
  let utxoCount = 0;
  let pendingReceived = 0n;
  let pendingUtxos = 0;
  let pendingCount = 0;
  const events: AddressEvent[] = [];
  let cursor: string | undefined;
  const cursors = new Set<string>();
  let truncated = true;

  for (let page = 0; page < maxPages; page++) {
    const response = await view.get('/branches/outputs', {
      any_branch: [root], page_size: '64', include_burn: true, ...(cursor ? { cursor } : {}),
    });
    const { data } = response;
    const pending = page === 0 ? (data.unconfirmed_items ?? []) as Json[] : [];
    for (const item of (data.items as Json[]).concat(pending)) {
      const output = object(object(item).record);
      if (isBurnOf(output, root)) {
        const amount = BigInt(decimal(output.value));
        const creation = output.creation === null ? null : object(output.creation);
        if (creation) totalBurned += amount;
        events.push({
          direction: 'burn',
          amount,
          txid: hash(output.txid),
          height: creation && decimal(creation.height),
          txIndex: creation && decimal(creation.tx_index),
          outIdx: decimal(output.out_idx, 4294967295n),
          status: creation ? 'confirmed' : pendingStatus(output.tx_status),
        });
        continue;
      }
      if (!isDirectAddressOutput(output, root)) continue;
      const value = BigInt(decimal(output.value));
      const outIdx = decimal(output.out_idx, 4294967295n);
      if (output.creation === null) {
        const status = pendingStatus(output.tx_status);
        pendingDelta += value;
        pendingReceived += value;
        pendingUtxos++;
        pendingCount++;
        events.push({
          direction: 'in',
          amount: value,
          txid: hash(output.txid),
          height: null,
          txIndex: null,
          outIdx,
          status,
        });
      } else {
        const creation = object(output.creation);
        totalReceived += value;
        events.push({
          direction: 'in',
          amount: value,
          txid: hash(creation.txid),
          height: decimal(creation.height),
          txIndex: decimal(creation.tx_index),
          outIdx,
          status: 'confirmed',
        });
        if (output.spend === null) {
          confirmedBalance += value;
          utxoCount++;
        } else {
          const spend = object(output.spend);
          const tx = object(spend.transaction);
          events.push({
            direction: 'out',
            amount: value,
            txid: hash(tx.txid),
            height: decimal(tx.height),
            txIndex: decimal(tx.tx_index),
            outIdx,
            inputIndex: decimal(spend.input_index),
            status: 'confirmed',
          });
        }
      }
      if (output.unconfirmed_spend !== undefined) {
        const spend = object(output.unconfirmed_spend);
        const status = pendingStatus(spend.tx_status);
        pendingDelta -= value;
        pendingUtxos--;
        pendingCount++;
        events.push({
          direction: 'out',
          amount: value,
          txid: hash(spend.txid),
          height: null,
          txIndex: null,
          outIdx,
          status,
        });
      }
    }
    if (data.exhausted === true) {
      truncated = false;
      break;
    }
    if (typeof data.next_cursor !== 'string' || cursors.has(data.next_cursor)) break;
    cursor = data.next_cursor;
    cursors.add(cursor);
  }

  events.sort((a, b) => {
    const aPending = a.height === null ? 1 : 0;
    const bPending = b.height === null ? 1 : 0;
    if (aPending !== bPending) return bPending - aPending;
    if (a.height !== null && b.height !== null) {
      const hDiff = BigInt(b.height) - BigInt(a.height);
      if (hDiff !== 0n) return hDiff > 0n ? 1 : -1;
      const tDiff = BigInt(b.txIndex ?? '0') - BigInt(a.txIndex ?? '0');
      if (tDiff !== 0n) return tDiff > 0n ? 1 : -1;
    }
    const rank = directionOrder[a.direction] - directionOrder[b.direction];
    if (rank) return rank;
    const oDiff = BigInt(b.outIdx) - BigInt(a.outIdx);
    return oDiff > 0n ? 1 : oDiff < 0n ? -1 : 0;
  });

  return { confirmedBalance, pendingDelta, totalReceived, totalBurned, utxoCount, pendingReceived, pendingUtxos, pendingCount, truncated, events };
}

type Activity = { txid: string; height: string; position: string; index: string };
type AddressActivity = {
  received: Activity | null;
  spent: Activity | null;
  pendingReceives: Map<string, WatchStatus>;
  pendingSpends: Map<string, WatchStatus>;
};
type Check = { state: 'ready'; activity: AddressActivity } | { state: 'too-large' } | { state: 'unavailable' };
const watchLimit = 4;

function activity(location: ObjectValue, index: Json | undefined): Activity {
  return {
    txid: hash(location.txid), height: decimal(location.height),
    position: decimal(location.tx_index), index: decimal(index),
  };
}

function latest(previous: Activity | null, candidate: Activity): Activity {
  if (!previous) return candidate;
  for (const key of ['height', 'position', 'index'] as const) {
    const delta = BigInt(candidate[key]) - BigInt(previous[key]);
    if (delta !== 0n) return delta > 0n ? candidate : previous;
  }
  return previous;
}

function recordPending(transactions: Map<string, WatchStatus>, record: ObjectValue) {
  transactions.set(hash(record.txid), pendingStatus(record.tx_status));
}

export async function observeAddress(client: Client, scope: string, root: string, signal: AbortSignal): Promise<Check> {
  const view = new PinnedView(client, anySignal([signal, AbortSignal.timeout(12_000)]));
  const result: AddressActivity = {
    received: null, spent: null, pendingReceives: new Map(), pendingSpends: new Map(),
  };
  let cursor: string | undefined;
  const cursors = new Set<string>();
  for (let page = 0; page < 12; page++) {
    const response = await view.get('/branches/outputs', {
      any_branch: [root], page_size: '64', ...(cursor ? { cursor } : {}),
    });
    const { snapshot, coverage, data } = response;
    if ([snapshot.chain_id, snapshot.genesis, snapshot.profile_id].join(':') !== scope ||
        coverage.complete !== true || coverage.through_height !== snapshot.height) {
      return { state: 'unavailable' };
    }
    const pending = page === 0 ? (data.unconfirmed_items ?? []) as Json[] : [];
    for (const item of (data.items as Json[]).concat(pending)) {
      const output = object(object(item).record);
      const branches = output.branches as Json[];
      const paths = output.paths as Json[][];
      if (output.flags !== '0' || output.has_token !== false || output.is_burn !== false ||
          branches.length !== 1 || branches[0] !== root || paths.length !== 1 ||
          paths[0]?.length !== 1 || paths[0][0] !== '0') continue;
      if (output.creation === null) {
        recordPending(result.pendingReceives, output);
      } else {
        result.received = latest(result.received, activity(object(output.creation), output.out_idx));
      }
      if (output.spend !== null) {
        const spend = object(output.spend);
        result.spent = latest(result.spent, activity(object(spend.transaction), spend.input_index));
      }
      if (output.unconfirmed_spend !== undefined) {
        recordPending(result.pendingSpends, object(output.unconfirmed_spend));
      }
    }
    if (data.exhausted === true) return { state: 'ready', activity: result };
    if (typeof data.next_cursor !== 'string' || cursors.has(data.next_cursor)) return { state: 'unavailable' };
    cursor = data.next_cursor;
    cursors.add(cursor);
  }
  return { state: 'too-large' };
}

export class AddressWatches {
  private readonly key: string;
  constructor(
    readonly scope: string,
    readonly hrp: string,
    private storage: Storage,
    private readonly resetBranch = false,
    readonly hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER,
  ) {
    if (!/^(?:[0-9a-f]{64}:){2}[0-9a-f]{64}$/.test(scope) || !hrp) {
      throw new Error('A pinned network is required.');
    }
    this.key = 'lotus-explorer-address-watches-v1:' + scope;
  }
  list(): string[] {
    const raw = this.storage.getItem(this.key);
    if (!raw || raw.length > 2000) return [];
    try {
      const entries: unknown = JSON.parse(raw);
      if (!Array.isArray(entries)) return [];
      const addresses = new Set<string>();
      for (const entry of entries) {
        if (typeof entry !== 'string' || entry.length > 80) continue;
        try { addresses.add(this.decode(entry).address); } catch { /* Ignore invalid saved data. */ }
      }
      return [...addresses].slice(0, watchLimit);
    } catch { return []; }
  }
  add(value: string) {
    const { address } = this.decode(value);
    const watches = this.list();
    if (watches.includes(address)) return;
    if (watches.length >= watchLimit) throw new Error('Remove an address before adding another. The limit is four.');
    this.storage.setItem(this.key, JSON.stringify([...watches, address]));
  }
  remove(address: string) {
    this.storage.setItem(this.key, JSON.stringify(this.list().filter(value => value !== address)));
  }
  decode(address: string) {
    return nativeAddress(address, this.hrp, this.resetBranch, this.hashOrder);
  }
}

function activityRow(title: string, record: Activity | null): HTMLElement {
  const line = node('p', title + (record ? ' in block ' + record.height + ' · ' : ' · No confirmed record'));
  if (record) line.append(link('/transactions/by-id/' + record.txid, 'View transaction'));
  return line;
}

function pendingActivityRow(title: string, transactions: Map<string, WatchStatus>): HTMLElement {
  const counts = { unconfirmed: 0, frozen: 0, confirmed: 0 };
  for (const status of transactions.values()) counts[status]++;
  const statuses = [
    counts.unconfirmed ? counts.unconfirmed + ' unconfirmed' : '',
    counts.frozen ? counts.frozen + ' frozen' : '',
    counts.confirmed ? counts.confirmed + ' confirmed' : '',
  ].filter(Boolean);
  return node('p', title + ' · ' + statuses.join(' · '));
}

export function addressWatchPanel(client: Client, store: AddressWatches | undefined, signal: AbortSignal, draft = '', feed?: WatchEvents): HTMLElement {
  const section = node('section');
  section.append(node('h3', 'Addresses'));
  if (!store) {
    section.append(node('p', 'Address watches require browser storage and a pinned network.'));
    return section;
  }
  section.append(node('p', 'Follow payments received and spent at one Vase address. Updates run while this page is open.'));
  const form = node('form');
  const label = node('label', 'Vase receiving address') as HTMLLabelElement;
  label.htmlFor = 'watch-address';
  const input = node('input') as HTMLInputElement;
  input.id = label.htmlFor;
  input.required = true;
  input.maxLength = 80;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = draft;
  const row = node('div');
  row.className = 'row';
  row.append(input, node('button', 'Watch address'));
  form.append(label, row);
  const status = node('p');
  status.setAttribute('role', 'status');
  const list = node('ul');
  list.className = 'watch-list';
  section.append(form, status, list);

  const locations = new Map<string, HTMLElement>();
  const checks = new Map<string, Check>();
  const lastGood = new Map<string, AddressActivity>();
  let streamGeneration = 0;
  let revision = 0;
  const changes = new Map<string, {revision: number; status: WatchStatus}>();
  const applyStatus = (activity: AddressActivity, id: string, next: WatchStatus): boolean => {
    const received = activity.pendingReceives.has(id);
    const spent = activity.pendingSpends.has(id);
    if (received) activity.pendingReceives.set(id, next);
    if (spent) activity.pendingSpends.set(id, next);
    return received || spent;
  };
  const renderActivity = (address: string) => {
    const item = locations.get(address);
    if (!item) return;
    const result = checks.get(address);
    item.replaceChildren();
    if (!result) item.append(node('p', 'Checking payment activity…'));
    else if (result.state === 'too-large') item.append(node('p', 'This address has too much history to check here.'));
    else if (result.state === 'unavailable') item.append(node('p', 'Current address activity is unavailable.'));
    const saved = lastGood.get(address);
    if (saved) {
      if (result?.state !== 'ready') item.append(node('p', 'Last verified activity'));
      item.append(activityRow('Latest incoming activity', saved.received), activityRow('Latest spend', saved.spent));
      if (saved.pendingReceives.size) item.append(pendingActivityRow('Incoming payments', saved.pendingReceives));
      if (saved.pendingSpends.size) item.append(pendingActivityRow('Outgoing payments', saved.pendingSpends));
    }
  };
  const render = () => {
    locations.clear();
    list.replaceChildren();
    const addresses = store.list();
    track?.({branches: addresses.map(address => store.decode(address).root)});
    if (!addresses.length) list.append(node('li', 'No addresses watched on this network.'));
    for (const address of addresses) {
      const item = node('li');
      const observation = node('div');
      locations.set(address, observation);
      observation.setAttribute('aria-live', 'polite');
      const remove = node('button', 'Remove') as HTMLButtonElement;
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove address ' + address);
      remove.addEventListener('click', () => {
        try {
          store.remove(address);
          streamGeneration++;
          checks.delete(address);
          lastGood.delete(address);
          render();
          status.textContent = 'Address watch removed.';
          input.focus();
        } catch { status.textContent = 'The address watch could not be removed.'; }
      });
      const addrCode = node('code', address);
      addrCode.className = 'id-pill';
      item.append(copyableWrap(addrCode, address, 'address'), observation, remove);
      list.append(item);
      renderActivity(address);
    }
  };
  let running = false;
  let again = false;
  let reconnectQueued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async (reconnect = false) => {
    clearTimeout(timer);
    if (signal.aborted || (document.hidden && !reconnect)) return;
    if (running) { again = true; reconnectQueued ||= reconnect; return; }
    running = true;
    try {
      for (const address of store.list()) {
        if (signal.aborted || (document.hidden && !reconnect)) break;
        const { root } = store.decode(address);
        const previousRevision = revision;
        const generation = streamGeneration;
        const result = await observeAddress(client, store.scope, root, signal)
          .catch((): Check => ({ state: 'unavailable' }));
        if (signal.aborted || generation !== streamGeneration || !locations.has(address)) continue;
        const before = lastGood.get(address);
        checks.set(address, result);
        if (result.state === 'ready') {
          for (const [id, change] of changes) {
            if (change.revision > previousRevision) applyStatus(result.activity, id, change.status);
          }
          lastGood.set(address, result.activity);
          if (before) {
            if (BigInt(result.activity.received?.height ?? '0') > BigInt(before.received?.height ?? '0')) {
              status.textContent = 'A watched address received a new confirmed payment.';
            } else if (BigInt(result.activity.spent?.height ?? '0') > BigInt(before.spent?.height ?? '0')) {
              status.textContent = nativeTickerForHrp(store.hrp) + ' from a watched address was spent in a confirmed transaction.';
            }
          }
        }
        renderActivity(address);
      }
    } catch { if (!signal.aborted) status.textContent = 'Address watches are unavailable in this browser.'; }
    finally {
      running = false;
      const force = reconnectQueued;
      reconnectQueued = false;
      if (!signal.aborted && (!document.hidden || force)) timer = setTimeout(() => void refresh(force), again ? 0 : 30_000);
      again = false;
    }
  };
  const track = feed?.track(event => {
    if (event.kind === 'refresh') { void refresh(); return; }
    changes.delete(event.txid);
    changes.set(event.txid, {revision: ++revision, status: event.status});
    if (changes.size > 128) changes.delete(changes.keys().next().value!);
    for (const [address, activity] of lastGood) {
      if (applyStatus(activity, event.txid, event.status)) renderActivity(address);
    }
  }, () => {
    streamGeneration++;
    changes.clear();
    void refresh(true);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      store.add(input.value);
      input.value = '';
      render();
      status.textContent = 'Address is on your watch list.';
      void refresh();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not watch this address.';
      input.focus();
    }
  });
  const wake = () => void refresh();
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', wake);
  }, { once: true });
  try { render(); } catch { status.textContent = 'Address watches are unavailable in this browser.'; }
  void refresh();
  return section;
}
