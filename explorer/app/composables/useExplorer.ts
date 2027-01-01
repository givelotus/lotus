import { reactive, shallowRef } from 'vue';
import { ApiError, Client, PinnedView } from '~~/src/client';
import { TransactionWatches } from '~~/src/watches';
import { AddressWatches } from '~~/src/address-watches';
import { nativeHrp } from '~~/src/network-base';
import { readBootConfig, resolveApiBase, DEFAULT_NETWORK_LABEL, DEFAULT_NODE_HASH_ORDER, type ExplorerBootConfig } from '~/utils/boot-config';
import { describeLoadError } from '~/utils/legacy-render';
import { recordListPath } from '~/utils/routes';

export interface ExplorerNotice {
  message: string;
  error: boolean;
  retry?: () => void;
  action?: { label: string; run: () => void };
}

interface ExplorerState {
  config: ExplorerBootConfig;
  apiBase: string;
  notice: ExplorerNotice | null;
  busy: boolean;
  /** Set once the first page is on the screen. */
  started: boolean;
  stale: boolean;
}

const state = reactive<ExplorerState>({
  config: {
    pinned: false, networkLabel: DEFAULT_NETWORK_LABEL, testnetReference: false,
    watchScope: '', watchHrp: '', resetBranch: false, hashOrder: DEFAULT_NODE_HASH_ORDER, dailyStats: false, liveTraffic: false,
    networks: [], networkBase: '',
  },
  apiBase: '',
  notice: null,
  busy: false,
  started: false,
  stale: false,
});
const client = shallowRef<Client | null>(null);
let transactionWatches: TransactionWatches | undefined;
let addressWatches: AddressWatches | undefined;
let initialized = false;

/** Initializes configuration from the injected index.html markers. Idempotent. */
export function initExplorer(doc: Document = document, href: string = location.href, storage?: Storage) {
  if (initialized) return;
  initialized = true;
  state.config = readBootConfig(doc);
  let session: Storage | undefined = storage;
  try { session ??= window.sessionStorage; } catch { /* storage unavailable */ }
  try {
    connect(resolveApiBase(state.config, href, session), false);
  } catch (error) {
    setNotice({ message: error instanceof Error ? error.message : String(error), error: true });
  }
  try {
    const scope = state.config.watchScope;
    if (scope) {
      transactionWatches = new TransactionWatches(scope, window.localStorage);
      if (state.config.watchHrp) {
        addressWatches = new AddressWatches(scope, state.config.watchHrp, window.localStorage,
          state.config.resetBranch, state.config.hashOrder);
      }
    }
  } catch { /* Local storage can be unavailable in private browsing. */ }
}

/** Test hook: forget the singleton so a fresh document can be read. */
export function resetExplorerForTests() {
  initialized = false;
  client.value = null;
  transactionWatches = undefined;
  addressWatches = undefined;
  state.notice = null;
  state.busy = false;
  state.started = false;
  state.stale = false;
}

export function connect(base: string, remember = true) {
  let next: Client;
  try { next = new Client(base.trim()); }
  catch { throw new Error('Enter a valid http:// or https:// Chronik API origin without credentials, query, or fragment.'); }
  client.value = next;
  state.apiBase = next.base;
  if (remember) {
    try { sessionStorage.setItem('lotus-explorer-base', next.base); } catch { /* storage unavailable */ }
  }
}

export function setNotice(notice: ExplorerNotice | null) {
  state.notice = notice;
}

export function useExplorer() {
  return {
    state,
    client,
    get transactionWatches() { return transactionWatches; },
    get addressWatches() { return addressWatches; },
    /** How this network writes the address of a branch root. */
    get addressFormat() { return { hrp: state.config.watchHrp || nativeHrp(), hashOrder: state.config.hashOrder }; },
    requireClient(): Client {
      if (!client.value) throw new Error('No Chronik API origin is configured.');
      return client.value;
    },
    pinnedView(signal: AbortSignal) {
      const c = client.value;
      if (!c) throw new Error('No Chronik API origin is configured.');
      return new PinnedView(c, signal);
    },
    setNotice,
    reportError(error: unknown, route: string, hasPrevious: boolean, retry?: () => void) {
      const { message, retry: canRetry } = describeLoadError(error, { route, hasPrevious });
      if (error instanceof ApiError && error.status === 503) state.stale = hasPrevious;
      // A record that is missing here may belong to another network this host
      // serves: links made before mainnet shared the host name testnet records.
      const here = location.pathname.slice(state.config.networkBase.length) || '/';
      const other = error instanceof ApiError && error.status === 404 && recordListPath(here)
        ? state.config.networks.find(network => network.base !== state.config.networkBase)
        : undefined;
      setNotice({
        message,
        error: true,
        retry: canRetry ? retry : undefined,
        action: other && { label: 'Look on ' + other.name, run: () => { location.assign(other.base + here + location.search); } },
      });
    },
  };
}
