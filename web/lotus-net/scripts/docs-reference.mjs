import { developerSections } from './developer-sections.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const groups = [
  ['Start here', ['index.html', 'development-profile.html', 'rationale.html']],
  ['Wallets and signing', ['addresses.html', 'script-abi.html', 'message-signing.html', 'psbt.html', 'browser-connect.html', 'open-handle-discovery.html', 'wallet-deep-links.html']],
  ['Virtual machine and contracts', ['lotus-vm.html', 'lotus-language.html', 'opcodes.html', 'decisions/vm-semantics.html', 'examples/README.html']],
  ['Consensus and networking', ['consensus.html', 'validation.html', 'deferred-checks.html', 'header-history-tree.html', 'peering.html', 'snowstorm.html', 'mempool-reconciliation.html']],
]

const browseLabels = {
  'index.html': 'Protocol overview',
  'development-profile.html': 'Development network profile',
  'addresses.html': 'Native addresses',
  'browser-connect.html': 'Browser Connect',
  'open-handle-discovery.html': 'Open Handle Discovery',
  'wallet-deep-links.html': 'Wallet Deep-Links',
  'lotus-vm.html': 'Lotus VM specification',
  'lotus-language.html': 'Lotus language and compiler',
  'decisions/vm-semantics.html': 'VM semantics and stack effects',
  'header-history-tree.html': 'Header history tree',
  'snowstorm.html': 'Snowstorm pseudo-consensus',
  'research/legacy-v1/bitcoincash/2019-05-15-schnorr.html': '2019-05-15 Schnorr signatures (Bitcoin Cash)',
  'research/legacy-v1/bitcoincash/2019-11-15-minimaldata.html': '2019-11-15 MINIMALDATA (Bitcoin Cash)',
  'research/legacy-v1/bitcoincash/2019-11-15-schnorrmultisig.html': '2019-11-15 Schnorr multisig (Bitcoin Cash)',
  'research/legacy-v1/bitcoincash/2020-05-15-sigchecks.html': '2020-05-15 SigChecks (Bitcoin Cash)',
  'research/legacy-v1/upgrades/2022-06-21-5040xpow-epoch-hash.html': '2022-06-21 5040x PoW epoch hash (Lotus Legacy)',
  'research/legacy-v1/upgrades/2022-06-21-epoch-merkle-root.html': '2022-06-21 Epoch Merkle root (Lotus Legacy)',
}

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

function chapterDisplayTitle(route, title) {
  if (Object.hasOwn(browseLabels, route)) return browseLabels[route]
  const cleaned = cleanLabel(title)
  if (cleaned === 'Summary') {
    const slug = route.replace(/\.html$/, '').split('/').pop()
    return `Summary (${slug})`
  }
  return cleaned
}

const opcodeGroups = {
  literals: ['Literals and pushes', 'literals-00-5d'],
  control: ['Control flow', 'control-60-6b'],
  stack: ['Stack operations', 'stack-70-81'],
  bytes: ['Byte strings', 'bytes-88-94'],
  arithmetic: ['Arithmetic', 'arithmetic-98-b4'],
  cryptography: ['Cryptography', 'cryptography-b8-c3'],
  transaction: ['Transaction', 'transaction-c8-cf'],
  input: ['Inputs', 'input-amp-incoming-vout-d0-df'],
  output: ['Outputs and state', 'output-asset-amp-state-accounting-e0-ef'],
  invocation_and_locks: ['Invocation, locks and extensions', 'invocation-locks-amp-two-byte-opcode-extension-f0-f6-ff'],
}

function shell(title, content) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Lotus Developers</title><link rel="icon" href="/assets/lotus-icon.png">
<link rel="stylesheet" href="/docs-reference.css"><link rel="stylesheet" href="/developer-sections.css"><script src="/docs-filter.js" defer></script></head>
<body><a class="skip" href="#content">Skip to content</a>
<header class="masthead"><nav aria-label="Lotus developer navigation"><a href="/developers/">Lotus Developers</a><a href="/downloads/">Downloads</a></nav></header>
${content}</body></html>`
}

export function publishReference({ project, directory, dest, revision, chapters, registry, instructionAnchors, escape }) {
  const semantics = directory + 'decisions/vm-semantics.html'
  const sourceRevision = `<a href="https://github.com/givelotus/lotus/tree/${revision}/docs/lotus-v2"><code>${revision.slice(0, 8)}</code></a>`
  const opcodes = JSON.parse(registry).opcodes
  for (const { group, name } of opcodes) {
    if (!Object.hasOwn(opcodeGroups, group)) throw new Error(`Unknown opcode group for ${name}: ${group}`)
  }
  const registryName = 'opcodes.json'
  writeFileSync(path.join(dest, registryName), registry)
  const lookup = Object.entries(opcodeGroups).map(([group, [label, anchor]]) => {
    const rows = opcodes.filter(opcode => opcode.group === group).map(({ byte, name }) => {
      const definition = name.startsWith('PUSH_') ? '01' : byte
      if (!instructionAnchors.has(definition)) throw new Error(`Missing VM definition for ${name} (${byte})`)
      return `<tr id="opcode-${escape(byte)}"><th scope="row"><a href="${semantics}#instruction-${escape(definition)}"><code>${escape(name)}</code></a></th><td><code>0x${escape(byte)}</code></td></tr>`
    }).join('')
    return `<section id="${group}"><h2>${label}</h2><p><a href="${semantics}#${anchor}">Read ${label.toLowerCase()} semantics</a></p>
