import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { publishVectors } from './spec-vectors.mjs'
import { publishDocs } from './full-docs.mjs'
import MarkdownIt from 'markdown-it'
import catalog from '../app/data/tooling.json' with { type: 'json' }
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' }
import GithubSlugger from 'github-slugger'

const project = fileURLToPath(new URL('../', import.meta.url))
const repo = path.resolve(project, '../..')
const revision = '2e37bf844734499e0b3e383f86acd7522e473ec0'
const shortRev = revision.slice(0, 8)
const base = '/developers/specs/'
const source = 'docs/lotus-v2/'
const blob = 'https://github.com/givelotus/lotus/blob/' + revision + '/'
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
const { wallet, daemon, daemon_tree, network, address_hrp, decimals, observed_payment, fixtures } = profile
const testedProfiles = [{ profile: profile.profile, wallet, daemon, daemon_tree, network, address_hrp, decimals, observed_payment, fixtures }]
mkdirSync(path.join(project, 'public/developers'), { recursive: true })
writeFileSync(path.join(project, 'public/developers/tooling-v1.json'), JSON.stringify({ ...catalog, testedProfiles }, null, 2) + '\n')

const files = git('ls-tree', '-r', '--name-only', revision, '--', source).trim().split('\n')
const published = new Map()
for (const file of files) {
  const name = file.slice(source.length)
  if (/^(?:[\w-]+\.md|decisions\/[\w-]+\.md|examples\/[\w-]+\.json)$/.test(name))
    published.set(file, name.endsWith('.md') ? name.slice(0, -3).toLowerCase() + '/' : name)
}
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
    const url = new URL(href, 'https://source.invalid/' + env.file)
    const file = url.pathname.slice(1)
    token.attrSet('href', (published.has(file) ? base + published.get(file) : blob + file) + url.search + url.hash)
  }
  return self.renderToken(tokens, index, options)
}
const katexHead = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css" integrity="sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV" crossorigin="anonymous">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js" integrity="sha384-XjKyOOlGwcjNTAIQHIpgOno0Hl1YQqzUOEleOLALmuqehneUG+vnGctmUb0ZY0l8" crossorigin="anonymous"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js" integrity="sha384-+VBxd3r6XgURycqtZ117nYw44OOcIax56Z4dCRWbxyPt0Koah1uHoK0o4+/RRE05" crossorigin="anonymous" onload="renderMathInElement(document.body, {delimiters: [{left: '$$', right: '$$', display: true}, {left: '$', right: '$', display: false}]});"></script>`
const siteOrigin = 'https://lotus.net'
const shareImage = siteOrigin + '/assets/lotus-share-card.png'
const tableScrollStyle = '<style>.table-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%;margin:1.25rem 0}.table-scroll>table{display:table;width:max-content;min-width:100%;max-width:none;overflow:visible}</style>'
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
<link rel="stylesheet" href="/spec.css">
${tableScrollStyle}`
}
const vectorSection = await publishVectors({ project, revision, base, git, escape: esc })
publishDocs({ project, revision, source, files, git, vectorSection, escape: esc })
for (const [file, route] of published) {
  const localLanguageDoc = file === source + 'lotus-language.md' ? path.join(repo, 'docs/lotus/lotus-language.md') : null
  const content = localLanguageDoc && existsSync(localLanguageDoc) ? readFileSync(localLanguageDoc, 'utf8') : git('show', revision + ':' + file)
  const isDoc = route.endsWith('/')
  const dest = path.join(project, 'public', base, route, isDoc ? 'index.html' : '')
  mkdirSync(path.dirname(dest), { recursive: true })
  const title = content.match(/^# (.+)/m)?.[1] ?? 'Lotus'
  const fullTitle = `${title} · Lotus Developers`
  const description = extractDescription(content, `${title} — Lotus protocol specification.`)
  const bodyHtml = isDoc ? renderMarkdown(content, { file, slugger: new GithubSlugger() }).replace(/<\/h1>/, () => '</h1>' + vectorSection(route.slice(0, -1))) : ''
  const tabScript = isDoc && bodyHtml.includes('data-sdk-tabs') ? sdkTabsScript : ''
  writeFileSync(dest, isDoc ? `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${specHead({ fullTitle, description, canonicalPath: base + route })}
<nav><a href="/developers/">Lotus Developers</a> / <a href="/developers/docs/">Browse full documentation</a></nav>
<main><p class="meta">Protocol specification · <a href="${blob + file}">Source at ${shortRev}</a></p>
${bodyHtml}</main>${tabScript}</html>` : content)
}

// Keep historical V1 text separate from the current V2 reference.
for (const slug of ['addresses', 'blockheader', 'txid', 'subsidy']) {
  const file = source + 'research/legacy-v1/' + slug + '.md'
  const content = git('show', revision + ':' + file)
  const rawTitle = content.match(/^title: "(.+)"$/m)[1]
  const title = esc(rawTitle)
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, '')
  const dir = path.join(project, 'public/legacy/specs', slug)
  mkdirSync(dir, { recursive: true })
  const fullTitle = `${rawTitle} · Lotus Legacy`
  const description = extractDescription(body, `${rawTitle} — Lotus Legacy (v1) protocol specification.`)
  writeFileSync(path.join(dir, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${specHead({ fullTitle, description, canonicalPath: `/legacy/specs/${slug}/` })}
<nav><a href="/legacy/#specifications">Lotus Legacy specifications</a></nav>
<main><h1>${title}</h1><p class="meta">Lotus Legacy (v1) · <a href="${blob + file}">Archived source at ${shortRev}</a></p>
${renderMarkdown(body, { file, slugger: new GithubSlugger() })}</main></html>`)
}
