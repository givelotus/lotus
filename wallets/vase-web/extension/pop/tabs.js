// Tab binding for PAYMENT-POP attach rules (POP v2 section 13.3, P-63). Pure: the background keeps
// the per-tab records in chrome.storage.session and feeds them to buildSessionRules.
//
// declarativeNetRequest matches hosts, not origins: topDomains and initiatorDomains both ignore
// the port, so on the loopback lab a page on 127.0.0.1:<other port> is "the same site" as the
// token's site. Attach rules are therefore bound to tab ids instead: a token is attached only to
// requests from tabs whose committed top-level document has exactly the token's site origin
// (scheme, host and port). A tab record's binding is:
//   site     the origin of the committed top-level document ('' when none, or not http(s))
//   leaving  a top-level navigation (or redirect) to another origin has started and has not
//            committed or failed yet; the tab is unbound meanwhile, so the next document never
//            inherits the binding before the commit has been processed.

/** The http(s) origin of a URL, else ''. (`URL.origin` gives 'null' for about:, data: and blob:.) */
export function tabOrigin(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

/** The origin the tab is bound to now, or '' when it is unbound. */
export function boundOrigin(tab) {
  return tab && !tab.leaving && typeof tab.site === 'string' ? tab.site : '';
}

/** A top-level document committed in the tab: bind it to that document's origin. */
export function commitTab(tab, url) {
  tab.site = tabOrigin(url);
  tab.leaving = false;
  return tab;
}

/**
 * A top-level navigation (or a main-frame redirect) toward `url` started in the tab. Leaving the
 * bound origin unbinds the tab until the next commit; staying on it keeps the binding (a reload or
 * a same-origin navigation keeps attaching to the current document's own requests).
 */
export function startNavigation(tab, url) {
  tab.leaving = Boolean(tab.site) && tabOrigin(url) !== tab.site;
  return tab;
}

/** The top-level navigation failed or was aborted: the current document stays, and so does its binding. */
export function failNavigation(tab) {
  tab.leaving = false;
  return tab;
}

/**
 * tabs.onUpdated reported a new committed URL (changeInfo.url): follow it, without clearing a
 * pending cross-origin departure (only the commit or failure of that navigation clears it).
 */
export function urlChanged(tab, url) {
  tab.site = tabOrigin(url);
  return tab;
}

/**
 * Rebuild the records after a service-worker start from chrome.tabs.query({}): records of closed
 * tabs are dropped, other per-tab state is kept, and every binding is recomputed from the tab's
 * committed URL. Without host access to a tab's page Chrome omits its url, which leaves it unbound.
 * A visible pendingUrl on another origin marks the tab as leaving.
 */
export function rebuildTabs(stored, liveTabs) {
  const next = {};
  for (const live of liveTabs ?? []) {
    if (!Number.isSafeInteger(live?.id) || live.id < 0) continue;
    const tab = { ...(stored?.[live.id] ?? {}) };
    tab.site = tabOrigin(live.url ?? '');
    tab.leaving = Boolean(tab.site) && Boolean(live.pendingUrl) && tabOrigin(live.pendingUrl) !== tab.site;
    next[live.id] = tab;
  }
  return next;
}

/** `{ [origin]: tabId[] }` of the bound tabs, for buildSessionRules. */
export function tabsByOrigin(tabs) {
  const map = {};
  for (const [id, tab] of Object.entries(tabs ?? {})) {
    const origin = boundOrigin(tab);
    const tabId = Number(id);
    if (origin && Number.isSafeInteger(tabId) && tabId >= 0) (map[origin] ??= []).push(tabId);
  }
  return map;
}
