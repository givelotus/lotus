// Reads the runtime configuration that the Go `explorer/stats` server (and the
// Node `server.mjs` dev server) inject by rewriting markers in index.html.
// The marker contract is unchanged from the vanilla UI:
//   body[data-watch-scope|data-watch-hrp|data-watch-branch-domain|data-hash-order|data-daily-stats]
//   <p class="network-label">LOTUS EXPLORER</p>     (replaced by the network label)
//   <div aria-label="Network" hidden>               (unhidden for testnet reference)
//   <form id="connect">                              (gains `hidden` when pinned)
// A server that serves several networks on one host also fills
//   body[data-networks]      JSON list of {id, name, base} for the network selector
//   body[data-network-base]  this page's own entry in that list ("" is the default network)
import { DEFAULT_NODE_HASH_ORDER, type NodeHashOrder } from '~~/src/address-codec';
import { networkBase } from '~~/src/network-base';

export { DEFAULT_NODE_HASH_ORDER, type NodeHashOrder };

export interface ExplorerBootConfig {
  /** Same-origin pinned deployment (no custom Chronik origin form). */
  pinned: boolean;
  networkLabel: string;
  testnetReference: boolean;
  watchScope: string;
  watchHrp: string;
  resetBranch: boolean;
  hashOrder: NodeHashOrder;
  dailyStats: boolean;
  liveTraffic: boolean;
  /** Networks this host serves, default first; empty when it serves only one. */
  networks: ExplorerNetwork[];
  /** Path prefix that names this page's network ("" for the default network). */
  networkBase: string;
}

export interface ExplorerNetwork {
  id: string;
  name: string;
  /** Path prefix of the network's pages and API ("" for the default network). */
  base: string;
}

/** The server's network list. Anything malformed yields no selector. */
function readNetworks(raw: string | undefined): ExplorerNetwork[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const networks: ExplorerNetwork[] = [];
    for (const item of list as Record<string, unknown>[]) {
      const { id, name, base } = item ?? {};
      if (typeof id !== 'string' || typeof name !== 'string' || typeof base !== 'string') return [];
      if (!/^[a-z][a-z0-9]{0,15}$/.test(id) || !name || (base !== '' && base !== '/' + id)) return [];
      networks.push({ id, name, base });
    }
    return networks;
  } catch { return []; }
}

export const DEFAULT_NETWORK_LABEL = 'LOTUS EXPLORER';

export function readBootConfig(doc: Document): ExplorerBootConfig {
  const body = doc.body;
  const label = doc.querySelector('#explorer-boot .network-label')?.textContent?.trim();
  const network = doc.querySelector('#explorer-boot [aria-label="Network"]');
  const connect = doc.querySelector('#explorer-boot #connect');
  const rawHashOrder = body?.dataset.hashOrder;
  const hashOrder: NodeHashOrder = rawHashOrder === 'native' || rawHashOrder === 'reverse-native'
    ? rawHashOrder
    : DEFAULT_NODE_HASH_ORDER;
  return {
    pinned: connect ? connect.hasAttribute('hidden') : false,
    networkLabel: label || DEFAULT_NETWORK_LABEL,
    testnetReference: network ? !network.hasAttribute('hidden') : false,
    watchScope: body?.dataset.watchScope ?? '',
    watchHrp: body?.dataset.watchHrp ?? '',
    resetBranch: body?.dataset.watchBranchDomain === 'reset',
    hashOrder,
    dailyStats: body?.dataset.dailyStats === 'true',
    liveTraffic: body?.dataset.liveTraffic === '1',
    networks: readNetworks(body?.dataset.networks),
    networkBase: networkBase(doc),
  };
}

/** Chronik API base: this network on the same origin when pinned, otherwise `?api=`, session, or same origin. */
export function resolveApiBase(config: ExplorerBootConfig, href: string, session?: Pick<Storage, 'getItem'>): string {
  const url = new URL(href);
  if (config.pinned) return url.origin + config.networkBase;
  let stored: string | null = null;
  try { stored = session?.getItem('lotus-explorer-base') ?? null; } catch { /* storage unavailable */ }
  return url.searchParams.get('api') ?? stored ?? url.origin;
}
