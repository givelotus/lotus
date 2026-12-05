// E2E A (headless): the extension's own vault and wire code buy and spend POP v2 tokens from the
// real x402-lotus implementation, paid with real regtest transactions verified through Chronik.
//
//   targets: demo-api (embedded profile) and x402-pop-gateway (inline gateway fronting an upstream)
//   flow:    402 offer -> POST purchaseUrl challenge -> pay the quote from the vault -> present with
//            claimHash -> (tx_not_found until mined) -> re-present with claimSecret -> PopGrant ->
//            spend in PAYMENT-POP until pop_exhausted -> buy again silently within the grant.
//   plus:    re-presentation replays (stored token / payment_already_used), pop_not_accepted, and
//            purchase_pending with its 30 s backoff on demo-api's mock chain layer.
//
// See README.md in this directory for the environment. Skips cleanly without lotusd or x402-lotus.
import assert from 'node:assert/strict';
import { BURN_ADDRESS, cleanup, prerequisites, skip, sleep, startDemoApi, startGateway, startLotusRegtest, startUpstream } from './lab.mjs';

const { bins, missing } = prerequisites();
if (missing.length) skip(missing);

const wire = await import('../../extension/pop/wire.js');
const { checkGrant, countApproved, debitGrant, newGrant } = await import('../../extension/pop/grants.js');
const { vaultPayer } = await import('../../extension/pop/payer.js');
const { extensionVault } = await import('../../extension/wallet/vault.js');
const { chronikClient } = await import('../../extension/wallet/chronik.js');
const { payWithVault, vaultBalance } = await import('../../extension/wallet/pay.js');
const { regtestProfile } = await import('../../src/connect-check.js');
const { memoryArea } = await import('../extension-wallet-fixture.js');

const targets = (process.env.POP_E2E_TARGETS ?? 'demo-api,gateway').split(',');
const withPending = process.env.POP_E2E_PENDING !== '0';
const evidence = { targets: {} };

let node;
try {
  node = await startLotusRegtest(bins.lotusd);
} catch (error) {
  if (error.chronikMissing) skip([error.message]);
  throw error;
}

try {
  await node.mine(1, BURN_ADDRESS);
  const chronik = chronikClient({ url: node.chronikUrl, profile: regtestProfile });
  const vault = extensionVault({
    local: memoryArea(), session: memoryArea(),
    checkpointOf: async () => { await chronik.status(); return chronik.checkpoint(); },
  });
  await vault.create({ password: 'pop e2e password', chronikUrl: chronik.url });
  const address = (await vault.publicRecord()).receive.address;
  await node.mine(3, address);
  await node.mine(101, BURN_ADDRESS);
  const startBalance = (await vaultBalance(vault, chronik)).balance;
  console.log(`node ${node.chronikUrl}; vault ${address} balance ${startBalance} atoms`);
  const payer = await vaultPayer({ vault, chronik: () => chronik, pay: payWithVault });
  assert.equal(payer.ready, true);

  for (const name of targets) {
    let server;
    let upstream;
    if (name === 'demo-api') server = await startDemoApi(bins.demoApi, { chronikUrl: node.chronikUrl });
    else if (name === 'gateway') {
      upstream = await startUpstream();
      server = await startGateway(bins.gateway, { chronikUrl: node.chronikUrl, upstream, payTo: BURN_ADDRESS });
    } else throw new Error(`unknown target ${name}`);
    console.log(`\n== ${name} at ${server.origin}`);
    evidence.targets[name] = await runTarget({ name, server, upstream, payer });
  }
  if (withPending && targets.includes('demo-api')) evidence.pending = await pendingScenario();
  evidence.vaultSpentAtoms = (startBalance - (await vaultBalance(vault, chronik)).balance).toString();
  console.log('\nEVIDENCE', JSON.stringify(evidence, null, 2));
  console.log('\nE2E A OK');
} finally {
  await cleanup();
}

