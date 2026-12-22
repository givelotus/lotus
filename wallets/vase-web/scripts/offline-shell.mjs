import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

export async function writeShell(directory, entry, startUrl = entry, { statusUpdates = false, aliases = [] } = {}) {
  const shellFiles = [entry, 'wallet.webmanifest', 'icon-192.png', 'icon-512.png'];
  for (const asset of (await readdir(`${directory}/assets`)).sort()) {
    if (!asset.startsWith('merchant-')) shellFiles.push(`assets/${asset}`);
  }
  const hash = createHash('sha256');
  for (const file of shellFiles) hash.update(await readFile(`${directory}/${file}`));

  const script = `const cacheName = ${JSON.stringify(`vase-shell-${hash.digest('hex').slice(0, 16)}`)};
const shell = ${JSON.stringify([startUrl, ...shellFiles.slice(1)])}.map((file) => new URL(file, self.registration.scope).href);
const walletPaths = [...new Set([self.registration.scope, shell[0], ...${JSON.stringify(aliases)}.map((file) => new URL(file, self.registration.scope).href)])];
${statusUpdates ? `
const activationCache = 'vase-status-activation';
const activationRecord = new URL('.vase-active-shell', self.registration.scope).href;

async function readActivation(metadata) {
  const entry = await metadata.match(activationRecord);
  return entry ? entry.json() : null;
}

async function findLegacyShell(previous) {
  // A legacy worker retains only its active shell when it activates.
  for (const key of previous) {
    const cache = await caches.open(key);
    for (const path of walletPaths) {
      if (await cache.match(path)) return key;
    }
  }
  return '';
}

const scopeOrigin = new URL(self.registration.scope).origin;
const spaWalletPaths = ['/send', '/auth', '/pair', '/claim'];
const claimPathRe = /^\\/claim\\/[A-Za-z0-9_-]{6,32}$/;

function isUpdatableClientUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== scopeOrigin) return false;
    const base = parsed.origin + parsed.pathname;
    return walletPaths.includes(base) || spaWalletPaths.includes(parsed.pathname) || claimPathRe.test(parsed.pathname);
  } catch {
    return false;
  }
}

self.addEventListener('message', (event) => {
  if (event.source?.type !== 'window' || !isUpdatableClientUrl(event.source.url)) return;
  if (event.data === 'VASE_STATUS_RELEASE') event.ports[0]?.postMessage(release);
  if (event.data === 'VASE_APPLY_STATUS_UPDATE') event.waitUntil(self.skipWaiting());
});
` : ''}
self.addEventListener('install', (event) => {
  event.waitUntil(${statusUpdates ? `(async () => {
    const existed = await caches.has(cacheName);
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(shell);
    } catch (error) {
      if (!existed) await caches.delete(cacheName);
      throw error;
    }
  })()` : 'caches.open(cacheName).then((cache) => cache.addAll(shell))'});
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const previous = keys.filter((key) => key.startsWith('vase-shell-') && key !== cacheName);
    ${statusUpdates ? `
    const metadata = await caches.open(activationCache);
    const saved = await readActivation(metadata);
    const predecessor = saved
      ? saved.active === cacheName ? saved.predecessor : saved.active
      : await findLegacyShell(previous);
    await metadata.put(activationRecord, new Response(JSON.stringify({ active: cacheName, predecessor })));
    const evicted = saved?.predecessor;
    // An unrecorded cache can belong to a newer worker still installing.
    if (evicted && evicted !== cacheName && evicted !== predecessor) await caches.delete(evicted);
    ` : `await Promise.all(previous.map((key) => caches.delete(key)));`}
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
  }${statusUpdates ? ` else if (request.url.startsWith(new URL('assets/', self.registration.scope).href)) {
    // A window that began opening just before activation can still need an old hashed asset.
    event.respondWith((async () => {
      const saved = await readActivation(await caches.open(activationCache));
      const previous = saved?.active === cacheName && saved.predecessor;
      const cached = previous && await caches.has(previous) && await (await caches.open(previous)).match(request);
      return cached || fetch(request);
    })());
  }` : ''}
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload = null;
    try {
      payload = event.data ? event.data.json() : null;
    } catch {
      try {
        const text = event.data ? event.data.text() : '';
        if (text) payload = { title: 'Lotus Vase', body: text };
      } catch {
        payload = null;
      }
    }
    const kind = typeof payload?.kind === 'string' ? payload.kind : 'activity';
    const title = typeof payload?.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : (kind === 'fortune' ? 'Lotus Fortune' : 'Lotus Vase');
    const body = typeof payload?.body === 'string' && payload.body.trim()
      ? payload.body.trim()
      : 'New wallet activity is waiting in Vase.';
    const targetUrl = typeof payload?.url === 'string' && payload.url.startsWith('https://')
      ? payload.url
      : new URL(shell[0], self.registration.scope).href;
    const icon = new URL('icon-192.png', self.registration.scope).href;
    await self.registration.showNotification(title, {
      body,
      icon,
      badge: icon,
      tag: kind === 'fortune' ? 'lotus-fortune' : 'lotus-vase-activity',
      data: { url: targetUrl, kind },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = typeof event.notification?.data?.url === 'string'
    ? event.notification.data.url
    : new URL(shell[0], self.registration.scope).href;
  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
        return client.focus();
      }
    }
    if (self.clients.openWindow) {
      return self.clients.openWindow(targetUrl);
    }
    return undefined;
  })());
});
`;
  const release = statusUpdates ? 'const release = ' + JSON.stringify(createHash('sha256').update(script).digest('hex')) + ';\n' : '';
  await writeFile(`${directory}/sw.js`, script + release);
}
