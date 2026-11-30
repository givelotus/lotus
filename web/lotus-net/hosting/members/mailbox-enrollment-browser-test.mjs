import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'

const origin = process.env.LOTUS_MEMBER_ORIGIN
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const enabled = process.env.LOTUS_CITIZENS_MAILBOX_ENROLLMENT === '1'
const account = origin + '/citizens/'
const start = '/api/auth/start-enrollment'
const complete = '/api/auth/complete-enrollment'
const generic = 'If you can create an account with this address, check your inbox for a link.'

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
    const email = randomUUID() + '@example.test'
    const password = randomUUID()
    const token = randomBytes(32).toString('base64url')
    const stale = randomBytes(32).toString('base64url')
    const attempts = []
    await context.route(url => url.origin === origin && url.pathname.startsWith('/api/'), route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      const method = request.method()
      if (pathname === '/api/member') return route.fulfill({ status: 401, json: {} })
      attempts.push({ pathname, method, body: request.postDataJSON() })
      if (pathname === start) return route.fulfill({ json: { status: true } })
      if (pathname === complete) {
        if (request.postDataJSON().token === token) return route.fulfill({ json: { status: true } })
        return route.fulfill({ status: 400, json: { code: 'INVALID_ENROLLMENT_TOKEN' } })
      }
      return route.fulfill({ status: 404, json: {} })
    })
    const page = await context.newPage()
    if (process.env.LOTUS_HOSTED_REVIEW === '1') {
      await page.goto(origin + '/community/')
      await page.getByRole('link', { name: 'Open your member account' }).waitFor()
      assert.equal(await page.getByText(/Lotus accounts aren’t open yet/).count(), 0)
      await page.goto(origin + '/')
      const join = page.getByRole('navigation').getByRole('link', { name: 'Join', exact: true })
      assert.equal(await join.getAttribute('href'), '/citizens/')
      await join.press('Enter')
      await page.waitForURL(account)
    } else {
      await page.goto(account)
    }
    await page.getByRole('heading', { name: 'Create an account' }).waitFor()
    if (!enabled) {
      await page.getByLabel('Password', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Create account', exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Email me a link' }).count(), 0)
      assert.deepEqual(attempts, [])
      console.log(engine.name() + ': legacy enrollment form remains the default')
      continue
    }
    assert.equal(await page.getByLabel('Password', { exact: true }).count(), 0)
    await page.getByLabel('Email address').fill(email)
    await page.getByRole('button', { name: 'Email me a link' }).press('Enter')
    await page.getByRole('status').filter({ hasText: generic }).waitFor()
    assert.deepEqual(attempts, [{ pathname: start, method: 'POST', body: { email } }])

    const freshTab = await context.newPage()
    await freshTab.goto(account + '#enroll=' + token)
    const heading = freshTab.getByRole('heading', { name: 'Choose your password' })
    await heading.waitFor()
    assert.equal(new URL(freshTab.url()).hash, '')
    assert.equal(attempts.length, 1, 'Opening an email link must submit no mutation')
    assert.deepEqual(await context.cookies(), [])
    await freshTab.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    assert.ok(await freshTab.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await freshTab.getByLabel('New password', { exact: true }).fill(password)
    await freshTab.getByLabel('Confirm new password', { exact: true }).fill(randomUUID())
    await freshTab.getByRole('button', { name: 'Create account', exact: true }).press('Enter')
    await freshTab.getByRole('alert').filter({ hasText: 'The passwords must match.' }).waitFor()
    assert.equal(attempts.length, 1)
    await freshTab.getByLabel('Confirm new password', { exact: true }).fill(password)
    await freshTab.getByRole('button', { name: 'Create account', exact: true }).press('Enter')
    await freshTab.getByRole('status').filter({ hasText: 'Account created.' }).waitFor()
    assert.deepEqual(attempts[1], { pathname: complete, method: 'POST', body: { token, password } })
    await freshTab.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
    assert.equal(await freshTab.getByLabel('Password', { exact: true }).inputValue(), '')
    assert.equal(new URL(freshTab.url()).hash, '')

    // Pasting a fresh hash into an already hydrated page also opens the form.
    await freshTab.evaluate(value => { location.hash = 'enroll=' + value }, stale)
    await heading.waitFor()
    assert.equal(new URL(freshTab.url()).hash, '')
    await freshTab.getByLabel('New password', { exact: true }).fill(password)
    await freshTab.getByLabel('Confirm new password', { exact: true }).fill(password)
    await freshTab.getByRole('button', { name: 'Create account', exact: true }).press('Enter')
    await freshTab.getByRole('alert').filter({ hasText: 'Request a new link.' }).waitFor()
    await freshTab.getByRole('button', { name: 'Email me a link' }).waitFor()
    await freshTab.reload()
    await freshTab.getByRole('heading', { name: 'Create an account' }).waitFor()
    assert.equal(attempts.length, 3)
    console.log(engine.name() + ': email-only signup, explicit password, fragment removal, 200% text, and expired link recovery passed')
  } finally {
    await browser.close()
  }
}
