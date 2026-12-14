import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build } from 'vite'
import { chromium } from '../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { chainDiscovery } from '../../../wallets/node-pwa/test/helpers/chain-discovery.mjs'
import { encodeTyped } from '../../../wallets/node-pwa/src/lib/xpiaddr.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const entry = fileURLToPath(new URL('./citizens-mining-fixture.js', import.meta.url))
const site = await build({
  root, configFile: false, logLevel: 'warn',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  plugins: [vue(), {
    name: 'citizens-mining-fixture',
    resolveId(id) { if (id === entry) return entry },
    load(id) {
      if (id !== entry) return
      return `
        import { computed, createApp, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
        import { createI18n } from 'vue-i18n'
        import MemberMining from '../app/review/MemberMining.vue'
        import en from '../app/locales/en.json'
        Object.assign(globalThis, { computed, nextTick, onBeforeUnmount, onMounted, ref, watch,
          useRuntimeConfig: () => ({ public: { publicMining: true } }) })
        createApp(MemberMining, { session: window.pool.wallet.scope })
          .use(createI18n({ legacy: false, locale: 'en', messages: { en } })).mount('#app')
      `
    },
  }],
  build: { write: false, lib: { entry, formats: ['es'] } },
})

const descriptor = chainDiscovery({ native: true, reset: true, network: 'test' }).mining.pow
const address = encodeTyped('txpi', new Uint8Array(32).fill(2), 1)
const wallet = { address, scope: 'fixture-session', profile: { network: 'test', addressHrp: 'txpi' } }
const terms = { poolAddress: address, feeBps: 0, operatorAddress: '' }
const workerId = address + '.fixture'
const checkpoint = '00'.repeat(32)
const target = '7fffff' + '00'.repeat(29)
const header = Buffer.alloc(134)
header.writeUInt32LE(0x207fffff, 32)
header.writeBigUInt64LE(1n << 40n, 42)
const job = {
  protocol: 1, worker_id: workerId, job_id: '1', header_hex: header.toString('hex'), chain_id: descriptor.chainid,
  nonce_prefix: 1, operator_fee_bps: 0, operator_address: '', prev_block_hash: checkpoint,
  share_target: target, network_target: target, worker_reward_sats: '1250000', operator_commission_sats: '0',
  coinbase_outputs: [{ value_sats: '1250000', script_hex: '', branch_root: 'ab'.repeat(32) }],
}
const browser = await chromium.launch({ channel: 'chrome' })
const pageErrors = []
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.route('**/*', route => route.abort())
  const origin = 'http://127.0.0.1:1/'
  await page.route(origin, route => route.fulfill({ contentType: 'text/html', body: '<main id="app"></main>' }))
  await page.goto(origin)
  await page.evaluate(({ wallet, descriptor, terms, workerId, job, checkpoint }) => {
    const pool = window.pool = {
      wallet, calls: [], held: false, workerStats: { accepted_shares: 1, unpaid_weight: '9007199254740993' },
      jobFailure: { code: 'retry', error: 'Mining template snapshot unavailable' },
    }
    Object.defineProperty(navigator, 'gpu', { value: {}, configurable: true })
    window.Worker = class {
      constructor() { pool.worker = this }
      postMessage() {}
      terminate() {}
    }
    window.$fetch = async (path, options) => {
      if (options.headers?.['x-lotus-mining-session'] !== wallet.scope) throw new Error('Unexpected mining scope.')
      if (path === '/api/member/mining' && !options.method) return { ...wallet, poolAvailable: true }
      if (path !== '/api/member/mining/pool') throw new Error('Unexpected mining request.')
      if (!options.method) {
        pool.calls.push('review')
        return { address: wallet.address, checkpoint, terms }
      }
      const { action, sessionId } = options.body
      pool.calls.push(action)
      const session = 'fixture-pool-session'
      if (action === 'start') return { sessionId: session, workerId, descriptor, terms, atomicUnitsPerCoin: '1000000' }
      if (sessionId !== session) throw new Error('Wrong mining session.')
      if (action === 'getpoolinfo') return { enabled: true, payout_ready: true, pool_address: wallet.address,
        operator_fee_bps: 0, operator_address: '', unpaid_weight: '9007199254740993', block_held: pool.held, blocks_found: 0 }
      if (action === 'getminingjob') {
        const failure = pool.jobFailure
        pool.jobFailure = null
        if (failure) throw Object.assign(new Error(failure.error), { statusCode: 503, data: failure })
        return job
      }
      if (action === 'getpoolworker') return pool.workerStats
      if (action === 'stop') return { stopped: true }
      throw new Error('Unexpected mining action.')
    }
  }, { wallet, descriptor, terms, workerId, job, checkpoint })
  await page.addScriptTag({ type: 'module', content: site[0].output.find(asset => asset.type === 'chunk').code })
  const mining = page.getByRole('region', { name: 'Browser mining' })
  const estimate = mining.getByText('Estimated payment if the pool finds a block now', { exact: true })
  const held = mining.getByText('The pool is waiting to submit a block to the network.', { exact: true })
  const amount = mining.getByText('9007199254.740993 test XPI', { exact: true })
  async function refresh(held, workerStats) {
    await page.evaluate(async ({ held, workerStats }) => {
      Object.assign(window.pool, { held, workerStats })
      await window.pool.worker.onmessage({ data: { type: 'exhausted', hashes: 1 } })
    }, { held, workerStats })
  }
  await mining.getByRole('button', { name: 'Start mining' }).click()
  await mining.getByText('Hashing pool shares with WebGPU').waitFor()
  assert.equal(await page.evaluate(() => window.pool.calls.filter(action => action === 'getminingjob').length), 2)
  assert.equal(await estimate.count(), 0, 'Missing estimate stays hidden')
  assert.equal(await held.count(), 0)
  await refresh(true, { accepted_shares: 2, paid_next_block: true, expected_payment_sats: '9007199254740993' })
  await Promise.all([estimate.waitFor(), held.waitFor(), amount.waitFor()])
  assert.equal(await mining.getByText('None yet', { exact: true }).count(), 1, 'A held block is not a payout')
  await refresh(false, { accepted_shares: 3, paid_next_block: false, expected_payment_sats: '0' })
  await mining.getByText('No payment expected.', { exact: true }).waitFor()
  assert.equal(await held.count(), 0)
  assert.equal(await amount.count(), 0)
  await refresh(true, { accepted_shares: 4 })
  await held.waitFor()
  assert.equal(await estimate.count(), 0, 'A new reply without an estimate clears the preceding one')
  await mining.getByRole('button', { name: 'Stop mining' }).click()
  await held.waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.pool.calls.filter(action => ['review', 'start', 'stop'].includes(action))),
    ['review', 'start', 'stop'])
  const previousJobs = await page.evaluate(() => {
    window.pool.jobFailure = { code: 'unavailable', error: 'The private pool cannot issue paying work.' }
    return window.pool.calls.filter(action => action === 'getminingjob').length
  })
  await mining.getByRole('button', { name: 'Start mining' }).click()
  await mining.getByRole('alert').getByText('The private pool cannot issue paying work.').waitFor()
  assert.equal(await page.evaluate(() => window.pool.calls.filter(action => action === 'getminingjob').length), previousJobs + 1)
  assert.deepEqual(pageErrors, [])
  console.log('Citizens mining estimates and held-block status passed in Chromium.')
} catch (error) {
  assert.deepEqual(pageErrors, [])
  throw error
} finally {
  await browser.close()
}