async function runTarget({ name, server, upstream, payer: vasePayer }) {
  const { origin, paidPath } = server;
  const log = [];
  const call = async (method, path, headers = {}) => {
    const response = await fetch(new URL(path, origin), { method, headers: { accept: 'application/json', ...headers }, redirect: 'error' });
    const required = response.headers.get(wire.HEADER_REQUIRED);
    const paymentRequired = required ? wire.decodePaymentRequired(required) : null;
    const entry = {
      req: `${method} ${path}${headers[wire.HEADER_POP] ? ' +POP' : ''}${headers[wire.HEADER_SIGNATURE] ? ' +SIG' : ''}`,
      status: response.status,
      code: paymentRequired ? wire.refusalCode(paymentRequired) || 'payment_required' : undefined,
      remaining: response.headers.get(wire.HEADER_REMAINING) ?? undefined,
      retryAfter: response.headers.get('retry-after') ?? undefined,
    };
    log.push(entry);
    return { response, paymentRequired, entry };
  };

  let approvals = 0;
  let grant;
  const purchases = [];

  async function buy(offer) {
    const product = wire.selectProduct(offer);
    assert.ok(product, 'a product this client may buy');
    const challenge = await call('POST', new URL(product.purchaseUrl).pathname);
    assert.equal(challenge.response.status, 402);
    const receivedAtMs = Date.now();
    const purchase = wire.parsePopPurchase(challenge.paymentRequired, offer, product);
    const choice = wire.selectLotusAccept(challenge.paymentRequired, {
      res: `POST ${new URL(product.purchaseUrl).pathname}`, kinds: ['pop_purchase'], purchase,
    });
    assert.ok(wire.quoteStillPayable(choice, receivedAtMs, Date.now()));
    const request = { site: origin, aud: origin, network: choice.network, amountAtoms: choice.amountAtoms.toString(), nowUnix: Math.floor(Date.now() / 1000) };
    let silent = false;
    if (checkGrant(grant, request).ok) {
      grant = debitGrant(grant, request);
      silent = true;
    } else {
      // The approval window (P-64): the user approves and grants two purchases' worth for an hour.
      approvals += 1;
      grant = countApproved(newGrant({ ...request, maxPerPurchaseAtoms: choice.amountAtoms, maxSpendAtoms: choice.amountAtoms * 2n, ttlSeconds: 3600 }), choice.amountAtoms);
    }
    // P-60: claimSecret is kept before paying.
    const claim = wire.makeClaim();
    const outpoint = await vasePayer.pay({ origin, accepted: choice.accepted, payTo: choice.payTo, quote: choice.quote, network: choice.network, amountAtoms: choice.amountAtoms, commitment: choice.commitment });
    const header = withSecret => wire.encodePaymentHeader(wire.buildPaymentPayload({
      accepted: choice.accepted, ...outpoint, purchase, claimHash: claim.claimHash, claimSecret: withSecret ? claim.claimSecret : undefined,
    }));
    const path = new URL(product.purchaseUrl).pathname;
    let attempt = 0;
    let mined = false;
    for (;;) {
      const presented = await call('POST', path, { [wire.HEADER_SIGNATURE]: header(attempt > 0) });
      const outcome = wire.purchaseOutcome(presented.response.status, presented.paymentRequired ?? {});
      if (outcome === 'granted') {
        const body = await presented.response.json();
        const fromBody = wire.parseGrant(body, { aud: origin, scope: product.scope, units: product.units });
        const fromHeader = wire.parseGrant(null, { aud: origin, scope: product.scope, units: product.units, paymentResponse: presented.response.headers.get(wire.HEADER_RESPONSE) });
        assert.deepEqual(fromHeader, fromBody, 'PopGrant in the body and in PAYMENT-RESPONSE agree');
        // Replays: the owner gets the stored token back; an observer replaying the payload does not (P-60).
        const again = await call('POST', path, { [wire.HEADER_SIGNATURE]: header(true) });
        assert.equal(again.response.status, 200);
        assert.equal((await again.response.json()).token, fromBody.token, 'the stored token is re-served unchanged');
        const observer = await call('POST', path, { [wire.HEADER_SIGNATURE]: header(false) });
        assert.equal(observer.entry.code, 'payment_already_used');
        const outputs = await node.outputs(outpoint.txid);
        assert.equal(outputs[0].value, choice.amountAtoms.toString());
        assert.equal(outputs[0].branch, wire.payToRoot(choice.payTo));
        assert.ok(outputs.some(o => o.burn && o.branch === choice.commitment), 'commitment IS_BURN output');
        purchases.push({ txid: outpoint.txid, vout: outpoint.vout, amountAtoms: choice.amountAtoms.toString(), silent, jti: fromBody.jti, attempts: attempt + 1, outputs });
        console.log(`  bought ${fromBody.units} units, jti ${fromBody.jti}, tx ${outpoint.txid} (${silent ? 'silent, within grant' : 'approved'})`);
        return fromBody;
      }
      assert.equal(outcome, 'retry', `purchase refused: ${presented.entry.code}`);
      assert.equal(presented.entry.code, 'tx_not_found', 'the Explorer sees confirmed outputs only (ID-10)');
      const delay = wire.retryDelaySeconds(attempt, presented.entry.retryAfter, presented.entry.code);
      if (!mined) {
        await node.mine(1, BURN_ADDRESS);
        mined = true;
      }
      await sleep(Math.min(delay, 5) * 1000);
      attempt += 1;
      assert.ok(attempt < 10, 'granted within ten presentations');
    }
  }

  const spend = async token => call('GET', paidPath, { [wire.HEADER_POP]: token });

  // 1. The 402 offer.
  const first = await call('GET', paidPath);
  assert.equal(first.response.status, 402);
  const offer = wire.parsePopOffer(first.paymentRequired);
  assert.equal(offer.audience, origin, 'P-18: audience is the origin that answered');
  wire.selectLotusAccept(first.paymentRequired, { res: `GET ${paidPath}` });

  // 2. Buy with approval, spend until exhausted.
  let token = (await buy(offer)).token;
  const remaining = [];
  for (let i = 0; i < 20; i += 1) {
    const { response, entry, paymentRequired } = await spend(token);
    if (response.status === 200) {
      remaining.push(Number(entry.remaining));
      if (i === 0 && name === 'demo-api') {
        // A route that sells no POP refuses the token without charging it (ID-4).
        const report = await call('GET', '/api/report', { [wire.HEADER_POP]: token });
        assert.equal(report.entry.code, 'pop_not_accepted');
        assert.equal(wire.tokenAction(report.entry.code), 'keep');
      }
      continue;
    }
    assert.equal(response.status, 402);
    assert.equal(entry.code, 'pop_exhausted');
    assert.equal(wire.tokenAction(entry.code), 'discard');
    assert.equal(wire.mayBuyAfter(entry.code), true);
    // 3. Buy again: inside the grant, no approval.
    const refreshed = wire.parsePopOffer(paymentRequired);
    token = (await buy(refreshed)).token;
    break;
  }
  assert.deepEqual(remaining, [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  const after = await spend(token);
  assert.equal(after.response.status, 200);
  assert.equal(after.entry.remaining, '9');
  assert.equal(approvals, 1, 'the second purchase was silent');
  assert.equal(checkGrant(grant, { site: origin, aud: origin, network: wire.NETWORK, amountAtoms: purchases[0].amountAtoms, nowUnix: Math.floor(Date.now() / 1000) }).reason,
    'over-total', 'a third purchase would need a new approval');

  const result = { origin, purchases, remainingSequence: remaining, afterRebuyRemaining: after.entry.remaining, approvals, statusLog: log.map(e => `${e.req} -> ${e.status}${e.code ? ` ${e.code}` : ''}${e.remaining ? ` remaining=${e.remaining}` : ''}${e.retryAfter ? ` retry-after=${e.retryAfter}` : ''}`) };
  if (upstream) {
    const popSeen = upstream.seen.filter(r => r.headers['payment-pop'] || r.headers['payment-signature'] || r.headers['x-payment']);
    assert.equal(popSeen.length, 0, 'the upstream never sees PAYMENT-POP or a payment header');
    const forwarded = upstream.seen.filter(r => r.headers['x-pop-jti']);
    assert.equal(forwarded.length, 11, 'every burn reached the upstream as X-Pop-Jti / X-Pop-Remaining');
    result.upstream = { requests: upstream.seen.length, withPaymentPop: 0, forwardedRemaining: forwarded.map(r => r.headers['x-pop-remaining']) };
  }
  for (const line of result.statusLog) console.log(`  ${line}`);
  return result;

  // (helpers above close over this target)
}

/** purchase_pending (P-59, ID-12) on demo-api's mock chain layer: a 0-conf payment, then confirmed. */
async function pendingScenario() {
  const server = await startDemoApi(bins.demoApi, { chronikUrl: node.chronikUrl });
  const { origin } = server;
  const offer = wire.parsePopOffer(wire.decodePaymentRequired((await fetch(`${origin}/api/fortune`)).headers.get(wire.HEADER_REQUIRED)));
  const product = wire.selectProduct(offer);
  const path = new URL(product.purchaseUrl).pathname;
  const challenge = wire.decodePaymentRequired((await fetch(product.purchaseUrl, { method: 'POST' })).headers.get(wire.HEADER_REQUIRED));
  const purchase = wire.parsePopPurchase(challenge, offer, product);
  const choice = wire.selectLotusAccept(challenge, { res: `POST ${path}`, kinds: ['pop_purchase'], purchase });
  const claim = wire.makeClaim();
  const paid = await (await fetch(`${origin}/demo/wallet/pay`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payTo: choice.payTo, quote: choice.quote, confirmations: 0 }),
  })).json();
  const header = withSecret => wire.encodePaymentHeader(wire.buildPaymentPayload({
    accepted: choice.accepted, txid: paid.txid, vout: paid.vout, purchase, claimHash: claim.claimHash, claimSecret: withSecret ? claim.claimSecret : undefined,
  }));
  const present = async withSecret => {
    const response = await fetch(product.purchaseUrl, { method: 'POST', headers: { [wire.HEADER_SIGNATURE]: header(withSecret) } });
    const required = response.headers.get(wire.HEADER_REQUIRED);
    return { status: response.status, code: required ? wire.refusalCode(wire.decodePaymentRequired(required)) : '', retryAfter: response.headers.get('retry-after'), response };
  };
  const steps = [];
  const one = await present(false);
  steps.push(`${one.status} ${one.code} retry-after=${one.retryAfter}`);
  assert.equal(one.code, 'purchase_pending');
  assert.equal(wire.purchaseOutcome(one.status, { error: one.code }), 'retry');
  const delay = wire.retryDelaySeconds(0, one.retryAfter, one.code);
  assert.ok(delay >= 30, 'purchase_pending is re-presented at least 30 s apart');
  await fetch(`${origin}/demo/chain/confirm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ txid: paid.txid, vout: paid.vout, confirmations: 1 }) });
  console.log(`\n== purchase_pending on the mock chain: waiting ${delay} s before re-presenting`);
  await sleep(delay * 1000);
  const two = await present(true);
  steps.push(`${two.status}${two.code ? ` ${two.code}` : ''}`);
  assert.equal(two.status, 200);
  const grant = wire.parseGrant(await two.response.json(), { aud: origin, scope: product.scope, units: product.units });
  console.log(`  ${steps.join(' -> ')}; jti ${grant.jti}`);
  return { mockTxid: paid.txid, steps, waitedSeconds: delay, jti: grant.jti };
}
