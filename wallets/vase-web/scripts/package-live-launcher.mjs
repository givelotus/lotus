import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectTestnetReviewProfile, testnetStatusEntry } from '../src/testnet-review-profile.js';

const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 4181);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid review wallet port.');
const testnetReview = Boolean(process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
const option = process.argv[2];
const browser = option === '--firefox' ? 'firefox' : option === '--safari' ? 'safari' : 'chromium';
if (option && browser === 'chromium') throw new Error('Use --firefox, --safari, or no browser option for Chromium.');
const pinnedArchive = browser !== 'chromium';
if (pinnedArchive && (!testnetReview || !process.env.VITE_VASE_LIVE_PORT)) {
  throw new Error('Select the private testnet profile and its loopback wallet port.');
}
if (pinnedArchive) selectTestnetReviewProfile(process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
const target = pinnedArchive
  ? testnetStatusEntry(process.env.VITE_VASE_TESTNET_REVIEW_PROFILE, process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT)
  : '/live.html';
const path = testnetReview
  ? 'artifacts/' + browser + '-testnet-status'
  : 'artifacts/chromium-network-wallet';
await mkdir(path, { recursive: true });
await copyFile('public/icon-192.png', join(path, 'icon.png'));
await writeFile(join(path, 'manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: testnetReview ? 'Vase · Testnet status' : 'Vase · Network wallet review',
  description: testnetReview ? 'Check the private Lotus V2 testnet.' : 'Open the isolated Lotus V2 wallet.',
  version: '0.1.0',
  icons: { 192: 'icon.png' },
  action: { default_title: 'Vase', default_popup: 'index.html' },
  ...(browser === 'firefox' && {
    browser_specific_settings: {
      gecko: {
        id: 'vase-testnet-status@lotus.net',
        data_collection_permissions: { required: ['none'] },
      },
    },
  }),
  ...(browser === 'chromium' && { background: { service_worker: 'worker.js' } }),
}, null, 2) + '\n');
if (browser === 'chromium') {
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
<h1>Vase</h1><p>${testnetReview ? 'Private testnet · Read-only status' : 'Lotus V2 review network'}</p>
<a href="http://127.0.0.1:${port}${target.replaceAll('&', '&amp;')}" target="_blank" rel="noopener noreferrer">${testnetReview ? 'Open Vase testnet status' : 'Open Vase network wallet'}</a>
</html>\n`);
if (pinnedArchive) {
  const files = ['icon.png', 'index.html', 'manifest.json'];
  const date = new Date('2020-01-01T00:00:00Z');
  for (const file of files) {
    await chmod(join(path, file), 0o644);
    await utimes(join(path, file), date, date);
  }
  const zip = 'vase-' + browser + '-testnet-status.zip';
  await rm(join('artifacts', zip), { force: true });
  execFileSync('zip', ['-qX', '../' + zip, ...files], { cwd: path, env: { ...process.env, TZ: 'UTC' } });
}
