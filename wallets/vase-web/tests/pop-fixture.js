// Shared prepaid-token / Lotus `exact` fixtures for the unit tests, in the shapes the x402-lotus
// gateway (branch pop2-impl) serves. Quotes are unsigned stand-ins: the client never checks
// the server MAC. Tokens have real PopClaims bytes and a dummy signature: the client never verifies it.
import { randomBytes } from 'node:crypto';
import { quoteCommitment } from '../extension/pop/wire.js';

// Type-0 and type-1 regtest addresses with branch roots computed by x402-lotus's own
// TypeScript SDK (packages/sdk address.ts), cross-checked against Nakamoto in the tests.
export const payTo = 'rxpi1qtfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfdqe3d7n6qh';
export const payToRoot = '5a'.repeat(32);
export const keyhashPayTo = 'rxpi1pzyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygsg9jw7lfk';
export const keyhashPayToRoot = 'c1df1effef9357eb84b918f5d73303ae00d06bbb05a3e1008741a8a6b996ff3a';
// x402-lotus SDK quoteCommitment('q1.abc.def').
export const sampleCommitment = '8d32054f1f8d25689a52ac583ce237180af27949e84ce781778efef062e8f2e9';

const b64url = text => Buffer.from(text).toString('base64url');
export const b64json = value => Buffer.from(JSON.stringify(value)).toString('base64');

export function makeQuote({ kind = 'request', res, amt = '1500', net = 'lotus:regtest', pay = payToRoot, iat, ttl = 300, extra = {} }) {
  const now = iat ?? Math.floor(Date.now() / 1000);
  const claims = { v: 1, kid: 'k1', qid: b64url(`q-${Math.random()}`), kind, scope: 'demo:api', res, net, pay, amt, confs: kind === 'pop_purchase' ? 1 : 0, iat: now, exp: now + ttl, ...extra };
  return `q1.${b64url(JSON.stringify(claims))}.${b64url('mac')}`;
}

/** A purchase quote as the Issuer signs it (ID-9): kind pop_purchase with the unit count and token ttl. */
export function purchaseQuote({ res, amt = '15000', units = '10', ttlSeconds = 3600, ttl = 3600 }) {
  return makeQuote({ kind: 'pop_purchase', res, amt, ttl, extra: { calls: String(units), ttl: Number(ttlSeconds) } });
}

export function lotusAccept({ quote, amount = '1500', network = 'lotus:regtest', to = payTo, timeout = 300, scheme = 'exact' }) {
  return {
    scheme, network, payTo: to, maxAmountRequired: amount, amount, asset: 'XPI', maxTimeoutSeconds: timeout,
    extra: { kind: 'request', quote, quoteId: 'qid', commitment: quoteCommitment(quote), requiredConfirmations: 0 },
  };
}

export function purchaseAccept({ quote, amount = '15000', timeout = 3600, scheme = 'exact' }) {
  const entry = lotusAccept({ quote, amount, timeout, scheme });
  return { ...entry, extra: { ...entry.extra, kind: 'pop_purchase', requiredConfirmations: 1, paymentFlow: 'upfront' } };
}

export function popOffer({ audience, purchaseUrl, cost = '1', units = '10', ttlSeconds = '3600', error }) {
  return {
    pop: {
      dynamicInfoFields: ['error'],
      info: { audience, cost, products: [{ id: 'p10', purchaseUrl, scope: 'api', ttlSeconds, units }], v: 2, ...(error ? { error } : {}) },
      schema: { $ref: 'urn:x402:pop:v2:offer' },
    },
  };
}

export function popPurchase({ aud, units = '10', ttlSeconds = '3600', claimWindowSeconds = '86400', error }) {
  return {
    pop: {
      dynamicInfoFields: ['error', 'claimHash', 'claimSecret'],
      info: { aud, claimWindowSeconds, productId: 'p10', scope: 'api', ttlSeconds, units, v: 2, ...(error ? { error } : {}) },
      schema: { $ref: 'urn:x402:pop:v2:purchase' },
    },
  };
}

// ---- PopClaims protobuf (x402-lotus proto/x402/pop/v2/pop.proto, ID-1) ----

function varint(value) {
  let v = BigInt(value);
  const out = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return out;
}

const field = (number, wireType) => varint((number << 3) | wireType);
const bytesField = (number, bytes) => [...field(number, 2), ...varint(bytes.length), ...bytes];

export function encodeClaims({ v = 2, kid = 't1', jti = randomBytes(16), iss = 'https://issuer.demo.invalid', aud, scope, budget, iat, exp }) {
  const text = s => [...Buffer.from(s)];
  return Uint8Array.from([
    ...field(1, 0), ...varint(v),
    ...bytesField(2, text(kid)),
    ...bytesField(3, [...jti]),
    ...bytesField(4, text(iss)),
    ...bytesField(5, text(aud)),
    ...bytesField(6, text(scope)),
    ...field(7, 0), ...varint(budget),
    ...field(8, 0), ...varint(iat),
    ...field(9, 0), ...varint(exp),
  ]);
}

/** A `pop.` token with real claims bytes and a random (unverifiable) 64-byte signature. */
export function makeToken({ aud, scope = 'api', budget = 10, exp, iat }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = encodeClaims({ aud, scope, budget, iat: iat ?? now, exp: exp ?? now + 3600 });
  return `pop.${Buffer.concat([claims, randomBytes(64)]).toString('base64url')}`;
}

/** A PopGrant whose token claims agree with it. */
export function makeGrant({ aud, scope = 'api', units = 10, exp }) {
  const expiry = exp ?? Math.floor(Date.now() / 1000) + 3600;
  return { token: makeToken({ aud, scope, budget: units, exp: expiry }), units: String(units), exp: String(expiry), scope, aud };
}

// ---- a fake extension API for the background client ----

export function event() {
  const listeners = [];
  return { listeners, addListener: fn => listeners.push(fn), fire: (...args) => listeners.map(fn => fn(...args)) };
}

export function area(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(values) { for (const [k, v] of Object.entries(values)) data[k] = structuredClone(v); },
  };
}

export function fakeExtension({ local, session, tabs, rules = [] }) {
  const state = { rules: structuredClone(rules), tabs, reloads: [], alarms: [] };
  const chrome = {
    runtime: { id: 'vase', getManifest: () => ({ host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'] }) },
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
      async reload(tabId) { state.reloads.push(tabId); },
    },
    alarms: { onAlarm: event(), get: async () => undefined, create: async (name, info) => { state.alarms.push({ name, ...info }); } },
    action: { setBadgeText: async () => {}, setTitle: async () => {} },
  };
  return { chrome, state };
}

export const settle = async () => {
  for (let i = 0; i < 200; i += 1) await new Promise(resolve => setImmediate(resolve));
};

let generation = 0;
/** Start the background client on a fake extension API. A fresh module instance stands for a fresh service worker. */
export async function startPopClient(fake, { pay }) {
  generation += 1;
  const { installPopClient } = await import(`../extension/pop/client.js?worker=${generation}`);
  installPopClient({ api: fake.chrome, pay });
  await settle();
}
