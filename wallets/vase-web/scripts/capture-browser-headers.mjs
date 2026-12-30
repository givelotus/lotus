// Records what real browsers send when they open the wallet, for
// watch-live.mjs: node scripts/capture-browser-headers.mjs. It needs Chrome,
// openssl, and Playwright's Firefox and WebKit.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http2 from 'node:http2';
import { tmpdir } from 'node:os';
import { chromium, firefox, webkit } from 'playwright';

const wallet = 'https://wallet.lotus.net';
const local = 'https://localhost:19443';
const otherSite = 'https://127.0.0.1:19443';
const dir = mkdtempSync(`${tmpdir()}/capture-`);
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', `${dir}/key`, '-out', `${dir}/cert`], { stdio: 'ignore' });

// Passes the live wallet on, and keeps the first request of each kind.
let kinds;
let visit;
const server = http2.createSecureServer({ key: readFileSync(`${dir}/key`), cert: readFileSync(`${dir}/cert`) }, async (request, response) => {
  if (`https://${request.headers[':authority']}` === otherSite) {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<a href="${local}/">Vase</a>`);
    return;
  }
  const kind = visit && request.headers['sec-fetch-dest'] === 'document' ? visit : request.headers['sec-fetch-dest'];
  kinds[kind] ??= Array.from({ length: request.rawHeaders.length / 2 }, (_, index) => request.rawHeaders.slice(index * 2, index * 2 + 2))
    .filter(([name]) => !name.startsWith(':') && name !== 'te')
    .map(([name, value]) => [name, value.replace(local, wallet).replace(otherSite, 'https://example.com').replace('HeadlessChrome', 'Chrome')]);
  const answer = await fetch(wallet + request.url);
  response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'text/plain',
    'content-security-policy': answer.headers.get('content-security-policy') ?? '' });
  response.end(Buffer.from(await answer.arrayBuffer()));
}).listen(19443);

async function capture(browserType, options) {
  kinds = {};
  const browser = await browserType.launch(options);
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await page.goto(local);
  // Long enough for the service worker to fetch its copies.
  await page.waitForTimeout(8_000);
  visit = 'reload';
  await page.reload();
  // A first visit from another site, so without the service worker.
  visit = 'link';
  const visitor = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await visitor.goto(otherSite);
  await visitor.click('a');
  await visitor.waitForURL(`${local}/`);
  visit = undefined;
  await browser.close();
  return kinds;
}

const as = (headers, ...changes) => JSON.parse(changes.reduce((text, [from, to]) => text.replaceAll(from, to), JSON.stringify(headers)));
const chrome = await capture(chromium, { channel: 'chrome', args: ['--ignore-certificate-errors'] });
const fox = await capture(firefox);
const safari = await capture(webkit);
const browsers = {
  'Chrome, macOS': chrome,
  'Chrome, Windows': as(chrome, ['Macintosh; Intel Mac OS X 10_15_7', 'Windows NT 10.0; Win64; x64'], ['\\"macOS\\"', '\\"Windows\\"']),
  'Chrome, Android': as(chrome, ['Macintosh; Intel Mac OS X 10_15_7', 'Linux; Android 10; K'], ['\\"macOS\\"', '\\"Android\\"'], ['?0', '?1'], [' Safari/', ' Mobile Safari/']),
  'Firefox, macOS': fox,
  'Firefox, Windows': as(fox, ['Macintosh; Intel Mac OS X 10.15', 'Windows NT 10.0; Win64; x64']),
  'Safari, macOS': safari,
  'Safari, iPhone': as(safari, ['Macintosh; Intel Mac OS X 10_15_7', 'iPhone; CPU iPhone OS 18_7 like Mac OS X'], [' Safari/605.1.15', ' Mobile/15E148 Safari/604.1']),
};
const lines = Object.entries(browsers).map(([name, byKind]) => `  ${JSON.stringify(name)}: {\n${
  Object.entries(byKind).map(([kind, headers]) => `    ${JSON.stringify(kind)}: ${JSON.stringify(headers)}`).join(',\n')}\n  }`);
writeFileSync(new URL('./browser-headers.json', import.meta.url), `{\n${lines.join(',\n')}\n}\n`);
rmSync(dir, { recursive: true });
server.close();
process.exit();
