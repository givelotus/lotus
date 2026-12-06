import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  WireError, assetTransferMethod, base64AnyToBytes, buildPaymentPayload, bytesToHex, claimMatches, decodeClaimsStrict, decodePaymentRequired,
  decodeQuoteClaims, decodeToken, encodePaymentHeader, hasLotusOffer, hexToBytes, isLabOrigin, makeClaim, mayBuyAfter,
  parseGrant, parsePopOffer, parsePopPurchase, payToRoot, purchaseOutcome, quoteCommitment, quoteStillPayable,
  refusalCode, retryDelaySeconds, selectLotusAccept, selectProduct, tokenAction,
} from '../extension/pop/wire.js';
import {
  GRANT_LIMITS, checkGrant, countApproved, debitGrant, dropToken, liveToken, newGrant, pruneGrants, putToken, setRemaining,
} from '../extension/pop/grants.js';
import { PRIORITY, TAB_ID_NONE, audRegexFilter, buildSessionRules, escapeRe2, exactUrlRegexFilter } from '../extension/pop/dnr.js';
import { demoLoopbackPayer, selectPayer, vasePayer } from '../extension/pop/payer.js';
import {
  b64json, keyhashPayTo, keyhashPayToRoot, lotusAccept, makeGrant, makeQuote, makeToken, payTo, payToRoot as payToRootHex,
  popOffer, popPurchase, purchaseAccept, purchaseQuote, sampleCommitment,
} from './pop-fixture.js';

const fixture = name => new URL(`./fixtures/${name}`, import.meta.url);
const vectors = name => JSON.parse(readFileSync(fixture(`pop2-vectors/${name}.json`), 'utf8'));
const demoHeader = name => readFileSync(fixture(`pop2-demo-api/${name}.header`), 'utf8').trim();

const aud = 'http://127.0.0.1:8402';
const site = 'http://127.0.0.1:8402';
const purchaseUrl = `${aud}/x402/pop/purchase/p10`;
const code = fn => { try { fn(); } catch (error) { return error.code ?? error.message; } return 'no error'; };

test('PAYMENT-REQUIRED decoding accepts x402 v2 base64 JSON only', () => {
  const pr = { x402Version: 2, error: 'payment_required', accepts: [] };
  assert.deepEqual(decodePaymentRequired(b64json(pr)), pr);
  assert.equal(code(() => decodePaymentRequired(b64json({ ...pr, x402Version: 1 }))), 'invalid_challenge');
  assert.equal(code(() => decodePaymentRequired('not base64!')), 'invalid_challenge');
  assert.equal(code(() => decodePaymentRequired(b64json({ x402Version: 2 }))), 'invalid_challenge');
  assert.equal(code(() => decodePaymentRequired('')), 'invalid_challenge');
  assert.equal(code(() => decodePaymentRequired('A'.repeat(4100))), 'invalid_challenge');
  assert.equal(code(() => decodePaymentRequired(Buffer.from('\xff\xfe', 'latin1').toString('base64'))), 'invalid_challenge');
});

test('quote commitment and payTo branch roots match the x402-lotus SDK', () => {
  assert.equal(quoteCommitment('q1.abc.def'), sampleCommitment);
  assert.equal(payToRoot(payTo), payToRootHex);
  assert.equal(payToRoot(keyhashPayTo), keyhashPayToRoot);
  assert.equal(code(() => payToRoot('xpi1qtfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfd95kj6tfdqe3d7n6qh')), 'quote_mismatch');
});

test('quote claims decode strictly', () => {
  const quote = makeQuote({ res: 'GET /api/fortune' });
  assert.equal(decodeQuoteClaims(quote).res, 'GET /api/fortune');
  assert.equal(code(() => decodeQuoteClaims('q2.a.b')), 'quote_mismatch');
  assert.equal(code(() => decodeQuoteClaims(`q1.${Buffer.from('{"v":1}').toString('base64url')}.m`)), 'quote_mismatch');
});

