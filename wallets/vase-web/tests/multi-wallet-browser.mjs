// ENGINE=webkit runs the same checks in WebKit; the default is Chromium.
// Real browser multi-session E2E QA for multiple named wallets under one
// Lotus account: legacy unnamed "Default" backwards compatibility, naming and
// backing up, creating a second named wallet, live switching between wallets,
// restoring/switching across isolated browser contexts, and paying and sweeping with funded
// wallets on a chain that exists only in this process.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer as createHttpsServer } from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, webkit } from 'playwright';
import { build as viteBuild } from 'vite';
import { startVite } from './vite-server.mjs';
import * as opaque from '@serenity-kit/opaque';
import { ChronikClient } from '@givelotus/chronik-client';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { chronikIdentity } from '../scripts/chronik-node.mjs';
import { networkBackupChain } from '../src/account-backup-network.js';
import { profileIdentityFailure, rpcChainDescription } from '../src/connect-check.js';
import { publishedChainIdentity } from '../src/testnet-review-profile.js';
import { startSyntheticWalletReads } from './shared-account-node-fixture.mjs';
import { fundedWalletChain } from './funded-wallet-chain.mjs';

await opaque.ready;

const profileId = registry.signing_profiles.testnet;
const profile = registry.profiles[profileId];
const chain = networkBackupChain(profile);

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const CREDENTIAL_ID = '22222222-2222-4222-8222-222222222222';
const EMAIL = 'qa-multiwallet@example.test';
const PASSWORD = 'QaMultiWalletPassword123!';

// Set up a real OPAQUE server keypair and register our synthetic QA account.
const serverSetup = opaque.server.createSetup();
const serverPublicKey = opaque.server.getPublicKey(serverSetup);
const regClientStart = opaque.client.startRegistration({ password: PASSWORD });
const regServerResp = opaque.server.createRegistrationResponse({
  serverSetup,
  userIdentifier: ACCOUNT_ID,
  registrationRequest: regClientStart.registrationRequest,
});
const regClientFinish = opaque.client.finishRegistration({
  clientRegistrationState: regClientStart.clientRegistrationState,
  registrationResponse: regServerResp.registrationResponse,
  password: PASSWORD,
  keyStretching: 'memory-constrained',
});
const registrationRecord = regClientFinish.registrationRecord;

const pendingLogins = new Map();
const sessions = new Map(); // sessionId -> { email, accountId, authenticatedAt }
const assertions = new Map(); // token -> { sessionId, scopes }
const backups = new Map(); // walletId -> { scope, envelope, revision, credentialEpoch, deleted }

function parseCookie(header) {
  const match = String(header || '').match(/(?:^|;\s*)qa_session=([^;]+)/);
  return match ? match[1] : null;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

const workDir = await mkdtemp(join(tmpdir(), 'vase-multiwallet-qa-'));
const block1Chronik = Buffer.from(profile.block_1_rpc_hex, 'hex').reverse().toString('hex');
const reads = await startSyntheticWalletReads(
  { ...profile, block_1_rpc_hex: block1Chronik },
  join(workDir, 'cookie'),
);
const chronikClient = new ChronikClient(`http://127.0.0.1:${reads.chronikPort}`);
const rawIdentity = await chronikIdentity(chronikClient, {
  profile,
  profileId,
  chainProfile: () => null,
});
const nodeIdentity = {
  ...rawIdentity,
  profileId,
  rpcGenesis: profile.genesis_rpc_hex,
  chain: {
    ...rawIdentity.chain,
    ...rpcChainDescription(profile, profile.genesis_rpc_hex),
    genesis: profile.genesis_rpc_hex,
  },
  rpcBefore: { ...rawIdentity.rpcBefore, bestblockhash: profile.block_1_rpc_hex },
  rpcAfter: { ...rawIdentity.rpcAfter, bestblockhash: profile.block_1_rpc_hex },
  checkpoint: { height: 1, hash: profile.block_1_rpc_hex },
  expectedCheckpoint: profile.block_1_rpc_hex,
  expectedIdentity: publishedChainIdentity(profile),
  explorer: {
    ...rawIdentity.explorer,
    indexed_anchor: { block_id: block1Chronik, height: '1' },
    authoritative_anchor: { block_id: block1Chronik, height: '1' },
  },
  nativeCheckpoints: [
    { ...rawIdentity.nativeCheckpoints[0], snapshot: { ...rawIdentity.nativeCheckpoints[0].snapshot, tip: block1Chronik } },
    { ...rawIdentity.nativeCheckpoints[1], blockId: block1Chronik, snapshot: { ...rawIdentity.nativeCheckpoints[1].snapshot, tip: block1Chronik } },
  ],
};
assert.equal(profileIdentityFailure(nodeIdentity, profile, true), undefined, 'Synthetic nodeIdentity must pass profileIdentityFailure');
const tlsKeyPath = join(workDir, 'tls.key');
const tlsCertPath = join(workDir, 'tls.crt');
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
  '-keyout', tlsKeyPath, '-out', tlsCertPath,
  '-days', '1', '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
], { stdio: 'ignore' });
const [tlsKey, tlsCert] = await Promise.all([readFile(tlsKeyPath), readFile(tlsCertPath)]);

