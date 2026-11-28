import assert from 'node:assert/strict'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
const failures = []
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } })
    let reject = true
    const member = {
      email: 'member@example.test', subscribed: false,
      sponsorship: { amountCents: 500, status: 'active', hasCustomer: true, ending: false, canSubscribe: false, showTitle: false, title: null },
    }
    await page.route(origin + '/api/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname === '/api/member') return route.fulfill({ json: member })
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
    await panel.scrollIntoViewIfNeeded()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    console.log(engine.name() + ': keyboard opt-in, successful save and reload, rejected opt-in and opt-out, sponsor-card consistency' + ', cancellation and enlarged text passed')
  } catch (err) {
    failures.push(err)
    console.error(engine.name() + ': ' + err.message)
  } finally {
    await browser.close()
  }
}
assert.equal(failures.length, 0)
