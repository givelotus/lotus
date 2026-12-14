import QRCode from 'qrcode';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium, devices } from 'playwright';
import { caip2, chainId, intentKind, lifetimeMs, method, origin, protocol } from '../src/protocol.js';
import { profile, receiveAddress, recipientAddress } from '../src/profile.js';

const executablePath = process.env.VASE_CHROMIUM_PATH || undefined;
const invalidChecksum = recipientAddress.slice(0, -1) + 'q';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 5_000 });

// Check the compact address as a narrow-screen reader sees it, not just its DOM text.
async function checkAddressLayout(page, address, leadingChars = 6) {
  const compact = page.locator('.compact-address');
  assert.equal(await compact.textContent(), address);
  const layout = await compact.evaluate(element => {
    const middle = element.querySelector('.address-middle');
    const end = element.querySelector('.address-end');
    const row = element.getBoundingClientRect();
    return {
      fitsPage: document.documentElement.scrollWidth <= innerWidth,
      clipped: middle.scrollWidth > middle.clientWidth,
      usesEllipsis: getComputedStyle(middle).textOverflow === 'ellipsis',
      suffixVisible: end.getBoundingClientRect().right <= row.right + 1,
      suffix: end.textContent,
      prefix: element.querySelector('.address-start').textContent,
    };
  });
  assert.deepEqual(layout, {
    fitsPage: true, clipped: true, usesEllipsis: true, suffixVisible: true,
    suffix: address.slice(-8), prefix: address.slice(0, leadingChars),
  });
}

