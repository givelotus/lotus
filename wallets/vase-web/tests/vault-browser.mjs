import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const engine = process.env.VASE_TEST_BROWSER || 'chromium';
const browserType = { chromium, firefox, webkit }[engine];
if (!browserType) throw new Error('Choose chromium, firefox or webkit.');
const browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.VASE_CHROMIUM_PATH } : {});
const origin = `http://127.0.0.1:${Number(process.env.VITE_VASE_LIVE_PORT ?? 4181)}`;
const pass = randomBytes(24).toString('hex');
const evidence = process.env.VASE_UX_EVIDENCE_DIR;
async function capture(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, name) });
}
async function open(context) {
  const page = await context.newPage();
  await page.goto(origin);
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function fillPassword(page, value = pass) { await page.getByLabel('Wallet password').fill(value); }
async function address(page) {
  let unexpectedReads = 0;
  const blockReads = route => {
    unexpectedReads++;
    return route.abort();
  };
  await page.route('**/chronik/**', blockReads);
  try {
    await button(page, 'Receive').click();
    const qr = page.getByRole('img', { name: 'QR code for the regtest receive address' });
    await qr.waitFor();
    await button(page, 'Show full address').click();
    assert.equal(unexpectedReads, 0);
    return page.getByRole('textbox', { name: 'Full receiving address' }).inputValue();
  } finally {
    await page.unroute('**/chronik/**', blockReads);
  }
}

try {
  // Route the wallet’s API request directly so service worker interception
  // cannot bypass the controlled failure below.
  const original = await browser.newContext({
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  const first = await open(original);
  const { checkpoint } = await (await fetch(origin + '/node-profile')).json();
  // A pre-vault installation must keep its original account when upgraded.
  await first.evaluate(hash => {
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('vase-regtest-disposable-seed:' + hash, key);
  }, checkpoint.hash);
  await first.reload();
  assert.equal(await first.locator('input[name="username"]').count(), 0);
  const passwordField = first.getByLabel('Wallet password');
  assert.equal(await passwordField.getAttribute('name'), 'password');
  assert.equal(await passwordField.getAttribute('type'), 'password');
  assert.equal(await passwordField.getAttribute('autocomplete'), 'new-password');
  await fillPassword(first);
  await first.getByLabel('Confirm password').fill(pass);
  await button(first, 'Protect wallet').click();
  await first.locator('#live-balance').waitFor();
  assert.ok(await first.evaluate(() => !Object.keys(localStorage).some(key => key.startsWith('vase-regtest-disposable-seed:'))));
  await first.getByRole('heading', { name: 'Recent payments' }).waitFor();
  const balanceCard = await first.locator('.overview-card').boundingBox();
  const paymentsCard = await first.locator('.recent-payments').boundingBox();
  assert.ok(balanceCard && paymentsCard && balanceCard.x + balanceCard.width <= paymentsCard.x);
  assert.ok(await first.getByRole('button', { name: 'Settings', exact: true }).isVisible());
  assert.equal(await button(first, 'Scan a QR code').count(), 0);
  await capture(first, engine + '-desktop-overview.png');
  const emptyHistory = first.getByText('No payments yet.', { exact: true });
  await emptyHistory.waitFor();
  let blockedReads = 0;
  const failRead = route => {
    blockedReads++;
    return route.abort();
  };
  await first.route('**/chronik/**', failRead);
  await button(first, 'Refresh balance').click();
  const staleEmptyHistory = first.getByText('Couldn’t refresh. The last check found no payments.', { exact: true });
  await staleEmptyHistory.waitFor();
  assert.ok(blockedReads > 0);
  assert.equal(await emptyHistory.count(), 0);
  await button(first, 'Payments').click();
  await staleEmptyHistory.waitFor();
  assert.equal(await emptyHistory.count(), 0);
  await first.unroute('**/chronik/**', failRead);
  await button(first, 'Refresh payments').click();
  await emptyHistory.waitFor();
  assert.equal(await staleEmptyHistory.count(), 0);
  await button(first, 'Back to balance').click();
  const firstAddress = await address(first);
  await button(first, 'Back to balance').click();
  await button(first, 'Settings').click();
  await first.getByRole('heading', { name: 'Restore a wallet' }).waitFor();
  await first.getByText(/before creating a wallet in that browser profile/).waitFor();
  await capture(first, engine + '-desktop-settings.png');
  assert.equal(await first.getByRole('textbox', { name: 'Vase recovery code' }).count(), 0);
  const recoveryOptions = first.getByText('Recovery code', { exact: true });
  const showCode = button(first, 'Show recovery code');
  const hideCode = button(first, 'Hide recovery code');
  const codeField = first.getByRole('textbox', { name: 'Vase recovery code' });
  const codeElement = first.locator('#wallet-recovery-code textarea');
  await recoveryOptions.click();
  await showCode.press('Enter');
  const code = await codeField.inputValue();
  assert.match(code, /^ms10vases/);
  assert.equal(await hideCode.evaluate(element => document.activeElement === element), true);
  await hideCode.press('Enter');
  await codeElement.waitFor({ state: 'detached' });
  assert.equal(await showCode.evaluate(element => document.activeElement === element), true);
  await showCode.press('Enter');
  await first.locator('#wallet-recovery-mode').selectOption('shares');
  await first.getByLabel('Shares needed (N)').selectOption('3');
  await first.getByLabel('Total shares (K)').selectOption('5');
  await button(first, 'Create recovery shares').click();
  const shareFields = first.locator('#wallet-recovery-code .recovery-share textarea');
  await shareFields.first().waitFor();
  assert.equal(await shareFields.count(), 5);
  const shareValues = await shareFields.evaluateAll(fields => fields.map(field => field.value));
  assert.ok(shareValues.every(share => share.startsWith('ms13vase')));
  assert.equal(new Set(shareValues).size, 5);
  await button(first, 'Hide recovery shares').click();
  await first.locator('#wallet-recovery-mode').selectOption('single');
  await recoveryOptions.press('Enter');
  await codeElement.waitFor({ state: 'detached' });
  await recoveryOptions.press('Enter');
  assert.equal(await codeElement.count(), 0);
  await showCode.press('Enter');
  await button(first, 'Back to balance').click();
  await button(first, 'Settings').click();
  assert.equal(await first.getByRole('textbox', { name: 'Vase recovery code' }).count(), 0);
  const download = first.waitForEvent('download');
  await button(first, 'Download encrypted backup').click();
  const data = await readFile(await (await download).path());
  const encrypted = JSON.parse(data);
  assert.ok(encrypted.data && encrypted.salt && encrypted.iv);
  assert.ok(!Object.hasOwn(encrypted, 'seed'));

  const otherTab = await open(original);
  await fillPassword(otherTab);
  assert.equal(await otherTab.locator('input[name="username"]').count(), 0);
  await button(otherTab, 'Unlock wallet').click();
  await otherTab.getByRole('alert').filter({ hasText: 'other tab' }).waitFor();
  await recoveryOptions.click();
  await showCode.press('Enter');
  await codeElement.waitFor();
  await button(first, 'Lock wallet').click();
  await codeElement.waitFor({ state: 'detached' });
  assert.equal(await first.getByLabel('Wallet password').getAttribute('autocomplete'), 'current-password');
  await fillPassword(first, 'incorrect wallet password');
  await button(first, 'Unlock wallet').click();
  await first.getByRole('alert').filter({ hasText: 'Incorrect password' }).waitFor();

  execFileSync(process.execPath, ['scripts/fund-live.mjs', firstAddress], { stdio: 'pipe' });
  await fillPassword(first);
  await button(first, 'Unlock wallet').click();
  await first.locator('#live-balance').waitFor();
  const funded = await first.locator('#live-balance').textContent();
  assert.notEqual(funded, '0.00 XPI');
  const nextAddress = await address(first);

  const fresh = await open(await browser.newContext());
  await button(fresh, 'Use a backup').click();
  await fresh.getByText(/wallet password used at the time of the backup/).waitFor();
  assert.equal(await fresh.getByText(/Choose a password to protect your disposable wallet/).count(), 0);
  assert.equal(await fresh.getByText(/choose a new password to protect the wallet on this device/).count(), 0);
  assert.equal(await fresh.getByLabel('Confirm password').count(), 0);
  await fresh.getByLabel('Backup file').setInputFiles({ name: 'vase.json', mimeType: 'application/json', buffer: data });
  await fillPassword(fresh, 'incorrect wallet password');
  await button(fresh, 'Restore wallet').click();
  await fresh.getByRole('alert').filter({ hasText: 'Could not open' }).waitFor();
  assert.equal(await fresh.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('vase-vault:'))), false);
  await fillPassword(fresh);
  await button(fresh, 'Restore wallet').click();
  await fresh.locator('#live-balance').waitFor();
  assert.equal(await fresh.locator('#live-balance').textContent(), funded);
  assert.equal(await address(fresh), nextAddress);
  const recovered = await open(await browser.newContext());
  await button(recovered, 'Use a recovery code').click();
  await recovered.getByText(/choose a new password to protect the wallet on this device/).waitFor();
  assert.equal(await recovered.getByText(/wallet password used at the time of the backup/).count(), 0);
  assert.equal(await recovered.getByLabel('Backup file').count(), 0);
  await recovered.getByRole('textbox', { name: 'Vase recovery code' }).fill(code);
  const newPassword = randomBytes(24).toString('hex');
  await fillPassword(recovered, newPassword);
  await recovered.getByLabel('Confirm password').fill(newPassword);
  await button(recovered, 'Restore from code').click();
  await recovered.locator('#live-balance').waitFor();
  assert.equal(await recovered.locator('#live-balance').textContent(), funded);
  assert.equal(await address(recovered), nextAddress);
  await fresh.clock.install();
  await fresh.getByRole('heading', { name: 'Receive', exact: true }).click();
  await fresh.clock.fastForward(5 * 60 * 1000 + 1);
  await fresh.getByRole('heading', { name: 'Unlock your wallet' }).waitFor();
  await fresh.reload();
  await fresh.getByRole('heading', { name: 'Unlock your wallet' }).waitFor();
  console.log('Existing key migration, exclusive unlock, wrong passwords, encrypted export and fresh-profile recovery of a funded wallet from both file and code passed. Desktop QR, stale empty history and recovery control focus passed.');
} finally { await browser.close(); }
