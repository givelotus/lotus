import { execFileSync } from 'node:child_process'
import { assetHref } from './asset-href.mjs'
import { checkEscaping } from './check-escaping.mjs'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { publishVectors } from './spec-vectors.mjs'
import { publishDocs } from './full-docs.mjs'
import MarkdownIt from 'markdown-it'
import catalog from '../app/data/tooling.json' with { type: 'json' }
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' }
import GithubSlugger from 'github-slugger'

// The published specification, in reading order. Each entry is one page; the sidebar,
// the previous/next links, the full reader and the documentation index all follow this list.
// `file` is relative to docs/lotus/ in the tree being built; `slug` '' is the index page.
export const specPages = [
  { group: 'Protocol', slug: '', file: 'README.md', label: 'Overview' },
  { group: 'Protocol', slug: 'serialization', file: 'serialization.md', label: 'Serialization formats' },
  { group: 'Protocol', slug: 'transactions', file: 'transactions.md', label: 'Transactions' },
  { group: 'Protocol', slug: 'scripts', file: 'scripts.md', label: 'Scripts and opcodes' },
  { group: 'Protocol', slug: 'costs-and-fees', file: 'costs-and-fees.md', label: 'Costs and fees' },
  { group: 'Protocol', slug: 'blocks', file: 'blocks.md', label: 'Blocks, headers and proof of work' },
  { group: 'Protocol', slug: 'monetary', file: 'monetary.md', label: 'Monetary rules' },
  { group: 'Protocol', slug: 'state', file: 'state.md', label: 'State and commitments' },
  { group: 'Protocol', slug: 'addresses', file: 'addresses.md', label: 'Addresses' },
  { group: 'Protocol', slug: 'tokens', file: 'tokens.md', label: 'Tokens' },
  { group: 'Protocol', slug: 'snowstorm', file: 'snowstorm.md', label: 'Snowstorm™' },
  // Frozen by the node's Snowstorm tests: published as its normative span, with its own § numbers.
  { group: 'Protocol', slug: 'networking', file: 'networking.md', label: 'Networking and sync' },
  { group: 'Protocol', slug: 'network-parameters', file: 'network-parameters.md', label: 'Network parameters' },
  { group: 'Building on Lotus', slug: 'lotus-language', file: 'lotus-language.md', label: 'Lotus language' },
  { group: 'Building on Lotus', slug: 'script-abi', file: 'script-abi.md', label: 'Script ABI' },
  { group: 'Building on Lotus', slug: 'psbt', file: 'psbt.md', label: 'Partially signed transactions' },
  { group: 'Building on Lotus', slug: 'message-signing', file: 'message-signing.md', label: 'Message signing' },
  { group: 'Building on Lotus', slug: 'mining-pool', file: 'mining-pool.md', label: 'Mining' },
  { group: 'Building on Lotus', slug: 'explorer-api', file: 'explorer-api.md', label: 'Explorer API' },
  { group: 'Building on Lotus', slug: 'browser-connect', file: 'browser-connect.md', label: 'Browser Connect' },
  { group: 'Building on Lotus', slug: 'wallet-deep-links', file: 'wallet-deep-links.md', label: 'Wallet deep links' },
  { group: 'Building on Lotus', slug: 'recovery-codes', file: 'recovery-codes.md', label: 'Recovery codes' },
  { group: 'Building on Lotus', slug: 'open-handle-discovery', file: 'open-handle-discovery.md', label: 'Open handle discovery' },
  { group: 'Conformance', slug: 'conformance', file: 'conformance.md', label: 'Conformance tests' },
]

const project = fileURLToPath(new URL('../', import.meta.url))
const repo = path.resolve(project, '../..')
const base = '/developers/specs/'
const docsDir = 'docs/lotus/'

// The revision the site is built from, used only for "view source" links.
export function buildRevision(env = process.env, cwd = repo) {
  for (const name of ['BUILD_VCS_NUMBER', 'GITHUB_SHA', 'CF_PAGES_COMMIT_SHA']) {
    if (/^[0-9a-f]{40}$/.test(env[name] ?? '')) return env[name]
  }
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (/^[0-9a-f]{40}$/.test(head)) return head
  } catch { /* Not in a git checkout or git unavailable; fall back to 'main'. */ }
  return 'main'
}

// Read a file of the tree being built. A missing file is fatal: the site must never publish
// an older copy of the specification in place of the one in this commit.
function readTree(root, file) {
  const abs = path.join(root, file)
  if (!existsSync(abs)) throw new Error(`Published specification file is missing from the tree: ${file}`)
  return readFileSync(abs, 'utf8')
}

