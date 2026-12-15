/**
 * Deployed-stage/prod gate for one separately provisioned dedicated test
 * account. Never accept personal/user credentials; no setup or mutation
 * outside the account's own empty fixture backup and newly enrolled passkeys.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { chromium } from 'playwright';
import { browserDevice, observeWalletTraffic } from './shared-account-e2e-support.mjs';

const origin = process.env.LOTUS_ACCOUNT_SMOKE_ORIGIN;
const email = process.env.LOTUS_ACCOUNT_SMOKE_EMAIL;
const password = process.env.LOTUS_ACCOUNT_SMOKE_PASSWORD;
const local = /^https:\/\/localhost:[1-9][0-9]{3,4}$/.test(origin ?? '');
assert.ok(local || origin === 'https://wallet.lotus.net', 'Use exact stage loopback or production wallet origin.');
assert.ok(/^(?:lotus-wallet-smoke|vase-smoke|citizens-vase-smoke)(?:[.+_-][A-Za-z0-9-]+)*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email ?? ''),
  'Provide an independently provisioned dedicated smoke account, not a personal account.');
assert.ok(typeof password === 'string' && password.length >= 12, 'Provide dedicated fixture credential via a protected environment.');
assert.equal(process.env.LOTUS_ACCOUNT_SMOKE_CONFIRM, 'isolated-test-wallet', 'Explicit fixture-only confirmation required.');
assert.equal(process.env.LOTUS_ACCOUNT_SMOKE_NO_BROADCAST, '1', 'Broadcast must be denied.');

async function verifyStageTLS() {
  assert.ok(process.env.LOTUS_ACCOUNT_SMOKE_CA_FILE?.startsWith('/'), 'Stage needs the exact private TLS CA file.');
  const ca = await readFile(process.env.LOTUS_ACCOUNT_SMOKE_CA_FILE);
  // Verify actual stage readiness with its known trust root before launching
  // the browser. Only pin this verified leaf, never ignore TLS errors broadly.
  return new Promise((resolve, reject) => {
    const url = new URL(origin + '/readyz');
    const req = httpsRequest({ hostname: '127.0.0.1', servername: 'localhost', port: url.port, path: url.pathname,
      ca, headers: { host: url.host }, rejectUnauthorized: true, timeout: 8_000 }, response => {
      const peer = response.socket.getPeerCertificate();
      response.resume();
      if (!(response.statusCode >= 200 && response.statusCode < 300 && peer?.raw)) return reject(Error('Stage TLS readiness failed.'));
      const key = new X509Certificate(peer.raw).publicKey.export({ type: 'spki', format: 'der' });
      resolve(createHash('sha256').update(key).digest('base64'));
    });
    req.on('timeout', () => req.destroy(Error('Stage readiness timed out.')));
    req.on('error', () => reject(Error('Stage TLS trust/readiness failed.')));
    req.end();
  });
}
const label = 'smoke-' + randomUUID();
const stagePin = local ? await verifyStageTLS() : null;
const browser = await chromium.launch({
  executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
  args: ['--disable-background-networking', ...(stagePin ? [`--ignore-certificate-errors-spki-list=${stagePin}`] : [])],
});
const exact = (page, name) => page.getByRole('button', { name, exact: true });
const records = [];
const citizensOrigin = process.env.LOTUS_ACCOUNT_SMOKE_CITIZENS_ORIGIN;
if (citizensOrigin !== undefined) {
  assert.ok((!local && citizensOrigin === 'https://lotus.net') || (local && /^https:\/\/localhost:[1-9][0-9]{3,4}$/.test(citizensOrigin)),
    'Citizens smoke origin must match the same declared environment.');
}
const origins = [origin, ...(citizensOrigin ? [citizensOrigin] : [])];
async function newDevice() {
  const d = await browserDevice(browser, origins, { ignoreHTTPSErrors: false });
  const secrets = [password];
  const traffic = observeWalletTraffic(d.context, origins, secrets);
  const item = { ...d, traffic, secrets }; records.push(item); return item;
}
const opaqueLoginTimes = [];
async function paceOpaqueLogin() {
  // Production OPAQUE login rate limit is 10 requests/minute per subject.
  // Pace test logins deterministically without loosening production limits.
  const now = Date.now();
  while (opaqueLoginTimes.length > 0 && now - opaqueLoginTimes[0] >= 62_000) {
    opaqueLoginTimes.shift();
  }
  if (opaqueLoginTimes.length >= 10) {
    const waitMs = opaqueLoginTimes[0] + 62_000 - now;
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    opaqueLoginTimes.shift();
  }
  opaqueLoginTimes.push(Date.now());
}
async function signIn(page) {
  await paceOpaqueLogin();
  const open = page.getByTestId('lotus-account-open');
  if (await open.isVisible()) await open.click();
  await page.getByLabel('Lotus account email').fill(email);
  await page.getByLabel('Lotus account password').fill(password);
  const finished = page.waitForResponse(
    res => new URL(res.url()).pathname === '/api/auth/opaque/login/finish' && res.ok(),
  );
  await page.getByTestId('lotus-account-sign-in').click();
  await finished;
}
async function go(page) {
  await page.goto(origin + '/');
  await page.getByRole('heading', { name: 'Lotus account and wallet backups' }).waitFor();
}
async function home(page) {
  const backMore = exact(page, 'Back to More'); if (await backMore.isVisible()) await backMore.click();
  const back = exact(page, 'Back to balance'); if (await back.isVisible()) await back.click();
}
async function openMore(page) {
  await exact(page, 'More').click();
}
async function settings(page) {
  const panel = page.getByRole('heading', { name: 'Lotus account and wallet backups' });
  if (!(await panel.isVisible())) {
    await openMore(page);
    await page.getByRole('button', { name: /Account & Security/i }).click();
  }
  await panel.waitFor();
}
async function backupSettings(page) {
  const heading = page.getByRole('heading', { name: 'Back up this wallet' });
  if (!(await heading.isVisible())) {
    await openMore(page);
    await page.getByRole('button', { name: /Recovery & Backup/i }).click();
  }
  await heading.waitFor();
}
async function receive(page) {
  await home(page);
  await exact(page, 'Receive').click();
  const addressTab = page.getByRole('tab', { name: 'Address', exact: true });
  const showFullBtn = exact(page, 'Show full').or(exact(page, 'Show full address'));
  await addressTab.or(showFullBtn).first().waitFor();
  if (await addressTab.isVisible()) await addressTab.click();
  await showFullBtn.click();
  const address = await page.getByLabel('Full receiving address').inputValue();
  assert.match(address, /^txpi1[a-z0-9]+$/, 'Smoke wallet must be on testnet.');
  await home(page);
  return address;
}
async function backUp(page) {
  await settings(page); await signIn(page);
  const action = page.getByTestId('lotus-wallet-backup');
  await action.waitFor();
  assert.equal(await action.isEnabled(), false);
  await page.getByLabel('I choose to upload this encrypted backup to my Lotus account.').check();
  await action.click();
  await page.getByTestId('lotus-wallet-status').filter({ hasText: 'Encrypted backup verified' }).waitFor();
}
async function passkey(page, device) {
  await home(page); await settings(page); await signIn(page);
  await page.getByLabel('Passkey label (optional)').fill(label + device);
  const finished = page.waitForResponse(res => new URL(res.url()).pathname === '/api/auth/passkey/register/finish');
  await page.getByTestId('lotus-wallet-passkey-enroll').click();
  assert.equal((await finished).ok(), true, 'Fixture passkey registration failed.');
  await page.getByLabel('Lotus account password').waitFor();
}
async function lock(page) {
  await home(page); await openMore(page); await page.getByRole('button', { name: /Lock wallet/i }).click();
  await page.getByRole('heading', { name: 'Lotus account and wallet backups' }).waitFor();
}
async function openAccountWalletReady(page, testid) {
  const action = page.getByTestId(testid);
  await action.waitFor();
  const [opened] = await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === '/node-profile' && res.ok()),
    action.click(),
  ]);
  assert.ok(opened.ok(), 'Independent wallet network open missing.');
  await exact(page, 'Receive').waitFor();
}
async function unlock(page) {
  const open = page.getByTestId('lotus-account-open');
  if (await open.isVisible()) await open.click();
  await openAccountWalletReady(page, 'lotus-wallet-passkey-unlock');
}
async function accountRequest(page, path, body) {
  return page.evaluate(async ({ path, body }) => {
    const response = await fetch('/api/auth/' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: response.ok ? await response.json() : null };
  }, { path, body });
}
let stage = 'verify dedicated empty account';
try {
  const a = await newDevice();
  await go(a.page);
  // Signing in with a fresh Lotus account (no backup on this network yet)
  // automatically creates and opens the account wallet.
  const [opened] = await Promise.all([
    a.page.waitForResponse(res => new URL(res.url()).pathname === '/node-profile' && res.ok()),
    signIn(a.page),
  ]);
  assert.ok(opened.ok(), 'Independent wallet network open missing.');
  await exact(a.page, 'Receive').waitFor();
  const originalAccount = await accountRequest(a.page, 'account');
  assert.equal(originalAccount.status, 200);
  const accountId = originalAccount.data.accountId;
  assert.ok(accountId);
  const identity = await receive(a.page);
  await backupSettings(a.page);
  await a.page.getByText('Recovery code', { exact: true }).click();
  await exact(a.page, 'Show recovery code').click();
  const recovery = await a.page.getByLabel('Vase recovery code').inputValue();
  assert.ok(recovery.length > 20);
  a.secrets.push(recovery);
  await exact(a.page, 'Hide recovery code').click();
  const schemePill = a.page.getByTestId('scheme-cycle-pill');
  await schemePill.waitFor();
  assert.match(await schemePill.textContent(), /2 of 3/);
  await exact(a.page, 'Generate private recovery shares').click();
  const shares = [];
  for (const index of [1, 2, 3]) shares.push(await a.page.getByLabel('Recovery share ' + index, { exact: true }).inputValue());
  a.secrets.push(...shares);
  await exact(a.page, 'Hide recovery shares').click();
  await home(a.page);

  stage = 'opt in and enroll fixture passkey A';
  await backUp(a.page);
  await passkey(a.page, '-A');
  await backUp(a.page);

  stage = 'restore second context and enroll fixture passkey B';
  const b = await newDevice();
  await go(b.page); await signIn(b.page);
  const secondAccount = await accountRequest(b.page, 'account');
  assert.equal(secondAccount.status, 200);
  assert.equal(secondAccount.data.accountId, accountId, 'The two devices did not share an account.');
  const select = b.page.getByLabel('Encrypted wallet to restore');
  await select.waitFor();
  assert.equal(await select.locator('option').count(), 1, 'Smoke account must have created exactly one test backup.');
  await openAccountWalletReady(b.page, 'lotus-wallet-restore');
  assert.ok((await receive(b.page)) === identity, 'Restored wallet identity differs.');
  await passkey(b.page, '-B'); await backUp(b.page);

  stage = 'independent device passkey unlocks';
  await lock(a.page); await unlock(a.page);
  assert.ok((await receive(a.page)) === identity, 'Device A unlock changed identity.');
  await lock(b.page); await unlock(b.page);
  assert.ok((await receive(b.page)) === identity, 'Device B unlock changed identity.');

  stage = 'independent Recovery code wallet recovery';
  const c = await newDevice();
  const localPassword = randomUUID() + '!smoke';
  c.secrets.push(localPassword, recovery, ...shares);
  await go(c.page);
  await exact(c.page, 'Use a recovery code').click();
  await c.page.getByLabel('Vase recovery code').fill(shares.slice(0, 2).join('\n'));
  await c.page.getByLabel('Wallet password').fill(localPassword);
  await c.page.getByLabel('Confirm password').fill(localPassword);
  await exact(c.page, 'Restore from code').click();
  assert.ok((await receive(c.page)) === identity, 'Recovery code restore changed wallet identity.');

  if (citizensOrigin) {
    stage = 'Citizens shared account sign-in';
    const site = await newDevice();
    await site.page.goto(citizensOrigin + '/citizens/');
    const form = site.page.locator('form').filter({ has: site.page.getByRole('heading', { name: /^Sign in\b/ }) });
    await form.getByLabel('Email address').fill(email);
    await form.getByLabel('Password', { exact: true }).fill(password);
    await paceOpaqueLogin();
    await form.locator('button[type="submit"]').click();
    await site.page.locator('#overview').getByText(email, { exact: true }).waitFor();
    const account = await accountRequest(site.page, 'account');
    assert.equal(account.status, 200);
    assert.equal(account.data.accountId, accountId, 'Citizens and Vase must share immutable account identity.');
  }

  stage = 'cleanup only the created fixture backup and credentials';
  await settings(b.page); await signIn(b.page);
  await b.page.getByText('Delete server backup', { exact: true }).click();
  const remove = b.page.getByTestId('lotus-wallet-delete');
  assert.equal(await remove.isEnabled(), false);
  await b.page.getByLabel('I understand and want to delete my encrypted server backup.').check();
  await remove.click();
  await b.page.getByTestId('lotus-wallet-status').filter({ hasText: 'Server backup deleted' }).waitFor();

  for (const suffix of ['-A', '-B']) {
    await signIn(b.page);
    const listed = await accountRequest(b.page, 'passkey/list');
    assert.equal(listed.status, 200);
    const matches = listed.data.credentials.filter(item => item.label === label + suffix);
    assert.equal(matches.length, 1, 'Only newly enrolled fixture credentials may be removed.');
    assert.equal((await accountRequest(b.page, 'passkey/remove', { credentialId: matches[0].credentialId })).status, 200);
    // Removal invalidates prior authority/session; restart the panel.
    await b.page.reload();
    await signIn(b.page);
    const after = await accountRequest(b.page, 'passkey/list');
    assert.equal(after.status, 200);
    assert.ok(!after.data.credentials.some(item => item.label === label + suffix));
    await b.page.reload();
  }
  for (const { traffic, nonlocal } of records) {
    assert.equal(traffic.plaintextObserved, false, 'A fixture secret was transmitted.');
    assert.equal(traffic.broadcastAttempted, false, 'Broadcast forbidden during smoke.');
    assert.ok(!nonlocal.includes('blocked broadcast'), 'Broadcast request was blocked.');
  }
  console.log('Deployed smoke passed actual two-context OPAQUE restore and separate virtual PRF passkey unlocks, Codex32 recovery; fixture backup and credentials deleted.');
} catch {
  // Never auto-delete an uncertain or unexpected backup. Operator verifies this
  // dedicated fixture account, no unrelated account mutation is authorized.
  console.error('Deployed wallet smoke failed: ' + stage + '. Inspect dedicated fixture account; secret details suppressed.');
  process.exitCode = 1;
} finally {
  await browser.close();
}
