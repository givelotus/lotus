import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
const outbox = path.join(process.env.LOTUS_MEMBER_STATE, 'outbox')
const engine = process.env.LOTUS_SITE_BROWSER === 'webkit' ? webkit : chromium
const proof = process.env.LOTUS_TRADE_PAYMENT_EVIDENCE
  ? await (await import('../../../../wallets/vase-web/tests/trade-payment.mjs')).openTradePaymentProof() : null
const browser = await engine.launch()
const problems = []
const testReports = process.env.LOTUS_EXPECT_TRADE_REPORTS === '1'

async function createMember() {
  const email = 'trade-' + randomUUID() + '@example.test'
  const password = randomUUID()
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror', (failure) => problems.push(failure.message))
  const signup = await context.request.post(origin + '/api/auth/sign-up/email', {
    headers: { origin },
    data: { email, password, name: 'Lotus member', callbackURL: '/review/account/?verified=1' },
  })
  assert.equal(signup.ok(), true, 'Disposable member signup HTTP ' + signup.status())
  const pending = await Promise.all((await readdir(outbox)).map(async (name) =>
    JSON.parse(await readFile(path.join(outbox, name), 'utf8'))))
  const verification = pending.find(({ to }) => to === email)
  assert.ok(verification)
  await page.goto(verification.url)
  await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
  await page.getByLabel('Email address', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter')
  await page.getByRole('link', { name: 'Offer or find something in a trade group' }).click()
  await page.getByRole('heading', { name: 'Trade with people you know' }).waitFor()
  return { context, page, email }
}

async function checkReplies(page) {
  const check = page.getByRole('button', { name: 'Check for replies', exact: true })
  await check.focus({ timeout: 5000 })
  await page.keyboard.press('Enter')
  await page.getByRole('status').filter({ hasText: 'Trade group refreshed.' }).waitFor()
  assert.ok(await check.evaluate(button => document.activeElement === button))
}

try {
  const host = await createMember()
  const neighbor = await createMember()
  const publicReader = await browser.newContext({ viewport: { width: 320, height: 568 } })
  const anonymous = await publicReader.newPage()
  await anonymous.goto(origin + '/review/trade/')
  await anonymous.getByRole('link', { name: 'Open your member account to join or post' }).waitFor()
  await anonymous.getByRole('link', { name: 'See a test payment spent again' }).click()
  await anonymous.getByRole('heading', { name: 'Follow a payment that gets spent again' }).waitFor()
  await anonymous.getByText('12.5 test XPI', { exact: true }).waitFor()
  await anonymous.getByText('5 test XPI', { exact: true }).waitFor()
  await anonymous.getByText('Show the recorded transaction IDs', { exact: true }).click()
  assert.equal(await anonymous.locator('main details code').count(), 2)
  await anonymous.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  assert.equal(await anonymous.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await anonymous.setViewportSize({ width: 1280, height: 800 })
  assert.equal(await anonymous.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.equal((await publicReader.request.get(origin + '/api/member/trade')).status(), 401)
  assert.equal((await host.context.request.post(origin + '/api/member/trade', {
    headers: { origin: 'https://example.test' }, data: { action: 'create', name: 'Cross-origin test' },
  })).status(), 403)

  await host.page.getByText('Start a group', { exact: true }).click()
  await host.page.getByLabel('Group name').fill('Saturday repair group')
  await host.page.getByRole('button', { name: 'Create group' }).click()
  await host.page.getByRole('heading', { name: 'Saturday repair group' }).waitFor()
  await host.page.getByText('Manage invitations and listings').click()
  const invite = await host.page.getByLabel('Code to share').inputValue()
  const inviteUrl = await host.page.getByLabel('Invitation link', { exact: true }).inputValue()
  assert.equal(inviteUrl, origin + '/review/trade/#trade=' + invite)
  await anonymous.goto(inviteUrl)
  await anonymous.getByRole('link', { name: 'Sign in or join Lotusia to use this invitation' }).waitFor()
  assert.equal(await anonymous.getByRole('heading', { name: 'Saturday repair group' }).count(), 0)
  await host.page.getByText('Post an offer or request').click()
  await host.page.getByLabel('What is it?').fill('Fix a bike brake')
  await host.page.getByLabel('Details', { exact: true }).fill('One repair at Saturday’s meetup.')
  await host.page.getByLabel('Price in test XPI').fill('12.5')
  await host.page.getByRole('button', { name: 'Post listing' }).click()
  await host.page.getByRole('heading', { name: 'Fix a bike brake' }).waitFor()

  assert.equal(await neighbor.page.getByRole('heading', { name: 'Fix a bike brake' }).count(), 0)
  await neighbor.page.goto(inviteUrl)
  const inviteField = neighbor.page.getByLabel('Invitation code', { exact: true })
  await inviteField.waitFor()
  assert.equal(await inviteField.inputValue(), invite)
  assert.equal(await neighbor.page.getByRole('heading', { name: 'Fix a bike brake' }).count(), 0)
  await neighbor.page.getByRole('button', { name: 'Join a group' }).click()
  await neighbor.page.getByRole('heading', { name: 'Fix a bike brake' }).waitFor()
  await neighbor.page.waitForFunction(() => location.hash === '#trade-group-heading')
  assert.equal(await neighbor.page.getByText('12.5 test XPI', { exact: false }).count(), 1)
  const buyerFilter = neighbor.page.getByRole('combobox', { name: 'Show listings' })
  await buyerFilter.selectOption({ label: 'My conversations' })
  await neighbor.page.getByRole('status').filter({ hasText: 'No conversations in this group yet.' }).waitFor()
  assert.equal(await neighbor.page.getByRole('heading', { name: 'Fix a bike brake' }).count(), 0)
  await buyerFilter.selectOption('all')
  await neighbor.page.getByText('Express interest', { exact: true }).click()
  await neighbor.page.getByLabel('Message to the person who posted').fill('Could you bring a 5 mm key?')
  await neighbor.page.getByRole('button', { name: 'Send interest' }).click()
  await neighbor.page.getByText('Interest sent. Check here for a reply.').waitFor()
  await checkReplies(host.page)
  await host.page.getByRole('textbox', { name: 'Private reply', exact: true }).fill('Yes, see you Saturday.')
  await host.page.getByRole('button', { name: 'Reply privately' }).click()
  await host.page.getByText('Reply sent.', { exact: true }).waitFor()
  const seller = proof ? await proof.setupWallet(await host.context.newPage()) : null
  const address = seller?.address ?? encodeTyped('rxpi', new Uint8Array(32).fill(41), 1)
  await host.page.getByLabel('Share your Vase receiving address').fill(address)
  await host.page.getByRole('button', { name: 'Share address with buyer' }).click()
  await host.page.getByText('Receiving address shared with the buyer.').waitFor()
  await neighbor.page.getByText('Post an offer or request').click()
  const draftTitle = neighbor.page.getByLabel('What is it?')
  await draftTitle.fill('Unsent neighbor offer')
  const delivery = Promise.withResolvers()
  await neighbor.page.route('**/api/member/trade', async route => {
    await delivery.promise
    await route.fulfill({ status: 503, json: {} })
  }, { times: 1 })
  const check = neighbor.page.getByRole('button', { name: 'Check for replies', exact: true })
  try {
    await check.click()
    await neighbor.page.getByRole('status').filter({ hasText: 'Checking for replies…' }).waitFor()
    assert.equal(await check.getAttribute('aria-disabled'), 'true')
  } finally {
    delivery.resolve()
  }
  await neighbor.page.getByRole('status').filter({ hasText: 'Could not check for replies. Try again.' }).waitFor()
  assert.equal(await draftTitle.inputValue(), 'Unsent neighbor offer')
  await checkReplies(neighbor.page)
  assert.equal(await draftTitle.inputValue(), 'Unsent neighbor offer')
  await neighbor.page.getByText('Their reply: Yes, see you Saturday.').waitFor()
  await buyerFilter.selectOption({ label: 'My conversations' })
  await checkReplies(neighbor.page)
  await neighbor.page.getByText('Their reply: Yes, see you Saturday.').waitFor()
  assert.equal(await buyerFilter.inputValue(), 'conversations')
  await buyerFilter.selectOption('all')
  assert.equal(await neighbor.page.getByText(host.email, { exact: false }).count(), 0)
  await neighbor.page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'))
  const handoff = neighbor.page.getByRole('region', { name: 'Vase payment details' })
  const compact = handoff.locator('.compact-address')
  await compact.waitFor()
  assert.equal(await compact.locator('.address-start').textContent(), address.slice(0, 6))
  assert.equal(await compact.locator('.address-end').textContent(), address.slice(-8))
  assert.ok(await compact.evaluate(element => {
    const [start, middle, end] = [...element.children]
    const endsFit = [start, end].every(part => {
      const bounds = part.getBoundingClientRect()
      return bounds.left >= 0 && bounds.right <= innerWidth && part.scrollWidth <= part.clientWidth
    })
    return endsFit && middle.scrollWidth > middle.clientWidth && getComputedStyle(middle).textOverflow === 'ellipsis'
  }), 'Only the middle of the address is clipped at 320 px and 200% text')

  if (proof) {
    await handoff.screenshot({ path: path.join(process.env.LOTUS_TRADE_PAYMENT_EVIDENCE, 'trade-address-320-200.png') })
  }
  const fullAddress = handoff.getByLabel('Full receiving address')
  assert.equal(await fullAddress.isVisible(), false)
  const fullToggle = handoff.getByText('Full address', { exact: true })
  await fullToggle.focus()
  await neighbor.page.keyboard.press('Enter')
  await fullAddress.waitFor()
  const recipientAddress = await fullAddress.inputValue()
  assert.equal(recipientAddress, address)
  await neighbor.page.keyboard.press('Enter')
  assert.equal(await fullAddress.isVisible(), false)

  await neighbor.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async value => { window.testCopiedText = value } },
    })
  })
  const copy = handoff.getByRole('button', { name: 'Copy address' })
  await copy.click()
  await handoff.getByRole('status').filter({ hasText: 'Receiving address copied.' }).waitFor()
  assert.equal(await neighbor.page.evaluate(() => window.testCopiedText), address)

  const copyAmount = handoff.getByRole('button', { name: 'Copy amount' })
  await copyAmount.focus()
  await neighbor.page.keyboard.press('Enter')
  await handoff.getByRole('status').filter({ hasText: 'Amount copied.' }).waitFor()
  const copiedAmount = await neighbor.page.evaluate(() => window.testCopiedText)
  assert.equal(copiedAmount, '12.5')

  await neighbor.page.evaluate(() => {
    navigator.clipboard.writeText = () => new Promise((_, reject) => {
      window.rejectClipboard = () => reject(new Error('Clipboard permission denied'))
    })
  })
  await copyAmount.focus()
  await neighbor.page.keyboard.press('Enter')
  await neighbor.page.waitForFunction(() => typeof window.rejectClipboard === 'function')
  assert.equal(await copyAmount.getAttribute('aria-disabled'), 'true')
  await neighbor.page.keyboard.press(engine === webkit ? 'Alt+Tab' : 'Tab')
  assert.ok(await copy.evaluate(button => document.activeElement === button))
  await neighbor.page.evaluate(() => window.rejectClipboard())
  await handoff.getByRole('status').filter({ hasText: 'Select and copy the amount.' }).waitFor()
  const fullAmount = handoff.getByLabel('Amount to enter in Vase', { exact: true })
  assert.equal(await fullAmount.inputValue(), copiedAmount)
  assert.ok(await copy.evaluate(button => document.activeElement === button))

  await neighbor.page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Clipboard permission denied') }
  })
  await copyAmount.focus()
  await neighbor.page.keyboard.press('Enter')
  await handoff.getByRole('status').filter({ hasText: 'Select and copy the amount.' }).waitFor()
  await neighbor.page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Amount to enter in Vase')
  assert.ok(await fullAmount.evaluate(field =>
    document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length))

  await copy.focus()
  await neighbor.page.keyboard.press('Enter')
  await handoff.getByRole('status').filter({ hasText: 'Select and copy the full receiving address.' }).waitFor()
  assert.ok(await fullAddress.evaluate(field =>
    document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length))
  await fullToggle.click()
  await handoff.getByRole('status').filter({ hasText: 'Select and copy the full receiving address.' }).waitFor({ state: 'hidden' })
  await neighbor.page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
  const displayedPrice = await neighbor.page.getByText('Price · 12.5 test XPI', { exact: true }).innerText()
  const wallet = await neighbor.page.getByRole('link', { name: 'Open Vase on private regtest' }).getAttribute('href')
  assert.equal(wallet, proof?.vase ?? `http://127.0.0.1:${process.env.LOTUS_REVIEW_WALLET_PORT ?? 4191}/live.html`)
  assert.equal((await neighbor.context.request.get(wallet)).ok(), true)
  if (proof) {
    const [, amount] = /^Price · (\d+(?:\.\d+)?) test XPI$/.exec(displayedPrice) ?? []
    assert.ok(amount, 'The buyer must read the exact amount from the board')
    const link = neighbor.page.getByRole('link', { name: 'Open Vase to pay (new tab)' })
    await neighbor.page.getByRole('article').filter({ has: link }).screenshot({
      path: path.join(process.env.LOTUS_TRADE_PAYMENT_EVIDENCE, 'trade-reply.png'),
    })
    assert.equal(await link.getAttribute('href'), wallet)
    const [buyerPage] = await Promise.all([neighbor.page.waitForEvent('popup'), link.click()])
    await buyerPage.waitForURL(wallet)
    assert.equal(copiedAmount, amount, 'The copied amount matches the displayed price')
    const paymentLinkName = 'Check for payment in Vase (new tab)'
    assert.equal(await neighbor.page.getByRole('link', { name: paymentLinkName }).count(), 0)
    const sellerReply = host.page.getByRole('region', { name: 'Private reply' })
    const paymentLink = sellerReply.getByRole('link', { name: paymentLinkName })
    await paymentLink.waitFor()
    assert.equal(await paymentLink.getAttribute('href'), wallet + '#payments')
    await host.page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    assert.equal(await host.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await paymentLink.screenshot({
      path: path.join(process.env.LOTUS_TRADE_PAYMENT_EVIDENCE, 'seller-payment-link.png'),
    })
    await host.page.evaluate(() => document.documentElement.style.removeProperty('font-size'))

    async function openSellerPayments() {
      await paymentLink.focus()
      const [page] = await Promise.all([host.page.waitForEvent('popup'), host.page.keyboard.press('Enter')])
      await page.waitForURL(wallet + '#payments')
      await page.getByRole('heading', { name: 'Unlock your wallet' }).waitFor()
      assert.equal(await page.getByRole('heading', { name: 'Payments' }).count(), 0)
      await page.getByLabel('Wallet password', { exact: true }).fill(seller.password)
      const unlock = page.getByRole('button', { name: 'Unlock wallet', exact: true })
      await unlock.click()
      await page.getByRole('alert').filter({ hasText: 'Lock the wallet in the other tab first.' }).waitFor()
      await seller.page.getByText('Settings', { exact: true }).click()
      await seller.page.getByRole('button', { name: 'Lock wallet', exact: true }).click()
      await seller.page.getByRole('heading', { name: 'Unlock your wallet' }).waitFor()
      await page.route('**/node-profile', route => route.fulfill({ status: 503, json: {} }), { times: 1 })
      await unlock.click()
      const heading = page.getByRole('heading', { name: 'Payments', exact: true })
      await heading.waitFor()
      assert.equal(await heading.evaluate(element => element === document.activeElement), true)
      await page.getByRole('alert').filter({ hasText: 'The isolated regtest node is unavailable.' }).waitFor()
      assert.equal(await page.getByText('No payments yet.', { exact: true }).count(), 0)
      const retry = page.getByRole('button', { name: 'Refresh payments', exact: true })
      await retry.focus()
      await page.keyboard.press('Enter')
      await page.getByRole('status').filter({ hasText: 'Payment history is up to date.' }).waitFor()
      assert.ok(await retry.evaluate(element => element === document.activeElement))
      return page
    }

    const reportedPayment = sellerReply.getByRole('link', { name: 'Find this transaction in Vase (new tab)', exact: true });
    async function openReportedPayment(id) {
      assert.equal(await reportedPayment.getAttribute('href'), wallet + '#payments=' + id);
      assert.equal(await neighbor.page.getByRole('link', { name: 'Find this transaction in Vase (new tab)' }).count(), 0);
      await reportedPayment.focus();
      const [page] = await Promise.all([host.page.waitForEvent('popup'), host.page.keyboard.press('Enter')]);
      await page.waitForURL(wallet + '#payments=' + id);
      await page.getByRole('heading', { name: 'Unlock your wallet' }).waitFor();
      assert.equal(await page.getByRole('heading', { name: 'Payments', exact: true }).count(), 0);
      await page.getByLabel('Wallet password', { exact: true }).fill(seller.password);
      await page.getByRole('button', { name: 'Unlock wallet', exact: true }).click();
      const heading = page.getByRole('heading', { name: 'Payments', exact: true });
      await heading.waitFor();
      assert.ok(await heading.evaluate(element => document.activeElement === element));
      return page;
    }

    async function shareTradeReference(id) {
      const entry = neighbor.page.getByLabel('Transaction ID from Vase', { exact: true })
      const share = neighbor.page.getByRole('button', { name: 'Share transaction ID with seller', exact: true })
      await entry.fill(id)
      const delivery = Promise.withResolvers()
      await neighbor.page.route('**/api/member/trade', async route => {
        await delivery.promise
        await route.continue()
      }, { times: 1 })
      const shared = neighbor.page.getByRole('status').filter({ hasText: 'Transaction ID shared with the seller.' })
      try {
        await share.focus()
        await neighbor.page.keyboard.press('Enter')
        await share.waitFor()
        await neighbor.page.waitForFunction(() =>
          document.activeElement?.getAttribute('aria-disabled') === 'true')
        assert.ok(await entry.evaluate(field => field.readOnly))
      } finally {
        delivery.resolve()
      }
      await shared.waitFor()
      assert.ok(await share.evaluate(button => document.activeElement === button))
      await checkReplies(host.page)
      const reported = sellerReply.getByLabel('Transaction ID reported by the buyer', { exact: true })
      assert.equal(await reported.inputValue(), id)
      const remove = neighbor.page.getByRole('button', { name: 'Remove shared transaction ID', exact: true })
      await remove.focus()
      await neighbor.page.keyboard.press('Enter')
      await neighbor.page.getByRole('status').filter({ hasText: 'Transaction ID removed from this reply.' }).waitFor()
      assert.ok(await entry.evaluate(field => document.activeElement === field))
      await checkReplies(host.page)
      assert.equal(await reported.count(), 0)
      assert.equal(await reportedPayment.count(), 0)
      await entry.fill(id)
      await share.click()
      await shared.waitFor()
      await checkReplies(host.page)
      await reported.focus()
      assert.ok(await reported.evaluate(field =>
        field.readOnly && document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === 64))
      await host.page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
      assert.equal(await host.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await sellerReply.screenshot({ path: path.join(process.env.LOTUS_TRADE_PAYMENT_EVIDENCE, 'seller-trade-reference.png') })
      await host.page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
      return reported.inputValue()
    }

    await proof.verifyPurchase({ buyerPage, seller, recipientAddress, amount: copiedAmount, openSellerPayments, shareTradeReference, openReportedPayment })
    console.log(engine.name() + ': funded Trade payment reported in a private reply and verified in Vase and Chronik')
  }

  const sellerListing = host.page.getByRole('article').filter({ hasText: 'Fix a bike brake' })
  const buyerListing = neighbor.page.getByRole('article').filter({ hasText: 'Fix a bike brake' })
  const closeListing = sellerListing.getByRole('button', { name: 'Close listing' })
  await closeListing.focus()
  host.page.once('dialog', dialog => dialog.accept())
  await host.page.keyboard.press('Enter')
  await sellerListing.getByText('Closed listing', { exact: true }).waitFor()
  await host.page.waitForFunction(() => document.activeElement?.tagName === 'H3' && document.activeElement.textContent === 'Fix a bike brake')
  await checkReplies(neighbor.page)
  await buyerListing.getByText('Closed listing', { exact: true }).waitFor()
  await buyerListing.getByText('Their reply: Yes, see you Saturday.').waitFor()
  assert.equal(await handoff.count(), 0)
  assert.equal(await buyerListing.getByRole('link', { name: 'Open Vase to pay (new tab)' }).count(), 0)
  assert.equal(await buyerListing.getByRole('button', { name: 'Reopen listing' }).count(), 0)
  const groups = await host.context.request.get(origin + '/api/member/trade').then(result => result.json())
  const circleId = groups.find(group => group.name === 'Saturday repair group').id
  async function pauseGroup(paused) {
    const response = await host.context.request.post(origin + '/api/member/trade', {
      headers: { origin }, data: { action: 'pause', circleId, paused },
    })
    assert.ok(response.ok())
  }
  const reopenListing = sellerListing.getByRole('button', { name: 'Reopen listing' })
  await pauseGroup(true)
  await reopenListing.focus()
  await host.page.keyboard.press('Enter')
  await sellerListing.getByRole('alert').filter({ hasText: 'This trade circle is paused.' }).waitFor()
  assert.ok(await reopenListing.evaluate(button => document.activeElement === button))
  await pauseGroup(false)
  await reopenListing.click()
  await host.page.getByText('Listing reopened. Share a payment address again if needed.').waitFor()
  await neighbor.page.reload()
  await buyerListing.getByText('Offering · 12.5 test XPI').waitFor()
  assert.equal(await handoff.count(), 0)
  await sellerListing.getByLabel('Share your Vase receiving address').fill(address)
  await sellerListing.getByRole('button', { name: 'Share address with buyer' }).click()
  await host.page.getByText('Receiving address shared with the buyer.').waitFor()
  await neighbor.page.reload()
  await handoff.waitFor()

  if (testReports) {
    const bike = neighbor.page.getByRole('article').filter({ hasText: 'Fix a bike brake' })
    await bike.getByText('Report listing', { exact: true }).click()
    await neighbor.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    assert.equal(await neighbor.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    const reason = bike.getByLabel('Why are you reporting this?')
    assert.equal(await reason.evaluate(select => select.selectedOptions[0]?.textContent), 'Choose a reason')
    await reason.selectOption('misleading')
    const send = bike.getByRole('button', { name: 'Send report', exact: true })
    await send.focus()
    await neighbor.page.keyboard.press('Enter')
    await neighbor.page.getByRole('status').filter({ hasText: 'Report sent to the group host' }).waitFor()
    await neighbor.page.waitForFunction(() => document.activeElement?.textContent === 'Saturday repair group')
    await neighbor.page.getByText('Your reports', { exact: true }).click()
    await neighbor.page.getByText(/Waiting for the host to review/).waitFor()
    await host.page.reload()
    const queue = host.page.getByRole('region', { name: 'Reports to review' })
    await queue.getByText(/Misleading offer or payment request/).waitFor()
    assert.equal(await queue.getByText(neighbor.email, { exact: false }).count(), 0)
    assert.equal(await queue.getByText('Could you bring a 5 mm key?', { exact: false }).count(), 0)
    await queue.getByRole('button', { name: 'Keep listing' }).click()
    await host.page.getByText('Report reviewed. The listing stays visible.').waitFor()
    await neighbor.page.reload()
    await neighbor.page.getByText('Your reports', { exact: true }).click()
    await neighbor.page.getByText(/The host kept the listing up/).waitFor()
    await neighbor.page.getByRole('heading', { name: 'Fix a bike brake' }).waitFor()

    await host.page.getByText('Post an offer or request', { exact: true }).click()
    await host.page.getByLabel('What is it?').fill('Borrow my second pump')
    await host.page.getByLabel('Details', { exact: true }).fill('A pump for narrow valves.')
    await host.page.getByRole('button', { name: 'Post listing' }).click()
    await host.page.getByRole('heading', { name: 'Borrow my second pump' }).waitFor()
    await neighbor.page.reload()
    const pump = neighbor.page.getByRole('article').filter({ hasText: 'Borrow my second pump' })
    await pump.getByText('Report listing', { exact: true }).click()
    await pump.getByLabel('Why are you reporting this?').selectOption('spam')
    await pump.getByRole('button', { name: 'Send report' }).click()
    const confirmed = neighbor.page.getByRole('status').filter({ hasText: 'Report sent to the group host' })
    await confirmed.waitFor()
    const reference = (await confirmed.innerText()).match(/Reference ([A-F0-9]{12})/)[1]
    await host.page.reload()
    await queue.getByText(/Borrow my second pump · Spam/).waitFor()
    const filter = host.page.getByRole('combobox', { name: 'Show listings' })
    await filter.selectOption('wanted')
    await host.page.getByRole('status').filter({ hasText: 'No listings match this filter.' }).waitFor()
    assert.equal(await host.page.getByRole('heading', { name: 'Borrow my second pump' }).count(), 0)
    await queue.getByRole('link', { name: 'View listing' }).press('Enter')
    await host.page.waitForFunction(() => document.activeElement?.textContent === 'Borrow my second pump')
    assert.equal(await filter.inputValue(), 'all')
    host.page.once('dialog', dialog => dialog.accept())
    await queue.getByRole('button', { name: 'Remove reported listing' }).click()
    await host.page.getByText('Reported listing removed.', { exact: true }).waitFor()
    await neighbor.page.reload()
    await neighbor.page.getByText('Your reports', { exact: true }).click()
    const outcome = neighbor.page.getByRole('listitem').filter({ hasText: 'Reference ' + reference })
    await outcome.getByText('The listing was removed', { exact: false }).waitFor()
    assert.equal(await neighbor.page.getByRole('heading', { name: 'Borrow my second pump' }).count(), 0)
    console.log(engine.name() + ': private reporting, keep and remove decisions, keyboard focus and matching receipt passed')


  }

  await neighbor.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  assert.equal(await neighbor.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

  await neighbor.page.getByText('Post an offer or request').click()
  await neighbor.page.getByLabel('Listing type').selectOption('wanted')
  await neighbor.page.getByLabel('What is it?').fill('Looking for garden helpers')
  await neighbor.page.getByLabel('Details', { exact: true }).fill('Two neighbors can share the work.')
  await neighbor.page.getByRole('button', { name: 'Post listing' }).click()
  await neighbor.page.getByRole('heading', { name: 'Looking for garden helpers' }).waitFor()
  await host.page.reload()
  const listing = host.page.getByRole('article').filter({ hasText: 'Looking for garden helpers' })
  const requests = host.page.getByRole('combobox', { name: 'Show listings' })
  await host.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await requests.selectOption('offer')
  await host.page.getByRole('heading', { name: 'Fix a bike brake' }).waitFor()
  assert.equal(await listing.count(), 0)
  await requests.selectOption('wanted')
  await listing.waitFor()
  await host.page.getByRole('status').filter({ hasText: '1 listing shown.' }).waitFor()
  assert.equal(await sellerListing.count(), 0)
  await requests.selectOption({ label: 'My conversations' })
  await sellerListing.waitFor()
  assert.equal(await listing.count(), 0)
  const observer = await createMember()
  await observer.page.goto(inviteUrl)
  await observer.page.getByRole('button', { name: 'Join a group' }).click()
  await observer.page.getByRole('heading', { name: 'Fix a bike brake' }).waitFor()
  assert.equal(await observer.page.getByText('Could you bring a 5 mm key?', { exact: false }).count(), 0)
  await observer.page.getByRole('combobox', { name: 'Show listings' }).selectOption({ label: 'My conversations' })
  await observer.page.getByRole('status').filter({ hasText: 'No conversations in this group yet.' }).waitFor()
  assert.equal(await observer.page.getByRole('heading', { name: 'Fix a bike brake' }).count(), 0)
  await observer.context.close()
  assert.ok(await host.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await requests.selectOption('all')
  await sellerListing.waitFor()
  host.page.once('dialog', (dialog) => dialog.accept())
  await listing.getByRole('button', { name: 'Remove listing' }).click()
  await host.page.getByText('Listing removed from this group.').waitFor()
  assert.equal(await neighbor.page.getByText('Manage group members', { exact: true }).count(), 0)
  const sender = await sellerListing.getByText(/^Member [A-F0-9]{12} wrote:/).innerText()
  const memberRef = /^Member ([A-F0-9]{12}) wrote:/.exec(sender)[1]
  const savedDraft = encodeTyped('rxpi', new Uint8Array(32).fill(42), 1)
  const sellerAddress = sellerListing.getByLabel('Share your Vase receiving address')
  await sellerAddress.fill(savedDraft)
  const staleTab = await host.context.newPage()
  await staleTab.goto(origin + '/review/trade/')
  await staleTab.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await staleTab.getByLabel('Share your Vase receiving address').fill(savedDraft)
  await host.page.getByText('Manage group members', { exact: true }).click()
  await host.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  const suspend = host.page.getByRole('button', { name: 'Suspend member ' + memberRef, exact: true })
  await suspend.focus()
  host.page.once('dialog', dialog => dialog.accept())
  await host.page.keyboard.press('Enter')
  await host.page.getByText('Member suspended.', { exact: true }).waitFor()
  const restore = host.page.getByRole('button', { name: 'Restore access for member ' + memberRef, exact: true })
  assert.ok(await restore.evaluate(element => document.activeElement === element))
  await sellerListing.getByText('This member’s access is suspended.').waitFor()
  assert.equal(await sellerListing.getByRole('button', { name: 'Reply privately' }).count(), 0)
  assert.equal(await sellerListing.getByRole('button', { name: 'Share address with buyer' }).count(), 0)
  assert.ok(await host.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await check.focus()
  await neighbor.page.keyboard.press('Enter')
  const denied = neighbor.page.getByRole('alert').filter({ hasText: 'You no longer have access to that trade group.' })
  await denied.waitFor()
  assert.ok(await denied.evaluate(element => document.activeElement === element))
  assert.equal(await buyerListing.count(), 0)
  assert.deepEqual(await neighbor.context.request.get(origin + '/api/member/trade').then(result => result.json()), [])
  await neighbor.page.getByLabel('Invitation code', { exact: true }).fill(invite)
  await neighbor.page.getByRole('button', { name: 'Join a group' }).click()
  await neighbor.page.getByRole('alert').filter({ hasText: 'The host suspended your access to this trade group.' }).waitFor()
  await host.page.route('**/api/member/trade', route => route.fulfill({
    status: 409, json: { error: 'This member already belongs to 10 active trade groups.' },
  }), { times: 1 })
  await restore.focus()
  await host.page.keyboard.press('Enter')
  const restoreError = host.page.getByRole('alert').filter({ hasText: 'This member already belongs to 10 active trade groups.' })
  await restoreError.waitFor()
  assert.ok(await restoreError.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return document.activeElement === element && bounds.top >= 0 && bounds.bottom <= innerHeight
  }))
  await restore.click()
  await host.page.getByText('Member access restored. Their old listings stay closed.').waitFor()
  await neighbor.page.reload()
  await buyerListing.getByText('Their reply: Yes, see you Saturday.').waitFor()
  assert.equal(await handoff.count(), 0)
  assert.equal(await sellerAddress.inputValue(), '')
  const staleSubmit = staleTab.getByRole('button', { name: 'Share address with buyer' })
  await staleSubmit.focus()
  await staleTab.keyboard.press('Enter')
  const staleError = staleTab.getByRole('alert').filter({ hasText: 'This payment conversation changed.' })
  await staleError.waitFor()
  assert.ok(await staleError.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return document.activeElement === element && bounds.top >= 0 && bounds.bottom <= innerHeight
  }))
  await staleTab.close()
  await sellerAddress.fill(address)
  await sellerListing.getByRole('button', { name: 'Share address with buyer' }).click()
  await host.page.getByText('Receiving address shared with the buyer.', { exact: true }).waitFor()
  await checkReplies(neighbor.page)
  await handoff.waitFor()
  console.log(engine.name() + ': host suspended and restored the account, rejoin was denied, and the private reply returned without its payment address')

  async function tradeAction(context, action) {
    const response = await context.request.post(origin + '/api/member/trade', { headers: { origin }, data: { circleId, ...action } })
    assert.equal(response.status(), 200)
    return (await response.json()).find(group => group.id === circleId)
  }
  for (const [title, price] of [
    ['Amount too long for Vase', '100000000000000.123456'],
    ['One atom above the limit', '4611686018427.387905'],
  ]) {
    const groupWithListing = await tradeAction(host.context, { action: 'post', kind: 'offer', title, details: 'An existing asking price.', price })
    const { id: listingId } = groupWithListing.listings.find(item => item.title === title)
    const buyerGroup = await tradeAction(neighbor.context, { action: 'respond', listingId, note: 'Can we agree on a price?' })
    const [{ id: responseId }] = buyerGroup.listings.find(item => item.id === listingId).responses
    await tradeAction(host.context, { action: 'receiving-address', listingId, responseId, address })
    await checkReplies(neighbor.page)
    const oversized = neighbor.page.getByRole('article').filter({ has: neighbor.page.getByRole('heading', { name: title, exact: true }) })
    await oversized.getByText(/This price exceeds Vase’s test payment limit/).waitFor()
    assert.equal(await oversized.getByRole('button', { name: 'Copy amount' }).count(), 0)
    assert.equal(await oversized.getByRole('link', { name: 'Open Vase to pay (new tab)' }).count(), 0)
    await checkReplies(host.page)
    const sellerOversized = host.page.getByRole('article').filter({ has: host.page.getByRole('heading', { name: title, exact: true }) })
    assert.equal(await sellerOversized.getByRole('button', { name: 'Share address with buyer' }).count(), 0)
    await sellerOversized.getByRole('button', { name: 'Remove shared address', exact: true }).click()
    await host.page.getByText('Receiving address removed from this reply.', { exact: true }).waitFor()
    const buyerAfter = await neighbor.context.request.get(origin + '/api/member/trade').then(response => response.json())
    const priorReply = buyerAfter.find(group => group.id === circleId).listings.find(item => item.id === listingId).responses[0]
    assert.equal(Object.hasOwn(priorReply, 'receivingAddress'), false)
  }

  await host.page.getByText('Manage invitations and listings').click()
  await host.page.getByRole('button', { name: 'Pause trading' }).click()
  await host.page.getByText('The host has paused new listings and replies.').waitFor()
  await neighbor.page.reload()
  await neighbor.page.getByText('The host has paused new listings and replies.').waitFor()
  assert.equal(await neighbor.page.getByText('Post an offer or request').count(), 0)
  assert.equal(await neighbor.page.getByRole('heading', { name: 'Looking for garden helpers' }).count(), 0)
  assert.equal(await neighbor.page.getByRole('region', { name: 'Vase payment details' }).count(), 0)
  await host.page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'))
  const logout = await host.context.request.post(origin + '/api/auth/sign-out', {
    headers: { origin }, data: {},
  })
  assert.ok(logout.ok())
  await closeListing.focus()
  host.page.once('dialog', dialog => dialog.accept())
  await host.page.keyboard.press('Enter')
  const sessionError = host.page.getByRole('alert').filter({ hasText: 'Sign in with a verified email' })
  await sessionError.waitFor()
  assert.ok(await sessionError.evaluate(element => document.activeElement === element))
  assert.ok(await sessionError.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return bounds.top >= 0 && bounds.bottom <= innerHeight
  }), 'The focused session alert fits in the active viewport')
  await host.page.getByRole('link', { name: 'Open your member account to join or post' }).waitFor()
  const neighborLogout = await neighbor.context.request.post(origin + '/api/auth/sign-out', {
    headers: { origin }, data: {},
  })
  assert.ok(neighborLogout.ok())
  await neighbor.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await check.click()
  const refreshSessionError = neighbor.page.getByRole('alert').filter({ hasText: 'Sign in with a verified email' })
  await refreshSessionError.waitFor()
  assert.ok(await refreshSessionError.evaluate(element => document.activeElement === element))
  assert.ok(await refreshSessionError.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return bounds.top >= 0 && bounds.bottom <= innerHeight
  }))
  assert.equal(await buyerListing.count(), 0)
  assert.deepEqual(problems, [])
  console.log(engine.name() + ': invited trade, private payment, close/reopen, pause, sign-out recovery, and 320 px at 200% type passed')
} finally {
  await browser.close()
}
