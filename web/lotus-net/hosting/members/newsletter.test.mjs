import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createBrevoNewsletterProvider, createNewsletter } from './newsletter.mjs'

const member = { id: 'pilot-member', email: 'person+pilot@example.test' }
const pilotList = 5
const otherList = 8
const env = { LOTUS_BREVO_API_KEY: 'fake-test-key', LOTUS_BREVO_LIST_ID: String(pilotList) }

function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'lotus-newsletter-test-'))
  const filename = path.join(directory, 'members.sqlite')
  const connections = []
  function open() {
    const db = new DatabaseSync(filename)
    connections.push(db)
    return db
  }
  const db = open()
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL) STRICT;
  `)
  db.prepare('INSERT INTO user VALUES (?, ?, 0)').run(member.id, member.email)
  t.after(() => {
    for (const connection of connections) if (connection.isOpen) connection.close()
    rmSync(directory, { recursive: true })
  })
  return {
    db, open,
    verify: () => db.prepare('UPDATE user SET emailVerified = 1 WHERE id = ?').run(member.id),
  }
}

async function fakeBrevo(t) {
  const requests = []
  const contacts = new Map()
  const errors = []
  const fixture = { requests, contacts, beforeRequest: async () => undefined }
  const server = createServer(async (req, res) => {
    try {
      const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1')
      const body = []
      for await (const chunk of req) body.push(chunk)
      const data = body.length ? JSON.parse(Buffer.concat(body)) : undefined
      const email = data?.email ?? decodeURIComponent(pathname.slice('/v3/contacts/'.length))
      assert.equal(req.headers['api-key'], env.LOTUS_BREVO_API_KEY)
      assert.equal(req.headers['content-type'], 'application/json')
      if (req.method === 'POST') assert.equal(pathname, '/v3/contacts')
      else assert.equal(searchParams.get('identifierType'), 'email_id')

      const entry = { method: req.method, email, data }
      requests.push(entry)
      const interceptedStatus = await fixture.beforeRequest(entry)
      if (interceptedStatus) {
        res.writeHead(interceptedStatus).end()
        return
      }

      const existing = contacts.get(email)
      if (req.method === 'POST') {
        assert.deepEqual(data, { email, listIds: [pilotList] })
        if (existing) {
          res.writeHead(400).end()
          return
        }
        contacts.set(email, { listIds: [...data.listIds], emailBlacklisted: false, listUnsubscribed: [] })
        res.writeHead(201).end(JSON.stringify({ id: 123 }))
        return
      }
      if (!existing) {
        res.writeHead(404).end()
        return
      }
      if (req.method === 'GET') {
        assert.equal(data, undefined)
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(existing))
        return
      }
      assert.equal(req.method, 'PUT')
      assert.deepEqual(data, data.listIds ? { listIds: [pilotList] } : { unlinkListIds: [pilotList] })
      existing.listIds = data.listIds
        ? [...new Set([...existing.listIds, ...data.listIds])]
        : existing.listIds.filter(id => !data.unlinkListIds.includes(id))
      res.writeHead(204).end()
    } catch (error) {
      errors.push(error)
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    assert.deepEqual(errors, [])
  })
  const provider = createBrevoNewsletterProvider(env, (url, options) => {
    assert.equal(new URL(url).origin, 'https://api.brevo.com')
    assert.equal(options.redirect, 'error')
    return fetch(url.replace('https://api.brevo.com', 'http://127.0.0.1:' + server.address().port), options)
  })
  return { fixture, provider }
}

test('signup, verification, first opt-out and legacy preference cause no provider calls', async t => {
  const { db, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  db.exec(`
    CREATE TABLE newsletter_preference (
      user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
      subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
      consent_version TEXT NOT NULL,
      changed_at TEXT NOT NULL
    ) STRICT;
    INSERT INTO newsletter_preference VALUES ('pilot-member', 1, 'lotus-updates-pilot/1', CURRENT_TIMESTAMP);
  `)
  const newsletter = createNewsletter(db, { provider })
  assert.throws(() => newsletter.savePreference(member, true), /currently verified/)
  await newsletter.flush()
  verify()
  await newsletter.flush()
  assert.equal(newsletter.isSubscribed(member), false)
  assert.equal(newsletter.deliveryStatus(member), 'off')
  newsletter.savePreference(member, false)
  await newsletter.flush()
  assert.deepEqual(brevo.requests, [])
  newsletter.savePreference(member, true)
  assert.equal(newsletter.isSubscribed(member), true)
  assert.equal(newsletter.deliveryStatus(member), 'pending')
  await newsletter.flush()
  assert.equal(newsletter.deliveryStatus(member), 'subscribed')
  assert.deepEqual(brevo.contacts.get(member.email)?.listIds, [pilotList])
  const requestCount = brevo.requests.length
  newsletter.savePreference(member, true)
  await newsletter.flush()
  assert.equal(brevo.requests.length, requestCount)
})

test('a failed job write rolls back the consent change', t => {
  const { db, verify } = fixture(t)
  verify()
  const newsletter = createNewsletter(db)
  db.exec(`
    CREATE TRIGGER refuse_job BEFORE INSERT ON newsletter_sync
    BEGIN SELECT RAISE(ABORT, 'test queue write failure'); END;
  `)
  assert.throws(() => newsletter.savePreference(member, true), /test queue write failure/)
  assert.equal(newsletter.isSubscribed(member), false)
  db.exec('DROP TRIGGER refuse_job')
  newsletter.savePreference(member, true)
  assert.equal(newsletter.isSubscribed(member), true)
})

test('pending choice survives restart, failure, and a missing credential configuration', async t => {
  const { db, open, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  assert.equal(createBrevoNewsletterProvider({}), undefined)
  assert.throws(() => createBrevoNewsletterProvider({ LOTUS_BREVO_LIST_ID: '5' }), /together/)
  verify()
  const offline = createNewsletter(db)
  offline.savePreference(member, true)
  assert.equal(offline.deliveryStatus(member), 'local')
  await offline.flush()
  db.close()

  let clock = Date.now() + 100
  const restarted = createNewsletter(open(), { provider, now: () => clock })
  brevo.beforeRequest = async () => 429
  await restarted.flush()
  assert.equal(brevo.requests.length, 1)
  assert.equal(restarted.deliveryStatus(member), 'pending')
  brevo.beforeRequest = async () => undefined
  await restarted.flush()
  assert.equal(brevo.requests.length, 1)
  clock += 1000
  await restarted.flush()
  assert.deepEqual(brevo.requests.map(request => request.method), ['GET', 'GET', 'POST', 'GET'])
  assert.deepEqual(brevo.contacts.get(member.email)?.listIds, [pilotList])
  assert.equal(restarted.deliveryStatus(member), 'subscribed')
})

test('a completion from an older worker does not confirm a new choice', async t => {
  const { db, open, verify } = fixture(t)
  const { provider } = await fakeBrevo(t)
  verify()
  const first = createNewsletter(db, { provider })
  first.savePreference(member, true)
  await first.flush()
  for (const other of [{ LOTUS_BREVO_LIST_ID: '8' }, { LOTUS_BREVO_API_KEY: 'different-key' }]) {
    const otherProvider = createBrevoNewsletterProvider({ ...env, ...other }, () => {
      throw new Error('A status read must not request the provider')
    })
    assert.equal(createNewsletter(db, { provider: otherProvider }).deliveryStatus(member), 'unconfirmed')
  }
  db.exec(`
    ALTER TABLE newsletter_sync DROP COLUMN outcome_scope;
    ALTER TABLE newsletter_sync DROP COLUMN outcome_revision;
    ALTER TABLE newsletter_sync DROP COLUMN outcome;
  `)
  db.close()
  const restored = open()
  const second = createNewsletter(restored, { provider })
  assert.equal(second.isSubscribed(member), true)
  assert.equal(second.deliveryStatus(member), 'unconfirmed')
  second.savePreference(member, false)
  await second.flush()
  assert.equal(second.deliveryStatus(member), 'unsubscribed')
  restored.exec('UPDATE newsletter_sync SET revision = revision + 1')
  assert.equal(second.deliveryStatus(member), 'unconfirmed')
})

test('a concurrent opt-out supersedes an in-flight opt-in across SQLite connections', async t => {
  const { db, open, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  verify()
  const first = createNewsletter(db, { provider })
  const second = createNewsletter(open(), { provider })
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  brevo.beforeRequest = async entry => {
    if (entry.method === 'POST') {
      entered.resolve()
      await release.promise
    }
  }
  first.savePreference(member, true)
  const initialDrain = first.flush()
  await entered.promise
  try {
    second.savePreference(member, false)
    assert.equal(second.deliveryStatus(member), 'pending')
    await second.flush()
    assert.deepEqual(brevo.requests.map(request => request.method), ['GET', 'POST'])
  } finally {
    release.resolve()
    await initialDrain
  }
  assert.equal(second.isSubscribed(member), false)
  assert.equal(second.deliveryStatus(member), 'unsubscribed')
  assert.deepEqual(brevo.requests.map(request => request.method), ['GET', 'POST', 'GET', 'PUT', 'GET'])
  assert.deepEqual(brevo.contacts.get(member.email)?.listIds, [])
})

test('an opt-out before the provider starts a mutation prevents the stale add', async t => {
  const { db, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  verify()
  const newsletter = createNewsletter(db, { provider })
  brevo.beforeRequest = async entry => {
    if (entry.method === 'GET') newsletter.savePreference(member, false)
  }
  newsletter.savePreference(member, true)
  await newsletter.flush()
  assert.deepEqual(brevo.requests.map(request => request.method), ['GET', 'PUT', 'GET'])
  assert.equal(brevo.contacts.has(member.email), false)
})

test('an obsolete failed operation cannot delay a newer choice', async t => {
  const { db, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  verify()
  const newsletter = createNewsletter(db, { provider })
  brevo.beforeRequest = async entry => {
    if (entry.method === 'GET') {
      newsletter.savePreference(member, false)
      return 503
    }
  }
  newsletter.savePreference(member, true)
  await newsletter.flush()
  assert.deepEqual(brevo.requests.map(request => request.method), ['GET', 'PUT', 'GET'])
  assert.equal(brevo.contacts.has(member.email), false)
})

test('verified address replacement removes the old address and requires new consent', async t => {
  const { db, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  verify()
  const newsletter = createNewsletter(db, { provider })
  newsletter.savePreference(member, true)
  await newsletter.flush()

  const replacement = { ...member, email: 'replacement@example.test' }
  db.prepare('UPDATE user SET email = ?, emailVerified = 0 WHERE id = ?').run(replacement.email, member.id)
  assert.throws(() => newsletter.savePreference(replacement, true), /currently verified/)
  await newsletter.flush()
  assert.deepEqual(brevo.contacts.get(member.email)?.listIds, [])
  verify()
  assert.equal(newsletter.isSubscribed(replacement), false)
  assert.throws(() => newsletter.savePreference(member, true), /currently verified/)
  await newsletter.flush()
  assert.equal(brevo.contacts.has(replacement.email), false)
  newsletter.savePreference(replacement, true)
  await newsletter.flush()
  assert.deepEqual(brevo.contacts.get(replacement.email)?.listIds, [pilotList])
})

test('Brevo list mutations preserve other lists and existing marketing suppression', async t => {
  const { db, open, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  const contact = { listIds: [otherList], emailBlacklisted: true, listUnsubscribed: [] }
  brevo.contacts.set(member.email, contact)
  verify()
  const newsletter = createNewsletter(db, { provider })
  newsletter.savePreference(member, true)
  await newsletter.flush()
  assert.equal(newsletter.isSubscribed(member), true)
  db.close()
  const restarted = createNewsletter(open(), { provider })
  assert.equal(restarted.deliveryStatus(member), 'suppressed')
  contact.emailBlacklisted = false
  contact.listUnsubscribed = [pilotList]
  assert.equal(await provider.setSubscribed(member.email, true), 'suppressed')
  assert.deepEqual(brevo.requests.map(request => request.method), ['GET', 'GET'])
  assert.deepEqual(contact.listIds, [otherList])

  contact.listUnsubscribed = []
  await provider.setSubscribed(member.email, true)
  assert.deepEqual(contact.listIds, [otherList, pilotList])
  await provider.setSubscribed(member.email, false)
  await provider.setSubscribed(member.email, false)
  assert.deepEqual(contact.listIds, [otherList])
})

test('Brevo acknowledgment does not settle a choice until contact readback agrees', async t => {
  const { db, open, verify } = fixture(t)
  const { fixture: brevo, provider } = await fakeBrevo(t)
  const contact = { listIds: [otherList], emailBlacklisted: false, listUnsubscribed: [] }
  brevo.contacts.set(member.email, contact)
  let clock = 0
  const options = { provider, now: () => clock }
  verify()
  const newsletter = createNewsletter(db, options)

  brevo.beforeRequest = async ({ method }) => method === 'PUT' ? 204 : undefined
  newsletter.savePreference(member, true)
  await newsletter.flush()
  assert.equal(newsletter.deliveryStatus(member), 'pending')
  assert.deepEqual(contact.listIds, [otherList])

  brevo.beforeRequest = async () => undefined
  clock += 1001
  await newsletter.flush()
  assert.equal(newsletter.deliveryStatus(member), 'subscribed')

  brevo.beforeRequest = async ({ method }) => method === 'PUT' ? 204 : undefined
  newsletter.savePreference(member, false)
  await newsletter.flush()
  assert.equal(newsletter.isSubscribed(member), false)
  assert.equal(newsletter.deliveryStatus(member), 'pending')
  assert.deepEqual(contact.listIds, [otherList, pilotList])

  db.close()
  const restarted = createNewsletter(open(), options)
  assert.equal(restarted.deliveryStatus(member), 'pending')
  clock += 1001
  contact.listIds = [otherList, String(pilotList)]
  await restarted.flush()
  assert.equal(restarted.deliveryStatus(member), 'pending')

  clock += 2001
  contact.listIds = [otherList, pilotList]
  brevo.beforeRequest = async () => undefined
  await restarted.flush()
  assert.equal(restarted.deliveryStatus(member), 'unsubscribed')
  assert.deepEqual(contact.listIds, [otherList])
})
