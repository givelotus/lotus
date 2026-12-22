import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createMeetups, MeetupError } from './meetups.mjs'
import { createNewsletter } from './newsletter.mjs'

const hostId = 'verified-host-id'
const guestId = 'verified-guest-id'
const otherId = 'verified-other-id'
const outsiderId = 'verified-outsider-id'
const create = {
  action: 'create',
  title: 'November meetup',
  host: 'Lotus organizer',
  starts: '2026-11-30T03:00:00Z',
  zone: 'America/Los_Angeles',
  venue: 'Reserved table 12 at the station',
}
const moveTo = { starts: '2026-12-01T03:30:00.000Z', zone: 'America/Denver' }

function account(id) {
  return { id, email: id + '@example.test' }
}

function seedUsers(db) {
  db.exec('CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL) STRICT')
  const add = db.prepare('INSERT INTO user (id, email, emailVerified) VALUES (?, ?, 1)')
  for (const userId of [hostId, guestId, otherId, outsiderId]) add.run(userId, account(userId).email)
}

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  seedUsers(db)
  return { db, store: createMeetups(db) }
}

function rejects(status, action) {
  assert.throws(action, error => error instanceof MeetupError && error.status === status && error.message.length > 0)
}

test('the invite and role projections hide venue, tokens and account identities', t => {
  const { store } = fixture(t)
  const { meetups: [meeting] } = store.change(hostId, create)
  const publicFields = {
    title: create.title,
    host: create.host,
    starts: '2026-11-30T03:00:00.000Z',
    zone: create.zone,
    status: 'scheduled',
  }
  assert.deepEqual(meeting, {
    ...publicFields, id: meeting.id, role: 'host', revision: 1,
    venue: create.venue, invite: meeting.invite, going: true, goingCount: 0, city: null, requests: [],
  })
  assert.match(meeting.invite, /^[A-Za-z0-9_-]{32}$/)
  assert.deepEqual(store.preview(meeting.invite), publicFields)
  assert.deepEqual(store.view(guestId), { meetups: [], notices: [], requests: [] })
  assert.deepEqual(store.change(guestId, { action: 'rsvp', invite: meeting.invite }), {
    meetups: [{ ...meeting, role: 'guest', invite: null, goingCount: null }],
    notices: [],
    requests: [],
  })
  assert.deepEqual(store.view(outsiderId), { meetups: [], notices: [], requests: [] })
  assert.equal(store.view(hostId).meetups[0].goingCount, 1)

  for (const action of [
    { action: 'rotate', id: meeting.id },
    { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo },
    { action: 'cancel', id: meeting.id, revision: meeting.revision },
  ]) {
    rejects(404, () => store.change(guestId, action))
    rejects(404, () => store.change(outsiderId, action))
  }
  rejects(404, () => store.change(outsiderId, { action: 'leave', id: meeting.id }))
  assert.equal(store.view(guestId).meetups[0].going, true)
})

test('rotation revokes the old invite while preserving existing attendance', t => {
  const { store } = fixture(t)
  const { meetups: [meeting] } = store.change(hostId, create)
  store.change(guestId, { action: 'rsvp', invite: meeting.invite })
  const { meetups: [rotated] } = store.change(hostId, { action: 'rotate', id: meeting.id })
  assert.notEqual(rotated.invite, meeting.invite)
  assert.equal(rotated.revision, meeting.revision)

  for (const invite of [undefined, 'bad code', 'x'.repeat(32), meeting.invite]) {
    rejects(404, () => store.preview(invite))
    rejects(404, () => store.change(otherId, { action: 'rsvp', invite }))
  }
  assert.equal(store.preview(rotated.invite).title, create.title)
  assert.equal(store.view(guestId).meetups[0].venue, create.venue)
  assert.equal(store.change(otherId, { action: 'rsvp', invite: rotated.invite }).meetups[0].going, true)
})

