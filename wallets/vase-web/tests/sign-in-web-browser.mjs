import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { fixtureIdentity } from './connect-fixture.js';

const lotusConnectRoot = resolve(import.meta.dirname, '../../../sdk/typescript/lotus-connect/src');
const nakamotoDistRoot = resolve(import.meta.dirname, '../../../sdk/typescript/nakamoto/dist');
const nobleHashesRoot = resolve(import.meta.dirname, '../node_modules/@noble/hashes/esm');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('#lotus-connect/')) {
      return { url: pathToFileURL(resolve(lotusConnectRoot, specifier.slice('#lotus-connect/'.length))).href, shortCircuit: true };
    }
    if (specifier.startsWith('@givelotus/nakamoto/')) {
      const sub = specifier.slice('@givelotus/nakamoto/'.length);
      return { url: pathToFileURL(resolve(nakamotoDistRoot, `${sub}.js`)).href, shortCircuit: true };
    }
    if (specifier.startsWith('@noble/hashes/')) {
      const sub = specifier.slice('@noble/hashes/'.length);
      const file = sub.endsWith('.js') ? sub : `${sub}.js`;
      return { url: pathToFileURL(resolve(nobleHashesRoot, file)).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const {
  MemoryChallengeStore,
  createAuthChallenge,
  verifyAuthWithStore,
} = await import('#lotus-connect/server.ts');

const WALLET_ORIGIN = `http://127.0.0.1:${Number(process.env.VITE_VASE_LIVE_PORT ?? 4181)}`;
const APP_HOST = 'localhost';
const PASSWORD = 'Sign in with Vase e2e password';
const JARGON = /\b(?:persona|CAIP-2|ECDSA|nonce|PWA)\b/i;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.otf': 'font/otf',
  '.wgsl': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

async function bundleSdkClient() {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: {
        '@givelotus/nakamoto/constructors': resolve(nakamotoDistRoot, 'constructors.js'),
        '@givelotus/nakamoto/curve': resolve(nakamotoDistRoot, 'curve.js'),
        '@givelotus/nakamoto/hd': resolve(nakamotoDistRoot, 'hd.js'),
        '@givelotus/nakamoto/lotus-v2': resolve(nakamotoDistRoot, 'lotus-v2.js'),
        '@noble/hashes': nobleHashesRoot,
      },
    },
    build: {
      write: false,
      lib: {
        entry: resolve(lotusConnectRoot, 'client.ts'),
        formats: ['es'],
        fileName: () => 'client.js',
      },
    },
  });
  return result[0].output[0].code;
}

