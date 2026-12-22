// Turns the Nuxt static output (.output/public) into the Explorer's embedded
// web UI directory (webui/), served by the Go explorer/stats binary and by
// server.mjs. Run after `nuxt generate`.
//
// - Moves Nuxt's inline boot script into a same-origin file, because the
//   Explorer CSP is `script-src 'self'` (no inline scripts).
// - Adds the runtime-config markers the servers rewrite in index.html.
//   `data-networks` and `data-network-base` are filled only by a server that
//   serves several networks on one host (stats/networks.go).
// - Copies dist/network-profiles.json (from build:public-testnet) if present.
import { createHash } from 'node:crypto';
import { cp, readFile, rm, writeFile, access, mkdir, copyFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const source = new URL('.output/public/', root);
const target = new URL(process.env.EXPLORER_WEBUI_DIR ? process.env.EXPLORER_WEBUI_DIR.replace(/\/?$/, '/') : 'webui/', root);

export const BODY_MARKERS = 'data-watch-scope="" data-watch-hrp="" data-watch-branch-domain="" data-hash-order="" data-daily-stats="" data-live-traffic="" data-networks="" data-network-base=""';
export const BOOT_MARKERS = '<div id="explorer-boot" hidden><p class="network-label">LOTUS EXPLORER</p>' +
  '<div aria-label="Network" hidden></div><form id="connect"></form></div>';

/** Pure transform of Nuxt's SPA shell; returns the new HTML and extracted scripts. */
export function finalizeIndexHtml(html) {
  const scripts = [];
  let out = html.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g, (whole, attrs = '', body) => {
    if (/\ssrc=/.test(attrs) || /type=["']application\/json["']/.test(attrs) || !body.trim()) return whole;
    const name = 'explorer-boot-' + createHash('sha256').update(body).digest('hex').slice(0, 12) + '.js';
    scripts.push({ name, body });
    const kept = attrs.replace(/\stype=["']text\/javascript["']/, '');
    return `<script${kept} src="/_nuxt/${name}"></script>`;
  });
  if (/<style[\s>]/i.test(out)) throw new Error('Inline <style> would violate the Explorer CSP (style-src \'self\').');
  if (/\son[a-z]+=/i.test(out)) throw new Error('Inline event handlers would violate the Explorer CSP.');
  if (out.indexOf('LOTUS EXPLORER') >= 0) throw new Error('Network label marker already present.');
  out = out.replace(/<body([^>]*)>/i, (whole, attrs) => {
    const merged = /data-watch-scope=/.test(attrs) ? attrs : attrs + ' ' + BODY_MARKERS;
    return `<body${merged}>` + BOOT_MARKERS;
  });
  if (!out.includes(BOOT_MARKERS)) throw new Error('Could not inject Explorer boot markers into index.html.');
  return { html: out, scripts };
}

async function exists(url) {
  try { await access(url); return true; } catch { return false; }
}

async function main() {
  if (!await exists(new URL('index.html', source))) throw new Error('Run `nuxt generate` first (.output/public/index.html missing).');
  await rm(target, { recursive: true, force: true });
  await cp(source, target, { recursive: true });
  for (const extra of ['200.html', '404.html']) await rm(new URL(extra, target), { force: true });
  const { html, scripts } = finalizeIndexHtml(await readFile(new URL('index.html', target), 'utf8'));
  await mkdir(new URL('_nuxt/', target), { recursive: true });
  for (const { name, body } of scripts) await writeFile(new URL('_nuxt/' + name, target), body);
  await writeFile(new URL('index.html', target), html);
  const profiles = new URL('dist/network-profiles.json', root);
  if (await exists(profiles)) {
    await mkdir(new URL('dist/', target), { recursive: true });
    await copyFile(profiles, new URL('dist/network-profiles.json', target));
  }
  console.log(`webui ready: ${target.pathname} (${scripts.length} boot script(s) externalized)`);
}

if (import.meta.url === new URL(process.argv[1], 'file://').href) {
  await main();
}
