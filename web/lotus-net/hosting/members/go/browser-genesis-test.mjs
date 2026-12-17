import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bytesToHex, genesisBlockId, hexToBytes } from '../../../public/mining/genesis-blake3.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const lotusNetDir = resolve(__dirname, '../../..')
const staticDir = resolve(lotusNetDir, '.output/public')

// Resolve Playwright from either main repo or a nested checkout.
async function loadPlaywright() {
  const candidates = [
    resolve(__dirname, '../../../../../wallets/vase-web/node_modules/playwright/index.mjs'),
    resolve(__dirname, '../../../../../../../wallets/vase-web/node_modules/playwright/index.mjs'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return import(pathToFileURL(candidate).href)
    }
  }
  return import('playwright')
}

const EXPECTED_COMMIT = '33cc97a225ee50509a671db54300cb98f66b6aa0'
const EXPECTED_TREE = 'staging/testnet-reset'
const EXPECTED_HEADER_HEX =
  '0000000000000000000000000000000000000000000000000000000000000000' +
  '3008281af890296b0000000000000000000002000000f6010000000000000000' +
  '000000000000119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75' +
  'f13ae45d8ad70903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586' +
  'c50e1c219a20'
const EXPECTED_BODY_HASH_HEX = 'a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28'

const MAINNET_GENESIS_VECTORS = [
  { nonce: 0n, blockId: 'e7d72443da3d81484a053d461ba23896e4b8a6a61fc64f438f1e2c5db5bdce76' },
  { nonce: 1n, blockId: '693a70adc510a92932cbd2725d0432ad6f0779adeb103a22f1d1aed9ee352232' },
  { nonce: 81985529216486895n, blockId: 'cb8bf4163dae6d7832cd5238a379cb5990f2e46f704665e1b57c0c3d95ad4227' },
  { nonce: 18446744073709551615n, blockId: '51da5b21f00883115f8fa6b4700e26c435203ac6cd717061500d6201ac38acff' },
]

// 1. Verify JS BLAKE3 implementation reproduces all 4 mainnet_genesis_work test vectors.
const expectedHeaderBytes = hexToBytes(EXPECTED_HEADER_HEX)
const expectedBodyHashBytes = hexToBytes(EXPECTED_BODY_HASH_HEX)
for (const vec of MAINNET_GENESIS_VECTORS) {
  const got = bytesToHex(genesisBlockId(expectedHeaderBytes, expectedBodyHashBytes, vec.nonce))
  assert.equal(got, vec.blockId, `JS genesisBlockId mismatch for nonce ${vec.nonce}`)
}

function compareHexIdLE(aHex, bHex) {
  for (let i = 62; i >= 0; i -= 2) {
    const a = Number.parseInt(aHex.slice(i, i + 2), 16)
    const b = Number.parseInt(bHex.slice(i, i + 2), 16)
    if (a !== b) return a < b ? -1 : 1
  }
  return 0
}

function startDryRunServer(operatorToken) {
  return new Promise((resolveReady, rejectReady) => {
    const proc = spawn(
      'go',
      ['test', '-run', '^TestGenesisDryRunServer$', '-v', '-count=1', '-timeout', '120s', '.'],
      {
        cwd: __dirname,
        env: {
          ...process.env,
          LOTUS_GENESIS_DRYRUN_SERVER: '1',
          LOTUS_GENESIS_STATIC_DIR: staticDir,
          LOTUS_GENESIS_OPERATOR_TOKEN: operatorToken,
          LOTUS_GENESIS_ZERO_BITS: process.env.LOTUS_GENESIS_ZERO_BITS ?? '10',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )

    let settled = false
    let output = ''
    const onData = (chunk) => {
      const text = chunk.toString('utf8')
      output += text
      const match = output.match(/READY (http:\/\/127\.0\.0\.1:\d+)/)
      if (match && !settled) {
        settled = true
        resolveReady({ proc, origin: match[1] })
      }
    }
    proc.stdout.on('data', onData)
    proc.stderr.on('data', onData)
    proc.on('exit', (code) => {
      if (!settled) {
        settled = true
        rejectReady(new Error(`Go dry-run server exited early (code ${code}):\n${output}`))
      }
    })
  })
}

async function stopProcess(proc) {
  if (!proc || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch { /* Process may have already exited. */ }
      resolveExit()
    }, 5000)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolveExit()
    })
  })
}