// Links inside frozen text that name a page or heading since folded into a topic page.
const frozenLinks = new Map([
  ['docs/lotus/peering.md#estimated-network-size-netsize-as-built', 'docs/lotus/networking.md#estimated-network-size-netsize'],
])

const routeOf = page => base + (page.slug ? page.slug + '/' : '')
const md = new MarkdownIt({ html: true })
const esc = md.utils.escapeHtml
let sdkTabGroupSeq = 0
function enhanceSdkTabs(html) {
  return html.replace(/<!--\s*sdk-tabs:start\s*-->([\s\S]*?)<!--\s*sdk-tabs:end\s*-->/g, (_, inner) => {
    const sections = []
    const headingRe = /<h4[^>]*>([\s\S]*?)<\/h4>\s*(<pre[\s\S]*?<\/pre>)/g
    let match
    while ((match = headingRe.exec(inner)) !== null) {
      sections.push({ label: match[1].replace(/<[^>]+>/g, '').trim(), codeHtml: match[2] })
    }
    if (!sections.length) return inner
    const groupId = `sdk-tabs-${++sdkTabGroupSeq}`
    const tabs = sections.map((s, idx) => {
      const tabId = `${groupId}-tab-${idx}`
      const panelId = `${groupId}-panel-${idx}`
      const selected = idx === 0 ? 'true' : 'false'
      const tabindex = idx === 0 ? '0' : '-1'
      return `<button type="button" class="sdk-tab" role="tab" id="${tabId}" aria-controls="${panelId}" aria-selected="${selected}" tabindex="${tabindex}">${esc(s.label)}</button>`
    }).join('')
    const panels = sections.map((s, idx) => {
      const tabId = `${groupId}-tab-${idx}`
      const panelId = `${groupId}-panel-${idx}`
      return `<div class="sdk-tabpanel" role="tabpanel" id="${panelId}" aria-labelledby="${tabId}" data-sdk-index="${idx}"><h4 class="sdk-tabpanel-heading">${esc(s.label)}</h4>${s.codeHtml}</div>`
    }).join('')
    return `<div class="sdk-tabs" data-sdk-tabs><div class="sdk-tablist" role="tablist" aria-label="SDK language">${tabs}</div>${panels}</div>`
  })
}
const sdkTabsScript = `<script>(function(){document.querySelectorAll('[data-sdk-tabs]').forEach(function(root){var tabs=Array.prototype.slice.call(root.querySelectorAll('[role="tab"]'));var panels=Array.prototype.slice.call(root.querySelectorAll('[role="tabpanel"]'));if(!tabs.length||tabs.length!==panels.length)return;function activate(idx){tabs.forEach(function(t,i){var on=i===idx;t.setAttribute('aria-selected',on?'true':'false');t.setAttribute('tabindex',on?'0':'-1');panels[i].hidden=!on});}root.setAttribute('data-enhanced','true');activate(0);tabs.forEach(function(tab,idx){tab.addEventListener('click',function(){activate(idx)});tab.addEventListener('keydown',function(e){var next=null;if(e.key==='ArrowRight')next=(idx+1)%tabs.length;else if(e.key==='ArrowLeft')next=(idx-1+tabs.length)%tabs.length;else if(e.key==='Home')next=0;else if(e.key==='End')next=tabs.length-1;if(next!==null){e.preventDefault();activate(next);tabs[next].focus()}});});});})();</script>`
function isEscaped(text, index) {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}
function renderMarkdown(markdown, env) {
  const mathTokens = []
  let out = ''
  let i = 0
  const n = markdown.length
  while (i < n) {
    // Skip fenced code blocks (``` or ~~~) at start of line
    if (i === 0 || markdown[i - 1] === '\n') {
      const fenceMatch = markdown.slice(i).match(/^ {0,3}(`{3,}|~{3,})/)
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0]
        const fenceLen = fenceMatch[1].length
        const lineEnd = markdown.indexOf('\n', i)
        if (lineEnd === -1) {
          out += markdown.slice(i)
          break
        }
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`, 'm')
        const rest = markdown.slice(lineEnd + 1)
        const closeMatch = closeRe.exec(rest)
        if (closeMatch) {
          const closeEnd = lineEnd + 1 + closeMatch.index + closeMatch[0].length
          out += markdown.slice(i, closeEnd)
          i = closeEnd
        } else {
          out += markdown.slice(i)
          break
        }
        continue
      }
    }
    // Skip inline code spans (`...`)
    if (markdown[i] === '`') {
      let tickEnd = i
      while (tickEnd < n && markdown[tickEnd] === '`') tickEnd++
      const ticks = markdown.slice(i, tickEnd)
      let search = tickEnd
      let found = -1
      while (search < n) {
        const idx = markdown.indexOf(ticks, search)
        if (idx === -1) break
        if (markdown[idx - 1] !== '`' && markdown[idx + ticks.length] !== '`') {
          found = idx + ticks.length
          break
        }
        search = idx + 1
      }
      if (found !== -1) {
        out += markdown.slice(i, found)
        i = found
      } else {
        out += ticks
        i = tickEnd
      }
      continue
    }
    // Protect $$...$$ display math and $...$ inline math
    if (markdown[i] === '$' && !isEscaped(markdown, i)) {
      if (markdown[i + 1] === '$') {
        let search = i + 2
        let found = -1
        while (search < n) {
          const idx = markdown.indexOf('$$', search)
          if (idx === -1) break
          if (!isEscaped(markdown, idx)) {
            found = idx + 2
            break
          }
          search = idx + 2
        }
        if (found !== -1) {
          const tokenIndex = mathTokens.length
          mathTokens.push(markdown.slice(i, found))
          out += `KATEXMATHPLACEHOLDER${tokenIndex}END`
          i = found
          continue
        }
      } else if (i + 1 < n && !/\s/.test(markdown[i + 1])) {
        let search = i + 1
        let found = -1
        while (search < n) {
          if (markdown[search] === '\n' && markdown[search + 1] === '\n') break
          if (markdown[search] === '$' && !isEscaped(markdown, search)) {
            if (!/\s/.test(markdown[search - 1]) && markdown[search + 1] !== '$') {
              found = search + 1
              break
            }
          }
          search++
        }
        if (found !== -1) {
          const tokenIndex = mathTokens.length
          mathTokens.push(markdown.slice(i, found))
          out += `KATEXMATHPLACEHOLDER${tokenIndex}END`
          i = found
          continue
        }
      }
    }
    out += markdown[i]
    i++
  }
  const rendered = md.render(out, env)
  return enhanceSdkTabs(rendered.replace(/KATEXMATHPLACEHOLDER(\d+)END/g, (_, idx) => esc(mathTokens[Number(idx)])))
}
md.renderer.rules.table_open = (tokens, index, options, env, self) =>
  '<div class="table-scroll">' + self.renderToken(tokens, index, options)
