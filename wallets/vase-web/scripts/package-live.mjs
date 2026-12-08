import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { writeShell } from './offline-shell.mjs';
import { hostedPaymentBuildMarker, selectVaseTestnetProfile } from '../src/testnet-review-profile.js';

const EXTENSION_BROWSERS = ['chromium', 'firefox', 'safari'];
const DOS_TIME_ZERO = 0x0000; // 00:00:00
const DOS_DATE_2020_01_01 = ((2020 - 1980) << 9) | (1 << 5) | 1;
const UNIX_FILE_MODE_0644 = (0o100644 << 16) >>> 0;

function createDeterministicZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;
    const checksum = crc32(raw) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME_ZERO, 10);
    local.writeUInt16LE(DOS_DATE_2020_01_01, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME_ZERO, 12);
    central.writeUInt16LE(DOS_DATE_2020_01_01, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(UNIX_FILE_MODE_0644, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function stageExtensionDownloads(outputDir, targetUrl) {
  const downloadsDir = resolve(outputDir, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const iconPng = await readFile('public/icon-192.png');
  const popupHtml = `<!doctype html><html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vase</title>
<style>
  html, body {
    width: 288px;
    min-width: 288px;
    margin: 0;
    background: #0d1017;
    color: #f8fafc;
    color-scheme: dark;
  }
  body {
    box-sizing: border-box;
    padding: 1rem;
    font: 14px/1.45 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  }
  h1 { margin: 0; font-size: 1.25rem; font-weight: 700; }
  p { margin: .45rem 0 .9rem; color: #cbd5e1; }
  a {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 40px;
    padding: .5rem .85rem;
    border-radius: .6rem;
    background: #e85d99;
    color: #0b0e14;
    font-weight: 700;
    text-decoration: none;
    text-align: center;
  }
  a:hover { background: #f472b6; }
  a:focus-visible { outline: 2px solid currentColor; outline-offset: -5px; }
</style>
<h1>Vase</h1><p>Opens the official Vase Lotus wallet in a new tab.</p>
<a href="${targetUrl.replaceAll('&', '&amp;')}" target="_blank" rel="noopener noreferrer">Open Vase</a>
</html>\n`;

  for (const browser of EXTENSION_BROWSERS) {
    const manifestJson = JSON.stringify({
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
    }, null, 2) + '\n';

    const zipBytes = createDeterministicZip([
      { name: 'icon.png', data: iconPng },
      { name: 'index.html', data: popupHtml },
      { name: 'manifest.json', data: manifestJson },
    ]);
    await writeFile(join(downloadsDir, `vase-${browser}.zip`), zipBytes);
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
