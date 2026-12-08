import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installCitizensEdge, shouldInstallCitizensEdge } from './install-citizens-edge.mjs'

const edgeDir = new URL('../edge/', import.meta.url)

test('shouldInstallCitizensEdge enables by default on LOTUS_PUBLIC_BUILD=1 and allows opt-out', () => {
  assert.equal(shouldInstallCitizensEdge({ env: {} }), false)
  assert.equal(shouldInstallCitizensEdge({ env: { LOTUS_PUBLIC_BUILD: '1' } }), true)
  assert.equal(
    shouldInstallCitizensEdge({ env: { LOTUS_PUBLIC_BUILD: '1', LOTUS_PUBLIC_CITIZENS: '1' } }),
    true,
  )
  assert.equal(
    shouldInstallCitizensEdge({ env: { LOTUS_PUBLIC_BUILD: '1', LOTUS_PUBLIC_CITIZENS: '0' } }),
    false,
  )
  assert.equal(shouldInstallCitizensEdge({ env: { LOTUS_PUBLIC_CITIZENS: '1' } }), true)
  assert.equal(
    shouldInstallCitizensEdge({ force: true, env: { LOTUS_PUBLIC_BUILD: '1', LOTUS_PUBLIC_CITIZENS: '0' } }),
    true,
  )
})

test('installCitizensEdge stages _worker.js and _routes.json by default for LOTUS_PUBLIC_BUILD=1', async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'lotus-citizens-edge-'))
  t.after(async () => {
    await rm(outputDir, { recursive: true, force: true })
  })

  const staged = await installCitizensEdge({
    env: { LOTUS_PUBLIC_BUILD: '1' },
    edgeDir,
    outputDir,
  })
  assert.equal(staged, true)

  const [expectedWorker, actualWorker, expectedRoutes, actualRoutes] = await Promise.all([
    readFile(new URL('member-edge.mjs', edgeDir), 'utf8'),
    readFile(join(outputDir, '_worker.js'), 'utf8'),
    readFile(new URL('_routes.json', edgeDir), 'utf8'),
    readFile(join(outputDir, '_routes.json'), 'utf8'),
  ])

  assert.equal(actualWorker, expectedWorker)
  assert.equal(actualRoutes, expectedRoutes)
})

test('installCitizensEdge skips staging when LOTUS_PUBLIC_BUILD=1 and LOTUS_PUBLIC_CITIZENS=0', async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'lotus-citizens-edge-optout-'))
  t.after(async () => {
    await rm(outputDir, { recursive: true, force: true })
  })

  const staged = await installCitizensEdge({
    env: { LOTUS_PUBLIC_BUILD: '1', LOTUS_PUBLIC_CITIZENS: '0' },
    edgeDir,
    outputDir,
  })
  assert.equal(staged, false)

  await assert.rejects(access(join(outputDir, '_worker.js')))
  await assert.rejects(access(join(outputDir, '_routes.json')))
})
