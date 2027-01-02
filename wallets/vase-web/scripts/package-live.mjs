import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { writeShell } from './offline-shell.mjs';
import { packageExtensions } from './package-extensions.mjs';
import { hostedPaymentBuildMarker, selectVaseTestnetProfile } from '../src/testnet-review-profile.js';

const output = process.env.VASE_LIVE_OUT_DIR ?? 'dist-live';
const manifest = JSON.parse(await readFile('public/wallet.webmanifest', 'utf8'));
manifest.id = manifest.start_url = '/';
const profileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const testnetReview = Boolean(profileId);
const hosted = process.env.VITE_VASE_HOSTED_TESTNET === '1';
if (hosted || testnetReview) {
  selectVaseTestnetProfile(profileId, hosted);
}
manifest.name = hostedPaymentBuildMarker(process.env) ? 'Vase · Lotus wallet' : hosted ? 'Vase · Testnet status' : testnetReview ? 'Vase · Private testnet status' : 'Vase · Local regtest';
manifest.short_name = hostedPaymentBuildMarker(process.env) ? 'Vase' : testnetReview ? 'Vase testnet' : 'Vase regtest';
await writeFile(`${output}/wallet.webmanifest`, JSON.stringify(manifest, null, 2));
for (const icon of manifest.icons) await copyFile('public/' + icon.src, output + '/' + icon.src);
await writeShell(output, 'index.html', './', { statusUpdates: testnetReview, aliases: ['live.html'] });
if (process.env.VASE_REGTEST_PROFILE === undefined) await packageExtensions({ outputDir: output });
