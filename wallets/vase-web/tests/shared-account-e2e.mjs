import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { browserDevice, fixtureIdentity, localOrigin, observeWalletTraffic, outboxLink, waitFor } from './shared-account-e2e-support.mjs';

const citizens = localOrigin('LOTUS_E2E_CITIZENS_ORIGIN', process.env.LOTUS_E2E_CITIZENS_ORIGIN);
const wallet = localOrigin('LOTUS_E2E_WALLET_ORIGIN', process.env.LOTUS_E2E_WALLET_ORIGIN);
const backups = localOrigin('LOTUS_E2E_BACKUP_ORIGIN', process.env.LOTUS_E2E_BACKUP_ORIGIN);
assert.equal(new Set([citizens, wallet, backups]).size, 3, 'Real distinct fixture services are required.');
const outbox = process.env.LOTUS_E2E_OUTBOX;
assert.ok(outbox?.startsWith('/'), 'Supply the disposable private mail outbox.');
const origins = [citizens, wallet, backups];
const fixture = fixtureIdentity(), other = fixtureIdentity();
const browser = await chromium.launch({ executablePath: process.env.VASE_CHROMIUM_PATH || undefined,
  args: ['--disable-background-networking'] });
const devices = [];
let activePage;
const recent = [];
function step(name, page) {
  if (page) activePage = page;
  console.log('Browser fixture step: ' + name);
}
function rememberResponse(response) {
  const pathname = new URL(response.url()).pathname;
  // Only known route classes and HTTP status; no headers, payload, query,
  // wallet ID or credential ID from the response may appear in diagnostics.
  const fixed = [
    '/', '/live.html', '/node-profile', '/api/member', '/api/auth/account', '/api/auth/sign-in/email',
    '/api/auth/opaque/login/start', '/api/auth/opaque/login/finish',
    '/api/auth/opaque/register/start', '/api/auth/opaque/register/finish',
    '/api/auth/vase-assertion', '/api/auth/passkey/register/begin', '/api/auth/passkey/register/finish',
    '/api/auth/passkey/login/begin', '/api/auth/passkey/login/finish',
    '/api/auth/passkey/list', '/api/auth/passkey/remove', '/api/v1/backup-profiles', '/api/v1/backups',
    '/api/auth/email-change/start', '/api/auth/email-change/finish', '/api/auth/sign-out',
    '/api/auth/request-password-reset', '/api/auth/opaque/register/activate',
  ];
  const route = fixed.includes(pathname) ? pathname : pathname.startsWith('/api/v1/backups/') ? '/api/v1/backups/<fixture>' : null;
  if (route) {
    recent.push(response.request().method() + ' ' + route + '=' + response.status());
    if (recent.length > 12) recent.shift();
  }
}
const exactButton = (page, name) => page.getByRole('button', { name, exact: true });
async function device(options) {
  const result = await browserDevice(browser, origins, options);
  result.page.on('response', rememberResponse); devices.push(result); return result;
}
async function memberStatus(context, expected) {
  const response = await context.request.get(citizens + '/api/member', { maxRedirects: 0 });
  assert.equal(response.status(), expected, 'Unexpected member response.');
  return expected === 200 ? response.json() : null;
}
async function memberEmail(context, email) {
  await waitFor(async () => (await memberStatus(context, 200)).email === email,
    'Expected account identity unavailable.');
}
async function postAuth(context, path, data, expected = 200) {
  const response = await context.request.post(citizens + '/api/auth/' + path, {
    headers: { origin: citizens }, data, maxRedirects: 0,
  });
  assert.equal(response.status(), expected, 'Unexpected account operation response.');
  return response;
}
async function assertion(context, scopes = ['wallet-backup:read']) {
  const response = await postAuth(context, 'vase-assertion', { scopes });
  const body = await response.json();
  assert.ok(typeof body.token === 'string' && body.token.length >= 32 && body.accountId && body.credentialEpoch > 0);
  return body;
}
async function backupGet(context, path, authorization, status) {
  const response = await context.request.get(backups + path, {
    headers: authorization ? { authorization: 'Bearer ' + authorization } : {}, maxRedirects: 0,
  });
  assert.equal(response.status(), status, 'Unexpected backup response.');
  return status === 200 ? response.json() : null;
}
async function legacyVerifiedAccount(context, page, identity) {
  // Test the actual pre-migration signup and email verification path, not
  // manually injected credentials or seeded session tokens.
  await postAuth(context, 'sign-up/email', {
    name: 'Lotus member', email: identity.email, password: identity.password,
    callbackURL: '/review/account/?verified=1',
  });
  const link = new URL(await outboxLink(outbox, identity.email, ['verification']));
  assert.equal(link.origin, citizens);
  assert.equal(link.pathname, '/api/auth/verify-email');
  await page.goto(link.href);
  await memberStatus(context, 401);
}
async function enrollNewAccount(device, identity) {
  const { page, context } = device;
  await page.goto(citizens + '/citizens/');
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Create an account', exact: true }) });
  await form.getByLabel('Email address').fill(identity.email);
  await exactButton(form, 'Email me a link').click();
  const link = new URL(await outboxLink(outbox, identity.email, ['enrollment']));
  assert.equal(link.origin, citizens);
  await page.goto(link.href);
  await page.getByLabel('New password', { exact: true }).fill(identity.password);
  await exactButton(page, 'Create account only').click();
  await page.getByText(identity.email, { exact: true }).waitFor();
  await memberEmail(context, identity.email);
}
async function loginCitizens(page, identity, { legacy = false } = {}) {
  step(legacy ? 'explicit legacy account upgrade' : 'OPAQUE signin on Citizens', page);
  await page.goto(citizens + '/citizens/');
  if (legacy) await exactButton(page, 'Sign in with an older password').click();
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Sign in', exact: true }) });
  await form.getByLabel('Email address').fill(identity.email);
  await form.getByLabel('Password', { exact: true }).fill(identity.password);
  const button = exactButton(form, legacy ? 'Sign in and upgrade account' : 'Sign in');
  // Legacy migration label is separate from normal sign-in and requires
  // explicit consent. Do not send a legacy password during an OPAQUE login.
  await button.click();
  await page.getByText(identity.email, { exact: true }).waitFor();
}
async function signOutCitizens(device) {
  const { page, context } = device;
  const action = exactButton(page, 'Sign out');
  if (!(await action.isVisible())) {
    // Public mobile account panels collapse the section rail. Exercise the
    // actual accessible drawer rather than force-clicking a hidden control.
    await exactButton(page, 'Sections').click();
  }
  await action.click();
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  await memberStatus(context, 401);
}
async function openWallet(page) {
  step('open qualified Vase account UI', page);
  await page.goto(wallet + '/');
  await page.getByRole('heading', { name: 'Lotus account and wallet backups' }).waitFor();
}
async function walletPassword(page, identity) {
  step('Vase OPAQUE signin', page);
  const open = page.getByTestId('lotus-account-open');
  if (await open.isVisible()) await open.click();
  await page.getByLabel('Lotus account email').fill(identity.email);
  await page.getByLabel('Lotus account password').fill(identity.password);
  await page.getByTestId('lotus-account-sign-in').click();
}
async function settings(page) {
  const heading = page.getByRole('heading', { name: 'Lotus account and wallet backups' });
  if (!(await heading.isVisible())) await exactButton(page, 'Settings').click();
  await heading.waitFor();
}
async function home(page) {
  const back = exactButton(page, 'Back to balance');
  if (await back.isVisible()) await back.click();
}
async function address(page) {
  step('read wallet receiving address', page);
  await home(page);
  await exactButton(page, 'Receive').click();
  await exactButton(page, 'Show full address').click();
  const value = await page.getByLabel('Full receiving address').inputValue();
  assert.match(value, /^txpi1[a-z0-9]+$/, 'Testnet receiving address required.');
  await home(page);
  return value;
}
async function recoveryCode(page) {
  step('read and hide Codex32 recovery control', page);
  await settings(page);
  await page.getByText('Recovery code', { exact: true }).click();
  await exactButton(page, 'Show recovery code').click();
  const code = await page.getByLabel('Vase recovery code').inputValue();
  assert.ok(code.length > 20, 'Codex32 recovery code was unavailable.');
  await exactButton(page, 'Hide recovery code').click();
  await page.getByLabel('Required shares').fill('2');
  await page.getByLabel('Total shares').fill('3');
  await exactButton(page, 'Generate private recovery shares').click();
  const shares = [];
  for (const index of [1, 2, 3]) shares.push(await page.getByLabel('Recovery share ' + index, { exact: true }).inputValue());
  assert.ok(shares.every(share => share.length > 20));
  await exactButton(page, 'Hide recovery shares').click();
  await home(page);
  return { code, shares };
}
async function optInBackup(page, identity) {
  await settings(page);
  await walletPassword(page, identity);
  const button = page.getByTestId('lotus-wallet-backup');
  await button.waitFor();
  assert.equal(await button.isEnabled(), false, 'Backup must require explicit opt-in.');
  await page.getByLabel('I choose to upload this encrypted backup to my Lotus account.').check();
  await button.click();
  await page.getByTestId('lotus-wallet-status').filter({ hasText: 'Encrypted backup verified' }).waitFor();
}
async function addPasskey(page, identity, label) {
  // The previous mutation consumes fresh credential material; sign in again.
  await home(page); await settings(page); await walletPassword(page, identity);
  await page.getByLabel('Passkey label (optional)').fill(label);
  const enrolled = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/passkey/register/finish');
  await page.getByTestId('lotus-wallet-passkey-enroll').click();
  assert.equal((await enrolled).ok(), true, 'Passkey registration did not complete.');
  await page.getByLabel('Lotus account password').waitFor();
}
async function lock(page) {
  await home(page); await settings(page); await exactButton(page, 'Lock wallet').click();
  await page.getByRole('heading', { name: 'Lotus account and wallet backups' }).waitFor();
}
async function openAccountWalletReady(page, testid) {
  const action = page.getByTestId(testid);
  await action.waitFor();
  // Initial setup's network qualification was completed before the action
  // became visible. This next independent node-profile response proves the
  // newly mounted wallet initiated its own actual wallet open/sync.
  const [opened] = await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === '/node-profile' && res.ok()),
    action.click(),
  ]);
  assert.ok(opened.ok(), 'Wallet did not initiate its independent qualified network open.');
  await exactButton(page, 'Receive').waitFor();
}
async function passkeyUnlock(page) {
  const open = page.getByTestId('lotus-account-open');
  if (await open.isVisible()) await open.click();
  await openAccountWalletReady(page, 'lotus-wallet-passkey-unlock');
}
let stage = 'legacy account migration';
try {
  // Device A starts with a real existing legacy account, then explicitly
  // upgrades. The old password endpoint should no longer authorize it.
  const a = await device();
  await legacyVerifiedAccount(a.context, a.page, fixture);
  await loginCitizens(a.page, fixture, { legacy: true });
  await memberEmail(a.context, fixture.email);
  const legacyCheck = await device();
  const legacySignIn = await legacyCheck.context.request.post(citizens + '/api/auth/sign-in/email', {
    headers: { origin: citizens }, data: { email: fixture.email, password: fixture.password }, maxRedirects: 0,
  });
  assert.equal(legacySignIn.ok(), false, 'Legacy password authority still active after migration.');
  await memberStatus(legacyCheck.context, 401);
  stage = 'create wallet and obtain recovery code';
  const secretsA = [fixture.password, fixture.newPassword];
  const trafficA = observeWalletTraffic(a.context, origins, secretsA);
  await openWallet(a.page);
  step('sign in with fresh account auto-creates wallet without upload', a.page);
  const [openedA] = await Promise.all([
    a.page.waitForResponse(res => new URL(res.url()).pathname === '/node-profile' && res.ok()),
    walletPassword(a.page, fixture),
  ]);
  const firstFixtureLoginAt = Date.now();
  assert.ok(openedA.ok(), 'Wallet did not initiate its independent qualified network open.');
  await exactButton(a.page, 'Receive').waitFor();
  const firstAddress = await address(a.page);
  const { code, shares } = await recoveryCode(a.page);
  secretsA.push(code, ...shares);

  // Before consent the actual account-owned backup API has no record.
  stage = 'opt in and enroll first passkey';
  const readA0 = await assertion(a.context, ['wallet-backup:read']);
  assert.equal((await backupGet(a.context, '/api/v1/backups', readA0.token, 200)).backups.length, 0);
  await optInBackup(a.page, fixture);
  await addPasskey(a.page, fixture, 'Fixture device A');
  await optInBackup(a.page, fixture);
  const readA = await assertion(a.context, ['wallet-backup:read']);
  const list = await backupGet(a.context, '/api/v1/backups', readA.token, 200);
  const active = list.backups.filter(row => !row.deleted);
  assert.equal(active.length, 1, 'Single opt-in wallet backup expected.');
  const { scope } = active[0];
  const path = '/api/v1/backups/' + encodeURIComponent(scope.ProfileID) + '/' + encodeURIComponent(scope.WalletID);
  assert.equal(scope.AccountID, readA.accountId);
  const record = await backupGet(a.context, path, readA.token, 200);
  assert.equal(record.envelope.Wraps.filter(w => w.Kind === 'opaque-export').length, 1);
  assert.equal(record.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf').length, 1);
  assert.ok(!JSON.stringify(record).includes(code), 'Recovery code present in server record.');
  await backupGet(a.context, path, null, 401);

  // Device B has a separate browser context/storage and authenticator. Sign in
  // with the shared account and restore without a legacy backup file or code.
  stage = 'restore second device and independently unlock both';
  const b = await device();
  const trafficB = observeWalletTraffic(b.context, origins, [fixture.password, fixture.newPassword, code]);
  await openWallet(b.page);
  await walletPassword(b.page, fixture);
async function selectUiWalletOption(page, label, walletId) {
  await page.getByLabel(label).click();
  await page.getByRole('option', { name: new RegExp(`Wallet ${walletId.slice(0, 8)}`) }).click();
}
  await selectUiWalletOption(b.page, 'Encrypted wallet to restore', scope.WalletID);
  await openAccountWalletReady(b.page, 'lotus-wallet-restore');
  assert.ok((await address(b.page)) === firstAddress, 'Device B did not restore the same wallet.');
  await addPasskey(b.page, fixture, 'Fixture device B');
  await optInBackup(b.page, fixture);
  await lock(b.page); await passkeyUnlock(b.page);
  assert.ok((await address(b.page)) === firstAddress, 'Device B passkey did not unlock the restored wallet.');
  await lock(a.page); await passkeyUnlock(a.page);
  assert.ok((await address(a.page)) === firstAddress, 'Device A passkey did not unlock its wallet.');
  stage = 'offline local passkey and explicit reconnect';
  await lock(a.page);
  let offlineAccountRequests = 0;
  const observeOffline = request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/api/auth/') || pathname.startsWith('/api/v1/backups')) offlineAccountRequests++;
  };
  a.page.on('request', observeOffline);
  await a.context.setOffline(true);
  try {
    await exactButton(a.page, 'Unlock locally with passkey 1').click();
    // Local seed is unlocked and the wallet UI opens without contacting the
    // authority; a balance/receiving address still needs the qualified node.
    await a.page.getByRole('heading', { name: 'Spendable balance', exact: true }).waitFor();
    await a.page.getByText('The wallet is disconnected.', { exact: true }).waitFor();
    assert.equal(await exactButton(a.page, 'Receive').isEnabled(), false);
    assert.equal(offlineAccountRequests, 0, 'Offline wallet unlock attempted account network access.');
  } finally { a.page.off('request', observeOffline); await a.context.setOffline(false); }
  // The existing disconnected-wallet UX explicitly refreshes upon reconnect.
  const [reconnected] = await Promise.all([
    a.page.waitForResponse(res => new URL(res.url()).pathname === '/node-profile' && res.ok()),
    exactButton(a.page, 'Refresh balance').click(),
  ]);
  assert.ok(reconnected.ok());
  assert.ok((await address(a.page)) === firstAddress, 'Offline passkey unlock did not preserve wallet identity.');

  // An independent account gets its own empty listing. No backup is shared
  // merely by knowing a wallet ID; this uses only normal fixture accounts.
  stage = 'separate account isolation';
  const stranger = await device({ prf: false });
  const strangerTraffic = observeWalletTraffic(stranger.context, origins, [other.password, other.newPassword]);
  await enrollNewAccount(stranger, other);
  const readOther = await assertion(stranger.context, ['wallet-backup:read']);
  assert.equal((await backupGet(stranger.context, '/api/v1/backups', readOther.token, 200)).backups.length, 0);
  await backupGet(stranger.context, path, readOther.token, 404);

  // An account-only passkey remains usable without claiming PRF wallet unlock.
  stage = 'non-PRF passkey account sign-in and revocation';
  await stranger.page.goto(citizens + '/citizens/#account-security');
  const passkeysSection = stranger.page.locator('section[aria-labelledby="security-passkeys"]');
  await passkeysSection.getByLabel('Passkey label').fill('Account-only fixture passkey');
  await passkeysSection.getByLabel('Current password').fill(other.password);
  await exactButton(passkeysSection, 'Add passkey').click();
  await passkeysSection.getByText('Account-only fixture passkey', { exact: true }).waitFor();
  await signOutCitizens(stranger);
  step('Citizens account-only passkey sign-in', stranger.page);
  await exactButton(stranger.page, 'Sign in with a passkey').click();
  // The security hash survives sign-out. The overview identity is hidden
  // and the security card repeats the same email; scope to the active card.
  await stranger.page.locator('section[aria-labelledby="security-email"]').getByText(other.email, { exact: true }).waitFor();
  await memberEmail(stranger.context, other.email);
  await openWallet(stranger.page);
  await stranger.page.getByTestId('lotus-account-open').click();
  step('Vase account-only passkey sign-in', stranger.page);
  await exactButton(stranger.page, 'Sign in with passkey').click();
  await stranger.page.getByTestId('lotus-wallet-status').filter({ hasText: 'this passkey does not provide a wallet unlock key' }).waitFor();
  assert.equal(await stranger.page.getByTestId('lotus-wallet-create').count(), 0, 'Account-only sign-in must not claim wallet creation or unlock.');

  await stranger.page.goto(citizens + '/citizens/#account-security');
  step('Revoke account-only passkey', stranger.page);
  await exactButton(passkeysSection, 'Remove passkey').click();
  await passkeysSection.getByLabel('Current password').fill(other.password);
  await exactButton(passkeysSection, 'Confirm removal').click();
  await stranger.page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  await memberStatus(stranger.context, 401);
  await loginCitizens(stranger.page, other);
  await stranger.page.goto(citizens + '/citizens/#account-security');
  await passkeysSection.getByRole('heading', { name: 'Passkeys' }).waitFor();
  await passkeysSection.getByRole('button', { name: 'Add passkey', exact: true }).waitFor();
  assert.equal(await passkeysSection.getByText('Account-only fixture passkey', { exact: true }).count(), 0);
  // Verify removal from the actual authority after its asynchronously loaded list.
  const remainingPasskeys = await stranger.context.request.get(citizens + '/api/auth/passkey/list');
  assert.equal(remainingPasskeys.status(), 200);
  const passkeyList = await remainingPasskeys.json();
  assert.equal(passkeyList.credentials.length, 0, 'Revoked fixture account passkey remained registered.');


  // Codex32 remains an independent recovery path, with the real existing UI.
  stage = 'independent Codex32 recovery';
  const c = await device({ prf: false });
  const trafficC = observeWalletTraffic(c.context, origins, [code, ...shares, fixture.newPassword]);
  await openWallet(c.page);
  await exactButton(c.page, 'Use a recovery code').click();
  await c.page.getByLabel('Vase recovery code').fill(shares[0]);
  await c.page.getByLabel('Wallet password').fill(fixture.newPassword);
  await c.page.getByLabel('Confirm password').fill(fixture.newPassword);
  await exactButton(c.page, 'Restore from code').click();
  await c.page.locator('[role="alert"]').filter({ hasText: /share|recover|code/i }).waitFor();
  assert.equal(await exactButton(c.page, 'Receive').count(), 0, 'Insufficient shares must not initialize a wallet.');
  await c.page.getByLabel('Vase recovery code').fill(shares.slice(0, 2).join('\n'));
  await c.page.getByLabel('Wallet password').fill(fixture.newPassword);
  await c.page.getByLabel('Confirm password').fill(fixture.newPassword);
  await exactButton(c.page, 'Restore from code').click();
  assert.ok((await address(c.page)) === firstAddress, 'Independent Codex32 recovery changed wallet identity.');

  // Reload on both devices, then exercise the ordinary same-revision write
  // conflict against two valid synthetic sessions. A failed conflict must
  // leave the latest envelope untouched.
  stage = 'restore after reload and revision conflict';
  await a.page.reload(); await passkeyUnlock(a.page);
  assert.ok((await address(a.page)) === firstAddress);
  await b.page.reload(); await passkeyUnlock(b.page);
  assert.ok((await address(b.page)) === firstAddress);
  const revisionDevice = await device();
  await loginCitizens(revisionDevice.page, fixture);
  const freshWrite = await assertion(revisionDevice.context, ['wallet-backup:read', 'wallet-backup:write']);
  const latest = await backupGet(revisionDevice.context, path, freshWrite.token, 200);
  assert.equal(latest.envelope.Wraps.filter(w => w.Kind === 'webauthn-prf').length, 2);
  const updateOptions = { headers: { authorization: 'Bearer ' + freshWrite.token }, maxRedirects: 0,
    data: { expectedRevision: latest.revision, envelope: latest.envelope, consent: true } };
  const updated = await revisionDevice.context.request.put(backups + path, updateOptions);
  assert.equal(updated.status(), 200, 'Valid fixture revision was rejected.');
  const accepted = await updated.json();
  assert.equal(accepted.revision, latest.revision + 1);
  // Exact network retries are deliberately idempotent. A different earlier
  // authenticated envelope, with only device A's wrapper, must conflict.
  const retry = await revisionDevice.context.request.put(backups + path, updateOptions);
  assert.equal(retry.status(), 200, 'Exact fixture retry should be idempotent.');
  assert.equal((await retry.json()).revision, accepted.revision);
  const stale = await revisionDevice.context.request.put(backups + path, {
    ...updateOptions, data: { ...updateOptions.data, envelope: record.envelope },
  });
  assert.equal(stale.status(), 409, 'Divergent stale fixture update must remain a conflict.');
  const still = await backupGet(revisionDevice.context, path, freshWrite.token, 200);
  assert.equal(still.revision, accepted.revision);
  assert.ok(JSON.stringify(still.envelope) === JSON.stringify(accepted.envelope));

  // Sign out revokes the bound assertion; a new login is required.
  stage = 'session revocation';
  await signOutCitizens(revisionDevice);
  await backupGet(revisionDevice.context, path, freshWrite.token, 401);

  // Production OPAQUE login rate limit is 10 requests/minute per subject.
  // Wait for the initial fixture subject window to roll over before exercising
  // password rotation and verified email change without loosening production limits.
  const rateWindowRemainingMs = firstFixtureLoginAt + 62_000 - Date.now();
  if (rateWindowRemainingMs > 0) {
    await new Promise(resolve => setTimeout(resolve, rateWindowRemainingMs));
  }

  // A previously unlocked device must explicitly accept the newer verified
  // revision, then use the wallet-aware password rotation path.
  stage = 'wallet-preserving password change';
  await settings(b.page); await walletPassword(b.page, fixture);
  await b.page.getByText('Refresh encrypted backup from server', { exact: true }).click();
  await b.page.getByLabel('Replace this local envelope with the newer verified server copy.').check();
  await exactButton(b.page, 'Retrieve latest verified copy').click();
  await b.page.getByLabel('Lotus account password').waitFor();
  await walletPassword(b.page, fixture);
  await b.page.getByText('Change Lotus account password safely', { exact: true }).click();
  await b.page.getByLabel('New account password', { exact: true }).fill(fixture.newPassword);
  await b.page.getByLabel('Confirm new account password', { exact: true }).fill(fixture.newPassword);
  await b.page.getByLabel('I have saved my private recovery code and want to change my account password.').check();
  await b.page.getByTestId('lotus-wallet-password-change').click();
  await b.page.getByTestId('lotus-wallet-status').filter({ hasText: 'Account password changed' }).waitFor();

  stage = 'verified email change';
  const changed = { ...fixture, password: fixture.newPassword };
  const emailDevice = await device();
  await loginCitizens(emailDevice.page, changed);
  await emailDevice.page.goto(citizens + '/citizens/#account-security');
  await emailDevice.page.getByRole('heading', { name: 'Security and devices' }).waitFor();
  const emailSection = emailDevice.page.locator('section[aria-labelledby="security-email"]');
  const updatedEmail = fixtureIdentity().email;
  await emailSection.getByLabel('New email address').fill(updatedEmail);
  await emailSection.getByLabel('Current password').fill(changed.password);
  await exactButton(emailSection, 'Request email change').click();
  const emailLink = new URL(await outboxLink(outbox, updatedEmail, ['email-change']));
  assert.equal(emailLink.origin, citizens);
  assert.equal(emailLink.pathname, '/citizens/');
  await emailDevice.page.goto(emailLink.href);
  await emailSection.getByLabel('Current password').fill(changed.password);
  await exactButton(emailSection, 'Confirm email change').click();
  changed.email = updatedEmail;
  // Successful confirmation issues a fresh cookie with the updated subject;
  // verify that actual state first, then explicitly sign out for a new login.
  await emailSection.getByText(updatedEmail, { exact: true }).waitFor();
  await memberEmail(emailDevice.context, updatedEmail);
  await signOutCitizens(emailDevice);
  await loginCitizens(emailDevice.page, changed);
  const stableSubject = await assertion(emailDevice.context);
  assert.equal(stableSubject.accountId, scope.AccountID, 'Changing email must preserve shared immutable account identity.');

  stage = 'fresh device restore after password and email change';
  const changedDevice = await device({ prf: false });
  const trafficChanged = observeWalletTraffic(changedDevice.context, origins, [fixture.password, fixture.newPassword, code]);
  await openWallet(changedDevice.page); await walletPassword(changedDevice.page, changed);
  await selectUiWalletOption(changedDevice.page, 'Encrypted wallet to restore', scope.WalletID);
  await openAccountWalletReady(changedDevice.page, 'lotus-wallet-restore');
  assert.ok((await address(changedDevice.page)) === firstAddress, 'Password rotation changed recovered wallet identity.');

  // Account reset is intentionally not wallet recovery. An account reset
  // revokes the old authority but must leave ciphertext available for an
  // independent code-assisted rewrap, never silently initialize a new seed.
  stage = 'reset does not unlock wallet; independent recovery and rewrap';
  const resetDevice = await device({ prf: false });
  const resetPassword = fixtureIdentity().password;
  const resetTraffic = observeWalletTraffic(resetDevice.context, origins, [resetPassword, code]);
  await postAuth(resetDevice.context, 'request-password-reset', { email: changed.email });
  const resetLink = new URL(await outboxLink(outbox, changed.email, ['password-reset']));
  assert.equal(resetLink.origin, citizens);
  await resetDevice.page.goto(resetLink.href);
  await resetDevice.page.getByLabel('New password', { exact: true }).fill(resetPassword);
  await resetDevice.page.getByLabel('Confirm new password').fill(resetPassword);
  assert.equal(await exactButton(resetDevice.page, 'Save new password').isEnabled(), false);
  await resetDevice.page.getByRole('checkbox').check();
  await exactButton(resetDevice.page, 'Save new password').click();
  await resetDevice.page.getByRole('status').filter({ hasText: 'Password updated' }).waitFor();
  await backupGet(emailDevice.context, path, stableSubject.token, 401);
  const reset = { ...changed, password: resetPassword };
  await openWallet(resetDevice.page); await walletPassword(resetDevice.page, reset);
  await selectUiWalletOption(resetDevice.page, 'Encrypted wallet to restore', scope.WalletID);
  await resetDevice.page.getByTestId('lotus-wallet-restore').click();
  await resetDevice.page.locator('.account-wallet-panel [role="alert"]').waitFor();
  assert.equal(await exactButton(resetDevice.page, 'Receive').count(), 0, 'Reset credential must not unlock old ciphertext.');
  await exactButton(resetDevice.page, 'Recover with Codex32 code after account reset').click();
  await walletPassword(resetDevice.page, reset);
  await selectUiWalletOption(resetDevice.page, 'Wallet to recover', scope.WalletID);
  await resetDevice.page.getByLabel('Vase recovery code').fill(code);
  await resetDevice.page.getByText('Recover and reconcile the latest server backup', { exact: true }).click();
  await resetDevice.page.getByLabel('I choose to update this wallet’s existing encrypted server backup using my verified recovery code.').check();
  await openAccountWalletReady(resetDevice.page, 'lotus-wallet-recover-server');
  await resetDevice.page.getByTestId('lotus-wallet-recovery-notice').waitFor();
  assert.ok((await address(resetDevice.page)) === firstAddress, 'Codex32 recovery after account reset changed wallet identity.');

  stage = 'backup deletion';
  await settings(resetDevice.page); await walletPassword(resetDevice.page, reset);
  await resetDevice.page.getByText('Delete server backup', { exact: true }).click();
  const remove = resetDevice.page.getByTestId('lotus-wallet-delete');
  assert.equal(await remove.isEnabled(), false, 'Backup deletion needs confirmation.');
  await resetDevice.page.getByLabel('I understand and want to delete my encrypted server backup.').check();
  await remove.click();
  await resetDevice.page.getByTestId('lotus-wallet-status').filter({ hasText: 'Server backup deleted' }).waitFor();
  assert.ok((await address(resetDevice.page)) === firstAddress, 'Deleting the server backup changed the local wallet.');
  await loginCitizens(revisionDevice.page, reset);
  const afterDelete = await assertion(revisionDevice.context, ['wallet-backup:read']);
  await backupGet(revisionDevice.context, path, afterDelete.token, 410);

  for (const traffic of [trafficA, trafficB, trafficC, trafficChanged, resetTraffic, strangerTraffic]) {
    assert.equal(traffic.plaintextObserved, false, 'Wallet secret or OPAQUE password was transmitted.');
    assert.equal(traffic.broadcastAttempted, false, 'The fixture must not broadcast funds.');
  }
  assert.ok(trafficA.writes + trafficB.writes >= 3, 'Actual backup writes were not observed.');
  console.log('Shared account local fixture: migration, opt-in, independent device restore, two virtual PRF passkeys, account isolation, Codex32, revision conflict, session revocation, password/email rotation, reset recovery, and deletion verified.');
} catch {
  // Known static UI strings are safe and sufficient to distinguish an
  // origin/configuration mismatch from an unavailable authority response.
  const messages = [
    'Open Vase at its configured address.', 'This Vase origin is not configured for shared account authentication.',
    'Vase could not verify the network.', 'The node does not match this wallet’s network and checkpoint.',
    'Cannot reach or verify the wallet or its storage. Nothing has been replaced.',
    'Could not sign in. Check your Lotus account credentials.', 'The Lotus account service is unavailable.',
    'Sign in again to use account backups.', 'Authenticate again to authorize this backup action.',
    'This network is not qualified for account backups.', 'Invalid account backup list.',
    'Invalid account assertion scope.', 'The account service is temporarily rate limited. Wait before trying again.',
    'This passkey signed in but does not support wallet unlock. Use your Lotus account password or recovery code.',
    'This wallet requires an account-capable Vase release. Nothing has been replaced.',
  ];
  try {
    const alerts = await activePage?.locator('[role="alert"]').allTextContents() ?? [];
    const found = messages.filter(message => alerts.some(text => text.includes(message)));
    if (found.length) console.error('Known fixture UI state: ' + found.join('; '));
  } catch { /* Diagnostics are never a substitute for test failure. */ }
  if (recent.length) console.error('Recent route statuses: ' + recent.join('; '));
  console.error('Shared account local browser fixture failed: ' + stage + ' (synthetic secret-bearing details suppressed).');
  process.exitCode = 1;
} finally {
  await browser.close();
}
