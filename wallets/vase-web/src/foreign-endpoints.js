// The servers of the other chains that Vase asks in a cross-chain swap: the one list for the wallet,
// which asks them, and for `scripts/live-server.mjs`, whose `connect-src` has to let the page do it.
// A server that is missing there cannot be asked at all, and then no claim or refund goes out.

export const DEFAULT_FOREIGN_ENDPOINTS = Object.freeze({
  bitcoin: Object.freeze({
    mainnet: 'https://mempool.space/api',
    testnet: 'https://mempool.space/testnet/api',
    regtest: 'http://127.0.0.1:3002',
  }),
  bitcoincash: Object.freeze({
    mainnet: 'https://chronik.bch.lotus.net',
    testnet: 'https://chronik-testnet.bch.lotus.net',
    regtest: 'http://127.0.0.1:3003',
  }),
  ecash: Object.freeze({
    mainnet: 'https://chronik.be.cash/xec',
    testnet: 'https://chronik-testnet.be.cash/xec',
    regtest: 'http://127.0.0.1:3004',
  }),
  dogecoin: Object.freeze({
    mainnet: 'https://doge1.trezor.io',
    testnet: 'https://doge-testnet.blockbook.lotus.net',
    regtest: 'http://127.0.0.1:3005',
  }),
});

/**
 * Resolve optional wallet-configured foreign-chain endpoints from build/runtime
 * environment `VITE_VASE_FOREIGN_ENDPOINTS` (JSON). Falls back to
 * `DEFAULT_FOREIGN_ENDPOINTS` when unset. The build and the gateway read the same variable.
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

/** The server of `chain` on `network`: the configured one (one per network, or one for all), or ours. */
export function foreignEndpoint(endpoints, chain, network) {
  const configured = endpoints?.[chain];
  return [configured?.[network], configured, DEFAULT_FOREIGN_ENDPOINTS[chain]?.[network]].find((url) => typeof url === 'string');
}

/** The origins that a page needs for swaps on `networks`. */
export function foreignOrigins(networks, endpoints = resolveConfiguredForeignEndpoints()) {
  const servers = networks.flatMap((network) => Object.keys(DEFAULT_FOREIGN_ENDPOINTS).map((chain) => foreignEndpoint(endpoints, chain, network)));
  return [...new Set(servers.filter((url) => URL.canParse(url)).map((url) => new URL(url).origin))];
}
