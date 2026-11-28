import { randomBytes, randomUUID } from 'node:crypto'

const MAX_MEETUPS = 50
const MAX_NOTICES = 100
const EMAIL_ADDRESS = /[^\s@]+@[^\s@]+\.[^\s@]+/u
const RECORD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const INVITE = /^[A-Za-z0-9_-]{32}$/
const UTC_START = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z][A-Za-z0-9_+-]*)*$/

export class MeetupError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'MeetupError'
    this.status = status
  }
}

function plainText(value, label, max) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > max || /\p{Cc}/u.test(text)) {
    throw new MeetupError(400, `Enter ${label} in ${max} characters or fewer.`)
  }
  if (EMAIL_ADDRESS.test(text)) {
    throw new MeetupError(400, 'Remove email addresses from meetup details.')
  }
  return text
}

function schedule({ starts, zone }) {
  const parts = typeof starts === 'string' && UTC_START.exec(starts)
  if (!parts || parts[0] !== starts) throw new MeetupError(400, 'Enter a valid meetup start time in UTC.')
  const [, seconds, fraction = ''] = parts
  const canonical = seconds + '.' + fraction.padEnd(3, '0') + 'Z'
  const date = new Date(canonical)
  if (Number.isNaN(date.valueOf()) || date.toISOString() !== canonical) {
    throw new MeetupError(400, 'Enter a valid meetup start time in UTC.')
  }

  if (typeof zone !== 'string' || zone.length > 100 || !ZONE_NAME.test(zone)) {
    throw new MeetupError(400, 'Choose a valid IANA time zone.')
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    throw new MeetupError(400, 'Choose a valid IANA time zone.')
  }
  return { starts: canonical, zone }
}

function meetupId(value) {
  if (typeof value !== 'string' || !RECORD_ID.test(value)) {
    throw new MeetupError(400, 'Choose a valid meetup.')
  }
  return value
}

function newInvite() {
  return randomBytes(24).toString('base64url')
}

