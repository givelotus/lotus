import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createMeetups, MeetupError } from './meetups.mjs'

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

function seedUsers(db) {
  db.exec('CREATE TABLE user (id TEXT PRIMARY KEY) STRICT')
  const add = db.prepare('INSERT INTO user (id) VALUES (?)')
  for (const userId of [hostId, guestId, otherId, outsiderId]) add.run(userId)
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
    venue: create.venue, invite: meeting.invite, going: true, goingCount: 0,
  })
  assert.match(meeting.invite, /^[A-Za-z0-9_-]{32}$/)
  assert.deepEqual(store.preview(meeting.invite), publicFields)
  assert.deepEqual(store.view(guestId), { meetups: [], notices: [] })
  assert.deepEqual(store.change(guestId, { action: 'rsvp', invite: meeting.invite }), {
    meetups: [{ ...meeting, role: 'guest', invite: null, goingCount: null }],
    notices: [],
  })
  assert.deepEqual(store.view(outsiderId), { meetups: [], notices: [] })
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
  assert.deepEqual(store.view(hostId), { meetups: [], notices: [] })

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
  } finally {
    db.close()
  }

  const reopened = new DatabaseSync(file)
  try {
    const store = createMeetups(reopened)
    assert.deepEqual(store.view(guestId), expected)
    assert.equal(store.view(hostId).meetups[0].invite, rotatedInvite)
    assert.equal(store.preview(rotatedInvite).starts, moveTo.starts)
    rejects(404, () => store.preview(oldInvite))
    assert.deepEqual(store.view(outsiderId), { meetups: [], notices: [] })
  } finally {
    reopened.close()
  }
})
