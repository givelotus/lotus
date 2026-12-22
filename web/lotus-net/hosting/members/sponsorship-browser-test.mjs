import assert from 'node:assert/strict'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
const failures = []
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, timezoneId: 'America/Los_Angeles' })
    let reject = true
    let memberLoad
    let refreshLoad
    let refreshCalls = 0
    let paidAfterCheckout = false
    let signedIn = true
    let failRefresh = false
    const member = {
      email: 'member@example.test', subscribed: false,
      sponsorship: { amountCents: 500, status: 'active', hasCustomer: true, ending: false, canSubscribe: false, showTitle: false, title: null },
    }
    await page.route(origin + '/api/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname === '/api/member') {
        if (route.request().method() === 'PUT') member.subscribed = route.request().postDataJSON().subscribed
        await memberLoad?.promise
        return route.fulfill(signedIn ? { json: member } : { status: 401, json: {} })
      }
      if (pathname === '/api/auth/sign-in/email') {
        signedIn = true
        return route.fulfill({ json: {} })
      }
      if (pathname === '/api/member/sponsorship/refresh') {
        assert.equal(route.request().method(), 'POST')
        refreshCalls++
        await refreshLoad?.promise
        if (failRefresh) return route.fulfill({ status: 503, json: { error: 'Stripe status check failed. Try again.' } })
        if (paidAfterCheckout) {
          member.sponsorship = { ...member.sponsorship, status: 'active', canSubscribe: false }
        }
        return route.fulfill({ json: member.sponsorship })
      }
      if (pathname === '/api/member/sponsorship/title') {
        if (reject) return route.fulfill({ status: 409, json: { error: 'Refresh your sponsorship status and try again.' } })
        const { show } = route.request().postDataJSON()
        member.sponsorship = { ...member.sponsorship, showTitle: show, title: show ? 'Sponsor' : null }
        return route.fulfill({ json: member.sponsorship })
      }
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto(origin + '/review/account/')
    const check = page.getByRole('checkbox', { name: 'Show Sponsor on my card' })
    const card = page.getByRole('region', { name: 'Lotusia member' })
    await check.focus()
    await page.keyboard.press('Space')
    await page.getByRole('alert').filter({ hasText: 'Refresh your sponsorship status' }).waitFor()
    assert.equal(await check.isChecked(), false, 'The failed opt-in must restore the last saved unchecked state')
    assert.ok(await check.evaluate((element) => element === document.activeElement), 'A failed keyboard save keeps focus on the choice')
    reject = false
    await check.check()
    await card.getByText('Sponsor', { exact: true }).waitFor()
    await page.getByRole('status').filter({ hasText: 'Sponsor added' }).waitFor()
    await page.reload()
    await check.waitFor()
    assert.equal(await check.isChecked(), true)
    reject = true
    await check.click()
    await page.getByRole('alert').filter({ hasText: 'Refresh your sponsorship status' }).waitFor()
    assert.equal(await check.isChecked(), true, 'The failed opt-out must restore the last saved checked state')
    await card.getByText('Sponsor', { exact: true }).waitFor()
    const panel = page.getByRole('region', { name: 'Help fund Lotus development' })
    for (const [status, ending, label] of [
      ['none', false, 'No sponsorship has started.'],
      ['active', false, 'Your test sponsorship is active.'],
      ['active', true, 'Your test sponsorship is still active. It is scheduled to end. See Stripe for the date.'],
      ['canceled', true, 'Your test sponsorship has ended.'],
      ['past_due', false, 'Open Stripe to check your sponsorship payment.'],
    ]) {
      Object.assign(member.sponsorship, { status, ending, canSubscribe: status === 'none' || status === 'canceled', title: null })
      await page.reload()
      await panel.getByText(label, { exact: true }).waitFor()
    }
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    Object.assign(member.sponsorship, { status: 'active', ending: true, endsAt: '2026-12-28T16:00:00.000Z' })
    await page.reload()
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    const storedDate = panel.getByText(/Last known end date · December 28, 2026.*8:00 AM PST/)
    await storedDate.waitFor()
    await panel.getByText('You can cancel in Stripe and keep your Lotusia membership.').waitFor()
    member.sponsorship.endsAt = null
    await panel.scrollIntoViewIfNeeded()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    const heading = panel.getByRole('heading', { name: 'Help fund Lotus development' })
    async function openReturn(kind) {
      memberLoad = Promise.withResolvers()
      try {
        await page.goto(origin + '/review/account/?sponsorship=' + kind, { waitUntil: 'domcontentloaded' })
        await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
      } finally {
        memberLoad.resolve()
        memberLoad = undefined
      }
    }
    function focusedInViewport() {
      return heading.evaluate(element => {
        const bounds = element.getBoundingClientRect()
        return element === document.activeElement && bounds.top >= 0 && bounds.bottom <= innerHeight
      })
    }
    member.sponsorship = { ...member.sponsorship, status: 'none', ending: false, canSubscribe: true, showTitle: false }
    paidAfterCheckout = true
    refreshLoad = Promise.withResolvers()
    try {
      await openReturn('returned')
      const pending = panel.getByText('Checking your sponsorship with Stripe…', { exact: true })
      await pending.waitFor()
      assert.ok(await pending.evaluate(element => {
        const bounds = element.getBoundingClientRect()
        return bounds.top >= 0 && bounds.bottom <= innerHeight
      }))
      assert.equal(await check.count(), 0)
    } finally {
      refreshLoad.resolve()
      refreshLoad = undefined
    }
    await panel.getByText('Your test sponsorship is active.', { exact: true }).waitFor({ timeout: 5000 })
    assert.ok(await focusedInViewport())
    assert.equal(refreshCalls, 1)
    assert.equal(new URL(page.url()).searchParams.has('sponsorship'), false)
    await page.reload()
    await panel.getByText('Your test sponsorship is active.').waitFor()
    assert.equal(refreshCalls, 1, 'Reload cannot repeat the automatic check')
    paidAfterCheckout = false
    member.sponsorship = { ...member.sponsorship, status: 'none', canSubscribe: true }
    await openReturn('returned')
    const unresolved = panel.getByText('Waiting for Stripe confirmation.', { exact: true })
    await unresolved.waitFor()
    assert.ok(await unresolved.evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return bounds.top >= 0 && bounds.bottom <= innerHeight
    }))
    assert.equal(await check.count(), 0)
    assert.equal(refreshCalls, 2)
    failRefresh = true
    await openReturn('returned')
    const failure = panel.getByRole('alert').filter({ hasText: 'Stripe status check failed.' })
    await failure.waitFor()
    assert.ok(await failure.evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return element === document.activeElement && bounds.top >= 0 && bounds.bottom <= innerHeight
    }))
    assert.equal(refreshCalls, 3)
    failRefresh = false

    member.sponsorship = { ...member.sponsorship, status: 'active', ending: true, endsAt: '2026-12-28T16:00:00.000Z' }
    signedIn = false
    await openReturn('portal')
    await page.getByText('Sign in to check your sponsorship.', { exact: true }).waitFor({ timeout: 5000 })
    assert.equal(refreshCalls, 3)
    await page.getByLabel('Email address', { exact: true }).fill('member@example.test')
    await page.getByLabel('Password', { exact: true }).fill('fixture-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    const endingDate = panel.getByText(/Scheduled to end on December 28, 2026.*8:00 AM PST/)
    await panel.getByRole('status').filter({ hasText: 'Sponsorship status refreshed.' }).waitFor()
    await endingDate.waitFor()
    const dateBounds = await endingDate.evaluate(element => {
      const { top, bottom } = element.getBoundingClientRect()
      return { top, bottom, viewport: innerHeight }
    })
    assert.ok(dateBounds.top >= 0 && dateBounds.bottom <= dateBounds.viewport,
      'The scheduled end is visible when returning to Sponsorship: ' + JSON.stringify(dateBounds))
    assert.ok(await focusedInViewport())
    assert.equal(refreshCalls, 4)

    failRefresh = true
    await openReturn('portal')
    await failure.waitFor()
    assert.equal(await endingDate.count(), 0, 'A failed Stripe return check must not display an old date as current')
    assert.equal(await storedDate.count(), 0)
    assert.equal(refreshCalls, 5)
    await page.getByRole('checkbox', { name: 'Send me Lotus Updates' }).check()
    await page.getByRole('button', { name: 'Save email preference' }).click()
    await page.getByText('You opted in to Lotus Updates.').waitFor()
    assert.equal(await endingDate.count(), 0)
    assert.equal(await storedDate.count(), 0)
    await page.reload()
    await storedDate.waitFor()
    assert.equal(await endingDate.count(), 0)
    assert.equal(refreshCalls, 5)
    failRefresh = false
    member.sponsorship = { ...member.sponsorship, ending: false, endsAt: null }
    const retry = panel.getByRole('button', { name: 'Refresh sponsorship status' })
    refreshLoad = Promise.withResolvers()
    try {
      await retry.focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-disabled') === 'true')
      await page.keyboard.press('Enter')
    } finally {
      refreshLoad.resolve()
      refreshLoad = undefined
    }
    await panel.getByText('Your test sponsorship is active.', { exact: true }).waitFor()
    assert.ok(await retry.evaluate(element => element === document.activeElement))
    assert.equal(await endingDate.count(), 0)
    assert.equal(refreshCalls, 6)

    member.sponsorship = { ...member.sponsorship, status: 'none', hasCustomer: false, ending: false, endsAt: null, canSubscribe: true }
    await openReturn('returned')
    await panel.getByText('Your account has no Stripe sponsorship to check.').waitFor()
    assert.equal(refreshCalls, 6, 'A return URL alone cannot cause a provider check for a new account')
    assert.equal(await check.count(), 0)
    await openReturn('cancelled')
    await panel.getByText('You closed Stripe Checkout.', { exact: false }).waitFor()
    assert.equal(refreshCalls, 6)
    console.log(engine.name() + ': Stripe return focus, one provider refresh, signed-out portal continuation and no URL-based grants passed')
    console.log(engine.name() + ': keyboard opt-in, successful save and reload, rejected opt-in and opt-out, sponsor-card consistency' + ', cancellation and enlarged text passed')
  } catch (err) {
    failures.push(err)
    console.error(engine.name() + ': ' + err.message)
  } finally {
    await browser.close()
  }
}
assert.equal(failures.length, 0)
