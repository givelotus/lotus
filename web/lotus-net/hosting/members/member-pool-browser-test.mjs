import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { ChronikClient } from '../../../../wallets/vase-web/node_modules/chronik-client/dist/index.js'
import regtestFixture from '../../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' }

const state = process.env.LOTUS_MEMBER_STATE
assert.ok(state, 'Set LOTUS_MEMBER_STATE to a disposable mining pilot directory')
const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4783'
const { checkpoint, chronik, explorerPort } = JSON.parse(await readFile(path.join(state, 'node.json')))
const index = new ChronikClient(['http://127.0.0.1:' + chronik])
const outbox = path.join(state, 'outbox')
const expectHistory = process.env.LOTUS_EXPECT_POOL_HISTORY === '1'

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
  try {
    const email = `mining-${randomUUID()}@example.test`
    const password = randomUUID()
    const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const calls = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/api/member/mining/pool')) {
        calls.push(request.postDataJSON().action)
      }
    })
    assert.equal((await context.request.get(origin + '/api/member/mining/pool')).status(), 401)
    assert.equal((await context.request.get(origin + '/api/member/mining/payouts')).status(), 401)
    await page.goto(origin + '/community/')
    await page.getByRole('link', { name: 'Open your member account' }).press('Enter')
    await page.getByRole('textbox', { name: 'Email address' }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByLabel('Password', { exact: true }).press('Enter')
    await page.getByRole('status').filter({ hasText: 'Follow the verification link' }).waitFor()
    const pending = await Promise.all((await readdir(outbox)).map(async (name) =>
      JSON.parse(await readFile(path.join(outbox, name), 'utf8'))))
    await page.goto(pending.find((entry) => entry.to === email).url)
    await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
    await page.getByRole('textbox', { name: 'Email address' }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter')

    const miningShortcut = page.getByRole('link', { name: 'Mine test XPI', exact: true })
    await miningShortcut.press('Enter')
    const miningHeading = page.getByRole('heading', { name: 'Mining and payouts', exact: true })
    assert.equal(await miningHeading.evaluate(heading => document.activeElement === heading), true)
    const details = page.getByText('Network details', { exact: true })
    await details.press('Enter')
    await page.getByText('Signing ChainID', { exact: true }).waitFor()
    const zoom = await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true,
      'Expanded network details fit at 320px with enlarged text')
    await zoom.evaluate(style => style.remove())
    await details.press('Enter')
    await page.getByText('Signing ChainID', { exact: true }).waitFor({ state: 'hidden' })

    await page.getByText(/mine for your first test XPI/).waitFor()
    const hasWebGPU = await page.evaluate(() => Boolean(navigator.gpu))
    if (hasWebGPU) {
      await page.getByText(/make a receiving address in Vase with an empty wallet.*choose when to start mining/).waitFor()
    } else {
      await page.getByRole('status').filter({ hasText: /ask someone to send you test XPI on the same network/ }).waitFor()
    }
    assert.equal(await page.getByRole('button', { name: 'Start mining', exact: true }).count(), 0)
    assert.deepEqual(calls, [], 'Reading how to get test XPI does not start mining')

    const walletLink = page.getByRole('link', { name: 'Open private Vase Web (new tab)' })
    const [vase] = await Promise.all([page.waitForEvent('popup'), walletLink.press('Enter')])
    vase.on('pageerror', (error) => errors.push(error.message))
    const walletPassword = vase.getByLabel('Wallet password', { exact: true })
    await walletPassword.waitFor()
    const { expectedCheckpoint } = await (await context.request.get(new URL('/node-profile', vase.url()).href)).json()
    assert.equal(expectedCheckpoint, checkpoint, 'Vase and the mining pilot use the same instance')
    await walletPassword.fill(password)
    await vase.getByLabel('Confirm password', { exact: true }).fill(password)
    await vase.getByRole('button', { name: 'Create wallet', exact: true }).press('Enter')
    await vase.locator('#live-balance').filter({ hasText: '0.00 XPI' }).waitFor()
    await vase.getByRole('button', { name: 'Receive', exact: true }).press('Enter')
    await vase.getByRole('button', { name: 'Show full address', exact: true }).press('Enter')
    const address = await vase.getByLabel('Full receiving address').inputValue()
    assert.match(address, /^rxpi1p/)
    await page.bringToFront()
    await page.getByRole('textbox', { name: 'Vase receiving address' }).fill(address)
    await page.getByRole('button', { name: 'Link receiving address', exact: true }).press('Enter')
    await page.getByText(address.slice(0, 12) + '…' + address.slice(-8), { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Start mining', exact: true }).count(), 0)
    const history = page.getByRole('region', { name: 'Mining payouts' })
    if (expectHistory) {
      await history.getByText('No rewards on this page.', { exact: true }).waitFor()
      await history.getByText(/Checked through block [0-9]+/).waitFor()
      const refresh = history.getByRole('button', { name: 'Refresh payouts' })
      await refresh.focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.activeElement?.id === 'payout-history-heading')

    }

    const review = page.getByRole('button', { name: 'Review pool terms', exact: true })
    await review.focus()
    await page.keyboard.press('Enter')
    await page.getByText(/Pool fee 1\.25%/).waitFor()
    assert.deepEqual(calls, [], 'Connecting a wallet and reviewing terms do not start mining')
    const mining = page.getByRole('region', { name: 'Browser mining' })
    await mining.getByText(/the share count resets and unpaid work can be lost/).waitFor()
    const shareCount = mining.getByText('Shares accepted for this worker', { exact: true })
    const estimate = mining.getByText('Estimated reward on the current job', { exact: true })
    const resultLink = mining.getByRole('link', { name: 'View this payout in the explorer (new tab)', exact: true })
    assert.equal(await resultLink.count(), 0, 'Reviewing pool terms cannot show an unverified payout')
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true,
      'Mining controls fit at 320px with enlarged text')
    const start = page.getByRole('button', { name: 'Start mining', exact: true })
    if (engine === chromium) {
      const poolRoute = '**/api/member/mining/pool'
      let releaseStart
      let poolReserved
      let firstStop = true
      const startHeld = new Promise(resolve => { releaseStart = resolve })
      const reservation = new Promise(resolve => { poolReserved = resolve })
      const holdStart = async route => {
        const action = route.request().postDataJSON()?.action
        if (action === 'stop' && firstStop) {
          firstStop = false
          return route.fulfill({ status: 429, json: { error: 'The pool is busy.' } })
        }
        if (action !== 'start') return route.continue()
        const response = await route.fetch()
        poolReserved(response.ok())
        await startHeld
        await route.fulfill({ response })
      }
      await context.route(poolRoute, holdStart)
      try {
        await start.focus()
        await page.keyboard.press('Enter')
        assert.equal(await reservation, true, 'The real pool reserved a session')
        await page.getByText('Requesting a mining session…').waitFor()
        const stop = page.getByRole('button', { name: 'Stop mining', exact: true })
        assert.ok(await stop.evaluate(button => document.activeElement === button))
        await page.keyboard.press('Enter')
        const canceled = page.getByRole('status').filter({ hasText: 'Mining canceled before it started.' })
        await canceled.waitFor()
        assert.ok(await canceled.evaluate(element => {
          const bounds = element.getBoundingClientRect()
          return document.activeElement === element && bounds.top >= 0 && bounds.bottom <= innerHeight
        }))
        assert.ok(await start.isDisabled(), 'Wait for the canceled reservation to be released')
        releaseStart()
        const retry = page.getByRole('button', { name: 'Retry releasing session' })
        await retry.waitFor()
        assert.ok(await start.isDisabled(), 'A failed release must keep Start disabled')
        await page.getByRole('alert').filter({ hasText: 'The pool did not confirm' }).waitFor()
        const released = page.waitForResponse(response => response.url().endsWith('/api/member/mining/pool')
          && response.request().postDataJSON()?.action === 'stop')
        await page.keyboard.press('Tab')
        assert.ok(await retry.evaluate(button => document.activeElement === button))
        await page.keyboard.press('Enter')
        assert.ok((await released).ok())
        await page.waitForFunction(() =>
          [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Start mining' && !button.disabled))
        assert.ok(await start.evaluate(button => document.activeElement === button))
        assert.deepEqual(calls, ['start', 'stop', 'stop'], 'Canceled startup neither requested work nor submitted shares')
      } finally {
        releaseStart()
        await context.unroute(poolRoute, holdStart)
      }

      let releaseJob
      const jobHeld = new Promise((resolve) => { releaseJob = resolve })
      const holdJob = async (route) => {
        if (route.request().postDataJSON()?.action !== 'getminingjob') return route.continue()
        await jobHeld
        await route.abort().catch(() => {})
      }
      await context.route(poolRoute, holdJob)
      try {
        const jobRequested = page.waitForRequest((request) => request.method() === 'POST'
          && request.url().endsWith('/api/member/mining/pool')
          && request.postDataJSON()?.action === 'getminingjob')
        await start.focus()
        await page.keyboard.press('Enter')
        await jobRequested
        assert.equal(await shareCount.count(), 0, 'Wait for the node before showing a share count')
        assert.equal(await estimate.count(), 0, 'No estimate before the first job')
        const stop = page.getByRole('button', { name: 'Stop mining', exact: true })
        assert.ok(await stop.evaluate(button => document.activeElement === button),
          'Stop stays focused between reservation and the first job')
        const stopResponse = page.waitForResponse((response) => response.url().endsWith('/api/member/mining/pool')
          && response.request().postDataJSON()?.action === 'stop')
        await page.keyboard.press('Enter')
        assert.equal((await stopResponse).ok(), true)
        await page.getByText('Mining stopped.', { exact: true }).waitFor()
        assert.equal(calls.includes('submitminingshare'), false)
      } finally {
        releaseJob()
        await context.unroute(poolRoute, holdJob)
      }

      let payout
      let acceptedShares
      const blocks = []
      for (let attempt = 0; attempt < 2 && !payout; attempt++) {
        const response = page.waitForResponse(async (response) => {
          const request = response.request()
          if (request.method() !== 'POST' || !request.url().endsWith('/api/member/mining/pool')
              || request.postDataJSON()?.action !== 'submitminingshare' || !response.ok()) return false
          const result = await response.json()
          return result.accepted && result.block_found
        })
        await start.focus()
        await page.keyboard.press('Enter')
        const result = await (await response).json()
        payout = result.payout
        acceptedShares = result.accepted_shares
        blocks.push({ status: result.payoutStatus, hash: result.block_hash })
        if (!payout) {
          assert.equal(result.payoutStatus, 'none')
          await page.getByText(/This block did not pay your address/).waitFor()
          assert.equal(await resultLink.count(), 0)
        }
      }
      assert.ok(payout && BigInt(payout.atoms) > 0n)
      await page.getByText('The node confirmed a test payout. Mining stopped after one block.').waitFor()
      assert.equal(await shareCount.locator('xpath=following-sibling::dd').textContent(), String(acceptedShares))
      assert.equal(await estimate.count(), 0, 'A stopped miner keeps the receipt without a job estimate')
      await page.getByText(payout.txid, { exact: true }).waitFor()
      const submitted = calls.filter((action) => action === 'submitminingshare').length
      assert.ok(submitted >= blocks.length)
      const indexed = await index.tx(payout.rpcTxid)
      assert.equal(indexed.block.height, payout.height)
      assert.equal(indexed.block.hash, payout.blockHash)
      assert.equal(payout.outputIndexes.reduce((sum, output) => sum + indexed.outputs[output].sats, 0n), BigInt(payout.atoms))
      await resultLink.waitFor()
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'View this payout in the explorer (new tab)')
      assert.ok(await resultLink.evaluate(element => {
        const { height, top, bottom } = element.getBoundingClientRect()
        return height >= 44 && top >= 0 && bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth
      }))
      if (process.env.LOTUS_MEMBER_POOL_SCREENSHOT) {
        await page.screenshot({ path: process.env.LOTUS_MEMBER_POOL_SCREENSHOT.replace(/\.png$/, '-focused.png') })
      }
      const [resultReceipt] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')])
      assert.equal(new URL(resultReceipt.url()).port, String(explorerPort))
      assert.equal(new URL(resultReceipt.url()).hash, '#/transactions/by-id/' + payout.txid)
      await resultReceipt.getByRole('heading', { name: 'Transaction', exact: true }).waitFor()
      await resultReceipt.getByText(payout.txid, { exact: true }).first().waitFor()
      await resultReceipt.close()
      await page.bringToFront()
      if (expectHistory) {
        const receiptName = 'View reward at block ' + payout.height + ', output ' + payout.outputIndexes[0] + ' in explorer'
        const payoutLink = history.getByRole('link', { name: receiptName, exact: true })
        const [receipt] = await Promise.all([page.waitForEvent('popup'), payoutLink.click()])
        assert.equal(new URL(receipt.url()).port, String(explorerPort))
        assert.equal(new URL(receipt.url()).hash, '#/outputs/' + payout.txid + '/' + payout.outputIndexes[0])
        await receipt.getByRole('heading', { name: 'Historical output', exact: true }).waitFor()
        await receipt.getByRole('heading', { name: 'Output ' + payout.outputIndexes[0], exact: true }).waitFor()
        await receipt.close()
        await page.bringToFront()
        assert.equal(await history.getByRole('listitem').count(), payout.outputIndexes.length)
        const rewardAmount = (Number(indexed.outputs[payout.outputIndexes[0]].sats) / 1_000_000)
          .toFixed(6).replace(/\.?0+$/, '') + ' test XPI'
        await history.getByText(rewardAmount, { exact: true }).waitFor()
        const reward = history.getByRole('listitem').filter({ has: page.getByRole('link', { name: receiptName, exact: true }) })
        await reward.getByText('Wait ' + (regtestFixture.coinbase_maturity_blocks - 1) + ' more blocks before spending', { exact: true }).waitFor()

      }

      await page.getByRole('button', { name: 'Start mining', exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Stop mining', exact: true }).count(), 0)
      await vase.bringToFront()
      await vase.getByRole('button', { name: 'Back to balance', exact: true }).click()
      await vase.getByRole('button', { name: 'Refresh balance', exact: true }).click()
      await vase.getByRole('button', { name: 'Payments', exact: true }).click()
      await vase.getByRole('button', { name: /Received .*XPI/ }).click()
      assert.equal(await vase.getByLabel('Transaction ID').inputValue(), payout.txid)
      const [explorer] = await Promise.all([vase.waitForEvent('popup'),
        vase.getByRole('link', { name: 'Open in private explorer' }).click()])
      assert.equal(new URL(explorer.url()).port, String(explorerPort))
      assert.equal(new URL(explorer.url()).hash, '#/transactions/by-id/' + payout.txid)
      await explorer.getByRole('heading', { name: 'Transaction', exact: true }).waitFor()
      await explorer.getByText(payout.txid, { exact: true }).first().waitFor()
      if (process.env.LOTUS_MEMBER_POOL_SCREENSHOT) {
        await page.bringToFront()
        await page.getByRole('heading', { name: 'Browser mining' }).evaluate((element) => element.scrollIntoView())
        await page.screenshot({ path: process.env.LOTUS_MEMBER_POOL_SCREENSHOT })
      }
      assert.equal(calls.filter((action) => action === 'submitminingshare').length, submitted)
      console.log(JSON.stringify({ engine: 'Chrome', checkpoint, blocks, ...payout }))
    } else if (!await page.evaluate(() => Boolean(navigator.gpu))) {
      assert.equal(await start.isDisabled(), true)
      await page.getByRole('status').filter({ hasText: 'Mining needs WebGPU.' }).waitFor()
      assert.deepEqual(calls, [])
    } else {
      assert.equal(await start.isEnabled(), true)
      assert.deepEqual(calls, [], 'WebKit requires an explicit start')
    }
    assert.deepEqual(errors, [], 'No uncaught browser errors')
    console.log(engine.name() + ': verified member, matching Vase instance, opt-in, keyboard and narrow layout passed')
  } finally {
    await browser.close()
  }
}
