import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { findLink, origin, waitForLink } from './browser-account-outbox.mjs'

const accountPath = '/review/account/'
const callbackURL = accountPath + '?verified=1'
const destination = '#newsletter-heading'
const authPath = '/api/auth/'
const duplicateName = 'Signup retry fixture'

function comparableSignup({ user, ...response }) {
  if (!user) return { ...response, user }
  const { id, name, createdAt, updatedAt, ...identity } = user
  return {
    ...response,
    user: {
      ...identity,
      id: typeof id,
      name: typeof name,
      createdAt: typeof createdAt,
      updatedAt: typeof updatedAt,
    },
  }
}

function assertGenericSignup(fresh, duplicate) {
  assert.deepEqual(comparableSignup(duplicate), comparableSignup(fresh))
  if (duplicate.user?.id !== undefined) assert.notEqual(duplicate.user.id, fresh.user.id)
  if (duplicate.user?.name !== undefined) assert.equal(duplicate.user.name, duplicateName)
  if (duplicate.user?.emailVerified !== undefined) assert.equal(duplicate.user.emailVerified, false)
}

function postAuth(context, route, data) {
  return context.request.post(origin + authPath + route, { headers: { origin }, data })
}

async function assertMemberStatus(context, expected) {
  const response = await context.request.get(origin + '/api/member')
  assert.equal(response.status(), expected)
  return response
}

const engines = { chromium, webkit }
const selectedEngine = process.env.LOTUS_SITE_BROWSER ?? 'chromium'
assert.ok(Object.hasOwn(engines, selectedEngine), 'Choose chromium or webkit.')
const engine = engines[selectedEngine]
const browser = await engine.launch()
try {
  const email = `member-${randomUUID()}@example.test`
  const unknownEmail = `member-${randomUUID()}@example.test`
  const password = randomUUID()
  const duplicatePassword = randomUUID()
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } })
  const page = await context.newPage()

  await page.goto(origin + '/citizens/')
  await assertMemberStatus(context, 401)
  await page.getByLabel('Email address').fill(email.toUpperCase())
  await page.getByLabel('Password', { exact: true }).fill(password)
  const signup = page.waitForResponse(res => new URL(res.url()).pathname === authPath + 'sign-up/email')
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Follow the verification link' }).waitFor()
  const fresh = await signup
  assert.equal(fresh.status(), 200)
  const freshBody = await fresh.json()
  const firstLink = await waitForLink(email, 'verification')
  await assertMemberStatus(context, 401)

  async function checkDuplicateSignup() {
    const duplicate = await postAuth(context, 'sign-up/email', {
      name: duplicateName, email, password: duplicatePassword, callbackURL,
    })
    assert.equal(duplicate.status(), fresh.status())
    assertGenericSignup(freshBody, await duplicate.json())
  }

  await checkDuplicateSignup()
  await assertMemberStatus(context, 401)

  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'Verify your email before signing in.' }).waitFor()
  await assertMemberStatus(context, 401)

  await page.goto(origin + accountPath + '?signin=1' + destination)
  await page.getByRole('button', { name: 'Request a new verification link' }).click()
  await page.getByLabel('Email address').fill(email)
  const resend = page.waitForResponse(res => new URL(res.url()).pathname === authPath + 'send-verification-email')
  await page.getByRole('button', { name: 'Send verification link' }).click()
  await page.getByRole('status').filter({ hasText: 'check for a new link' }).waitFor()
  const delivered = await resend
  assert.equal(delivered.status(), 200)
  const resendBody = await delivered.json()
  const unknown = await postAuth(context, 'send-verification-email', { email: unknownEmail, callbackURL })
  assert.equal(unknown.status(), delivered.status())
  assert.deepEqual(await unknown.json(), resendBody)
  assert.equal(await findLink(unknownEmail, 'verification'), undefined)

  const link = await waitForLink(email, 'verification', firstLink)
  const invalid = new URL(link)
  invalid.searchParams.set('token', 'invalid')
  await page.goto(invalid.href)
  await page.getByRole('alert').filter({ hasText: 'Enter your email to request a new one.' }).waitFor()
  assert.equal(new URL(page.url()).hash, destination)
  try {
    await page.goto(link)
  } catch {
    assert.fail('Could not open the private verification link.')
  }
  await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
  assert.equal(new URL(page.url()).hash, destination)
  await checkDuplicateSignup()
  await assertMemberStatus(context, 401)

  const verified = await postAuth(context, 'send-verification-email', { email, callbackURL })
  assert.equal(verified.status(), delivered.status())
  assert.deepEqual(await verified.json(), resendBody)

  const wrong = await postAuth(context, 'sign-in/email', { email, password: duplicatePassword })
  const absent = await postAuth(context, 'sign-in/email', { email: unknownEmail, password })
  assert.equal(wrong.status(), 401)
  assert.equal(absent.status(), wrong.status())
  assert.deepEqual(await absent.json(), await wrong.json())

  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByText(email, { exact: true }).waitFor()
  const member = await assertMemberStatus(context, 200)
  assert.equal((await member.json()).email, email)
  await page.reload()
  await page.getByText(email, { exact: true }).waitFor()

  const previousCookie = await browser.newContext({ storageState: await context.storageState() })
  await assertMemberStatus(previousCookie, 200)
  const otherSession = await browser.newContext()
  assert.equal((await postAuth(otherSession, 'sign-in/email', { email, password })).status(), 200)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'You signed out.' }).waitFor()
  await assertMemberStatus(context, 401)
  await assertMemberStatus(previousCookie, 401)
  await assertMemberStatus(otherSession, 200)

  console.log(engine.name() + ': signup, duplicate handling, verification, sign-in, and session revocation passed')
} finally {
  await browser.close()
}
