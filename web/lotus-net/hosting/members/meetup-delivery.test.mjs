import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createMeetups } from './meetups.mjs'
import { createBrevoMeetupProvider, createMeetupDelivery } from './meetup-delivery.mjs'

const inbox = 'authorized@example.test'
const anotherInbox = 'other-member@example.test'
const sender = 'meetups@example.test'
const apiKey = 'fixture-key-that-never-leaves-loopback'
const messageId = '<meetup-accepted@example.test>'
const paths = {
  domains: '/v3/smtp/blockedDomains',
  blocked: '/v3/smtp/blockedContacts',
  send: '/v3/smtp/email',
  events: '/v3/smtp/statistics/events',
}

function memberState(t) {
  const folder = mkdtempSync(join(tmpdir(), 'lotus-meetup-delivery-'))
  const path = join(folder, 'members.sqlite')
  const db = new DatabaseSync(path)
  t.after(() => {
    db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  db.exec(`
    CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL) STRICT;
  `)
  const guest = { id: 'guest', email: inbox }
  const other = { id: 'other', email: anotherInbox }
  const users = [guest, other, { id: 'host', email: 'host@example.test' }]
  const insert = db.prepare('INSERT INTO user VALUES (?, ?, 1)')
  for (const { id, email } of users) insert.run(id, email)

  const meetups = createMeetups(db)
  const [meeting] = meetups.change('host', {
    action: 'create', title: 'Tool repair', host: 'Host', zone: 'UTC',
    starts: '2030-05-01T10:00:00Z', venue: 'Private workshop',
  }).meetups
  for (const user of [guest, other]) {
    meetups.changeEmailPreference(user, { enabled: true })
    meetups.change(user.id, { action: 'rsvp', invite: meeting.invite })
  }
  meetups.change('host', {
    action: 'move', id: meeting.id, revision: 1, starts: '2030-05-01T11:00:00Z', zone: 'UTC',
  })

  return { db, path, meetups, meeting, guest }
}

async function fixture(t, handlers = {}) {
  const calls = []
  const errors = []
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      let data = ''
      for await (const part of req) data += part
      const call = { url, method: req.method, body: data && JSON.parse(data) }
      calls.push(call)
      assert.equal(req.headers['api-key'], apiKey)
      const kind = Object.keys(paths).find(key => paths[key] === url.pathname)
      assert.ok(kind)
      const reply = handlers[kind] ? await handlers[kind](call) : {
        domains: { domains: [] },
        blocked: { contacts: [], count: 0 },
        send: { messageId },
        events: { events: [] },
      }[kind]
      if (reply === undefined) return
      res.writeHead(reply.status ?? (kind === 'send' ? 201 : 200), { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply.body ?? reply))
    } catch (error) {
      errors.push(error)
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    assert.deepEqual(errors, [])
  })
  const provider = createBrevoMeetupProvider({
    apiKey, sender,
    fetchImpl(url, options) {
      assert.equal(url.origin, 'https://api.brevo.com')
      assert.equal(options.redirect, 'error')
      assert.ok(options.signal instanceof AbortSignal)
      return fetch(new URL(url.pathname + url.search, origin), options)
    },
  })
  return { origin, provider, calls }
}

function receipts(db) {
  return db.prepare('SELECT * FROM member_meetup_email_delivery ORDER BY rowid').all()
    .map(row => ({ ...row }))
}

test('only the configured inbox is sent the exact authorized plain-text draft, once across fresh connections', { timeout: 10000 }, async t => {
  const { db, path, meeting } = memberState(t)
  const { provider, calls } = await fixture(t)
  const second = new DatabaseSync(path)
  const twoAttempts = await Promise.all([
    createMeetupDelivery(db, { provider, inbox }).sendNext(),
    createMeetupDelivery(second, { provider, inbox }).sendNext(),
  ]).finally(() => second.close())
  assert.deepEqual(twoAttempts.map(result => result.state).sort(), ['accepted', 'empty'])
  const [post] = calls.filter(call => call.method === 'POST')
  assert.equal(calls.filter(call => call.method === 'POST').length, 1)
  const accepted = twoAttempts.find(result => result.state === 'accepted')
  assert.equal(accepted.messageId, messageId)
  assert.deepEqual(post.body, {
    sender: { email: sender }, to: [{ email: inbox }],
    subject: 'A Lotus meetup moved',
    textContent: db.prepare('SELECT body FROM member_meetup_email_pending WHERE recipient = ?').get(inbox).body,
    headers: { idempotencyKey: accepted.tag }, tags: [accepted.tag],
  })
  assert.doesNotMatch(post.body.textContent, /Private workshop|other-member|invite=/)
  const [receipt] = receipts(db)
  assert.equal(receipt.meetup_id, meeting.id)
  assert.equal(receipt.revision, 2)
  assert.equal(receipt.tag, accepted.tag)
  assert.equal(receipt.state, 'accepted')
  assert.equal(receipt.message_id, messageId)
  for (const sensitive of [inbox, anotherInbox, post.body.subject, post.body.textContent]) {
    assert.ok(!JSON.stringify(receipt).includes(sensitive))
  }
  const reopened = new DatabaseSync(path)
  try {
    assert.deepEqual(await createMeetupDelivery(reopened, { provider, inbox }).sendNext(), { state: 'empty' })
  } finally {
    reopened.close()
  }
  assert.equal(calls.filter(call => call.method === 'POST').length, 1)
})

