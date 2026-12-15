// Reads the runtime configuration that the Go `explorer/stats` server (and the
// Node `server.mjs` dev server) inject by rewriting markers in index.html.
// The marker contract is unchanged from the vanilla UI:
//   body[data-watch-scope|data-watch-hrp|data-watch-branch-domain|data-daily-stats]
//   <p class="network-label">LOTUS EXPLORER</p>     (replaced by the network label)
//   <div aria-label="Network" hidden>               (unhidden for testnet reference)
//   <form id="connect">                              (gains `hidden` when pinned)

export interface ExplorerBootConfig {
  /** Same-origin pinned deployment (no custom Chronik origin form). */
  pinned: boolean;
  networkLabel: string;
  testnetReference: boolean;
  watchScope: string;
  watchHrp: string;
  resetBranch: boolean;
  dailyStats: boolean;
}

export const DEFAULT_NETWORK_LABEL = 'LOTUS EXPLORER';

export function readBootConfig(doc: Document): ExplorerBootConfig {
  const body = doc.body;
  const label = doc.querySelector('#explorer-boot .network-label')?.textContent?.trim();
  const network = doc.querySelector('#explorer-boot [aria-label="Network"]');
  const connect = doc.querySelector('#explorer-boot #connect');
  return {
    pinned: connect ? connect.hasAttribute('hidden') : false,
    networkLabel: label || DEFAULT_NETWORK_LABEL,
    testnetReference: network ? !network.hasAttribute('hidden') : false,
    watchScope: body?.dataset.watchScope ?? '',
    watchHrp: body?.dataset.watchHrp ?? '',
    resetBranch: body?.dataset.watchBranchDomain === 'reset',
    dailyStats: body?.dataset.dailyStats === 'true',
  };
}

/** Chronik API origin: same origin when pinned, otherwise `?api=`, session, or same origin. */
export function resolveApiBase(config: ExplorerBootConfig, href: string, session?: Pick<Storage, 'getItem'>): string {
  const url = new URL(href);
  if (config.pinned) return url.origin;
  let stored: string | null = null;
  try { stored = session?.getItem('lotus-explorer-base') ?? null; } catch { /* storage unavailable */ }
  return url.searchParams.get('api') ?? stored ?? url.origin;
}