const operatorToken = process.env.LOTUS_GENESIS_OPERATOR_TOKEN ?? 'dry-run-operator-token-xyz'
const { chromium } = await loadPlaywright()
const { proc: serverProc, origin } = await startDryRunServer(operatorToken)
const browser = await chromium.launch()

const aliceId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const bobId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const aliceEmail = 'alice@example.com'
const bobEmail = 'bob@example.com'
const pageErrors = []

try {
  async function createCitizenPage(accountId) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    await context.addCookies([
      {
        name: 'lotus_test_account',
        value: accountId,
        url: origin,
      },
    ])
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (err) => pageErrors.push(err.message))
    return { context, page }
  }

  const alice = await createCitizenPage(aliceId)
  const bob = await createCitizenPage(bobId)

  // Track assignment responses to verify disjoint ranges.
  const assignments = { alice: [], bob: [] }
  alice.page.on('response', async (res) => {
    if (new URL(res.url()).pathname === '/api/v1/citizens/genesis/assignments' && res.status() === 200) {
      assignments.alice.push(await res.json())
    }
  })
  bob.page.on('response', async (res) => {
    if (new URL(res.url()).pathname === '/api/v1/citizens/genesis/assignments' && res.status() === 200) {
      assignments.bob.push(await res.json())
    }
  })

  await alice.page.goto(`${origin}/citizens/start-lotus/`)
  await alice.page.getByText('Signed in as Alice', { exact: true }).waitFor()

  await bob.page.goto(`${origin}/citizens/start-lotus/`)
  await bob.page.getByText('Signed in as Bob', { exact: true }).waitFor()

  // Alice starts mining in real Web Worker (WebGPU or CPU fallback).
  await alice.page.getByRole('button', { name: 'Start helping', exact: true }).click()
  await alice.page.getByText('Running', { exact: true }).waitFor()

  // Wait until Alice has accepted contributions > 0, speed > 0, best result populated, and appears on leaderboard.
  await alice.page.waitForFunction(() => {
    const metrics = Array.from(document.querySelectorAll('.gl-metric'))
    const getVal = (label) => {
      const m = metrics.find((el) => el.querySelector('.gl-stat-label')?.textContent?.trim() === label)
      return m?.querySelector('.gl-metric-value')?.textContent?.trim() ?? ''
    }
    const speed = getVal('This device’s speed')
    const contribs = Number.parseInt(getVal('Accepted contributions').replace(/,/g, ''), 10)
    const best = getVal('Your best result')
    const rows = Array.from(document.querySelectorAll('.gl-table tbody tr'))
    const hasAlice = rows.some((r) => r.textContent?.includes('Alice'))
    return speed.includes('checks/sec') && contribs > 0 && best !== '' && best !== 'None yet' && hasAlice
  })

  // Bob starts mining concurrently on a disjoint range.
  await bob.page.getByRole('button', { name: 'Start helping', exact: true }).click()
  await bob.page.getByText('Running', { exact: true }).waitFor()

  await bob.page.waitForFunction(() => {
    const metrics = Array.from(document.querySelectorAll('.gl-metric'))
    const getVal = (label) => {
      const m = metrics.find((el) => el.querySelector('.gl-stat-label')?.textContent?.trim() === label)
      return m?.querySelector('.gl-metric-value')?.textContent?.trim() ?? ''
    }
    const contribs = Number.parseInt(getVal('Accepted contributions').replace(/,/g, ''), 10)
    const rows = Array.from(document.querySelectorAll('.gl-table tbody tr'))
    const text = rows.map((r) => r.textContent ?? '').join(' ')
    return contribs > 0 && text.includes('Alice') && text.includes('Bob')
  })

  // Both click Stop and verify clean stop.
  await alice.page.getByRole('button', { name: 'Stop', exact: true }).click()
  await alice.page.getByRole('button', { name: 'Start helping', exact: true }).waitFor()
  await alice.page.getByText('Stopped', { exact: true }).waitFor()

  await bob.page.getByRole('button', { name: 'Stop', exact: true }).click()
  await bob.page.getByRole('button', { name: 'Start helping', exact: true }).waitFor()
  await bob.page.getByText('Stopped', { exact: true }).waitFor()

  // Verify disjoint assignments.
  assert.ok(assignments.alice.length >= 1, 'Alice should have acquired at least one assignment')
  assert.ok(assignments.bob.length >= 1, 'Bob should have acquired at least one assignment')
  for (const a of assignments.alice) {
    for (const b of assignments.bob) {
      const aStart = BigInt(a.nonce_start)
      const aEnd = BigInt(a.nonce_end)
      const bStart = BigInt(b.nonce_start)
      const bEnd = BigInt(b.nonce_end)
      assert.ok(aEnd < bStart || bEnd < aStart, `Overlapping ranges: Alice [${aStart}..${aEnd}] vs Bob [${bStart}..${bEnd}]`)
    }
  }

  // Verify public leaderboard privacy (display names only, never emails).
  const lbRes = await fetch(`${origin}/api/v1/citizens/genesis/leaderboard`)
  assert.equal(lbRes.status, 200)
  const lbText = await lbRes.text()
  assert.ok(!lbText.includes(aliceEmail) && !lbText.includes(bobEmail) && !lbText.includes('@'), 'Leaderboard leaked email')
  const lb = JSON.parse(lbText)
  const byName = Object.fromEntries(lb.entries.map((e) => [e.display_name, e]))
  assert.ok(byName.Alice && byName.Alice.shares > 0, 'Leaderboard missing Alice shares')
  assert.ok(byName.Bob && byName.Bob.shares > 0, 'Leaderboard missing Bob shares')

  // Operator closes the job and exports the winner.
  const closeRes = await fetch(`${origin}/api/v1/citizens/genesis/operator/close`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${operatorToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  })
  assert.equal(closeRes.status, 200)
  const closeExport = await closeRes.json()
  assert.equal(closeExport.status, 'chosen')
  assert.equal(closeExport.lotusd_commit, EXPECTED_COMMIT)
  assert.equal(closeExport.lotusd_tree, EXPECTED_TREE)
  assert.equal(closeExport.header_hex, EXPECTED_HEADER_HEX)
  assert.ok(['Alice', 'Bob'].includes(closeExport.finder_display_name))

  const wantDigest = createHash('sha256').update(expectedHeaderBytes).digest('hex')
  assert.equal(closeExport.header_digest, wantDigest, 'header_digest mismatch')

  // Independent JS verification of chosen_nonce -> chosen_id byte-for-byte.
  const recomputedId = bytesToHex(
    genesisBlockId(expectedHeaderBytes, expectedBodyHashBytes, BigInt(closeExport.chosen_nonce)),
  )
  assert.equal(recomputedId, closeExport.chosen_id, 'chosen_id mismatch with JS genesisBlockId')

  // Verify chosen_id is the lowest block_id across both accounts.
  for (const entry of lb.entries) {
    if (entry.best_id) {
      assert.ok(compareHexIdLE(closeExport.chosen_id, entry.best_id) <= 0, `chosen_id not <= ${entry.display_name} best_id`)
    }
  }

  // Reload page and verify Closed / Final Result UI shows exact winning block ID (display hex) and finder.
  const displayChosenId = closeExport.chosen_id.match(/../g).reverse().join('')
  await alice.page.reload()
  await alice.page.getByText('Launch search complete', { exact: true }).waitFor()
  await alice.page.getByText(displayChosenId, { exact: true }).waitFor()
  await alice.page.getByText(`Found by ${closeExport.finder_display_name}`).first().waitFor()

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        lotusd_commit: closeExport.lotusd_commit,
        header_digest: closeExport.header_digest,
        chosen_nonce: closeExport.chosen_nonce,
        chosen_id: closeExport.chosen_id,
        finder_display_name: closeExport.finder_display_name,
        alice_shares: byName.Alice.shares,
        bob_shares: byName.Bob.shares,
        total_shares: closeExport.total_shares,
        contributor_count: closeExport.contributor_count,
      },
      null,
      2,
    ),
  )

  await alice.context.close()
  await bob.context.close()
} finally {
  await browser.close()
  await stopProcess(serverProc)
}
