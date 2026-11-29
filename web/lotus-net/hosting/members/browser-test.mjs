import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { regtestIdentityFailure } from '../../../../wallets/vase-web/src/connect-check.js'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
assert.ok(process.env.LOTUS_MEMBER_STATE, 'Set LOTUS_MEMBER_STATE to the running pilot state directory')
const outbox = path.join(process.env.LOTUS_MEMBER_STATE, 'outbox')
const newsletterCase = process.env.LOTUS_EXPECT_NEWSLETTER_DELIVERY
const distributionCheckpoint = process.env.LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT

const engines = { chromium, webkit }
const selectedEngine = process.env.LOTUS_SITE_BROWSER
assert.ok(!distributionCheckpoint || selectedEngine, 'Use a fresh disposable chain and one browser per distribution run.')
assert.ok(!selectedEngine || Object.hasOwn(engines, selectedEngine), 'Choose chromium or webkit')
for (const engine of selectedEngine ? [engines[selectedEngine]] : Object.values(engines)) {
  const browser = await engine.launch()
  try {
    const email = `member-${randomUUID()}@example.test`
    const password = randomUUID()
    const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(origin + '/community/')
    await page.getByRole('link', { name: 'Open your member account' }).click()
    await page.waitForURL('**/review/account/')
    await page.getByText(/Join Lotusia for free.*without a wallet/).waitFor()
    assert.equal(await page.getByRole('link', { name: 'Browse meetups before joining' }).getAttribute('href'),
      '/review/meetups/#find-a-meetup')
    await page.getByRole('textbox', { name: 'Email address' }).focus()
    await page.keyboard.type(email)
    await page.keyboard.press('Tab')
    await page.keyboard.type(password)
    await page.keyboard.press('Enter')
    await page.getByRole('status').filter({ hasText: 'Follow the verification link' }).waitFor()
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: 'Verify your email before signing in.' }).waitFor()
    await page.getByRole('button', { name: 'Request a new verification link' }).and(page.locator(':enabled')).press('Enter')
    const verificationHeading = page.getByRole('heading', { name: 'Get a new verification link' })
    await verificationHeading.waitFor()
    assert.equal(await verificationHeading.evaluate(heading => heading === document.activeElement), true)
    assert.equal(await page.getByLabel('Password', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('textbox', { name: 'Email address' }).inputValue(), email)
    await page.getByRole('button', { name: 'Send verification link' }).and(page.locator(':enabled')).press('Enter')
    await page.getByRole('status').filter({ hasText: 'check for a new link' }).waitFor()
    const pending = await Promise.all((await readdir(outbox)).map(async (name) =>
      JSON.parse(await readFile(path.join(outbox, name), 'utf8'))))
    const verifications = pending.filter((entry) => entry.to === email)
    assert.ok(verifications.length >= 2, 'Signup and resend each stored a verification message')
    const [verification] = verifications
    const invalid = new URL(verification.url)
    invalid.searchParams.set('token', 'invalid')
    await page.goto(invalid.href)
    await verificationHeading.waitFor()
    await page.getByRole('alert').filter({ hasText: 'Enter your email to request a new one.' }).waitFor()
    assert.equal(await page.getByLabel('Password', { exact: true }).count(), 0)
    await page.goto(verification.url)
    await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    await page.getByRole('textbox', { name: 'Email address' }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText(email, { exact: true }).waitFor()
    const card = page.getByRole('region', { name: 'Lotusia member' })
    await card.getByText('We decide what counts.', { exact: true }).waitFor()
    assert.doesNotMatch(await card.innerText(), /Specimen|Sponsor|Patron|@example\.test/)
    assert.equal(await card.evaluate(element => element.scrollWidth <= element.clientWidth), true)
    const findMeetup = page.getByRole('link', { name: 'Find a meetup', exact: true })
    assert.ok(await findMeetup.evaluate(link => link === document.activeElement))
    assert.ok(await findMeetup.evaluate(link => {
      const bounds = link.getBoundingClientRect()
      return bounds.top >= 0 && bounds.bottom <= innerHeight
    }))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.keyboard.press('Enter')
    await page.waitForURL('**/review/meetups/#find-a-meetup')
    await page.getByRole('heading', { name: 'Find a meetup', exact: true }).waitFor()
    await page.goBack()
    assert.equal(await page.getByRole('link', { name: 'Follow a recorded Vase payment' }).getAttribute('href'), '/learn/payment/')
    assert.equal(await page.getByRole('link', { name: 'Plan a meetup and share a calendar invite' }).getAttribute('href'), '/community/#plan-meetup')
    await page.getByRole('heading', { name: 'Help fund Lotus development' }).waitFor()
    const address = encodeTyped('rxpi', new Uint8Array(32).fill(44), 1)
    await page.getByRole('textbox', { name: 'Vase receiving address' }).fill(address)
    await page.getByRole('button', { name: 'Link receiving address', exact: true }).click()
    await page.getByRole('status').filter({ hasText: 'Receiving address linked.' }).waitFor()
    if (process.env.LOTUS_EXPECT_POOL_DISABLED === '1') {
      await page.getByText(/Browser mining is unavailable in this preview/).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Review pool terms' }).count(), 0)
      assert.equal((await context.request.get(origin + '/api/member/mining/pool')).status(), 404)
    }
    const preference = page.getByRole('checkbox', { name: 'Send me Lotus Updates' })
    const newsletter = page.getByRole('form', { name: 'Lotus Updates' })
    await page.getByRole('link', { name: 'Manage email preferences', exact: true }).press('Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'email-preferences')
    const choices = page.getByRole('region', { name: 'Email preferences', exact: true })
    await choices.getByRole('form', { name: 'Lotus Updates', exact: true }).waitFor()
    const meetupEmails = choices.getByRole('checkbox', { name: 'Email me about changes to my meetups' })
    await meetupEmails.waitFor()
    assert.equal(await meetupEmails.isChecked(), false)
    const archive = newsletter.getByRole('link', { name: 'Read Lotus Updates on the site' })
    assert.equal(await archive.getAttribute('href'), '/updates/')
    const providerConfigured = newsletterCase === 'subscribed' || newsletterCase === 'suppressed'
    async function waitForMailingList(copy) {
      const status = newsletter.getByText(copy, { exact: true })
      for (let attempts = 0; attempts < 10 && !(await status.isVisible()); attempts++) {
        await page.waitForTimeout(250)
        await page.reload()
        await preference.waitFor()
      }
      await status.waitFor()
    }
    if (newsletterCase) {
      await newsletter.getByRole('status').filter({ hasText: newsletterCase === 'local'
        ? 'Email delivery is paused' : 'Email updates are off.' }).waitFor()
    }
    assert.equal(await preference.isChecked(), false, 'Newsletter consent begins unchecked')
    const distribution = page.getByRole('region', { name: 'Receiving address for test distributions' })
    const api = origin + '/api/member/distribution-address'
    if (process.env.LOTUS_EXPECT_DISTRIBUTION_MISMATCH === '1') {
      const state = await (await context.request.get(api)).json()
      const gateway = await context.request.get(
        'http://127.0.0.1:' + process.env.LOTUS_MEMBER_DISTRIBUTION_VASE_PORT + '/node-profile')
      assert.equal(gateway.status(), 200)
      const identity = await gateway.json()
      assert.equal(regtestIdentityFailure(identity), undefined)
      assert.notEqual(identity.checkpoint.hash, state.profile.checkpoint)
      assert.equal(state.wallet, null)
      await distribution.getByText(/test wallet’s network could not be verified/).waitFor()
      assert.equal(await distribution.getByRole('link', { name: 'Open Vase for this test (new tab)' }).count(), 0)
      assert.equal(await distribution.getByRole('button', { name: 'Save test receiving address' }).getAttribute('aria-disabled'), 'true')
      const denied = await context.request.put(api, { headers: { origin },
        data: { profileId: state.profile.id, checkpoint: state.profile.checkpoint, revision: state.revision, address } })
      assert.equal(denied.status(), 503)
      assert.equal((await (await context.request.get(api)).json()).address, null)
      console.log(engine.name(), 'different regtest checkpoint withheld the wallet link and rejected enrollment')
    } else if (distributionCheckpoint) {
      const anonymous = await browser.newContext()
      try { assert.equal((await anonymous.request.get(api)).status(), 401) }
      finally { await anonymous.close() }
      const state = await (await context.request.get(api)).json()
      assert.equal(state.profile.checkpoint, distributionCheckpoint)
      assert.equal(state.address, null)
      const formAddress = distribution.getByRole('textbox', { name: 'Test distribution address' })
      const saveAddress = distribution.getByRole('button', { name: 'Save test receiving address' })
      const walletLink = distribution.getByRole('link', { name: 'Open Vase for this test (new tab)' })
      const retry = distribution.getByRole('button', { name: 'Check saved address' })
      await page.route(api, route => route.fulfill({ status: 503, json: {} }), { times: 1 })
      await retry.focus()
      await page.keyboard.press('Enter')
      await distribution.getByRole('alert').filter({ hasText: 'Could not load your test receiving address.' }).waitFor()
      assert.ok(await retry.evaluate(button => document.activeElement === button))
      await walletLink.waitFor({ state: 'detached' })
      assert.equal(await saveAddress.getAttribute('aria-disabled'), 'true')
      await page.keyboard.press('Enter')
      await walletLink.waitFor()
      assert.equal(await saveAddress.getAttribute('aria-disabled'), 'false')
      assert.ok(await retry.evaluate(button => document.activeElement === button))
      const proof = await (await import('../../../../wallets/vase-web/tests/trade-payment.mjs')).openTradePaymentProof()
      assert.equal(state.wallet, proof.vase)
      assert.equal(await walletLink.getAttribute('href'), proof.vase)
      const identity = await (await context.request.get(new URL('/node-profile', proof.vase).href)).json()
      assert.equal(identity.checkpoint.hash, state.profile.checkpoint)
      assert.equal(identity.chronikCheckpoint, state.profile.checkpoint)
      const [wallet] = await Promise.all([page.waitForEvent('popup'), walletLink.click()])
      const recipient = await proof.setupWallet(wallet)
      await formAddress.fill(recipient.address)
      await saveAddress.focus()
      await page.keyboard.press('Enter')
      await distribution.getByRole('status').filter({ hasText: 'Test receiving address saved.' }).waitFor()
      assert.equal(await saveAddress.evaluate(button => document.activeElement === button), true)
      const enrollment = await (await context.request.get(api)).json()
      assert.equal(enrollment.address, recipient.address)
      assert.equal((await (await context.request.get(origin + '/api/member/mining')).json()).address, address)
      assert.equal(await preference.isChecked(), false)
      await page.reload()
      await formAddress.waitFor()
      assert.equal(await formAddress.inputValue(), recipient.address)
      const payerContext = await browser.newContext()
      try {
        const payer = await proof.setupWallet(await payerContext.newPage())
        const { rpc, chronikUrl } = await import('../../../../wallets/vase-web/scripts/lab-node.mjs')
        const { ChronikClient } = await import('../../../../wallets/vase-web/node_modules/chronik-client/dist/index.js')
        assert.equal(await rpc('getblockhash', [1]), enrollment.profile.checkpoint)
        await rpc('generatetoaddress', [101, payer.address])
        const { txid } = await proof.sendFromVase(payer.page, enrollment.address, '1.25', 1_250_000n)
        const [block] = await rpc('generatetoaddress', [1, payer.address])
        const rpcTxid = Buffer.from(txid, 'hex').reverse().toString('hex')
        const indexed = await new ChronikClient([chronikUrl]).tx(rpcTxid)
        assert.equal(indexed.block?.hash, block)
        assert.ok(indexed.outputs.some(output => output.sats === 1_250_000n))
        await wallet.getByRole('button', { name: 'Refresh balance', exact: true }).click()
        await wallet.getByRole('button', { name: 'Payments', exact: true }).click()
        await wallet.getByRole('button').filter({ hasText: 'Received 1.25 XPI' }).click()
        await wallet.getByRole('status').filter({ hasText: /^Mined$/ }).waitFor()
        assert.equal(await wallet.getByLabel('Transaction ID', { exact: true }).inputValue(), txid)
        await writeFile(path.join(process.env.LOTUS_TRADE_PAYMENT_EVIDENCE, 'receipt.json'), JSON.stringify({
          browser: engine.name(), network: { checkpoint: enrollment.profile.checkpoint },
          payment: { txid, rpcTxid, amountAtoms: 1_250_000, block, height: indexed.block.height },
        }, null, 2), { flag: 'wx', mode: 0o600 })
        console.log(engine.name(), 'signed test payment to enrolled address verified by Vase and Chronik', txid, block)
      } finally {
        await payerContext.close()
      }
      const remove = distribution.getByRole('button', { name: 'Remove test receiving address' })
      await page.route(api, route => route.fulfill({ status: 503, json: { error: 'Could not verify Vase.' } }), { times: 1 })
      await saveAddress.click()
      await distribution.getByRole('alert').filter({ hasText: 'Could not verify Vase.' }).waitFor()
      await walletLink.waitFor({ state: 'detached' })
      assert.equal(await saveAddress.getAttribute('aria-disabled'), 'true')
      assert.equal(await formAddress.inputValue(), recipient.address)
      await remove.focus()
      await page.keyboard.press('Enter')
      await distribution.getByRole('status').filter({ hasText: 'Test receiving address removed.' }).waitFor()
      assert.equal(await formAddress.evaluate(field => document.activeElement === field), true)
      assert.equal(await formAddress.inputValue(), '')
      assert.equal((await (await context.request.get(api)).json()).address, null)
      assert.equal((await (await context.request.get(origin + '/api/member/mining')).json()).address, address)
    } else {
      assert.equal((await context.request.get(origin + '/api/member/distribution-address')).status(), 404)
      assert.equal(await distribution.count(), 0)
    }
    await preference.check()
    const savePreference = newsletter.getByRole('button', { name: 'Save email preference' })
    const consentSaved = Promise.withResolvers()
    const publishConsent = Promise.withResolvers()
    let saveCalls = 0
    const holdSave = async route => {
      if (route.request().method() !== 'PUT') return route.continue()
      saveCalls++
      const response = await route.fetch()
      consentSaved.resolve(response.status())
      await publishConsent.promise
      await route.fulfill({ response })
    }
    await page.route(origin + '/api/member', holdSave)
    try {
      await savePreference.focus()
      await page.keyboard.press('Enter')
      assert.equal(await consentSaved.promise, 200)
      assert.ok(await savePreference.evaluate(el => el === document.activeElement && el.getAttribute('aria-disabled') === 'true'))
      await page.keyboard.press('Enter')
      assert.equal(saveCalls, 1)
    } finally {
      publishConsent.resolve()
    }
    await page.getByRole('status').filter({ hasText: 'You opted in' }).waitFor()
    await page.unroute(origin + '/api/member', holdSave)
    assert.ok(await savePreference.evaluate(el => el === document.activeElement))
    if (providerConfigured) {
      await newsletter.getByText('Your choice is saved. The mailing list update is pending.').waitFor()
    }
    const foreignWrite = await context.request.put(origin + '/api/member', {
      headers: { origin: 'https://example.test' },
      data: { subscribed: false },
    })
    assert.equal(foreignWrite.status(), 403)

    const privateContext = await browser.newContext()
    try {
      assert.equal((await privateContext.request.get(origin + '/api/member')).status(), 401)
      assert.equal((await privateContext.request.get(origin + '/api/member/mining')).status(), 401)
    } finally {
      await privateContext.close()
    }
    await page.reload()
    await preference.waitFor()
    assert.equal(await preference.isChecked(), true, 'Consent survives reload')
    if (providerConfigured) {
      await waitForMailingList(newsletterCase === 'subscribed'
        ? 'The mailing list confirmed your last opt-in.' : 'The mailing list kept email updates off for this address.')
    }
    await page.getByText(address.slice(0, 12) + '…' + address.slice(-8), { exact: true }).waitFor()
    assert.equal(await page.getByRole('textbox', { name: 'Vase receiving address' }).inputValue(), address)
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')]
      .filter((element) => element.getBoundingClientRect().right > innerWidth || element.scrollWidth > element.clientWidth + 1)
      .filter((element) => element.getBoundingClientRect().width > 1 && getComputedStyle(element).position !== 'absolute')
      .map((element) => element.tagName + ' ' + (element.className?.baseVal ?? element.className)))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Horizontal overflow at enlarged text: ' + overflow.join(', '))
    await preference.uncheck()
    await page.getByRole('button', { name: 'Save email preference' }).click()
    await page.getByRole('status').filter({ hasText: 'You opted out' }).waitFor()
    await page.getByRole('button', { name: 'Unlink receiving address' }).click()
    await page.getByText('No receiving address linked.').waitFor()
    await page.reload()
    await preference.waitFor()
    assert.equal(await preference.isChecked(), false, 'Opt-out survives reload')
    if (providerConfigured) await waitForMailingList('The mailing list confirmed your last opt-out.')
    await archive.focus()
    await page.keyboard.press('Enter')
    await page.waitForURL('**/updates/')
    await page.getByRole('heading', { name: 'Lotus Updates', exact: true }).waitFor()
    const manageUpdates = page.getByRole('link', { name: 'Manage email updates', exact: true })
    const focusPreference = () => page.waitForFunction(() => {
      const heading = document.getElementById('newsletter-heading')
      if (document.activeElement !== heading) return false
      const bounds = heading.getBoundingClientRect()
      return bounds.top >= 0 && bounds.bottom <= innerHeight
    })
    assert.equal(await manageUpdates.getAttribute('href'), '/review/account/#newsletter-heading')
    await manageUpdates.press('Enter')
    await page.waitForURL('**/review/account/#newsletter-heading')
    await focusPreference()
    assert.equal(await preference.isChecked(), false)
    await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter')
    await page.getByRole('status').filter({ hasText: 'You signed out' }).waitFor()
    assert.equal((await context.request.get(origin + '/api/member')).status(), 401)
    await page.goto(origin + '/updates/')
    await manageUpdates.press('Enter')
    await page.waitForURL('**/review/account/#newsletter-heading')
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
    await page.getByLabel('Email address', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter')
    await focusPreference()
    assert.equal(await preference.isChecked(), false)
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.goto(origin + '/gameplan/#membership')
    const sponsorship = page.getByRole('link', { name: 'See sponsorship in the private pilot', exact: true })
    await sponsorship.press('Enter')
    await page.waitForURL('**/review/account/#support-title')
    await page.waitForFunction(() => document.activeElement?.id === 'support-title')
    assert.equal(await page.getByRole('link', { name: 'Vase wallet payments', exact: true }).getAttribute('href'), '/learn/payment/')
    assert.deepEqual(errors, [], 'No browser runtime errors')
    console.log(engine.name() + ': signup, verification, sign-in, privacy, opt-in, opt-out, wallet link/unlink, sign-out and narrow layout passed')
  } finally {
    await browser.close()
  }
}