test('offer selection picks a cross-checked Lotus exact entry and refuses everything else', () => {
  const res = 'GET /api/fortune';
  const good = lotusAccept({ quote: makeQuote({ res }) });
  const evm = { scheme: 'exact', network: 'eip155:8453', payTo: '0x00', amount: '1', asset: 'USDC', maxTimeoutSeconds: 60, extra: {} };
  const alias = lotusAccept({ quote: makeQuote({ res }), scheme: 'lotus-xpi' });
  assert.equal(selectLotusAccept({ x402Version: 2, accepts: [alias] }, { res }).accepted, alias, 'lotus-xpi is the alias of exact');
  assert.equal(hasLotusOffer({ accepts: [alias] }), true);
  const pr = { x402Version: 2, accepts: [evm, good] };
  const choice = selectLotusAccept(pr, { res });
  assert.equal(choice.accepted, good);
  assert.equal(choice.amountAtoms, 1500n);
  assert.equal(choice.lifetimeSeconds, 300);
  assert.equal(choice.commitment, good.extra.commitment);
  assert.equal(hasLotusOffer(pr), true);

  const refuse = (accepts, options = { res }) => code(() => selectLotusAccept({ x402Version: 2, accepts }, options));
  // `exact` is multi-chain: an EVM exact entry is a scheme match on the wrong network.
  assert.equal(refuse([evm]), 'network_mismatch');
  // Never mainnet: neither an offer for it nor a request to pay on it.
  const mainnetQuote = makeQuote({ res, net: 'lotus:mainnet' });
  assert.equal(refuse([lotusAccept({ quote: mainnetQuote, network: 'lotus:mainnet' })]), 'network_mismatch');
  assert.equal(refuse([good], { res, network: 'lotus:mainnet' }), 'network_mismatch');
  assert.equal(hasLotusOffer({ accepts: [lotusAccept({ quote: mainnetQuote, network: 'lotus:mainnet' })] }), false);
  assert.equal(refuse([good], { res: 'GET /other' }), 'quote_mismatch');
  assert.equal(refuse([{ ...good, amount: '1499' }]), 'quote_mismatch');
  assert.equal(refuse([lotusAccept({ quote: makeQuote({ res, amt: '1' }) })]), 'quote_mismatch');
  assert.equal(refuse([lotusAccept({ quote: makeQuote({ res, pay: 'ab'.repeat(32) }) })]), 'quote_mismatch');
  assert.equal(refuse([{ ...good, extra: { ...good.extra, commitment: '00'.repeat(32) } }]), 'quote_mismatch');
  assert.equal(refuse([{ ...good, maxTimeoutSeconds: 3600 }]), 'quote_mismatch');
  assert.equal(refuse([lotusAccept({ quote: makeQuote({ res, kind: 'pop_mint' }) })]), 'quote_mismatch');
  // A purchase quote never pays a plain request, and extra.kind must agree with the quote.
  assert.equal(refuse([lotusAccept({ quote: purchaseQuote({ res }), amount: '15000' })]), 'quote_mismatch');
  assert.equal(refuse([{ ...good, extra: { ...good.extra, kind: 'pop_purchase' } }]), 'quote_mismatch');
  assert.equal(refuse([{ ...good, extra: { ...good.extra, assetTransferMethod: 'permit2' } }]), 'quote_mismatch');
  assert.equal(refuse([{ ...good, scheme: 'upto' }]), 'no_acceptable_requirement');
  assert.equal(refuse([{ ...good, asset: 'USD' }]), 'network_mismatch');
  // A keyhash payee is matched by its branch leaf.
  const keyhash = lotusAccept({ quote: makeQuote({ res, pay: keyhashPayToRoot }), to: keyhashPayTo });
  assert.equal(selectLotusAccept({ x402Version: 2, accepts: [keyhash] }, { res }).payTo, keyhashPayTo);
  // A bad first entry does not hide a good second one.
  assert.equal(selectLotusAccept({ x402Version: 2, accepts: [{ ...good, amount: '1' }, good] }, { res }).accepted, good);
});

test('broadcast margin uses relative time from receipt of the 402', () => {
  const choice = { lifetimeSeconds: 300 };
  assert.equal(quoteStillPayable(choice, 0, 239_000), true);
  assert.equal(quoteStillPayable(choice, 0, 240_001), false);
});

test('POP offers parse per the draft and products are filtered', () => {
  const pr = { x402Version: 2, accepts: [], extensions: popOffer({ audience: aud, purchaseUrl }) };
  const offer = parsePopOffer(pr);
  assert.equal(offer.audience, aud);
  assert.equal(offer.cost, 1n);
  assert.deepEqual(offer.products.map(p => [p.id, p.units, p.ttlSeconds, p.scope]), [['p10', 10n, 3600n, 'api']]);
  assert.equal(selectProduct(offer).purchaseUrl, purchaseUrl);
  assert.equal(parsePopOffer({ x402Version: 2, accepts: [] }), null);
  assert.equal(code(() => parsePopOffer({ extensions: { pop: { info: { ...pr.extensions.pop.info, v: 1 } } } })), 'unsupported_offer');
  assert.equal(code(() => parsePopOffer({ extensions: { pop: { info: { ...pr.extensions.pop.info, audience: `${aud}/x` } } } })), 'invalid_offer');
  assert.equal(code(() => parsePopOffer({ extensions: { pop: { info: { ...pr.extensions.pop.info, cost: '0' } } } })), 'invalid_offer');
  // Numbers are accepted for uint64 fields; malformed products are dropped.
  const mixed = popOffer({ audience: aud, purchaseUrl, units: 5, cost: 7 });
  mixed.pop.info.products.push({ id: '', units: '1', ttlSeconds: '1', scope: 's', purchaseUrl });
  const parsed = parsePopOffer({ extensions: mixed });
  assert.equal(parsed.products.length, 1);
  // A product cheaper than this request's cost, or on a non-lab origin, is never chosen.
  assert.equal(selectProduct(parsed), null);
  const remote = parsePopOffer({ extensions: popOffer({ audience: aud, purchaseUrl: 'https://pay.example.net/p' }) });
  // pop_not_accepted: cost 0, no products, nothing to buy (ID-4).
  assert.equal(parsePopOffer({ extensions: { pop: { info: { v: 2, audience: aud, cost: '0', products: [], error: 'pop_not_accepted' } } } }), null);
  assert.equal(selectProduct(remote), null);
  assert.equal(parsePopOffer({ extensions: popOffer({ audience: aud, purchaseUrl: 'not a url' }) }), null);
  assert.equal(isLabOrigin('http://127.0.0.1:8402'), true);
  assert.equal(isLabOrigin('http://localhost:8402'), false);
  assert.equal(isLabOrigin('https://api.example.com'), false);
});