test('schedule changes notify each going guest once and withdrawal hides the venue', t => {
  const { store } = fixture(t)
  const { meetups: [meeting] } = store.change(hostId, create)
  const rsvp = { action: 'rsvp', invite: meeting.invite }
  store.change(guestId, rsvp)
  store.change(guestId, rsvp)
  store.change(otherId, rsvp)

  const move = { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo }
  const movedView = store.change(hostId, move)
  assert.equal(movedView.meetups[0].revision, 2)
  assert.equal(movedView.meetups[0].goingCount, 2)
  assert.deepEqual(movedView.notices, [])
  rejects(409, () => store.change(hostId, move))
  assert.deepEqual(store.change(hostId, { ...move, revision: 2 }), movedView)

  const movedNotice = {
    id: store.view(guestId).notices[0].id,
    title: create.title,
    ...moveTo,
    kind: 'moved',
  }
  assert.deepEqual(store.view(guestId).notices, [movedNotice])
  assert.deepEqual(store.view(otherId).notices, [movedNotice])
  assert.deepEqual(store.view(outsiderId).notices, [])

  const leave = { action: 'leave', id: meeting.id }
  const left = store.change(guestId, leave)
  assert.equal(left.meetups[0].going, false)
  assert.equal(left.meetups[0].venue, null)
  assert.equal(store.view(hostId).meetups[0].goingCount, 1)
  assert.deepEqual(store.change(guestId, leave), left)
  const cancel = { action: 'cancel', id: meeting.id, revision: 2 }
  assert.equal(store.change(hostId, cancel).meetups[0].status, 'cancelled')
  rejects(409, () => store.change(hostId, cancel))
  const otherNotices = store.view(otherId).notices
  assert.equal(otherNotices.length, 2)
  assert.notEqual(otherNotices[0].id, movedNotice.id)
  assert.deepEqual(otherNotices, [{ ...movedNotice, id: otherNotices[0].id, kind: 'cancelled' }, movedNotice])
  assert.deepEqual(store.view(guestId).notices, [movedNotice])
  assert.equal(store.view(guestId).meetups[0].venue, null)
  assert.equal(store.preview(meeting.invite).status, 'cancelled')
  rejects(409, () => store.change(guestId, rsvp))
  rejects(409, () => store.change(outsiderId, rsvp))
})

test('notice failure rolls the entire schedule change back', t => {
  const { db, store } = fixture(t)
  const { meetups: [meeting] } = store.change(hostId, create)
  for (const userId of [guestId, otherId]) store.change(userId, { action: 'rsvp', invite: meeting.invite })
  db.exec(`
    CREATE TRIGGER reject_notice BEFORE INSERT ON member_meetup_notice
    WHEN NEW.user_id = 'verified-other-id'
    BEGIN
      SELECT RAISE(ABORT, 'notice insertion failed');
    END
  `)
  const move = { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo }
  assert.throws(() => store.change(hostId, move), /notice insertion failed/)
  assert.deepEqual(store.view(hostId).meetups, [{ ...meeting, goingCount: 2 }])
  for (const userId of [guestId, otherId]) assert.deepEqual(store.view(userId).notices, [])

  db.exec('DROP TRIGGER reject_notice')
  assert.equal(store.change(hostId, move).meetups[0].revision, 2)
  for (const userId of [guestId, otherId]) assert.equal(store.view(userId).notices.length, 1)
})

test('start times, input bounds and account meetup limits are checked', t => {
  const { store } = fixture(t)
  for (const override of [
    { title: 'x'.repeat(121) },
    { host: 'person@example.org' },
    { venue: '' },
    { starts: '2026-02-29T03:00:00Z' },
    { starts: '2026-11-30T03:00:00-08:00' },
    { starts: '2026-11-30T03:00:00Z\n' },
    { zone: 'America/Unknown' },
    { zone: '+03:00' },
  ]) rejects(400, () => store.change(hostId, { ...create, ...override }))
  assert.deepEqual(store.view(hostId), { meetups: [], notices: [], requests: [] })

  const { meetups: [meeting] } = store.change(hostId, create)
  for (let i = 0; i < 50; i += 1) store.change(guestId, create)
  rejects(409, () => store.change(guestId, create))
  rejects(409, () => store.change(guestId, { action: 'rsvp', invite: meeting.invite }))
  assert.equal(store.view(guestId).meetups.length, 50)
})