md.renderer.rules.table_close = (tokens, index, options, env, self) =>
  self.renderToken(tokens, index, options) + '</div>'
md.renderer.rules.heading_open = (tokens, index, options, env, self) => {
  const title = tokens[index + 1].children.map(t => t.content).join('')
  tokens[index].attrSet('id', env.slugger.slug(title))
  return self.renderToken(tokens, index, options)
}
md.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index]
  const href = token.attrGet('href')
  if (href && !/^(?:#|[a-z]+:|\/\/)/i.test(href)) {
    let url = new URL(href, 'https://source.invalid/' + env.file)
    const moved = frozenLinks.get(decodeURIComponent(url.pathname.slice(1)) + url.hash)
    if (moved) url = new URL(moved, 'https://source.invalid/')
    const file = decodeURIComponent(url.pathname.slice(1))
    const route = env.routes.get(file)
    token.attrSet('href', (route ?? env.blob + file) + url.search + url.hash)
  }
  return self.renderToken(tokens, index, options)
}
const katexHead = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css" integrity="sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV" crossorigin="anonymous">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js" integrity="sha384-XjKyOOlGwcjNTAIQHIpgOno0Hl1YQqzUOEleOLALmuqehneUG+vnGctmUb0ZY0l8" crossorigin="anonymous"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js" integrity="sha384-+VBxd3r6XgURycqtZ117nYw44OOcIax56Z4dCRWbxyPt0Koah1uHoK0o4+/RRE05" crossorigin="anonymous" onload="renderMathInElement(document.body, {delimiters: [{left: '$$', right: '$$', display: true}, {left: '$', right: '$', display: false}]});"></script>`
const siteOrigin = 'https://lotus.net'
const shareImage = siteOrigin + '/assets/lotus-share-card.png'
const tableScrollStyle = '<style>.table-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%;margin:1.25rem 0}.table-scroll>table{display:table;width:100%;max-width:none;overflow:visible}</style>'
function extractDescription(markdown, fallback) {
  const plain = markdown
    .replace(/^---[\s\S]*?---\n/, '')
    .replace(/```[\s\S]*?```/g, '')
    .split(/\n{2,}/)
    .map(p => p.trim())
    .find(p => p && !/^([#>*|-]|<)/.test(p))
  if (!plain) return fallback
  const cleaned = plain
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return fallback
  return cleaned.length > 160 ? cleaned.slice(0, 157).replace(/\s+\S*$/, '') + '…' : cleaned
}
function specHead({ fullTitle, description, canonicalPath }) {
  const canonicalUrl = siteOrigin + canonicalPath
  return `<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonicalUrl)}">
<meta property="og:site_name" content="Lotus">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonicalUrl)}">
<meta property="og:image" content="${esc(shareImage)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(fullTitle)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(shareImage)}">
<link rel="icon" href="/assets/lotus-icon.png">
${katexHead}
<link rel="stylesheet" href="${assetHref('/spec.css')}">
${tableScrollStyle}`
}
const stripTags = html => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
// Heading and page titles are kept as plain text, decoded once from the rendered HTML, and every
// place that shows one escapes it once: the sidebar, the menu, the pager, <title>, the reader.
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const decodeEntities = text => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (whole, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : entities[name.toLowerCase()] ?? whole)
export const plainText = html => decodeEntities(stripTags(html))

// Number the page's h2 and h3 headings (page n: n.1, n.1.1, ...) and collect them for the tree.
// The page must have exactly one h1, no skipped heading levels and no repeated id.
export function structure(html, number, file) {
  const problems = []
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map(m => Number(m[1]))
  if (levels.filter(level => level === 1).length !== 1) problems.push(`${file}: needs exactly one h1, has ${levels.filter(level => level === 1).length}`)
  if (levels[0] !== 1) problems.push(`${file}: the first heading is not the h1`)
  levels.forEach((level, i) => {
    if (i && level > levels[i - 1] + 1) problems.push(`${file}: heading level skips from h${levels[i - 1]} to h${level}`)
  })
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`${file}: duplicate anchor #${id}`)
  if (problems.length) throw new Error('Specification structure:\n' + problems.join('\n'))
  // One scheme on every page: a heading shows "<page>.<section>". A page whose h2 headings mostly
  // carry their own numbers ("2.2 ", "§6.11 ", "A.1 ") cites them in its text, so its section paths
  // are taken from those numbers (source 6.8 on page 15 shows as 15.6.8) and its citations are
  // rewritten to match; any other page is counted. The source number leaves the displayed text.
  // Anchors are unchanged: they were made from the source text.
  const h2s = [...html.matchAll(/<h2 id="[^"]+">([\s\S]*?)<\/h2>/g)].map(m => stripTags(m[1]))
  const selfNumbered = h2s.length > 0 && h2s.filter(text => handNumber.test(text)).length * 2 > h2s.length
  const headings = []
  const notes = []
  const byPath = new Map()
  let h2 = 0
  let h3 = 0
  let parent = ''
  const last = new Map()
  const body = html.replace(/<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g, (_, level, id, inner) => {
    if (level === '2') { h2++; h3 = 0 } else h3++
    const own = inner.match(handNumber)
    const text = sentenceCase(own ? inner.slice(own[0].length) : inner)
    let path
    if (selfNumbered) {
      const scope = level === '2' ? '' : parent
      path = own ? own[0].trim().replace(/^§ ?/, '').replace(/\.$/, '') : null
      if (!path) {
        const prev = last.get(scope + '/' + level)
        const tail = prev ? Number(prev.split('.').at(-1)) + 1 : 1
        path = (scope ? scope + '.' : '') + (Number.isFinite(tail) ? tail : 1)
        notes.push(`${file}: "${plainText(text)}" has no source number; shown as ${path}`)
      }
      if (byPath.has(path)) notes.push(`${file}: source number ${path} repeats`)
      if (level === '2') parent = path
      last.set((level === '2' ? '' : parent) + '/' + level, path)
    } else path = level === '2' ? `${h2}` : `${h2}.${h3}`
    const label = number ? `${number}.${path}` : ''
    if (!byPath.has(path)) byPath.set(path, { id, label })
    headings.push({ level: Number(level), id, title: plainText(text), number: label })
    return `<h${level} id="${id}">${label ? `<span class="secno">${label}</span> ` : ''}${text}</h${level}>`
  })
  if (!selfNumbered) return { body, headings, selfNumbered, notes }
  return { body: citeSections(body, byPath, number, file), headings, selfNumbered, notes }
}
const handNumber = /^(?:§ ?)?(?:(?:\d+|[A-Z])(?:\.\d+)+\.?|\d+\.?)\s+/

// ALL-CAPS heading text reads as sentence case; acronyms, identifiers and code stay as written.
const acronyms = new Set(['API', 'BCH', 'DNS', 'FINAL', 'GF', 'HTTP', 'HTTPS', 'IBLT', 'ID', 'IDS', 'JSON', 'K', 'NFT', 'P2P', 'POLL', 'PSBT', 'RPC', 'SDK', 'TXID', 'URL', 'VM', 'XPI'])
export function sentenceCase(html) {
  const words = stripTags(html.replace(/<code>[\s\S]*?<\/code>/g, ''))
  if (!/[A-Z]{2}/.test(words) || /[a-z]/.test(words)) return html
  let first = true
  return html.split(/(<code>[\s\S]*?<\/code>|<[^>]+>)/).map(part => {
    if (part.startsWith('<')) return part
    return part.replace(/[A-Za-z][A-Za-z0-9']*/g, word => {
      const keep = acronyms.has(word)
      const out = keep ? word : first ? word[0] + word.slice(1).toLowerCase() : word.toLowerCase()
      first = false
      return out
    })
  }).join('')
}

// In a self-numbered page, "§6.8", "§7.3–7.5" and "§5.4, §6.11" become links that show the
// displayed number ("§15.6.8"). A citation of a section the page does not have fails the build.
// Code, links and citations of other documents ("RFC 4648 §5") are left alone.
export function citeSections(html, byPath, number, file) {
  const missing = []
  let skip = 0
  const out = html.split(/(<[^>]+>)/).map(part => {
    if (part.startsWith('<')) {
      const tag = part.match(/^<(\/?)(code|pre|a)\b/)
      if (tag) skip += tag[1] ? -1 : 1
      return part
    }
    if (skip) return part
    return part.replace(/(^|[^\w§])(§§? ?)(\d+(?:\.\d+)*)((?:\s*(?:–|-|to)\s*\d+(?:\.\d+)*)?)/g, (whole, lead, mark, a, range, offset, text) => {
      if (/(?:RFC|BIP|ISO|FIPS|SP)[\s-]?[\d.-]+\s*$/i.test(text.slice(0, offset + lead.length))) return whole
      const link = path => {
        const target = byPath.get(path)
        if (!target) { missing.push(`${file}: §${path} names no section of this page`); return path }
        return `<a href="#${target.id}">${target.label}</a>`
      }
      const second = range.match(/\d+(?:\.\d+)*$/)?.[0]
      return lead + '§' + link(a) + (second ? range.slice(0, range.length - second.length) + link(second) : '')
    })
  }).join('')
  if (missing.length) throw new Error('Section citations:\n' + missing.join('\n'))
  return out
}

function tree(pages, current, where) {
  const groups = []
  for (const page of pages) {
    let group = groups.find(g => g.name === page.group)
    if (!group) groups.push(group = { name: page.group, pages: [] })
    group.pages.push(page)
  }
  const label = (number, text) => (number ? `<span class="secno">${number}</span> ` : '') + esc(text)
  const branch = page => {
    const sections = []
    for (const heading of page.headings) {
      if (heading.level === 2) sections.push({ ...heading, children: [] })
      else sections.at(-1)?.children.push(heading)
    }
    const link = heading => `<a href="${page.route}#${esc(heading.id)}">${label(heading.number, heading.title)}</a>`
    const list = sections.map(section => `<li>${link(section)}${section.children.length ? `<ul>${section.children.map(child => `<li>${link(child)}</li>`).join('')}</ul>` : ''}</li>`).join('')
    const top = `<a href="${page.route}"${page === current ? ' aria-current="page"' : ''}>${label(page.number, page.label)}</a>`
    return list
      ? `<li><details${page === current ? ' open' : ''}><summary>${top}</summary><ul>${list}</ul></details></li>`
      : `<li class="spec-leaf">${top}</li>`
  }
  return `<nav class="spec-nav" aria-label="Specification">${groups.map((group, n) => `<p class="spec-nav-label" id="spec-nav-${where}-${n}">${esc(group.name)}</p>
<ul class="spec-tree" aria-labelledby="spec-nav-${where}-${n}">${group.pages.map(branch).join('')}</ul>`).join('\n')}</nav>`
}

function pager(pages, index) {
  const prev = pages[index - 1]
  const next = pages[index + 1]
  return `<nav class="spec-pager" aria-label="Previous and next pages">${prev ? `<a rel="prev" href="${prev.route}"><small>Previous</small>${esc(prev.label)}</a>` : '<span></span>'}${next ? `<a rel="next" href="${next.route}"><small>Next</small>${esc(next.label)}</a>` : ''}</nav>`
}

// Highlight the heading being read in the sidebar tree. The tree works without it.
const scrollSpy = `<script>(function(){
var links={};
document.querySelectorAll('.spec-nav a[href*="#"]').forEach(function(a){if(a.pathname!==location.pathname)return;var id=decodeURIComponent(a.hash.slice(1));(links[id]=links[id]||[]).push(a)});
var heads=[].slice.call(document.querySelectorAll('.spec-article h2[id],.spec-article h3[id]')).filter(function(h){return links[h.id]});
if(!heads.length)return;
var on=[],queued=false;
function mark(){queued=false;var line=window.innerHeight*0.25,current=null;for(var i=0;i<heads.length;i++){if(heads[i].getBoundingClientRect().top<=line)current=heads[i];else break}
var next=current?links[current.id]:[];if(next===on)return;on.forEach(function(a){a.removeAttribute('aria-current')});on=next;on.forEach(function(a){a.setAttribute('aria-current','location')})}
function queue(){if(!queued){queued=true;requestAnimationFrame(mark)}}
addEventListener('scroll',queue,{passive:true});addEventListener('resize',queue);mark();
})();</script>`

// Anchor the opcode table rows so the opcode index can link to each instruction.
function anchorInstructions(html, anchors) {
  return html.replace(/<tr>\s*<td>(?:<code>)?([0-9a-f]{2})(?:–[0-9a-f]{2})?(?:<\/code>)?<\/td>\s*<td>(?:<code>)?(?:OP_)?[A-Z0-9][A-Z0-9_n]*(?:<\/code>)?<\/td>/g, (row, byte) => {
    if (anchors.has(byte)) return row
    anchors.add(byte)
    return row.replace('<tr>', `<tr id="instruction-${byte}">`)
  })
}

// Renders every page. `out` receives a standalone HTML copy of each page, which the link check
// reads; `assets` receives the example files the pages link to; `data`, when given, receives the
// JSON that the site's Nuxt page at /developers/specs/ renders inside the site's own header and footer.
export function renderSpecs({ root = repo, out = path.join(project, 'public'), assets = out, data = null, revision = buildRevision(), vectorSection = () => '' } = {}) {
  const blob = 'https://github.com/givelotus/lotus/blob/' + revision + '/'
  const routes = new Map(specPages.map(page => [docsDir + page.file, routeOf(page)]))
  const examples = path.join(root, docsDir, 'examples')
  if (existsSync(examples)) {
    for (const name of readdirSync(examples)) {
      if (!/^[\w-]+\.json$/.test(name)) continue
      routes.set(docsDir + 'examples/' + name, base + 'examples/' + name)
      mkdirSync(path.join(assets, base, 'examples'), { recursive: true })
      writeFileSync(path.join(assets, base, 'examples', name), readTree(root, docsDir + 'examples/' + name))
    }
  }
  const instructionAnchors = new Set()
  let counter = 0
  // First pass: render every page, so each page's sidebar can show every other page's headings.
  const pages = specPages.map(page => {
    const file = docsDir + page.file
    let content = readTree(root, file)
    if (page.span) {
      const begin = content.indexOf(`<!-- ${page.span}:begin -->`)
      const end = content.indexOf(`<!-- ${page.span}:end -->`)
      if (begin < 0 || end < begin) throw new Error(`${file}: missing ${page.span} markers`)
      content = content.slice(content.indexOf('\n', begin) + 1, end)
    }
    const number = String(++counter)
    let html = renderMarkdown(content, { file, routes, blob, slugger: new GithubSlugger() })
    const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)
    const title = h1 ? plainText(h1[1]) : page.label
    if (page.slug === 'scripts') html = anchorInstructions(html, instructionAnchors)
    const { body, headings, notes } = structure(html, page.numbered === false ? '' : number, file)
    for (const note of notes) console.warn('numbering: ' + note)
    const vectors = vectorSection(page.slug)
    // The test-vector list closes the page, after its sections.
    const article = body + vectors
    const ids = [...article.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])
    const repeated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
    if (repeated.length) throw new Error(`Specification structure:\n${file}: duplicate anchor ${repeated.map(id => '#' + id).join(', ')} with the test-vector section`)
    return { ...page, file, content, title, number, route: routeOf(page), article, headings, source: blob + file }
  })
  pages.forEach((page, index) => {
    const description = extractDescription(page.content, `${page.title} — Lotus protocol specification.`)
    const tabScript = page.article.includes('data-sdk-tabs') ? sdkTabsScript : ''
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${specHead({ fullTitle: `${page.title} · Lotus Developers`, description, canonicalPath: page.route })}
</head>
<body class="spec-page">
<a class="skip" href="#content">Skip to content</a>
<header class="spec-masthead"><nav aria-label="Lotus developer navigation"><a href="/">Lotus</a><a href="/developers/">Developers</a><a href="${base}">Specification</a><a href="/developers/docs/spec/">Single page</a></nav></header>
<details class="spec-menu"><summary>Specification contents</summary>${tree(pages, page, 'menu')}</details>
<div class="spec-shell">
<aside class="spec-sidebar">${tree(pages, page, 'side')}</aside>
<main id="content" tabindex="-1">
<article class="spec-article">${page.article}</article>
<p class="meta"><a href="${page.source}">Source of this page</a> · <a href="${base}vectors/index.json">Conformance vectors</a></p>
${pager(pages, index)}
</main>
</div>
${scrollSpy}${tabScript}</body></html>
`
    const dest = path.join(out, page.route, 'index.html')
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, html)
  })
  if (data) writeSpecData(data, pages)
  const chapters = pages.map(({ ...page }) => {
    delete page.content
    return page
  })
  return { chapters, instructionAnchors, blob }
}

// The site's page reads nav.json for the sidebar and one file per page for its body.
export const dataKey = page => page.slug || 'index'
function writeSpecData(dir, pages) {
  mkdirSync(path.join(dir, 'pages'), { recursive: true })
  const groups = []
  for (const page of pages) {
    let group = groups.find(g => g.name === page.group)
    if (!group) groups.push(group = { name: page.group, pages: [] })
    group.pages.push({ key: dataKey(page), route: page.route, label: page.label, number: page.number, headings: page.headings })
  }
  writeFileSync(path.join(dir, 'nav.json'), JSON.stringify({ groups }) + '\n')
  pages.forEach((page, index) => {
    const link = other => other ? { route: other.route, label: other.label } : null
    writeFileSync(path.join(dir, 'pages', dataKey(page) + '.json'), JSON.stringify({
      route: page.route,
      title: page.title,
      description: extractDescription(page.content, `${page.title} — Lotus protocol specification.`),
      article: page.article,
      source: page.source,
      prev: link(pages[index - 1]),
      next: link(pages[index + 1]),
    }) + '\n')
  })
}

// Every link from a generated page into /developers/ must reach a generated file, and its
// fragment must name an element of that file.
// `out` is one output directory or several, read as one site.
export function checkLinks(out, prefixes = [base, '/developers/docs/']) {
  const pages = new Map()
  const walk = (root, dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(root, abs)
      else pages.set('/' + path.relative(root, abs).split(path.sep).join('/'), abs)
    }
  }
  for (const root of [out].flat()) for (const prefix of prefixes) if (existsSync(path.join(root, prefix))) walk(root, path.join(root, prefix))
  const ids = new Map()
  const idsOf = file => {
    if (!ids.has(file)) ids.set(file, new Set([...readFileSync(file, 'utf8').matchAll(/\sid="([^"]+)"/g)].map(m => m[1])))
    return ids.get(file)
  }
  const broken = []
  for (const [route, file] of pages) {
    if (!file.endsWith('.html')) continue
    const html = readFileSync(file, 'utf8')
    for (const [, raw] of html.matchAll(/\shref="([^"]+)"/g)) {
      const href = raw.replaceAll('&amp;', '&')
      let target = file
      let fragment
      if (href.startsWith('#')) fragment = href.slice(1)
      else if (prefixes.some(prefix => href.startsWith(prefix))) {
        const url = new URL(href, 'https://lotus.net')
        const key = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname
        target = pages.get(key)
        fragment = decodeURIComponent(url.hash.slice(1))
        if (!target) { broken.push(`${route}: ${href} (no such page)`); continue }
      } else continue
      if (fragment && target.endsWith('.html') && !idsOf(target).has(fragment)) broken.push(`${route}: ${href} (no such anchor)`)
    }
  }
  if (broken.length) throw new Error('Broken links in the generated specification:\n' + broken.join('\n'))
  return pages.size
}

// Links from the site's own pages into the specification. The Nuxt pages are generated after
// this script, so their source is read: every '/developers/specs/...' literal, and every
// `specs + '...'` where the file sets `const specs = '/developers/specs/'`, must name a
// generated page or file, and its fragment an anchor on that page.
export function checkAppLinks(out, appDir = path.join(project, 'app')) {
  const files = []
  // Lotus Updates are written in Citizens and change without a build: a wrong
  // link in a post must not keep the site from being built.
  const skipped = ['data/specs', 'data/updates.json'].map(name => path.join(appDir, name))
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      if (skipped.includes(abs)) continue
      if (entry.isDirectory()) walk(abs)
      else if (/\.(vue|js|mjs|ts|json)$/.test(entry.name)) files.push(abs)
    }
  }
  walk(appDir)
  const broken = []
  let count = 0
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const hrefs = [...source.matchAll(/\/developers\/specs\/[^\s'"`<>)\\]*/g)].map(m => m[0])
    if (/const specs = '\/developers\/specs\/'/.test(source)) {
      hrefs.push(...[...source.matchAll(/\bspecs \+ '([^']*)'/g)].map(m => base + m[1]))
    }
    for (const href of hrefs) {
      count++
      const url = new URL(href, 'https://lotus.net')
      const page = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname
      const target = [out].flat().map(root => path.join(root, page)).find(existsSync) ?? page
      const fragment = decodeURIComponent(url.hash.slice(1))
      const where = `${path.relative(appDir, file)}: ${href}`
      if (!existsSync(target)) broken.push(`${where} (no such page)`)
      else if (fragment && target.endsWith('.html') && ![...readFileSync(target, 'utf8').matchAll(/\sid="([^"]+)"/g)].some(m => m[1] === fragment)) broken.push(`${where} (no such anchor)`)
    }
  }
  if (broken.length) throw new Error('Site pages link to specification pages that were not generated:\n' + broken.join('\n'))
  return count
}

