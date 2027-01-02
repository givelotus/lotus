// Regression test for the Citizens account + reset-password pages.
// Serves a `LOTUS_PUBLIC_BUILD=1 LOTUS_PUBLIC_CITIZENS=1 LOTUS_CITIZENS_API_ORIGIN= npm run generate` output
// (.output/public) and mocks the account API. Usage:
//   node scripts/citizens-account-browser.mjs [path-to-public-dir]
// Set PLAYWRIGHT_MODULE to override the playwright import path.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = process.argv[2] ?? join(here, '..', '.output', 'public')
const playwrightPath = process.env.PLAYWRIGHT_MODULE
  ?? join(here, '..', '..', '..', 'wallets', 'vase-web', 'node_modules', 'playwright', 'index.mjs')
const { chromium, webkit } = await import(pathToFileURL(playwrightPath).href)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' }

const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
  let file = join(root, path)
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html') } catch { /* fall through to 404 */ }
  try {
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(await readFile(file))
  } catch {
    res.writeHead(404).end('not found')
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const strong = 'a-test-password-in-a-local-fixture'
const token = 'A'.repeat(43)
// Set SCREENSHOTS to a directory to keep pictures of the admin area.
const shots = process.env.SCREENSHOTS
const person = (email, more) => ({ email, verified: true, updates: true, updatesBy: 'us', updatesBlocked: '', address: null,
  joined: '2026-12-22T09:00:00Z', lastSignIn: '2026-12-30T00:00:00Z', ...more })
const adminPeople = [
  person('ada@example.test', { updatesBy: 'member', address: 'xpi1p' + 'q'.repeat(60) }),
  person('=bob@example.test'),
  person('carol@example.test', { verified: false, updates: false, updatesBy: '', lastSignIn: null }),
  person('dan@example.test', { updates: false, updatesBlocked: 'unsubscribed' }),
  person(null, { updates: false, updatesBy: '' }),
]
const heading = (page, name) => page.getByRole('heading', { name, exact: true })

// Static guards that do not need a browser.
const locale = JSON.parse(readFileSync(join(here, '..', 'app', 'locales', 'en.json'), 'utf8'))
assert.ok(locale.accountSecurity.resetCheckbox.length <= 120, 'reset acknowledgement stays concise')
const resetSource = readFileSync(join(here, '..', 'app', 'review', 'reset-password.vue'), 'utf8')
const accountSource = readFileSync(join(here, '..', 'app', 'review', 'account.vue'), 'utf8')
for (const source of [resetSource, accountSource]) {
  assert.ok(!source.includes('PasswordEntropyBar'), 'legacy PasswordEntropyBar is gone')
  assert.ok(source.includes('<UiPasswordStrength'), 'uses @givelotus/ui UiPasswordStrength')
  assert.ok(/data-ui-theme="[^"]*lotus-dark/.test(source), 'Citizens shell uses lotus-dark')
}
assert.ok(resetSource.includes("content: 'no-referrer'"), 'reset page keeps no-referrer')
assert.ok(resetSource.includes("code === 'INVALID_TOKEN'"), 'reset keeps INVALID_TOKEN handling')
assert.ok(accountSource.includes('INVALID_ENROLLMENT_TOKEN'), 'account keeps INVALID_ENROLLMENT_TOKEN handling')

