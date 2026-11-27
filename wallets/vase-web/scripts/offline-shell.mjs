import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

export async function writeShell(directory, entry, startUrl = entry) {
  const shellFiles = [entry, 'wallet.webmanifest', 'icon-192.png', 'icon-512.png'];
  for (const asset of (await readdir(`${directory}/assets`)).sort()) {
    if (!asset.startsWith('merchant-')) shellFiles.push(`assets/${asset}`);
  }
  const hash = createHash('sha256');
  for (const file of shellFiles) hash.update(await readFile(`${directory}/${file}`));

  await writeFile(`${directory}/sw.js`, `const cacheName = ${JSON.stringify(`vase-shell-${hash.digest('hex').slice(0, 16)}`)};
const shell = ${JSON.stringify([startUrl, ...shellFiles.slice(1)])}.map((file) => new URL(file, self.registration.scope).href);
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
}
