// Paid requests in the background of the Vase extension: the wallet side of the x402-lotus
// gateway's prepaid tokens (its docs/pop2/SPEC.md section 13, P-63, P-64).
//
// It observes 402 responses in tabs, buys a prepaid token from the offer's purchaseUrl, attaches
// tokens with declarativeNetRequest session rules and reloads the tab at most once per navigation.
// A page without a token offer can be paid per request, for top-level GET navigations only.
// Every payment is a `wallet_fulfillIntent` request to Vase's own wallet (`pay`, from
// background.js), so the approval window, the per-site allowances and the signing are the
// wallet's. Wire details live in wire.js.
import {
  HEADER_POP, HEADER_REMAINING, HEADER_REQUIRED, HEADER_RESPONSE, HEADER_SIGNATURE, BROADCAST_MARGIN_SECONDS,
  buildPaymentPayload, decodePaymentRequired, encodePaymentHeader, hasLotusOffer, isPayableOrigin, makeClaim,
  mayBuyAfter, originOf, parseGrant, parsePopOffer, parsePopPurchase, parseUint64, purchaseOutcome,
  refusalCode, retryDelaySeconds, selectLotusAccept, selectProduct, tokenAction,
} from './wire.js';
import { dropToken, liveToken, pruneTokens, putToken, setRemaining, tokenKey } from './tokens.js';
import { buildSessionRules } from './dnr.js';
import { boundOrigin, commitTab, failNavigation, rebuildTabs, startNavigation, tabOrigin, tabsByOrigin, urlChanged } from './tabs.js';

const KEEP_PURCHASES = 50;
const ALARM_PREFIX = 'vase-pop:';
const K = { tokens: 'pop.tokens', purchases: 'pop.purchases', tabs: 'pop.tabs' };
/** The allowance offered with a first purchase: this price each time, five purchases, one day. */
const ALLOWANCE_PURCHASES = 5n;
const ALLOWANCE_LIFETIME_MS = 24 * 3600 * 1000;
// Answers that mean the wallet signed nothing: the purchase record is dropped again.
const NOTHING_SIGNED = new Set(['user_rejected', 'busy', 'wallet_locked']);

/** The extension API and the wallet payment of installPopClient. */
let ext;
let pay;

const nowUnix = () => Math.floor(Date.now() / 1000);

async function read(area, key, fallback) {
  return (await area.get(key))[key] ?? fallback;
}

const write = (area, key, value) => area.set({ [key]: value });

