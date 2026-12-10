import { copyFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const outDir = resolve(process.env.VASE_LIVE_OUT_DIR ?? 'dist-live');

// 1. Copy Pages Advanced Mode worker + routes manifest
await copyFile(resolve('edge/_worker.js'), resolve(outDir, '_worker.js'));
await copyFile(resolve('edge/_routes.json'), resolve(outDir, '_routes.json'));

// 2. Write Safari-safe _headers for Cloudflare Pages static assets
const headers = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer

/
  Cache-Control: no-cache

/index.html
  Cache-Control: no-cache

/sw.js
  Cache-Control: no-cache
  Content-Type: application/javascript; charset=utf-8

/wallet.webmanifest
  Cache-Control: no-cache
  Content-Type: application/manifest+json; charset=utf-8

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
await writeFile(resolve(outDir, '_headers'), headers, 'utf8');
console.log(`Staged Cloudflare Pages edge worker, _routes.json, and _headers into ${outDir}`);
