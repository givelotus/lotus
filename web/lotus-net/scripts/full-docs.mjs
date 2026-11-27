import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Keep the protocol team's rendered chapters, diagrams and topic navigation at the same pin as the vectors.
export function publishDocs({ project, revision, source, files, git, vectorSection, escape }) {
  const prefix = source + 'site/'
  const pages = files.filter(file => file.startsWith(prefix) && file.endsWith('.html'))
  const routes = new Set(pages.map(file => file.slice(prefix.length)))
  const directory = '/developers/specs/' + revision.slice(0, 8) + '/library/'
  const dest = path.join(project, 'public', directory)
  const sourcePaths = new Set(git('ls-tree', '-r', '-t', '--full-tree', '--name-only', revision).trim().split('\n'))
  const chapters = []
  for (const file of pages) {
    const route = file.slice(prefix.length)
    const html = git('show', revision + ':' + file)
    const title = html.match(/<title>(.*?) — Lotus V2 Specification<\/title>/)?.[1] ?? route
    const slug = route.replace(/\.html$/, '')
    const output = html.replace(/href="([^"#]+)(#[^"]*)?"/g, (match, href, hash = '') => {
      if (href.startsWith('/') && route.startsWith('research/legacy-v1/')) {
        const legacyRoute = 'research/legacy-v1' + href + '.html'
        if (routes.has(legacyRoute)) return 'href="' + directory + legacyRoute + hash + '"'
      }
      if (/^(?:[a-z]+:|\/)/i.test(href)) return match
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(route), href))
      if (routes.has(target)) return match
      if (target === 'site/index.html' || target === 'README.html') return 'href="' + directory + 'index.html"'
      // Relative paths in the articles refer to the original Markdown source directory.
      const original = path.posix.normalize(path.posix.join(source, target)).replace(/\/$/, '')
      const markdown = original.replace(/\.html$/, '.md')
      if (markdown === source + 'README.md') return 'href="' + directory + 'index.html' + hash + '"'
      const resolved = [original, markdown].find(candidate => sourcePaths.has(candidate))
      if (!resolved) return 'title="Referenced file is unavailable at this revision"'
      return 'href="https://github.com/givelotus/lotus/blob/' + revision + '/' + resolved + hash + '"'
    }).replace('<nav class="nav-body">','<nav class="nav-body"><a class="nav-link" href="/developers/docs/">Browse all documentation</a>')
      .replace('</h1>', () => '</h1>' + vectorSection(slug))
    mkdirSync(path.dirname(path.join(dest, route)), { recursive: true })
    writeFileSync(path.join(dest, route), output)
    const headings = [...html.matchAll(/<h2\b[^>]*>(.*?)<\/h2>/gs)].map(m => m[1].replace(/<[^>]+>/g, ''))
    chapters.push({ title, route, headings })
  }
  // The directory remains usable without JavaScript; filtering progressively narrows it.
  const rows = chapters.map(({ title, route, headings }) =>
    '<li data-terms="' + escape(headings.join(' ')) + '"><a href="' + directory + route + '">' + title + '</a></li>').join('\n')
  const landing = path.join(project, 'public/developers/docs')
  mkdirSync(landing, { recursive: true })
  writeFileSync(path.join(landing, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Protocol documentation · Lotus</title><link rel="stylesheet" href="/spec.css">
<nav><a href="/developers/">Lotus Developers</a> / Documentation</nav>
<main><h1>Protocol documentation</h1><p>Browse the complete reference at source revision <code>${revision.slice(0, 8)}</code>. Each chapter has a contents menu for moving through the specification.</p>
<p><a href="${directory}index.html">Open the specification from the beginning</a> · <a href="${directory}addresses.html#test-vectors">Address test vectors</a> · <a href="${directory}examples/README.html">Smart contract examples</a></p>
<h2>Find a chapter</h2><form role="search" hidden><label for="query">Filter by chapter or section title</label> <input type="search" id="query"></form>
<p role="status"></p><ul id="chapters">${rows}</ul></main><script src="/docs-filter.js" defer></script></html>`)
}