test('purchase challenges must match the product and carry a one-day claim window', () => {
  const offer = parsePopOffer({ extensions: popOffer({ audience: aud, purchaseUrl }) });
  const product = offer.products[0];
  const purchase = parsePopPurchase({ extensions: popPurchase({ aud, error: '' }) }, offer, product);
  assert.deepEqual(Object.keys(purchase.info).sort(), ['aud', 'claimWindowSeconds', 'productId', 'scope', 'ttlSeconds', 'units', 'v']);
  // The purchase quote must sell what the challenge says (calls = units, ttl = ttlSeconds) and be upfront.
  const res = 'POST /x402/pop/purchase/p10';
  const pr = accepts => ({ x402Version: 2, accepts });
  const good = purchaseAccept({ quote: purchaseQuote({ res }) });
  const choice = selectLotusAccept(pr([good]), { res, kinds: ['pop_purchase'], purchase });
  assert.equal(choice.amountAtoms, 15000n);
  assert.equal(choice.requiredConfirmations, 1);
  const refuse = accepts => code(() => selectLotusAccept(pr(accepts), { res, kinds: ['pop_purchase'], purchase }));
  assert.equal(refuse([purchaseAccept({ quote: purchaseQuote({ res, units: '11' }) })]), 'quote_mismatch');
  assert.equal(refuse([purchaseAccept({ quote: purchaseQuote({ res, ttlSeconds: 60 }) })]), 'quote_mismatch');
  assert.equal(refuse([{ ...good, extra: { ...good.extra, paymentFlow: 'deferred' } }]), 'quote_mismatch');
  assert.equal(refuse([lotusAccept({ quote: makeQuote({ res }) })]), 'quote_mismatch', 'a request quote is not a purchase');
  const stale = parsePopPurchase({ extensions: popPurchase({ aud, error: 'purchase_pending' }) }, offer, product);
  assert.equal(stale.info.error, undefined);
  assert.equal(code(() => parsePopPurchase({ extensions: popPurchase({ aud: 'http://127.0.0.1:9' }) }, offer, product)), 'invalid_purchase');
  assert.equal(code(() => parsePopPurchase({ extensions: popPurchase({ aud, units: '11' }) }, offer, product)), 'invalid_purchase');
  assert.equal(code(() => parsePopPurchase({ extensions: popPurchase({ aud, claimWindowSeconds: '86399' }) }, offer, product)), 'invalid_purchase');
  assert.equal(code(() => parsePopPurchase({ accepts: [] }, offer, product)), 'invalid_purchase');
});

