import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const waitFor = async (fn, message, timeout = 45_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(message);
};

// This harness MUST stay synthetic and loopback-only. Production smoke tests
// require a separately reviewed operator fixture and must not call this setup.
export function localOrigin(name, value, tls = true) {
  let url;
  try { url = new URL(value); } catch { throw Error(`Set ${name} to an explicit loopback origin.`); }
  assert.ok(url.hostname === 'localhost' || url.hostname === '127.0.0.1', `${name}: loopback only`);
  assert.ok(tls ? url.protocol === 'https:' : ['http:', 'https:'].includes(url.protocol), `${name}: HTTPS required`);
  assert.ok(url.port && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, `${name}: explicit origin required`);
  return url.origin;
}

export function fixtureIdentity() {
  return { email: randomUUID() + '@example.test', password: randomUUID() + '!fixture', newPassword: randomUUID() + '!fixture' };
}

export async function outboxLink(dir, email, kinds, exclude = []) {
  assert.ok(email.endsWith('@example.test'), 'Only synthetic account fixtures may read the test outbox.');
  const info = await stat(dir);
  assert.equal(info.mode & 0o077, 0, 'Outbox must be private.');
  return waitFor(async () => {
    const entries = [];
    for (const name of await readdir(dir)) {
      if (!name.endsWith('.json')) continue;
      const file = join(dir, name);
      assert.equal((await stat(file)).mode & 0o077, 0, 'Outbox entry must be private.');
      const value = JSON.parse(await readFile(file, 'utf8'));
      if (value.to === email && kinds.includes(value.kind) && !exclude.includes(value.url)) entries.push(value.url);
    }
    return entries.at(-1);
  }, 'Expected synthetic account email was not delivered.');
}

export async function browserDevice(browser, origins, { prf = true, width = 390, ignoreHTTPSErrors = true } = {}) {
  // The runner generates a private local-only TLS CA; this browser context is
  // network-fenced to exact loopback fixture origins before loading a page.
  const context = await browser.newContext({ viewport: { width, height: 844 }, locale: 'en-US',
    ignoreHTTPSErrors, serviceWorkers: 'block' });
  const nonlocal = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (/broadcast/i.test(url.pathname)) { nonlocal.push('blocked broadcast'); return route.abort('blockedbyclient'); }
    if (['data:', 'blob:'].includes(url.protocol) || origins.includes(url.origin)) return route.continue();
    nonlocal.push(url.origin);
    return route.abort('blockedbyclient');
  });
  const page = await context.newPage();
  const authenticate = async () => {
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, hasPrf: prf, hasHmacSecret: prf, isUserVerified: true, automaticPresenceSimulation: true },
    });
    return { authenticatorId, cdp };
  };
  return { context, page, auth: await authenticate(), nonlocal };
}

// Do not compare requests by dumping bodies (can contain synthetic secrets).
// Return metadata only; test assertions must never print payloads.
export function observeWalletTraffic(context, origins, secrets) {
  const state = { writes: 0, plaintextObserved: false, broadcastAttempted: false };
  context.on('request', request => {
    const url = new URL(request.url());
    if (!origins.includes(url.origin)) return;
    if (/broadcast/i.test(url.pathname)) state.broadcastAttempted = true;
    const body = request.postData();
    if (body && secrets.some(value => value && body.includes(value))) state.plaintextObserved = true;
    if (/^\/api\/v1\/backups\//.test(url.pathname) && request.method() === 'PUT') state.writes++;
  });
  return state;
}
