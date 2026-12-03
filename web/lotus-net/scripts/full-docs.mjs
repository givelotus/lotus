import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { publishReference } from './docs-reference.mjs'
import { publishFullSpec } from './full-spec.mjs'

// Keep the protocol team's rendered chapters, diagrams and topic navigation at the same pin as the vectors.
export function publishDocs({ project, revision, source, files, git, vectorSection, escape }) {
  const prefix = source + 'site/'
  const pages = files.filter(file => file.startsWith(prefix) && file.endsWith('.html'))
  const routes = new Set(pages.map(file => file.slice(prefix.length)))
  const directory = '/developers/specs/library/'
  const dest = path.join(project, 'public', directory)
  const sourcePaths = new Set(git('ls-tree', '-r', '-t', '--full-tree', '--name-only', revision).trim().split('\n'))
  const chapters = []
  const instructionAnchors = new Set()
  for (const file of pages) {
    const route = file.slice(prefix.length)
    const html = git('show', revision + ':' + file)
    const title = html.match(/<title>(.*?) — Lotus V2 Specification<\/title>/)?.[1] ?? route
    const slug = route.replace(/\.html$/, '')
    let output = html.replace(/href="([^"#]+)(#[^"]*)?"/g, (match, href, hash = '') => {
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
    }).replace(' — Lotus V2 Specification</title>', ' — Lotus Specification</title>')
      .replace('</head>', '<link rel="stylesheet" href="/docs-chapter.css"></head>')
      .replace('<nav class="nav-body">', '<nav class="nav-body" aria-label="Protocol chapters"><a class="nav-link" href="/developers/docs/#search">Search documentation</a><a class="nav-link" href="' + directory + 'opcodes.html">Opcode index</a>')
      .replace('class="nav-link active"', 'class="nav-link active" aria-current="page"')
      .replace('</h1>', () => '</h1>' + vectorSection(slug))
    if (route === 'decisions/vm-semantics.html') {
      output = output.replace(/<tr>\s*<td>([0-9a-f]{2})(?:–[0-9a-f]{2})?<\/td>\s*<td>[A-Z0-9][A-Z0-9_n]*<\/td>/g,
        (row, byte) => {
          if (instructionAnchors.has(byte)) throw new Error(`Duplicate VM definition for byte ${byte}`)
          instructionAnchors.add(byte)
          return row.replace('<tr>', `<tr id="instruction-${byte}">`)
        })
    }
    const headings = [...output.matchAll(/<h2\s+id="([^"]+)"[^>]*>(.*?)<\/h2>/gs)]
      .map(([, id, title]) => ({ id, title: title.replace(/<[^>]+>/g, '') }))
    const outline = headings.map(({ id, title }) => `<li><a href="#${escape(id)}">${title}</a></li>`).join('')
    mkdirSync(path.dirname(path.join(dest, route)), { recursive: true })
    writeFileSync(path.join(dest, route), output.replace('</h1>', () => '</h1>' + (outline ?
      `<details class="docs-outline"><summary>On this page</summary><ul>${outline}</ul></details>` : '')))
    chapters.push({ title, route, headings })
  }
  publishFullSpec({ project, directory, dest, revision, escape })
  const registry = git('show', revision + ':' + source + 'tools/opcodes.json')
  publishReference({ project, directory, dest, revision, chapters, registry, instructionAnchors, escape })
}
