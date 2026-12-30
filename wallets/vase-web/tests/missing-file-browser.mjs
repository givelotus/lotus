// The live build when one of its files is not there, as when a page asks a server of another version.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import * as playwright from 'playwright';
import { fixtureIdentity } from './connect-fixture.js';

const { VASE_LIVE_OUT_DIR: output, VITE_VASE_LIVE_PORT: port, ENGINE: engine = 'chromium' } = process.env;
const assets = readdirSync(join(output, 'assets'));
const named = start => {
  const found = assets.filter(name => name.startsWith(start) && name.endsWith('.js'));
  assert.equal(found.length, 1, `${start}: ${found}`);
  return `/assets/${found[0]}`;
};
const types = { js: 'text/javascript', css: 'text/css', otf: 'font/otf', png: 'image/png', html: 'text/html' };
let missing = () => false;
let pages = 0;
// During one page load only: a browser asks for a missing file more than once.
const missingOnce = path => { pages = 0; missing = asked => asked === path && pages < 2; };
const server = createServer(({ url }, response) => {
  const path = url.split('?')[0];
  if (path === '/node-profile') return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(fixtureIdentity()));
  const file = join(output, path.includes('.') ? path : 'index.html');
  if (file.endsWith('.html')) pages += 1;
  if (missing(path) || !existsSync(file)) return response.writeHead(404).end();
  return response.writeHead(200, { 'content-type': types[file.split('.').at(-1)] ?? 'text/plain', 'cache-control': 'no-store' }).end(readFileSync(file));
}).listen(port, '127.0.0.1');

const told = 'Vase could not load all of its files. Check your connection, then reload.';
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.VASE_CHROMIUM_PATH || undefined } : {});
async function open(path = '/') {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  const counted = { page, loads: 0 };
  page.on('request', request => { if (request.isNavigationRequest()) counted.loads += 1; });
  await page.goto(`http://127.0.0.1:${port}${path}`);
  return counted;
}
const password = page => page.getByLabel('Wallet password', { exact: true });
const settled = page => page.waitForTimeout(1_500);

try {
  const html = readFileSync(join(output, 'index.html'), 'utf8');
  const [, entry] = html.match(/<script type="module"[^>]* src="([^"]+)"/);
  const [, style] = html.match(/<link rel="stylesheet"[^>]* href="([^"]+)"/);
  for (const path of [entry, named('WalletAccess-'), style]) {
    // Missing for one page load: the next one has it.
    missingOnce(path);
    const once = await open();
    await password(once.page).waitFor();
    assert.equal(once.loads, 2, `${path} missing once`);
    assert.equal(await once.page.getByText(told).count(), 0);

    // Missing for good: one reload, then the message, and the button reloads.
    missing = asked => asked === path;
    const gone = await open();
    await gone.page.getByRole('alert').filter({ hasText: told }).waitFor();
    await settled(gone.page);
    assert.equal(gone.loads, 2, `${path} missing for good`);
    missing = () => false;
    await gone.page.getByRole('button', { name: 'Reload Vase' }).click();
    await password(gone.page).waitFor();
    assert.equal(gone.loads, 3);
  }

  // Scripts that are not Vase's, as an extension adds them: one while the page loads, one on the wallet.
  const foreign = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  let foreignLoads = 0;
  let failed = 0;
  foreign.on('request', request => { if (request.isNavigationRequest()) foreignLoads += 1; });
  await foreign.exposeFunction('scriptFailed', () => { failed += 1; });
  await foreign.addInitScript(() => {
    window.addForeign = () => {
      const script = document.createElement('script');
      script.src = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/injected.js';
      script.onerror = () => window.scriptFailed();
      document.head.append(script);
    };
    const waiting = new MutationObserver(() => {
      if (!document.querySelector('meta[name=viewport]')) return;
      waiting.disconnect();
      window.addForeign();
    });
    waiting.observe(document, { childList: true, subtree: true });
  });
  await foreign.goto(`http://127.0.0.1:${port}/`);
  await password(foreign).waitFor();
  await foreign.evaluate(() => window.addForeign());
  await settled(foreign);
  assert.equal(failed, 2);
  assert.equal(foreignLoads, 1, 'a foreign script reloads nothing');
  assert.equal(await foreign.getByText(told).count(), 0);

  // A link is read only once, so the reload has to come before that.
  missingOnce(named('WalletAccess-'));
  const link = await open('/pair?v=1&s=00112233445566778899aabbccddeeff');
  await link.page.waitForFunction(() => !document.querySelector('.wallet-startup'));
  assert.equal(link.loads, 2);
  missing = () => false;
  const direct = await open('/pair?v=1&s=00112233445566778899aabbccddeeff');
  await direct.page.waitForFunction(() => !document.querySelector('.wallet-startup'));
  await settled(link.page);
  await settled(direct.page);
  assert.equal(await link.page.locator('#app').innerText(), await direct.page.locator('#app').innerText());

  // Once the wallet is on screen it never reloads by itself.
  const later = named('LiveWallet-');
  let released;
  const typed = new Promise(done => { released = done; });
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  let loads = 0;
  page.on('request', request => { if (request.isNavigationRequest()) loads += 1; });
  await page.route(`**${later}`, async route => { await typed; await route.fulfill({ status: 404 }); });
  await page.goto(`http://127.0.0.1:${port}/`);
  await password(page).fill('typed before the file was missing');
  released();
  await page.getByText(told).waitFor();
  await settled(page);
  assert.equal(loads, 1);
  assert.equal(await password(page).inputValue(), 'typed before the file was missing');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  console.log(`PASS ${engine}: a missing file reloads the page once, before the wallet starts, and never after`);
} finally {
  await browser.close();
  server.close();
}