// Create an outer HTTPS server that handles /api/auth/*, /api/v1/backups*,
// /node-profile, /api/v1/chronik/*, and serves the built Vase Web bundle!
const distDir = join(workDir, 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
};
let viteServer;
let ledger;
/** Set to hold back what the chain answers, until its release. */
let held;
let httpServer;
let origin;

const handler = async (req, res) => {
  const url = new URL(req.url, origin);
  const path = url.pathname;

  // Proxy /api/v1/chronik/* and /testnet/api/v1/chronik/* to our synthetic Chronik read fixture
  const chronikPath = path.startsWith('/testnet/api/v1/chronik/')
    ? path.slice('/testnet/api/v1/chronik'.length)
    : path.startsWith('/api/v1/chronik/')
      ? path.slice('/api/v1/chronik'.length)
      : null;
  if (chronikPath !== null) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await held?.release.promise;
    const answer = await ledger.answer(req.method, chronikPath, url.search, Buffer.concat(chunks));
    res.writeHead(answer.status, {
      'content-type': answer.type ?? 'application/x-protobuf',
      'cache-control': 'no-store',
    });
    res.end(Buffer.from(answer.bytes));
    return;
  }

  // /node-profile for Vase Web
  if (path === '/node-profile' || path === '/testnet/node-profile') {
    return sendJson(res, 200, {
      ...nodeIdentity,
      walletPayments: true,
    });
  }

  // Real OPAQUE login start
  if (path === '/api/auth/opaque/login/start' && req.method === 'POST') {
    const body = await readJson(req);
    if (String(body.email || '').trim().toLowerCase() !== EMAIL) {
      return sendJson(res, 401, { code: 'AUTHENTICATION_FAILED', error: 'Invalid credentials' });
    }
    const started = opaque.server.startLogin({
      serverSetup,
      userIdentifier: ACCOUNT_ID,
      registrationRecord,
      startLoginRequest: body.request,
    });
    const flowId = randomUUID();
    pendingLogins.set(flowId, started.serverLoginState);
    return sendJson(res, 200, { flowId, response: started.loginResponse });
  }

  // Real OPAQUE login finish
  if (path === '/api/auth/opaque/login/finish' && req.method === 'POST') {
    const body = await readJson(req);
    const state = pendingLogins.get(body.flowId);
    pendingLogins.delete(body.flowId);
    if (!state) return sendJson(res, 401, { code: 'AUTHENTICATION_FAILED' });
    try {
      opaque.server.finishLogin({
        finishLoginRequest: body.request,
        serverLoginState: state,
      });
    } catch {
      return sendJson(res, 401, { code: 'AUTHENTICATION_FAILED' });
    }
    const sessionId = randomUUID();
    sessions.set(sessionId, {
      accountId: ACCOUNT_ID,
      email: EMAIL,
      credentialEpoch: 1,
      opaqueCredentialId: CREDENTIAL_ID,
      authenticatedAt: new Date().toISOString(),
    });
    return sendJson(
      res,
      200,
      {
        accountId: ACCOUNT_ID,
        credentialId: CREDENTIAL_ID,
        credentialEpoch: 1,
        keyEpoch: 1,
      },
      { 'set-cookie': `qa_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax` },
    );
  }

  // Account session check
  if (path === '/api/auth/account' && req.method === 'GET') {
    const sid = parseCookie(req.headers.cookie);
    const sess = sid ? sessions.get(sid) : null;
    if (!sess) return sendJson(res, 401, { code: 'UNAUTHENTICATED' });
    return sendJson(res, 200, {
      accountId: sess.accountId,
      email: sess.email,
      credentialEpoch: sess.credentialEpoch,
      sessionId: sid,
      authenticatedAt: sess.authenticatedAt,
      authMethod: 'strong',
      hasLegacyPassword: false,
      opaqueCredentialId: sess.opaqueCredentialId,
    });
  }

  if (path === '/api/auth/passkey/list' && req.method === 'GET') {
    const sid = parseCookie(req.headers.cookie);
    if (!sid || !sessions.has(sid)) return sendJson(res, 401, { code: 'UNAUTHENTICATED' });
    return sendJson(res, 200, { credentials: [] });
  }

  if (path === '/api/auth/sign-out' && req.method === 'POST') {
    const sid = parseCookie(req.headers.cookie);
    if (sid) sessions.delete(sid);
    return sendJson(res, 200, { ok: true }, { 'set-cookie': 'qa_session=; Path=/; Max-Age=0' });
  }

  // Scoped backup bearer assertion
  if (path === '/api/auth/vase-assertion' && req.method === 'POST') {
    const sid = parseCookie(req.headers.cookie);
    const sess = sid ? sessions.get(sid) : null;
    if (!sess) return sendJson(res, 401, { code: 'UNAUTHENTICATED' });
    const body = await readJson(req);
    const token = `qa-tok-${randomUUID()}`;
    assertions.set(token, { sessionId: sid, scopes: body.scopes || [] });
    return sendJson(res, 200, {
      token,
      accountId: sess.accountId,
      sessionId: sid,
      credentialEpoch: 1,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      scopes: body.scopes || [],
    });
  }

  // Backup API endpoints
  if (path.startsWith('/api/v1/backup')) {
    const authz = String(req.headers.authorization || '');
    const tok = authz.startsWith('Bearer ') ? authz.slice(7) : '';
    const grant = assertions.get(tok);
    if (!grant || !sessions.has(grant.sessionId)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    if (path === '/api/v1/backup-profiles' && req.method === 'GET') {
      return sendJson(res, 200, { profiles: [chain] });
    }
    if (path === '/api/v1/backups' && req.method === 'GET') {
      return sendJson(res, 200, {
        backups: [...backups.values()].map((b) => ({
          scope: b.scope,
          revision: b.revision,
          credentialEpoch: b.credentialEpoch,
          deleted: b.deleted,
        })),
      });
    }
    if (path.startsWith('/api/v1/backups/')) {
      const parts = path.split('/').filter(Boolean);
      const walletId = decodeURIComponent(parts[parts.length - 1]);
      if (req.method === 'GET') {
        const found = backups.get(walletId);
        if (!found) return sendJson(res, 404, { error: 'Not found' });
        return sendJson(res, 200, found);
      }
      if (req.method === 'PUT') {
        const body = await readJson(req);
        const existing = backups.get(walletId);
        const expected = body.expectedRevision;
        if ((existing?.revision ?? 0) !== expected) {
          return sendJson(res, 409, { error: 'Revision conflict' });
        }
        const scope = { AccountID: ACCOUNT_ID, WalletID: walletId, ...chain };
        const saved = {
          scope,
          envelope: body.envelope,
          revision: expected + 1,
          credentialEpoch: 1,
          deleted: false,
        };
        backups.set(walletId, saved);
        return sendJson(res, 200, saved);
      }
    }
  }

  // Serve built static assets from distDir
  const rel = path === '/' || path === '/live.html' ? '/live.html' : path;
  let filePath = join(distDir, rel.replace(/^\/+/, ''));
  try {
    let content;
    try {
      content = await readFile(filePath);
    } catch {
      if (rel === '/live.html') {
        filePath = join(distDir, 'index.html');
        content = await readFile(filePath);
      } else {
        throw new Error('not found');
      }
    }
    const ext = filePath.slice(filePath.lastIndexOf('.'));
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
};

httpServer = createHttpsServer({ key: tlsKey, cert: tlsCert }, handler);
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
const port = httpServer.address().port;
origin = `https://localhost:${port}`;

// Configure Vite with our synthetic origin's OPAQUE server keypin & testnet profile.
process.env.VITE_VASE_HOSTED_TESTNET = '1';
process.env.VITE_VASE_HOSTED_PAYMENTS = '1';
process.env.VITE_VASE_SHARED_ACCOUNT = '1';
process.env.VITE_VASE_WALLET_ORIGIN = origin;
process.env.VITE_VASE_TESTNET_REVIEW_PROFILE = profileId;
process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT = profile.block_1_rpc_hex;
process.env.VITE_LOTUS_ACCOUNT_REALMS = JSON.stringify({
  [origin]: {
    serverPublicKey,
    rpId: 'localhost',
  },
});

await viteBuild({
  configFile: 'vite.live.config.js',
  build: { outDir: distDir, emptyOutDir: true },
  logLevel: 'silent',
});

viteServer = await startVite();

// Seed ONE legacy unnamed cloud backup (no walletName / no StateCiphertext)
// using the real account-wallet-envelope module, exactly like an existing user!
const envelopeMod = await viteServer.ssrLoadModule('/src/account-wallet-envelope.js');
const legacySeed = new Uint8Array(32).fill(0x42);
const legacyBinding = { AccountID: ACCOUNT_ID, ...chain };
const legacyWalletId = await envelopeMod.deriveAccountWalletId(legacyBinding, legacySeed);
const legacyScope = { ...legacyBinding, WalletID: legacyWalletId };
// Derive the real OPAQUE export key for our QA password!
const exportKeyBytes = Buffer.from(
  regClientFinish.exportKey.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (regClientFinish.exportKey.length % 4)) % 4),
  'base64',
);
const legacyEnvelope = await envelopeMod.createWalletEnvelope(legacyScope, legacySeed, {
  kind: 'opaque-export',
  credentialId: CREDENTIAL_ID,
  keyEpoch: 1,
  secret: new Uint8Array(exportKeyBytes),
});
backups.set(legacyWalletId, {
  scope: legacyScope,
  envelope: legacyEnvelope,
  revision: 1,
  credentialEpoch: 1,
  deleted: false,
});