async function attachWalletRoutes(context) {
  const distLive = resolve(import.meta.dirname, '../dist-live');
  const identity = fixtureIdentity();
  await context.route(`${WALLET_ORIGIN}/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/node-profile') {
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: JSON.stringify(identity),
      });
    }
    if (pathname === '/connect') {
      const html = await readFile(resolve(distLive, 'index.html'));
      return route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-robots-tag': 'noindex',
        },
        body: html,
      });
    }
    const target = pathname === '/' ? '/index.html' : pathname;
    if (target.includes('..')) return route.fulfill({ status: 404, body: '' });
    try {
      const data = await readFile(resolve(distLive, target.slice(1)));
      return route.fulfill({
        status: 200,
        headers: { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' },
        body: data,
      });
    } catch {
      return route.fulfill({ status: 404, body: '' });
    }
  });
}

function startAppServer(clientBundleCode) {
  const store = new MemoryChallengeStore();
  const sessionId = 'browser-session-1';
  let appOrigin = '';

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Test Lotus App</title></head>
<body>
  <h1>Test Lotus App</h1>
  <button id="signin" type="button">Sign in with Vase</button>
  <button id="signup" type="button">Sign up with Vase</button>
  <button id="signin-short" type="button">Sign in short expiry</button>
  <button id="disconnect" type="button">Disconnect Vase</button>
  <pre id="output"></pre>
  <script type="module">
    import { requestVaseAuth, disconnectVase } from '/client.js';
    const WALLET_URL = ${JSON.stringify(WALLET_ORIGIN)};
    const out = document.querySelector('#output');

    async function runAuth(body = {}) {
      out.textContent = '';
      window.__lastOutcome = null;
      try {
        const challenge = await (await fetch('/api/challenge', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })).json();
        const result = await requestVaseAuth({
          challenge,
          transport: 'web',
          walletUrl: WALLET_URL,
        });
        window.__lastResult = result;
        const verified = await (await fetch('/api/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(result),
        })).json();
        window.__lastOutcome = { ok: true, result, verified };
        out.textContent = JSON.stringify(window.__lastOutcome);
      } catch (err) {
        window.__lastOutcome = { ok: false, code: err?.code ?? 'unknown', message: err?.message ?? String(err) };
        out.textContent = JSON.stringify(window.__lastOutcome);
      }
    }

    document.querySelector('#signin').addEventListener('click', () =>
      runAuth({ action: 'login', statement: 'Sign in to Test Lotus App.' }));
    document.querySelector('#signup').addEventListener('click', () =>
      runAuth({ action: 'signup', statement: 'Create a Test Lotus App account.' }));
    document.querySelector('#signin-short').addEventListener('click', () =>
      runAuth({ action: 'login', ttlMs: 1200 }));
    document.querySelector('#disconnect').addEventListener('click', async () => {
      out.textContent = '';
      window.__lastOutcome = null;
      try {
        await disconnectVase({ transport: 'web', walletUrl: WALLET_URL });
        window.__lastOutcome = { ok: true, disconnected: true };
        out.textContent = JSON.stringify(window.__lastOutcome);
      } catch (err) {
        window.__lastOutcome = { ok: false, code: err?.code ?? 'unknown', message: err?.message ?? String(err) };
        out.textContent = JSON.stringify(window.__lastOutcome);
      }
    });
  </script>
</body>
</html>`;

  const server = createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?', 1)[0];
    if (pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (pathname === '/client.js' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(clientBundleCode);
      return;
    }
    if (req.method === 'POST' && (pathname === '/api/challenge' || pathname === '/api/verify' || pathname === '/api/verify-wrong-origin')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (pathname === '/api/challenge') {
        const challenge = createAuthChallenge({
          origin: appOrigin,
          action: body.action ?? 'login',
          ttlMs: body.ttlMs ?? 5 * 60 * 1000,
          statement: body.statement,
        });
        store.put(`${sessionId}:${challenge.nonce}`, challenge);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(challenge));
        return;
      }
      try {
        const verified = await verifyAuthWithStore({
          result: body,
          origin: pathname === '/api/verify-wrong-origin' ? 'https://other.example' : appOrigin,
          store,
          key: (n) => `${sessionId}:${n}`,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, pubkey: verified.pubkey, origin: verified.origin, action: verified.action }));
      } catch (err) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: err?.code ?? 'invalid', message: err?.message ?? String(err) }));
      }
      return;
    }
    res.writeHead(404).end();
  });

  return new Promise((res) => server.listen(0, APP_HOST, () => {
    const { port } = server.address();
    appOrigin = `http://${APP_HOST}:${port}`;
    res({ server, appOrigin });
  }));
}

async function waitOutcome(page) {
  await page.waitForFunction(() => Boolean(window.__lastOutcome), { timeout: 15_000 });
  return page.evaluate(() => window.__lastOutcome);
}

async function unlockPopup(popup) {
  await popup.getByLabel('Wallet password', { exact: true }).fill(PASSWORD);
  await popup.getByRole('button', { name: 'Unlock wallet', exact: true }).click();
}

