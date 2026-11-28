import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
assert.ok(process.env.LOTUS_MEMBER_STATE, 'Set LOTUS_MEMBER_STATE to the running pilot state directory')
const outbox = path.join(process.env.LOTUS_MEMBER_STATE, 'outbox')
const newsletterCase = process.env.LOTUS_EXPECT_NEWSLETTER_DELIVERY

const engines = { chromium, webkit }
const selectedEngine = process.env.LOTUS_SITE_BROWSER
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
    await page.getByRole('button', { name: 'Request a new verification link' }).click()
    await page.getByRole('status').filter({ hasText: 'a new link will appear' }).waitFor()
    const pending = await Promise.all((await readdir(outbox)).map(async (name) =>
      JSON.parse(await readFile(path.join(outbox, name), 'utf8'))))
    const verifications = pending.filter((entry) => entry.to === email)
    assert.ok(verifications.length >= 2, 'Signup and resend each stored a verification message')
    const [verification] = verifications
    await page.goto(verification.url)
    await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    await page.getByRole('textbox', { name: 'Email address' }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText(email, { exact: true }).waitFor()
    await page.getByRole('heading', { name: 'Lotusia member' }).waitFor()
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
      await page.unroute(origin + '/api/member', holdSave)
    }
    await page.getByRole('status').filter({ hasText: 'You opted in' }).waitFor()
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
    await page.goBack()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByRole('status').filter({ hasText: 'You signed out' }).waitFor()
    assert.equal((await context.request.get(origin + '/api/member')).status(), 401)
    assert.deepEqual(errors, [], 'No browser runtime errors')
    console.log(engine.name() + ': signup, verification, sign-in, privacy, opt-in, opt-out, wallet link/unlink, sign-out and narrow layout passed')
  } finally {
    await browser.close()
  }
}
