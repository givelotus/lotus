import assert from 'node:assert/strict'
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs'

const base = process.env.LOTUS_SITE_URL ?? process.argv[2] ?? 'http://127.0.0.1:54649'
const accountId = '10000000-0000-4000-8000-000000000001'
const credentialId = '10000000-0000-4000-8000-000000000002'
const currentId = '10000000-0000-4000-8000-000000000003'
const remoteId = '10000000-0000-4000-8000-000000000004'
const email = 'sessions-fixture@example.test'
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    let signedIn = true
    let stale = true
    const revocations = []
    let sessions = [
      { sessionId: currentId, authenticatedAt: '2026-12-05T00:00:00Z', expiresAt: '2026-12-06T00:00:00Z', method: 'strong', current: true },
      { sessionId: remoteId, authenticatedAt: '2026-12-04T00:00:00Z', expiresAt: '2026-12-06T00:00:00Z', method: 'strong', current: false },
    ]
    await page.route('**/citizens/', async route => {
      // Static fixture mode: emulate a session-aware HTML shell, not a live backend.
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace(' data-citizens-guest=""','') })
    })
    await page.route('**/api/member', route => route.fulfill(signedIn
      ? { json: { email, subscribed: false } } : { status: 401, json: { error: 'Unauthorized' } }))
    await page.route('**/api/auth/account', route => route.fulfill(signedIn
      ? { json: { accountId, email, credentialEpoch: 1, opaqueCredentialId: credentialId, authMethod: 'strong', sessionId: currentId, hasLegacyPassword: false, authenticatedAt: sessions[0].authenticatedAt } }
      : { status: 401, json: { error: 'Unauthorized' } }))
    await page.route('**/api/auth/passkey/list', route => route.fulfill({ json: { credentials: [] } }))
    await page.route('**/api/auth/sessions', route => route.fulfill(stale || !signedIn
      ? { status: 401, json: { error: 'Reauthenticate' } } : { json: { sessions } }))
    await page.route('**/api/auth/sessions/revoke', route => {
      const { sessionId } = route.request().postDataJSON()
      revocations.push(sessionId)
      sessions = sessions.filter(item => item.sessionId !== sessionId)
      const current = sessionId === currentId
      if (current) signedIn = false
      return route.fulfill({ json: { status: true, current } })
    })
    await page.goto(base + '/citizens/#account-security')
    const region = page.getByRole('region', { name: 'Active sessions' })
    await region.getByRole('button', { name: 'Show sessions' }).click()
    await region.getByRole('button', { name: 'Verify with password' }).waitFor()
    assert.equal(await region.getByText(/^Current session/).count(), 0)
    // Simulate a fresh session on page reopen; this test exercises UI only.
    stale = false
    await page.reload()
    await region.getByRole('button', { name: 'Show sessions' }).click()
    await region.getByText(/^Current session/).waitFor()
    assert.equal(await region.getByText(/^Another session/).count(), 1)
    await region.getByRole('button', { name: /End the other session started/ }).click()
    await region.getByRole('button', { name: 'Confirm end session' }).click()
    await page.getByRole('status').filter({ hasText: 'Session ended.' }).waitFor()
    assert.deepEqual(revocations, [remoteId])
    assert.equal(await region.getByText(/^Another session/).count(), 0)
    assert.equal(signedIn, true)
    await region.getByRole('button', { name: /Sign out the current session started/ }).click()
    await region.getByRole('button', { name: 'Confirm end session' }).click()
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
    assert.deepEqual(revocations, [remoteId, currentId])
    assert.equal(await page.getByRole('region', { name: 'Active sessions' }).count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    console.log(engine.name() + ': session settings stale prompt, remote revocation, current sign-out and narrow layout passed')
  } finally { await browser.close() }
}
