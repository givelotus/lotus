import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium, webkit } from '../../../../wallets/vase-web/node_modules/playwright/index.mjs'

const origin = process.env.LOTUS_MEMBER_ORIGIN ?? 'http://127.0.0.1:4183'
const outbox = path.join(process.env.LOTUS_MEMBER_STATE, 'outbox')
const engine = process.env.LOTUS_SITE_BROWSER === 'webkit' ? webkit : chromium
const browser = await engine.launch()
const endpoint = origin + '/api/member/meetups'
const errors = []
const inboxEndpoint = origin + '/api/member/meetup-inbox'
const expectInbox = process.env.LOTUS_EXPECT_MEETUP_INBOX === '1'
const expectMeetupEmail = process.env.LOTUS_EXPECT_MEETUP_EMAIL === '1'
const emailEndpoint = origin + '/api/member/meetup-email'
const expectDelivery = process.env.LOTUS_EXPECT_MEETUP_DELIVERY === '1'
assert.ok(!expectDelivery || expectMeetupEmail, 'Delivery checks require the meetup email journey')

function pendingEmails(email) {
  const db = new DatabaseSync(path.join(process.env.LOTUS_MEMBER_STATE, 'members.sqlite'), { readOnly: true })
  try {
    return db.prepare(`SELECT revision, recipient, subject, body
      FROM member_meetup_email_pending WHERE recipient = ? ORDER BY revision`).all(email)
  } finally {
    db.close()
  }
}

async function confirmDelivery(draft) {
  const { createBrevoMeetupProvider, createMeetupDelivery } = await import('./meetup-delivery.mjs')
  const calls = []
  const providerServer = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    calls.push({ path: url.pathname, method: req.method, query: url.searchParams, body })
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && url.pathname === '/v3/smtp/blockedDomains') {
      return res.end(JSON.stringify({ domains: [] }))
    }
    if (req.method === 'GET' && url.pathname === '/v3/smtp/blockedContacts') {
      return res.end(JSON.stringify({ count: 0, contacts: [] }))
    }
    if (req.method === 'POST' && url.pathname === '/v3/smtp/email') {
      res.statusCode = 201
      return res.end(JSON.stringify({ messageId: '<meetup-browser@provider.example.test>' }))
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise((resolve, reject) => {
    providerServer.once('error', reject)
    providerServer.listen(0, '127.0.0.1', resolve)
  })
  const dbPath = path.join(process.env.LOTUS_MEMBER_STATE, 'members.sqlite')
  const provider = createBrevoMeetupProvider({
    apiKey: 'browser-fixture',
    sender: 'news@lotus.net',
    fetchImpl(url, options) {
      assert.equal(options.redirect, 'error')
      const request = new URL(url)
      assert.equal(request.origin, 'https://api.brevo.com')
      return fetch('http://127.0.0.1:' + providerServer.address().port + request.pathname + request.search, options)
    },
  })
  try {
    const results = []
    for (let attempt = 0; attempt < 2; attempt++) {
      const db = new DatabaseSync(dbPath)
      try {
        results.push(await createMeetupDelivery(db, { provider, inbox: draft.recipient }).sendNext())
      } finally {
        db.close()
      }
    }
    assert.equal(results[0].state, 'accepted')
    assert.equal(results[0].messageId, '<meetup-browser@provider.example.test>')
    assert.deepEqual(results[1], { state: 'empty' })
    assert.deepEqual(calls.map(call => [call.method, call.path]), [
      ['GET', '/v3/smtp/blockedDomains'],
      ['GET', '/v3/smtp/blockedContacts'],
      ['POST', '/v3/smtp/email'],
    ])
    assert.equal(calls[1].query.get('limit'), '100')
    assert.equal(calls[1].query.has('email'), false)
    const { body } = calls[2]
    assert.deepEqual(body.to, [{ email: draft.recipient }])
    assert.equal(body.subject, draft.subject)
    assert.equal(body.textContent, draft.body)
    assert.deepEqual(body.tags, [results[0].tag])
    assert.equal(body.headers.idempotencyKey, results[0].tag)
    console.log(engine.name() + ': verified RSVP and host change reached the local transactional provider once across reopening')
  } finally {
    providerServer.closeAllConnections()
    await new Promise(resolve => providerServer.close(resolve))
  }
}

async function visitor(timezoneId) {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, timezoneId })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (error) => errors.push(error.message))
  return { page, context }
}

