// declarativeNetRequest session rules for PAYMENT-POP (POP v2 section 13.3, P-63).
// Pure: the background applies the list with updateSessionRules.

export const TAB_ID_NONE = -1;
export const PRIORITY = Object.freeze({ strip: 1, attach: 100, reload: 200 });
export const STRIP_RULE_ID = 1;

// Every DNR resource type, so the strip rule also covers main_frame, which a rule
// without resourceTypes would skip.
export const ALL_RESOURCE_TYPES = Object.freeze([
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
  'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other',
]);

/** Escape a literal for RE2. */
export function escapeRe2(text) {
  return text.replace(/[\\^$.|?*+()[\]{}-]/g, '\\$&');
}

/**
 * `^https://<host>(:<port>)?/` for an origin: host lowercase and punycode (as URL gives it),
 * port only when it is not the scheme default. The loopback lab is plain http.
 */
export function audRegexFilter(aud) {
  const url = new URL(aud);
  if (url.origin !== aud || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error('The audience must be an http(s) origin.');
  }
  const port = url.port ? `:${url.port}` : '';
  return `^${url.protocol.slice(0, -1)}://${escapeRe2(url.hostname)}${escapeRe2(port)}/`;
}

/** Exact URL match (used for the one-shot PAYMENT-SIGNATURE reload of one navigation). */
export function exactUrlRegexFilter(url) {
  return `^${escapeRe2(new URL(url).href)}$`;
}

export function hostOf(origin) {
  return new URL(origin).hostname;
}

function setHeader(header, value) {
  return { type: 'modifyHeaders', requestHeaders: [{ header, operation: 'set', value }] };
}

/**
 * The complete session rule set.
 * - tokens: [{ site, aud, token }]
 * - reloads: [{ tabId, aud, header, value, url? }] one-shot rules for the extension's own reloads
 * - tabsByOrigin: { [origin]: tabId[] } tabs whose committed top-level document has that exact
 *   origin (scheme, host and port; see tabs.js)
 *
 * Attach rules are bound to tab ids, never to topDomains: DNR domain conditions ignore the port,
 * so on loopback a page on another port would count as the token's site and could spend its units.
 * A token is attached only to subresource requests, to its aud, from tabs whose top-level origin
 * is exactly the token's site (the origin it was bought for; for a first-party page, its aud).
 * A token whose site has no such tab gets no attach rule at all.
 */
export function buildSessionRules({ tokens = [], reloads = [], tabsByOrigin = {} }) {
  const rules = [{
    id: STRIP_RULE_ID,
    priority: PRIORITY.strip,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'PAYMENT-POP', operation: 'remove' }] },
    condition: { resourceTypes: [...ALL_RESOURCE_TYPES] },
  }];
  let id = STRIP_RULE_ID + 1;
  for (const token of tokens) {
    // Chromium rejects tabIds together with excludedTabIds; a tabIds list never names
    // TAB_ID_NONE, so tab-less requests (service workers, the extension) stay excluded.
    const tabIds = [...new Set((tabsByOrigin[token.site] ?? [])
      .filter(tabId => Number.isSafeInteger(tabId) && tabId >= 0))].sort((a, b) => a - b);
    if (tabIds.length === 0) continue;
    // Subresources only: main_frame is excluded by default and gets a token only via a reload rule.
    // initiatorDomains is host-only (DNR has no initiator-port condition); the tab binding and the
    // anchored, port-exact regexFilter carry the origin check.
    const condition = { regexFilter: audRegexFilter(token.aud), initiatorDomains: [hostOf(token.site)], tabIds };
    rules.push({ id: id++, priority: PRIORITY.attach, action: setHeader('PAYMENT-POP', token.token), condition });
  }
  for (const reload of reloads) {
    if (!Number.isSafeInteger(reload.tabId) || reload.tabId < 0) continue;
    rules.push({
      id: id++,
      priority: PRIORITY.reload,
      action: setHeader(reload.header, reload.value),
      condition: {
        tabIds: [reload.tabId],
        resourceTypes: ['main_frame'],
        regexFilter: reload.url ? exactUrlRegexFilter(reload.url) : audRegexFilter(reload.aud),
      },
    });
  }
  return rules;
}
