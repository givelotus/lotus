// Tab binding of PAYMENT-POP attach rules: DNR ignores ports, so attach rules are bound to tabs
// whose top-level origin (scheme, host, port) is the token's site. Pure helpers first, then the
// real background client (extension/pop/client.js) against a fake `chrome` with a small DNR
// evaluator, including a service-worker restart.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PRIORITY } from '../extension/pop/dnr.js';
import {
  boundOrigin, commitTab, failNavigation, rebuildTabs, startNavigation, tabOrigin, tabsByOrigin, urlChanged,
} from '../extension/pop/tabs.js';

const site = 'http://127.0.0.1:8402';
const otherPort = 'http://127.0.0.1:9999';

test('tab binding helpers: exact origins, departures, failures and rebuilds', () => {
  assert.equal(tabOrigin(`${site}/page?x=1`), site);
  assert.equal(tabOrigin('about:blank'), '');
  assert.equal(tabOrigin('data:text/html,hi'), '');
  assert.equal(tabOrigin('chrome-extension://abc/index.html'), '');
  assert.equal(tabOrigin('not a url'), '');

  const tab = commitTab({}, `${site}/page`);
  assert.equal(boundOrigin(tab), site);
  // A reload or a same-origin navigation keeps the binding.
  assert.equal(boundOrigin(startNavigation(tab, `${site}/other`)), site);
  // Another port is another origin: the tab is unbound until the next commit.
  assert.equal(boundOrigin(startNavigation(tab, `${otherPort}/page`)), '');
  assert.equal(boundOrigin(urlChanged({ ...tab }, `${otherPort}/page`)), '', 'onUpdated does not clear a departure');
  assert.equal(boundOrigin(failNavigation({ ...tab })), site, 'an aborted navigation keeps the current document');
  assert.equal(boundOrigin(commitTab(tab, `${otherPort}/page`)), otherPort);
  assert.equal(boundOrigin(commitTab(tab, 'https://example.com/')), 'https://example.com');
  assert.equal(boundOrigin(commitTab(tab, 'about:blank')), '');
  assert.equal(boundOrigin(startNavigation(tab, `${site}/`)), '', 'an unbound tab stays unbound until it commits');

  const stored = {
    1: { site, leaving: true, reloaded: true, declined: ['k'] },
    2: { site },
    3: { site }, // closed while the worker was gone
  };
  const rebuilt = rebuildTabs(stored, [
    { id: 1, url: `${site}/paid` },
    { id: 2, url: `${otherPort}/page` },
    { id: 4 }, // no host access: Chrome omits the url
    { id: 5, url: `${site}/page`, pendingUrl: `${otherPort}/x` },
    { id: 6, url: `${site}/page`, pendingUrl: `${site}/next` },
    { id: -1, url: `${site}/` },
  ]);
  assert.deepEqual(Object.keys(rebuilt).sort(), ['1', '2', '4', '5', '6']);
  assert.deepEqual(rebuilt[1], { site, leaving: false, reloaded: true, declined: ['k'] });
  assert.deepEqual(tabsByOrigin(rebuilt), { [site]: [1, 6], [otherPort]: [2] });
});

// ---- a fake chrome for the background client ----

function event() {
  const listeners = [];
  return { listeners, addListener: fn => listeners.push(fn), fire: (...args) => listeners.map(fn => fn(...args)) };
}

function area(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(values) { for (const [k, v] of Object.entries(values)) data[k] = structuredClone(v); },
    async setAccessLevel() {},
  };
}

function fakeChrome({ local, session, tabs, rules = [] }) {
  const state = { rules: structuredClone(rules), tabs };
  const chrome = {
    runtime: { id: 'vase', onMessage: event(), getURL: path => `chrome-extension://vase/${path}` },
    storage: { local, session },
    declarativeNetRequest: {
      async getSessionRules() { return structuredClone(state.rules); },
      async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
        const ids = new Set(removeRuleIds);
        const next = state.rules.filter(rule => !ids.has(rule.id));
        for (const rule of addRules) {
          if (next.some(r => r.id === rule.id)) throw new Error(`duplicate rule id ${rule.id}`);
          if (rule.condition.tabIds && rule.condition.excludedTabIds) throw new Error('tabIds with excludedTabIds');
          if (Array.isArray(rule.condition.tabIds) && rule.condition.tabIds.length === 0) throw new Error('empty tabIds');
          next.push(structuredClone(rule));
        }
        state.rules = next;
      },
    },
    webRequest: { onHeadersReceived: event(), onBeforeRedirect: event() },
    webNavigation: { onCommitted: event(), onBeforeNavigate: event(), onErrorOccurred: event() },
    tabs: {
      onRemoved: event(), onUpdated: event(),
      async query() { return structuredClone(state.tabs); },
      async get(id) {
        const tab = state.tabs.find(t => t.id === id);
        if (!tab) throw new Error('no tab');
        return structuredClone(tab);
      },
      async reload() {},
      async update() {},
      sendMessage: async () => {},
    },
    windows: { onRemoved: event(), create: async () => { throw new Error('no windows'); }, remove: async () => {} },
    alarms: { onAlarm: event(), get: async () => undefined, create: async () => {} },
    action: { setBadgeText: async () => {}, setTitle: async () => {} },
  };
  return { chrome, state };
}