<table><thead><tr><th scope="col">Instruction</th><th scope="col">Byte</th></tr></thead><tbody>${rows}</tbody></table></section>`
  }).join('')
  writeFileSync(path.join(dest, 'opcodes.html'), shell('Lotus VM opcode index', `<main id="content" tabindex="-1">
<p class="revision">Protocol development · ${sourceRevision}</p>
<h1>Lotus VM opcode index</h1>
<p class="lead">Look up instruction bytes for the Lotus virtual machine and follow each group to its stack effects and validation rules.</p>
<p>The VM uses signed little-endian two’s-complement integers. Ordinary numeric operands are 16 to 1,024 bytes. Canonical booleans are 16 bytes. The <a href="${semantics}#values-and-parsing">VM specification</a> defines the accepted widths and arithmetic rules. Bitcoin Script’s signed-magnitude ScriptNum belongs to the historical specifications.</p>
<p>This index follows the candidate allocation at the revision above. Legacy hardfork activation dates do not choose its rules. See the <a href="${semantics}#extension-points-amp-two-byte-opcode-encoding-msb-0x80-ext2-0xff">extension rules</a> for unassigned bytes, <code>0xff</code> framing, and the reserved <code>EMITLOG</code> instruction.</p>
<p><a href="${registryName}" download>Download the opcode registry (JSON)</a> · <a href="${directory}validation.html">Validation and conformance</a></p>
<nav class="topics" aria-label="Instruction groups">${Object.entries(opcodeGroups).map(([group, [label]]) => `<a href="#${group}">${label}</a>`).join('')}</nav>
<div class="opcode-groups">${lookup}</div></main>`))
  chapters.push({ title: 'Lotus VM opcode index', route: 'opcodes.html',
    headings: opcodes.map(({ byte, name }) => ({ id: 'opcode-' + byte, title: name + ' · 0x' + byte })) })

  const chapterLink = ({ route, title }) => `<li><a href="${directory + route}">${chapterDisplayTitle(route, title)}</a></li>`
  const byRoute = new Map(chapters.map(chapter => [chapter.route, chapter]))
  const featured = new Set(groups.flatMap(([, routes]) => routes))
  const topicCards = groups.map(([title, routes]) => `<section><h2>${title}</h2><ul>${routes.filter(route => byRoute.has(route)).map(route => chapterLink(byRoute.get(route))).join('')}</ul></section>`).join('')
  const extra = [
    ['Design decisions and examples', chapter => !chapter.route.startsWith('research/')],
    ['Research and implementation notes', chapter => chapter.route.startsWith('research/') && !chapter.route.startsWith('research/legacy-v1/')],
    ['Historical specifications', chapter => chapter.route.startsWith('research/legacy-v1/')],
  ].map(([label, select]) => `<details><summary>${label}</summary>
<ul>${chapters.filter(chapter => !featured.has(chapter.route) && select(chapter)).map(chapterLink).join('')}</ul></details>`).join('')
  const searchItems = chapters.flatMap(({ route, title, headings }) => {
    const label = chapterDisplayTitle(route, title)
    return [
      `<li data-terms="${escape(route)}"><a href="${directory + route}">${label}</a></li>`,
      ...headings.map(heading => `<li data-terms="${escape(route)}"><a href="${directory + route}#${escape(heading.id)}">${cleanLabel(heading.title)}</a><small>${label}</small></li>`),
    ]
  }).join('')
  const landing = path.join(project, 'public/developers/docs')
  mkdirSync(landing, { recursive: true })
  writeFileSync(path.join(landing, 'index.html'), shell('Lotus protocol documentation', `<main id="content" tabindex="-1">
${developerSections('/developers/docs/')}
<p class="revision">Protocol development · ${sourceRevision}</p>
<h1>Lotus protocol documentation</h1>
<p class="lead">Build a wallet, write a contract, or see what a node checks before it accepts a transaction.</p>
<nav class="topics" aria-label="Common lookups"><a href="/developers/docs/spec/">Full Lotus specification</a><a href="${directory}addresses.html#test-vectors">Address test vectors</a><a href="${directory}opcodes.html">Opcode index</a><a href="${directory}examples/README.html">Smart contract examples</a></nav>
<section id="search" aria-label="Search documentation" hidden>
<form role="search"><label for="query">Search documentation</label><input type="search" id="query" placeholder="Chapter, section or opcode" autocomplete="off"></form>
<p role="status"></p><ul id="search-results" hidden>${searchItems}</ul></section>
<div id="browse-docs"><div class="topic-grid">${topicCards}</div><h2>Archive and supporting material</h2>${extra}</div>
</main>`))
}