test('claims, payment payloads and grants follow P-60 and C-18', () => {
  const claim = makeClaim();
  assert.equal(Buffer.from(claim.claimSecret, 'base64').length, 32);
  assert.equal(claim.claimHash, createHash('sha256').update(Buffer.from(claim.claimSecret, 'base64')).digest('base64'));
  assert.equal(claimMatches(claim.claimSecret, claim.claimHash), true);
  assert.equal(claimMatches(makeClaim().claimSecret, claim.claimHash), false);

  const accepted = purchaseAccept({ quote: purchaseQuote({ res: 'POST /x402/pop/purchase/p10' }) });
  const txid = 'ab'.repeat(32);
  const plain = buildPaymentPayload({ accepted, txid, vout: 0 });
  assert.deepEqual(plain, { x402Version: 2, accepted, payload: { quote: accepted.extra.quote, txid, vout: 0 } });
  const purchase = { info: { v: 2, productId: 'p10', aud }, schema: { $ref: 'x' } };
  const first = buildPaymentPayload({ accepted, txid, vout: 1, purchase, ...claim, claimSecret: undefined });
  assert.equal(first.extensions.pop.info.claimHash, claim.claimHash);
  assert.equal(first.extensions.pop.info.claimSecret, undefined);
  const again = buildPaymentPayload({ accepted, txid, vout: 1, purchase, ...claim });
  assert.equal(again.extensions.pop.info.claimSecret, claim.claimSecret);
  assert.deepEqual(JSON.parse(Buffer.from(encodePaymentHeader(again), 'base64')), again);
  assert.equal(code(() => buildPaymentPayload({ accepted, txid: 'zz', vout: 0 })), 'invalid_payment');
  assert.equal(code(() => encodePaymentHeader({ big: 'x'.repeat(4000) })), 'payload_too_large');

  const body = makeGrant({ aud, units: 10, exp: 1_900_000_000 });
  const grant = parseGrant(body, { aud, scope: 'api', units: '10' });
  assert.equal(grant.token, body.token);
  assert.deepEqual([grant.units, grant.exp, grant.scope, grant.aud, grant.jti.length], [10n, 1_900_000_000, 'api', aud, 32]);
  // The grant in PAYMENT-RESPONSE.extensions.pop is used when the body has none.
  const header = b64json({ success: true, extensions: { pop: body } });
  assert.equal(parseGrant(null, { aud, scope: 'api', paymentResponse: header }).token, body.token);
  assert.equal(code(() => parseGrant({}, { aud, scope: 'api' })), 'invalid_grant');
  const bad = (change, expect = { aud, scope: 'api', units: '10' }) => code(() => parseGrant({ ...body, ...change }, expect));
  assert.equal(bad({ token: `pop2.${body.token.slice(4)}` }), 'invalid_grant', 'pop2. was the old draft prefix');
  assert.equal(bad({ token: `${body.token}=` }), 'invalid_grant');
  assert.equal(bad({ token: `pop.${'A'.repeat(1100)}` }), 'invalid_grant');
  assert.equal(bad({ aud: 'http://127.0.0.1:1' }), 'invalid_grant');
  assert.equal(bad({ units: '0' }), 'invalid_grant');
  assert.equal(bad({ units: '9' }), 'invalid_grant', 'units must match the token budget');
  assert.equal(bad({ exp: '1900000001' }), 'invalid_grant', 'exp must match the token');
  assert.equal(bad({}, { aud, scope: 'api', units: '11' }), 'invalid_grant', 'units must match what was bought');
  const otherAud = makeGrant({ aud: 'http://127.0.0.1:1', units: 10, exp: 1_900_000_000 });
  assert.equal(bad({ token: otherAud.token }), 'invalid_grant', 'token aud must match the grant');
});

test('refusal codes map to the section 12 client actions', () => {
  const pop = error => ({ x402Version: 2, accepts: [], extensions: { pop: { info: { error } } } });
  assert.equal(refusalCode(pop('pop_exhausted')), 'pop_exhausted');
  assert.equal(refusalCode({ error: 'tx_not_found' }), 'tx_not_found');
  assert.equal(refusalCode({ error: 'payment_required' }), '');
  assert.equal(purchaseOutcome(200, {}), 'granted');
  assert.equal(purchaseOutcome(402, pop('purchase_pending')), 'retry');
  assert.equal(purchaseOutcome(402, { error: 'tx_not_found' }), 'retry');
  assert.equal(purchaseOutcome(402, { error: 'insufficient_confirmations' }), 'retry');
  assert.equal(purchaseOutcome(503, {}), 'retry');
  assert.equal(purchaseOutcome(402, pop('payment_already_used')), 'reclaim');
  assert.equal(purchaseOutcome(402, pop('purchase_unverified')), 'failed');
  assert.equal(purchaseOutcome(500, {}), 'failed');
  assert.deepEqual([0, 1, 3, 10].map(n => retryDelaySeconds(n)), [30, 60, 240, 3600]);
  assert.equal(retryDelaySeconds(0, '90'), 90);
  assert.equal(retryDelaySeconds(0, '5'), 30, 'purchase_pending never sooner than 30 s');
  assert.equal(retryDelaySeconds(0, '99999'), 3600);
  // Cannot-verify-yet answers (ID-11) follow Retry-After, else a short backoff.
  assert.equal(retryDelaySeconds(0, '2', 'tx_not_found'), 2);
  assert.deepEqual([0, 1, 10].map(n => retryDelaySeconds(n, null, 'tx_not_found')), [5, 10, 300]);
  for (const c of ['pop_invalid', 'pop_expired', 'pop_revoked', 'pop_wrong_audience', 'pop_exhausted']) assert.equal(tokenAction(c), 'discard');
  for (const c of ['pop_scope_mismatch', 'pop_not_accepted', 'conflicting_credentials']) assert.equal(tokenAction(c), 'keep');
  assert.equal(mayBuyAfter(''), true);
  assert.equal(mayBuyAfter('pop_exhausted'), true);
  assert.equal(mayBuyAfter('pop_wrong_audience'), false);
  assert.equal(mayBuyAfter('pop_scope_mismatch'), false);
});

