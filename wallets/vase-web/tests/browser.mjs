import QRCode from 'qrcode';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LOTUS_REGTEST, decodeLotusAddress } from '@givelotus/nakamoto/lotus';
import { chromium, devices } from 'playwright';
import { preview } from 'vite';
import { liveConnectOrigin } from '../src/connect-check.js';
import { caip2, chainId, lifetimeMs, method, origin, protocol } from '../src/protocol.js';
import { receiveAddress, recipientAddress } from '../src/profile.js';
import { fakeRegtestNode } from './fake-regtest-node.mjs';

const executablePath = process.env.VASE_CHROMIUM_PATH || undefined;
const invalidChecksum = recipientAddress.slice(0, -1) + 'q';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor();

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

const site = await preview({ preview: { host: '127.0.0.1', port: Number(new URL(origin).port), strictPort: true } });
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
} catch (error) {
  await site.close();
  throw error;
} finally {
  await pwaContext?.close();
  await rm(pwaData, { recursive: true, force: true });
}

const openExtension = (extension, userData) => chromium.launchPersistentContext(userData, {
  executablePath, channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
const extensionWorker = async context =>
  context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
const userData = await mkdtemp(resolve(tmpdir(), 'vase-browser-'));
let context;
try {
  // The practice extension: its toolbar page in a small window with enlarged text.
  context = await openExtension(resolve('artifacts/chromium'), join(userData, 'practice'));
  const extensionHome = await context.newPage();
  await extensionHome.goto(new URL('/index.html', (await extensionWorker(context)).url()).href);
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
  await context.close();

  // The packaged wallet extension answers the test merchant, with coins on a made-up node.
  const extension = join(userData, 'extension');
  execFileSync('python3', ['-m', 'zipfile', '-e', join(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live', 'downloads/vase-chromium.zip'), extension]);
  context = await openExtension(extension, join(userData, 'wallet'));
  const node = fakeRegtestNode();
  await context.route(url => /^https?:$/.test(url.protocol) && url.port !== new URL(origin).port, async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== liveConnectOrigin) return route.abort();
    const reply = node.answer(url.pathname, route.request().postDataBuffer());
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, ...(reply
      ? { status: reply.status, contentType: reply.type, body: reply.body } : { status: 404 }) });
  });
  const worker = await extensionWorker(context);
  const wallet = await context.newPage();
  await wallet.goto(new URL('/index.html', worker.url()).href);
  const password = 'Disposable merchant test password';
  await wallet.getByLabel('Wallet password', { exact: true }).fill(password);
  await wallet.getByLabel('Confirm password', { exact: true }).fill(password);
  await button(wallet, 'Create wallet').click();
  await button(wallet, 'Receive XPI').click();
  await wallet.getByRole('tab', { name: 'Address', exact: true }).click();
  await button(wallet, 'Show full').click();
  const address = decodeLotusAddress(LOTUS_REGTEST, await wallet.getByLabel('Full receiving address').inputValue());
  assert.ok(address.ok);
  // Each approval holds the coin it signed with, sent or not.
  for (let coin = 0; coin < 5; coin++) node.fund(Buffer.from(address.value.root).toString('hex'), 5_000_000n);
  await wallet.close();

  const page = context.pages()[0];
  const merchant = `${origin}/merchant.html`;
  const status = text => page.locator('#status').filter({ hasText: text }).waitFor();
  await page.goto(merchant);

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

  async function reviewed(popup, from = origin) {
    await heading(popup, 'Approve Lotus payment');
    assert.equal(await popup.getByTitle('Verified requesting origin').textContent(), from);
    assert.equal(await popup.getByTestId('approval-network-badge').getAttribute('data-network'), 'regtest');
    const rows = Object.fromEntries((await popup.locator('.checkout-summary-card .checkout-row').allInnerTexts())
      .map(row => row.split(/\n+/)));
    assert.equal(rows.Recipient, recipientAddress);
    assert.equal(rows.Amount, '1.00 XPI');
    const fee = Number(rows['Network fee'].replace(' XPI', ''));
    assert.ok(fee > 0 && fee < 0.1, rows['Network fee']);
    assert.equal(Number(rows.Total.replace(' XPI', '')).toFixed(6), (1 + fee).toFixed(6));
    return popup;
  }

  // The window shows the whole address the person pays, never cut off, also with large text.
  async function checkRecipientLayout(popup) {
    const recipient = popup.getByText(recipientAddress, { exact: true });
    for (const [width, fontSize] of [[400, ''], [320, ''], [320, '27px']]) {
      await popup.setViewportSize({ width, height: 480 });
      await popup.evaluate(size => { document.documentElement.style.fontSize = size; }, fontSize);
      assert.deepEqual(await recipient.evaluate(element => {
        const text = document.createRange();
        text.selectNodeContents(element);
        const shown = text.getBoundingClientRect();
        const card = element.closest('.checkout-summary-card').getBoundingClientRect();
        return {
          fitsPage: document.documentElement.scrollWidth <= innerWidth,
          insideCard: shown.left >= card.left && shown.right <= card.right,
          clipped: element.scrollWidth > element.clientWidth && getComputedStyle(element).overflow !== 'visible',
        };
      }), { fitsPage: true, insideCard: true, clipped: false }, `${width}px wide, text ${fontSize || 'normal'}`);
    }
    await popup.evaluate(() => { document.documentElement.style.removeProperty('font-size'); });
  }

  async function openApproval() {
    const opened = context.waitForEvent('page');
    await button(page, 'Buy with Vase (1.00 XPI)').click();
    return reviewed(await opened);
  }

  async function decide(popup, label) {
    await button(popup, label).click().catch((error) => {
      // The extension closes the target as soon as its background accepts a decision.
      if (!popup.isClosed() || !String(error).includes('Target page, context or browser has been closed')) throw error;
    });
  }

  async function approve(popup) {
    await popup.getByLabel('Full name', { exact: true }).fill('Disposable Customer');
    await popup.getByLabel('Email', { exact: true }).fill('customer@example.test');
    await decide(popup, 'Pay & Share');
  }

  let popup = await openApproval();
  await checkRecipientLayout(popup);
  await decide(popup, 'Cancel');
  await status('The payment was declined in Vase.');
  assert.equal(await page.locator('#receipt').isVisible(), false);

  popup = await openApproval();
  await popup.close();
  await status('The payment was declined in Vase.');
  assert.equal(await page.locator('#receipt').isVisible(), false);

  popup = await openApproval();
  await worker.evaluate((lifetime) => {
    globalThis.vaseOriginalNow = Date.now;
    const now = Date.now();
    Date.now = () => now + lifetime + 1;
  }, lifetimeMs);
  await approve(popup);
  await status('expired');
  assert.equal(await page.locator('#receipt').isVisible(), false);
  await worker.evaluate(() => {
    Date.now = globalThis.vaseOriginalNow;
    delete globalThis.vaseOriginalNow;
  });

  popup = await openApproval();
  await approve(popup);
  await status('Payment approved (broadcast: false).');
  const receipt = JSON.parse(await page.locator('#receipt').textContent());
  assert.match(receipt.txid, /^[0-9a-f]{64}$/);
  assert.ok(receipt.rawTxBytes > 0);
  assert.equal(receipt.broadcast, false);
  assert.equal(receipt.customerInfo.email, 'customer@example.test');

  async function probe({ at = merchant, requestedChains = [caip2], changes = {}, response, duplicate = false }) {
    await page.goto(at);
    await page.evaluate(({ protocol, request, requestedChains, duplicate }) => {
      const trigger = document.createElement('button');
      trigger.textContent = 'Test fixture connection';
      document.body.append(trigger);
      trigger.addEventListener('click', () => {
        const channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => {
          if (data.type === 'handshake-ack') {
            channel.port1.postMessage(request);
            if (duplicate) channel.port1.postMessage({ ...request, id: 'duplicate' });
          } else if (data.result) {
            document.body.dataset.receipts = String(Number(document.body.dataset.receipts ?? 0) + 1);
          } else if (data.id === 'duplicate') {
            document.body.dataset.duplicate = data.error.code;
          } else {
            document.body.dataset.result ??= data.error?.message ?? data.type;
          }
        };
        window.postMessage({ protocol, type: 'handshake-init', requestedChains, origin: 'http://127.0.0.1:4180' },
          location.origin, [channel.port2]);
      });
    }, {
      protocol, requestedChains, duplicate,
      request: {
        protocol, method, id: 'probe', caip2, broadcast: false,
        intent: { kind: 'payment', chainId, amountAtoms: '1000000', recipient: recipientAddress },
        ...changes,
      },
    });
    await button(page, 'Test fixture connection').click();
    if (response) {
      const result = await page.waitForFunction(() => document.body.dataset.result);
      assert.equal(await result.jsonValue(), response);
    }
  }

  const payment = { kind: 'payment', chainId, amountAtoms: '1000000', recipient: recipientAddress };
  const otherChain = 'bip122:b585aa892e1c53863bcb5810074a187f';
  for (const chain of ['eip155:1', otherChain]) {
    await probe({ requestedChains: [chain], changes: { caip2: chain }, response: `Unsupported network: ${chain}.` });
  }
  await probe({ changes: { caip2: 'eip155:1' }, response: 'Unsupported network: eip155:1.' });
  await probe({ changes: { intent: { ...payment, chainId: '1'.repeat(64) } },
    response: `Mismatched network: intent.chainId does not match ${caip2}.` });
  await probe({ changes: { method: 'wallet_signTransaction' }, response: 'This version of Vase does not support that request.' });
  await probe({ changes: { intent: { ...payment, kind: 'unknown-payment' } }, response: 'Unsupported intent kind: unknown-payment' });

  // Any site may ask. The window names the site the browser reports, whatever the page claims.
  let opened = context.waitForEvent('page');
  await probe({ at: 'http://localhost:4180/merchant.html' });
  popup = await reviewed(await opened, 'http://localhost:4180');
  await decide(popup, 'Cancel');
  await page.waitForFunction(() => document.body.dataset.result === 'The payment was declined in Vase.');

  // The window says so when approving would also send the payment.
  opened = context.waitForEvent('page');
  await probe({ changes: { broadcast: true } });
  popup = await reviewed(await opened);
  assert.equal(await popup.locator('.checkout-broadcast-note').textContent().then(text => text.trim()),
    'Vase signs and broadcasts this Lotus transaction.');
  await decide(popup, 'Cancel');
  await page.waitForFunction(() => document.body.dataset.result === 'The payment was declined in Vase.');

  opened = context.waitForEvent('page');
  await probe({ duplicate: true });
  popup = await reviewed(await opened);
  const closed = popup.waitForEvent('close');
  await decide(popup, 'Pay');
  await closed;
  await page.waitForFunction(() => document.body.dataset.receipts === '1');
  assert.equal(await page.locator('body').getAttribute('data-duplicate'), 'busy');
  assert.equal(context.pages().length, 1);
  assert.ok(!node.paths.some(path => path.endsWith('/broadcast-tx')), 'Nothing was sent to the node');
  console.log('Chromium passed unpacked extension loading, gesture and origin checks, network/method rejection, decline, close, expiry, approval and duplicate-request handling.');
} finally {
  await context?.close();
  await site.close();
  await rm(userData, { recursive: true, force: true });
}