/** The PAYMENT-POP value a request would carry under these session rules (null: none). */
function popHeader(rules, { url, tabId, initiator, type = 'xmlhttprequest' }) {
  const matching = rules.filter(rule => {
    const c = rule.condition;
    if (c.resourceTypes ? !c.resourceTypes.includes(type) : type === 'main_frame') return false;
    if (c.regexFilter && !new RegExp(c.regexFilter).test(url)) return false;
    if (c.tabIds && !c.tabIds.includes(tabId)) return false;
    if (c.excludedTabIds?.includes(tabId)) return false;
    if (c.initiatorDomains) {
      const host = initiator ? new URL(initiator).hostname : '';
      if (!c.initiatorDomains.some(d => host === d || host.endsWith(`.${d}`))) return false;
    }
    return rule.action.requestHeaders?.some(h => h.header === 'PAYMENT-POP');
  }).sort((a, b) => b.priority - a.priority);
  const top = matching[0]?.action.requestHeaders.find(h => h.header === 'PAYMENT-POP');
  return top?.operation === 'set' ? top.value : null;
}

const settle = async () => {
  for (let i = 0; i < 200; i += 1) await new Promise(resolve => setImmediate(resolve));
};

const nowUnix = () => Math.floor(Date.now() / 1000);
const token = { site, aud: site, token: 'pop.SAME', scope: 'api', units: '10', remaining: '10', cost: '1', exp: nowUnix() + 3600, jti: 'j1' };

let generation = 0;
async function startWorker(fake) {
  globalThis.chrome = fake.chrome;
  generation += 1;
  // A fresh module instance stands for a fresh service worker.
  const { installPopClient } = await import(`../extension/pop/client.js?worker=${generation}`);
  installPopClient();
  await settle();
}

const api = `${site}/api/fortune`;
const fetchFrom = (tabId, initiator) => ({ url: api, tabId, initiator });