test('grants are per site and audience, capped per purchase and in total, and expire', () => {
  const nowUnix = 1_000_000;
  const grant = newGrant({ site, aud, network: 'lotus:regtest', maxPerPurchaseAtoms: 1500n, maxSpendAtoms: 4000n, ttlSeconds: 3600, nowUnix });
  const request = (amountAtoms, extra = {}) => ({ site, aud, network: 'lotus:regtest', amountAtoms, nowUnix, ...extra });
  assert.deepEqual(checkGrant(grant, request('1500')), { ok: true });
  assert.equal(checkGrant(grant, request('1501')).reason, 'over-per-purchase');
  assert.equal(checkGrant(grant, request('1500', { site: 'http://127.0.0.1:9' })).reason, 'other-site');
  assert.equal(checkGrant(grant, request('1500', { aud: 'http://127.0.0.1:9' })).reason, 'other-site');
  assert.equal(checkGrant(grant, request('1500', { network: 'lotus:mainnet' })).reason, 'other-network');
  assert.equal(checkGrant(grant, request('1500', { nowUnix: nowUnix + 3600 })).reason, 'expired');
  assert.equal(checkGrant(undefined, request('1')).reason, 'no-grant');
  let spent = debitGrant(grant, request('1500'));
  spent = debitGrant(spent, request('1500'));
  assert.equal(spent.spentAtoms, '3000');
  assert.equal(checkGrant(spent, request('1500')).reason, 'over-total');
  assert.throws(() => debitGrant(spent, request('1500')), /over-total/);
  assert.equal(debitGrant(spent, request('1000')).spentAtoms, '4000');
  assert.equal(countApproved(grant, '1500').spentAtoms, '1500');
  assert.throws(() => countApproved(grant, '5000'), /exceeds/);
  assert.deepEqual(pruneGrants([grant], nowUnix + 3600), []);
  const bad = extra => assert.throws(() => newGrant({
    site, aud, network: 'lotus:regtest', maxPerPurchaseAtoms: 10n, maxSpendAtoms: 100n, ttlSeconds: 60, nowUnix, ...extra,
  }));
  bad({ maxPerPurchaseAtoms: 0n });
  bad({ maxSpendAtoms: 5n });
  bad({ maxSpendAtoms: GRANT_LIMITS.maxSpendAtoms + 1n });
  bad({ ttlSeconds: GRANT_LIMITS.maxTtlSeconds + 1 });
  bad({ ttlSeconds: 0 });
});

test('tokens are one per site and audience and live only with budget', () => {
  const nowUnix = 1_000_000;
  const grant = { token: 'pop.AAAA', units: 10n, exp: nowUnix + 60, scope: 'api', aud };
  let tokens = putToken([], { site, aud, grant, cost: 1n, nowUnix });
  assert.equal(liveToken(tokens, { site, aud, cost: 1n, nowUnix }).token, 'pop.AAAA');
  assert.equal(liveToken(tokens, { site: 'http://127.0.0.1:1', aud, cost: 1n, nowUnix }), null);
  assert.equal(liveToken(tokens, { site, aud, cost: 11n, nowUnix }), null);
  assert.equal(liveToken(tokens, { site, aud, cost: 1n, nowUnix: nowUnix + 60 }), null);
  tokens = setRemaining(tokens, site, aud, 0n);
  assert.equal(liveToken(tokens, { site, aud, cost: 1n, nowUnix }), null);
  tokens = putToken(tokens, { site, aud, grant: { ...grant, token: 'pop.BBBB' }, cost: 1n, nowUnix });
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].remaining, '10');
  assert.deepEqual(dropToken(tokens, site, aud), []);
});

