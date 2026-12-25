import { glob, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

if (process.env.LOTUS_PUBLIC_BUILD === '1') {
  const output = new URL('../.output/public/', import.meta.url);
  const origin = 'https://lotus.net';
  const nonDefaultLocales = ['es', 'vi', 'th', 'tl', 'zh', 'ja', 'ko', 'id', 'pt', 'ru', 'fr', 'de', 'hi'];
  const allLocales = ['en', ...nonDefaultLocales];
  const localeSet = new Set(nonDefaultLocales);
  const localizedPaths = new Set([
    '/',
    '/tour/',
    '/why-lotus/',
    '/vision/',
    '/economic-rapture/',
    '/credit-money/',
    '/bitcoin-economics/',
    '/currency-competition/',
    '/get-started/',
    '/software/',
    '/software/vase/',
    '/wallets/',
    '/faq/',
    '/support/',
    '/donate/',
    '/privacy/',
    '/downloads/',
    '/research/',
    '/brand/',
    '/developers/playground/',
  ]);
  const publicSections = new Set([
    'bitcoin-economics', 'brand', 'community', 'credit-money', 'currency-competition', 'developers', 'donate', 'downloads', 'economic-rapture', 'ecosystem', 'faq', 'gameplan', 'get-started', 'guides',
    'history', 'learn', 'legacy', 'privacy', 'rapture', 'research', 'shop', 'software', 'support', 'updates',
    'wallets', 'tour', 'vision', 'why-lotus', 'writing',
  ]);
  const lastmod = new Date().toISOString().slice(0, 10);
  const urls = [];

  for await (const file of glob('**/index.html', { cwd: fileURLToPath(output) })) {
    const parts = file.split('/').slice(0, -1);
    if (parts.length) {
      const first = parts[0];
      if (localeSet.has(first)) {
        const rest = parts.slice(1);
        const basePath = rest.length ? '/' + rest.join('/') + '/' : '/';
        if (!localizedPaths.has(basePath)) continue;
      } else {
        if (!publicSections.has(first)) continue;
        if (first === 'legacy' && parts[1] === 'specs') continue;
      }
    }
    if (parts.some(part => !/^[a-z0-9-]+$/.test(part))) continue;
    const html = await readFile(new URL(file, output), 'utf8');
    const robots = html.match(/<meta\b[^>]*\bname=["']robots["'][^>]*>/gi) ?? [];
    if (robots.some(tag => /\bnoindex\b/i.test(tag))) continue;
    const pathname = parts.length ? '/' + parts.join('/') + '/' : '/';
    urls.push(pathname);
  }

  if (!urls.includes('/')) throw new Error('Public sitemap requires a rendered, indexable homepage.');

  function basePathFor(pathname) {
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length && localeSet.has(parts[0])) {
      const rest = parts.slice(1);
      return rest.length ? '/' + rest.join('/') + '/' : '/';
    }
    return pathname;
  }

  const entries = urls.sort().map((pathname) => {
    const loc = origin + pathname;
    const base = basePathFor(pathname);
    if (!localizedPaths.has(base)) {
      return `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod></url>`;
    }
    const alternates = [
      ...allLocales.map((code) => {
        const href = code === 'en' ? origin + base : `${origin}/${code}${base}`;
        return `    <xhtml:link rel="alternate" hreflang="${code}" href="${href}"/>`;
      }),
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${origin}${base}"/>`,
    ].join('\n');
    return `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n${alternates}\n  </url>`;
  }).join('\n');

  await writeFile(
    new URL('sitemap.xml', output),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries}\n</urlset>\n`,
  );
  console.log(`sitemap: wrote ${urls.length} URLs to sitemap.xml`);
}