const clientCode = await bundleSdkClient();
const { server: appServer, appOrigin: APP_ORIGIN } = await startAppServer(clientCode);
const browser = await chromium.launch({
  executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
  headless: true,
});

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await attachWalletRoutes(context);

  // Create real encrypted wallet in Web Vase
  const walletPage = await context.newPage();
  await walletPage.goto(`${WALLET_ORIGIN}/`);
  await walletPage.getByLabel('Wallet password', { exact: true }).fill(PASSWORD);
  await walletPage.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
  await walletPage.getByRole('button', { name: 'Create wallet', exact: true }).click();
  await walletPage.getByRole('button', { name: 'More', exact: true }).waitFor({ timeout: 15_000 });
  await walletPage.close();

  const appPage = await context.newPage();
  await appPage.goto(APP_ORIGIN);

  // 1. Approve with opt-in "Remember this site" + plain-English copy check
  let popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  let popup = await popupPromise;
  await unlockPopup(popup);
  await popup.locator('.auth-origin-badge').waitFor();
  assert.equal(await popup.locator('.auth-origin-badge').textContent(), APP_ORIGIN);
  const copy = await popup.locator('main').innerText();
  assert.doesNotMatch(copy, JARGON, `Visible UI must be plain English, got:\n${copy}`);
  await popup.getByTestId('signin-remember').check();
  await popup.getByRole('button', { name: 'Sign in', exact: true }).click().catch(() => {});
  const approveOutcome = await waitOutcome(appPage);
  assert.equal(approveOutcome.ok, true);
  assert.equal(approveOutcome.verified.ok, true);
  const pubkey1 = approveOutcome.verified.pubkey;
  assert.match(pubkey1, /^[0-9a-f]{64}$/);

  // 2. Replay rejected
  const replay = await appPage.evaluate(async () => {
    const res = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(window.__lastResult),
    });
    return res.json();
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'challenge_unknown');

  // 3. Wrong origin rejected
  const wrongOrigin = await appPage.evaluate(async () => {
    const res = await fetch('/api/verify-wrong-origin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(window.__lastResult),
    });
    return res.json();
  });
  assert.equal(wrongOrigin.ok, false);
  assert.equal(wrongOrigin.code, 'origin_mismatch');

  // 4. Repeat identity-only login skips prompt when remembered
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  popup = await popupPromise;
  await unlockPopup(popup);
  const repeatLogin = await waitOutcome(appPage);
  assert.equal(repeatLogin.ok, true);
  assert.equal(repeatLogin.verified.pubkey, pubkey1);

  // 5. Remembered-origin guardrail: `signup` MUST prompt even when remembered
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign up with Vase', exact: true }).click();
  popup = await popupPromise;
  await unlockPopup(popup);
  await popup.getByRole('button', { name: 'Create account', exact: true }).waitFor();
  await popup.getByRole('button', { name: 'Create account', exact: true }).click().catch(() => {});
  const signupOutcome = await waitOutcome(appPage);
  assert.equal(signupOutcome.ok, true);
  assert.equal(signupOutcome.verified.action, 'signup');
  assert.equal(signupOutcome.verified.pubkey, pubkey1);

  // 6. disconnectVase revokes remembered origin
  await appPage.getByRole('button', { name: 'Disconnect Vase', exact: true }).click();
  const discOutcome = await waitOutcome(appPage);
  assert.equal(discOutcome.ok, true);

  // 7. Decline (user_rejected)
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  popup = await popupPromise;
  await unlockPopup(popup);
  await popup.getByRole('button', { name: 'Cancel', exact: true }).click().catch(() => {});
  const declined = await waitOutcome(appPage);
  assert.equal(declined.ok, false);
  assert.equal(declined.code, 'user_rejected');

  // 8. Window closed (window_closed)
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  popup = await popupPromise;
  await popup.getByLabel('Wallet password', { exact: true }).waitFor();
  await popup.close();
  const closed = await waitOutcome(appPage);
  assert.equal(closed.ok, false);
  assert.equal(closed.code, 'window_closed');

  // 9. Expired
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in short expiry', exact: true }).click();
  popup = await popupPromise;
  await popup.getByLabel('Wallet password', { exact: true }).waitFor();
  await appPage.waitForTimeout(1400);
  await unlockPopup(popup);
  const expired = await waitOutcome(appPage);
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'expired');

  // 10. Locked before & during approval (wallet_locked)
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  popup = await popupPromise;
  await popup.getByTestId('signin-stay-locked').click().catch(() => {});
  const lockedBefore = await waitOutcome(appPage);
  assert.equal(lockedBefore.ok, false);
  assert.equal(lockedBefore.code, 'wallet_locked');

  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  popup = await popupPromise;
  await unlockPopup(popup);
  await popup.getByTestId('signin-lock').click().catch(() => {});
  const lockedDuring = await waitOutcome(appPage);
  assert.equal(lockedDuring.ok, false);
  assert.equal(lockedDuring.code, 'wallet_locked');

  // 11. Mobile viewport (390x844)
  await appPage.setViewportSize({ width: 390, height: 844 });
  popupPromise = context.waitForEvent('page');
  await appPage.getByRole('button', { name: 'Sign in with Vase', exact: true }).click();
  popup = await popupPromise;
  await popup.setViewportSize({ width: 390, height: 844 });
  await unlockPopup(popup);
  await popup.locator('.auth-origin-badge').waitFor();
  assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await popup.getByRole('button', { name: 'Sign in', exact: true }).click().catch(() => {});
  const mobileOutcome = await waitOutcome(appPage);
  assert.equal(mobileOutcome.ok, true);
  assert.equal(mobileOutcome.verified.pubkey, pubkey1);

  await context.close();
  console.log('Playwright Web Vase browser-connect/1 wallet_authenticate passed all desktop and mobile scenarios.');
} finally {
  await browser.close();
  appServer.close();
}