test('DNR rules: catch-all strip, anchored per-aud attach rules bound to tabs, and one-shot reloads', () => {
  assert.equal(escapeRe2('a.b-c[d]'), 'a\\.b\\-c\\[d\\]');
  assert.equal(audRegexFilter('http://127.0.0.1:8402'), '^http://127\\.0\\.0\\.1:8402/');
  assert.equal(audRegexFilter('https://api.example.com'), '^https://api\\.example\\.com/');
  assert.equal(audRegexFilter('https://xn--bcher-kva.example:8443'), '^https://xn\\-\\-bcher\\-kva\\.example:8443/');
  assert.throws(() => audRegexFilter('https://api.example.com/path'));
  assert.equal(exactUrlRegexFilter('http://127.0.0.1:8402/a?b=1'), '^http://127\\.0\\.0\\.1:8402/a\\?b=1$');

  const tokens = [{ site, aud, token: 'pop.AAAA' }, { site: 'http://127.0.0.1:3000', aud, token: 'pop.BBBB' }];
  const reloads = [{ tabId: 7, aud, header: 'PAYMENT-POP', value: 'pop.AAAA' }, { tabId: -1, aud, header: 'PAYMENT-POP', value: 'x' }];
  const tabsByOrigin = { [site]: [4, 2, 4, -1], 'http://127.0.0.1:3000': [9], 'http://127.0.0.1:9999': [5] };
  const rules = buildSessionRules({ tokens, reloads, tabsByOrigin });
  const ids = rules.map(rule => rule.id);
  assert.equal(new Set(ids).size, ids.length);
  const [strip, ...rest] = rules;
  assert.equal(strip.priority, PRIORITY.strip);
  assert.deepEqual(strip.action.requestHeaders, [{ header: 'PAYMENT-POP', operation: 'remove' }]);
  assert.ok(strip.condition.resourceTypes.includes('main_frame'));
  assert.ok(Object.keys(strip.condition).every(key => key === 'resourceTypes'));
  const attach = rest.filter(rule => rule.priority === PRIORITY.attach);
  assert.equal(attach.length, 2);
  for (const rule of attach) {
    assert.ok(rule.priority > strip.priority);
    assert.equal(rule.condition.regexFilter, '^http://127\\.0\\.0\\.1:8402/');
    assert.deepEqual(rule.condition.initiatorDomains, ['127.0.0.1']);
    // DNR domain conditions ignore ports: no topDomains; tabIds (never TAB_ID_NONE) bind the rule.
    assert.equal(rule.condition.topDomains, undefined);
    assert.equal(rule.condition.excludedTabIds, undefined, 'Chromium rejects tabIds with excludedTabIds');
    assert.ok(!rule.condition.tabIds.includes(TAB_ID_NONE));
    assert.equal(rule.condition.resourceTypes, undefined, 'main_frame stays excluded by default');
    assert.equal(rule.action.requestHeaders.length, 1);
    assert.equal(rule.action.requestHeaders[0].operation, 'set');
  }
  // Each token binds only the tabs on its own site origin, port included.
  assert.deepEqual(attach[0].condition.tabIds, [2, 4]);
  assert.equal(attach[0].action.requestHeaders[0].value, 'pop.AAAA');
  assert.deepEqual(attach[1].condition.tabIds, [9]);
  assert.equal(attach[1].action.requestHeaders[0].value, 'pop.BBBB');
  const reload = rest.filter(rule => rule.priority === PRIORITY.reload);
  assert.equal(reload.length, 1);
  assert.deepEqual(reload[0].condition, { tabIds: [7], resourceTypes: ['main_frame'], regexFilter: '^http://127\\.0\\.0\\.1:8402/' });
  assert.equal(reload[0].condition.initiatorDomains, undefined);

  const signed = buildSessionRules({ reloads: [{ tabId: 3, aud, url: `${aud}/report`, header: 'PAYMENT-SIGNATURE', value: 'e30=' }] });
  assert.equal(signed[1].condition.regexFilter, '^http://127\\.0\\.0\\.1:8402/report$');

  // A token whose site has no bound tab gets no attach rule; only the strip rule remains.
  assert.deepEqual(buildSessionRules({ tokens, tabsByOrigin: { 'http://127.0.0.1:9999': [5] } }).map(rule => rule.id), [1]);
  assert.deepEqual(buildSessionRules({ tokens }).length, 1);
  // Real domains take the same tab-bound path.
  const real = buildSessionRules({
    tokens: [{ site: 'https://shop.example', aud: 'https://api.example.com', token: 'pop.CCCC' }],
    tabsByOrigin: { 'https://shop.example': [11], 'https://shop.example:8443': [12] },
  });
  assert.deepEqual(real[1].condition, { regexFilter: '^https://api\\.example\\.com/', initiatorDomains: ['shop.example'], tabIds: [11] });
});

test('assetTransferMethod: read first, paymentFlow is its fallback alias', () => {
  assert.equal(assetTransferMethod({ assetTransferMethod: 'commitment' }), 'commitment');
  assert.equal(assetTransferMethod({ paymentFlow: 'upfront' }), 'commitment', 'legacy purchase flow name');
  assert.equal(assetTransferMethod({ paymentFlow: 'commitment' }), 'commitment', 'alias carrying the new value');
  assert.equal(assetTransferMethod({ assetTransferMethod: 'commitment', paymentFlow: 'upfront' }), 'commitment');
  assert.equal(assetTransferMethod({}), 'commitment');
  assert.equal(code(() => assetTransferMethod({ assetTransferMethod: 'permit2' })), 'quote_mismatch');
  assert.equal(code(() => assetTransferMethod({ assetTransferMethod: 'permit2', paymentFlow: 'upfront' })), 'quote_mismatch');
  assert.equal(code(() => assetTransferMethod({ paymentFlow: 'deferred' })), 'quote_mismatch');
  assert.equal(code(() => assetTransferMethod({ assetTransferMethod: 'commitment', paymentFlow: 'deferred' })), 'quote_mismatch');

  // A purchase entry as the x402-lotus server now emits it: assetTransferMethod and no paymentFlow.
  const offer = parsePopOffer({ extensions: popOffer({ audience: aud, purchaseUrl }) });
  const purchase = parsePopPurchase({ extensions: popPurchase({ aud }) }, offer, offer.products[0]);
  const res = 'POST /x402/pop/purchase/p10';
  const legacy = purchaseAccept({ quote: purchaseQuote({ res }) });
  const { paymentFlow, ...rest } = legacy.extra;
  assert.equal(paymentFlow, 'upfront');
  const current = { ...legacy, extra: { ...rest, assetTransferMethod: 'commitment' } };
  const select = entry => selectLotusAccept({ x402Version: 2, accepts: [entry] }, { res, kinds: ['pop_purchase'], purchase });
  assert.equal(select(current).transferMethod, 'commitment');
  assert.equal(select(legacy).transferMethod, 'commitment');
  assert.equal(code(() => select({ ...current, extra: { ...current.extra, assetTransferMethod: 'upfront' } })), 'quote_mismatch');
  // A plain request entry with only the new field is accepted too.
  const request = lotusAccept({ quote: makeQuote({ res: 'GET /api/fortune' }) });
  const withMethod = { ...request, extra: { ...request.extra, assetTransferMethod: 'commitment' } };
  assert.equal(selectLotusAccept({ x402Version: 2, accepts: [withMethod] }, { res: 'GET /api/fortune' }).transferMethod, 'commitment');
});

