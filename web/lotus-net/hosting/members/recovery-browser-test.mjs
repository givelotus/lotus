import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'

const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
assert.equal(new URL(origin).hostname, '127.0.0.1')
assert.ok(process.env.LOTUS_MEMBER_STATE, 'Set LOTUS_MEMBER_STATE to the disposable member service directory.')
const outbox = path.join(process.env.LOTUS_MEMBER_STATE, 'outbox')
const responseText = 'If this email belongs to a verified account, check for a reset link.'

async function findLink(email, kind, previous) {
  for (const name of await readdir(outbox)) {
    const file = path.join(outbox, name)
    const contents = await readFile(file, 'utf8')
    if (!contents) continue
    const entry = JSON.parse(contents)
    if (entry.to === email && entry.kind === kind && entry.url !== previous) {
      assert.equal((await stat(file)).mode & 0o777, 0o600)
      assert.equal(new URL(entry.url).origin, origin)
      return entry.url
    }
  }
}

async function waitForLink(email, kind, previous) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const url = await findLink(email, kind, previous)
    if (url) return url
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('No matching private outbox message.')
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const email = `member-${randomUUID()}@example.test`
    const unknown = `member-${randomUUID()}@example.test`
    const oldPassword = randomUUID()
    const newPassword = randomUUID()
    const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
    const activeSession = await browser.newContext()
    const page = await context.newPage()
    const badOrigin = await context.request.post(origin + '/api/auth/request-password-reset', {
      headers: { origin: 'http://localhost:7777' }, data: { email },
    })
    assert.equal(badOrigin.status(), 403)

    await page.goto(origin + '/review/account/')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(oldPassword)
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await page.getByRole('status').filter({ hasText: 'Follow the verification link' }).waitFor()
    await page.goto(await waitForLink(email, 'verification'))
    await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()

    const login = await activeSession.request.post(origin + '/api/auth/sign-in/email', {
      headers: { origin }, data: { email, password: oldPassword },
    })
    assert.equal(login.status(), 200)
    assert.equal((await activeSession.request.get(origin + '/api/member')).status(), 200)

    const recovery = page.getByRole('button', { name: 'Forgot your password?' })
    await recovery.focus()
    await page.keyboard.press('Enter')
    const resetHeading = page.getByRole('heading', { name: 'Reset your password' })
    await resetHeading.waitFor()
    assert.ok(await resetHeading.evaluate(element => document.activeElement === element))
    await page.keyboard.press('Tab')
    assert.ok(await page.getByLabel('Email address').evaluate(element => document.activeElement === element))
    await page.getByRole('button', { name: 'Back to sign in' }).click()
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
    await recovery.click()
    const requestButton = page.getByRole('button', { name: 'Request a reset link' })
    async function requestReset(address) {
      await page.getByLabel('Email address').fill(address)
      const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/auth/request-password-reset')
      await requestButton.click()
      const received = await response
      assert.equal(received.status(), 200)
      await page.getByRole('status').filter({ hasText: responseText }).waitFor()
      return received.json()
    }
    assert.deepEqual(await requestReset(unknown), await requestReset(email))
    const previousLink = await waitForLink(email, 'password-reset')
    await requestReset(email)
    const resetLink = await waitForLink(email, 'password-reset', previousLink)
    assert.equal(await findLink(unknown, 'password-reset'), undefined)
    assert.equal(new URL(resetLink).search, '')
    assert.match(new URL(resetLink).hash, /^#reset=/)

    const previousToken = new URLSearchParams(new URL(previousLink).hash.slice(1)).get('reset')
    const staleReset = await context.request.post(origin + '/api/auth/reset-password', {
      headers: { origin }, data: { token: previousToken, newPassword: oldPassword },
    })
    assert.equal(staleReset.status(), 400)
    assert.equal((await staleReset.json()).code, 'INVALID_TOKEN')
    assert.equal((await activeSession.request.get(origin + '/api/member')).status(), 200)

    await page.goto(resetLink)
    const change = page.getByRole('button', { name: 'Save new password' })
    await change.waitFor()
    assert.equal(new URL(page.url()).hash, '')
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.getByLabel('New password', { exact: true }).fill(newPassword)
    await page.getByLabel('Confirm new password').fill(oldPassword)
    await change.click()
    await page.getByRole('alert').filter({ hasText: 'The passwords must match.' }).waitFor()
    await page.getByLabel('Confirm new password').fill(newPassword)
    await change.click()
    await page.getByRole('status').filter({ hasText: 'Password updated.' }).waitFor()
    assert.equal((await activeSession.request.get(origin + '/api/member')).status(), 401)

    await page.goto(resetLink)
    await page.waitForURL(url => url.pathname === new URL(resetLink).pathname && !url.hash)
    await page.getByLabel('New password', { exact: true }).fill(oldPassword)
    await page.getByLabel('Confirm new password').fill(oldPassword)
    await change.click()
    await page.getByRole('status').filter({ hasText: 'This reset link can’t be used.' }).waitFor()
    await page.getByRole('link', { name: 'Go to sign in' }).click()
    const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(oldPassword)
    await signIn.click()
    await page.getByRole('alert').filter({ hasText: 'Sign-in failed.' }).waitFor()
    await page.getByLabel('Password', { exact: true }).fill(newPassword)
    await signIn.click()
    await page.getByRole('heading', { name: 'Lotusia member' }).waitFor()
    const newsletter = page.getByRole('form', { name: 'Lotus Updates' })
    const preference = newsletter.getByRole('checkbox', { name: 'Send me Lotus Updates' })
    const save = newsletter.getByRole('button', { name: 'Save email preference' })
    await newsletter.getByRole('status').filter({ hasText: 'Email updates are off.' }).waitFor()
    assert.equal(await preference.isChecked(), false)
    await preference.check()
    await save.click()
    await newsletter.getByRole('status').filter({ hasText: 'Mailing list confirmation is unavailable.' }).waitFor()
    await page.reload()
    await newsletter.getByRole('status').filter({ hasText: 'Mailing list confirmation is unavailable.' }).waitFor()
    assert.equal(await preference.isChecked(), true)
    await preference.uncheck()
    await save.click()
    await newsletter.getByRole('status').filter({ hasText: 'Email updates are off.' }).waitFor()
    await page.reload()
    await newsletter.getByRole('status').filter({ hasText: 'Email updates are off.' }).waitFor()
    assert.equal(await preference.isChecked(), false)
    console.log(engine.name() + ': private recovery, keyboard focus, generic response, session and reset-link revocation, 200% text, and local newsletter opt-in/out passed')
  } finally {
    await browser.close()
  }
}
