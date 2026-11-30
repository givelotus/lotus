import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, webkit } from '../../../../../wallets/vase-web/node_modules/playwright/index.mjs'

const configuredOrigin = process.env.LOTUS_CITIZENS_ORIGIN
const outbox = process.env.LOTUS_CITIZENS_OUTBOX
assert.match(configuredOrigin, /^http:\/\/127\.0\.0\.1:\d+$/)
const origin = new URL(configuredOrigin).origin
assert.ok(outbox)
const engines = { chromium, webkit }
const engineName = process.env.LOTUS_SITE_BROWSER ?? 'chromium'
assert.ok(Object.hasOwn(engines, engineName), 'Choose chromium or webkit.')
const engine = engines[engineName]

const auth = '/api/auth/'
const account = '/review/account/'
const destination = '#newsletter-heading'
const callbackURL = account + '?verified=1' + destination
const email = randomUUID() + '@example.test'
const unknownEmail = randomUUID() + '@example.test'
const password = randomUUID()

async function links(to) {
  const matches = []
  for (const name of await readdir(outbox)) {
    if (!name.endsWith('.json')) continue
    const path = join(outbox, name)
    const delivery = JSON.parse(await readFile(path, 'utf8'))
    if (delivery.to === to && delivery.kind === 'verification') {
      assert.equal((await stat(path)).mode & 0o777, 0o600)
      matches.push(new URL(delivery.url))
    }
  }
  return matches
}

const browser = await engine.launch()
try {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
  const page = await context.newPage()
  const postAuth = (route, data) => context.request.post(origin + auth + route, { headers: { origin }, data })
  const waitForAuth = route => page.waitForResponse(res => new URL(res.url()).pathname === auth + route)

  async function memberStatus(browserContext, expected) {
    const response = await browserContext.request.get(origin + '/api/member')
    assert.equal(response.status(), expected)
    return response
  }

  await page.goto(origin + '/citizens/')
  await memberStatus(context, 401)
  await page.getByLabel('Email address').fill(email.toUpperCase())
  await page.getByLabel('Password', { exact: true }).fill(password)
  const signup = waitForAuth('sign-up/email')
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Follow the verification link' }).waitFor()
  const created = await signup
  assert.equal(created.status(), 200)
  const newAccount = await created.json()
  assert.equal(newAccount.token, null)
  assert.equal(newAccount.user.email, email)
  assert.equal(newAccount.user.emailVerified, false)
  assert.deepEqual(await context.cookies(), [])

  const duplicate = await postAuth('sign-up/email', { name: 'Lotus member', email, password: randomUUID(), callbackURL })
  assert.equal(duplicate.status(), 200)
  assert.deepEqual(Object.keys(await duplicate.json()).sort(), Object.keys(newAccount).sort())
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'Verify your email before signing in.' }).waitFor()
  await memberStatus(context, 401)

  const initial = await links(email)
  assert.equal(initial.length, 1)

  await page.goto(origin + account + '?signin=1' + destination)
  await page.getByRole('button', { name: 'Request a new verification link' }).click()
  await page.getByLabel('Email address').fill(email)
  const resend = waitForAuth('send-verification-email')
  await page.getByRole('button', { name: 'Send verification link' }).click()
  await page.getByRole('status').filter({ hasText: 'check for a new link' }).waitFor()
  const resent = await resend
  assert.equal(resent.status(), 200)
  const generic = await resent.json()
  assert.deepEqual(generic, { status: true })
  const unknown = await postAuth('send-verification-email', { email: unknownEmail, callbackURL })
  assert.equal(unknown.status(), 200)
  assert.deepEqual(await unknown.json(), generic)
  assert.deepEqual(await links(unknownEmail), [])

  const both = await links(email)
  assert.equal(both.length, 2)
  const verification = both.find(link => link.href !== initial[0].href)
  assert.equal(verification?.origin, origin)
  assert.equal(verification.pathname, auth + 'verify-email')
  assert.equal(verification.searchParams.get('callbackURL'), callbackURL)
  const invalid = new URL(verification)
  invalid.searchParams.set('token', 'invalid')
  await page.goto(invalid.href)
  await page.getByRole('alert').filter({ hasText: 'Enter your email to request a new one.' }).waitFor()
  assert.equal(new URL(page.url()).hash, destination)

  for (const link of [verification, verification, initial[0]]) {
    await page.goto(link.href)
    await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
    assert.equal(new URL(page.url()).origin, origin)
    assert.equal(new URL(page.url()).hash, link === verification ? destination : '')
  }
  assert.deepEqual(await context.cookies(), [])
  const complete = await postAuth('send-verification-email', { email, callbackURL })
  assert.equal(complete.status(), 200)
  assert.deepEqual(await complete.json(), generic)
  assert.equal((await links(email)).length, 2)

  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByText(email, { exact: true }).waitFor()
  assert.equal((await (await memberStatus(context, 200)).json()).email, email)
  const cookie = (await context.cookies()).find(({ name }) => name === 'lotus.citizens_session')
  assert.ok(cookie?.httpOnly)
  await page.reload()
  await page.getByText(email, { exact: true }).waitFor()

  const previousCookie = await browser.newContext({ storageState: await context.storageState() })
  await memberStatus(previousCookie, 200)
  const otherSession = await browser.newContext()
  assert.equal((await otherSession.request.post(origin + auth + 'sign-in/email', {
    headers: { origin }, data: { email, password },
  })).status(), 200)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'You signed out.' }).waitFor()
  await memberStatus(context, 401)
  await memberStatus(previousCookie, 401)
  await memberStatus(otherSession, 200)

  console.log(engine.name() + ': Nuxt signup, verification, pending sign-in rejection, session restoration, and sign-out passed')
} finally {
  await browser.close()
}
