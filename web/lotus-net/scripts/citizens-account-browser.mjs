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
const person = (email, more) => ({ email, verified: true, updates: true, updatesBy: 'us', updatesBlocked: '', address: null, roles: [],
  joined: '2026-12-22T09:00:00Z', lastSignIn: '2026-12-30T00:00:00Z', ...more })
const adminPeople = [
  person('ada@example.test', { roles: ['admin'], updatesBy: 'member', address: 'xpi1p' + 'q'.repeat(60) }),
  person('=bob@example.test'),
  person('carol@example.test', { verified: false, updates: false, updatesBy: '', lastSignIn: null }),
  person('dan@example.test', { updates: false, updatesBlocked: 'unsubscribed' }),
  person(null, { updates: false, updatesBy: '' }),
]
const updates = JSON.parse(readFileSync(join(here, '..', 'app', 'data', 'updates.json'), 'utf8'))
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
        const context = await browser.newContext({ viewport: { width, height: 900 } })
        const admin = await context.newPage()
        let asked = 0
        let isAdmin = false
        let granted = { admin: true } // as the service said it before roles
        await context.route('**/api/**', r => r.fulfill({ status: 404, json: {} }))
        await context.route('**/api/member', r => r.fulfill({ json: {
          email: 'owner@example.test', subscribed: true, newsletterDelivery: 'off', updatesSession: 'u', canLinkWallet: false, ...(isAdmin && granted),
        } }))
        await context.route('**/api/v1/admin/people', r => { asked++; return r.fulfill({ json: { people: adminPeople } }) })
        await context.route('**/api/v1/admin/posts', r => r.fulfill({ json: { posts: [], bouncesMissing: false } }))
        await admin.goto(`${base}/citizens/#admin-people`)
        await admin.getByText('Signed in as').waitFor()
        assert.equal(await admin.getByRole('link', { name: 'Admin' }).count(), 0, 'a member sees no Admin tab')
        assert.equal(asked, 0, 'a member never asks for the list')
        isAdmin = true
        await admin.reload()
        await heading(admin, 'Admin').waitFor()
        const tab = name => admin.getByRole('tab', { name, exact: true })
        assert.equal(await tab('People').getAttribute('aria-selected'), 'true', 'the address chooses the tab')
        await admin.getByText('ada@example.test').waitFor()
        assert.equal(await admin.getByText('No email (made with Vase)').count(), 1)
        assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page itself does not scroll sideways')
        if (shots) await admin.screenshot({ path: join(shots, `people-${engine}-${width}.png`) })
        // Counts per role, which are also the filter.
        const byRole = name => admin.getByRole('group', { name: 'Filter by role' }).getByRole('button', { name, exact: true })
        assert.equal(await byRole('Everyone 5').getAttribute('aria-pressed'), 'true')
        await byRole('Admin 1').click()
        assert.equal(await admin.locator('tbody tr').count(), 1)
        await byRole('Citizen 4').click()
        assert.equal(await admin.locator('tbody tr').count(), 4)
        await admin.getByLabel('Search by email or address').fill('BOB')
        assert.equal(await admin.locator('tbody tr').count(), 1)
        const download = admin.waitForEvent('download')
        await admin.getByRole('button', { name: 'Export as CSV' }).click()
        const csv = await readFile(await (await download).path(), 'utf8')
        assert.ok(csv.includes('"\'=bob@example.test","Citizen"') && csv.includes('"Role"') && !csv.includes('ada@'), csv)

        // Each role sees only its own part.
        granted = { admin: true, permissions: ['people'] }
        await admin.goto('about:blank')
        await admin.goto(`${base}/citizens/#admin`)
        await admin.getByText('ada@example.test').waitFor()
        assert.equal(await admin.getByRole('tab', { name: 'Lotus Updates' }).count(), 0)
        granted = { admin: true, permissions: ['people', 'roles', 'send', 'updates'] }
        await admin.goto('about:blank')
        await admin.goto(`${base}/citizens/#admin-people`)
        await admin.getByText('ada@example.test').waitFor()

        // --- MemberUpdates.vue: write, preview, test, publish, send ---
        const posts = [{ id: '1', slug: 'older', date: '2026-12-05', title: 'An older post', summary: 'S', body: 'B', published: true, recipients: 0, deliveries: { sent: 12, skipped: 1 } }]
        const calls = []
        let beforeSave = async () => {}
        let recentSignIn = false
        await context.route('**/api/v1/admin/posts**', async (r) => {
          const method = r.request().method()
          const action = new URL(r.request().url()).pathname.split('/posts')[1]
          const body = r.request().postDataJSON()
          if (action !== '/preview' && method !== 'GET') calls.push(method + action)
          if (method === 'GET') return r.fulfill({ json: { posts, bouncesMissing: true } })
          if (action === '/preview') return r.fulfill({ json: { page: updates.html.slice(0, updates.html.indexOf('</article>') + 10), droppedLinks: body.body.includes('http://') ? ['http://x.test'] : [], email: `<h1>${body.title}</h1><script>parent.hacked = 1</script>`, plain: body.body } })
          if (action === '/test') return r.fulfill({ json: { sentTo: 'owner@example.test' } })
          if (action === '/send') {
            if (!recentSignIn) return r.fulfill({ status: 403, json: { code: 'reauthentication_required' } })
            Object.assign(posts.find(post => post.id === body.id), { recipients: 0, deliveries: { sent: 1, waiting: 12 } })
            return r.fulfill({ json: { queued: 13 } })
          }
          if (method === 'DELETE') { posts.splice(posts.findIndex(post => post.id === body.id), 1); return r.fulfill({ json: {} }) }
          await beforeSave()
          const saved = { ...body, id: body.id || '2' }
          const old = posts.find(post => post.id === saved.id)
          if (old) Object.assign(old, saved)
          else posts.unshift({ ...saved, recipients: 13, deliveries: {} })
          return r.fulfill({ json: saved })
        })
        await admin.reload()
        await admin.getByText('ada@example.test').waitFor()
        // The arrow keys change the tab and the address, and the focus stays.
        await tab('People').focus()
        await admin.keyboard.press('ArrowLeft')
        await admin.getByText('Sent: 12').waitFor()
        await admin.waitForFunction(() => location.pathname + location.hash === '/citizens/#admin')
        assert.equal(await admin.getByText('ada@example.test').isVisible(), false, 'one tab is shown at a time')
        await admin.waitForTimeout(100)
        assert.equal(await admin.evaluate(() => document.activeElement.textContent), 'Lotus Updates', 'the focus stays on the tab')
        assert.equal(await admin.getByRole('alert').count(), 0)
        await admin.getByRole('button', { name: 'Write an update' }).click()
        await admin.getByLabel('Title', { exact: true }).fill('Lotus v20: “Fees” & more!')
        assert.equal(await admin.getByLabel('Link name').inputValue(), 'lotus-v20-fees-more')
        await admin.getByLabel('Summary', { exact: true }).fill('What changed this week.')
        await admin.getByLabel('Text', { exact: true }).fill('- One [link](/downloads/).')
        await admin.locator('.post-preview .update-entry').waitFor()
        await admin.getByRole('button', { name: 'Send me a test' }).click()
        await admin.getByText('A test is on its way to owner@example.test.').waitFor()
        // Unsaved text outlives the list, another section and a reload.
        const text = admin.getByLabel('Text', { exact: true })
        for (const leave of [
          () => admin.getByRole('button', { name: 'All updates' }).click(),
          async () => { await admin.evaluate(() => { location.hash = '#overview' }); await tab('People').waitFor({ state: 'detached' }); await admin.evaluate(() => { location.hash = '#admin' }) },
          () => admin.reload(),
        ]) {
          await leave()
          await admin.getByText('Unsaved changes', { exact: true }).waitFor()
          await admin.getByRole('button', { name: 'Write an update' }).click()
          assert.equal(await text.inputValue(), '- One [link](/downloads/).')
        }
        await text.fill('[a](http://x.test)')
        await admin.getByText('Shown as plain words, not as links: http://x.test.').waitFor()
        await text.fill('- One [link](/downloads/).')
        await admin.getByText('Shown as plain words').waitFor({ state: 'detached' })
        // Words typed while a save is running stay, and are still unsaved.
        beforeSave = () => text.fill('- Typed meanwhile.')
        await admin.getByRole('button', { name: 'Save draft' }).click()
        await admin.getByText('Saved.').waitFor()
        assert.equal(await text.inputValue(), '- Typed meanwhile.')
        beforeSave = async () => {}
        await admin.getByRole('button', { name: 'Drop unsaved changes' }).click()
        assert.equal(await text.inputValue(), '- One [link](/downloads/).')
        // Which posts have a draft. WebKit shows a tab what another wrote after a moment.
        const kept = (ids, page = admin, words = '') => page.waitForFunction(([ids, words]) => {
          const drafts = Object.entries(localStorage).filter(([key]) => key.startsWith('lotus-updates-unsaved'))
          return drafts.map(([key]) => key.split(':')[1] || 'new').sort().join() === ids && drafts.every(([, draft]) => draft.includes(words))
        }, [ids, words])
        await kept('')
        await admin.getByRole('button', { name: 'Send me a test' }).click()
        const inView = async (found) => {
          await found.waitFor()
          assert.equal(await found.evaluate((el) => { const box = el.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight }), true, 'the answer is where the press was')
        }
        await inView(admin.getByRole('status').filter({ hasText: 'A test is on its way' }))
        assert.equal(await admin.getByText('People who will get it').count(), 0, 'a draft cannot be sent')
        await admin.getByRole('button', { name: 'Publish' }).click()
        await admin.getByText('People who will get it: 13').waitFor()
        await admin.getByText('Bounces and complaints do not reach us').waitFor()
        if (shots) await admin.locator('.post-send').screenshot({ path: join(shots, `updates-send-${engine}-${width}.png`) })
        // What was typed is still there after a look at the other tab.
        await admin.getByLabel('Summary', { exact: true }).fill('Unsaved.')
        await tab('People').click()
        await admin.getByText('ada@example.test').waitFor()
        await admin.waitForFunction(() => location.pathname + location.hash === '/citizens/#admin-people')
        await tab('Lotus Updates').click()
        assert.equal(await admin.getByLabel('Summary', { exact: true }).inputValue(), 'Unsaved.')
        await admin.getByLabel('Summary', { exact: true }).fill('What changed this week.')
        await admin.getByLabel('Text', { exact: true }).fill('- One [link](/downloads/)!')
        await admin.getByRole('button', { name: 'Save changes' }).click()
        await admin.getByRole('button', { name: 'Send to everyone' }).click()
        assert.equal(calls.at(-1), 'PUT', 'one press does not send')
        await admin.getByText('cannot be taken back').waitFor()
        await admin.evaluate(() => scrollTo(0, 0))
        if (shots) await admin.screenshot({ path: join(shots, `updates-editor-${engine}-${width}.png`), fullPage: true })
        await admin.getByRole('button', { name: 'Send now' }).click()
        await inView(admin.getByRole('alert').getByRole('button', { name: 'Sign in again' }))
        recentSignIn = true
        await admin.getByRole('button', { name: 'Send to everyone' }).click()
        await admin.getByRole('button', { name: 'Send now' }).click()
        await inView(admin.getByRole('status').filter({ hasText: 'Sending started. Messages: 13.' }))
        await admin.getByText('Sent: 1 · Waiting: 12').waitFor()
        posts[0].deliveries = { sent: 13 }
        await admin.getByText('Sent: 13', { exact: true }).waitFor()
        await admin.getByRole('tab', { name: 'Email', exact: true }).click()
        await admin.frameLocator('.post-preview iframe').getByText('Lotus v20').waitFor()
        assert.equal(await admin.evaluate(() => window.hacked), undefined, 'the email preview runs no scripts')
        assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the editor does not scroll sideways')
        // A second tab on the same drafts. Each keeps what the other typed.
        const other = await context.newPage()
        const press = (page, name) => page.getByRole('button', { name, exact: true }).click()
        const summary = page => page.getByLabel('Summary', { exact: true })
        const title = 'Lotus v20: “Fees” & more!'
        await other.goto(`${base}/citizens/#admin`)
        await other.getByRole('button', { name: 'Write an update' }).waitFor()
        await summary(admin).fill('Typed in the first tab.')
        await press(other, 'An older post')
        await summary(other).fill('Typed in the second tab.')
        await kept('1,2')
        // The second tab saves. The first one's old text does not come back over it.
        await press(other, 'Save changes')
        await other.getByText('Saved.').waitFor()
        await summary(admin).fill('Typed in the first tab!')
        await kept('2', other, 'Typed in the first tab!')
        await press(other, '← All updates')
        await press(other, title)
        assert.equal(await summary(other).inputValue(), 'Typed in the first tab!', 'a draft of the version that is saved')
        await summary(other).fill('Saved by the second tab.')
        await press(other, 'Save changes')
        await other.getByText('Saved.').waitFor()
        const puts = calls.length
        await press(admin, 'Save changes')
        await admin.getByText('You see the saved version.').waitFor()
        assert.equal(calls.length, puts, 'older text does not replace newer without a question')
        assert.equal(await summary(admin).inputValue(), 'Saved by the second tab.')
        assert.equal(await summary(admin).isDisabled(), true)
        assert.equal(await admin.getByRole('button', { name: 'Send to everyone' }).count(), 0)
        if (shots) await admin.screenshot({ path: join(shots, `updates-offer-${engine}-${width}.png`) })
        // The offer is still there later, and either answer ends it.
        await admin.reload()
        await press(admin, title)
        await press(admin, 'Use my text')
        assert.equal(await summary(admin).inputValue(), 'Typed in the first tab!')
        posts.find(post => post.id === '2').summary = 'Saved on another computer.'
        await press(admin, '← All updates')
        await press(admin, title)
        await press(admin, 'Keep the saved version')
        assert.equal(await summary(admin).inputValue(), 'Saved on another computer.')
        await kept('')
        // Nothing typed here, but saved elsewhere since.
        posts.find(post => post.id === '2').summary = 'Saved there again.'
        await press(admin, 'Take down')
        await admin.getByText('Check what it says now, then press again.').waitFor()
        assert.equal(await summary(admin).inputValue(), 'Saved there again.')
        assert.equal(calls.length, puts)
        // Taken down elsewhere: saving here does not publish it again.
        const stored = posts.find(post => post.id === '2')
        stored.published = false
        await summary(admin).fill('Typed while it was up.')
        await press(admin, 'Save changes')
        await admin.getByText('Check what it says now, then press again.').waitFor()
        assert.equal(calls.length, puts)
        assert.equal(await summary(admin).inputValue(), 'Typed while it was up.')
        await admin.getByRole('button', { name: 'Publish', exact: true }).waitFor()
        await press(admin, 'Drop unsaved changes')
        // Nobody is sent a text that the admin has not seen.
        Object.assign(stored, { published: true, recipients: 13 })
        await press(admin, '← All updates')
        await press(admin, title)
        await press(admin, 'Send to everyone')
        stored.summary = 'Changed just before sending.'
        await press(admin, 'Send now')
        await inView(admin.getByRole('alert').filter({ hasText: 'Check what it says now' }))
        assert.equal(calls.length, puts)
        assert.equal(await summary(admin).inputValue(), 'Changed just before sending.')
        assert.equal(await admin.getByRole('button', { name: 'Send now' }).count(), 0)
        // Deleted elsewhere: the text stays until it is dropped or saved as new.
        for (const end of ['Save draft', 'Drop unsaved changes']) {
          await summary(admin).fill(`Typed for a deleted post: ${end}.`)
          posts.splice(posts.indexOf(posts.find(post => post.id === '2')), 1)
          await admin.getByRole('button', { name: /^Save (changes|draft)$/ }).click()
          await inView(admin.getByRole('alert').filter({ hasText: 'This update was deleted somewhere else.' }))
          await admin.reload()
          await press(admin, title)
          assert.equal(await summary(admin).inputValue(), `Typed for a deleted post: ${end}.`)
          await kept('2')
          await press(admin, end)
          if (end === 'Save draft') await admin.getByText('Saved.').waitFor()
          else await admin.getByRole('button', { name: 'Write an update' }).waitFor()
          await kept('')
        }
        assert.equal(await admin.getByRole('button', { name: title, exact: true }).count(), 0)
        posts.unshift(stored)
        await press(admin, 'An older post')
        await press(admin, '← All updates')
        await press(admin, title)
        // Deleted elsewhere before anything was pressed here: the text stays
        // too, and only an empty draft goes.
        await admin.evaluate(() => localStorage.setItem('lotus-updates-unsaved', '{"empty":{"from":"","text":{}},"gone":{"from":"","text":{"slug":"gone","date":"2027-01-02","title":"Left behind","summary":"S","body":"B"}},"":{"from":"","text":{"title":"From the first version"}}}'))
        await other.reload()
        await other.getByRole('button', { name: 'Write an update' }).waitFor()
        await kept('gone,new', other)
        await press(other, 'Write an update')
        assert.equal(await other.getByLabel('Title', { exact: true }).inputValue(), 'From the first version')
        await press(other, 'Drop unsaved changes')
        await press(other, '← All updates')
        await press(other, 'Left behind')
        await other.getByText('This update was deleted somewhere else.').waitFor()
        assert.equal(await summary(other).inputValue(), 'S')
        await press(other, 'Drop unsaved changes')
        await other.getByRole('button', { name: 'Write an update' }).waitFor()
        await kept('')
        await other.close()
        await admin.getByRole('button', { name: 'Delete', exact: true }).click()
        await admin.getByRole('button', { name: 'Delete for good' }).click()
        await admin.getByRole('button', { name: 'An older post' }).waitFor()
        assert.equal(await admin.getByRole('button', { name: /Lotus v20/ }).count(), 0)
        if (shots) await admin.screenshot({ path: join(shots, `updates-list-${engine}-${width}.png`) })
        assert.deepEqual(calls, ['POST/test', 'PUT', 'POST/test', 'PUT', 'PUT', 'POST/send', 'POST/send', 'PUT', 'PUT', 'PUT', 'DELETE'])
        await context.close()

        // --- /updates/ and the unsubscribe page ---
        const reader = await browser.newPage({ viewport: { width, height: 900 } })
        let status = 503
        await reader.route('**/api/v1/updates', r => status === 200
          ? r.fulfill({ json: { html: '<article id="fresh" class="update-entry"><h3>Fresh</h3><p class="date"><time datetime="2027-01-02">2027-01-02</time></p><p><a href="/downloads/">here</a></p></article>', feed: '' } })
          : r.fulfill({ status, json: {} }))
        await reader.goto(`${base}/ja/updates/`)
        await reader.getByText('2026年12月5日').first().waitFor()
        assert.ok(await reader.locator('article.update-entry').count() >= 4, 'the built posts stay when the service is down')
        if (shots) await reader.screenshot({ path: join(shots, `updates-page-ja-${engine}-${width}.png`), fullPage: true })
        // A post that the edge put in, which the build does not have, stays while
        // the page comes to life, also when the browser's own call fails.
        await reader.route('**/updates/', async (r) => {
          const page = await r.fetch()
          const html = (await page.text()).replace(/(<div data-update-posts[^>]*>)/, '$1<article id="from-edge" class="update-entry"><h3>From the edge</h3><p class="date"><time datetime="2027-01-03">2027-01-03</time></p></article>')
          assert.ok(html.includes('from-edge'))
          return r.fulfill({ response: page, body: html })
        })
        await reader.goto(`${base}/updates/#from-edge`)
        await reader.getByText('January 3, 2027').waitFor()
        await reader.waitForTimeout(300)
        assert.equal(await reader.locator('article.update-entry').count(), 5, 'the edge\'s posts stay')
        assert.equal(await reader.locator('#from-edge').evaluate(el => el.getBoundingClientRect().top < innerHeight), true)
        await reader.unroute('**/updates/')
        status = 200
        await reader.goto('about:blank')
        await reader.goto(`${base}/updates/#fresh`)
        await heading(reader, 'Fresh').waitFor()
        await reader.getByText('January 2, 2027').waitFor()
        assert.equal(await reader.locator('article.update-entry').count(), 1)
        let unsubscribed = ''
        status = 404
        await reader.route('**/api/v1/updates/unsubscribe/*', (r) => {
          unsubscribed = `${r.request().method()} ${new URL(r.request().url()).pathname} ${r.request().postData()}`
          return r.fulfill({ status, json: {} })
        })
        await reader.goto(`${base}/updates/unsubscribe/#e169aa45-1ecf-4183-9955-b1499d5701d3`)
        await reader.getByRole('button', { name: 'Unsubscribe' }).click()
        await reader.getByText('This link is not valid.').waitFor()
        status = 200
        if (shots) await reader.screenshot({ path: join(shots, `unsubscribe-${engine}-${width}.png`) })
        await reader.getByRole('button', { name: 'Unsubscribe' }).click()
        await reader.getByText('Lotus Updates are off.').waitFor()
        assert.equal(unsubscribed, 'POST /api/v1/updates/unsubscribe/e169aa45-1ecf-4183-9955-b1499d5701d3 List-Unsubscribe=One-Click')
        await reader.close()
      }
      console.log(`${engine} passed Citizens account and reset-password regression checks`)
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
