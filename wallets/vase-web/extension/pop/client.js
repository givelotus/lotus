// Background POP v2 / x402 client for the Vase extension (POP v2 section 13, P-63, P-64).
//
// It observes 402 responses in tabs, buys POP tokens from the offer's purchaseUrl after an
// approval or within a user grant, attaches tokens with declarativeNetRequest session rules
// and reloads the tab at most once per navigation. Plain x402 resources without a POP offer
// can be paid per request for top-level GET navigations only, always through the approval UI.
// Wire details live in wire.js.
import {
  HEADER_POP, HEADER_REMAINING, HEADER_REQUIRED, HEADER_RESPONSE, HEADER_SIGNATURE,
  buildPaymentPayload, decodePaymentRequired, encodePaymentHeader, hasLotusOffer, isLabOrigin, makeClaim,
  mayBuyAfter, originOf, parseGrant, parsePopOffer, parsePopPurchase, parseUint64, purchaseOutcome,
  quoteStillPayable, refusalCode, retryDelaySeconds, selectLotusAccept, selectProduct, tokenAction,
} from './wire.js';
import {
  checkGrant, countApproved, debitGrant, dropToken, grantKey, liveToken, newGrant, pruneGrants, pruneTokens,
  putToken, setRemaining,
} from './grants.js';
import { buildSessionRules } from './dnr.js';
import { boundOrigin, commitTab, failNavigation, rebuildTabs, startNavigation, tabOrigin, tabsByOrigin, urlChanged } from './tabs.js';
import { selectPayer } from './payer.js';
import { extensionWallet } from '../wallet/service.js';
import { formatAtomsInput, parseLiveAmount } from '../../src/live-amount.js';

// Host permissions cover only the loopback lab; webRequest sees nothing else.
const URL_FILTER = ['http://127.0.0.1/*'];
const APPROVAL_PAGE = 'pop-approval.html';
const SETTINGS_PAGE = 'pop-settings.html';
const APPROVAL_LIFETIME_MS = 120_000;
const MIN_DECISION_MS = 500;
const DEFAULT_SETTINGS = Object.freeze({ announce: false, demoPayer: false });
const KEEP_PURCHASES = 50;
const ALARM_PREFIX = 'vase-pop:';
const K = { tokens: 'pop.tokens', grants: 'pop.grants', purchases: 'pop.purchases', settings: 'pop.settings', tabs: 'pop.tabs', announce: 'pop.announce' };

const nowUnix = () => Math.floor(Date.now() / 1000);
const xpi = atoms => `${formatAtomsInput(BigInt(atoms))} XPI`;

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

const local = () => chrome.storage.local;
const session = () => chrome.storage.session;
const getSettings = async () => ({ ...DEFAULT_SETTINGS, ...(await read(local(), K.settings, {})) });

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
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: existing.map(rule => rule.id), addRules: rules });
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
  await chrome.tabs.reload(tabId, { bypassCache: true }).catch(() => clearReload(tabId));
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
  await update(session(), K.announce, {}, map => {
    if (map[details.tabId] !== originOf(details.url)) delete map[details.tabId];
    return map;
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
    live = await chrome.tabs.query({});
    return rebuildTabs(tabs, live);
  });
  const ids = new Set(live.map(tab => String(tab.id)));
  await update(session(), K.announce, {}, map => Object.fromEntries(Object.entries(map).filter(([id]) => ids.has(id))));
  await applyRules();
}

