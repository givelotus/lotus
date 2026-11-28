import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 4181);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid review wallet port.');
const testnetReview = Boolean(process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
const path = testnetReview ? 'artifacts/chromium-testnet-status' : 'artifacts/chromium-network-wallet';
await mkdir(path, { recursive: true });
await copyFile('public/icon-192.png', join(path, 'icon.png'));
await writeFile(join(path, 'manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: testnetReview ? 'Vase · Testnet status' : 'Vase · Network wallet review',
  description: testnetReview ? 'Check the private Lotus V2 testnet.' : 'Open the isolated Lotus V2 wallet.',
  version: '0.1.0',
  icons: { 192: 'icon.png' },
  action: { default_title: 'Vase', default_popup: 'index.html' },
  background: { service_worker: 'worker.js' },
}, null, 2) + '\n');
await writeFile(join(path, 'worker.js'), '// The launcher requests no background capabilities.\n');
await writeFile(join(path, 'index.html'), `<!doctype html><html lang="en">
<meta charset="utf-8"><title>Vase</title>
<style>body{width:220px;padding:1rem;font:16px system-ui}a{color:#6b0080}</style>
<h1>Vase</h1><p>Lotus V2 review network</p>
<a href="http://127.0.0.1:${port}/live.html" target="_blank" rel="noopener noreferrer">${testnetReview ? 'Open Vase testnet status' : 'Open Vase network wallet'}</a>
</html>\n`);
