// The public servers of the other chains that Vase asks in a cross-chain swap:
// the one list for the wallet (which asks at least two independent servers on
// mainnet and waits when they differ or one is silent) and for `scripts/live-server.mjs`,
// whose `connect-src` has to let the page reach every server.

export const DEFAULT_FOREIGN_ENDPOINTS = Object.freeze({
  bitcoin: Object.freeze({
    mainnet: 'https://mempool.space/api',
    testnet: 'https://mempool.space/testnet/api',
    regtest: 'http://127.0.0.1:3002',
  }),
  bitcoincash: Object.freeze({
    mainnet: 'https://api.haskoin.com/bch',
    testnet: 'https://chronik-testnet.bch.lotus.net',
    regtest: 'http://127.0.0.1:3003',
  }),
  ecash: Object.freeze({
    mainnet: 'https://chronik.e.cash',
    testnet: 'https://chronik-testnet.e.cash',
    regtest: 'http://127.0.0.1:3004',
  }),
  dogecoin: Object.freeze({
    mainnet: 'https://api.blockcypher.com/v1/doge/main',
    testnet: 'https://doge-testnet.blockbook.lotus.net',
    regtest: 'http://127.0.0.1:3005',
  }),
});

/**
 * Independent public servers per chain and network (at least two unrelated
 * operators on mainnet for Bitcoin, Bitcoin Cash, eCash, and Dogecoin).
 * - Bitcoin: Mempool (`mempool.space`) + Blockstream (`blockstream.info`)
 * - Bitcoin Cash: Haskoin (`api.haskoin.com/bch`) + Blockchair (`api.blockchair.com/bitcoin-cash`)
 * - eCash: Bitcoin ABC (`chronik.e.cash`) + Fabien (`chronik-native1.fabien.cash`) + Pay2Stay (`chronik.pay2stay.com/xec`)
 * - Dogecoin: BlockCypher (`api.blockcypher.com/v1/doge/main`) + Blockchair (`api.blockchair.com/dogecoin`)
 */
export const DEFAULT_FOREIGN_ENDPOINT_LISTS = Object.freeze({
  bitcoin: Object.freeze({
    mainnet: Object.freeze(['https://mempool.space/api', 'https://blockstream.info/api']),
    testnet: Object.freeze(['https://mempool.space/testnet/api', 'https://blockstream.info/testnet/api']),
    regtest: Object.freeze(['http://127.0.0.1:3002']),
  }),
  bitcoincash: Object.freeze({
    mainnet: Object.freeze(['https://api.haskoin.com/bch', 'https://api.blockchair.com/bitcoin-cash']),
    testnet: Object.freeze(['https://chronik-testnet.bch.lotus.net']),
    regtest: Object.freeze(['http://127.0.0.1:3003']),
  }),
  ecash: Object.freeze({
    mainnet: Object.freeze([
      'https://chronik.e.cash',
      'https://chronik-native1.fabien.cash',
      'https://chronik.pay2stay.com/xec',
    ]),
    testnet: Object.freeze(['https://chronik-testnet.e.cash']),
    regtest: Object.freeze(['http://127.0.0.1:3004']),
  }),
  dogecoin: Object.freeze({
    mainnet: Object.freeze([
      'https://api.blockcypher.com/v1/doge/main',
      'https://api.blockchair.com/dogecoin',
    ]),
    testnet: Object.freeze(['https://doge-testnet.blockbook.lotus.net']),
    regtest: Object.freeze(['http://127.0.0.1:3005']),
  }),
});

/**
 * Resolve optional wallet-configured foreign-chain endpoints from build/runtime
 * environment `VITE_VASE_FOREIGN_ENDPOINTS` (JSON). Each chain entry may be a
 * URL string, an array of URL strings, or a `{ mainnet, testnet, regtest }` map
 * of URL strings or arrays. Falls back to `DEFAULT_FOREIGN_ENDPOINT_LISTS`.
 */
export function resolveConfiguredForeignEndpoints(env = import.meta?.env ?? globalThis.process?.env ?? {}) {
  const raw = env?.VITE_VASE_FOREIGN_ENDPOINTS;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.error('[vase] Invalid VITE_VASE_FOREIGN_ENDPOINTS JSON:', err);
    return {};
  }
}

function toUrlList(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value.filter((u) => typeof u === 'string' && u.trim()).map((u) => u.trim());
  }
  return [];
}

/** All configured servers of `chain` on `network` (or our defaults when unset). */
export function foreignEndpoints(endpoints, chain, network) {
  const configured = endpoints?.[chain];
  for (const candidate of [configured?.[network], configured]) {
    const list = toUrlList(candidate);
    if (list.length > 0) return list;
  }
  return [...(DEFAULT_FOREIGN_ENDPOINT_LISTS[chain]?.[network] ?? [])];
}

/** The primary server of `chain` on `network`: the first configured one, or ours. */
export function foreignEndpoint(endpoints, chain, network) {
  return foreignEndpoints(endpoints, chain, network)[0];
}

/** The origins that a page needs for swaps on `networks`. */
export function foreignOrigins(networks, endpoints = resolveConfiguredForeignEndpoints()) {
  const servers = networks.flatMap((network) =>
    Object.keys(DEFAULT_FOREIGN_ENDPOINTS).flatMap((chain) => foreignEndpoints(endpoints, chain, network)),
  );
  return [...new Set(servers.filter((url) => URL.canParse(url)).map((url) => new URL(url).origin))];
}