// One queue for read-modify-write of stored state. Never call serial() inside serial().
let queue = Promise.resolve();
function serial(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

function update(area, key, fallback, change) {
  return serial(async () => {
    const next = await change(await read(area, key, fallback));
    await write(area, key, next);
    return next;
  });
}

const local = () => ext.storage.local;
const session = () => ext.storage.session;

// ---- declarativeNetRequest ----

// Attach rules are bound to tabs by exact top-level origin (tabs.js); DNR domain conditions
// ignore the port, so topDomains is not used.
let rulesQueue = Promise.resolve();
function applyRules() {
  rulesQueue = rulesQueue.catch(() => {}).then(async () => {
    const [tokens, tabs] = await Promise.all([read(local(), K.tokens, []), read(session(), K.tabs, {})]);
    const reloads = [];
    for (const [id, tab] of Object.entries(tabs)) {
      if (tab.pendingReload) reloads.push({ tabId: Number(id), ...tab.pendingReload });
    }
    const rules = buildSessionRules({ tokens: pruneTokens(tokens, nowUnix()), reloads, tabsByOrigin: tabsByOrigin(tabs) });
    const existing = await ext.declarativeNetRequest.getSessionRules();
    await ext.declarativeNetRequest.updateSessionRules({ removeRuleIds: existing.map(rule => rule.id), addRules: rules });
  });
  return rulesQueue;
}

// ---- tabs and reloads ----

const updateTabs = change => update(session(), K.tabs, {}, change);

async function issueReload(tabId) {
  await updateTabs(tabs => {
    if (tabs[tabId]?.pendingReload) tabs[tabId].pendingReload.issued = true;
    return tabs;
  });
  await ext.tabs.reload(tabId, { bypassCache: true }).catch(() => clearReload(tabId));
}

async function clearReload(tabId) {
  await updateTabs(tabs => {
    if (tabs[tabId]) tabs[tabId].pendingReload = null;
    return tabs;
  });
  await applyRules();
}

async function canReload(tabId) {
  const tab = (await serial(() => read(session(), K.tabs, {})))[tabId];
  return !tab?.reloaded && !tab?.pendingReload;
}

/**
 * Reload the tab once, with a one-shot main_frame rule adding `header` (P-63). For a 402 on a
 * main-frame navigation that has not committed yet, the reload waits for that commit.
 */
async function requestReload(tabId, reload, navigation) {
  let accepted = false;
  let waitForCommit = false;
  await updateTabs(tabs => {
    const tab = tabs[tabId] ?? {};
    if (tab.reloaded || tab.pendingReload) return tabs;
    accepted = true;
    waitForCommit = Boolean(navigation) && !(tab.url === navigation.url && tab.committedAtMs >= navigation.at - 1);
    tab.pendingReload = { ...reload, issued: false, ...(waitForCommit ? { waitUrl: navigation.url } : {}) };
    tabs[tabId] = tab;
    return tabs;
  });
  if (!accepted) return false;
  await applyRules();
  if (!waitForCommit) await issueReload(tabId);
  return true;
}

// Prerendered documents commit with their own frame ids; only the primary main frame binds a tab.
const primaryMainFrame = details => details.frameId === 0 && details.documentLifecycle !== 'prerender';

async function onCommitted(details) {
  if (!primaryMainFrame(details)) return;
  let issue = false;
  await updateTabs(tabs => {
    const tab = tabs[details.tabId] ?? {};
    const pending = tab.pendingReload;
    const ours = pending?.issued && details.transitionType === 'reload';
    if (ours) tab.reloaded = true;
    if (ours || pending?.issued || (pending && pending.waitUrl !== details.url)) tab.pendingReload = null;
    else if (pending) issue = true;
    commitTab(tab, details.url);
    tab.url = details.url;
    tab.committedAtMs = details.timeStamp;
    tabs[details.tabId] = tab;
    return tabs;
  });
  await applyRules();
  if (issue) await issueReload(details.tabId);
}

// A navigation the extension did not issue starts afresh: its 402 arrives before it commits,
// so the once-per-navigation reload and earlier declines are reset here.
// Leaving the bound origin unbinds the tab at once (tabs.js), before the next document commits.
async function onBeforeNavigate(details) {
  if (!primaryMainFrame(details)) return;
  let unbound = false;
  await updateTabs(tabs => {
    const tab = tabs[details.tabId] ?? {};
    if (!tab.pendingReload?.issued) {
      tab.reloaded = false;
      tab.declined = [];
    }
    const before = boundOrigin(tab);
    startNavigation(tab, details.url);
    unbound = before !== boundOrigin(tab);
    tabs[details.tabId] = tab;
    return tabs;
  });
  if (unbound) await applyRules();
}

/** A main-frame redirect to another origin unbinds the tab like a navigation there would. */
async function onBeforeRedirect(details) {
  if (details.type !== 'main_frame' || details.frameId !== 0 || details.tabId < 0) return;
  let unbound = false;
  await updateTabs(tabs => {
    const tab = tabs[details.tabId];
    if (!tab) return tabs;
    const before = boundOrigin(tab);
    startNavigation(tab, details.redirectUrl);
    unbound = before !== boundOrigin(tab);
    return tabs;
  });
  if (unbound) await applyRules();
}

async function onNavigationError(details) {
  if (!primaryMainFrame(details)) return;
  let rebound = false;
  await updateTabs(tabs => {
    const tab = tabs[details.tabId];
    if (!tab) return tabs;
    const before = boundOrigin(tab);
    failNavigation(tab);
    rebound = before !== boundOrigin(tab);
    return tabs;
  });
  const tab = (await read(session(), K.tabs, {}))[details.tabId];
  if (tab?.pendingReload?.issued) await clearReload(details.tabId);
  else if (rebound) await applyRules();
}

/** tabs.onUpdated with a new committed URL (also covers activations webNavigation does not report). */
async function onTabUpdated(tabId, changeInfo) {
  if (changeInfo.url === undefined) return;
  let changed = false;
  await updateTabs(tabs => {
    const tab = tabs[tabId] ?? {};
    const before = boundOrigin(tab);
    urlChanged(tab, changeInfo.url);
    changed = before !== boundOrigin(tab);
    tabs[tabId] = tab;
    return tabs;
  });
  if (changed) await applyRules();
}

/** Service-worker start: recompute every tab binding from the tabs that exist now. */
async function rebuildTabBindings() {
  let live = [];
  await updateTabs(async tabs => {
    live = await ext.tabs.query({});
    return rebuildTabs(tabs, live);
  });
  await applyRules();
}

async function onTabRemoved(tabId) {
  await updateTabs(tabs => {
    delete tabs[tabId];
    return tabs;
  });
  await applyRules();
}

async function wasDeclined(tabId, key) {
  return ((await serial(() => read(session(), K.tabs, {})))[tabId]?.declined ?? []).includes(key);
}

async function markDeclined(tabId, key) {
  await updateTabs(tabs => {
    const tab = tabs[tabId] ?? {};
    tab.declined = [...new Set([...(tab.declined ?? []), key])];
    tabs[tabId] = tab;
    return tabs;
  });
}

// ---- purchases ----

const inFlight = new Set();

async function fetchPurchaseChallenge(offer, product) {
  const response = await fetch(product.purchaseUrl, {
    method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', headers: { accept: 'application/json' },
  });
  const receivedAtMs = Date.now();
  if (response.status !== 402) throw new Error(`The purchase URL answered ${response.status}, not 402.`);
  const header = response.headers.get(HEADER_REQUIRED);
  const paymentRequired = header ? decodePaymentRequired(header) : await response.json();
  const purchase = parsePopPurchase(paymentRequired, offer, product);
  // ID-9: one `exact` entry whose quote is kind `pop_purchase`, bound to `POST <path>`.
  const choice = selectLotusAccept(paymentRequired, {
    res: `POST ${new URL(product.purchaseUrl).pathname}`, kinds: ['pop_purchase'], purchase,
  });
  return { purchase, choice, receivedAtMs };
}

const updatePurchases = change => update(local(), K.purchases, [], change);

async function patchPurchase(id, patch) {
  await updatePurchases(list => list.map(record => {
    if (record.id !== id) return record;
    const next = { ...record, ...patch };
    // ext.storage drops undefined values inconsistently; remove the keys outright.
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next[key];
    return next;
  }));
}

/** P-60: claimSecret, claimHash and the challenge are stored durably before paying. */
async function preparePurchase({ site, aud, tabId, offer, product, challenge, reloadable }) {
  const { claimSecret, claimHash } = makeClaim();
  const record = {
    id: claimHash, state: 'prepared', site, aud, tabId, scope: product.scope, productId: product.id, units: product.units.toString(),
    purchaseUrl: product.purchaseUrl, method: 'POST', cost: offer.cost.toString(),
    amountAtoms: challenge.choice.amountAtoms.toString(), network: challenge.choice.network,
    accepted: challenge.choice.accepted, purchase: { info: challenge.purchase.info, schema: challenge.purchase.schema },
    claimHash, claimSecret, attempts: 0, createdAtUnix: nowUnix(), reloadable,
  };
  await updatePurchases(list => {
    const keep = list.filter(entry => ['prepared', 'paid', 'pending'].includes(entry.state));
    const done = list.filter(entry => !keep.includes(entry)).slice(-KEEP_PURCHASES);
    return [...keep, ...done, record];
  });
  return record;
}

async function present(id, withSecret) {
  const record = (await read(local(), K.purchases, [])).find(entry => entry.id === id);
  if (!record || !record.txid || !['paid', 'pending'].includes(record.state)) return 'missing';
  const header = encodePaymentHeader(buildPaymentPayload({
    accepted: record.accepted, txid: record.txid, vout: record.vout, purchase: record.purchase,
    claimHash: record.claimHash, claimSecret: withSecret ? record.claimSecret : undefined,
  }));
  let response;
  try {
    response = await fetch(record.purchaseUrl, {
      method: record.method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { accept: 'application/json', [HEADER_SIGNATURE]: header },
    });
  } catch {
    return schedule(record, undefined, 'network_error');
  }
  if (response.status === 200) {
    let grant;
    try {
      // PopGrant: the response body, else PAYMENT-RESPONSE.extensions.pop (P-15).
      const body = await response.json().catch(() => null);
      grant = parseGrant(body, {
        aud: record.aud, scope: record.scope, units: record.units, paymentResponse: response.headers.get(HEADER_RESPONSE),
      });
    } catch (error) {
      // Paid but unusable: keep claimSecret so the purchase can still be reclaimed.
      await patchPurchase(id, { state: 'failed', error: error.code ?? 'invalid_grant' });
      return 'failed';
    }
    await update(local(), K.tokens, [], tokens => putToken(tokens, {
      site: record.site, aud: record.aud, grant, cost: record.cost, nowUnix: nowUnix(),
    }));
    // The grant arrived: the claim secret is no longer needed (P-60).
    await patchPurchase(id, { state: 'granted', claimSecret: undefined, jti: grant.jti });
    await applyRules();
    return 'granted';
  }
  const required = response.headers.get(HEADER_REQUIRED);
  let paymentRequired = {};
  try {
    paymentRequired = required ? decodePaymentRequired(required) : await response.json();
  } catch { /* an unreadable refusal is handled by its status */ }
  const outcome = purchaseOutcome(response.status, paymentRequired);
  const code = refusalCode(paymentRequired) || `http_${response.status}`;
  if (outcome === 'reclaim' && !withSecret) return present(id, true);
  if (outcome === 'retry') return schedule(record, response.headers.get('retry-after'), code);
  // purchase_unverified ends the claim; other failures keep the secret for operator reconciliation.
  await patchPurchase(id, {
    state: 'failed', error: code, ...(code === 'purchase_unverified' ? { claimSecret: undefined } : {}),
  });
  return 'failed';
}

async function schedule(record, retryAfter, code) {
  const delay = retryDelaySeconds(record.attempts, retryAfter, code);
  await patchPurchase(record.id, { state: 'pending', attempts: record.attempts + 1, error: code, nextAtUnix: nowUnix() + delay });
  await ext.alarms.create(ALARM_PREFIX + record.id, { when: Date.now() + delay * 1000 });
  return 'pending';
}

async function onAlarm(alarm) {
  if (!alarm.name.startsWith(ALARM_PREFIX)) return;
  const id = alarm.name.slice(ALARM_PREFIX.length);
  if (await present(id, true) !== 'granted') return;
  // A grant that arrived after a retry: reload the tab that asked, if it still shows that site (P-63).
  const record = (await read(local(), K.purchases, [])).find(entry => entry.id === id);
  if (!record || !Number.isSafeInteger(record.tabId) || record.tabId < 0 || !record.reloadable) return;
  if (await topSite(record.tabId) !== record.site) return;
  const token = liveToken(await read(local(), K.tokens, []), { site: record.site, aud: record.aud, cost: record.cost, nowUnix: nowUnix() });
  if (token) await requestReload(record.tabId, { aud: record.aud, header: HEADER_POP, value: token.token }, null);
}

async function resumePurchases() {
  const purchases = await read(local(), K.purchases, []);
  for (const record of purchases.filter(entry => entry.state === 'paid' || entry.state === 'pending')) {
    if (!(await ext.alarms.get(ALARM_PREFIX + record.id))) {
      const when = Math.max(Date.now() + 1000, (record.nextAtUnix ?? 0) * 1000);
      await ext.alarms.create(ALARM_PREFIX + record.id, { when });
    }
  }
}

/** The last moment the wallet may still sign for a quote (C-66), on this computer's clock. */
const payBy = (choice, receivedAtMs) => receivedAtMs + (choice.lifetimeSeconds - BROADCAST_MARGIN_SECONDS) * 1000;

function duration(seconds) {
  const s = Number(seconds);
  if (s >= 172_800) return `${Math.floor(s / 86_400)} days`;
  if (s >= 7_200) return `${Math.floor(s / 3_600)} hours`;
  return `${Math.max(1, Math.floor(s / 60))} minutes`;
}

/** What the approval window says the payment is for: one line, at most 140 characters. */
const purchaseMemo = (product, aud) => `Prepaid access to ${new URL(aud).host}: ${product.units} requests, valid ${duration(product.ttlSeconds)}`.slice(0, 140);

async function buyToken({ tabId, site, aud, offer, navigation }) {
  const product = selectProduct(offer);
  if (!product) return;
  const challenge = await fetchPurchaseChallenge(offer, product);
  const { choice } = challenge;
  const record = await preparePurchase({ site, aud, tabId, offer, product, challenge, reloadable: Boolean(navigation) });
  let paid;
  try {
    paid = await pay({
      origin: site, network: choice.network, payTo: choice.payTo, amountAtoms: choice.amountAtoms, commitment: choice.commitment,
      memo: purchaseMemo(product, aud), expiresAtMs: payBy(choice, challenge.receivedAtMs),
      // The wallet keeps one allowance per site. It is offered only where that is also one per
      // origin the tokens work for (P-64): on the site's own pages.
      allowance: site === aud ? {
        maxPerTxAtoms: choice.amountAtoms, maxTotalAtoms: choice.amountAtoms * ALLOWANCE_PURCHASES,
        expiresAtMs: Date.now() + ALLOWANCE_LIFETIME_MS, label: `Prepaid access to ${new URL(aud).host}`.slice(0, 64),
      } : null,
    });
  } catch (error) {
    if (NOTHING_SIGNED.has(error?.code)) {
      await updatePurchases(list => list.filter(entry => entry.id !== record.id));
      if (error.code === 'user_rejected') await markDeclined(tabId, tokenKey(site, aud));
      return;
    }
    // The wallet may or may not have broadcast: the record and its claim secret stay.
    await patchPurchase(record.id, { state: 'unknown', error: error?.message ?? String(error) });
    return;
  }
  // The payee is output 0 of a payment with a commitment (docs/lotus/browser-connect.md).
  await patchPurchase(record.id, { state: 'paid', txid: paid.txid, vout: 0 });
  const outcome = await present(record.id, false);
  if (outcome === 'granted') {
    const token = liveToken(await read(local(), K.tokens, []), { site, aud, cost: offer.cost, nowUnix: nowUnix() });
    if (token && navigation) await requestReload(tabId, { aud, header: HEADER_POP, value: token.token }, navigation);
  }
}

async function handlePopOffer({ tabId, site, aud, offer, navigation }) {
  const code = offer.error;
  if (tokenAction(code) === 'discard') await update(local(), K.tokens, [], tokens => dropToken(tokens, site, aud));
  const token = liveToken(await read(local(), K.tokens, []), { site, aud, cost: offer.cost, nowUnix: nowUnix() });
  if (token) {
    // P-63: with a live token, never buy; reload once so the token is attached.
    if (!code) await requestReload(tabId, { aud, header: HEADER_POP, value: token.token }, navigation);
    return;
  }
  if (!mayBuyAfter(code)) return;
  const key = tokenKey(site, aud);
  // Claimed synchronously, before any await, so concurrent 402s start at most one purchase.
  if (inFlight.has(key)) return;
  inFlight.add(key);
  try {
    if (await wasDeclined(tabId, key)) return;
    // A paid purchase still waiting for its grant is re-presented by its alarm, never bought again (P-60, C-60).
    const purchases = await read(local(), K.purchases, []);
    if (purchases.some(entry => entry.site === site && entry.aud === aud && ['paid', 'pending'].includes(entry.state))) return;
    await buyToken({ tabId, site, aud, offer, navigation });
  } finally {
    inFlight.delete(key);
  }
}

/** Without a token offer: one payment, replayed only as the tab's own reload of a GET navigation. */
async function payPerRequest({ tabId, url, paymentRequired, receivedAtMs, navigation }) {
  const site = originOf(url);
  const key = `request ${url}`;
  if (inFlight.has(key) || await wasDeclined(tabId, key) || !(await canReload(tabId))) return;
  inFlight.add(key);
  try {
    const choice = selectLotusAccept(paymentRequired, { res: `GET ${new URL(url).pathname}`, kinds: ['request'] });
    let paid;
    try {
      paid = await pay({
        origin: site, network: choice.network, payTo: choice.payTo, amountAtoms: choice.amountAtoms, commitment: choice.commitment,
        memo: `One visit to ${new URL(url).host}${new URL(url).pathname}`.slice(0, 140), expiresAtMs: payBy(choice, receivedAtMs),
        allowance: null,
      });
    } catch (error) {
      if (error?.code === 'user_rejected') await markDeclined(tabId, key);
      return;
    }
    if (!(await canReload(tabId))) return;
    const value = encodePaymentHeader(buildPaymentPayload({ accepted: choice.accepted, txid: paid.txid, vout: 0 }));
    await requestReload(tabId, { aud: site, url, header: HEADER_SIGNATURE, value }, navigation);
  } finally {
    inFlight.delete(key);
  }
}

// ---- 402 observation ----

/** The exact origin (with port) the tab's top-level document is bound to; '' while it is leaving. */
async function topSite(tabId) {
  const tab = (await read(session(), K.tabs, {}))[tabId];
  if (tab && 'site' in tab) return boundOrigin(tab);
  return tabOrigin((await ext.tabs.get(tabId).catch(() => undefined))?.url ?? '');
}

/** A subresource counts only when the tab's own top-level document started it: same origin, port included. */
const fromTopDocument = (details, site) => details.frameId === 0 && Boolean(site) && originOf(details.initiator ?? '') === site;

async function on402(details, header) {
  const receivedAtMs = Date.now();
  const paymentRequired = decodePaymentRequired(header);
  const origin = originOf(details.url);
  const mainFrame = details.type === 'main_frame';
  if (!isPayableOrigin(origin) || details.frameId !== 0) return;
  const site = mainFrame ? origin : await topSite(details.tabId);
  // Subresources count only when the page itself started them: the initiator origin, port included
  // (webRequest reports it as an origin), equals the tab's top-level origin.
  if (!isPayableOrigin(site) || (!mainFrame && !fromTopDocument(details, site))) return;
  const navigation = mainFrame ? { url: details.url, at: details.timeStamp } : null;
  let offer = null;
  try {
    offer = parsePopOffer(paymentRequired);
  } catch { /* an unusable POP offer leaves plain x402 */ }
  // P-18: buy only when the audience is the origin that returned this 402.
  if (offer && offer.audience === origin) {
    await handlePopOffer({ tabId: details.tabId, site, aud: origin, offer, navigation });
    return;
  }
  if (mainFrame && details.method === 'GET' && hasLotusOffer(paymentRequired)) {
    await payPerRequest({ tabId: details.tabId, url: details.url, paymentRequired, receivedAtMs, navigation });
    return;
  }
  if (hasLotusOffer(paymentRequired)) {
    // A page fetch cannot be replayed by the extension; say so on the toolbar button.
    ext.action?.setBadgeText({ tabId: details.tabId, text: '!' }).catch(() => {});
    ext.action?.setTitle({ tabId: details.tabId, title: 'This page asked for a payment that Vase cannot make for you here.' }).catch(() => {});
  }
}

async function noteRemaining(details, value) {
  const aud = originOf(details.url);
  const mainFrame = details.type === 'main_frame';
  const site = mainFrame ? aud : await topSite(details.tabId);
  // Another origin's page (another loopback port included) never updates this token's count.
  if (!mainFrame && !fromTopDocument(details, site)) return;
  let remaining;
  try {
    remaining = parseUint64(value.trim(), 'remaining');
  } catch {
    return;
  }
  await update(local(), K.tokens, [], tokens => setRemaining(tokens, site, aud, remaining));
}

function run(task) {
  task().catch(error => console.warn('Vase paid requests:', error?.message ?? error));
}

function onHeadersReceived(details) {
  if (details.tabId < 0) return;
  const headers = {};
  for (const { name, value } of details.responseHeaders ?? []) headers[name.toLowerCase()] = value ?? '';
  if (headers[HEADER_REMAINING] !== undefined) run(() => noteRemaining(details, headers[HEADER_REMAINING]));
  if (details.statusCode === 402 && headers[HEADER_REQUIRED]) run(() => on402(details, headers[HEADER_REQUIRED]));
}

/** True when this browser gives the extension what paid requests need (its manifest asks for them). */
export const popAvailable = api => Boolean(api?.declarativeNetRequest && api?.webRequest && api?.webNavigation && api?.storage?.session);

/**
 * Register listeners. Call once, synchronously, at the top level of the service worker.
 * `pay({ origin, network, payTo, amountAtoms, commitment, memo, expiresAtMs, allowance })` asks the
 * wallet for one payment and resolves `{ txid }`, or rejects with the wallet's error `code`.
 */
export function installPopClient({ api, pay: payWithWallet }) {
  ext = api;
  pay = payWithWallet;
  // webRequest sees what the manifest's host permissions cover, and nothing else.
  const urls = ext.runtime.getManifest().host_permissions;
  ext.webRequest.onHeadersReceived.addListener(onHeadersReceived,
    { urls, types: ['main_frame', 'xmlhttprequest', 'other'] }, ['responseHeaders']);
  ext.webNavigation.onCommitted.addListener(details => run(() => onCommitted(details)));
  ext.webNavigation.onBeforeNavigate.addListener(details => run(() => onBeforeNavigate(details)));
  ext.webNavigation.onErrorOccurred.addListener(details => run(() => onNavigationError(details)));
  ext.webRequest.onBeforeRedirect.addListener(details => run(() => onBeforeRedirect(details)),
    { urls, types: ['main_frame'] });
  ext.tabs.onUpdated.addListener((tabId, changeInfo) => run(() => onTabUpdated(tabId, changeInfo)));
  ext.tabs.onRemoved.addListener(tabId => run(() => onTabRemoved(tabId)));
  ext.alarms.onAlarm.addListener(alarm => run(() => onAlarm(alarm)));
  // Session rules and session storage survive a service-worker restart, tab events while it was
  // gone do not: rebuild the bindings from the live tabs, then reapply the rules.
  run(rebuildTabBindings);
  run(resumePurchases);
}
