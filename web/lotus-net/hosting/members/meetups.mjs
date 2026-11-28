import { randomBytes, randomUUID } from 'node:crypto'

const MAX_MEETUPS = 50
const MAX_NOTICES = 100
const MAX_INBOX_ITEMS = 40
const MAX_DISCOVERY_LISTINGS = 50
const MAX_REQUESTS_PER_MEETUP = 50
const MAX_REQUESTS_PER_MEMBER = 25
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

function recordId(value, label) {
  if (typeof value !== 'string' || !RECORD_ID.test(value)) {
    throw new MeetupError(400, `Choose a valid ${label}.`)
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

    CREATE TABLE IF NOT EXISTS member_meetup_listing (
      meetup_id TEXT PRIMARY KEY REFERENCES member_meetup(id) ON DELETE CASCADE,
      city TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_meetup_request (
      id TEXT PRIMARY KEY,
      meetup_id TEXT NOT NULL REFERENCES member_meetup(id) ON DELETE CASCADE,
      requester_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
      note TEXT,
      UNIQUE (meetup_id, requester_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_meetup_request_member ON member_meetup_request (requester_id);
    CREATE TABLE IF NOT EXISTS member_meetup_inbox_read (
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      PRIMARY KEY (user_id, item_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_meetup_email_preference (
      user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
      email TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_meetup_email_outbox (
      meetup_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES member_meetup_email_preference(user_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (meetup_id, user_id, revision),
      FOREIGN KEY (meetup_id, user_id, revision)
        REFERENCES member_meetup_notice(meetup_id, user_id, revision) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_meetup_email_outbox_user
      ON member_meetup_email_outbox (user_id, meetup_id);

    CREATE TRIGGER IF NOT EXISTS member_meetup_email_revoke_on_account_change
      AFTER UPDATE OF email, emailVerified ON user
      WHEN OLD.email IS NOT NEW.email OR OLD.emailVerified IS NOT NEW.emailVerified
    BEGIN
      DELETE FROM member_meetup_email_preference WHERE user_id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS member_meetup_email_revoke_on_withdrawal
      AFTER UPDATE OF going ON member_meetup_guest WHEN OLD.going = 1 AND NEW.going = 0
    BEGIN
      DELETE FROM member_meetup_email_outbox WHERE meetup_id = OLD.meetup_id AND user_id = OLD.user_id;
    END;

    CREATE VIEW IF NOT EXISTS member_meetup_email_pending AS
      SELECT draft.meetup_id, draft.user_id, draft.revision, draft.recipient, draft.subject, draft.body
      FROM member_meetup_email_outbox AS draft
      JOIN member_meetup_email_preference AS preference ON preference.user_id = draft.user_id
      JOIN user AS account ON account.id = draft.user_id
      JOIN member_meetup_guest AS guest ON guest.meetup_id = draft.meetup_id AND guest.user_id = draft.user_id
      WHERE account.emailVerified = 1 AND account.email = draft.recipient
        AND preference.email = draft.recipient AND guest.going = 1;
  `)

  const meetupsFor = db.prepare(`
    SELECT id, title, host, starts, zone, status, 'host' AS role, revision, venue, invite, 1 AS going,
      (SELECT count(*) FROM member_meetup_guest WHERE meetup_id = meetup.id AND going = 1) AS goingCount,
      listing.city
    FROM member_meetup AS meetup LEFT JOIN member_meetup_listing AS listing ON listing.meetup_id = meetup.id
    WHERE host_id = ?
    UNION ALL
    SELECT id, title, host, starts, zone, status, 'guest' AS role, revision,
      CASE WHEN guest.going THEN venue END AS venue, NULL AS invite, guest.going, NULL AS goingCount, NULL AS city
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
  const inboxRows = db.prepare(`
    WITH event AS (
      SELECT 'schedule:' || notice.meetup_id || ':' || notice.revision AS id,
        notice.meetup_id AS meetupId, meetup.title, notice.kind, notice.starts, notice.zone,
        1 AS category, notice.rowid AS sequence
      FROM member_meetup_notice AS notice JOIN member_meetup AS meetup ON meetup.id = notice.meetup_id
      WHERE notice.user_id = :member
      UNION ALL
      SELECT 'request:' || request.id, request.meetup_id, meetup.title, 'request', NULL, NULL, 0, request.rowid
      FROM member_meetup_request AS request JOIN member_meetup AS meetup ON meetup.id = request.meetup_id
      WHERE meetup.host_id = :member AND request.status = 'pending' AND meetup.starts > :now
      UNION ALL
      SELECT 'decision:' || request.id, request.meetup_id, meetup.title, request.status, NULL, NULL, 2, request.rowid
      FROM member_meetup_request AS request JOIN member_meetup AS meetup ON meetup.id = request.meetup_id
      WHERE request.requester_id = :member AND request.status != 'pending'
    )
    SELECT event.id, event.meetupId, event.title, event.kind, event.starts, event.zone, receipt.item_id IS NOT NULL AS read
    FROM event LEFT JOIN member_meetup_inbox_read AS receipt ON receipt.user_id = :member AND receipt.item_id = event.id
    WHERE :item IS NULL OR event.id = :item
    ORDER BY read, category, sequence DESC, event.id
    LIMIT :limit
  `)
  const markInboxRead = db.prepare('INSERT OR IGNORE INTO member_meetup_inbox_read (user_id, item_id) VALUES (?, ?)')
  const markInboxUnread = db.prepare('DELETE FROM member_meetup_inbox_read WHERE user_id = ? AND item_id = ?')

  const currentEmail = db.prepare('SELECT email FROM user WHERE id = ? AND emailVerified = 1')
  const optedInEmail = db.prepare('SELECT email FROM member_meetup_email_preference WHERE user_id = ?')
  const optInEmail = db.prepare(`
    INSERT INTO member_meetup_email_preference (user_id, email) VALUES (?, ?)
    ON CONFLICT (user_id) DO NOTHING
  `)
  const optOutEmail = db.prepare('DELETE FROM member_meetup_email_preference WHERE user_id = ?')

  function emailPreference(user) {
    const verified = currentEmail.get(user.id)
    return { enabled: Boolean(verified && verified.email === user.email && optedInEmail.get(user.id)?.email === user.email) }
  }

  function inbox(userId) {
    const rows = inboxRows.all({ member: userId, now: new Date().toISOString(), item: null, limit: MAX_INBOX_ITEMS + 1 })
    return {
      items: rows.slice(0, MAX_INBOX_ITEMS).map(row => ({ ...row, read: Boolean(row.read) })),
      limited: rows.length > MAX_INBOX_ITEMS,
    }
  }

  const discovery = db.prepare(`
    SELECT meetup.id, meetup.title, meetup.host, meetup.starts, meetup.zone, listing.city
    FROM member_meetup_listing AS listing JOIN member_meetup AS meetup ON meetup.id = listing.meetup_id
    WHERE meetup.status = 'scheduled' AND meetup.starts > ?
    ORDER BY meetup.starts, meetup.id LIMIT ?
  `)
  const countListings = db.prepare(`
    SELECT count(*) AS count FROM member_meetup_listing AS listing
    JOIN member_meetup AS meetup ON meetup.id = listing.meetup_id
    WHERE meetup.status = 'scheduled' AND meetup.starts > ?
  `)
  const listingFor = db.prepare(`
    SELECT meetup.id, meetup.host_id FROM member_meetup_listing AS listing
    JOIN member_meetup AS meetup ON meetup.id = listing.meetup_id
    WHERE meetup.id = ? AND meetup.status = 'scheduled' AND meetup.starts > ?
  `)
  const saveListing = db.prepare(`
    INSERT INTO member_meetup_listing (meetup_id, city) VALUES (?, ?)
    ON CONFLICT (meetup_id) DO UPDATE SET city = excluded.city
  `)
  const removeListing = db.prepare('DELETE FROM member_meetup_listing WHERE meetup_id = ?')
  const withdrawRequest = db.prepare(`
    DELETE FROM member_meetup_request WHERE meetup_id = ? AND requester_id = ? AND status = 'pending'
  `)
  const hostedRequests = db.prepare(`
    SELECT id, status, note FROM member_meetup_request WHERE meetup_id = ? ORDER BY rowid
  `)
  const ownRequests = db.prepare(`
    SELECT request.id, request.meetup_id AS meetupId, meetup.title, request.status, request.note
    FROM member_meetup_request AS request JOIN member_meetup AS meetup ON meetup.id = request.meetup_id
    WHERE request.requester_id = ?
    ORDER BY request.rowid DESC
  `)
  const requestByMember = db.prepare(
    'SELECT id FROM member_meetup_request WHERE meetup_id = ? AND requester_id = ?',
  )
  const requestForDecision = db.prepare(
    'SELECT requester_id, status FROM member_meetup_request WHERE meetup_id = ? AND id = ?',
  )
  const requestCounts = db.prepare(`
    SELECT (SELECT count(*) FROM member_meetup_request WHERE meetup_id = ?) AS meetupCount,
      (SELECT count(*) FROM member_meetup_request WHERE requester_id = ?) AS memberCount
  `)
  const addRequest = db.prepare(
    'INSERT INTO member_meetup_request (id, meetup_id, requester_id, note) VALUES (?, ?, ?, ?)',
  )
  const decideRequest = db.prepare('UPDATE member_meetup_request SET status = ? WHERE id = ?')
  const declinePending = db.prepare(`
    UPDATE member_meetup_request SET status = 'declined' WHERE meetup_id = ? AND status = 'pending'
  `)
  const declineOwnPending = db.prepare(`
    UPDATE member_meetup_request SET status = 'declined'
    WHERE meetup_id = ? AND requester_id = ? AND status = 'pending'
  `)
  const countMeetups = db.prepare(`
    SELECT (SELECT count(*) FROM member_meetup WHERE host_id = ?) +
      (SELECT count(*) FROM member_meetup_guest WHERE user_id = ?) AS count
  `)
  const findInvite = db.prepare(`
    SELECT id, host_id, title, host, starts, zone, status FROM member_meetup WHERE invite = ?
  `)
  const findOwned = db.prepare(`
    SELECT id, title, starts, zone, status, revision, venue FROM member_meetup WHERE id = ? AND host_id = ?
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
  // Local inspection uses SELECT from member_meetup_email_pending. No sender
  // consumes it, and reads from the raw outbox do not establish eligibility.
  const addEmailDrafts = db.prepare(`
    INSERT INTO member_meetup_email_outbox (meetup_id, user_id, revision, recipient, subject, body)
    SELECT notice.meetup_id, notice.user_id, notice.revision, preference.email, ?, ?
    FROM member_meetup_notice AS notice
    JOIN member_meetup_email_preference AS preference ON preference.user_id = notice.user_id
    JOIN user AS account ON account.id = notice.user_id
    WHERE notice.meetup_id = ? AND notice.revision = ? AND account.emailVerified = 1 AND account.email = preference.email
  `)

  function snapshot(userId) {
    return {
      meetups: meetupsFor.all(userId, userId).map(row => ({
        ...row,
        going: Boolean(row.going),
        requests: row.role === 'host' ? hostedRequests.all(row.id).map(request => ({ ...request })) : [],
      })),
      notices: noticesFor.all(userId, MAX_NOTICES).map(row => ({ ...row })),
      requests: ownRequests.all(userId).map(row => ({ ...row })),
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
    const meetup = findOwned.get(recordId(id, 'meetup'), userId)
    if (!meetup) throw new MeetupError(404, 'Meetup not found.')
    return meetup
  }

  function checkMeetupLimit(userId) {
    if (countMeetups.get(userId, userId).count >= MAX_MEETUPS) {
      throw new MeetupError(409, `You reached the pilot limit of ${MAX_MEETUPS} meetups.`)
    }
  }

  function unlist(id) {
    removeListing.run(id)
    declinePending.run(id)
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
    const subject = cancel ? 'A Lotus meetup was cancelled' : 'A Lotus meetup moved'
    const details = cancel ? `“${meetup.title}” was cancelled.`
      : `“${meetup.title}” moved to ${new Intl.DateTimeFormat('en', {
        dateStyle: 'long', timeStyle: 'short', timeZone: zone,
      }).format(new Date(starts))} (${zone}).`
    addEmailDrafts.run(subject, details + '\n\nOpen your Lotusia account to see the meetup notice and change your email preferences.',
      meetup.id, input.revision + 1)
    const now = new Date().toISOString()
    if (cancel || starts <= now || meetup.starts <= now) unlist(meetup.id)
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
      const id = recordId(input.id, 'meetup')
      if (withdraw.run(id, userId).changes === 0) throw new MeetupError(404, 'Meetup not found.')
      declineOwnPending.run(id, userId)
    },
    list(userId, input) {
      const meetup = requireHost(userId, input.id)
      if (input.city === '') {
        unlist(meetup.id)
        return
      }

      const city = plainText(input.city, 'a city', 80)
      const normalize = (value) => value.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase()
      if (!/^[\p{L}\p{M}][\p{L}\p{M} .,'’()-]*$/u.test(city) || normalize(city) === normalize(meetup.venue)) {
        throw new MeetupError(400, 'Use a city name or Online. Keep the address or call link in the meeting place field.')
      }
      const now = new Date().toISOString()
      requireScheduled(meetup)
      if (meetup.starts <= now) throw new MeetupError(409, 'Choose an upcoming meetup to list.')
      if (!listingFor.get(meetup.id, now) && countListings.get(now).count >= MAX_DISCOVERY_LISTINGS) {
        throw new MeetupError(409, `The pilot currently lists ${MAX_DISCOVERY_LISTINGS} upcoming meetups.`)
      }
      saveListing.run(meetup.id, city)
    },
    request(userId, input) {
      const id = recordId(input.id, 'meetup')
      const meetup = listingFor.get(id, new Date().toISOString())
      if (!meetup) throw new MeetupError(404, 'Meetup not found.')
      if (meetup.host_id === userId) throw new MeetupError(409, 'You’re hosting this meetup.')
      if (requestByMember.get(id, userId)) return
      if (findGuest.get(id, userId)?.going) throw new MeetupError(409, 'You’re already going to this meetup.')

      const optionalNote = typeof input.note === 'string' ? input.note.trim() : input.note
      const note = optionalNote === undefined || optionalNote === '' ? null : plainText(optionalNote, 'a note', 240)
      const { meetupCount, memberCount } = requestCounts.get(id, userId)
      if (meetupCount >= MAX_REQUESTS_PER_MEETUP) {
        throw new MeetupError(409, `This meetup reached the pilot limit of ${MAX_REQUESTS_PER_MEETUP} requests.`)
      }
      if (memberCount >= MAX_REQUESTS_PER_MEMBER) {
        throw new MeetupError(409, `You reached the pilot limit of ${MAX_REQUESTS_PER_MEMBER} discovery requests.`)
      }
      addRequest.run(randomUUID(), id, userId, note)
    },
    'withdraw-request'(userId, input) {
      const id = recordId(input.id, 'meetup')
      const request = requestByMember.get(id, userId)
      if (!withdrawRequest.run(id, userId).changes) throw new MeetupError(404, 'No pending meetup request was found.')
      const listing = listingFor.get(id, new Date().toISOString())
      if (listing) markInboxUnread.run(listing.host_id, 'request:' + request.id)
    },
    decide(userId, input) {
      const meetup = requireHost(userId, input.id)
      if (typeof input.approved !== 'boolean') throw new MeetupError(400, 'Approve or decline the request.')
      const id = recordId(input.requestId, 'meetup request')
      const request = requestForDecision.get(meetup.id, id)
      if (!request) throw new MeetupError(404, 'Meetup request not found.')
      const status = input.approved ? 'approved' : 'declined'
      if (request.status === status) return
      if (request.status !== 'pending') throw new MeetupError(409, 'This meetup request has already been decided.')
      if (input.approved) {
        if (!listingFor.get(meetup.id, new Date().toISOString())) {
          throw new MeetupError(409, 'This meetup is no longer listed as upcoming.')
        }
        if (!findGuest.get(meetup.id, request.requester_id)) checkMeetupLimit(request.requester_id)
        saveGuest.run(meetup.id, request.requester_id)
      }
      decideRequest.run(status, id)
    },
    move: changeSchedule,
    cancel: changeSchedule,
    rotate(userId, input) {
      const meetup = requireHost(userId, input.id)
      rotateInvite.run(newInvite(), meetup.id)
    },
  }

  return {
    emailPreference,
    changeEmailPreference(user, input) {
      if (typeof input?.enabled !== 'boolean' || Object.keys(input).length !== 1) {
        throw new MeetupError(400, 'Choose whether to receive meetup update emails.')
      }
      return transaction('BEGIN IMMEDIATE', () => {
        if (!user.email || currentEmail.get(user.id)?.email !== user.email) {
          throw new MeetupError(409, 'Verify your current email before changing meetup emails.')
        }
        if (input.enabled) optInEmail.run(user.id, user.email)
        else optOutEmail.run(user.id)
        return emailPreference(user)
      })
    },
    inbox(userId) {
      return inbox(userId)
    },
    changeInbox(userId, input) {
      if (typeof input?.id !== 'string' || input.id.length > 90 || typeof input.read !== 'boolean') {
        throw new MeetupError(400, 'Choose a notification and its read state.')
      }
      return transaction('BEGIN IMMEDIATE', () => {
        if (!inboxRows.get({ member: userId, now: new Date().toISOString(), item: input.id, limit: 1 })) {
          throw new MeetupError(404, 'That notification is no longer in your inbox.')
        }
        const update = input.read ? markInboxRead : markInboxUnread
        update.run(userId, input.id)
        return inbox(userId)
      })
    },
    discover() {
      return discovery.all(new Date().toISOString(), MAX_DISCOVERY_LISTINGS).map(row => ({ ...row }))
    },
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