const sdk = await viteServer.ssrLoadModule('@givelotus/nakamoto/lotus');
const { lotusAddressRoot, lotusPaymentCodec } = await viteServer.ssrLoadModule('/src/lotus-wallet/network.ts');
ledger = fundedWalletChain({
  upstream: `http://127.0.0.1:${reads.chronikPort}`, blockId: block1Chronik, chain: sdk.LOTUS_TESTNET, sdk,
});
const browser = await { chromium, webkit }[process.env.ENGINE ?? 'chromium'].launch({ headless: true });

async function openContext() {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  // The price reference is read from the live site; this test stays on this computer.
  await context.route('https://wallet.lotus.net/**', route => route.fulfill({
    status: 404, headers: { 'access-control-allow-origin': '*' }, body: '{}',
  }));
  return context;
}

/** Opening another wallet replaces the screen; the sidebar then names the one that is open. */
const walletOpened = (page, name = '') => page.locator(`[data-testid="rail-wallets-btn"][title*="(${name}"]:enabled`).waitFor();

/** The address on the Receive screen; `expected` when the test knows which wallet's it must become. */
async function readReceiveAddress(page, expected = 'txpi1') {
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  const address = (await page.locator('code', { hasText: expected }).first().textContent()).trim();
  assert.match(address, /^txpi1[0-9a-z]+$/);
  return address;
}

