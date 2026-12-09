# `@lotus/pwa-update`

Zero-dependency, browser-safe Service Worker shell generator and PWA update controller extracted from Vase for Lotus web applications.

Designed for deterministic offline shell caching and Safari/iOS/Chromium-safe updates without white-screen chunk mismatches or unexpected mid-session reloads.

## Features

- **Root & alias path handling (`paths`)** — `isUpdatableWalletPath`, `updatableWalletPathnames`, `walletPaths`, and `isAllowedWalletClientUrl` keep root (`/`) and alias entrypoints (such as `/live.html`) aligned while rejecting query-parameterized or non-wallet documents.
- **Deterministic Service Worker shell (`sw-shell`)** — `generateServiceWorkerShell`, `writeServiceWorkerShell`, and `createServiceWorkerShellController`:
  - Content-addressed SHA-256 cache versioning and release digests (pure JS, zero runtime dependencies).
  - Atomic `install` rollback if `cache.addAll()` fails on a fresh cache.
  - Predecessor-preserving `activate` metadata so tabs that began loading right before activation can still fetch old hashed assets without breaking.
  - Safari/WebKit-safe `cache.match(..., { ignoreVary: true })` and window-only `skipWaiting()` promotion.
- **Framework-agnostic update controller (`client`)** — `createPwaUpdateController` and `readServiceWorkerRelease`:
  - Reactive state (`updateReady`, `applying`, `online`, `updateError`, `updated`) via `getState()` / `subscribe()`.
  - One-click `applyUpdate()` with optional async `beforeUpdate` hook (for example, auto-locking an unlocked wallet before promoting the waiting worker and reloading).
  - Safari/WebKit `controllerWasReplaced` detection, `sessionStorage` private-mode resilience, and post-reload release confirmation.

## Usage

### 1. Generate a Service Worker shell during build

```ts
import * as fs from 'node:fs/promises';
import { writeServiceWorkerShell } from '@lotus/pwa-update';

const shell = await writeServiceWorkerShell({
  directory: 'dist',
  entry: 'index.html',
  startUrl: './',
  aliases: ['live.html'],
  statusUpdates: true,
  includeAsset: (name) => !name.startsWith('merchant-'),
  fs,
});

console.log(shell.cacheName, shell.release);
```

Or generate the script in memory without filesystem access:

```ts
import { generateServiceWorkerShell } from '@lotus/pwa-update';

const { script, cacheName, release } = generateServiceWorkerShell({
  files: [
    { path: 'index.html', content: '<!doctype html>...' },
    { path: 'wallet.webmanifest', content: '{}' },
    { path: 'assets/app-abc123.js', content: 'console.log("ready");' },
  ],
  startUrl: './',
  aliases: ['live.html'],
  statusUpdates: true,
});
```

### 2. Wire the client-side update controller

```ts
import { createPwaUpdateController } from '@lotus/pwa-update';

const updater = createPwaUpdateController({
  registrationReady: navigator.serviceWorker?.register('./sw.js'),
  origin: 'https://wallet.lotus.net',
  aliases: ['/live.html'],
  async beforeUpdate() {
    // Auto-lock sensitive wallet state before promoting and reloading.
    await lockWallet();
  },
});

const unsubscribe = updater.subscribe((state) => {
  if (state.updateReady) {
    showUpdateBanner();
  }
});

await updater.start();

// On user click:
await updater.applyUpdate();

// On teardown:
unsubscribe();
updater.stop();
```

## Scripts

```bash
npm run typecheck
npm run build
npm test
```
