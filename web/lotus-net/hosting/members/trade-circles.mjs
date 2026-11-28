import { randomBytes, randomUUID } from 'node:crypto'
import registry from '../../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' }
import { decodeTyped, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const MAX_CIRCLES = 10
const MAX_MEMBERS = 25
const MAX_LISTINGS = 50
const MAX_REPORTS_PER_MEMBER = 25
const REPORT_REASONS = new Set(['misleading', 'private-info', 'spam', 'other'])
const EMAIL_ADDRESS = /[^\s@]+@[^\s@]+\.[^\s@]+/u
const paymentProfileId = registry.active_profiles.regtest
const paymentProfile = registry.profiles[paymentProfileId]

export class TradeCircleError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'TradeCircleError'
    this.status = status
  }
}

function plainText(value, label, max, multiline = false) {
  if (typeof value !== 'string') throw new TradeCircleError(400, `Enter ${label}.`)
  const normalized = value.replace(/\r\n/g, '\n').trim()
  const checked = multiline ? normalized.replace(/[\n\t]/g, '') : normalized
  if (!normalized || normalized.length > max || /\p{Cc}/u.test(checked)) {
    throw new TradeCircleError(400, `Enter ${label} in ${max} characters or fewer.`)
  }
  if (EMAIL_ADDRESS.test(normalized)) {
    throw new TradeCircleError(400, 'Remove email addresses from trade circle text.')
  }
  return normalized
}

function xpiPrice(value = '') {
  if (value === '') return value
  const parts = typeof value === 'string' && value.trim() === value
    ? /^(0|[1-9][0-9]{0,14})(?:\.([0-9]{1,6}))?$/.exec(value) : null
  if (!parts) {
    throw new TradeCircleError(400, 'Enter a nonnegative XPI price with up to six decimal places, or leave it blank.')
  }
  const [, whole, fraction = ''] = parts
  return whole + '.' + fraction.padEnd(6, '0')
}

function recordId(value, label) {
  if (typeof value !== 'string' || value.length !== 36
      || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw new TradeCircleError(400, `Choose a valid ${label}.`)
  }
  return value
}

function newInvite() {
  return randomBytes(24).toString('base64url')
}

function receivingAddress(value) {
  if (typeof value === 'string' && paymentProfile?.rpc_network === 'regtest') {
    const address = value.trim()
    try {
      if (decodeTyped(address, paymentProfile.native_address_hrp).type === 1) return address.toLowerCase()
    } catch (error) {
      if (!(error instanceof XpiAddrError)) throw error
    }
  }
  throw new TradeCircleError(400, 'Enter a Vase receiving address from private regtest.')
}