/** The address a payment to the wallet on show can be made to, rather than its payment code. */
async function readKeyAddress(page) {
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  await page.getByRole('tab', { name: 'Address', exact: true }).click();
  const shown = page.getByLabel('Full receiving address');
  if (!await shown.isVisible()) await page.getByRole('button', { name: /^Show full/ }).first().click();
  return (await shown.inputValue()).trim();
}

async function openWallets(page) {
  await page.getByTestId('rail-wallets-btn').click();
  await page.getByTestId('rail-wallets-page-btn').click();
  await page.getByTestId('wallets-manager').waitFor({ timeout: 15000 });
}

const balanceShown = (page, text) => page.locator('#live-balance').filter({ hasText: text }).waitFor({ timeout: 30000 });

async function composePayment(page, recipient, amount) {
  await page.getByRole('button', { name: 'Send', exact: true }).first().click();
  await page.locator('#live-recipient').fill(recipient);
  await page.locator('#live-amount').fill(amount);
}

/** The Ledger rows as "title|status|amount", sorted: every block here has the same height. */
async function ledgerRows(page) {
  await page.getByRole('button', { name: 'History', exact: true }).click();
  return page.locator('.ledger-row').evaluateAll(rows => rows.map(row => ['.payment-title', '.payment-status', '.payment-amount']
    .map(part => row.querySelector(part).textContent.trim()).join('|')).sort());
}

async function untilRows(page, rowsWanted) {
  const expected = rowsWanted.toSorted();
  let rows;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    rows = await ledgerRows(page);
    if (JSON.stringify(rows) === JSON.stringify(expected)) return;
    await page.waitForTimeout(500);
  }
  assert.deepEqual(rows, expected);
}

async function openAccountAndSecurity(page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /Account & Security/i }).click();
  await page.getByTestId('lotus-wallet-record').waitFor({ timeout: 15000 });
}

async function signInAccountForm(page) {
  const emailInput = page.locator('#lotus-wallet-email');
  const open = page.getByTestId('lotus-account-open');
  await emailInput.or(open).first().waitFor();
  if (await open.isVisible()) await open.click();
  await emailInput.fill(EMAIL);
  await page.locator('#lotus-wallet-account-password').fill(PASSWORD);
  await page.getByTestId('lotus-account-sign-in').click();
}

