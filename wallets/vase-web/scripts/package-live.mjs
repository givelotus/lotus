import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { writeShell } from './offline-shell.mjs';

const output = process.env.VASE_LIVE_OUT_DIR ?? 'dist-live';
const manifest = JSON.parse(await readFile('public/wallet.webmanifest', 'utf8'));
manifest.id = manifest.start_url = './live.html';
manifest.name = 'Vase · Local regtest';
manifest.short_name = 'Vase regtest';
await writeFile(`${output}/wallet.webmanifest`, JSON.stringify(manifest, null, 2));
for (const icon of manifest.icons) await copyFile('public/' + icon.src, output + '/' + icon.src);
await writeShell(output, 'live.html');