function publishLegacy(root, out, blob) {
  // Historical Lotus Legacy specifications, kept apart from the current specification.
  for (const slug of ['addresses', 'blockheader', 'txid', 'subsidy']) {
    const file = docsDir + 'research/legacy-v1/' + slug + '.md'
    const content = readTree(root, file)
    const rawTitle = content.match(/^title: "(.+)"$/m)?.[1] ?? slug
    const body = content.replace(/^---\n[\s\S]*?\n---\n/, '')
    const dir = path.join(out, 'legacy/specs', slug)
    mkdirSync(dir, { recursive: true })
    const fullTitle = `${rawTitle} · Lotus Legacy`
    const description = extractDescription(body, `${rawTitle} — Lotus Legacy (v1) protocol specification.`)
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${specHead({ fullTitle, description, canonicalPath: `/legacy/specs/${slug}/` })}
<nav><a href="/legacy/#specifications">Lotus Legacy specifications</a></nav>
<main><h1>${esc(rawTitle)}</h1><p class="meta">Lotus Legacy (v1) · <a href="${blob + file}">Archived source</a></p>
${renderMarkdown(body, { file, routes: new Map(), blob, slugger: new GithubSlugger() })}</main></html>`)
  }
}

async function main() {
  const out = path.join(project, 'public')
  // The pages themselves are Nuxt pages now; only the vectors and examples are files in public/.
  rmSync(path.join(out, base), { recursive: true, force: true })
  const check = path.join(project, '.spec-check')
  rmSync(check, { recursive: true, force: true })
  const data = path.join(project, 'app/data/specs')
  rmSync(data, { recursive: true, force: true })
  const revision = buildRevision()
  const { wallet, daemon, daemon_tree, network, address_hrp, decimals, observed_payment, fixtures } = profile
  const testedProfiles = [{ profile: profile.profile, wallet, daemon, daemon_tree, network, address_hrp, decimals, observed_payment, fixtures }]
  mkdirSync(path.join(out, 'developers'), { recursive: true })
  writeFileSync(path.join(out, 'developers/tooling-v1.json'), JSON.stringify({ ...catalog, testedProfiles }, null, 2) + '\n')
  const read = file => readTree(repo, file)
  const vectorSection = await publishVectors({ project, revision, base, read, escape: esc })
  const { chapters, instructionAnchors, blob } = renderSpecs({ out: check, assets: out, data, revision, vectorSection })
  publishDocs({ project, revision, chapters, registry: read(docsDir + 'tools/opcodes.json'), instructionAnchors, escape: esc })
  publishLegacy(repo, out, blob)
  const checked = checkLinks([check, out])
  const appLinks = checkAppLinks([check, out])
  checkEscaping([check, path.join(out, 'developers'), path.join(out, 'legacy/specs'), data], /\.(html|json)$/)
  console.log(`specs: ${chapters.length} pages at ${revision}, ${checked} files link-checked, ${appLinks} site links into the specification checked`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
