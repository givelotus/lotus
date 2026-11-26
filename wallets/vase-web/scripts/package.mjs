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
const shellFiles = ['index.html', 'wallet.webmanifest', 'icon-192.png', 'icon-512.png'];
for (const asset of (await readdir('dist/assets')).sort()) {
  if (!asset.startsWith('merchant-')) shellFiles.push(`assets/${asset}`);
}
const hash = createHash('sha256');
for (const file of shellFiles) hash.update(await readFile(`dist/${file}`));

await writeFile('dist/sw.js', `const cacheName = ${JSON.stringify(`vase-shell-${hash.digest('hex').slice(0, 16)}`)};
const shell = ${JSON.stringify(shellFiles)}.map((file) => new URL(file, self.registration.scope).href);
const walletPaths = [self.registration.scope, shell[0]];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('vase-shell-') && key !== cacheName)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate' && walletPaths.includes(request.url)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match(shell[0], { ignoreVary: true })));
  } else if (shell.includes(request.url)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match(request, { ignoreVary: true })));
  }
});
`);

const licenses = [
  ['@frank/nakamoto', 'LICENSE'],
  ['@frank/nakamoto', 'ATTRIBUTION.md'],
  ['@noble/curves', 'LICENSE'],
  ['@noble/hashes', 'LICENSE'],
];
const notices = await Promise.all(licenses.map(async ([name, file]) => {
  return `${name} — ${file}\n\n${(await readFile(`node_modules/${name}/${file}`, 'utf8')).trim()}`;
}));
await writeFile('dist/SDK-NOTICES.txt', notices.join('\n\n') + '\n');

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
for (const [entry, format] of [['background', 'es'], ['content', 'iife']]) {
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
