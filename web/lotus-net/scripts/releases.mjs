// Collects the published daemon releases shown on /downloads/.
//
// The node, miner, eCashd and Vase binaries are published as GitHub releases
// by the release pipeline. This reads them at build time, so a site build that
// follows a release picks it up with no change to this repository. When GitHub
// cannot be reached the committed snapshot in app/data/releases.json is kept,
// unless --strict is given.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const target = fileURLToPath(new URL('../app/data/releases.json', import.meta.url))
const strict = process.argv.includes('--strict')
const offline = process.argv.includes('--offline') || process.env.LOTUS_RELEASES_OFFLINE === '1'

// Order is the order on the page. A product lists, for each platform, the files of
// its newest full release that has any for it: the jobs of one release finish at
// different times, and one may fail, so the newest release can lack a platform.
// Prereleases count only for a product without a full release.
// Lotus Legacy node releases are left out on purpose: the site no longer offers
// them, and /legacy/ explains why.
export const PRODUCTS = [
  { id: 'node', repos: ['givelotus/lotusd'], tag: /^lotus-v/ },
  { id: 'miner', repos: ['givelotus/lotus'], tag: /^miner-v/, semver: true },
  // Vase builds to install directly until the app stores carry them. The .aab
  // is the Play Store upload format and cannot be installed by hand.
  { id: 'vase', repos: ['givelotus/lotus'], tag: /^vase-v/, semver: true, skip: /\.aab$/i },
  { id: 'ecashd', repos: ['givelotus/ecashd'], tag: /^ecashd-v|^v\d/ },
]

const SIDECAR = /^(SHA256SUMS(\.asc)?|.*\.(json|yml|yaml|sig|asc|txt))$/i

function platform(name) {
  const n = name.toLowerCase()
  if (/source|src/.test(n)) return 'Source'
  if (/\.apk$/.test(n)) return 'Android'
  const extension = n.match(/extension-(chrome|firefox|safari)/)
  if (extension) return { chrome: 'Chrome', firefox: 'Firefox', safari: 'Safari' }[extension[1]] + ' extension'
  if (/macos-universal/.test(n)) return 'macOS Universal'
  const arch = /(aarch64|arm64)/.test(n) ? 'ARM64' : /(x86_64|amd64|win64|x64)/.test(n) ? 'x86-64' : ''
  const os = /(linux|\.deb$|\.appimage$)/.test(n) ? 'Linux' : /(darwin|macos|osx|apple)/.test(n) ? 'macOS' : /(win|\.exe$)/.test(n) ? 'Windows' : ''
  return [os, arch].filter(Boolean).join(' ') || name
}

const semver = tag => tag.replace(/^(?:.*-)?v/, '').split('-')[0].split('.').map(Number)
const newer = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

async function releases(repo) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'lotus-net-build' }
  if (process.env.GITHUB_TOKEN) headers.authorization = 'Bearer ' + process.env.GITHUB_TOKEN
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases?per_page=100', { headers })
  if (!response.ok) throw new Error(repo + ': HTTP ' + response.status)
  return (await response.json()).map(release => ({ ...release, repo }))
}

function describe(release, skip) {
  const files = release.assets.filter(asset => !SIDECAR.test(asset.name) && !(skip && skip.test(asset.name)))
  const sums = release.assets.find(asset => asset.name === 'SHA256SUMS')
  return {
    tag: release.tag_name,
    name: release.name || release.tag_name,
    repository: release.repo,
    url: release.html_url,
    published: (release.published_at || '').slice(0, 10),
    prerelease: Boolean(release.prerelease),
    checksums: sums ? sums.browser_download_url : null,
    files: files
      .map(asset => ({
        name: asset.name,
        tag: release.tag_name,
        release: release.html_url,
        url: asset.browser_download_url,
        size: asset.size,
        sha256: (asset.digest || '').replace(/^sha256:/, '') || null,
        platform: platform(asset.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}

export function select(product, releases) {
  const usable = releases
    .filter(release => !release.draft && product.tag.test(release.tag_name))
    .sort((a, b) => (product.semver && newer(semver(b.tag_name), semver(a.tag_name)))
      || (b.published_at || '').localeCompare(a.published_at || ''))
    .map(release => describe(release, product.skip))
    .filter(release => release.files.length > 0)
  const full = usable.filter(release => !release.prerelease)
  const [newest, ...older] = full.length ? full : usable
  if (!newest) return null
  for (const release of older) {
    const platforms = new Set(newest.files.map(file => file.platform))
    newest.files.push(...release.files.filter(file => !platforms.has(file.platform)))
  }
  return newest
}

async function collect() {
  const cache = new Map()
  const products = {}
  for (const product of PRODUCTS) {
    const candidates = []
    for (const repo of product.repos) {
      if (!cache.has(repo)) cache.set(repo, await releases(repo))
      candidates.push(...cache.get(repo))
    }
    products[product.id] = select(product, candidates)
  }
  return products
}

async function main() {
  const previous = JSON.parse(readFileSync(target, 'utf8'))
  if (offline) {
    console.log('releases: offline, keeping the committed snapshot')
  } else {
    try {
      const products = await collect()
      const next = JSON.stringify({ products }, null, 2) + '\n'
      if (next !== JSON.stringify(previous, null, 2) + '\n') writeFileSync(target, next)
      console.log('releases: ' + Object.entries(products).map(([id, r]) => id + '=' + (r ? r.tag : 'none')).join(' '))
    } catch (error) {
      if (strict) throw error
      console.warn('releases: ' + error.message + '; keeping the committed snapshot')
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