export function createTradeCircles(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_trade_circle (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      invite TEXT NOT NULL UNIQUE,
      paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_trade_membership (
      circle_id TEXT NOT NULL REFERENCES member_trade_circle(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      PRIMARY KEY (circle_id, user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_trade_membership_user
      ON member_trade_membership (user_id);
    CREATE TABLE IF NOT EXISTS member_trade_access (
      circle_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      member_ref TEXT NOT NULL UNIQUE DEFAULT (hex(randomblob(6))),
      suspended INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1)),
      PRIMARY KEY (circle_id, user_id),
      FOREIGN KEY (circle_id, user_id) REFERENCES member_trade_membership(circle_id, user_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_trade_access_user ON member_trade_access (user_id);
    CREATE TRIGGER IF NOT EXISTS member_trade_access_on_join
    AFTER INSERT ON member_trade_membership BEGIN
      INSERT INTO member_trade_access (circle_id, user_id) VALUES (NEW.circle_id, NEW.user_id);
    END;
    INSERT INTO member_trade_access (circle_id, user_id)
      SELECT membership.circle_id, membership.user_id FROM member_trade_membership AS membership
      WHERE NOT EXISTS (
        SELECT 1 FROM member_trade_access AS access
        WHERE access.circle_id = membership.circle_id AND access.user_id = membership.user_id
      );
    CREATE TABLE IF NOT EXISTS member_trade_listing (
      id TEXT PRIMARY KEY,
      circle_id TEXT NOT NULL REFERENCES member_trade_circle(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('offer', 'wanted')),
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      price TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_trade_listing_circle
      ON member_trade_listing (circle_id);
    CREATE TABLE IF NOT EXISTS member_trade_response (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL REFERENCES member_trade_listing(id) ON DELETE CASCADE,
      responder_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      note TEXT NOT NULL,
      reply TEXT,
      UNIQUE (listing_id, responder_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_trade_payment_address (
      response_id TEXT PRIMARY KEY REFERENCES member_trade_response(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL,
      address TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '',
      transaction_id TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_trade_report (
      id TEXT PRIMARY KEY,
      circle_id TEXT NOT NULL REFERENCES member_trade_circle(id) ON DELETE CASCADE,
      listing_id TEXT NOT NULL,
      reporter_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK (reason IN ('misleading', 'private-info', 'spam', 'other')),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'kept', 'removed')),
      UNIQUE (listing_id, reporter_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_trade_report_circle ON member_trade_report(circle_id, status);
    CREATE INDEX IF NOT EXISTS member_trade_report_reporter ON member_trade_report(reporter_id, circle_id);
    CREATE TRIGGER IF NOT EXISTS member_trade_report_on_listing_delete
    AFTER DELETE ON member_trade_listing BEGIN
      UPDATE member_trade_report SET status = 'removed'
      WHERE circle_id = OLD.circle_id AND listing_id = OLD.id AND status = 'open';
    END;
  `)
  const listingColumns = db.prepare('PRAGMA table_info(member_trade_listing)').all()
  if (!listingColumns.some(({ name }) => name === 'closed')) {
    db.exec('ALTER TABLE member_trade_listing ADD COLUMN closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1))')
  }
  const responseColumns = db.prepare('PRAGMA table_info(member_trade_response)').all()
  if (!responseColumns.some(({ name }) => name === 'address_epoch')) {
    db.exec('ALTER TABLE member_trade_response ADD COLUMN address_epoch INTEGER NOT NULL DEFAULT 0 CHECK (address_epoch >= 0)')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const paymentColumns = db.prepare('PRAGMA table_info(member_trade_payment_address)').all()
    if (!paymentColumns.some(({ name }) => name === 'version')) {
      db.exec(`
        ALTER TABLE member_trade_payment_address ADD COLUMN version TEXT NOT NULL DEFAULT '';
        UPDATE member_trade_payment_address SET version = hex(randomblob(16));
      `)
    }
    if (!paymentColumns.some(({ name }) => name === 'transaction_id')) {
      db.exec('ALTER TABLE member_trade_payment_address ADD COLUMN transaction_id TEXT')
    }
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS member_trade_payment_version_on_insert
      AFTER INSERT ON member_trade_payment_address WHEN NEW.version = '' BEGIN
        UPDATE member_trade_payment_address SET version = hex(randomblob(16)) WHERE response_id = NEW.response_id;
      END;
      CREATE TRIGGER IF NOT EXISTS member_trade_payment_version_on_address_change
      AFTER UPDATE OF address, profile_id ON member_trade_payment_address
      WHEN OLD.address != NEW.address OR OLD.profile_id != NEW.profile_id BEGIN
        UPDATE member_trade_payment_address SET version = hex(randomblob(16)), transaction_id = NULL
        WHERE response_id = NEW.response_id;
      END;
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const circlesFor = db.prepare(`
    SELECT circle.id, circle.name, circle.paused,
      CASE WHEN circle.owner_id = membership.user_id THEN 'owner' ELSE 'member' END AS role,
      CASE WHEN circle.owner_id = membership.user_id THEN circle.invite END AS invite
    FROM member_trade_access AS membership
    JOIN member_trade_circle AS circle ON circle.id = membership.circle_id
    WHERE membership.user_id = ? AND membership.suspended = 0
    ORDER BY circle.rowid
  `)
  const listingsFor = db.prepare(`
    SELECT listing.id, kind, title, details, price, closed, author_id = ? AS mine, access.member_ref AS authorRef
    FROM member_trade_listing AS listing
    JOIN member_trade_access AS access ON access.circle_id = listing.circle_id AND access.user_id = listing.author_id
    WHERE listing.circle_id = ? ORDER BY listing.rowid DESC
  `)
  const responsesFor = db.prepare(`
    SELECT listing_id, response.id, note, reply, responder_id = ? AS mine, payment.address AS receivingAddress,
      access.member_ref AS responderRef, access.suspended, response.address_epoch AS addressEpoch,
      payment.version AS paymentVersion, payment.transaction_id AS transactionId,
      CASE listing.kind WHEN 'offer' THEN listing.author_id = ? ELSE responder_id = ? END AS seller
    FROM member_trade_response AS response
    JOIN member_trade_listing AS listing ON listing.id = response.listing_id
    JOIN member_trade_access AS access ON access.circle_id = listing.circle_id AND access.user_id = response.responder_id
    LEFT JOIN member_trade_payment_address AS payment
      ON payment.response_id = response.id AND payment.profile_id = ? AND listing.closed = 0
    WHERE listing.circle_id = ? AND (listing.author_id = ? OR response.responder_id = ?)
    ORDER BY response.rowid
  `)
  const queuedReports = db.prepare(`
    SELECT report.id, report.listing_id AS listingId, listing.title, report.reason
    FROM member_trade_report AS report JOIN member_trade_listing AS listing ON listing.id = report.listing_id
    WHERE report.circle_id = ? AND report.status = 'open'
    ORDER BY report.rowid
  `)
  const memberReports = db.prepare(`
    SELECT report.id, report.listing_id AS listingId, listing.title, report.reason, report.status
    FROM member_trade_report AS report
    LEFT JOIN member_trade_listing AS listing ON listing.id = report.listing_id
    WHERE report.circle_id = ? AND report.reporter_id = ?
    ORDER BY report.rowid DESC
  `)
  const existingReport = db.prepare('SELECT id FROM member_trade_report WHERE circle_id = ? AND listing_id = ? AND reporter_id = ?')
  const countReports = db.prepare('SELECT count(*) AS count FROM member_trade_report WHERE reporter_id = ? AND circle_id = ?')
  const insertReport = db.prepare(`
    INSERT INTO member_trade_report (id, circle_id, listing_id, reporter_id, reason) VALUES (?, ?, ?, ?, ?)
  `)
  const readReport = db.prepare('SELECT listing_id, status FROM member_trade_report WHERE circle_id = ? AND id = ?')
  const keepReport = db.prepare("UPDATE member_trade_report SET status = 'kept' WHERE id = ?")
  const findMembership = db.prepare(`
    SELECT circle.id, circle.owner_id, circle.paused
    FROM member_trade_access AS membership
    JOIN member_trade_circle AS circle ON circle.id = membership.circle_id
    WHERE membership.circle_id = ? AND membership.user_id = ? AND membership.suspended = 0
  `)
  const findInvite = db.prepare('SELECT id, paused FROM member_trade_circle WHERE invite = ?')
  const findAccess = db.prepare('SELECT suspended FROM member_trade_access WHERE circle_id = ? AND user_id = ?')
  const findMemberRef = db.prepare('SELECT user_id, suspended FROM member_trade_access WHERE circle_id = ? AND member_ref = ?')
  const roster = db.prepare(`
    SELECT member_ref AS memberRef, suspended FROM member_trade_access WHERE circle_id = ? AND user_id != ? ORDER BY rowid
  `)
  const setMemberAccess = db.prepare('UPDATE member_trade_access SET suspended = ? WHERE circle_id = ? AND user_id = ?')
  const closeMemberListings = db.prepare('UPDATE member_trade_listing SET closed = 1 WHERE circle_id = ? AND author_id = ?')
  const findListing = db.prepare('SELECT id, author_id, kind, price, closed FROM member_trade_listing WHERE circle_id = ? AND id = ?')
  const findResponse = db.prepare(`
    SELECT response.responder_id, access.suspended, response.address_epoch AS addressEpoch FROM member_trade_response AS response
    JOIN member_trade_listing AS listing ON listing.id = response.listing_id
    JOIN member_trade_access AS access ON access.circle_id = listing.circle_id AND access.user_id = response.responder_id
    WHERE response.listing_id = ? AND response.id = ?
  `)
  const saveAddress = db.prepare(`
    INSERT INTO member_trade_payment_address (response_id, profile_id, address) VALUES (?, ?, ?)
    ON CONFLICT (response_id) DO UPDATE SET profile_id = excluded.profile_id, address = excluded.address
    WHERE profile_id != excluded.profile_id OR address != excluded.address
  `)
  const findPayment = db.prepare(`
    SELECT version, transaction_id AS transactionId FROM member_trade_payment_address WHERE response_id = ? AND profile_id = ?
  `)
  const savePaymentReference = db.prepare(`
    UPDATE member_trade_payment_address SET transaction_id = ?, version = hex(randomblob(16))
    WHERE response_id = ? AND profile_id = ?
  `)
  const removeAddress = db.prepare('DELETE FROM member_trade_payment_address WHERE response_id = ?')
  const clearListingAddresses = db.prepare(`
    DELETE FROM member_trade_payment_address
    WHERE response_id IN (SELECT id FROM member_trade_response WHERE listing_id = ?)
  `)
  const clearMemberAddresses = db.prepare(`
    DELETE FROM member_trade_payment_address WHERE response_id IN (
      SELECT response.id FROM member_trade_response AS response
      JOIN member_trade_listing AS listing ON listing.id = response.listing_id
      WHERE listing.circle_id = ? AND (listing.author_id = ? OR response.responder_id = ?)
    )
  `)
  const advanceMemberAddressEpochs = db.prepare(`
    UPDATE member_trade_response SET address_epoch = address_epoch + 1
    WHERE listing_id IN (SELECT id FROM member_trade_listing WHERE circle_id = ? AND author_id = ?)
      OR (responder_id = ? AND listing_id IN (SELECT id FROM member_trade_listing WHERE circle_id = ?))
  `)
  const countCircles = db.prepare('SELECT count(*) AS count FROM member_trade_access WHERE user_id = ? AND suspended = 0')
  const countMembers = db.prepare('SELECT count(*) AS count FROM member_trade_membership WHERE circle_id = ?')
  const countListings = db.prepare('SELECT count(*) AS count FROM member_trade_listing WHERE circle_id = ?')
  const insertCircle = db.prepare('INSERT INTO member_trade_circle (id, owner_id, name, invite) VALUES (?, ?, ?, ?)')
  const insertMember = db.prepare('INSERT INTO member_trade_membership (circle_id, user_id) VALUES (?, ?)')
  const insertListing = db.prepare(`
    INSERT INTO member_trade_listing (id, circle_id, author_id, kind, title, details, price)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const hideListing = db.prepare('DELETE FROM member_trade_listing WHERE id = ?')
  const setListingClosed = db.prepare('UPDATE member_trade_listing SET closed = ? WHERE id = ?')
  const pauseCircle = db.prepare('UPDATE member_trade_circle SET paused = ? WHERE id = ?')
  const rotateInvite = db.prepare('UPDATE member_trade_circle SET invite = ? WHERE id = ?')
  const insertResponse = db.prepare(`
    INSERT INTO member_trade_response (id, listing_id, responder_id, note) VALUES (?, ?, ?, ?)
    ON CONFLICT (listing_id, responder_id) DO NOTHING
  `)
  const saveReply = db.prepare('UPDATE member_trade_response SET reply = ? WHERE listing_id = ? AND id = ?')

  function view(userId) {
    return circlesFor.all(userId).map(circle => {
      const isOwner = circle.role === 'owner'
      const responses = new Map()
      for (const { listing_id, mine, receivingAddress, seller, responderRef, suspended, addressEpoch, paymentVersion,
        transactionId, ...response } of
        responsesFor.all(userId, userId, userId, paymentProfileId, circle.id, userId, userId)) {
        if (!responses.has(listing_id)) responses.set(listing_id, [])
        const visibleAddress = receivingAddress && !suspended && (!circle.paused || seller)
        responses.get(listing_id).push({ ...response, mine: Boolean(mine),
          ...(isOwner && { responderRef }), ...(suspended && { suspended: true }), ...(visibleAddress && { receivingAddress }),
          ...(visibleAddress && transactionId && { transactionId }),
          ...(visibleAddress && !seller && { paymentVersion }),
          ...(seller && addressEpoch > 0 && { addressEpoch }) })
      }
      const listings = listingsFor.all(userId, circle.id).map(({ authorRef, ...listing }) => ({
        ...listing,
        ...(isOwner && { authorRef }),
        mine: Boolean(listing.mine),
        closed: Boolean(listing.closed),
        responses: responses.get(listing.id) ?? [],
      }))
      const reportsToReview = isOwner ? queuedReports.all(circle.id) : []
      const myReports = memberReports.all(circle.id, userId)
      return { ...circle, paused: Boolean(circle.paused), listings,
        ...(isOwner && { members: roster.all(circle.id, userId).map(member => ({ ...member, suspended: Boolean(member.suspended) })) }),
        ...(reportsToReview.length && { reportsToReview }), ...(myReports.length && { myReports }) }
    })
  }

  function checkCircleLimit(userId) {
    if (countCircles.get(userId).count >= MAX_CIRCLES) {
      throw new TradeCircleError(409, 'You reached the limit of 10 trade circles.')
    }
  }

  function requireActive(circle) {
    if (circle.paused) throw new TradeCircleError(409, 'This trade circle is paused.')
  }

  function requireOpenListing(circle, listing) {
    requireActive(circle)
    if (listing.closed) throw new TradeCircleError(409, 'This listing is closed.')
  }

  const actions = {
    create(userId, input) {
      const name = plainText(input.name, 'a circle name', 80)
      checkCircleLimit(userId)
      const id = randomUUID()
      insertCircle.run(id, userId, name, newInvite())
      insertMember.run(id, userId)
    },
    join(userId, input) {
      const invite = typeof input.invite === 'string' ? input.invite.trim() : ''
      if (!/^[A-Za-z0-9_-]{32}$/.test(invite)) {
        throw new TradeCircleError(400, 'Enter a valid trade circle invite.')
      }
      const circle = findInvite.get(invite)
      if (!circle) throw new TradeCircleError(404, 'That trade circle invite has expired or is invalid.')
      const access = findAccess.get(circle.id, userId)
      if (access?.suspended) throw new TradeCircleError(403, 'The host suspended your access to this trade group.')
      if (access) return circle.id
      requireActive(circle)
      checkCircleLimit(userId)
      if (countMembers.get(circle.id).count >= MAX_MEMBERS) {
        throw new TradeCircleError(409, 'This trade circle has reached its member limit.')
      }
      insertMember.run(circle.id, userId)
      return circle.id
    },
    post(userId, input, circle) {
      requireActive(circle)
      if (input.kind !== 'offer' && input.kind !== 'wanted') {
        throw new TradeCircleError(400, 'Choose an offer or a wanted listing.')
      }
      const title = plainText(input.title, 'a listing title', 120)
      const details = plainText(input.details, 'listing details', 1000, true)
      const price = xpiPrice(input.price)
      if (countListings.get(circle.id).count >= MAX_LISTINGS) {
        throw new TradeCircleError(409, 'This trade circle has reached its listing limit.')
      }
      insertListing.run(randomUUID(), circle.id, userId, input.kind, title, details, price)
    },
    hide(userId, input, circle, listing) {
      if (circle.owner_id !== userId && listing.author_id !== userId) {
        throw new TradeCircleError(403, 'Only the listing author or circle owner can hide it.')
      }
      hideListing.run(listing.id)
    },
    'set-listing-closed'(userId, input, circle, listing) {
      if (listing.author_id !== userId) throw new TradeCircleError(403, 'Only the listing author can close or reopen it.')
      if (typeof input.closed !== 'boolean') throw new TradeCircleError(400, 'Choose whether to close the listing.')
      if (Boolean(listing.closed) === input.closed) return
      if (input.closed) clearListingAddresses.run(listing.id)
      else requireActive(circle)
      setListingClosed.run(Number(input.closed), listing.id)
    },
    report(userId, input, circle, listing) {
      if (!REPORT_REASONS.has(input.reason)) throw new TradeCircleError(400, 'Choose a reason for the report.')
      if (existingReport.get(circle.id, input.listingId, userId)) return
      if (listing.author_id === userId) throw new TradeCircleError(403, 'Remove your own listing if it needs to come down.')
      if (countReports.get(userId, circle.id).count >= MAX_REPORTS_PER_MEMBER) {
        throw new TradeCircleError(409, 'You reached the report limit for this private pilot group.')
      }
      insertReport.run(randomUUID(), circle.id, listing.id, userId, input.reason)
    },
    'review-report'(userId, input, circle) {
      if (input.outcome !== 'kept' && input.outcome !== 'removed') {
        throw new TradeCircleError(400, 'Choose what should happen to the reported listing.')
      }
      const reportId = recordId(input.reportId, 'report')
      const report = readReport.get(circle.id, reportId)
      if (!report) throw new TradeCircleError(404, 'This report is unavailable.')
      if (report.status === input.outcome) return
      if (report.status !== 'open') throw new TradeCircleError(409, 'This report has already been reviewed.')
      if (input.outcome === 'kept') keepReport.run(reportId)
      else hideListing.run(report.listing_id)
    },
    pause(userId, input, circle) {
      if (typeof input.paused !== 'boolean') throw new TradeCircleError(400, 'Choose whether to pause the circle.')
      pauseCircle.run(Number(input.paused), circle.id)
    },
    rotate(userId, input, circle) {
      rotateInvite.run(newInvite(), circle.id)
    },
    'set-member-suspended'(userId, input, circle) {
      if (typeof input.suspended !== 'boolean' || typeof input.memberRef !== 'string' || !/^[0-9A-F]{12}$/.test(input.memberRef)) {
        throw new TradeCircleError(400, 'Choose a trade group member and access change.')
      }
      const member = findMemberRef.get(circle.id, input.memberRef)
      if (!member || member.user_id === userId) throw new TradeCircleError(404, 'This trade group member is unavailable.')
      if (Boolean(member.suspended) === input.suspended) return
      if (input.suspended) {
        closeMemberListings.run(circle.id, member.user_id)
        clearMemberAddresses.run(circle.id, member.user_id, member.user_id)
        advanceMemberAddressEpochs.run(circle.id, member.user_id, member.user_id, circle.id)
      } else if (countCircles.get(member.user_id).count >= MAX_CIRCLES) {
        throw new TradeCircleError(409, 'This member already belongs to 10 active trade groups.')
      }
      setMemberAccess.run(Number(input.suspended), circle.id, member.user_id)
    },
    respond(userId, input, circle, listing) {
      requireOpenListing(circle, listing)
      if (listing.author_id === userId) throw new TradeCircleError(403, 'You can respond to other members’ listings.')
      const note = plainText(input.note, 'a response', 500, true)
      if (!insertResponse.run(randomUUID(), listing.id, userId, note).changes) {
        throw new TradeCircleError(409, 'You already responded to this listing.')
      }
    },
    reply(userId, input, circle, listing) {
      requireOpenListing(circle, listing)
      if (listing.author_id !== userId) throw new TradeCircleError(403, 'Only the listing author can reply.')
      const responseId = recordId(input.responseId, 'listing response')
      const note = plainText(input.note, 'a reply', 500, true)
      if (findResponse.get(listing.id, responseId)?.suspended) {
        throw new TradeCircleError(409, 'This trade group member is suspended.')
      }
      if (!saveReply.run(note, listing.id, responseId).changes) {
        throw new TradeCircleError(404, 'This listing response is unavailable.')
      }
    },
    'payment-reference'(userId, input, circle, listing) {
      const id = recordId(input.responseId, 'listing response')
      const response = findResponse.get(listing.id, id)
      const buyer = listing.kind === 'offer' ? response?.responder_id : listing.author_id
      if (!response || buyer !== userId) throw new TradeCircleError(404, 'This listing response is unavailable.')
      if (response.suspended) throw new TradeCircleError(409, 'This trade group member is suspended.')
      requireOpenListing(circle, listing)
      const payment = findPayment.get(id, paymentProfileId)
      if (!payment || payment.version !== input.paymentVersion) {
        throw new TradeCircleError(409, 'The payment details changed. Check for replies before sharing a transaction ID.')
      }
      const transactionId = typeof input.transactionId === 'string' ? input.transactionId.trim().toLowerCase() : input.transactionId
      if (transactionId !== null && (typeof transactionId !== 'string' || !/^[0-9a-f]{64}$/.test(transactionId))) {
        throw new TradeCircleError(400, 'Enter the full transaction ID from your Vase receipt.')
      }
      if (payment.transactionId !== transactionId) savePaymentReference.run(transactionId, id, paymentProfileId)
    },
    'receiving-address'(userId, input, circle, listing) {
      const id = recordId(input.responseId, 'listing response')
      const response = findResponse.get(listing.id, id)
      const provider = listing.kind === 'offer' ? listing.author_id : response?.responder_id
      if (!response || provider !== userId) throw new TradeCircleError(404, 'This listing response is unavailable.')
      const addressEpoch = input.addressEpoch === undefined ? 0 : input.addressEpoch
      if (addressEpoch !== response.addressEpoch) {
        throw new TradeCircleError(409, 'This payment conversation changed. Check for replies before sharing or removing an address.')
      }
      if (input.address === null) {
        removeAddress.run(id)
        return
      }
      if (response.suspended) throw new TradeCircleError(409, 'This trade group member is suspended.')
      requireOpenListing(circle, listing)
      if (!listing.price || listing.price === '0.000000') {
        throw new TradeCircleError(409, 'Sharing a payment address requires a listing with a price.')
      }
      saveAddress.run(id, paymentProfileId, receivingAddress(input.address))
    },
  }

  function change(userId, input) {
    if (!input || typeof input !== 'object' || typeof input.action !== 'string' || !Object.hasOwn(actions, input.action)) {
      throw new TradeCircleError(400, 'Choose a valid trade circle action.')
    }
    const { action } = input
    db.exec('BEGIN IMMEDIATE')
    try {
      let circle
      let listing
      if (action !== 'create' && action !== 'join') {
        circle = findMembership.get(recordId(input.circleId, 'trade circle'), userId)
        if (!circle) throw new TradeCircleError(404, 'This trade circle is unavailable.')
        if (['pause', 'rotate', 'review-report', 'set-member-suspended'].includes(action) && circle.owner_id !== userId) {
          throw new TradeCircleError(403, 'Only the circle owner can manage the circle.')
        }
        if (['hide', 'set-listing-closed', 'respond', 'reply', 'receiving-address', 'payment-reference', 'report'].includes(action)) {
          listing = findListing.get(circle.id, recordId(input.listingId, 'listing'))
          if (!listing && !(action === 'report' && existingReport.get(circle.id, input.listingId, userId))) {
            throw new TradeCircleError(404, 'This listing is unavailable.')
          }
        }
      }
      const target = actions[action](userId, input, circle, listing)
      const result = view(userId)
      db.exec('COMMIT')
      if (action === 'join' && input.returnJoinedGroup === true) return { groups: result, joinedGroupId: target }
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return { view, change }
}