export function createMeetups(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_meetup (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      host TEXT NOT NULL,
      starts TEXT NOT NULL,
      zone TEXT NOT NULL,
      venue TEXT NOT NULL,
      invite TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_meetup_host ON member_meetup (host_id);

    CREATE TABLE IF NOT EXISTS member_meetup_guest (
      meetup_id TEXT NOT NULL REFERENCES member_meetup(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      going INTEGER NOT NULL CHECK (going IN (0, 1)),
      PRIMARY KEY (meetup_id, user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_meetup_guest_user ON member_meetup_guest (user_id);

    CREATE TABLE IF NOT EXISTS member_meetup_notice (
      meetup_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('moved', 'cancelled')),
      starts TEXT NOT NULL,
      zone TEXT NOT NULL,
      PRIMARY KEY (meetup_id, user_id, revision),
      FOREIGN KEY (meetup_id, user_id) REFERENCES member_meetup_guest(meetup_id, user_id)
        ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_meetup_notice_user ON member_meetup_notice (user_id);
  `)

  const meetupsFor = db.prepare(`
    SELECT id, title, host, starts, zone, status, 'host' AS role, revision, venue, invite, 1 AS going,
      (SELECT count(*) FROM member_meetup_guest WHERE meetup_id = meetup.id AND going = 1) AS goingCount
    FROM member_meetup AS meetup WHERE host_id = ?
    UNION ALL
    SELECT id, title, host, starts, zone, status, 'guest' AS role, revision,
      CASE WHEN guest.going THEN venue END AS venue, NULL AS invite, guest.going, NULL AS goingCount
    FROM member_meetup_guest AS guest
    JOIN member_meetup ON id = guest.meetup_id
    WHERE guest.user_id = ?
    ORDER BY starts, id
  `)
  const noticesFor = db.prepare(`
    SELECT notice.meetup_id || ':' || notice.revision AS id,
      meetup.title, notice.starts, notice.zone, notice.kind
    FROM member_meetup_notice AS notice
    JOIN member_meetup AS meetup ON meetup.id = notice.meetup_id
    WHERE notice.user_id = ?
    ORDER BY notice.rowid DESC LIMIT ?
  `)
  const countMeetups = db.prepare(`
    SELECT (SELECT count(*) FROM member_meetup WHERE host_id = ?) +
      (SELECT count(*) FROM member_meetup_guest WHERE user_id = ?) AS count
  `)
  const findInvite = db.prepare(`
    SELECT id, host_id, title, host, starts, zone, status FROM member_meetup WHERE invite = ?
  `)
  const findOwned = db.prepare(`
    SELECT id, starts, zone, status, revision FROM member_meetup WHERE id = ? AND host_id = ?
  `)
  const findGuest = db.prepare('SELECT going FROM member_meetup_guest WHERE meetup_id = ? AND user_id = ?')
  const insertMeetup = db.prepare(`
    INSERT INTO member_meetup (id, host_id, title, host, starts, zone, venue, invite)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const saveGuest = db.prepare(`
    INSERT INTO member_meetup_guest (meetup_id, user_id, going) VALUES (?, ?, 1)
    ON CONFLICT (meetup_id, user_id) DO UPDATE SET going = 1
  `)
  const withdraw = db.prepare('UPDATE member_meetup_guest SET going = 0 WHERE meetup_id = ? AND user_id = ?')
  const rotateInvite = db.prepare('UPDATE member_meetup SET invite = ? WHERE id = ?')
  const updateSchedule = db.prepare(`
    UPDATE member_meetup SET starts = ?, zone = ?, status = ?, revision = revision + 1
    WHERE id = ? AND revision = ?
  `)
  const addNotices = db.prepare(`
    INSERT INTO member_meetup_notice (meetup_id, user_id, revision, kind, starts, zone)
    SELECT meetup_id, user_id, ?, ?, ?, ? FROM member_meetup_guest
    WHERE meetup_id = ? AND going = 1
  `)

  function snapshot(userId) {
    return {
      meetups: meetupsFor.all(userId, userId).map(row => ({ ...row, going: Boolean(row.going) })),
      notices: noticesFor.all(userId, MAX_NOTICES).map(row => ({ ...row })),
    }
  }

  function transaction(begin, work) {
    db.exec(begin)
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function requireInvite(value) {
    const meetup = typeof value === 'string' && INVITE.test(value) && findInvite.get(value)
    if (!meetup) throw new MeetupError(404, 'That meetup invite has expired or is invalid.')
    return meetup
  }

  function requireHost(userId, id) {
    const meetup = findOwned.get(meetupId(id), userId)
    if (!meetup) throw new MeetupError(404, 'Meetup not found.')
    return meetup
  }

  function checkMeetupLimit(userId) {
    if (countMeetups.get(userId, userId).count >= MAX_MEETUPS) {
      throw new MeetupError(409, `You reached the pilot limit of ${MAX_MEETUPS} meetups.`)
    }
  }

  function requireScheduled(meetup) {
    if (meetup.status !== 'scheduled') throw new MeetupError(409, 'This meetup is cancelled.')
  }

  function changeSchedule(userId, input) {
    const meetup = requireHost(userId, input.id)
    if (!Number.isSafeInteger(input.revision) || input.revision < 1) {
      throw new MeetupError(400, 'Choose a valid meetup revision.')
    }
    if (meetup.revision !== input.revision) {
      throw new MeetupError(409, 'This meetup has changed. Refresh and try again.')
    }
    requireScheduled(meetup)

    const cancel = input.action === 'cancel'
    const { starts, zone } = cancel ? meetup : schedule(input)
    if (!cancel && starts === meetup.starts && zone === meetup.zone) return
    updateSchedule.run(starts, zone, cancel ? 'cancelled' : 'scheduled', meetup.id, input.revision)
    addNotices.run(input.revision + 1, cancel ? 'cancelled' : 'moved', starts, zone, meetup.id)
  }

  const actions = {
    create(userId, input) {
      const title = plainText(input.title, 'a title', 120)
      const host = plainText(input.host, 'a host name', 80)
      const venue = plainText(input.venue, 'a venue', 500)
      const { starts, zone } = schedule(input)
      checkMeetupLimit(userId)
      insertMeetup.run(randomUUID(), userId, title, host, starts, zone, venue, newInvite())
    },
    rsvp(userId, input) {
      const meetup = requireInvite(input.invite)
      requireScheduled(meetup)
      if (meetup.host_id === userId) throw new MeetupError(409, 'You’re hosting this meetup. Share the invitation with a guest.')
      if (!findGuest.get(meetup.id, userId)) checkMeetupLimit(userId)
      saveGuest.run(meetup.id, userId)
    },
    leave(userId, input) {
      const id = meetupId(input.id)
      if (withdraw.run(id, userId).changes === 0) throw new MeetupError(404, 'Meetup not found.')
    },
    move: changeSchedule,
    cancel: changeSchedule,
    rotate(userId, input) {
      const meetup = requireHost(userId, input.id)
      rotateInvite.run(newInvite(), meetup.id)
    },
  }

  return {
    view(userId) {
      return transaction('BEGIN', () => snapshot(userId))
    },
    preview(invite) {
      const { title, host, starts, zone, status } = requireInvite(invite)
      return { title, host, starts, zone, status }
    },
    change(userId, input) {
      if (!input || typeof input !== 'object' || typeof input.action !== 'string' || !Object.hasOwn(actions, input.action)) {
        throw new MeetupError(400, 'Choose a valid meetup action.')
      }
      return transaction('BEGIN IMMEDIATE', () => {
        actions[input.action](userId, input)
        return snapshot(userId)
      })
    },
  }
}
