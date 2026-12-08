import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeShell } from './offline-shell.mjs';
import { hostedPaymentBuildMarker, selectVaseTestnetProfile } from '../src/testnet-review-profile.js';

const EXTENSION_BROWSERS = ['chromium', 'firefox', 'safari'];
const ZIP_EPOCH = new Date('2020-01-01T00:00:00Z');

async function stageExtensionDownloads(outputDir, targetUrl) {
  const downloadsDir = resolve(outputDir, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const stageRoot = await mkdtemp(join(tmpdir(), 'vase-ext-'));
  try {
    const popupHtml = `<!doctype html><html lang="en">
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
<h1>Vase</h1><p>Opens the official Vase Lotus wallet in a new tab.</p>
<a href="${targetUrl.replaceAll('&', '&amp;')}" target="_blank" rel="noopener noreferrer">Open Vase</a>
</html>\n`;

    for (const browser of EXTENSION_BROWSERS) {
      const browserDir = join(stageRoot, browser);
      await mkdir(browserDir, { recursive: true });
      await copyFile('public/icon-192.png', join(browserDir, 'icon.png'));
      await writeFile(join(browserDir, 'index.html'), popupHtml);
      await writeFile(join(browserDir, 'manifest.json'), JSON.stringify({
        manifest_version: 3,
        name: 'Vase',
        description: 'Open the official Vase Lotus web wallet in a new tab.',
        version: '0.1.0',
        icons: { 192: 'icon.png' },
        action: { default_title: 'Vase', default_popup: 'index.html' },
        ...(browser === 'firefox' && {
          browser_specific_settings: {
            gecko: {
              id: 'vase-web@lotus.net',
              data_collection_permissions: { required: ['none'] },
            },
          },
        }),
      }, null, 2) + '\n');

      const files = ['icon.png', 'index.html', 'manifest.json'];
      for (const file of files) {
        await chmod(join(browserDir, file), 0o644);
        await utimes(join(browserDir, file), ZIP_EPOCH, ZIP_EPOCH);
      }
      const zipPath = join(downloadsDir, `vase-${browser}.zip`);
      await rm(zipPath, { force: true });
      execFileSync('zip', ['-qX', zipPath, ...files], {
        cwd: browserDir,
        env: { ...process.env, TZ: 'UTC' },
      });
    }
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}

const output = process.env.VASE_LIVE_OUT_DIR ?? 'dist-live';
const manifest = JSON.parse(await readFile('public/wallet.webmanifest', 'utf8'));
manifest.id = manifest.start_url = './live.html';
const profileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const testnetReview = Boolean(profileId);
const hosted = process.env.VITE_VASE_HOSTED_TESTNET === '1';
if (hosted || testnetReview) {
  selectVaseTestnetProfile(profileId, hosted, process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT);
}
manifest.name = hostedPaymentBuildMarker(process.env) ? 'Vase · Testnet wallet' : hosted ? 'Vase · Testnet status' : testnetReview ? 'Vase · Private testnet status' : 'Vase · Local regtest';
manifest.short_name = testnetReview ? 'Vase testnet' : 'Vase regtest';
await writeFile(`${output}/wallet.webmanifest`, JSON.stringify(manifest, null, 2));
for (const icon of manifest.icons) await copyFile('public/' + icon.src, output + '/' + icon.src);
await writeShell(output, 'live.html', 'live.html', { statusUpdates: testnetReview });
await stageExtensionDownloads(output, process.env.VASE_EXTENSION_TARGET_URL ?? 'https://wallet.lotus.net/live.html');