test('domain suppression stops before the contact lookup and fails closed on missing or malformed domains', { timeout: 10000 }, async t => {
  const { db } = memberState(t)
  let response = { domains: ['EXAMPLE.TEST'] }
  const { provider, calls } = await fixture(t, {
    domains({ url }) {
      assert.equal(url.search, '')
      return response
    },
  })
  const delivery = createMeetupDelivery(db, { provider, inbox })
  assert.deepEqual(await delivery.sendNext(), { state: 'suppressed' })
  response = {}
  assert.deepEqual(await delivery.sendNext(), { state: 'unavailable' })
  response = { domains: [123] }
  assert.deepEqual(await delivery.sendNext(), { state: 'unavailable' })
  assert.deepEqual(calls.map(call => call.url.pathname), Array(3).fill(paths.domains))
  assert.deepEqual(receipts(db), [])
})

test('suppression holds an incomplete contact page even when its count looks consistent', { timeout: 10000 }, async t => {
  const { db } = memberState(t)
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ email: 'blocked-' + index + '@example.test' }))
  let blockedInboxOnPage = false
  const { provider, calls } = await fixture(t, {
    blocked({ url }) {
      assert.equal(url.searchParams.get('limit'), '100')
      assert.equal(url.searchParams.get('offset'), '0')
      const contacts = blockedInboxOnPage ? [{ email: inbox.toUpperCase() }, ...firstPage.slice(1)] : firstPage
      return { contacts, count: 101 }
    },
  })
  const delivery = createMeetupDelivery(db, { provider, inbox })
  assert.deepEqual(await delivery.sendNext(), { state: 'unavailable' })
  blockedInboxOnPage = true
  assert.deepEqual(await delivery.sendNext(), { state: 'suppressed' })
  assert.equal(calls.filter(call => call.method === 'POST').length, 0)
  assert.deepEqual(receipts(db), [])
})

test('a queued move is never sent after the meetup is cancelled', { timeout: 10000 }, async t => {
  const { db, meetups, meeting, guest } = memberState(t)
  const { provider, calls } = await fixture(t)
  meetups.change('host', { action: 'cancel', id: meeting.id, revision: 2 })
  const delivery = createMeetupDelivery(db, { provider, inbox })
  assert.equal((await delivery.sendNext()).state, 'accepted')
  assert.deepEqual(await delivery.sendNext(), { state: 'empty' })
  assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => call.body.subject), [
    'A Lotus meetup was cancelled',
  ])
  assert.equal(receipts(db)[0].revision, 3)
  assert.equal(meetups.view(guest.id).notices.length, 2)
})

test('a new schedule during suppression disqualifies the previously selected revision', { timeout: 10000 }, async t => {
  const { db, meetups, meeting } = memberState(t)
  let moved = false
  const { provider, calls } = await fixture(t, {
    blocked() {
      if (!moved) {
        moved = true
        meetups.change('host', {
          action: 'move', id: meeting.id, revision: 2, starts: '2030-05-01T12:00:00Z', zone: 'UTC',
        })
      }
      return { contacts: [], count: 0 }
    },
  })
  const delivery = createMeetupDelivery(db, { provider, inbox })
  assert.deepEqual(await delivery.sendNext(), { state: 'empty' })
  assert.equal(calls.filter(call => call.method === 'POST').length, 0)
  assert.deepEqual(receipts(db), [])
  assert.equal((await delivery.sendNext()).state, 'accepted')
  assert.equal(receipts(db)[0].revision, 3)
  assert.match(calls.find(call => call.method === 'POST').body.textContent, /12:00/)
})

for (const revoke of ['opt out', 'withdraw', 'lose verification']) {
  test(revoke + ' during provider suppression prevents reservation and POST', { timeout: 10000 }, async t => {
    const { db, meetups, meeting, guest } = memberState(t)
    const requested = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const { provider, calls } = await fixture(t, {
      async blocked() {
        requested.resolve()
        await resume.promise
        return { contacts: [], count: 0 }
      },
    })
    const sending = createMeetupDelivery(db, { provider, inbox }).sendNext()
    await requested.promise
    try {
      switch (revoke) {
        case 'opt out': meetups.changeEmailPreference(guest, { enabled: false }); break
        case 'withdraw': meetups.change(guest.id, { action: 'leave', id: meeting.id }); break
        case 'lose verification': db.prepare('UPDATE user SET emailVerified = 0 WHERE id = ?').run(guest.id); break
      }
    } finally {
      resume.resolve()
    }
    assert.deepEqual(await sending, { state: 'empty' })
    assert.equal(calls.filter(call => call.method === 'POST').length, 0)
    assert.deepEqual(receipts(db), [])
  })
}