/** With VASE_SECURITY_SHOTS set to a folder, saves the open screen at phone and desktop width. */
async function securityShot(page, name) {
  if (!process.env.VASE_SECURITY_SHOTS) return;
  const before = page.viewportSize();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: join(process.env.VASE_SECURITY_SHOTS, `${name}-${browser.browserType().name()}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize(before);
}

let lastPage;
try {
  console.log('QA Step 0: A wallet without an account finds sign-in, auto-lock, passkey and password under Account & Security');
  const ctxLocal = await openContext();
  const pageLocal = await ctxLocal.newPage();
  lastPage = pageLocal;
  await pageLocal.goto(`${origin}/live.html`, { waitUntil: 'domcontentloaded' });
  await pageLocal.getByTestId('onboarding-new-local').click();
  await pageLocal.getByLabel('Wallet password', { exact: true }).fill(PASSWORD);
  await pageLocal.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
  await pageLocal.getByRole('button', { name: 'Create local wallet', exact: true }).click();
  await pageLocal.getByRole('button', { name: 'More', exact: true }).click();
  await pageLocal.getByRole('button', { name: /Account & Security/ }).filter({ hasText: 'Lotus account, auto-lock, passkeys, password' }).click();
  await pageLocal.locator('#lotus-wallet-email').or(pageLocal.getByTestId('lotus-account-open')).first().waitFor({ timeout: 15000 });
  await pageLocal.getByTestId('auto-lock-timeout-toggle').waitFor();
  await pageLocal.getByText('Change local wallet password', { exact: true }).waitFor();
  await securityShot(pageLocal, 'signed-out');
  await ctxLocal.close();

  // === SESSION A: Legacy unnamed wallet backwards-compat + rename + create second named wallet ===
  console.log('QA Step 1: Session A signs in and verifies legacy unnamed wallet surfaces as "Default"');
  const ctxA = await openContext();
  const pageA = await ctxA.newPage();
  lastPage = pageA;
  const errorsA = [];
  pageA.on('pageerror', (e) => errorsA.push(String(e)));

  await pageA.goto(`${origin}/live.html`, { waitUntil: 'domcontentloaded' });
  const restoreTabA = pageA.getByText('Sign in / Restore', { exact: true });
  await restoreTabA.waitFor({ timeout: 15000 });
  await restoreTabA.click();
  await signInAccountForm(pageA);

  // Single backup in cloud must auto-download and open immediately (no manual restore click!)
  await walletOpened(pageA);
  const defaultWalletAddr = await readReceiveAddress(pageA);
  const mainKeyAddr = await readKeyAddress(pageA);
  console.log('  ✓ Session A auto-downloaded legacy unnamed wallet as "Default", addr:', defaultWalletAddr.slice(0, 18) + '…');

  console.log('QA Step 2: Session A opens Account & Security (NO re-login!), sees default address as primary key, renames to "Main Wallet" & backs up');
  await openAccountAndSecurity(pageA);
  await pageA.getByTestId('lotus-signed-in-email').filter({ hasText: EMAIL }).waitFor({ timeout: 10000 });
  const shortAddrRe = /txpi1[a-z0-9]{5}…[a-z0-9]{6}/;
  await pageA.getByTestId('lotus-cloud-wallets').filter({ hasText: shortAddrRe }).waitFor({ timeout: 15000 });
  await pageA.getByTestId('lotus-cloud-wallets').filter({ hasText: 'Pay code' }).waitFor({ timeout: 10000 });
  const recordTextA = await pageA.getByTestId('lotus-wallet-record').textContent();
  assert.match(recordTextA || '', shortAddrRe, `Expected default address in status line, got: ${recordTextA}`);

  // The lock setting is under the account. The local password and passkey belong to a wallet without one.
  await pageA.getByTestId('auto-lock-timeout-toggle').waitFor();
  assert.equal(await pageA.getByTestId('local-pw-submit').count(), 0);
  assert.equal(await pageA.getByTestId('local-passkey-enroll').count(), 0);
  await securityShot(pageA, 'signed-in');

  // Must ALREADY be signed in without re-entering the Lotus account password!
  const nameInputA = pageA.getByTestId('lotus-wallet-name-input');
  await nameInputA.waitFor({ timeout: 15000 });
  assert.equal(await nameInputA.inputValue(), 'Default', 'Name input should pre-fill "Default" for unnamed legacy wallet');

  await nameInputA.fill('Main Wallet');
  await pageA.getByTestId('lotus-wallet-backup').click();
  await pageA.getByTestId('lotus-wallet-status').filter({ hasText: 'Encrypted backup verified (revision 2)' }).waitFor({ timeout: 15000 });
  // Must stay signed in after backup AND show updated name in the list!
  await pageA.getByTestId('lotus-cloud-wallets').filter({ hasText: 'Main Wallet' }).waitFor({ timeout: 15000 });
  assert.equal(await pageA.getByTestId('lotus-wallet-backup').isVisible(), true, 'Must stay signed in after backup');
  console.log('  ✓ Session A renamed wallet to "Main Wallet", backed up rev 2, and stayed signed in');

  console.log('QA Step 3: Session A creates a second named wallet "Mining Rig" under the same Lotus account');
  await pageA.getByText('Create a new named wallet', { exact: true }).click();
  await pageA.getByTestId('lotus-new-wallet-name').fill('Mining Rig');
  await pageA.getByLabel('Archive my current local wallet and open the new named wallet in this browser.').check();
  await pageA.getByTestId('lotus-wallet-create-named').click();
  // LiveWallet remounts cleanly with a brand-new address
  await walletOpened(pageA, 'Mining Rig');
  const miningWalletAddr = await readReceiveAddress(pageA);
  const miningKeyAddr = await readKeyAddress(pageA);
  assert.notEqual(miningWalletAddr, defaultWalletAddr, 'New named wallet must have a distinct address');
  await openAccountAndSecurity(pageA);
  const miningRecordText = await pageA.getByTestId('lotus-wallet-record').textContent();
  assert.match(miningRecordText || '', /Wallet “Mining Rig”/, `Expected Wallet “Mining Rig”, got: ${miningRecordText}`);
  console.log('  ✓ Session A created "Mining Rig" with distinct addr:', miningWalletAddr.slice(0, 18) + '…');

  // === SESSION B: Separate clean browser context restores "Main Wallet" then switches live to "Mining Rig" ===
  console.log('QA Step 4: Session B (clean browser) signs in, sees both named wallets, restores "Main Wallet"');
  const ctxB = await openContext();
  const pageB = await ctxB.newPage();
  lastPage = pageB;
  const errorsB = [];
  pageB.on('pageerror', (e) => errorsB.push(String(e)));

  await pageB.goto(`${origin}/live.html`, { waitUntil: 'domcontentloaded' });
  const restoreTabB = pageB.getByText('Sign in / Restore', { exact: true });
  await restoreTabB.waitFor({ timeout: 15000 });
  await restoreTabB.click();
  await signInAccountForm(pageB);

  const restoreSelectB = pageB.getByLabel('Encrypted wallet to restore');
  await restoreSelectB.waitFor({ timeout: 15000 });
  await restoreSelectB.click();
  await pageB.getByRole('option', { name: /Main Wallet .* revision 2/ }).waitFor({ timeout: 10000 });
  await pageB.getByRole('option', { name: /Mining Rig .* revision 1/ }).waitFor({ timeout: 10000 });
  await pageB.getByRole('option', { name: /Main Wallet .* revision 2/ }).click();
  await pageB.getByTestId('lotus-wallet-restore').click();
  await walletOpened(pageB, 'Main Wallet');
  const sessionBMainAddr = await readReceiveAddress(pageB);
  assert.equal(sessionBMainAddr, defaultWalletAddr, 'Session B restored Main Wallet address must match Session A');
  console.log('  ✓ Session B saw both named wallets and restored "Main Wallet" with matching address');

  console.log('QA Step 5: Session B uses 1-click sidebar Wallets menu (NO re-login!) to switch from "Main Wallet" to "Mining Rig"');
  const railWalletsBtn = pageB.getByTestId('rail-wallets-btn');
  await railWalletsBtn.waitFor({ timeout: 15000 });
  await railWalletsBtn.click();
  const railMenu = pageB.getByTestId('rail-wallets-menu');
  await railMenu.waitFor({ timeout: 10000 });
  await railMenu.getByTestId('rail-wallet-option').filter({ hasText: 'Mining Rig' }).waitFor({ timeout: 15000 });
  await railMenu.getByTestId('rail-wallet-option').filter({ hasText: 'Mining Rig' }).click();
  await walletOpened(pageB, 'Mining Rig');
  const sessionBMiningAddr = await readReceiveAddress(pageB);
  assert.equal(sessionBMiningAddr, miningWalletAddr, 'Session B 1-click sidebar switched Mining Rig address must match Session A');
  await openAccountAndSecurity(pageB);
  await pageB.getByTestId('lotus-signed-in-email').filter({ hasText: EMAIL }).waitFor({ timeout: 10000 });
  const switchedRecordText = await pageB.getByTestId('lotus-wallet-record').textContent();
  assert.match(switchedRecordText || '', /Wallet “Mining Rig”/, `Expected Wallet “Mining Rig” after switch, got: ${switchedRecordText}`);
  console.log('  ✓ Session B switched live via 1-click sidebar Wallets menu with matching address, name, and signed-in email');

  console.log('QA Step 6: Session B reloads browser and unlocks directly back into "Mining Rig"');
  await pageB.reload({ waitUntil: 'domcontentloaded' });
  await signInAccountForm(pageB);
  await walletOpened(pageB, 'Mining Rig');
  const reloadedAddr = await readReceiveAddress(pageB);
  assert.equal(reloadedAddr, miningWalletAddr, 'Reloaded Session B must unlock into switched Mining Rig wallet');
  console.log('  ✓ Session B persisted "Mining Rig" cleanly across full page reload');

  console.log('QA Step 7: Session B opens dedicated Wallets page, enables Merged wallet view, and sets "Main Wallet" as default receive');
  await pageB.getByTestId('rail-wallets-btn').click();
  await pageB.getByTestId('rail-wallets-page-btn').click();
  await pageB.getByTestId('wallets-manager').waitFor({ timeout: 15000 });
  await pageB.getByTestId('wallets-manager-row').filter({ hasText: 'Main Wallet' }).waitFor({ timeout: 15000 });
  await pageB.getByTestId('wallets-manager-row').filter({ hasText: 'Mining Rig' }).waitFor({ timeout: 15000 });
  await pageB.getByTestId('merged-wallet-toggle').click();
  const mainRow = pageB.getByTestId('wallets-manager-row').filter({ hasText: 'Main Wallet' });
  await mainRow.getByTestId('wallet-set-default-receive').click();
  await mainRow.getByTestId('wallet-default-receive-badge').waitFor({ timeout: 10000 });
  await pageB.getByRole('button', { name: 'History', exact: true }).click();
  await pageB.getByTestId('merged-view-badge').waitFor({ timeout: 15000 });
  const receiveAddrAfterDefault = await readReceiveAddress(pageB, defaultWalletAddr);
  assert.equal(receiveAddrAfterDefault, defaultWalletAddr, 'Receive screen must display the chosen default receive wallet (Main Wallet)');
  console.log('  ✓ Session B enabled Merged wallet view and set "Main Wallet" as default receive wallet');

  console.log('QA Step 8: Mining Rig holds 35 + 35 and Main Wallet 40, so the merged view can send 100');
  const rootOf = address => lotusAddressRoot('testnet', address);
  const recipient = lotusPaymentCodec('testnet').keyhashDestination(new Uint8Array(32).fill(0x79)).address;
  ledger.fund(rootOf(miningKeyAddr), 35_000_000n);
  ledger.fund(rootOf(miningKeyAddr), 35_000_000n);
  ledger.fund(rootOf(mainKeyAddr), 40_000_000n);
  const reopen = async () => {
    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await signInAccountForm(pageB);
    await pageB.getByRole('button', { name: 'Receive', exact: true }).waitFor({ timeout: 30000 });
    await pageB.getByRole('button', { name: 'History', exact: true }).click();
  };
  await reopen();
  await balanceShown(pageB, '110 XPI');
  await composePayment(pageB, recipient, '100');
  await pageB.locator('.send-composer-spendable-pill').filter({ hasText: '109 XPI' }).waitFor({ timeout: 15000 });
  const sendButton = pageB.locator('button[type=submit][data-testid="send-primary-btn"]');
  assert.equal(await sendButton.isEnabled(), true);
  await pageB.locator('#live-amount').fill('110');
  assert.equal(await sendButton.isDisabled(), true, 'the fee is not spendable');
  console.log('  ✓ 100 of 110 can be sent, 110 cannot');

  console.log('QA Step 9: Two payments one after the other, before the first confirms');
  /** Clicks Pay while a refresh of the balance is held back, and only then lets the refresh finish. */
  const payDuringRefresh = async (pay) => {
    const before = ledger.payments.length;
    const refresh = pageB.getByRole('button', { name: 'Refresh balance', exact: true });
    await pay.click({ trial: true }); // Waits until Pay is ready, without clicking.
    // The wallet also refreshes by itself. If a silent refresh is under way, the click does nothing: let it end and try again.
    for (let i = 0; i < 20 && (!held || await pay.isEnabled()); i += 1) {
      held?.release.resolve();
      await pageB.waitForTimeout(250);
      held = { release: Promise.withResolvers() };
      await refresh.evaluate(element => element.click());
    }
    // A click that lands now must not vanish: the button is off, and a waiting click goes through once.
    assert.equal(await pay.isDisabled(), true, 'Pay shows that it is not ready');
    const { x, y, width, height } = await pay.boundingBox();
    await pageB.mouse.click(x + width / 2, y + height / 2);
    const clicked = pay.click();
    assert.equal(await pageB.getByRole('button', { name: 'Pay again', exact: true }).count(), 0);
    assert.equal(ledger.payments.length, before);
    held.release.resolve();
    held = undefined;
    await clicked;
  };
  const payNow = async (amount, click = pay => pay.click()) => {
    const before = ledger.payments.length;
    await composePayment(pageB, recipient, amount);
    await sendButton.click();
    await click(pageB.getByRole('button', { name: /^Pay / }).last());
    await pageB.locator('.receipt-status, [role="status"]').first().waitFor({ timeout: 30000 });
    for (let i = 0; i < 60 && ledger.payments.length === before; i += 1) await pageB.waitForTimeout(250);
    assert.equal(ledger.payments.length, before + 1);
    await pageB.getByRole('button', { name: 'Pay again', exact: true }).waitFor({ timeout: 30000 });
    return ledger.payments.at(-1);
  };
  const first = await payNow('60');
  assert.deepEqual([first.sent, first.inputs.length], [60_000_000n, 2]);
  const receipt = await pageB.locator('main').first().innerText();
  assert.match(receipt, /60(?:\.0+)? XPI/);
  assert.ok(receipt.includes(String(Number(first.fee) / 1e6)), `the receipt shows the fee of ${first.fee}`);
  const deposits = ['Received|Confirmed|+35 XPI', 'Received|Confirmed|+35 XPI', 'Received|Confirmed|+40 XPI'];
  await untilRows(pageB, ['Sent|Unconfirmed|\u221260 XPI', ...deposits]);
  const second = await payNow('45', payDuringRefresh);
  assert.equal(second.sent, 45_000_000n);
  await untilRows(pageB, ['Sent|Unconfirmed|\u221245 XPI', 'Sent|Unconfirmed|\u221260 XPI', ...deposits]);
  assert.equal(ledger.payments.length, 2, 'the click during the refresh paid once');
  if (process.env.OUT) await pageB.screenshot({ path: join(process.env.OUT, `${browser.browserType().name()}-history.png`) });
  ledger.mine();
  await reopen();
  await balanceShown(pageB, '4 XPI');
  await untilRows(pageB, ['Sent|Confirmed|\u221245 XPI', 'Sent|Confirmed|\u221260 XPI', ...deposits]);
  console.log('  ✓ Both show as sent, waiting and confirmed, and no payment reads as income');

  console.log('QA Step 10: With the merged view off, one click sweeps Mining Rig into Main Wallet');
  await openWallets(pageB);
  await pageB.getByTestId('merged-wallet-toggle').click();
  for (let i = 0; i < 12; i += 1) ledger.fund(rootOf(miningKeyAddr), 1_000_000n);
  ledger.fund(rootOf(miningKeyAddr), 260_000_000n, { maturing: true });
  await reopen();
  await balanceShown(pageB, '12 XPI');
  await openWallets(pageB);
  await pageB.getByTestId('wallet-consolidate-btn').click();
  await pageB.locator('.wallets-status').filter({ hasText: /^Swept 11\.\d+ XPI to Main Wallet\.$/ }).waitFor({ timeout: 30000 });
  const sweep = ledger.payments.at(-1);
  assert.equal(sweep.inputs.length, 12, 'the maturing coin stays');
  assert.equal(sweep.sent + sweep.fee, 12_000_000n);
  await pageB.getByTestId('merged-wallet-toggle').click();
  await pageB.getByTestId('wallets-manager-row').filter({ hasText: 'Mining Rig' }).filter({ hasText: '260 XPI maturing' }).waitFor({ timeout: 15000 });
  await pageB.getByRole('button', { name: 'History', exact: true }).click();
  await pageB.getByText('Moved between your wallets').waitFor({ timeout: 30000 });
  if (process.env.OUT) await pageB.screenshot({ path: join(process.env.OUT, `${browser.browserType().name()}-sweep.png`) });
  console.log('  ✓ Everything but the fee and the maturing coin moved');

  console.log('QA Step 11: Switching the open wallet in the merged view keeps the combined balance');
  const combined = await pageB.locator('#live-balance').innerText();
  await pageB.getByTestId('rail-wallets-btn').click();
  await pageB.getByTestId('rail-wallet-option').filter({ hasText: 'Main Wallet' }).click();
  await walletOpened(pageB, 'Main Wallet');
  await pageB.getByRole('button', { name: 'History', exact: true }).click();
  await balanceShown(pageB, combined);
  await pageB.getByTestId('merged-view-badge').waitFor({ timeout: 15000 });
  console.log('  ✓ Same combined balance from the other wallet');

  assert.deepEqual(errorsA, [], `Uncaught page errors in Session A: ${errorsA.join('; ')}`);
  assert.deepEqual(errorsB, [], `Uncaught page errors in Session B: ${errorsB.join('; ')}`);

  await ctxA.close();
  await ctxB.close();
  console.log('PASS: Cross-session named multi-wallet browser QA succeeded with 0 uncaught errors!');
} catch (err) {
  console.error('QA FAILED:', err);
  if (lastPage) {
    try {
      console.error('--- PAGE BODY TEXT ---\n' + (await lastPage.locator('body').innerText()));
    } catch { /* ignore */ }
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  await viteServer.close();
  await new Promise((resolve) => httpServer.close(resolve));
  for (const srv of reads.servers) {
    await new Promise((resolve) => srv.close(resolve));
  }
  await rm(workDir, { recursive: true, force: true });
}