test('background client: only tabs on the token\'s exact origin get PAYMENT-POP; bindings follow navigation and survive a worker restart', async (t) => {
  t.after(() => { delete globalThis.chrome; });
  const local = area({ 'pop.tokens': [token] });
  const session = area();
  // Tab 1 shows the token's site; tab 2 a page on another loopback port; tab 3 no lab page.
  const tabs = [{ id: 1, url: `${site}/page` }, { id: 2, url: `${otherPort}/page` }, { id: 3 }];
  // Rules left by an earlier worker that bound everything by host (the bug) are replaced.
  const stale = [{ id: 2, priority: PRIORITY.attach, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'PAYMENT-POP', operation: 'set', value: 'pop.SAME' }] }, condition: { regexFilter: '^http://127\\.0\\.0\\.1:8402/', topDomains: ['127.0.0.1'], initiatorDomains: ['127.0.0.1'] } }];
  const fake = fakeChrome({ local, session, tabs, rules: stale });
  await startWorker(fake);
  const { chrome, state } = fake;

  // Rebuilt from the live tabs: same-origin tab attaches; the other-port tab and tab-less requests do not.
  assert.equal(popHeader(state.rules, fetchFrom(1, site)), 'pop.SAME');
  assert.equal(popHeader(state.rules, fetchFrom(2, otherPort)), null, 'other-port tab gets no token');
  assert.equal(popHeader(state.rules, fetchFrom(3, 'https://example.com')), null);
  assert.equal(popHeader(state.rules, fetchFrom(-1, site)), null, 'no tab, no token');
  assert.equal(popHeader(state.rules, { url: api, tabId: 1, initiator: site, type: 'main_frame' }), null, 'navigations never');
  assert.equal(state.rules.find(rule => rule.priority === PRIORITY.strip).condition.resourceTypes.includes('main_frame'), true);
  assert.ok(state.rules.every(rule => !rule.condition.topDomains));

  // Tab 2 navigates (top level) to the token's site: bound once it commits.
  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 2, frameId: 0, url: `${site}/page`, timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), null, 'not before the commit');
  chrome.webNavigation.onCommitted.fire({ tabId: 2, frameId: 0, url: `${site}/page`, transitionType: 'link', timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), 'pop.SAME');

  // Tab 1 navigates away to another port: unbound as soon as the navigation starts.
  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 1, frameId: 0, url: `${otherPort}/evil`, timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(1, site)), null, 'unbound while leaving');
  chrome.webNavigation.onCommitted.fire({ tabId: 1, frameId: 0, url: `${otherPort}/evil`, transitionType: 'link', timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(1, otherPort)), null, 'the other-port page never inherits the token');
  assert.deepEqual(state.rules.filter(r => r.priority === PRIORITY.attach).flatMap(r => r.condition.tabIds), [2]);

  // An aborted departure keeps the current binding; a same-origin navigation never drops it.
  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 2, frameId: 0, url: 'https://example.com/', timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), null);
  chrome.webNavigation.onErrorOccurred.fire({ tabId: 2, frameId: 0, url: 'https://example.com/', error: 'net::ERR_ABORTED' });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), 'pop.SAME');
  chrome.webNavigation.onBeforeNavigate.fire({ tabId: 2, frameId: 0, url: `${site}/next`, timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), 'pop.SAME');

  // A main-frame redirect to another port unbinds like a navigation there.
  chrome.webRequest.onBeforeRedirect.fire({ tabId: 2, frameId: 0, type: 'main_frame', url: `${site}/next`, redirectUrl: `${otherPort}/x` });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), null);
  chrome.webNavigation.onCommitted.fire({ tabId: 2, frameId: 0, url: `${site}/next`, transitionType: 'link', timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), 'pop.SAME');

  // Subframe and prerender commits never bind a tab.
  chrome.webNavigation.onCommitted.fire({ tabId: 1, frameId: 5, url: `${site}/frame`, transitionType: 'auto_subframe', timeStamp: Date.now() });
  chrome.webNavigation.onCommitted.fire({ tabId: 1, frameId: 0, documentLifecycle: 'prerender', url: `${site}/pre`, transitionType: 'link', timeStamp: Date.now() });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(1, site)), null);

  // tabs.onUpdated with a committed URL follows it.
  chrome.tabs.onUpdated.fire(1, { url: `${site}/activated` }, { id: 1, url: `${site}/activated` });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(1, site)), 'pop.SAME');
  chrome.tabs.onUpdated.fire(1, { url: `${otherPort}/x` }, { id: 1, url: `${otherPort}/x` });
  await settle();
  assert.equal(popHeader(state.rules, fetchFrom(1, otherPort)), null);

  // Closing a tab removes its binding.
  chrome.tabs.onRemoved.fire(2);
  await settle();
  assert.equal(state.rules.filter(r => r.priority === PRIORITY.attach).length, 0, 'no bound tab, no attach rule');
  assert.equal(popHeader(state.rules, fetchFrom(2, site)), null);

  // Service-worker restart: events were missed meanwhile (tab 1 moved to the site, tab 5 opened on
  // the site, tab 4 opened on the other port). Session storage still holds the old view.
  fake.state.tabs = [{ id: 1, url: `${site}/page` }, { id: 4, url: `${otherPort}/page` }, { id: 5, url: `${site}/b` }];
  await startWorker(fake);
  assert.deepEqual(state.rules.filter(r => r.priority === PRIORITY.attach).flatMap(r => r.condition.tabIds), [1, 5]);
  assert.equal(popHeader(state.rules, fetchFrom(1, site)), 'pop.SAME');
  assert.equal(popHeader(state.rules, fetchFrom(5, site)), 'pop.SAME');
  assert.equal(popHeader(state.rules, fetchFrom(4, otherPort)), null, 'other-port tab gets no token after a restart');
  assert.deepEqual(Object.keys(session.data['pop.tabs']).sort(), ['1', '4', '5']);
});

test('background client: an other-port page cannot update a token\'s remaining count', async (t) => {
  t.after(() => { delete globalThis.chrome; });
  const local = area({ 'pop.tokens': [token] });
  const fake = fakeChrome({ local, session: area(), tabs: [{ id: 1, url: `${site}/page` }, { id: 2, url: `${otherPort}/page` }] });
  await startWorker(fake);
  const { chrome } = fake;
  const response = (tabId, initiator, headers) => ({
    tabId, frameId: 0, type: 'xmlhttprequest', url: api, initiator, statusCode: 200, method: 'GET',
    responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })), timeStamp: Date.now(),
  });
  chrome.webRequest.onHeadersReceived.fire(response(2, otherPort, { 'payment-pop-remaining': '0' }));
  await settle();
  assert.equal(local.data['pop.tokens'][0].remaining, '10', 'other-port initiator ignored (port-aware initiator check)');
  chrome.webRequest.onHeadersReceived.fire(response(1, otherPort, { 'payment-pop-remaining': '0' }));
  await settle();
  assert.equal(local.data['pop.tokens'][0].remaining, '10', 'an other-port frame inside a bound tab is ignored too');
  chrome.webRequest.onHeadersReceived.fire(response(1, site, { 'payment-pop-remaining': '7' }));
  await settle();
  assert.equal(local.data['pop.tokens'][0].remaining, '7');
});