test('payers: Vase without a vault is unavailable; the demo payer is loopback regtest only', async () => {
  assert.equal(await selectPayer({}), vasePayer);
  assert.equal(vasePayer.ready, false);
  await assert.rejects(vasePayer.pay({}), /Create a Vase vault/);
  const calls = [];
  const fake = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return { ok: true, status: 200, json: async () => ({ txid: 'cd'.repeat(32), vout: 0 }) };
  };
  const demo = await selectPayer({ demoPayer: true }, fake);
  assert.equal(demo.id, demoLoopbackPayer().id);
  const accepted = { extra: { assetTransferMethod: 'commitment' } };
  assert.deepEqual(await demo.pay({ origin: aud, accepted, payTo, quote: 'q1.a.b', network: 'lotus:regtest' }), { txid: 'cd'.repeat(32), vout: 0 });
  assert.deepEqual(await demo.pay({ origin: aud, accepted: { extra: { paymentFlow: 'upfront' } }, payTo, quote: 'q1.a.b', network: 'lotus:regtest' }), { txid: 'cd'.repeat(32), vout: 0 });
  await assert.rejects(demo.pay({ origin: aud, accepted: { extra: { assetTransferMethod: 'permit2' } }, payTo, quote: 'q', network: 'lotus:regtest' }), /settles only by commitment/);
  await assert.rejects(demo.pay({ origin: aud, payTo, quote: 'q', network: 'lotus:regtest' }), /needs the accepted/);
  const call = [`${aud}/demo/wallet/pay`, { payTo, quote: 'q1.a.b' }];
  assert.deepEqual(calls, [call, call], 'refused transfer methods never reach the wallet');
  await assert.rejects(demo.pay({ origin: aud, payTo, quote: 'q', network: 'lotus:mainnet' }), /loopback regtest/);
  await assert.rejects(demo.pay({ origin: 'https://api.example.com', payTo, quote: 'q', network: 'lotus:regtest' }), /loopback regtest/);
  assert.ok(new WireError('x', 'y') instanceof Error);
});

// ---- x402-lotus reference bytes (docs/pop2/vectors and a captured demo-api exchange) ----

test('vector copies match the x402-lotus checkout when X402_LOTUS_REPO is set', { skip: !process.env.X402_LOTUS_REPO }, () => {
  for (const name of ['claim_hash', 'decoder', 'ed25519', 'pae', 'purchases', 'tokens']) {
    const upstream = readFileSync(`${process.env.X402_LOTUS_REPO}/docs/pop2/vectors/${name}.json`, 'utf8');
    assert.equal(readFileSync(fixture(`pop2-vectors/${name}.json`), 'utf8'), upstream, `${name}.json drifted`);
  }
});

test('claimHash vectors: SHA-256 of the 32 secret bytes, compared decoded in either encoding', () => {
  for (const v of vectors('claim_hash').vectors) {
    const secret = hexToBytes(v.claimSecret_hex);
    const claim = makeClaim(bytes => { bytes.set(secret); return bytes; });
    assert.equal(claim.claimSecret, v.claimSecret_base64);
    assert.equal(claim.claimHash, v.claimHash_base64);
    assert.equal(bytesToHex(base64AnyToBytes(v.claimHash_base64url)), v.claimHash_hex);
    for (const s of [v.claimSecret_base64, v.claimSecret_base64url]) {
      for (const h of [v.claimHash_base64, v.claimHash_base64url]) assert.equal(claimMatches(s, h), true);
    }
  }
  const [a, b] = vectors('claim_hash').vectors;
  assert.equal(claimMatches(a.claimSecret_base64, b.claimHash_base64), false);
});

test('strict PopClaims decoder agrees with every decoder vector', () => {
  for (const v of vectors('decoder').vectors) {
    const outcome = code(() => decodeClaimsStrict(hexToBytes(v.claims_hex)));
    assert.equal(outcome, v.expect === 'ok' ? 'no error' : 'pop_invalid', v.name);
  }
});