const pwaData = await mkdtemp(resolve(tmpdir(), 'vase-pwa-'));
let pwaContext;
try {
  const context = await chromium.launchPersistentContext(pwaData, {
    ...devices['iPhone SE'], defaultBrowserType: undefined, permissions: ['clipboard-read', 'clipboard-write'],
    executablePath, channel: 'chromium', headless: true,
  });
  pwaContext = context;
  const page = context.pages()[0];
  await page.goto(process.env.VASE_PWA_TEST_ORIGIN || origin);
  await heading(page, 'Your balance');
  assert.equal(await page.locator('.balance').textContent(), '25.00 XPI');
  assert.equal(await button(page, 'Activity').locator('svg').count(), 1);
  assert.equal(await button(page, 'Settings').locator('svg').count(), 1);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Scan a QR code');
  await page.keyboard.press('Enter');
  await page.getByRole('status').filter({ hasText: 'Camera unavailable' }).waitFor();
  await button(page, 'Send').focus();
  await page.keyboard.press('Tab');
  assert.equal((await page.evaluate(() => document.activeElement.textContent)).trim(), 'Receive');
  await page.keyboard.press('Enter');
  await heading(page, 'Receive');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Back to balance');
  await page.getByRole('img', { name: 'QR code for the practice address' }).waitFor();
  await checkAddressLayout(page, receiveAddress, 10);
  assert.ok((await button(page, 'Copy address').boundingBox()).height >= 44);
  assert.ok((await page.locator('.qr').boundingBox()).height < 300);
  await button(page, 'Show full').click();
  assert.equal(await page.getByRole('textbox', { name: 'Full receiving address' }).inputValue(), receiveAddress);
  await button(page, 'Shorten address').click();
  await button(page, 'Copy address').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), receiveAddress);
  await page.keyboard.press('Escape');
  await heading(page, 'Your balance');

  await button(page, 'Send').click();
  await heading(page, 'Send');
  assert.equal(await page.locator('#amount').getAttribute('placeholder'), '1.00');
  assert.equal(await page.locator('#recipient').getAttribute('placeholder'), 'rxpi1...');
  await button(page, 'Review payment').click();
  assert.equal(await page.getByRole('alert').textContent(), 'Enter an amount in XPI and a recipient address.');
  await button(page, 'Use example payment').click();
  await page.evaluate((address) => navigator.clipboard.writeText(address), recipientAddress);
  await page.locator('#recipient').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+v');
  assert.equal(await page.locator('#recipient').inputValue(), recipientAddress);
  await page.locator('#recipient').fill(invalidChecksum);
  await button(page, 'Review payment').click();
  assert.match(await page.getByRole('alert').textContent(), /valid Lotus practice address/);
  await page.locator('#recipient').fill(recipientAddress.toUpperCase());
  await page.getByLabel('Amount in XPI').fill('-1');
  await button(page, 'Review payment').click();
  assert.equal(await page.getByRole('alert').textContent(), 'Enter a positive amount in XPI.');
  await page.getByLabel('Amount in XPI').fill('100');
  await button(page, 'Review payment').click();
  assert.equal(await page.getByRole('alert').textContent(), 'Amount exceeds available balance.');
  await page.getByLabel('Amount in XPI').fill('0.0000001');
  await button(page, 'Review payment').click();
  assert.match(await page.getByRole('alert').textContent(), /six decimal places/);
  await page.getByLabel('Amount in XPI').fill('1');
  await button(page, 'Review payment').click();
  await heading(page, 'Review payment');
  assert.deepEqual(await page.locator('dd').allTextContents(), [
    'Practice wallet · Simulated XPI', recipientAddress, '1.00 XPI', '0.287 XPI', '1.287 XPI',
  ]);
  await button(page, 'Show full address').click();
  assert.equal(await page.locator('.full-address').textContent(), recipientAddress);
  await button(page, 'Show shortened address').click();
  await page.locator('summary').click();
  const detailsText = await page.locator('details').textContent();
  assert.doesNotMatch(detailsText, /vase-v2-regtest|regtest|V2/);
  assert.ok((await button(page, 'Cancel').getAttribute('class')).includes('secondary'));
  await button(page, 'Cancel').click();
  assert.equal(await page.locator('.balance').textContent(), '25.00 XPI');

  await button(page, 'Send').click();
  await button(page, 'Use example payment').click();
  await button(page, 'Review payment').click();
  await button(page, 'Simulate payment').click();
  await heading(page, 'Payment simulated');
  assert.equal(await page.locator('.payment-details dd').first().textContent(), 'Practice wallet · Simulated XPI');
  assert.equal(await page.locator('.receipt-id').textContent(), 'vase-practice-preview-0001');
  await button(page, 'Back to balance').click();
  assert.equal(await page.locator('.balance').textContent(), '23.713 XPI');
  await page.reload();
  await heading(page, 'Your balance');
  assert.equal(await page.locator('.balance').textContent(), '23.713 XPI');
  await button(page, 'Activity').click();
  const sentPayment = page.getByRole('button', { name: /^Sent\b/ });
  assert.equal(await sentPayment.locator('.payment-amount').textContent(), '−1 XPI');
  await sentPayment.click();
  await heading(page, 'Payment simulated');
  await button(page, 'Back to activity').click();
  await heading(page, 'Activity');
  await button(page, 'Back to balance').click();
  await button(page, 'Settings').click();
  await button(page, 'Reset practice wallet').click();
  await button(page, 'Cancel').click();
  await button(page, 'Back to balance').click();
  assert.equal(await page.locator('.balance').textContent(), '23.713 XPI');
  await button(page, 'Settings').click();
  await button(page, 'Reset practice wallet').click();
  await button(page, 'Confirm reset').click();
  assert.equal(await page.locator('.balance').textContent(), '25.00 XPI');
  await button(page, 'Send').click();
  await button(page, 'Use example payment').click();
  await button(page, 'Review payment').click();
  await button(page, 'Simulate payment').click();
  assert.equal(await page.locator('.receipt-id').textContent(), 'vase-practice-preview-0001');
  await button(page, 'Back to balance').click();
  await button(page, 'Settings').click();
  await button(page, 'Reset practice wallet').click();
  await button(page, 'Confirm reset').click();
  assert.equal(await page.locator('.balance').textContent(), '25.00 XPI');

  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // Feed a real QR image into the browser video pipeline with a disposable camera.
  await page.evaluate(async dataUrl => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 320;
    const context = canvas.getContext('2d');
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = canvas.captureStream(12);
      window.fixtureCamera = stream.getVideoTracks()[0];
      const draw = setInterval(() => {
        if (window.fixtureCamera.readyState === 'ended') clearInterval(draw);
        else context.drawImage(image, 0, 0, 320, 320);
      }, 80);
      return stream;
    };
  }, await QRCode.toDataURL(recipientAddress.toUpperCase(), { width: 320 }));
  await button(page, 'Scan a QR code').click();
  await heading(page, 'Send');
  assert.equal((await page.locator('#recipient').inputValue()).toLowerCase(), recipientAddress);
  assert.equal(await page.evaluate(() => window.fixtureCamera.readyState), 'ended');
  await button(page, 'Back to balance').click();

  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const cdp = await context.newCDPSession(page);
  const install = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(install.installabilityErrors, []);
  await context.setOffline(true);
  await page.reload();
  await heading(page, 'Your balance');
  await button(page, 'Receive').click();
  await page.getByRole('img', { name: 'QR code for the practice address' }).waitFor();
  console.log('Chromium passed mobile layout, keyboard, clipboard, QR scanning, SDK address checks, cancel, fixture receipt, installability and offline reload.');
} finally {
  await pwaContext?.close();
  await rm(pwaData, { recursive: true, force: true });
}

