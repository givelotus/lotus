import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PRODUCTS, select } from './releases.mjs'

const product = id => PRODUCTS.find(item => item.id === id)
const release = (tag, names, more) => ({
  tag_name: tag,
  html_url: 'https://github.test/' + tag,
  published_at: '2027-01-01T00:00:00Z',
  prerelease: false,
  draft: false,
  assets: names.map(name => ({ name, browser_download_url: 'https://github.test/' + tag + '/' + name, size: 1 })),
  ...more,
})
const shown = (id, releases) => {
  const found = select(product(id), releases)
  return found && { tag: found.tag, files: found.files.map(file => file.tag + ' ' + file.name).sort() }
}
const vase = version => ['Vase-' + version + '-macos-universal.dmg', 'Vase_' + version + '_amd64.deb', 'vase-mobile-' + version + '-android.apk']
const listed = (version, names = vase(version)) => names.map(name => 'vase-v' + version + ' ' + name)

test('a release candidate does not replace the full release', () => {
  assert.deepEqual(shown('vase', [
    release('vase-v2.9.0-rc.1', vase('2.9.0-rc.1'), { prerelease: true }),
    release('vase-v2.8.9', vase('2.8.9')),
  ]), { tag: 'vase-v2.8.9', files: listed('2.8.9') })
  const miner = version => ['lotus-miner-' + version + '-x86_64-unknown-linux-gnu.tar.gz']
  assert.equal(shown('miner', [
    release('miner-v0.5.0-rc.1', miner('0.5.0-rc.1'), { prerelease: true }), release('miner-v0.4.4', miner('0.4.4')),
  ]).tag, 'miner-v0.4.4')
})

test('a product without a full release shows its newest candidate', () => {
  assert.equal(shown('vase', [
    release('vase-v2.9.0-rc.1', vase('2.9.0-rc.1'), { prerelease: true }),
    release('vase-v2.9.0-rc.2', vase('2.9.0-rc.2'), { prerelease: true, published_at: '2027-01-02T00:00:00Z' }),
  ]).tag, 'vase-v2.9.0-rc.2')
  assert.equal(shown('vase', [release('vase-v2.9.0', vase('2.9.0'), { draft: true })]), null)
})

test('a release with only the Mac app keeps the other downloads of the version before', () => {
  const [mac, ...others] = vase('2.9.0')
  const old = vase('2.8.9')
  assert.deepEqual(shown('vase', [release('vase-v2.9.0', [mac]), release('vase-v2.8.9', old)]), {
    tag: 'vase-v2.9.0', files: [...listed('2.8.9', old.slice(1)), ...listed('2.9.0', [mac])],
  })
  // Once the other job has finished, every file is of the new version.
  assert.deepEqual(shown('vase', [release('vase-v2.9.0', [mac, ...others]), release('vase-v2.8.9', old)]), {
    tag: 'vase-v2.9.0', files: listed('2.9.0'),
  })
})

test('a platform comes from the newest release that has it, wherever that is in the list', () => {
  assert.deepEqual(shown('vase', [
    release('vase-v2.8.7', vase('2.8.7')), release('vase-v2.10.0', ['Vase_2.10.0_amd64.deb']), release('vase-v2.8.8', vase('2.8.8').slice(1)),
  ]).files, ['vase-v2.10.0 Vase_2.10.0_amd64.deb', 'vase-v2.8.7 Vase-2.8.7-macos-universal.dmg', 'vase-v2.8.8 vase-mobile-2.8.8-android.apk'])
})