test('token vectors: framing rejects are refused, valid tokens decode to the vector claims', () => {
  const t = vectors('tokens');
  const want = t.valid_token_parts.claims;
  const valid = decodeToken(t.vectors.find(v => v.name === 'valid').token);
  assert.deepEqual(
    { ...valid.claims, budget: Number(valid.claims.budget), iat: Number(valid.claims.iat), exp: Number(valid.claims.exp) },
    { v: want.v, kid: want.kid, jti: want.jti_hex, iss: want.iss, aud: want.aud, scope: want.scope, budget: want.budget, iat: want.iat, exp: want.exp },
  );
  assert.equal(valid.signature, t.valid_token_parts.signature_hex);
  // What a client can see without keys: prefix, base64url strictness, size and the claims decoder.
  const framing = { wrong_prefix: 'pop_invalid', padded_base64: 'pop_invalid', standard_base64_alphabet: 'pop_invalid',
    truncated: 'pop_invalid', zero_budget: 'pop_invalid', over_1024_bytes: 'payload_too_large' };
  for (const v of t.vectors) {
    const outcome = code(() => decodeToken(v.token));
    if (framing[v.name]) assert.equal(outcome, framing[v.name], v.name);
    else assert.equal(outcome, 'no error', `${v.name} is a Verifier-side refusal (${v.expect}); the bytes are well formed`);
  }
  // The revocation list shares the framing (ID-3) but is not PopClaims.
  assert.equal(code(() => decodeToken(t.revocation_list.signed)), 'pop_invalid');
});

test('purchase scenario vectors map to the client actions of section 12', () => {
  const action = expect => purchaseOutcome(expect.status, { x402Version: 2, accepts: [], error: expect.error,
    extensions: { pop: { info: expect.error ? { error: expect.error } : {} } } });
  const seen = new Set();
  for (const scenario of vectors('purchases').scenarios) {
    for (const step of scenario.steps) {
      if (step.expect.status === undefined) continue;
      const got = action(step.expect);
      seen.add(`${step.expect.error ?? step.expect.status}:${got}`);
      if (step.expect.status === 200) assert.equal(got, 'granted');
      else if (step.expect.error === 'purchase_pending') assert.equal(got, 'retry');
      else if (step.expect.error === 'payment_already_used') assert.equal(got, 'reclaim');
      else assert.equal(got, 'failed', `${scenario.name}: ${step.do}`);
    }
  }
  assert.deepEqual([...seen].sort(), ['200:granted', 'payment_already_used:reclaim', 'purchase_pending:retry', 'purchase_unverified:failed']);
});

test('demo-api bytes: offer, purchase challenge, grant and pop_not_accepted parse as served', () => {
  const offerPr = decodePaymentRequired(demoHeader('offer'));
  const origin = offerPr.extensions.pop.info.audience;
  const offer = parsePopOffer(offerPr);
  assert.equal(offer.cost, 1n);
  assert.equal(offer.error, '');
  const product = selectProduct(offer);
  assert.equal(product.purchaseUrl, `${origin}/x402/pop/purchase/fortune10`);
  const request = selectLotusAccept(offerPr, { res: 'GET /api/fortune' });
  assert.equal(request.accepted.scheme, 'exact');
  assert.equal(request.amountAtoms, 1500n);

  const purchasePr = decodePaymentRequired(demoHeader('purchase'));
  const purchase = parsePopPurchase(purchasePr, offer, product);
  assert.deepEqual(purchase.info, { aud: origin, claimWindowSeconds: '86400', productId: 'fortune10', scope: 'demo', ttlSeconds: '3600', units: '10', v: 2 });
  const choice = selectLotusAccept(purchasePr, { res: 'POST /x402/pop/purchase/fortune10', kinds: ['pop_purchase'], purchase });
  assert.equal(choice.amountAtoms, 15000n);
  assert.equal(choice.requiredConfirmations, 1);
  assert.equal(choice.accepted.extra.paymentFlow, 'upfront');
  assert.equal(code(() => selectLotusAccept(purchasePr, { res: 'POST /x402/pop/purchase/fortune10' })), 'quote_mismatch');

  const body = JSON.parse(readFileSync(fixture('pop2-demo-api/grant.body.json'), 'utf8'));
  const paymentResponse = demoHeader('grant.payment-response');
  const fromBody = parseGrant(body, { aud: origin, scope: 'demo', units: '10' });
  const fromHeader = parseGrant(null, { aud: origin, scope: 'demo', units: '10', paymentResponse });
  assert.deepEqual(fromHeader, fromBody);
  assert.equal(decodeToken(body.token).claims.iss, 'https://issuer.demo.invalid');

  const refused = decodePaymentRequired(demoHeader('not-accepted'));
  assert.equal(refusalCode(refused), 'pop_not_accepted');
  assert.equal(parsePopOffer(refused), null);
  assert.equal(tokenAction(refusalCode(refused)), 'keep');
  assert.equal(mayBuyAfter(refusalCode(refused)), false);
});