const extensionPath = resolve('artifacts/chromium');
const userData = await mkdtemp(resolve(tmpdir(), 'vase-browser-'));
let context;
try {
  context = await chromium.launchPersistentContext(userData, {
    executablePath, channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  const page = context.pages()[0];
  const merchant = `${origin}/merchant.html`;
  await page.goto(merchant);

  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 5_000 });
  const extensionOrigin = new URL(worker.url()).origin === 'null'
    ? worker.url().replace(/\/background\.js$/, '') : new URL(worker.url()).origin;
  const extensionHome = await context.newPage();
  await extensionHome.goto(`${extensionOrigin}/index.html`);
  await heading(extensionHome, 'Your balance');
  await extensionHome.setViewportSize({ width: 320, height: 480 });
  await button(extensionHome, 'Receive').click();
  await heading(extensionHome, 'Receive');
  await checkAddressLayout(extensionHome, receiveAddress, 10);
  await extensionHome.evaluate(() => { document.documentElement.style.fontSize = '27px'; });
  assert.equal(await extensionHome.evaluate(() => getComputedStyle(document.documentElement).fontSize), '27px');
  await checkAddressLayout(extensionHome, receiveAddress, 10);
  await extensionHome.evaluate(() => { document.documentElement.style.removeProperty('font-size'); });
  assert.ok((await button(extensionHome, 'Copy address').boundingBox()).y < 480);

  await button(extensionHome, 'Show full').click();
  assert.equal(await extensionHome.getByRole('textbox', { name: 'Full receiving address' }).inputValue(), receiveAddress);
  await extensionHome.close();

  const cdp = await context.newCDPSession(page);
  const handshake = { protocol, type: 'handshake-init', requestedChains: [caip2] };
  const idleProbe = await cdp.send('Runtime.evaluate', {
    expression: `new Promise((resolve) => {
      if (navigator.userActivation.isActive) return resolve('unexpected activation');
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve('unexpected response');
      window.postMessage(${JSON.stringify(handshake)}, location.origin, [channel.port2]);
      setTimeout(() => { channel.port1.close(); resolve('silent'); }, 300);
    })`,
    awaitPromise: true,
    userGesture: false,
  });
  assert.equal(idleProbe.result.value, 'silent', 'No response without an explicit gesture');

  async function openApproval() {
    await button(page, 'Connect Vase').click();
    const receive = button(page, 'Receive 5 practice XPI');
    if ((await page.locator('#balance').textContent()) === '0.00 XPI') {
      await receive.click();
      assert.equal(await page.locator('#balance').textContent(), '5.00 XPI');
    }
    const opened = context.waitForEvent('page', { timeout: 5_000 });
    await button(page, 'Request fixture payment').click();
    const popup = await opened;
    await heading(popup, 'Review payment');
    await checkAddressLayout(popup, recipientAddress);
    assert.match(await popup.locator('.request').textContent(), /http:\/\/127\.0\.0\.1:4180/);
    assert.deepEqual(await popup.locator('dd').allTextContents(), [
      'Practice wallet · Simulated XPI', recipientAddress, '1.00 XPI', '0.287 XPI', '1.287 XPI',
    ]);
    return popup;
  }

  async function decide(popup, label) {
    await button(popup, label).click().catch((error) => {
      // The extension closes the target as soon as its background accepts a decision.
      if (!popup.isClosed() || !String(error).includes('Target page, context or browser has been closed')) throw error;
    });
  }

  let popup = await openApproval();
  await decide(popup, 'Decline');
  await page.getByText('Request declined.', { exact: true }).waitFor();
  assert.equal(await page.locator('#receipt').isVisible(), false);

  popup = await openApproval();
  await popup.close();
  await page.getByText('Request cancelled.', { exact: true }).waitFor();
  assert.equal(await page.locator('#receipt').isVisible(), false);

  popup = await openApproval();
  await worker.evaluate((lifetime) => {
    globalThis.vaseOriginalNow = Date.now;
    const now = Date.now();
    Date.now = () => now + lifetime + 1;
  }, lifetimeMs);
  await decide(popup, 'Approve fixture payment');
  await page.getByText('Request expired.', { exact: true }).waitFor();
  assert.equal(await page.locator('#receipt').isVisible(), false);
  await worker.evaluate(() => {
    Date.now = globalThis.vaseOriginalNow;
    delete globalThis.vaseOriginalNow;
  });

  popup = await openApproval();
  await decide(popup, 'Approve fixture payment');
  await page.getByText('Fixture payment approved. Broadcast was disabled.', { exact: true }).waitFor();
  assert.equal(await page.locator('#receipt').textContent(), 'vase-practice-preview-0001 · 1.287 XPI total');
  assert.equal(await page.locator('#balance').textContent(), '3.713 XPI');

  async function probe({ site = merchant, requestedChains = [caip2], changes = {}, response, duplicate = false }) {
    await page.goto(site);
    await page.evaluate(({ protocol, request, requestedChains, chainId, duplicate }) => {
      const trigger = document.createElement('button');
      trigger.textContent = 'Test fixture connection';
      document.body.append(trigger);
      trigger.addEventListener('click', () => {
        const channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => {
          if (data.type === 'handshake-ack' && data.chainId === chainId) {
            channel.port1.postMessage(request);
            if (duplicate) channel.port1.postMessage({ ...request, id: 'duplicate' });
          } else if (data.result) {
            document.body.dataset.receipts = String(Number(document.body.dataset.receipts ?? 0) + 1);
          } else {
            document.body.dataset.result ??= data.error ?? data.type;
          }
        };
        window.postMessage({ protocol, type: 'handshake-init', requestedChains, origin: 'http://127.0.0.1:4180' },
          location.origin, [channel.port2]);
      });
    }, {
      protocol, requestedChains, chainId, duplicate,
      request: {
        protocol, method, id: 'probe', caip2, broadcast: false,
        intent: { kind: intentKind, chainId, amount: '1', recipient: recipientAddress, profile: profile.profile },
        ...changes,
      },
    });
    await button(page, 'Test fixture connection').click();
    if (response) {
      await page.waitForFunction((response) => document.body.dataset.result === response, response, { timeout: 5_000 });
    } else if (!duplicate) {
      await page.waitForTimeout(300);
      assert.equal(await page.locator('body').getAttribute('data-result'), null);
    }
  }

  await probe({ requestedChains: ['eip155:1'], response: 'Unsupported network.' });
  await probe({ requestedChains: ['bip122:b585aa892e1c53863bcb5810074a187f'], response: 'Unsupported network.' });
  await probe({ changes: { caip2: 'eip155:1' }, response: 'Unsupported network.' });
  await probe({ changes: {
    intent: { kind: intentKind, chainId: '1'.repeat(64), amount: '1', recipient: recipientAddress, profile: profile.profile },
  }, response: 'Unsupported network.' });
  await probe({ changes: { method: 'wallet_signMessage' }, response: 'Unsupported method.' });
  await probe({ changes: { broadcast: true }, response: 'Only the pinned fixture payment with broadcast disabled is supported.' });
  await probe({ site: `${origin}/` });
  await probe({ site: 'http://localhost:4180/merchant.html' });
  const opened = context.waitForEvent('page', { timeout: 5_000 });
  await probe({ duplicate: true });
  popup = await opened;
  await heading(popup, 'Review payment');
  await decide(popup, 'Approve fixture payment');
  await page.waitForFunction(() => document.body.dataset.receipts === '1');
  assert.equal(context.pages().length, 1);
  console.log('Chromium passed unpacked extension loading, gesture and origin checks, network/method rejection, decline, close, expiry, approval and duplicate-request handling.');
} finally {
  await context?.close();
  await rm(userData, { recursive: true, force: true });
}
