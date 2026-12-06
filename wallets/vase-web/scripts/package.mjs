import { writeShell } from './offline-shell.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, cp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { build } from 'vite';
import { profile } from '../src/profile.js';

const addresses = profile.fixtures.addresses;
const vectors = await readFile(new URL('../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json', import.meta.url));
if (createHash('sha256').update(vectors).digest('hex') !== addresses.sha256) {
  throw new Error('Address vectors do not match the pinned regtest profile.');
}
const siteDemo = process.argv.includes('--site-demo');
const output = siteDemo ? 'dist-practice' : 'dist';
await writeShell(output, 'index.html', siteDemo ? './' : 'index.html');

const licenses = [
  ['@frank/nakamoto', 'LICENSE'],
  ['@frank/nakamoto', 'ATTRIBUTION.md'],
  ['@noble/curves', 'LICENSE'],
  ['@noble/hashes', 'LICENSE'],
];
const notices = await Promise.all(licenses.map(async ([name, file]) => {
  return `${name} — ${file}\n\n${(await readFile(`node_modules/${name}/${file}`, 'utf8')).trim()}`;
}));
await writeFile(join(output, 'SDK-NOTICES.txt'), notices.join('\n\n') + '\n');

if (siteDemo) process.exit(0);

const extensionDir = 'artifacts/chromium';
await rm(extensionDir, { recursive: true, force: true });
await cp('dist', extensionDir, {
  recursive: true,
  filter: (path) => !/(?:merchant[.-]|sw\.js$|wallet\.webmanifest$)/.test(path),
});
const extensionHtml = (await readFile('dist/index.html', 'utf8'))
  .replace(/^.*rel="manifest".*\n/m, '');
await writeFile(`${extensionDir}/index.html`, extensionHtml);
await copyFile('extension/manifest.json', `${extensionDir}/manifest.json`);
for (const page of ['pop-approval.html', 'pop-settings.html']) await copyFile(`extension/${page}`, `${extensionDir}/${page}`);
for (const [entry, format] of [['background', 'es'], ['content', 'iife'], ['pop-approval', 'es'], ['pop-settings', 'es']]) {
  await build({
    configFile: false,
    build: {
      emptyOutDir: false,
      outDir: extensionDir,
      copyPublicDir: false,
      lib: { entry: `extension/${entry}.js`, name: 'VaseBridge', formats: [format], fileName: () => `${entry}.js` },
    },
  });
}
const zipFiles = (await readdir(extensionDir, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => relative(extensionDir, join(entry.parentPath, entry.name)))
  .sort();
const zipDate = new Date('2020-01-01T00:00:00Z');
for (const file of zipFiles) {
  await chmod(join(extensionDir, file), 0o644);
  await utimes(join(extensionDir, file), zipDate, zipDate);
}
await rm('artifacts/vase-chromium.zip', { force: true });
execFileSync('zip', ['-qX', '../vase-chromium.zip', ...zipFiles], {
  cwd: extensionDir,
  env: { ...process.env, TZ: 'UTC' },
});
