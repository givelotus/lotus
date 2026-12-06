import { developerSections } from './developer-sections.mjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const reader = '/developers/docs/spec/'
const origin = 'https://lotus.net'
const optionalSlugs = new Set(['lotus-vm', 'lotus-language', 'open-handle-discovery', 'wallet-deep-links'])
const groups = [
  ['Consensus and validation', [
    'consensus', 'decisions/encoding-and-signatures', 'decisions/commitments-and-state',
    'decisions/header-and-mining', 'decisions/issuance-and-time',
    'decisions/resources-and-parameters', 'header-history-tree', 'validation',
  ]],
  ['Scripts and spending', ['lotus-vm', 'lotus-language', 'decisions/vm-semantics', 'deferred-checks', 'script-abi', 'addresses', 'psbt', 'message-signing']],
  ['Network and wallet integration', ['development-profile', 'peering', 'mempool-reconciliation', 'snowstorm', 'browser-connect', 'open-handle-discovery', 'wallet-deep-links']],
  ['Decisions', ['decisions', 'decisions/history']],
]

const superscripts = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻' }

function cleanOutlineTitle(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/\$([^$]+)\$/g, (_, math) => math
      .replace(/\\(?:text|mathrm|operatorname)\{([^}]*)\}/g, '$1')
      .replace(/\^\{([0-9+-]+)\}/g, (_, exp) => [...exp].map(ch => superscripts[ch] ?? ch).join(''))
      .replace(/[{}]/g, ''))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function chapterId(slug) {
  return 'chapter-' + slug.replaceAll('/', '-')
}

export function publishFullSpec({ project, directory, dest, revision, escape }) {
  const activeGroups = groups.map(([label, slugs]) => [
    label,
    slugs.filter(slug => !optionalSlugs.has(slug) || existsSync(path.join(dest, slug + '.html'))),
  ])
  const chapters = new Map(activeGroups.flatMap(([, slugs]) => slugs.map(slug => {
    const route = slug + '.html'
    const html = readFileSync(path.join(dest, route), 'utf8')
    const article = html.match(/<article>([\s\S]*?)<\/article>/)?.[1]
    const title = article?.match(/<h1\b[^>]*>(.*?)<\/h1>/s)?.[1]
    if (!title) throw new Error('Missing rendered specification chapter ' + route)
    const ids = new Set([...article.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id))
    return [route, { slug, route, id: chapterId(slug), article, title, ids }]
  })))

  function readerLink(href, route) {
    const decoded = href.replaceAll('&amp;', '&')
    if (/^(?:[a-z]+:|\/\/)/i.test(decoded)) return decoded
    const url = new URL(decoded, origin + directory + route)
    const target = chapters.get(url.pathname.slice(directory.length))
    const fragment = url.hash.slice(1)
    if (url.pathname.startsWith(directory) && target && !url.search &&
        (!fragment || target.ids.has(fragment))) {
      return '#' + target.id + (fragment ? '--' + fragment : '')
    }
    return url.pathname + url.search + url.hash
  }

  function renderChapter({ article, id, route }) {
    return article
      .replace(/\s(href|src)="([^"]+)"/g, (_, attribute, value) =>
        ' ' + attribute + '="' + escape(readerLink(value, route)) + '"')
      .replace(/\sid="([^"]+)"/g, (_, value) => ' id="' + id + '--' + value + '"')
      .replace(/<(\/?h)([1-5])\b/g, (_, tag, level) => '<' + tag + (Number(level) + 1))
  }

  const outline = activeGroups.map(([label, slugs]) =>
    `<div class="chapter-group"><strong>${escape(label)}</strong><ul>${slugs.map(slug => {
      const { id, title } = chapters.get(slug + '.html')
      return `<li><a href="#${id}">${cleanOutlineTitle(title)}</a></li>`
    }).join('')}</ul></div>`).join('')
  const contents = [...chapters.values()].map(chapter =>
    `<article id="${chapter.id}" class="spec-chapter">
${renderChapter(chapter)}
<p class="spec-source"><a href="${directory + chapter.route}">Open chapter separately</a> · <a href="https://github.com/givelotus/lotus/blob/${revision}/docs/lotus-v2/${chapter.slug}.md">View chapter source</a></p>
</article>`).join('\n')

  const output = path.join(project, 'public', reader)
  mkdirSync(output, { recursive: true })
  writeFileSync(path.join(output, 'index.html'), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lotus protocol specification · Lotus Developers</title>
<meta name="description" content="Read the Lotus protocol specification, including consensus, validation, script semantics, wallet integration, and conformance vectors.">
<link rel="canonical" href="${origin + reader}">
<link rel="icon" href="/assets/lotus-icon.png">
<link rel="stylesheet" href="/docs-reference.css">
<link rel="stylesheet" href="/full-spec.css">
<link rel="stylesheet" href="/developer-sections.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css" integrity="sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV" crossorigin="anonymous">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js" integrity="sha384-XjKyOOlGwcjNTAIQHIpgOno0Hl1YQqzUOEleOLALmuqehneUG+vnGctmUb0ZY0l8" crossorigin="anonymous"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js" integrity="sha384-+VBxd3r6XgURycqtZ117nYw44OOcIax56Z4dCRWbxyPt0Koah1uHoK0o4+/RRE05" crossorigin="anonymous"></script>
<script type="module" src="/full-spec.js"></script>
</head>
<body class="spec-reader">
<a class="skip" href="#content">Skip to content</a>
<header class="masthead"><nav aria-label="Lotus developer navigation">
<a href="/"><img src="/assets/lotus-icon.png" alt="" width="28" height="28"> Lotus</a>
<a href="/developers/">Developers</a>
<a href="${directory}opcodes.html">Opcode index</a>
</nav></header>
<div class="spec-layout">
<aside class="spec-rail">
<nav aria-label="Specification chapters">${outline}</nav>
</aside>
<main id="content" tabindex="-1">
${developerSections(reader)}
<p class="revision">Development draft · <a href="https://github.com/givelotus/lotus/tree/${revision}/docs/lotus-v2"><code>${revision.slice(0, 8)}</code></a></p>
<h1>Lotus protocol specification</h1>
<p class="lead">Consensus rules, script semantics, network messages, and wallet formats from the same pinned revision. Chapter status notes describe what each document specifies.</p>
<p><a href="/developers/specs/vectors/index.json">Conformance vectors</a></p>
<details class="spec-mobile-outline"><summary>Specification chapters</summary><nav aria-label="Specification chapters">${outline}</nav></details>
${contents}
</main>
</div>
</body>
</html>
`)
  const legacyDir = path.join(project, 'public/developers/docs/lotus-v2')
  mkdirSync(legacyDir, { recursive: true })
  writeFileSync(path.join(legacyDir, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${reader}"><link rel="canonical" href="${origin + reader}"><title>Lotus protocol specification · Lotus Developers</title><p>Moved to <a href="${reader}">${reader}</a>.</p></html>
`)
}