test('current invites, private attendance and revision notices survive restart', t => {
  const folder = mkdtempSync(join(tmpdir(), 'lotus-meetups-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'member.sqlite')
  let expected
  let rotatedInvite
  let oldInvite
  const db = new DatabaseSync(file)
  try {
    seedUsers(db)
    const store = createMeetups(db)
    const { meetups: [meeting] } = store.change(hostId, create)
    oldInvite = meeting.invite
    store.change(guestId, { action: 'rsvp', invite: oldInvite })
    store.change(hostId, { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo })
    const { meetups: [rotated] } = store.change(hostId, { action: 'rotate', id: meeting.id })
    rotatedInvite = rotated.invite
    expected = store.view(guestId)
    // Reopen a database with the pre-discovery pilot schema.
    db.exec('DROP TABLE member_meetup_request; DROP TABLE member_meetup_listing;')
  } finally {
    db.close()
  }

  const reopened = new DatabaseSync(file)
  try {
    const store = createMeetups(reopened)
    assert.deepEqual(store.view(guestId), expected)
    assert.deepEqual(store.discover(), [])
    assert.equal(store.view(hostId).meetups[0].invite, rotatedInvite)
    assert.equal(store.preview(rotatedInvite).starts, moveTo.starts)
    rejects(404, () => store.preview(oldInvite))
    assert.deepEqual(store.view(outsiderId), { meetups: [], notices: [], requests: [] })
  } finally {
    reopened.close()
  }
})

const future = { ...create, starts: '2099-11-30T03:00:00.000Z' }
const past = '2000-11-30T03:00:00.000Z'
const city = 'San Francisco'

function list(store, ownerId = hostId, values = future) {
  const prior = new Set(store.view(ownerId).meetups.map(meetup => meetup.id))
  const meeting = store.change(ownerId, values).meetups.find(meetup => !prior.has(meetup.id))
  store.change(ownerId, { action: 'list', id: meeting.id, city })
  return meeting
}

test('discovery includes only opted-in upcoming meetups and exposes city instead of venue', t => {
  const { db, store } = fixture(t)
  const { meetups: [privateMeeting] } = store.change(hostId, future)
  assert.deepEqual(store.discover(), [])
  assert.deepEqual(store.view(outsiderId), { meetups: [], notices: [], requests: [] })
  rejects(404, () => store.change(outsiderId, { action: 'request', id: privateMeeting.id }))
  rejects(404, () => store.change(outsiderId, { action: 'list', id: privateMeeting.id, city }))
  for (const invalid of ['x'.repeat(81), 'city@example.org', '24 Valley Street', 'https://meet.example/room', future.venue]) {
    rejects(400, () => store.change(hostId, { action: 'list', id: privateMeeting.id, city: invalid }))
  }

  const listed = list(store)
  const expired = list(store)
  const { requests: [expiredRequest] } = store.change(guestId, { action: 'request', id: expired.id })
  db.prepare('UPDATE member_meetup SET starts = ? WHERE id = ?').run(past, expired.id)
  const cancelled = list(store)
  store.change(hostId, { action: 'cancel', id: cancelled.id, revision: cancelled.revision })
  assert.deepEqual(store.discover(), [{
    id: listed.id, title: future.title, host: future.host, starts: future.starts, zone: future.zone, city,
  }])
  assert.deepEqual(store.preview(listed.invite), {
    title: future.title, host: future.host, starts: future.starts, zone: future.zone, status: 'scheduled',
  })
  rejects(409, () => store.change(hostId, { action: 'request', id: listed.id }))
  rejects(404, () => store.change(outsiderId, { action: 'request', id: expired.id }))
  rejects(404, () => store.change(outsiderId, { action: 'request', id: cancelled.id }))
  rejects(409, () => store.change(hostId, { action: 'list', id: expired.id, city }))
  rejects(409, () => store.change(hostId, {
    action: 'decide', id: expired.id, requestId: expiredRequest.id, approved: true,
  }))
  assert.deepEqual(store.view(guestId).meetups, [])

  store.change(hostId, { action: 'move', id: expired.id, revision: expired.revision,
    starts: future.starts, zone: future.zone })
  assert.equal(store.view(hostId).meetups.find(item => item.id === expired.id).city, null)
  assert.equal(store.view(guestId).requests[0].status, 'declined')
  assert.deepEqual(store.discover().map(item => item.id), [listed.id])
})

test('requests are private and only a host approval grants attendance and venue access', t => {
  const { db, store } = fixture(t)
  const meeting = list(store)
  const ask = { action: 'request', id: meeting.id }
  for (const note of ['x'.repeat(241), 'person@example.org']) {
    rejects(400, () => store.change(guestId, { ...ask, note }))
  }
  const note = 'I am nearby and new to Lotus.'
  const withdrawn = { action: 'withdraw-request', id: meeting.id }
  const firstRequest = store.change(guestId, { ...ask, note }).requests[0]
  rejects(404, () => store.change(outsiderId, withdrawn))
  assert.deepEqual(store.change(guestId, withdrawn).requests, [])
  rejects(404, () => store.change(hostId, { action: 'decide', id: meeting.id, requestId: firstRequest.id, approved: true }))
  const { requests: [pending], meetups } = store.change(guestId, { ...ask, note })
  assert.deepEqual(meetups, [])
  assert.deepEqual(pending, { id: pending.id, meetupId: meeting.id, title: future.title, status: 'pending', note })
  assert.deepEqual(store.change(guestId, { ...ask, note: 'Something else' }).requests, [pending])
  assert.deepEqual(store.view(outsiderId), { meetups: [], notices: [], requests: [] })
  const hosted = () => store.view(hostId).meetups.find(item => item.id === meeting.id)
  assert.deepEqual(hosted().requests, [{ id: pending.id, status: 'pending', note }])
  assert.equal(hosted().goingCount, 0)
  const { requests: [otherRequest] } = store.change(otherId, ask)
  assert.equal(otherRequest.note, null)

  const decide = { action: 'decide', id: meeting.id, requestId: pending.id, approved: true }
  rejects(404, () => store.change(guestId, decide))
  const unrelated = list(store)
  rejects(404, () => store.change(hostId, { ...decide, id: unrelated.id }))
  rejects(400, () => store.change(hostId, { ...decide, approved: 'true' }))
  db.exec(`
    CREATE TRIGGER reject_approval BEFORE UPDATE ON member_meetup_request
    WHEN NEW.status = 'approved'
    BEGIN
      SELECT RAISE(ABORT, 'approval failed');
    END
  `)
  assert.throws(() => store.change(hostId, decide), /approval failed/)
  assert.deepEqual(store.view(guestId).meetups, [])
  assert.deepEqual(store.view(guestId).requests, [pending])
  db.exec('DROP TRIGGER reject_approval')

  store.change(hostId, decide)
  assert.equal(hosted().goingCount, 1)
  assert.deepEqual(store.view(guestId).requests, [{ ...pending, status: 'approved' }])
  const [attending] = store.view(guestId).meetups
  assert.equal(attending.going, true)
  assert.equal(attending.venue, future.venue)
  assert.equal(attending.city, null)
  assert.equal(attending.invite, null)
  assert.deepEqual(attending.requests, [])

  store.change(hostId, { ...decide, requestId: otherRequest.id, approved: false })
  assert.deepEqual(store.view(otherId), {
    meetups: [], notices: [], requests: [{ ...otherRequest, status: 'declined' }],
  })
  rejects(409, () => store.change(hostId, { ...decide, requestId: otherRequest.id }))
  rejects(404, () => store.change(guestId, withdrawn))
  const left = store.change(guestId, { action: 'leave', id: meeting.id })
  assert.equal(left.meetups[0].venue, null)
  assert.equal(left.meetups[0].going, false)
  assert.deepEqual(store.change(guestId, ask), left)
  store.change(hostId, decide)
  assert.deepEqual(store.view(guestId), left)
  assert.equal(hosted().goingCount, 0)
})

test('unlisting and cancellation close pending requests without changing invite attendance', t => {
  const { store } = fixture(t)
  for (const close of ['list', 'cancel']) {
    const meeting = list(store)
    store.change(guestId, { action: 'rsvp', invite: meeting.invite })
    const { requests: [request] } = store.change(otherId, { action: 'request', id: meeting.id })
    store.change(hostId, { action: close, id: meeting.id, city: '', revision: meeting.revision })
    assert.equal(store.discover().length, 0)
    assert.equal(store.preview(meeting.invite).status, close === 'cancel' ? 'cancelled' : 'scheduled')
    assert.equal(store.view(guestId).meetups.find(item => item.id === meeting.id).venue, future.venue)
    assert.equal(store.view(otherId).requests[0].status, 'declined')
    rejects(409, () => store.change(hostId, {
      action: 'decide', id: meeting.id, requestId: request.id, approved: true,
    }))
    rejects(404, () => store.change(otherId, { action: 'request', id: meeting.id }))
  }
  assert.deepEqual(store.view(otherId).meetups, [])
})

test('discovery listings and requester and meetup request histories are bounded', t => {
  const { db, store } = fixture(t)
  const [first, ...rest] = Array.from({ length: 50 }, () => list(store))
  const { meetups: [extra] } = store.change(otherId, future)
  rejects(409, () => store.change(otherId, { action: 'list', id: extra.id, city }))
  assert.equal(store.discover().length, 50)

  for (const meeting of rest.slice(0, 25)) store.change(guestId, { action: 'request', id: meeting.id })
  rejects(409, () => store.change(guestId, { action: 'request', id: first.id }))
  assert.equal(store.change(guestId, { action: 'request', id: rest[0].id }).requests.length, 25)

  const add = db.prepare('INSERT INTO user (id, email, emailVerified) VALUES (?, ?, 1)')
  for (let i = 0; i < 50; i += 1) {
    const userId = 'requester-' + i
    add.run(userId, account(userId).email)
    store.change(userId, { action: 'request', id: first.id })
  }
  rejects(409, () => store.change(outsiderId, { action: 'request', id: first.id }))
  assert.equal(store.view(hostId).meetups.find(item => item.id === first.id).requests.length, 50)

  store.change(hostId, { action: 'list', id: first.id, city: '' })
  store.change(otherId, { action: 'list', id: extra.id, city })
  assert.equal(store.discover().length, 50)
})

test('discovery listings and private requests persist across a database restart', t => {
  const folder = mkdtempSync(join(tmpdir(), 'lotus-discovery-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'member.sqlite')
  const db = new DatabaseSync(file)
  let expected
  try {
    seedUsers(db)
    const store = createMeetups(db)
    const meeting = list(store)
    const ask = { action: 'request', id: meeting.id, note: 'Would like to join.' }
    const { requests: [request] } = store.change(guestId, ask)
    store.change(hostId, { action: 'decide', id: meeting.id, requestId: request.id, approved: true })
    store.change(otherId, ask)
    const [decision] = store.inbox(guestId).items
    const readInbox = store.changeInbox(guestId, { id: decision.id, read: true })
    assert.equal(readInbox.items[0].read, true)
    expected = {
      readInbox,
      discovery: store.discover(),
      host: store.view(hostId),
      approved: store.view(guestId),
      pending: store.view(otherId),
    }
  } finally {
    db.close()
  }

  const reopened = new DatabaseSync(file)
  try {
    const store = createMeetups(reopened)
    assert.deepEqual(store.discover(), expected.discovery)
    assert.deepEqual(store.view(hostId), expected.host)
    assert.deepEqual(store.inbox(guestId), expected.readInbox)
    assert.deepEqual(store.view(guestId), expected.approved)
    assert.deepEqual(store.view(otherId), expected.pending)
  } finally {
    reopened.close()
  }
})

test('the meetup inbox scopes request decisions and read state to the right member', t => {
  const { db, store } = fixture(t)
  const future = new Date(Date.now() + 5 * 86_400_000).toISOString()
  const [meeting] = store.change(hostId, { ...create, starts: future }).meetups
  const send = (member) => store.change(member, { action: 'request', id: meeting.id, note: 'Private note' })
  store.change(hostId, { action: 'list', id: meeting.id, city: 'Oakland' })
  send(guestId)
  send(guestId)
  assert.deepEqual(store.inbox(guestId).items, [])
  assert.deepEqual(store.inbox(outsiderId).items, [])
  const [hostNotice] = store.inbox(hostId).items
  assert.equal(hostNotice.kind, 'request')
  assert.deepEqual(Object.keys(hostNotice).sort(), ['id', 'kind', 'meetupId', 'read', 'starts', 'title', 'zone'])
  rejects(404, () => store.changeInbox(guestId, { id: hostNotice.id, read: true }))
  assert.equal(store.changeInbox(hostId, { id: hostNotice.id, read: true }).items[0].read, true)
  assert.equal(store.changeInbox(hostId, { id: hostNotice.id, read: false }).items[0].read, false)

  const [request] = store.view(hostId).meetups[0].requests
  const approve = () => store.change(hostId, { action: 'decide', id: meeting.id, requestId: request.id, approved: true })
  approve()
  approve()
  assert.deepEqual(store.inbox(hostId).items, [])
  const [decision] = store.inbox(guestId).items
  assert.equal(decision.kind, 'approved')
  rejects(404, () => store.changeInbox(hostId, { id: decision.id, read: true }))
  store.changeInbox(guestId, { id: decision.id, read: true })
  assert.equal(createMeetups(db).inbox(guestId).items[0].read, true)
  assert.equal(store.view(guestId).meetups[0].venue, create.venue)

  send(otherId)
  store.change(hostId, { action: 'cancel', id: meeting.id, revision: meeting.revision })
  assert.deepEqual(store.inbox(otherId).items.map(item => item.kind), ['declined'])
  assert.deepEqual(store.inbox(guestId).items.map(item => [item.kind, item.read]), [['cancelled', false], ['approved', true]])
  assert.deepEqual(store.inbox(hostId).items, [])
  assert.deepEqual(store.inbox(outsiderId).items, [])
})

test('an inbox update stays idempotent after the item moves outside the visible limit', t => {
  const { store } = fixture(t)
  const [meeting] = store.change(hostId, create).meetups
  store.change(guestId, { action: 'rsvp', invite: meeting.invite })
  for (let index = 1; index <= 41; index++) {
    const starts = new Date(Date.parse(meeting.starts) + index * 60_000).toISOString()
    store.change(hostId, { action: 'move', id: meeting.id, revision: index, starts, zone: meeting.zone })
  }
  const initial = store.inbox(guestId)
  assert.equal(initial.items.length, 40)
  assert.equal(initial.limited, true)
  const { id } = initial.items[0]
  const markRead = { id, read: true }
  assert.ok(!store.changeInbox(guestId, markRead).items.some(item => item.id === id))
  assert.ok(!store.changeInbox(guestId, markRead).items.some(item => item.id === id))
  rejects(404, () => store.changeInbox(outsiderId, markRead))
  assert.equal(store.changeInbox(guestId, { id, read: false }).items[0].id, id)
})

function pendingMeetupEmails(db) {
  return db.prepare('SELECT * FROM member_meetup_email_pending ORDER BY revision, user_id').all()
    .map(row => ({ ...row }))
}

test('meetup drafts require separate consent and include only the going guest’s schedule change', t => {
  const { db, store } = fixture(t)
  const newsletter = createNewsletter(db)
  const guest = account(guestId)
  const other = account(otherId)
  const outsider = account(outsiderId)
  const host = account(hostId)
  assert.deepEqual(store.emailPreference(guest), { enabled: false })
  newsletter.savePreference(other, true)
  assert.deepEqual(store.emailPreference(other), { enabled: false })
  assert.deepEqual(store.changeEmailPreference(guest, { enabled: true }), { enabled: true })
  assert.deepEqual(store.changeEmailPreference(guest, { enabled: true }), { enabled: true })
  assert.equal(newsletter.isSubscribed(guest), false)
  rejects(400, () => store.changeEmailPreference(guest, { enabled: true, userId: otherId }))
  rejects(409, () => store.changeEmailPreference({ id: guestId, email: other.email }, { enabled: true }))
  store.changeEmailPreference(outsider, { enabled: true })
  store.changeEmailPreference(host, { enabled: true })

  const [meeting] = store.change(hostId, create).meetups
  for (const id of [guestId, otherId]) store.change(id, { action: 'rsvp', invite: meeting.invite })
  const move = { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo }
  assert.deepEqual(pendingMeetupEmails(db), [])
  rejects(404, () => store.change(guestId, move))
  store.change(hostId, move)
  rejects(409, () => store.change(hostId, move))
  const [moved] = pendingMeetupEmails(db)
  assert.deepEqual(Object.keys(moved).sort(), ['body', 'meetup_id', 'recipient', 'revision', 'subject', 'user_id'])
  assert.equal(pendingMeetupEmails(db).length, 1)
  assert.equal(moved.user_id, guestId)
  assert.equal(moved.recipient, guest.email)
  assert.equal(moved.meetup_id, meeting.id)
  assert.equal(moved.revision, 2)
  assert.equal(moved.subject, 'A Lotus meetup moved')
  assert.match(moved.body, /“November meetup” moved to .*America\/Denver/)
  assert.match(moved.body, /Open your Lotusia account/)
  for (const omitted of [meeting.invite, meeting.venue, other.email, outsider.email, host.email]) {
    assert.ok(!moved.body.includes(omitted) && !moved.subject.includes(omitted))
  }
  assert.equal(store.inbox(otherId).items[0].kind, 'moved')

  store.change(hostId, { action: 'cancel', id: meeting.id, revision: 2 })
  const drafts = pendingMeetupEmails(db)
  assert.deepEqual(drafts.map(({ revision, subject }) => [revision, subject]), [
    [2, 'A Lotus meetup moved'], [3, 'A Lotus meetup was cancelled'],
  ])
  assert.match(drafts[1].body, /“November meetup” was cancelled/)
  assert.equal(newsletter.isSubscribed(other), true)
})

test('drafts persist across reopen and opt-out, account changes, or withdrawal revoke them', t => {
  const folder = mkdtempSync(join(tmpdir(), 'lotus-meetup-email-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'members.sqlite')
  let db = new DatabaseSync(path)
  t.after(() => db.close())
  seedUsers(db)
  let store = createMeetups(db)
  const guest = account(guestId)
  const other = account(otherId)
  const third = account(outsiderId)
  const optIn = (user) => store.changeEmailPreference(user, { enabled: true })
  const [meeting] = store.change(hostId, create).meetups
  for (const user of [guest, other, third]) {
    optIn(user)
    store.change(user.id, { action: 'rsvp', invite: meeting.invite })
  }
  store.change(hostId, { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo })
  const beforeRestart = pendingMeetupEmails(db)
  assert.equal(beforeRestart.length, 3)
  db.close()
  db = new DatabaseSync(path)
  store = createMeetups(db)
  assert.deepEqual(pendingMeetupEmails(db), beforeRestart)
  assert.deepEqual(store.emailPreference(guest), { enabled: true })

  assert.deepEqual(store.changeEmailPreference(guest, { enabled: false }), { enabled: false })
  optIn(guest)
  assert.ok(pendingMeetupEmails(db).every(row => row.user_id !== guestId))
  assert.equal(store.inbox(guestId).items[0].kind, 'moved')

  db.prepare('UPDATE user SET email = ? WHERE id = ?').run('changed@example.test', otherId)
  assert.deepEqual(store.emailPreference({ ...other, email: 'changed@example.test' }), { enabled: false })
  rejects(409, () => optIn(other))
  db.prepare('UPDATE user SET email = ? WHERE id = ?').run(other.email, otherId)
  assert.deepEqual(store.emailPreference(other), { enabled: false })

  db.prepare('UPDATE user SET emailVerified = 0 WHERE id = ?').run(third.id)
  rejects(409, () => optIn(third))
  db.prepare('UPDATE user SET emailVerified = 1 WHERE id = ?').run(third.id)
  assert.deepEqual(store.emailPreference(third), { enabled: false })
  assert.deepEqual(pendingMeetupEmails(db), [])
  assert.equal(db.prepare('SELECT count(*) AS count FROM member_meetup_email_outbox').get().count, 0)

  store.change(hostId, { action: 'move', id: meeting.id, revision: 2, starts: create.starts, zone: create.zone })
  assert.deepEqual(pendingMeetupEmails(db).map(row => row.user_id), [guestId])
  store.change(guestId, { action: 'leave', id: meeting.id })
  store.change(guestId, { action: 'rsvp', invite: meeting.invite })
  assert.deepEqual(pendingMeetupEmails(db), [])
  assert.deepEqual(store.emailPreference(guest), { enabled: true })
  store.change(hostId, { action: 'cancel', id: meeting.id, revision: 3 })
  assert.deepEqual(pendingMeetupEmails(db).map(row => [row.recipient, row.revision]), [[guest.email, 4]])
})

test('draft insertion failure rolls back the meetup revision and its in-account notice', t => {
  const { db, store } = fixture(t)
  const [meeting] = store.change(hostId, create).meetups
  store.changeEmailPreference(account(guestId), { enabled: true })
  store.change(guestId, { action: 'rsvp', invite: meeting.invite })
  db.exec(`CREATE TEMP TRIGGER draft_failure BEFORE INSERT ON member_meetup_email_outbox
    BEGIN SELECT RAISE(ABORT, 'Draft unavailable'); END;`)
  const move = { action: 'move', id: meeting.id, revision: meeting.revision, ...moveTo }
  assert.throws(() => store.change(hostId, move), /Draft unavailable/)
  assert.equal(store.view(hostId).meetups[0].revision, meeting.revision)
  assert.deepEqual(store.inbox(guestId).items, [])
  assert.deepEqual(pendingMeetupEmails(db), [])
  db.exec('DROP TRIGGER draft_failure')
  store.change(hostId, move)
  assert.equal(store.inbox(guestId).items.length, 1)
  assert.equal(pendingMeetupEmails(db).length, 1)
})