try {
  for (const [engine, type] of Object.entries({ chromium, webkit })) {
    const browser = await type.launch()
    try {
      // --- account.vue: enrollment ---
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
      let completeStatus = 0
      let completeBody = {}
      await page.route('**/api/member', r => r.fulfill({ status: 401, json: { message: 'unauthorized' } }))
      await page.route('**/api/auth/enrollment-details', r => r.fulfill({ json: { email: 'citizen@example.test' } }))
      await page.route('**/api/auth/complete-enrollment', r => r.fulfill({ status: completeStatus, json: completeBody }))
      await page.goto(`${base}/citizens/#enroll=${token}`)
      await heading(page, 'Choose your password').waitFor()
      assert.equal(await page.locator('main').getAttribute('data-ui-theme'), 'lotus-dark')
      const confirm = page.getByLabel('Confirm new password', { exact: true })
      assert.equal(await confirm.count(), 1, 'Confirm Password is rendered on enrollment')
      assert.equal(await confirm.getAttribute('required'), '')
      await page.getByLabel('New password', { exact: true }).fill(strong)
      assert.equal(await page.locator('[data-ui-password-strength]').count(), 1, 'UiPasswordStrength rendered')
      const create = page.getByRole('button', { name: 'Create account only' })
      assert.equal(await create.isDisabled(), true, 'cannot submit without a matching confirmation')
      await confirm.fill(strong + 'x')
      assert.equal(await create.isDisabled(), true, 'mismatched confirmation blocks submit')
      await confirm.fill(strong)
      assert.equal(await create.isDisabled(), false)
      completeStatus = 400
      completeBody = { error: 'Password is too common.' }
      await create.click()
      await page.getByRole('alert').filter({ hasText: 'Password is too common.' }).waitFor()
      completeStatus = 429
      completeBody = {}
      await create.click()
      await page.getByRole('alert').filter({ hasText: 'Too many attempts' }).waitFor()
      completeStatus = 400
      completeBody = { code: 'INVALID_ENROLLMENT_TOKEN' }
      await create.click()
      await page.getByRole('alert').filter({ hasText: 'invalid or has expired' }).waitFor()
      assert.equal(await page.getByRole('tab', { name: 'Create account' }).getAttribute('aria-selected'), 'true')
      await page.close()

      // --- reset-password.vue ---
      const reset = await browser.newPage({ viewport: { width: 390, height: 800 } })
      let resetBody = {}
      let resetStatus = 400
      await reset.route('**/api/auth/reset-password', r => r.fulfill({ status: resetStatus, json: resetBody }))
      await reset.goto(`${base}/citizens/reset-password/`)
      await reset.getByRole('alert').filter({ hasText: 'expired or was already used' }).waitFor()
      await reset.goto(`${base}/citizens/reset-password/#reset=${token}`)
      const card = await reset.locator('.reset-card').evaluate(el => {
        const cs = getComputedStyle(el)
        return { radius: parseFloat(cs.borderTopLeftRadius), padding: parseFloat(cs.paddingLeft), h1: parseFloat(getComputedStyle(el.querySelector('h1')).fontSize) }
      })
      assert.ok(card.radius >= 12 && card.padding >= 16, 'reset form renders as a padded card')
      assert.ok(card.h1 <= 32, 'reset heading is card-sized, not the editorial display size')
      assert.equal(await reset.evaluate(() => location.hash), '', 'token is stripped from the URL')
      assert.equal(await reset.locator('main').getAttribute('data-ui-theme'), 'lotus-dark')
      const fields = reset.locator('input[type=password]')
      await fields.nth(0).fill(strong)
      assert.equal(await reset.locator('[data-ui-password-strength]').count(), 1)
      await fields.nth(1).fill(strong + 'x')
      await reset.getByRole('button', { name: 'Save new password' }).click()
      await reset.getByRole('alert').filter({ hasText: 'The passwords must match.' }).waitFor()
      await fields.nth(1).fill(strong)
      resetBody = { code: 'INVALID_TOKEN' }
      await reset.getByRole('button', { name: 'Save new password' }).click()
      await reset.getByRole('alert').filter({ hasText: 'expired or was already used' }).waitFor()
      const goToSignIn = reset.getByRole('link', { name: 'Go to sign in' })
      const [fill, ink] = await goToSignIn.evaluate(el => { const cs = getComputedStyle(el); return [cs.backgroundColor, cs.color] })
      assert.notEqual(fill, ink, 'Go to sign in keeps a readable fill/label contrast')
      const luminance = rgb => { const [r, g, b] = rgb.match(/[\d.]+/g).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
      const [hi, lo] = [luminance(fill), luminance(ink)].sort((a, b) => b - a)
      assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `Go to sign in contrast ${fill} / ${ink}`)
      await reset.close()

      // --- MemberAdmin.vue: the admin area exists only for an admin ---
      for (const width of [1440, 390]) {
        const admin = await browser.newPage({ viewport: { width, height: 900 } })
        let asked = 0
        let isAdmin = false
        await admin.route('**/api/**', r => r.fulfill({ status: 404, json: {} }))
        await admin.route('**/api/member', r => r.fulfill({ json: {
          email: 'owner@example.test', subscribed: true, newsletterDelivery: 'off', updatesSession: 'u', canLinkWallet: false, admin: isAdmin || undefined,
        } }))
        await admin.route('**/api/v1/admin/people', r => { asked++; return r.fulfill({ json: { people: adminPeople } }) })
        await admin.goto(`${base}/citizens/#admin`)
        await admin.getByText('Signed in as').waitFor()
        assert.equal(await admin.getByRole('link', { name: 'Admin' }).count(), 0, 'a member sees no Admin tab')
        assert.equal(asked, 0, 'a member never asks for the list')
        isAdmin = true
        await admin.reload()
        await heading(admin, 'People').waitFor()
        await admin.getByText('ada@example.test').waitFor()
        assert.equal(await admin.getByText('No email (made with Vase)').count(), 1)
        assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page itself does not scroll sideways')
        if (shots) await admin.screenshot({ path: join(shots, `people-${engine}-${width}.png`) })
        await admin.getByLabel('Search by email or address').fill('BOB')
        assert.equal(await admin.locator('tbody tr').count(), 1)
        const download = admin.waitForEvent('download')
        await admin.getByRole('button', { name: 'Export as CSV' }).click()
        const csv = await readFile(await (await download).path(), 'utf8')
        assert.ok(csv.includes('"\'=bob@example.test"') && !csv.includes('ada@'), csv)
        await admin.close()
      }
      console.log(`${engine} passed Citizens account and reset-password regression checks`)
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