test('an accepted response records only the receipt when consent is revoked during POST', { timeout: 10000 }, async t => {
  const { db, meetups, guest } = memberState(t)
  const { provider } = await fixture(t, {
    send() {
      meetups.changeEmailPreference(guest, { enabled: false })
      return { messageId }
    },
  })
  const delivery = createMeetupDelivery(db, { provider, inbox })
  const result = await delivery.sendNext()
  assert.equal(result.state, 'accepted')
  assert.equal(result.messageId, messageId)
  assert.equal(db.prepare('SELECT count(*) AS count FROM member_meetup_email_pending WHERE recipient = ?').get(inbox).count, 0)
  assert.equal(receipts(db)[0].message_id, messageId)
  assert.deepEqual(await delivery.sendNext(), { state: 'empty' })
})

test('provider duplicate or malformed send response stays on hold and never triggers replay', { timeout: 10000 }, async t => {
  const { db, meetups, meeting } = memberState(t)
  const { provider, calls } = await fixture(t, {
    send() {
      if (calls.filter(call => call.method === 'POST').length === 1) {
        return { status: 400, body: { code: 'duplicate_parameter' } }
      }
      return { messageId: '\n' }
    },
    events({ url }) {
      const [tag] = JSON.parse(url.searchParams.get('tags'))
      return { events: tag === receipts(db)[1].tag ? [{ email: inbox, tag, messageId, event: 'request' }] : [] }
    },
  })
  const delivery = createMeetupDelivery(db, { provider, inbox })
  assert.equal((await delivery.sendNext()).state, 'hold')
  assert.deepEqual(await delivery.sendNext(), { state: 'empty' })
  meetups.change('host', { action: 'cancel', id: meeting.id, revision: 2 })
  assert.equal((await delivery.sendNext()).state, 'hold')
  assert.deepEqual(await delivery.sendNext(), { state: 'empty' })
  const [first, second] = receipts(db)
  assert.equal(first.state, 'hold')
  assert.equal(second.state, 'hold')
  assert.deepEqual(await delivery.reconcileNext(), { state: 'hold', tag: first.tag })
  assert.deepEqual(await delivery.reconcileNext(second.tag), { state: 'accepted', tag: second.tag, messageId })
  assert.equal(calls.filter(call => call.method === 'POST').length, 2)
})

test('a crash after POST leaves one durable hold and only positive scoped event proof settles it', { timeout: 10000 }, async t => {
  const { db, path } = memberState(t)
  const posted = Promise.withResolvers()
  let events = []
  const { origin, provider, calls } = await fixture(t, {
    send({ body }) { posted.resolve(body) },
    events({ url }) {
      assert.equal(url.searchParams.get('email'), inbox)
      assert.deepEqual(JSON.parse(url.searchParams.get('tags')), [receipts(db)[0].tag])
      return { events }
    },
  })
  const moduleUrl = new URL('./meetup-delivery.mjs', import.meta.url).href
  const childSource = `
    import { DatabaseSync } from 'node:sqlite'
    import { createBrevoMeetupProvider, createMeetupDelivery } from ${JSON.stringify(moduleUrl)}
    const [path, origin, apiKey, sender, inbox] = process.argv.slice(1)
    const db = new DatabaseSync(path)
    const provider = createBrevoMeetupProvider({ apiKey, sender,
      fetchImpl: (url, options) => fetch(new URL(url.pathname + url.search, origin), options) })
    await createMeetupDelivery(db, { provider, inbox }).sendNext()
  `
  const worker = spawn(process.execPath, ['--input-type=module', '-e', childSource, path, origin, apiKey, sender, inbox])
  const exited = once(worker, 'exit')
  t.after(() => worker.kill())
  const [tag] = (await posted.promise).tags
  assert.equal(receipts(db)[0].state, 'hold')
  worker.kill('SIGKILL')
  assert.deepEqual(await exited, [null, 'SIGKILL'])

  const reopened = new DatabaseSync(path)
  t.after(() => reopened.close())
  const right = createMeetupDelivery(reopened, { provider, inbox })
  const wrong = createMeetupDelivery(reopened, { provider, inbox: anotherInbox })
  assert.deepEqual(await right.sendNext(), { state: 'empty' })
  assert.deepEqual(await wrong.reconcileNext(tag), { state: 'empty' })
  assert.deepEqual(await right.reconcileNext(tag), { state: 'hold', tag })
  const positive = { email: inbox, tag, messageId, event: 'requests' }
  events = [
    { ...positive, email: anotherInbox },
    { ...positive, tag: 'unrelated' },
    { ...positive, event: 'blocked' },
  ]
  assert.deepEqual(await right.reconcileNext(tag), { state: 'hold', tag })
  events = [positive, { ...positive, messageId: '<conflicting@example.test>' }]
  assert.deepEqual(await right.reconcileNext(), { state: 'hold', tag })
  events = [positive, { ...positive, event: 'delivered' }]
  assert.deepEqual(await right.reconcileNext(tag), { state: 'accepted', tag, messageId })
  assert.deepEqual(await right.reconcileNext(), { state: 'empty' })
  assert.equal(receipts(reopened)[0].message_id, messageId)
  assert.equal(calls.filter(call => call.method === 'POST').length, 1)
})
