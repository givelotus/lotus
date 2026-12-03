import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectTestnetReviewProfile, testnetStatusEntry } from '../src/testnet-review-profile.js';

const options = process.argv.slice(2);
const hosted = options.includes('--hosted-launcher');
const regtestWallet = options.includes('--regtest-wallet');
const browserOptions = options.filter(option => !['--hosted-launcher', '--regtest-wallet'].includes(option));
const browsers = new Map([['--chromium', 'chromium'], ['--firefox', 'firefox'], ['--safari', 'safari']]);
if (new Set(options).size !== options.length || browserOptions.length > 1 ||
    browserOptions.some(option => !browsers.has(option)) ||
    (regtestWallet && (hosted || !['--firefox', '--safari'].includes(browserOptions[0])))) {
  throw new Error('Usage: package-live-launcher.mjs [--hosted-launcher] [--chromium | --firefox | --safari], or --regtest-wallet [--firefox | --safari]');
}
const browser = browsers.get(browserOptions[0]) ?? 'chromium';
const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 4181);
if (!hosted && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
  throw new Error('Invalid review wallet port.');
}
const testnetReview = !hosted && Boolean(process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
const privateArchive = !hosted && browser !== 'chromium';
if (regtestWallet && (testnetReview || !process.env.VITE_VASE_LIVE_PORT)) {
  throw new Error('Use an explicit loopback port and no testnet profile for regtest.');
}
if (privateArchive && !regtestWallet && (!testnetReview || !process.env.VITE_VASE_LIVE_PORT)) {
  throw new Error('Select the private testnet profile and its loopback wallet port.');
}
let target = 'https://wallet.lotus.net/live.html';
let packageName = browser + '-hosted-launcher';
let name = 'Vase';
let description = 'Open the official Vase web wallet in a new tab.';
let label = 'Open Vase';
if (!hosted) {
  let entry = '/live.html';
  if (privateArchive && !regtestWallet) {
    const { VITE_VASE_TESTNET_REVIEW_PROFILE: profile, VITE_VASE_TESTNET_REVIEW_CHECKPOINT: checkpoint } = process.env;
    selectTestnetReviewProfile(profile);
    entry = testnetStatusEntry(profile, checkpoint);
  }
  target = 'http://127.0.0.1:' + port + entry;
  packageName = testnetReview ? browser + '-testnet-status' : browser + '-network-wallet';
  name = testnetReview ? 'Vase · Testnet status' : regtestWallet ? 'Vase · Regtest wallet review' : 'Vase · Network wallet review';
  description = testnetReview ? 'Check the private Lotus V2 testnet.' : 'Open the isolated Lotus V2 wallet.';
  label = testnetReview ? 'Open Vase testnet status' : 'Open Vase network wallet';
}
const path = join('artifacts', packageName);
const background = !hosted && browser === 'chromium';
await mkdir(path, { recursive: true });
await copyFile('public/icon-192.png', join(path, 'icon.png'));
await writeFile(join(path, 'manifest.json'), JSON.stringify({
  manifest_version: 3,
  name,
  description,
  version: '0.1.0',
  icons: { 192: 'icon.png' },
  action: { default_title: 'Vase', default_popup: 'index.html' },
  ...(browser === 'firefox' && {
    browser_specific_settings: {
      gecko: {
        id: hosted ? 'vase-web@lotus.net' : regtestWallet ? 'vase-regtest-wallet@lotus.net' : 'vase-testnet-status@lotus.net',
        data_collection_permissions: { required: ['none'] },
      },
    },
  }),
  ...(background && { background: { service_worker: 'worker.js' } }),
}, null, 2) + '\n');
if (background) {
  await writeFile(join(path, 'worker.js'), '// The launcher requests no background capabilities.\n');
}
await writeFile(join(path, 'index.html'), `<!doctype html><html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vase</title>
<style>
  body {
    box-sizing: border-box;
    inline-size: min(18rem, 100vw);
    margin: 0;
    padding: 1rem;
    font: 1rem/1.4 system-ui;
  }
  h1 { margin: 0; font-size: 1.5rem; }
  p { margin: .5rem 0 1rem; }
  a {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    min-block-size: 44px;
    padding: .5em .75em;
    border-radius: .5rem;
    background: #6b0080;
    color: white;
    font-weight: 600;
    text-align: center;
  }
  a:focus-visible { outline: 2px solid currentColor; outline-offset: -5px; }
</style>
<h1>Vase</h1><p>${hosted ? 'Opens the Vase web wallet in a new tab.' : testnetReview ? 'Private testnet · Read-only status' : regtestWallet ? 'Private regtest · Test funds only' : 'Lotus V2 review network'}</p>
<a href="${target.replaceAll('&', '&amp;')}" target="_blank" rel="noopener noreferrer">${label}</a>
</html>\n`);
if (hosted || privateArchive) {
  const files = ['icon.png', 'index.html', 'manifest.json'];
  const date = new Date('2020-01-01T00:00:00Z');
  for (const file of files) {
    await chmod(join(path, file), 0o644);
    await utimes(join(path, file), date, date);
  }
  const zip = 'vase-' + packageName + '.zip';
  await rm(join('artifacts', zip), { force: true });
  execFileSync('zip', ['-qX', '../' + zip, ...files], { cwd: path, env: { ...process.env, TZ: 'UTC' } });
}
