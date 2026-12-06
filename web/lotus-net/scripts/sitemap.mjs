import { glob, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

if (process.env.LOTUS_PUBLIC_BUILD === '1') {
  const output = new URL('../.output/public/', import.meta.url);
  const origin = 'https://lotus.net';
  const publicSections = new Set([
    'community', 'developers', 'downloads', 'economic-rapture', 'ecosystem', 'faq', 'gameplan', 'get-started',
    'history', 'learn', 'legacy', 'rapture', 'research', 'shop', 'updates',
    'wallets', 'why-lotus', 'writing',
  ]);
  const lastmod = new Date().toISOString().slice(0, 10);
  const urls = [];
  for await (const file of glob('**/index.html', { cwd: fileURLToPath(output) })) {
    const parts = file.split('/').slice(0, -1);
    if (parts.length && !publicSections.has(parts[0])) continue;
    if (parts[0] === 'legacy' && parts[1] === 'specs') continue;
    if (parts.some(part => !/^[a-z0-9-]+$/.test(part))) continue;
    const html = await readFile(new URL(file, output), 'utf8');
    const robots = html.match(/<meta\b[^>]*\bname=["']robots["'][^>]*>/gi) ?? [];
    if (robots.some(tag => /\bnoindex\b/i.test(tag))) continue;
    const pathname = parts.length ? '/' + parts.join('/') + '/' : '/';
    urls.push(origin + pathname);
  }
  if (!urls.includes(origin + '/')) throw new Error('Public sitemap requires a rendered, indexable homepage.');
  const entries = urls.sort().map(url => `  <url><loc>${url}</loc><lastmod>${lastmod}</lastmod></url>`).join('\n');
  await writeFile(new URL('sitemap.xml', output),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`);
}