async function onTabRemoved(tabId) {
  await updateTabs(tabs => {
    delete tabs[tabId];
    return tabs;
  });
  await update(session(), K.announce, {}, map => {
    delete map[tabId];
    return map;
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

// ---- approval UI (extension-owned window, P-64) ----

const approvals = new Map();

function askApproval(review) {
  const id = crypto.randomUUID();
  return new Promise(resolve => {
    const entry = { id, review, done: false };
    let windowReady;
    entry.ready = new Promise(ready => { windowReady = ready; });
    entry.finish = decision => {
      if (entry.done) return;
      entry.done = true;
      approvals.delete(id);
      clearTimeout(entry.timer);
      if (entry.windowId !== undefined) chrome.windows.remove(entry.windowId).catch(() => {});
      resolve(decision);
    };
    entry.timer = setTimeout(() => entry.finish({ approved: false, reason: 'expired' }), APPROVAL_LIFETIME_MS);
    approvals.set(id, entry);
    // As in the fixture approval: open a blank popup, record its window, then navigate it.
    chrome.windows.create({ url: 'about:blank', type: 'popup', focused: true, width: 440, height: 680 }).then(async created => {
      entry.windowId = created.id;
      windowReady();
      if (entry.done) {
        chrome.windows.remove(created.id).catch(() => {});
        return;
      }
      await chrome.tabs.update(created.tabs[0].id, { url: chrome.runtime.getURL(`${APPROVAL_PAGE}#${id}`) });
    }).catch(() => entry.finish({ approved: false, reason: 'no-window' }));
  });
}

function onWindowRemoved(windowId) {
  for (const entry of approvals.values()) {
    if (entry.windowId === windowId) entry.finish({ approved: false, reason: 'closed' });
  }
}

async function bindApproval(port) {
  const { sender } = port;
  const url = new URL(sender.url ?? 'about:blank');
  const entry = approvals.get(url.hash.slice(1));
  if (!entry || entry.port || sender.frameId !== 0 || `${url.origin}${url.pathname}` !== chrome.runtime.getURL(APPROVAL_PAGE)) {
    port.disconnect();
    return;
  }
  await entry.ready;
  if (entry.done || sender.tab?.windowId !== entry.windowId) {
    port.disconnect();
    return;
  }
  entry.port = port;
  const shownAt = Date.now();
  port.onDisconnect.addListener(() => entry.finish({ approved: false, reason: 'closed' }));
  port.onMessage.addListener(message => {
    if (entry.done || message?.type !== 'decision') return;
    // The page keeps its controls inert for 500 ms; the background refuses faster decisions too.
    if (Date.now() - shownAt < MIN_DECISION_MS) return;
    if (message.approved !== true) {
      entry.finish({ approved: false, reason: 'declined' });
      return;
    }
    let grant;
    if (message.grant && entry.review.kind === 'purchase') {
      try {
        grant = newGrant({
          site: entry.review.site, aud: entry.review.aud, network: entry.review.network,
          maxPerPurchaseAtoms: parseLiveAmount(String(message.grant.maxPerPurchaseXpi ?? '')),
          maxSpendAtoms: parseLiveAmount(String(message.grant.maxSpendXpi ?? '')),
          ttlSeconds: Number(message.grant.ttlSeconds), nowUnix: nowUnix(),
        });
        countApproved(grant, entry.review.priceAtoms);
        if (BigInt(entry.review.priceAtoms) > BigInt(grant.maxPerPurchaseAtoms)) {
          throw new Error('The per-purchase limit is below this price.');
        }
      } catch (error) {
        port.postMessage({ type: 'error', message: error.message });
        return;
      }
    }
    entry.finish({ approved: true, grant });
  });
  port.postMessage({ type: 'review', ...entry.review });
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
    // chrome.storage drops undefined values inconsistently; remove the keys outright.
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
  await chrome.alarms.create(ALARM_PREFIX + record.id, { when: Date.now() + delay * 1000 });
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
    if (!(await chrome.alarms.get(ALARM_PREFIX + record.id))) {
      const when = Math.max(Date.now() + 1000, (record.nextAtUnix ?? 0) * 1000);
      await chrome.alarms.create(ALARM_PREFIX + record.id, { when });
    }
  }
}

function payerReview(payer) {
  return { payerLabel: payer.label, payerReady: payer.ready, payerReason: payer.ready ? '' : payer.reason };
}

async function buyToken({ tabId, site, aud, offer, navigation }) {
  const product = selectProduct(offer);
  if (!product) return;
  let challenge = await fetchPurchaseChallenge(offer, product);
  const payer = await selectPayer(await getSettings(), fetch, extensionWallet());
  const key = grantKey(site, aud);
  const request = () => ({
    site, aud, network: challenge.choice.network, amountAtoms: challenge.choice.amountAtoms.toString(), nowUnix: nowUnix(),
  });
  let silent = false;
  if (payer.ready) {
    await update(local(), K.grants, [], grants => {
      const live = pruneGrants(grants, nowUnix());
      const grant = live.find(entry => entry.id === key);
      if (!checkGrant(grant, request()).ok) return live;
      silent = true;
      // Debited before anything is broadcast, so concurrent purchases cannot exceed the cap.
      return live.map(entry => entry.id === key ? debitGrant(entry, request()) : entry);
    });
  }
  if (!silent) {
    const approvedAtoms = challenge.choice.amountAtoms;
    const decision = await askApproval({
      kind: 'purchase', site, aud, network: challenge.choice.network,
      priceAtoms: approvedAtoms.toString(), price: xpi(approvedAtoms),
      units: product.units.toString(), cost: offer.cost.toString(), scope: product.scope,
      ttlSeconds: Number(product.ttlSeconds), productId: product.id, purchaseOrigin: originOf(product.purchaseUrl),
      grantDefaults: {
        maxPerPurchaseXpi: formatAtomsInput(approvedAtoms),
        maxSpendXpi: formatAtomsInput(approvedAtoms * 5n),
        ttlSeconds: 24 * 3600,
      },
      ...payerReview(payer),
    });
    if (!decision.approved || !payer.ready) {
      await markDeclined(tabId, key);
      return;
    }
    if (!quoteStillPayable(challenge.choice, challenge.receivedAtMs, Date.now())) {
      challenge = await fetchPurchaseChallenge(offer, product);
      if (challenge.choice.amountAtoms > approvedAtoms) return;
    }
    if (decision.grant) {
      const grant = countApproved(decision.grant, challenge.choice.amountAtoms);
      await update(local(), K.grants, [], grants => [...pruneGrants(grants, nowUnix()).filter(entry => entry.id !== key), grant]);
    }
  }
  const record = await preparePurchase({ site, aud, tabId, offer, product, challenge, reloadable: Boolean(navigation) });
  let outpoint;
  try {
    outpoint = await payer.pay({
      origin: originOf(product.purchaseUrl), accepted: challenge.choice.accepted, payTo: challenge.choice.payTo, quote: challenge.choice.quote,
      network: challenge.choice.network, amountAtoms: challenge.choice.amountAtoms, commitment: challenge.choice.commitment,
    });
  } catch (error) {
    // The payer may or may not have broadcast; the record stays for the settings view.
    await patchPurchase(record.id, { state: 'unknown', error: error.message });
    return;
  }
  await patchPurchase(record.id, { state: 'paid', txid: outpoint.txid, vout: outpoint.vout });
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
  const key = grantKey(site, aud);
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

/** Plain x402: one approved payment, replayed only as the tab's own reload of a GET navigation. */
async function payPerRequest({ tabId, url, paymentRequired, receivedAtMs, navigation }) {
  const site = originOf(url);
  const key = `request ${url}`;
  if (inFlight.has(key) || await wasDeclined(tabId, key) || !(await canReload(tabId))) return;
  inFlight.add(key);
  try {
    const choice = selectLotusAccept(paymentRequired, { res: `GET ${new URL(url).pathname}`, kinds: ['request'] });
    const payer = await selectPayer(await getSettings(), fetch, extensionWallet());
    const decision = await askApproval({
      kind: 'request', site, aud: site, network: choice.network, priceAtoms: choice.amountAtoms.toString(),
      price: xpi(choice.amountAtoms), units: '1', resource: url, ...payerReview(payer),
    });
    if (!decision.approved || !payer.ready) {
      await markDeclined(tabId, key);
      return;
    }
    if (!quoteStillPayable(choice, receivedAtMs, Date.now()) || !(await canReload(tabId))) return;
    const outpoint = await payer.pay({
      origin: site, accepted: choice.accepted, payTo: choice.payTo, quote: choice.quote, network: choice.network,
      amountAtoms: choice.amountAtoms, commitment: choice.commitment,
    });
    const value = encodePaymentHeader(buildPaymentPayload({ accepted: choice.accepted, ...outpoint }));
    await requestReload(tabId, { aud: site, url, header: HEADER_SIGNATURE, value }, navigation);
  } finally {
    inFlight.delete(key);
  }
}

// ---- presence announcement (optional, off by default) ----

async function maybeAnnounce(tabId, site, origin) {
  if (!(await getSettings()).announce || site !== origin) return;
  await update(session(), K.announce, {}, map => ({ ...map, [tabId]: origin }));
  chrome.tabs.sendMessage(tabId, { type: 'vase-pop-announce', origin }, { frameId: 0 }).catch(() => {});
}

// ---- 402 observation ----

/** The exact origin (with port) the tab's top-level document is bound to; '' while it is leaving. */
async function topSite(tabId) {
  const tab = (await read(session(), K.tabs, {}))[tabId];
  if (tab && 'site' in tab) return boundOrigin(tab);
  return tabOrigin((await chrome.tabs.get(tabId).catch(() => undefined))?.url ?? '');
}

/** A subresource counts only when the tab's own top-level document started it: same origin, port included. */
const fromTopDocument = (details, site) => details.frameId === 0 && Boolean(site) && originOf(details.initiator ?? '') === site;

async function on402(details, header) {
  const receivedAtMs = Date.now();
  const paymentRequired = decodePaymentRequired(header);
  const origin = originOf(details.url);
  const mainFrame = details.type === 'main_frame';
  if (!isLabOrigin(origin) || details.frameId !== 0) return;
  const site = mainFrame ? origin : await topSite(details.tabId);
  // Subresources count only when the page itself started them: the initiator origin, port included
  // (webRequest reports it as an origin), equals the tab's top-level origin.
  if (!isLabOrigin(site) || (!mainFrame && !fromTopDocument(details, site))) return;
  if (hasLotusOffer(paymentRequired)) await maybeAnnounce(details.tabId, site, origin);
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
    chrome.action.setBadgeText({ tabId: details.tabId, text: '402' }).catch(() => {});
    chrome.action.setTitle({ tabId: details.tabId, title: 'Vase: this page asked for a per-request payment Vase cannot replay.' }).catch(() => {});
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
  task().catch(error => console.warn('Vase x402:', error?.message ?? error));
}

function onHeadersReceived(details) {
  if (details.tabId < 0) return;
  const headers = {};
  for (const { name, value } of details.responseHeaders ?? []) headers[name.toLowerCase()] = value ?? '';
  if (headers[HEADER_REMAINING] !== undefined) run(() => noteRemaining(details, headers[HEADER_REMAINING]));
  if (details.statusCode === 402 && headers[HEADER_REQUIRED]) run(() => on402(details, headers[HEADER_REQUIRED]));
}

// ---- settings view ----

async function settingsState() {
  const [grants, tokens, purchases, settings] = await Promise.all([
    read(local(), K.grants, []), read(local(), K.tokens, []), read(local(), K.purchases, []), getSettings(),
  ]);
  const now = nowUnix();
  return {
    type: 'state',
    settings,
    grants: pruneGrants(grants, now).map(grant => ({
      id: grant.id, site: grant.site, aud: grant.aud, network: grant.network,
      maxPerPurchase: xpi(grant.maxPerPurchaseAtoms), maxSpend: xpi(grant.maxSpendAtoms), spent: xpi(grant.spentAtoms),
      expiresAtUnix: grant.expiresAtUnix,
    })),
    // Token values never leave the background.
    tokens: tokens.map(token => ({
      id: grantKey(token.site, token.aud), site: token.site, aud: token.aud, scope: token.scope,
      units: token.units, remaining: token.remaining, exp: token.exp, live: now < token.exp && BigInt(token.remaining) > 0n,
    })),
    purchases: purchases.slice(-20).map(record => ({
      id: record.id, state: record.state, site: record.site, aud: record.aud, price: xpi(record.amountAtoms),
      error: record.error ?? '', txid: record.txid ?? '', createdAtUnix: record.createdAtUnix,
    })),
  };
}

function bindSettings(port) {
  const { sender } = port;
  if (sender.frameId !== 0 || sender.url !== chrome.runtime.getURL(SETTINGS_PAGE)) {
    port.disconnect();
    return;
  }
  const send = async () => port.postMessage(await settingsState());
  port.onMessage.addListener(message => run(async () => {
    if (message?.type === 'revoke-grant') {
      await update(local(), K.grants, [], grants => grants.filter(grant => grant.id !== message.id));
    } else if (message?.type === 'forget-token') {
      await update(local(), K.tokens, [], tokens => tokens.filter(token => grantKey(token.site, token.aud) !== message.id));
      await applyRules();
    } else if (message?.type === 'settings') {
      await update(local(), K.settings, {}, settings => ({
        ...settings,
        ...(typeof message.announce === 'boolean' ? { announce: message.announce } : {}),
        ...(typeof message.demoPayer === 'boolean' ? { demoPayer: message.demoPayer } : {}),
      }));
    }
    await send();
  }));
  run(send);
}

/** Route a runtime port to the POP client. Returns false for ports it does not own. */
export function bindPopPort(port) {
  if (port.name === 'vase-pop-approval') run(() => bindApproval(port));
  else if (port.name === 'vase-pop-settings') bindSettings(port);
  else return false;
  return true;
}

/** Register listeners. Call once, synchronously, at the top level of the service worker. */
export function installPopClient() {
  chrome.webRequest.onHeadersReceived.addListener(onHeadersReceived,
    { urls: URL_FILTER, types: ['main_frame', 'xmlhttprequest', 'other'] }, ['responseHeaders']);
  chrome.webNavigation.onCommitted.addListener(details => run(() => onCommitted(details)));
  chrome.webNavigation.onBeforeNavigate.addListener(details => run(() => onBeforeNavigate(details)));
  chrome.webNavigation.onErrorOccurred.addListener(details => run(() => onNavigationError(details)));
  chrome.webRequest.onBeforeRedirect.addListener(details => run(() => onBeforeRedirect(details)),
    { urls: URL_FILTER, types: ['main_frame'] });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => run(() => onTabUpdated(tabId, changeInfo)));
  chrome.tabs.onRemoved.addListener(tabId => run(() => onTabRemoved(tabId)));
  chrome.windows.onRemoved.addListener(onWindowRemoved);
  chrome.alarms.onAlarm.addListener(alarm => run(() => onAlarm(alarm)));
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'vase-pop-announce-query' || sender.id !== chrome.runtime.id || !sender.tab) return false;
    Promise.all([getSettings(), read(session(), K.announce, {})]).then(([settings, map]) => {
      respond({ announce: settings.announce && sender.frameId === 0 && map[sender.tab.id] === sender.origin });
    }, () => respond({ announce: false }));
    return true;
  });
  // Bearer tokens and claim secrets stay out of content scripts.
  chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch?.(() => {});
  // Session rules and session storage survive a service-worker restart, tab events while it was
  // gone do not: rebuild the bindings from the live tabs, then reapply the rules.
  run(rebuildTabBindings);
  run(resumePurchases);
}
