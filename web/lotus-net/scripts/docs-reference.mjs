import { developerSections } from './developer-sections.mjs'
import { assetHref } from './asset-href.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const superscripts = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻' }

function cleanLabel(text) {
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

const opcodeGroups = {
  literals: 'Literals and pushes',
  control: 'Control flow',
  stack: 'Stack operations',
  bytes: 'Byte strings',
  arithmetic: 'Arithmetic',
  cryptography: 'Cryptography',
  transaction: 'Transaction',
  input: 'Inputs',
  output: 'Outputs and state',
  invocation_and_locks: 'Invocation, locks and extensions',
}

function shell(title, content) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Lotus Developers</title><link rel="icon" href="/assets/lotus-icon.png">
<link rel="stylesheet" href="${assetHref('/docs-reference.css')}"><link rel="stylesheet" href="${assetHref('/developer-sections.css')}"><script src="${assetHref('/docs-filter.js')}" defer></script></head>
<body><a class="skip" href="#content">Skip to content</a>
<header class="masthead"><nav aria-label="Lotus developer navigation"><a href="/developers/">Lotus Developers</a><a href="/downloads/">Downloads</a></nav></header>
${content}</body></html>`
}

export function publishReference({ project, revision, chapters, registry, instructionAnchors, escape }) {
  const semantics = '/developers/specs/scripts/'
  const sourceRevision = `<a href="https://github.com/givelotus/lotus/tree/${revision}/docs/lotus"><code>${revision.slice(0, 8)}</code></a>`
  const opcodes = JSON.parse(registry).opcodes
  for (const { group, name } of opcodes) {
    if (!Object.hasOwn(opcodeGroups, group)) throw new Error(`Unknown opcode group for ${name}: ${group}`)
  }
  const dest = path.join(project, 'public/developers/docs/opcodes')
  mkdirSync(dest, { recursive: true })
  const registryName = 'opcodes.json'
  writeFileSync(path.join(dest, registryName), registry)
  const definitionOf = ({ byte, name }) => name.startsWith('PUSH_') ? '01' : byte
  const lookup = Object.entries(opcodeGroups).map(([group, label]) => {
    const members = opcodes.filter(opcode => opcode.group === group)
    const rows = members.map(opcode => {
      const definition = definitionOf(opcode)
      if (!instructionAnchors.has(definition)) throw new Error(`Missing VM definition for ${opcode.name} (${opcode.byte})`)
      return `<tr id="opcode-${escape(opcode.byte)}"><th scope="row"><a href="${semantics}#instruction-${escape(definition)}"><code>${escape(opcode.name)}</code></a></th><td><code>0x${escape(opcode.byte)}</code></td></tr>`
    }).join('')
    return `<section id="${group}"><h2>${label}</h2>
<table><thead><tr><th scope="col">Instruction</th><th scope="col">Byte</th></tr></thead><tbody>${rows}</tbody></table></section>`
  }).join('')
  writeFileSync(path.join(dest, 'index.html'), shell('Lotus VM opcode index', `<main id="content" tabindex="-1">
<p class="revision">Built from ${sourceRevision}</p>
<h1>Lotus VM opcode index</h1>
<p class="lead">Look up instruction bytes for the Lotus virtual machine and follow each one to its definition in <a href="${semantics}">Scripts and opcodes</a>.</p>
<p><a href="${registryName}" download>Download the opcode registry (JSON)</a></p>
<nav class="topics" aria-label="Instruction groups">${Object.entries(opcodeGroups).map(([group, label]) => `<a href="#${group}">${label}</a>`).join('')}</nav>
<div class="opcode-groups">${lookup}</div></main>`))

  const groups = []
  for (const chapter of chapters) {
    let group = groups.find(([label]) => label === chapter.group)
    if (!group) groups.push(group = [chapter.group, []])
    group[1].push(chapter)
  }
  const chapterLink = ({ route, label }) => `<li><a href="${route}">${escape(label)}</a></li>`
  const topicCards = groups.map(([title, members]) => `<section><h2>${escape(title)}</h2><ul>${members.map(chapterLink).join('')}</ul></section>`).join('')
  const searchItems = chapters.flatMap(({ route, label, headings }) => [
    `<li data-terms="${escape(route)}"><a href="${route}">${escape(label)}</a></li>`,
    ...headings.map(heading => `<li data-terms="${escape(route)}"><a href="${route}#${escape(heading.id)}">${escape(cleanLabel(heading.title))}</a><small>${escape(label)}</small></li>`),
  ]).concat(opcodes.map(({ byte, name }) =>
    `<li data-terms="opcodes"><a href="/developers/docs/opcodes/#opcode-${escape(byte)}">${escape(name)} · 0x${escape(byte)}</a><small>Opcode index</small></li>`)).join('')
  const landing = path.join(project, 'public/developers/docs')
  mkdirSync(landing, { recursive: true })
  writeFileSync(path.join(landing, 'index.html'), shell('Lotus protocol documentation', `<main id="content" tabindex="-1">
${developerSections('/developers/docs/')}
<p class="revision">Built from ${sourceRevision}</p>
<h1>Lotus protocol documentation</h1>
<p class="lead">Build a wallet, write a contract, or see what a node checks before it accepts a transaction.</p>
<nav class="topics" aria-label="Common lookups"><a href="/developers/specs/">Specification</a><a href="/developers/docs/spec/">Specification on one page</a><a href="/developers/specs/serialization/">Serialization formats</a><a href="/developers/docs/opcodes/">Opcode index</a></nav>
<section id="search" aria-label="Search documentation" hidden>
<form role="search"><label for="query">Search documentation</label><input type="search" id="query" placeholder="Page, section or opcode" autocomplete="off"></form>
<p role="status"></p><ul id="search-results" hidden>${searchItems}</ul></section>
<div id="browse-docs"><div class="topic-grid">${topicCards}</div></div>
</main>`))
}
