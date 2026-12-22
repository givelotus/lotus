import { readFile } from 'node:fs/promises';

const HOST = 'lotus.net';
const KEY = 'lotus-xpi-8f3c9b2e4a1d6e7f90c3b1a5';
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;
const ENDPOINT = 'https://api.indexnow.org/indexnow';

const sitemapPath = new URL('../.output/public/sitemap.xml', import.meta.url);
const xml = await readFile(sitemapPath, 'utf8');
const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

if (!urls.length) {
  throw new Error('No <loc> entries found in .output/public/sitemap.xml');
}

const payload = {
  host: HOST,
  key: KEY,
  keyLocation: KEY_LOCATION,
  urlList: urls,
};

const res = await fetch(ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(payload),
});

console.log(`indexnow: submitted ${urls.length} URLs -> HTTP ${res.status} ${res.statusText}`);
if (!res.ok) {
  const text = await res.text().catch(() => '');
  throw new Error(`IndexNow submission failed (${res.status}): ${text}`);
}
