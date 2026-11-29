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
// WebKit's default desktop policy requires Option+Tab for full traversal.
const forward = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
const focused = locator => locator.evaluate(element => document.activeElement === element);
async function switchSetup(page, actionName, headingName, firstField) {
  const action = button(page, actionName);
  await action.waitFor();
  for (let step = 0; step < 12 && !(await focused(action)); step++) {
    await page.keyboard.press(forward);
  }
  assert.ok(await focused(action), `Cannot reach ${actionName} by keyboard`);
  await page.keyboard.press('Enter');

  const heading = page.getByRole('heading', { name: headingName, level: 1, exact: true });
  await heading.waitFor();
  assert.ok(await focused(heading), `Focus did not move to ${headingName}`);
  await page.keyboard.press('Enter');
  assert.ok(await focused(heading), `Enter left ${headingName}`);
  await page.keyboard.press(forward);
  assert.ok(await focused(firstField), `First ${forward} did not reach the field in ${headingName}`);
  assert.ok(await firstField.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.matches(':focus-visible') && rect.width > 0 && rect.height > 0 &&
      rect.top >= 0 && rect.bottom <= innerHeight;
  }), `Keyboard focus is not visible in ${headingName}`);
}
async function returnToCreate(page) {
  const password = page.getByLabel('Wallet password', { exact: true });
  const confirmation = page.getByLabel('Confirm password');
  await switchSetup(page, 'Create a new wallet', 'Create your wallet', password);
  assert.ok(await password.evaluate(element => !element.value && element.autocomplete === 'new-password'));
  assert.ok(await confirmation.evaluate(element => !element.value));
  assert.equal(await page.getByRole('alert').textContent(), '');
}
async function chooseBackup(page, data) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.keyboard.press('Enter'),
  ]);
  await chooser.setFiles({ name: 'vase.json', mimeType: 'application/json', buffer: data });
}
async function fillPassword(page, value = pass) { await page.getByLabel('Wallet password').fill(value); }
async function address(page) {
  await button(page, 'Receive').click();
  const toggle = button(page, 'Show QR code');
  await toggle.waitFor();
  const qr = page.getByRole('img', { name: 'QR code for the regtest receive address' });
  assert.equal(await qr.count(), 0);
  await toggle.click();
  await qr.waitFor();
  await button(page, 'Hide QR code').click();
  await qr.waitFor({ state: 'detached' });
  await button(page, 'Show full address').click();
  return page.getByRole('textbox', { name: 'Full receiving address' }).inputValue();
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
  await button(otherTab, 'Unlock wallet').click();
  await otherTab.getByRole('alert').filter({ hasText: 'other tab' }).waitFor();
  await recoveryOptions.click();
  await showCode.press('Enter');
  await codeElement.waitFor();
  await button(first, 'Lock wallet').click();
  await codeElement.waitFor({ state: 'detached' });
  await fillPassword(first, 'incorrect wallet password');
  await button(first, 'Unlock wallet').click();
  await first.getByRole('alert').filter({ hasText: 'Could not open' }).waitFor();

  execFileSync(process.execPath, ['scripts/fund-live.mjs', firstAddress], { stdio: 'pipe' });
  await fillPassword(first);
  await button(first, 'Unlock wallet').click();
  await first.locator('#live-balance').waitFor();
  const funded = await first.locator('#live-balance').textContent();
  assert.notEqual(funded, '0.00 XPI');
  const nextAddress = await address(first);

  const fresh = await open(await browser.newContext());
  const backupFile = fresh.getByLabel('Backup file');
  const backupPassword = fresh.getByLabel('Wallet password', { exact: true });
  await switchSetup(fresh, 'Use a backup', 'Restore your wallet', backupFile);
  assert.equal(await backupPassword.getAttribute('autocomplete'), 'current-password');
  await fresh.getByText(/wallet password used at the time of the backup/).waitFor();
  assert.equal(await fresh.getByText(/Choose a password to protect your disposable wallet/).count(), 0);
  assert.equal(await fresh.getByText(/choose a new password to protect the wallet on this device/).count(), 0);
  assert.equal(await fresh.getByLabel('Confirm password').count(), 0);
  await chooseBackup(fresh, data);
  await fillPassword(fresh, 'incorrect wallet password');
  await button(fresh, 'Restore wallet').click();
  await fresh.getByRole('alert').filter({ hasText: 'Could not open' }).waitFor();
  assert.equal(await fresh.evaluate(() => localStorage.length), 0);
  await returnToCreate(fresh);
  await switchSetup(fresh, 'Use a backup', 'Restore your wallet', backupFile);
  assert.ok(await backupFile.evaluate(element => element.files.length === 0 && element.validity.valueMissing));
  assert.ok(await backupPassword.evaluate(element => !element.value));
  await chooseBackup(fresh, data);
  await fillPassword(fresh);
  await button(fresh, 'Restore wallet').click();
  await fresh.locator('#live-balance').waitFor();
  assert.equal(await fresh.locator('#live-balance').textContent(), funded);
  assert.equal(await address(fresh), nextAddress);
  const recovered = await open(await browser.newContext());
  const recoveryInput = recovered.getByRole('textbox', { name: 'Vase recovery code' });
  await switchSetup(recovered, 'Use a recovery code', 'Import recovery code', recoveryInput);
  await recovered.getByText(/choose a new password to protect the wallet on this device/).waitFor();
  assert.equal(await recovered.getByText(/wallet password used at the time of the backup/).count(), 0);
  assert.equal(await recovered.getByLabel('Backup file').count(), 0);
  const newPassword = randomBytes(24).toString('hex');
  const recoveredPassword = recovered.getByLabel('Wallet password', { exact: true });
  const recoveredConfirmation = recovered.getByLabel('Confirm password');
  assert.equal(await recoveredPassword.getAttribute('autocomplete'), 'new-password');
  await recoveryInput.fill(code);
  await fillPassword(recovered, newPassword);
  await recoveredConfirmation.fill(pass);
  await button(recovered, 'Restore from code').click();
  await recovered.getByRole('alert').filter({ hasText: 'The passwords must match.' }).waitFor();
  await returnToCreate(recovered);
  await switchSetup(recovered, 'Use a recovery code', 'Import recovery code', recoveryInput);
  assert.ok(await recoveryInput.evaluate(element => !element.value));
  await recoveryInput.fill(code);
  await fillPassword(recovered, newPassword);
  await recoveredConfirmation.fill(newPassword);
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
