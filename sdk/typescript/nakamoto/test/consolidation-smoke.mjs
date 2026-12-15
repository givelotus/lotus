// Node built-in test runner (`node --test`) verifying dual ESM + CJS output,
// subpath export parity, message signing, shared HRP address codecs, and
// lotus:/xpi: BIP-21 payment URI parsing against built dist/ and dist/cjs/.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const require = createRequire(import.meta.url)
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

test('dist/cjs carries {"type":"commonjs"} marker and pinned @noble/* versions', () => {
  const cjsMarker = JSON.parse(
    readFileSync(join(root, 'dist/cjs/package.json'), 'utf8'),
  )
  assert.deepEqual(cjsMarker, { type: 'commonjs' })
  assert.equal(pkg.name, '@givelotus/nakamoto')
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  assert.equal(pkg.version, lock.packages[''].version)
  assert.deepEqual(pkg.dependencies, {
    '@noble/curves': '1.9.1',
    '@noble/hashes': '1.8.0',
  })
})

test('every exported subpath loads in both ESM import() and CJS require() with identical keys', async () => {
  for (const [subpath, targets] of Object.entries(pkg.exports)) {
    const esmPath = join(root, targets.import.default)
    const cjsPath = join(root, targets.require.default)
    const esmMod = await import(pathToFileURL(esmPath).href)
    const cjsMod = require(cjsPath)
    assert.deepEqual(
      Object.keys(esmMod).sort(),
      Object.keys(cjsMod).sort(),
      `ESM/CJS export mismatch on ${subpath}`,
    )
  }
})

test('ESM and CJS ./lotus agree on message signing, HRP address codecs, and lotus:/xpi: BIP-21 URIs', async () => {
  const esm = await import(pathToFileURL(join(root, 'dist/lotus.js')).href)
  const cjs = require(join(root, 'dist/cjs/lotus.js'))
  const registry = JSON.parse(
    readFileSync(
      join(root, '../../../docs/lotus/network-profiles/v1.json'),
      'utf8',
    ),
  )
  const regtest = registry.profiles[registry.signing_profiles.regtest]
  const commissioned = Object.values(registry.profiles).find(
    profile =>
      profile.source_commit === '0464de78596d78db30c769b09f7241ad15a99eb5',
  )
  assert.ok(commissioned)

  const secretOne = new Uint8Array(32)
  secretOne[31] = 1
  const message = '  Lotus message\nwith whitespace\t'
  const expectedSig =
    'IP7/Qe4Hwq9jlGfz3Gm0ADQN7fPip/HUDoSvozREAZ4bP2qZWMaD8HPLXthcQS5SPn9j59HTAEBdSsFTX3186ZM='
  const expectedAddr =
    'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u'

  for (const mod of [esm, cjs]) {
    assert.equal(mod.LOTUS_REGTEST.chainId, regtest.signing_chain_id_hex)
    assert.equal(mod.LOTUS_REGTEST.genesisHash, regtest.genesis_chronik_hex)
    const addr = mod.lotusKeyhashAddressOfSecret(mod.LOTUS_REGTEST, secretOne)
    assert.equal(addr, expectedAddr)
    const historicalChain = {
      ...mod.LOTUS_REGTEST,
      chainId: commissioned.signing_chain_id_hex,
      genesisHash: commissioned.genesis_chronik_hex,
    }
    const sig = mod.signLotusMessage(historicalChain, secretOne, message)
    assert.equal(sig.base64, expectedSig)
    assert.equal(
      mod.verifyLotusMessage(historicalChain, addr, sig.base64, message).ok,
      true,
    )

    const rawDecoded = mod.decodeLotusRawAddress(addr.toUpperCase(), 'rxpi')
    assert.equal(rawDecoded.ok, true)
    assert.equal(rawDecoded.value.address, expectedAddr)
    assert.equal(rawDecoded.value.destination.type, 1)

    const uri = mod.formatLotusPaymentUri({
      address: addr,
      amountAtoms: 2_500_000n,
      label: 'Lotus Shop',
    })
    assert.equal(uri, `lotus:${expectedAddr}?amount=2.5&label=Lotus%20Shop`)
    const parsed = mod.parseLotusPaymentUri(uri, {
      chain: mod.LOTUS_REGTEST,
    })
    assert.equal(parsed.amountAtoms, 2_500_000n)
    assert.equal(parsed.label, 'Lotus Shop')

    const qrXpi = mod.formatLotusPaymentUri(
      { address: addr },
      { scheme: 'xpi', qr: true },
    )
    assert.equal(qrXpi, `XPI:${expectedAddr.toUpperCase()}`)
    assert.equal(mod.parseLotusPaymentUri(qrXpi).address, expectedAddr)
  }
})
