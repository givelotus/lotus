// Maps between the Explorer's legacy hash routes (`#/blocks/<id>`), which the
// reused record renderers in `src/` still emit, and the Nuxt path routes.
// Both directions are pure so they can be unit tested without a router.

const HEX64 = /^[0-9a-f]{64}$/;

/** Client routes served by the SPA. Keep in sync with stats/web.go and server.mjs. */
export const SPA_ROUTE_PREFIXES = [
  '/stats', '/economics', '/history', '/blocks', '/block/', '/transactions', '/tx/', '/output/',
  '/tokens', '/token/', '/address/', '/watches', '/status', '/mining', '/pool', '/addresses', '/nodes', '/charts/', '/branches', '/live',
] as const;

function splitQuery(route: string): [string, string] {
  const index = route.indexOf('?');
  return index < 0 ? [route, ''] : [route.slice(0, index), route.slice(index)];
}

/** Converts a legacy hash route (without `#`) into a Nuxt path. Returns null when unknown. */
export function legacyToPath(route: string): string | null {
  const [path, query] = splitQuery(route.startsWith('#') ? route.slice(1) : route);
  if (path === '' || path === '/' || path === '/network') return '/' + query;
  if (path === '/stats' || path === '/history' || path === '/blocks' || path === '/transactions' ||
      path === '/status' || path === '/watches' || path === '/live') return path + query;
  if (path === '/price') return '/economics' + query;
  if (path === '/mining-cost') return '/mining' + query;
  if (path === '/assets') return '/tokens' + query;
  if (path === '/branches' || path === '/branches/outputs' || path === '/branches/utxos') {
    const params = new URLSearchParams(query);
    if (path === '/branches/utxos') params.set('unspent', '1');
    const text = params.toString();
    return '/branches' + (text ? '?' + text : '');
  }
  if (/^\/charts\/[a-z_-]+$/.test(path)) return path + query;
  let match = path.match(/^\/blocks\/by-height\/([0-9]{1,20})$/);
  if (match) return '/block/' + match[1];
  match = path.match(/^\/blocks\/([0-9a-f]{64})$/);
  if (match) return '/block/' + match[1];
  match = path.match(/^\/transactions\/by-id\/([0-9a-f]{64})$/);
  if (match) return '/tx/' + match[1];
  match = path.match(/^\/transactions\/by-hash\/([0-9a-f]{64})$/);
  if (match) return '/tx/' + match[1] + '?by=hash';
  match = path.match(/^\/outputs\/([0-9a-f]{64})\/([0-9]{1,10})$/);
  if (match) return '/output/' + match[1] + '/' + match[2];
  match = path.match(/^\/assets\/([0-9a-f]{64})$/);
  if (match) return '/token/' + match[1];
  match = path.match(/^\/address\/([^/?]+)$/);
  if (match) return '/address/' + match[1];
  return null;
}

/** API route used to load a block page parameter (height or 64-hex block ID). */
export function blockApiRoute(id: string): string | null {
  if (/^[0-9]{1,20}$/.test(id)) return '/blocks/by-height/' + BigInt(id).toString();
  if (HEX64.test(id)) return '/blocks/' + id;
  return null;
}

/** API route used to load a transaction page parameter. */
export function transactionApiRoute(id: string, byHash = false): string | null {
  if (!HEX64.test(id)) return null;
  return (byHash ? '/transactions/by-hash/' : '/transactions/by-id/') + id;
}

/** Converts a search API route (from `searchRoute`) into the Nuxt path to visit. */
export function searchResultPath(apiRoute: string): string | null {
  return legacyToPath(apiRoute);
}

/** Whether a path belongs to the SPA (used to decide on index.html fallback in tests). */
export function isSpaPath(path: string): boolean {
  if (path === '/') return true;
  return SPA_ROUTE_PREFIXES.some(prefix => prefix.endsWith('/') ? path.startsWith(prefix) && path.length > prefix.length
    : path === prefix || path.startsWith(prefix + '/'));
}

/** Pages of one record, and the list that holds such records on any network. */
const RECORD_LISTS: [string, string][] = [
  ['/block/', '/blocks'], ['/tx/', '/transactions'], ['/output/', '/transactions'], ['/token/', '/tokens'], ['/address/', '/'],
];

/** The list page for a record page, or null when the path is not one record's page. */
export function recordListPath(path: string): string | null {
  return RECORD_LISTS.find(([prefix]) => path.startsWith(prefix) && path.length > prefix.length)?.[1] ?? null;
}

/**
 * Where the network selector sends this page on another network: the same
 * view, or the matching list when the page shows one record, because a block,
 * transaction, token or address of one network does not exist on another.
 */
export function networkSwitchPath(base: string, path: string): string {
  const target = recordListPath(path) ?? (isSpaPath(path) ? path : '/');
  return base + (target === '/' && base ? '' : target) || '/';
}