async function openMeetupInbox(page) {
  const link = page.getByRole('link', { name: 'Open meetup notifications', exact: true })
  await link.focus({ timeout: 5000 })
  assert.ok((await link.boundingBox())?.height >= 44, 'The inbox link has a 44px touch target')
  await Promise.all([
    page.waitForURL('**/review/account/#meetup-inbox-title'),
    page.keyboard.press('Enter'),
  ])
  await page.waitForFunction(() => document.activeElement?.id === 'meetup-inbox-title')
  assert.ok(await page.getByRole('heading', { name: 'Meetup notifications' }).evaluate(heading => {
    const box = heading.getBoundingClientRect()
    return box.top >= 0 && box.bottom <= innerHeight
  }))
  return page.getByRole('region', { name: 'Meetup notifications' })
}

const calendarLink = page => page.getByRole('link', { name: /^Download calendar file/ })

async function downloadCalendar(page, event, privateValues) {
  const link = page.getByRole('link', { name: 'Download calendar file for ' + event.title, exact: true })
  await link.focus({ timeout: 5000 })
  assert.ok((await link.boundingBox())?.height >= 44, 'Calendar link has a 44px touch target')
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')])
  assert.equal(download.suggestedFilename(), 'lotus-meetup.ics')
  const contents = await readFile(await download.path(), 'utf8')
  const lines = contents.split('\r\n')
  assert.ok(lines.includes('UID:' + event.id + '@lotus.net'))
  assert.ok(lines.includes('DTSTART:' + new Date(event.starts).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')))
  assert.ok(lines.includes('SEQUENCE:' + (event.revision - 1)))
  assert.ok(lines.includes('SUMMARY:' + event.title))
  assert.doesNotMatch(contents, /^(LOCATION|DURATION|DTEND)[:;]/m)
  for (const value of privateValues) assert.ok(!contents.includes(value))
}

async function register(page, { clearTabState = false } = {}) {
  const email = 'meetup-' + randomUUID() + '@example.test'
  const password = randomUUID()
  await page.getByLabel('Email address', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Follow the verification link' }).waitFor()
  const messages = await Promise.all((await readdir(outbox)).map(async (filename) =>
    JSON.parse(await readFile(path.join(outbox, filename), 'utf8'))))
  const verification = messages.find((entry) => entry.to === email)
  assert.ok(verification)
  if (clearTabState) await page.evaluate(() => sessionStorage.clear())
  await page.goto(verification.url)
  await page.getByRole('status').filter({ hasText: 'Email verified' }).waitFor()
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await page.getByLabel('Email address', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('heading', { name: 'Lotusia member' }).waitFor()
  return { email, password }
}

function visibleKeyboardTarget(link) {
  return link.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return element === document.activeElement && bounds.top >= 0 && bounds.bottom <= innerHeight
  })
}

async function holdMeetupRead(page, target = endpoint) {
  let release
  let receive
  const received = new Promise(resolve => { receive = resolve })
  const released = new Promise(resolve => { release = resolve })
  await page.route(target, async route => {
    const response = await route.fetch()
    receive(response.status())
    await released
    await route.fulfill({ response })
  }, { times: 1 })
  return { received, release }
}

try {
  const host = await visitor('America/Los_Angeles')
  const guest = await visitor('America/New_York')
  await host.page.goto(origin + '/review/account/')
  const { email: hostEmail } = await register(host.page)
  await host.page.getByRole('link', { name: 'Host or join a shared meetup' }).click()
  await host.page.getByText('Host a meetup', { exact: true }).click()
  await host.page.getByLabel('Meetup name', { exact: true }).fill('Saturday repair meetup')
  await host.page.getByLabel('Host name to show on the invitation').fill('Eli')
  const startDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)
  await host.page.getByLabel('Date and time (America/Los_Angeles)', { exact: true }).fill(startDay + 'T10:00')
  const venue = '91 Cedar Room, ask for Eli'
  await host.page.getByLabel('Meeting place or call link').fill(venue)
  await host.page.getByRole('button', { name: 'Create meetup' }).click()
  await host.page.getByText('Meetup created. Share its invitation with your guests.').waitFor()
  const invite = await host.page.getByLabel('Invitation code to share').inputValue()
  const inviteUrl = await host.page.getByRole('link', { name: 'Open guest invitation' }).getAttribute('href')
  await host.page.getByRole('link', { name: 'Open guest invitation' }).click()
  await host.page.getByText('You’re hosting this meetup. Share this invitation with a guest.').waitFor()
  assert.equal(await host.page.getByRole('button', { name: 'RSVP as going' }).count(), 0)
  assert.deepEqual(await guest.context.request.get(endpoint + '/discover').then((result) => result.json()), [])

  const anonymousView = await guest.context.request.get(endpoint + '/invite?invite=' + invite)
  assert.equal(anonymousView.status(), 200)
  assert.equal(anonymousView.headers()['cache-control'], 'no-store')
  const previewBody = await anonymousView.json()
  assert.deepEqual(Object.keys(previewBody).sort(), ['host', 'starts', 'status', 'title', 'zone'])
  assert.equal((await guest.context.request.get(endpoint)).status(), 401)
  if (expectInbox) assert.equal((await guest.context.request.get(inboxEndpoint)).status(), 401)
  if (expectMeetupEmail) {
    assert.equal((await guest.context.request.get(emailEndpoint)).status(), 401)
    assert.equal((await guest.context.request.put(emailEndpoint, {
      headers: { origin }, data: { enabled: true },
    })).status(), 401)
  }

  await guest.page.goto(new URL(inviteUrl, origin).href)
  await guest.page.getByRole('heading', { name: 'Saturday repair meetup' }).waitFor()
  await guest.page.getByText('Hosted by Eli').waitFor()
  if (expectInbox) assert.equal(await guest.page.getByRole('link', { name: 'Open meetup notifications', exact: true }).count(), 0)
  assert.equal(await guest.page.getByText(venue, { exact: true }).count(), 0)
  assert.equal(await calendarLink(guest.page).count(), 0)
  await guest.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  assert.equal(await guest.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await guest.page.getByRole('link', { name: 'Sign in to RSVP' }).click()
  const guestAccount = await register(guest.page)
  const { email: guestEmail } = guestAccount
  const returnToInvite = guest.page.getByRole('link', { name: 'Return to your meetup invitation' })
  assert.ok(await visibleKeyboardTarget(returnToInvite))
  if (expectMeetupEmail) {
    const form = guest.page.getByRole('form', { name: 'Meetup schedule emails' })
    const choice = form.getByRole('checkbox', { name: 'Email me about changes to my meetups' })
    await choice.waitFor()
    assert.equal(await choice.isChecked(), false)
    await choice.focus()
    await guest.page.keyboard.press('Space')
    await form.getByRole('button', { name: 'Save meetup email preference' }).focus()
    await guest.page.keyboard.press('Enter')
    await form.getByRole('status').filter({ hasText: 'Choice saved. Meetup email drafts are on.' }).waitFor()
    await guest.page.waitForFunction(() => document.activeElement?.id === 'meetup-email')
    assert.deepEqual(await guest.context.request.get(emailEndpoint).then(response => response.json()), { enabled: true })
    const crossOrigin = await guest.context.request.put(emailEndpoint, {
      headers: { origin: 'https://untrusted.example' }, data: { enabled: false },
    })
    assert.equal(crossOrigin.status(), 403)
    assert.deepEqual(await host.context.request.get(emailEndpoint).then(response => response.json()), { enabled: false })
    assert.deepEqual(pendingEmails(guestEmail), [])
    await guest.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    assert.ok(await guest.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await returnToInvite.click()
  await guest.page.getByRole('button', { name: 'RSVP as going' }).click()
  await guest.page.getByText(venue, { exact: true }).waitFor()
  assert.equal(await guest.page.getByText(hostEmail, { exact: true }).count(), 0)
  assert.equal((await guest.context.request.get(origin + '/api/member').then((response) => response.json())).subscribed, false)

  const { meetups: [original] } = await host.context.request.get(endpoint).then((response) => response.json())
  await guest.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await downloadCalendar(guest.page, original, [venue, invite, hostEmail])
  assert.ok(await guest.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await host.page.reload()
  await host.page.getByText('1 guest is going.').waitFor()
  await host.page.getByRole('button', { name: 'Change time' }).click()
  await host.page.getByLabel('New date and time (America/Los_Angeles)').fill(startDay + 'T11:00')
  await host.page.getByRole('button', { name: 'Save new time' }).click()
  await host.page.getByText('Meetup rescheduled. Guests who are going will see an update here.').waitFor()

  const stale = await host.context.request.post(endpoint, {
    headers: { origin },
    data: { action: 'move', id: original.id, revision: original.revision, starts: original.starts, zone: original.zone },
  })
  assert.equal(stale.status(), 409)
  if (expectMeetupEmail) {
    const drafts = pendingEmails(guestEmail)
    assert.equal(drafts.length, 1)
    const [draft] = drafts
    assert.equal(draft.recipient, guestEmail)
    assert.equal(draft.revision, original.revision + 1)
    assert.match(draft.subject + draft.body, /Saturday repair meetup/)
    for (const privateValue of [venue, invite, hostEmail]) {
      assert.ok(!draft.body.includes(privateValue))
    }
    if (expectDelivery) await confirmDelivery(draft)
  }
  const checkUpdates = guest.page.getByRole('button', { name: 'Check for meetup updates' })
  await checkUpdates.focus()
  await guest.page.route(endpoint, route => route.fulfill({ status: 503, json: {} }), { times: 1 })
  await guest.page.keyboard.press('Enter')
  await guest.page.getByRole('status').filter({ hasText: 'Could not check for updates. Try again.' }).waitFor()
  await guest.page.getByText(venue, { exact: true }).waitFor()
  assert.equal(await checkUpdates.evaluate(button => document.activeElement === button), true)
  await guest.page.keyboard.press('Enter')
  await guest.page.getByRole('heading', { name: 'Meetup updates' }).waitFor()
  assert.equal(await checkUpdates.evaluate(button => document.activeElement === button), true)
  const notices = guest.page.getByRole('region', { name: 'Meetup updates' }).getByRole('listitem')
  assert.equal(await notices.count(), 1)
  assert.match(await notices.first().innerText(), /moved to/)
  const current = await guest.context.request.get(endpoint).then((response) => response.json())
  assert.equal(Date.parse(current.meetups[0].starts) - Date.parse(original.starts), 3_600_000)
  assert.equal(current.meetups[0].id, original.id)
  assert.equal(current.meetups[0].revision, original.revision + 1)
  assert.equal(current.meetups[0].invite, null)
  assert.equal(current.meetups[0].goingCount, null)
  await downloadCalendar(guest.page, current.meetups[0], [venue, invite, hostEmail])
  console.log(engine.name() + ': downloaded the scheduled and rescheduled calendar files with the same UID and no venue or invite')

  await host.page.getByRole('button', { name: 'Replace invitation code' }).click()
  await host.page.getByText('New invitation code created.').waitFor()
  assert.equal((await guest.context.request.get(endpoint + '/invite?invite=' + invite)).status(), 404)
  await guest.page.getByRole('button', { name: 'Withdraw RSVP' }).click()
  await guest.page.getByText('RSVP withdrawn.').waitFor()
  assert.equal(await guest.page.getByText(venue, { exact: true }).count(), 0)
  assert.equal(await calendarLink(guest.page).count(), 0)
  if (expectMeetupEmail) {
    assert.deepEqual(pendingEmails(guestEmail), [])
    const failPreference = route => route.fulfill({ status: 400, json: { error: 'Test failure' } })
    await guest.page.route(emailEndpoint, failPreference, { times: 1 })
    await guest.page.getByRole('link', { name: 'Choose emails for meetup schedule changes' }).click()
    await guest.page.waitForURL('**/review/account/#meetup-email')
    await guest.page.waitForFunction(() => document.activeElement?.id === 'meetup-email')
    const form = guest.page.getByRole('form', { name: 'Meetup schedule emails' })
    await form.getByRole('alert').waitFor()
    await form.getByRole('button', { name: 'Retry loading your preference' }).focus()
    await guest.page.keyboard.press('Enter')
    await guest.page.waitForFunction(() => document.activeElement?.id === 'meetup-email')
    const choice = form.getByRole('checkbox', { name: 'Email me about changes to my meetups' })
    await choice.waitFor()
    assert.equal(await choice.isChecked(), true)
    await choice.uncheck()
    await form.getByRole('button', { name: 'Save meetup email preference' }).click()
    await form.getByRole('status').filter({ hasText: 'Choice saved. Meetup email drafts are off.' }).waitFor()
    assert.deepEqual(await guest.context.request.get(emailEndpoint).then(response => response.json()), { enabled: false })
    console.log(engine.name() + ': separate meetup email preference, authenticated draft creation, and draft withdrawal passed')
  }

  await host.page.getByText('List this meetup', { exact: true }).click()
  await host.page.getByLabel('City or Online', { exact: true }).fill(venue)
  await host.page.getByRole('button', { name: 'List meetup', exact: true }).click()
  await host.page.getByRole('alert').filter({ hasText: 'Use a city name or Online' }).waitFor()
  assert.deepEqual(await guest.context.request.get(endpoint + '/discover').then((result) => result.json()), [])
  await host.page.getByLabel('City or Online', { exact: true }).fill('Oakland')
  await host.page.getByRole('button', { name: 'List meetup', exact: true }).click()
  await host.page.getByText('Meetup listed under Oakland.').waitFor()
  const newcomer = await visitor('America/Los_Angeles')
  const onlineTitle = 'Online repair chat'
  const guestAction = data => guest.context.request.post(endpoint, { headers: { origin }, data })
  const secondMeetup = await guestAction({ action: 'create', title: onlineTitle, host: 'Mara',
    starts: new Date(Date.now() + 21 * 86_400_000).toISOString(), zone: 'America/New_York',
    venue: 'https://example.test/private-repair-call',
  })
  assert.equal(secondMeetup.status(), 200)
  const onlineId = (await secondMeetup.json()).meetups.find(event => event.title === onlineTitle).id
  assert.equal((await guestAction({ action: 'list', id: onlineId, city: 'Online' })).status(), 200)
  const listed = await newcomer.context.request.get(endpoint + '/discover').then((result) => result.json())
  assert.equal(listed.length, 2)
  assert.deepEqual(Object.keys(listed[0]).sort(), ['city', 'host', 'id', 'starts', 'title', 'zone'])
  await newcomer.page.goto(origin + '/review/meetups/#find-a-meetup')
  await newcomer.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await newcomer.page.getByText('Oakland · Hosted by Eli').waitFor()
  const discovery = newcomer.page.getByRole('region', { name: 'Find a meetup' })
  const filter = discovery.getByRole('searchbox', { name: 'Filter by city or Online' })
  await filter.focus()
  await newcomer.page.keyboard.type('OnLiNe')
  await discovery.getByRole('heading', { name: onlineTitle }).waitFor()
  await discovery.getByRole('status').filter({ hasText: '1 meetup matches.' }).waitFor()
  assert.equal(await discovery.getByText('Oakland · Hosted by Eli').count(), 0)
  assert.equal(await discovery.getByText('https://example.test/private-repair-call', { exact: true }).count(), 0)
  await filter.fill('OÁK')
  await discovery.getByText('Oakland · Hosted by Eli').waitFor()
  assert.equal(await discovery.getByRole('heading', { name: onlineTitle }).count(), 0)
  await filter.fill('Sydney')
  await discovery.getByRole('status').filter({ hasText: 'No meetups match this location.' }).waitFor()
  assert.equal(await discovery.getByRole('article').count(), 0)
  assert.ok(await filter.evaluate(el => el === document.activeElement))
  assert.equal(await newcomer.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await filter.fill('')
  await discovery.getByRole('heading', { name: onlineTitle }).waitFor()
  await discovery.getByText('Oakland · Hosted by Eli').waitFor()
  await discovery.getByRole('status').filter({ hasText: '2 upcoming meetups.' }).waitFor()
  assert.equal(await newcomer.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  const oakland = discovery.getByRole('article').filter({ hasText: 'Oakland · Hosted by Eli' })
  const oaklandHeading = oakland.getByRole('heading', { level: 3 })
  const headingId = 'listing-' + listed.find(event => event.city === 'Oakland').id
  assert.equal(await newcomer.page.getByText(venue, { exact: true }).count(), 0)
  await oakland.getByRole('link', { name: 'Sign in to ask for a spot' }).press('Enter')
  const newcomerAccount = await register(newcomer.page, { clearTabState: true })
  const returnToListing = newcomer.page.getByRole('link', { name: 'Return to the meetup you chose' })
  await returnToListing.waitFor()
  assert.ok(await visibleKeyboardTarget(returnToListing))
  await newcomer.page.keyboard.press('Enter')
  await newcomer.page.waitForURL(url => url.hash === '#' + headingId)
  await newcomer.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await newcomer.page.waitForFunction(id => document.activeElement?.id === id, headingId)
  assert.equal(await oaklandHeading.getAttribute('id'), headingId)
  await discovery.getByRole('heading', { name: onlineTitle }).waitFor()
  assert.equal(await newcomer.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.equal((await guestAction({ action: 'list', id: onlineId, city: '' })).status(), 200)
  const missing = await visitor('America/Los_Angeles')
  await missing.page.goto(origin + '/review/meetups/#listing-' + onlineId)
  await missing.page.getByText('That meetup is no longer listed. You can look for another one here.').waitFor()
  await missing.page.waitForFunction(() => document.activeElement?.id === 'find-a-meetup')
  await oakland.getByRole('button', { name: 'Ask for a spot' }).click()
  await newcomer.page.getByRole('button', { name: 'Withdraw request' }).click()
  await newcomer.page.getByText('Request withdrawn.').waitFor()
  await oakland.getByLabel('Note for the host (optional)').fill('I’m Jo. I can help with bike repairs.')
  await oakland.getByRole('button', { name: 'Ask for a spot' }).click()
  await newcomer.page.getByText('Request sent. Check your requests here for the host’s decision.').waitFor()
  assert.equal(await newcomer.page.getByText(venue, { exact: true }).count(), 0)
  assert.equal(await newcomer.page.getByRole('link', { name: 'Open the trade board', exact: true }).count(), 0)
  assert.equal(await newcomer.page.getByText('Listing and guest requests · 1 request to review', { exact: true }).count(), 0)
  await host.page.reload()
  await host.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  const pendingRequests = host.page.getByText('Listing and guest requests · 1 request to review', { exact: true })
  await pendingRequests.waitFor()
  assert.equal(await pendingRequests.evaluate((element) => element.parentElement.open), false)
  assert.equal(await host.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await pendingRequests.focus()
  await host.page.keyboard.press('Enter')
  await host.page.getByText('I’m Jo. I can help with bike repairs.').waitFor()
  if (expectInbox) {
    const notifications = await openMeetupInbox(host.page)
    await notifications.getByText('Someone asked to join.').waitFor()
    assert.equal(await notifications.getByText('I’m Jo. I can help with bike repairs.').count(), 0)
    await notifications.getByRole('link', { name: 'Review guest requests' }).click()
    await host.page.waitForFunction(() => document.activeElement?.id?.startsWith('meetup-'))
  }
  await host.page.getByText('I’m Jo. I can help with bike repairs.').waitFor()
  const returning = expectInbox ? await newcomer.context.newPage() : null
  const returningRead = returning ? await holdMeetupRead(returning, inboxEndpoint) : null
  if (returning) {
    await returning.goto(origin + '/review/account/')
    assert.equal(await returningRead.received, 200)
    assert.equal(await returning.getByRole('link', { name: 'Meetup notifications', exact: true }).count(), 0)
  }
  await host.page.getByRole('button', { name: 'Approve guest', exact: true }).click()
  await host.page.getByText('Guest approved.', { exact: true }).waitFor()
  await host.page.getByText('Listing and guest requests', { exact: true }).waitFor()
  await newcomer.page.getByRole('button', { name: 'Check for meetup updates' }).click()
  await newcomer.page.getByText(venue, { exact: true }).waitFor()
  const tradeBoard = newcomer.page.getByRole('link', { name: 'Open the trade board', exact: true })
  await tradeBoard.waitFor()
  assert.equal(await tradeBoard.getAttribute('href'), '/review/trade/')
  await newcomer.page.getByText(/Joining a trade group takes a separate invitation code/).waitFor()
  if (expectInbox) {
    await returning.bringToFront()
    await returning.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    const retainedFocus = returning.getByRole('link', { name: 'Manage email preferences' })
    await retainedFocus.focus()
    // Some headless browsers report both tabs as visible. Drive the return event explicitly.
    try {
      await returning.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    } finally {
      returningRead.release()
    }
    const returnedShortcut = returning.getByRole('link', { name: 'Meetup notifications · 1 unread', exact: true })
    await returnedShortcut.waitFor()
    assert.equal(await retainedFocus.evaluate(link => link === document.activeElement), true)
    assert.equal(await returning.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.ok((await returnedShortcut.boundingBox())?.height >= 44)
    await returnedShortcut.focus()
    await returning.keyboard.press('Enter')
    await returning.waitForURL('**/review/account/#meetup-inbox-title')
    await returning.waitForFunction(() => document.activeElement?.id === 'meetup-inbox-title')
    await returning.close()
    await newcomer.page.bringToFront()
    const notifications = await openMeetupInbox(newcomer.page)
    await notifications.getByText('The host approved your request.').waitFor()
    await notifications.getByText('1 unread', { exact: true }).waitFor()
    const refresh = notifications.getByRole('button', { name: 'Refresh notifications' })
    await refresh.focus()
    await newcomer.page.keyboard.press('Enter')
    await newcomer.page.waitForFunction(() => document.activeElement?.id === 'meetup-inbox-title')
    assert.equal(await notifications.getByText(venue, { exact: true }).count(), 0)
    const { items: [notice] } = await newcomer.context.request.get(inboxEndpoint).then(response => response.json())
    assert.equal((await host.context.request.put(inboxEndpoint, { headers: { origin },
      data: { id: notice.id, read: true },
    })).status(), 404)
    const mark = notifications.getByRole('button', { name: 'Mark read for Saturday repair meetup', exact: true })
    await mark.focus()
    await newcomer.page.keyboard.press('Enter')
    await notifications.getByText('0 unread', { exact: true }).waitFor()
    await newcomer.page.getByRole('link', { name: 'Meetup notifications', exact: true }).waitFor()
    await newcomer.page.waitForFunction(() => document.activeElement?.id === 'meetup-inbox-title')
    await newcomer.page.reload()
    await notifications.getByText('0 unread', { exact: true }).waitFor()
    await newcomer.page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    assert.equal(await newcomer.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await notifications.getByRole('button', { name: 'Mark unread for Saturday repair meetup', exact: true }).click()
    await notifications.getByText('1 unread', { exact: true }).waitFor()
    await notifications.getByRole('link', { name: 'View meetup' }).click()
    await newcomer.page.waitForFunction(() => document.activeElement?.id?.startsWith('meetup-'))
  } else {
    await newcomer.page.reload()
  }
  await newcomer.page.getByText(venue, { exact: true }).waitFor()
  await host.page.getByRole('button', { name: 'Remove from listings' }).click()
  await host.page.getByText('Meetup removed from listings.').waitFor()
  assert.deepEqual(await newcomer.context.request.get(endpoint + '/discover').then((result) => result.json()), [])
  const signOut = await newcomer.context.request.post(origin + '/api/auth/sign-out', { headers: { origin }, data: {} })
  assert.equal(signOut.status(), 200)
  await newcomer.page.getByText('Host a meetup', { exact: true }).click()
  const expiredRead = await holdMeetupRead(newcomer.page)
  const afterSignOut = newcomer.page.getByRole('button', { name: 'Check for meetup updates' })
  await afterSignOut.focus()
  await newcomer.page.keyboard.press('Enter')
  try {
    assert.equal(await expiredRead.received, 401)
    await newcomer.page.getByLabel('Meetup name', { exact: true }).focus()
  } finally {
    expiredRead.release()
  }
  const expired = newcomer.page.getByRole('alert').filter({ hasText: 'Sign in again to see your meetups.' })
  await expired.waitFor()
  assert.equal(await visibleKeyboardTarget(expired), true)
  assert.equal(await newcomer.page.getByText(venue, { exact: true }).count(), 0)
  assert.equal(await newcomer.page.getByText('Your requests', { exact: true }).count(), 0)
  assert.equal(await calendarLink(newcomer.page).count(), 0)
  assert.equal(await newcomer.page.getByRole('button', { name: 'Check for meetup updates' }).count(), 0)
  if (expectInbox) {
    assert.equal(await newcomer.page.getByRole('link', { name: 'Open meetup notifications' }).count(), 0)
    await newcomer.page.goto(origin + '/review/account/#meetup-inbox-title')
    assert.equal(await newcomer.page.getByRole('region', { name: 'Meetup notifications' }).count(), 0)
    await newcomer.page.getByLabel('Email address', { exact: true }).fill(newcomerAccount.email)
    await newcomer.page.getByLabel('Password', { exact: true }).fill(newcomerAccount.password)
    await newcomer.page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await newcomer.page.waitForFunction(() => document.activeElement?.id === 'meetup-inbox-title')
    await newcomer.page.getByText('The host approved your request.').waitFor()
    await newcomer.page.getByRole('link', { name: 'View meetup for Saturday repair meetup' }).click()
    await newcomer.page.waitForURL('**/review/meetups/#meetup-*')
  } else {
    assert.equal((await newcomer.context.request.post(origin + '/api/auth/sign-in/email', { headers: { origin }, data: newcomerAccount })).status(), 200)
    await newcomer.page.reload()
  }
  await newcomer.page.getByRole('button', { name: 'Withdraw RSVP' }).click()
  await newcomer.page.getByText('Saturday repair meetup · withdrawn').waitFor()

  await host.page.getByText('Host a meetup', { exact: true }).click()
  const draftName = host.page.getByLabel('Meetup name', { exact: true })
  await draftName.fill('An unfinished idea')
  await host.page.getByRole('button', { name: 'Change time' }).click()
  const timeEdit = host.page.getByLabel('New date and time (America/Los_Angeles)')
  await timeEdit.fill(startDay + 'T13:00')
  const externalMove = await host.context.request.post(endpoint, { headers: { origin }, data: {
    action: 'move', id: current.meetups[0].id, revision: current.meetups[0].revision,
    starts: new Date(Date.parse(current.meetups[0].starts) + 3_600_000).toISOString(), zone: original.zone,
  } })
  assert.equal(externalMove.status(), 200)
  const hostRefresh = host.page.getByRole('button', { name: 'Check for meetup updates' })
  const hostRead = await holdMeetupRead(host.page)
  await hostRefresh.click()
  try {
    assert.equal(await hostRead.received, 200)
    await host.page.getByRole('link', { name: 'Open guest invitation' }).click()
    await host.page.waitForURL(url => url.hash.startsWith('#invite='))
  } finally {
    hostRead.release()
  }
  await host.page.getByRole('status').filter({ hasText: 'Your meetups and requests are up to date.' }).waitFor()
  await host.page.getByText('You’re hosting this meetup. Share this invitation with a guest.').waitFor()
  assert.equal(await draftName.inputValue(), 'An unfinished idea')
  assert.equal(await timeEdit.inputValue(), startDay + 'T13:00')
  await host.page.getByRole('button', { name: 'Save new time' }).click()
  await host.page.getByRole('alert').filter({ hasText: 'The meetup changed since you opened this form.' }).waitFor()
  await host.page.getByRole('button', { name: 'Change time' }).click()
  assert.equal(await timeEdit.inputValue(), startDay + 'T12:00')

  host.page.once('dialog', (dialog) => dialog.accept())
  await host.page.getByRole('button', { name: 'Cancel meetup', exact: true }).click()
  await host.page.getByText('Meetup cancelled.', { exact: true }).waitFor()
  assert.equal(await calendarLink(host.page).count(), 0)
  const after = await guest.context.request.get(endpoint).then((response) => response.json())
  assert.equal(after.notices.length, 1, 'A withdrawn guest gets no subsequent cancellation notice')
  if (expectInbox) {
    await guest.page.goto(origin + '/review/account/')
    const notifications = guest.page.getByRole('region', { name: 'Meetup notifications' })
    await notifications.getByText(/The meetup moved to/).waitFor()
    assert.equal(await notifications.getByText('The meetup was cancelled.').count(), 0)
    console.log(engine.name() + ': host and guest inbox, private scoping, keyboard navigation and durable read state passed')
  }

  const hostSnapshot = await host.context.request.get(endpoint).then(response => response.json())
  assert.match(hostSnapshot.meetupSession, /^[A-Za-z0-9_-]{43}$/)
  assert.equal((await host.context.request.post(origin + '/api/auth/sign-out', { headers: { origin }, data: {} })).status(), 200)
  assert.equal((await host.context.request.post(origin + '/api/auth/sign-in/email', { headers: { origin }, data: guestAccount })).status(), 200)
  const nextSnapshot = await host.context.request.get(endpoint).then(response => response.json())
  assert.notEqual(nextSnapshot.meetupSession, hostSnapshot.meetupSession)
  const wrongSession = await host.context.request.post(endpoint, {
    headers: { origin, 'x-lotus-meetup-session': hostSnapshot.meetupSession },
    data: { action: 'create', title: 'Old draft', host: 'Eli', starts: original.starts, zone: original.zone, venue },
  })
  assert.equal(wrongSession.status(), 401)
  assert.deepEqual(await host.context.request.get(endpoint).then(response => response.json()), nextSnapshot)
  await hostRefresh.click()
  await host.page.getByRole('alert').filter({ hasText: 'Sign in again to see your meetups.' }).waitFor()
  assert.equal(await draftName.count(), 0)
  assert.equal(await host.page.getByRole('heading', { name: original.title }).count(), 0)
  console.log(engine.name() + ': verified account switch rejected stale writes and cleared the old draft and meetup view')
  assert.deepEqual(errors, [])
  console.log(engine.name() + ': invite, signup and return, RSVP, notices, revocation, discovery, host approval, private venue, unlisting, and 320 px at 200% type passed')
} finally {
  await browser.close()
}
