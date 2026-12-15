import { developerSections } from './developer-sections.mjs'
import { assetHref } from './asset-href.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const reader = '/developers/docs/spec/'
const origin = 'https://lotus.net'
const specBase = '/developers/specs/'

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

export function publishFullSpec({ project, revision, chapters: pages, escape }) {
  const chapters = new Map(pages.map(page => {
    const id = page.slug ? chapterId(page.slug) : 'chapter-overview'
    const ids = new Set([...page.article.matchAll(/\sid="([^"]+)"/g)].map(([, value]) => value))
    return [page.route, { ...page, id, ids }]
  }))
  const groups = []
  for (const page of pages) {
    let group = groups.find(([label]) => label === page.group)
    if (!group) groups.push(group = [page.group, []])
    group[1].push(page.route)
  }

  function readerLink(href) {
    const decoded = href.replaceAll('&amp;', '&')
    if (/^(?:[a-z]+:|\/\/)/i.test(decoded) || decoded.startsWith('#')) return decoded
    const url = new URL(decoded, origin + specBase)
    const target = chapters.get(url.pathname)
    const fragment = url.hash.slice(1)
    if (target && !url.search && (!fragment || target.ids.has(fragment))) {
      return '#' + target.id + (fragment ? '--' + fragment : '')
    }
    return url.pathname + url.search + url.hash
  }

  function renderChapter({ article, id }) {
    return article
      .replace(/\s(href|src)="([^"]+)"/g, (_, attribute, value) =>
        ' ' + attribute + '="' + escape(value.startsWith('#') ? '#' + id + '--' + value.slice(1) : readerLink(value)) + '"')
      .replace(/\sid="([^"]+)"/g, (_, value) => ' id="' + id + '--' + value + '"')
      .replace(/<(\/?h)([1-5])\b/g, (_, tag, level) => '<' + tag + (Number(level) + 1))
  }

  const outline = groups.map(([label, routes]) =>
    `<div class="chapter-group"><strong>${escape(label)}</strong><ul>${routes.map(route => {
      const { id, title } = chapters.get(route)
      return `<li><a href="#${id}">${escape(cleanOutlineTitle(title))}</a></li>`
    }).join('')}</ul></div>`).join('')
  const contents = [...chapters.values()].map(chapter =>
    `<article id="${chapter.id}" class="spec-chapter">
${renderChapter(chapter)}
<p class="spec-source"><a href="${chapter.route}">Open chapter separately</a> · <a href="${escape(chapter.source)}">View chapter source</a></p>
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
<link rel="stylesheet" href="${assetHref('/docs-reference.css')}">
<link rel="stylesheet" href="${assetHref('/full-spec.css')}">
<link rel="stylesheet" href="${assetHref('/developer-sections.css')}">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css" integrity="sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV" crossorigin="anonymous">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js" integrity="sha384-XjKyOOlGwcjNTAIQHIpgOno0Hl1YQqzUOEleOLALmuqehneUG+vnGctmUb0ZY0l8" crossorigin="anonymous"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js" integrity="sha384-+VBxd3r6XgURycqtZ117nYw44OOcIax56Z4dCRWbxyPt0Koah1uHoK0o4+/RRE05" crossorigin="anonymous"></script>
<script type="module" src="${assetHref('/full-spec.js')}"></script>
</head>
<body class="spec-reader">
<a class="skip" href="#content">Skip to content</a>
<header class="masthead"><nav aria-label="Lotus developer navigation">
<a href="/"><img src="/assets/lotus-icon.png" alt="" width="28" height="28"> Lotus</a>
<a href="/developers/">Developers</a>
<a href="/developers/docs/opcodes/">Opcode index</a>
</nav></header>
<div class="spec-layout">
<aside class="spec-rail">
<nav aria-label="Specification chapters">${outline}</nav>
</aside>
<main id="content" tabindex="-1">
${developerSections(reader)}
<p class="revision">Built from <a href="https://github.com/givelotus/lotus/tree/${revision}/docs/lotus"><code>${revision.slice(0, 8)}</code></a></p>
<h1>Lotus protocol specification</h1>
<p class="lead">Every page of the Lotus specification on one page: serialization, transactions, scripts, costs, blocks, monetary rules, state, networking and the formats applications use.</p>
<p><a href="/developers/specs/vectors/index.json">Conformance vectors</a></p>
<details class="spec-mobile-outline"><summary>Specification chapters</summary><nav aria-label="Specification chapters">${outline}</nav></details>
${contents}
</main>
</div>
</body>
</html>
`)
}
