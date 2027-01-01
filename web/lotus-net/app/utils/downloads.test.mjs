import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { platformFiles, platformLabel, visitorPlatforms } from './downloads.ts'

const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const linux = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0'
const android = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

const file = (platform, name) => ({ platform, name, url: 'https://example.test/' + name })
const node = [
  file('Linux ARM64', 'n-aarch64-linux-gnu-debug.tar.gz'), file('Linux ARM64', 'n-aarch64-linux-gnu.tar.gz'),
  file('macOS ARM64', 'n-arm64-apple-darwin.tar.gz'), file('Source', 'n-source.tar.gz'),
  file('Windows x86-64', 'n-win64.zip'), file('Windows x86-64', 'n-win64-setup-unsigned.exe'),
  file('Linux x86-64', 'n-x86_64-linux-gnu-debug.tar.gz'), file('Linux x86-64', 'n-x86_64-linux-gnu.tar.gz'),
]
const vase = [
  file('Linux x86-64', 'v.deb'), file('Linux x86-64', 'v.AppImage'), file('Windows x86-64', 'v-setup.exe'), file('macOS Universal', 'v.dmg'),
  file('Chrome extension', 'v-chrome.zip'), file('Source', 'v-source.tar.gz'), file('Android', 'v.apk'),
]
const offered = (files, ...visitor) => platformFiles(files).find(f => visitorPlatforms(...visitor).includes(f.platform))?.name

test('each visitor is offered the file for their own system', () => {
  assert.equal(offered(node, mac), 'n-arm64-apple-darwin.tar.gz')
  assert.equal(offered(node, windows), 'n-win64-setup-unsigned.exe')
  assert.equal(offered(node, linux), 'n-x86_64-linux-gnu.tar.gz')
  assert.equal(offered(node, linux.replace('x86_64', 'aarch64')), 'n-aarch64-linux-gnu.tar.gz')
  assert.equal(offered(node, linux, 0, { architecture: 'arm', bitness: '64' }), 'n-aarch64-linux-gnu.tar.gz')
  assert.equal(offered(vase, mac), 'v.dmg')
  assert.equal(offered(vase, mac, 0, { architecture: 'x86' }), 'v.dmg')
  assert.equal(offered(vase, linux), 'v.AppImage')
  assert.equal(offered(vase, android), 'v.apk')
})

test('nobody is offered a file that cannot run on their system', () => {
  assert.equal(offered(node, mac, 0, { architecture: 'x86' }), undefined)
  assert.equal(offered(node, android), undefined)
  for (const system of ['Linux i686', 'Linux armv7l', 'Linux riscv64', 'Linux ppc64le']) {
    assert.equal(offered(node, linux.replace('Linux x86_64', system)), undefined, system)
  }
  assert.equal(offered(node, windows.replace('; Win64; x64', '')), undefined)
  // Some browsers always name a 64-bit system; their hint says otherwise.
  assert.equal(offered(node, windows, 0, { architecture: 'x86', bitness: '32' }), undefined)
  assert.equal(offered(node, linux, 0, { architecture: 'arm', bitness: '32' }), undefined)
  for (const visitor of [[iphone, 5], [mac, 5], ['']]) assert.equal(offered(vase, ...visitor), undefined)
})

test('each platform of the published releases is listed once', () => {
  const { products } = JSON.parse(readFileSync(new URL('../data/releases.json', import.meta.url), 'utf8'))
  for (const id of ['node', 'miner', 'vase']) {
    const labels = platformFiles(products[id].files).map(f => platformLabel(f.platform))
    assert.ok(labels.length >= 3, id)
    assert.equal(new Set(labels).size, labels.length, id)
  }
})
