import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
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
const revision = '8d4359dea9d7122e6cadf61ccb42094e20257f59'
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
const md = new MarkdownIt()
const esc = md.utils.escapeHtml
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
const vectorSection = await publishVectors({ project, revision, base, git, escape: esc })
publishDocs({ project, revision, source, files, git, vectorSection, escape: esc })
for (const [file, route] of published) {
  const content = git('show', revision + ':' + file)
  const isDoc = route.endsWith('/')
  const dest = path.join(project, 'public', base, route, isDoc ? 'index.html' : '')
  mkdirSync(path.dirname(dest), { recursive: true })
  const title = content.match(/^# (.+)/m)?.[1] ?? 'Lotus'
  writeFileSync(dest, isDoc ? `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Lotus Developers</title><link rel="icon" href="/assets/lotus-icon.png"><link rel="stylesheet" href="/spec.css">
${katexHead}
<nav><a href="/developers/">Lotus Developers</a> / <a href="/developers/docs/">Browse full documentation</a></nav>
<main><p class="meta">Protocol specification · <a href="${blob + file}">Source at ${shortRev}</a></p>
${md.render(content, { file, slugger: new GithubSlugger() }).replace(/<\/h1>/, () => '</h1>' + vectorSection(route.slice(0, -1)))}</main></html>` : content)
}

// Keep historical V1 text separate from the current V2 reference.
for (const slug of ['addresses', 'blockheader', 'txid', 'subsidy']) {
  const file = source + 'research/legacy-v1/' + slug + '.md'
  const content = git('show', revision + ':' + file)
  const title = esc(content.match(/^title: "(.+)"$/m)[1])
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, '')
  const dir = path.join(project, 'public/legacy/specs', slug)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Lotus Legacy</title><link rel="stylesheet" href="/spec.css">
${katexHead}
<nav><a href="/legacy/#specifications">Lotus Legacy specifications</a></nav>
<main><h1>${title}</h1><p class="meta">Lotus Legacy (v1) · <a href="${blob + file}">Archived source at ${shortRev}</a></p>
${md.render(body, { file, slugger: new GithubSlugger() })}</main></html>`)
}
