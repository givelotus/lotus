import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const brevoOrigin = 'https://api.brevo.com'
const pageSize = 100
const tagPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const acceptedEvents = new Set(['request', 'requests', 'sent', 'delivered'])

function isDomain(value) {
  return typeof value === 'string' && value.length <= 253 && value === value.trim()
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(value)
}

function isMailbox(value) {
  if (typeof value !== 'string' || value.length > 254) return false
  const [local, domain, extra] = value.split('@')
  return extra === undefined && local === local.trim()
    && /^[\w.!#$%&'*+/=?^{}|~-]{1,64}$/.test(local) && isDomain(domain)
}

function isMessageId(value) {
  return typeof value === 'string' && value === value.trim() && /^[!-~]{1,256}$/.test(value)
}

export function createBrevoMeetupProvider({ apiKey, sender, fetchImpl = fetch }) {
  if (typeof apiKey !== 'string' || apiKey !== apiKey.trim() || !/^[!-~]+$/.test(apiKey) || !isMailbox(sender)) {
    throw new Error('A Brevo transactional key and sender mailbox are required.')
  }

  async function request(path, { query, body } = {}) {
    const url = new URL(path, brevoOrigin)
    if (query) url.search = new URLSearchParams(query).toString()
    const response = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        'api-key': apiKey,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error('Brevo did not return a successful response.')
    return response.json()
  }

  return {
    async isSuppressed(inbox) {
      const { domains } = await request('/v3/smtp/blockedDomains')
      if (!Array.isArray(domains) || !domains.every(isDomain)) {
        throw new Error('Brevo blocked domains could not be checked completely.')
      }
      const host = inbox.split('@')[1].toLowerCase()
      // Treat a block on a parent domain as suppression for its subdomains.
      if (domains.some(value => {
        const domain = value.toLowerCase()
        return host === domain || host.endsWith('.' + domain)
      })) return true

      // Brevo has no recipient filter or snapshot cursor for this list.
      const { contacts, count } = await request('/v3/smtp/blockedContacts', {
        query: { limit: pageSize, offset: 0 },
      })
      if (!Number.isSafeInteger(count) || count < 0
          || !Array.isArray(contacts) || contacts.length !== Math.min(pageSize, count)
          || !contacts.every(entry => isMailbox(entry?.email))) {
        throw new Error('Brevo suppression could not be checked completely.')
      }
      if (contacts.some(entry => entry.email.toLowerCase() === inbox.toLowerCase())) return true
      if (contacts.length !== count) throw new Error('Brevo suppression could not be checked completely.')
      return false
    },
    async send({ recipient, subject, body, tag }) {
      const { messageId } = await request('/v3/smtp/email', {
        body: {
          sender: { email: sender },
          to: [{ email: recipient }],
          subject,
          textContent: body,
          headers: { idempotencyKey: tag },
          tags: [tag],
        },
      })
      return isMessageId(messageId) ? messageId : null
    },
    async reconcile({ inbox, tag }) {
      const report = await request('/v3/smtp/statistics/events', {
        query: { email: inbox, tags: JSON.stringify([tag]), days: 90, limit: pageSize },
      })
      if (!report || typeof report !== 'object' || Array.isArray(report)) return null
      const events = report.events ?? []
      if (!Array.isArray(events) || events.length >= pageSize) return null
      const matching = events.filter(event => event?.tag === tag && event.email === inbox)
      const ids = new Set(matching.map(event => event.messageId))
      if (ids.size !== 1 || !matching.some(event => acceptedEvents.has(event.event))) return null
      const [messageId] = ids
      return isMessageId(messageId) ? messageId : null
    },
  }
}

export function createMeetupDelivery(db, { provider, inbox }) {
  if (!isMailbox(inbox)) throw new Error('Configure exactly one test inbox.')
  const inboxHash = createHash('sha256').update(inbox).digest('hex')
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'view' AND name = 'member_meetup_email_pending'").get()) {
    throw new Error('The meetup draft view is unavailable in this member database.')
  }

  // Receipt keys must survive draft removal so a held attempt is never retried.
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_meetup_email_delivery (
      meetup_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      inbox_hash TEXT NOT NULL,
      tag TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL DEFAULT 'hold' CHECK (state IN ('hold', 'accepted')),
      message_id TEXT,
      PRIMARY KEY (meetup_id, user_id, revision),
      CHECK ((state = 'hold' AND message_id IS NULL) OR (state = 'accepted' AND message_id IS NOT NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_meetup_email_delivery_inbox
      ON member_meetup_email_delivery (inbox_hash, state);
  `)

  // The account keeps every notice, but deferred email only announces the
  // current schedule. Check it again after the provider suppression request.
  const currentDrafts = `
    FROM member_meetup_email_pending AS draft
    JOIN member_meetup AS meetup
      ON meetup.id = draft.meetup_id AND meetup.revision = draft.revision
  `
  const draftIdentity = 'draft.meetup_id = ? AND draft.user_id = ? AND draft.revision = ? AND draft.recipient = ?'
  const nextDraft = db.prepare(`
    SELECT draft.meetup_id, draft.user_id, draft.revision ${currentDrafts}
    WHERE draft.recipient = ? AND NOT EXISTS (
      SELECT 1 FROM member_meetup_email_delivery AS receipt
      WHERE receipt.meetup_id = draft.meetup_id AND receipt.user_id = draft.user_id AND receipt.revision = draft.revision
    )
    ORDER BY draft.meetup_id, draft.revision, draft.user_id LIMIT 1
  `)
  const reserve = db.prepare(`
    INSERT INTO member_meetup_email_delivery (meetup_id, user_id, revision, inbox_hash, tag)
    SELECT draft.meetup_id, draft.user_id, draft.revision, ?, ? ${currentDrafts}
    WHERE ${draftIdentity}
    ON CONFLICT (meetup_id, user_id, revision) DO NOTHING
  `)
  const draftFor = db.prepare(`
    SELECT draft.subject, draft.body ${currentDrafts}
    WHERE ${draftIdentity}
  `)
  const firstHold = db.prepare(`
    SELECT tag FROM member_meetup_email_delivery
    WHERE inbox_hash = ? AND state = 'hold' ORDER BY rowid LIMIT 1
  `)
  const holdByTag = db.prepare(`
    SELECT tag FROM member_meetup_email_delivery WHERE inbox_hash = ? AND state = 'hold' AND tag = ?
  `)
  const accept = db.prepare(`
    UPDATE member_meetup_email_delivery SET state = 'accepted', message_id = ?
    WHERE inbox_hash = ? AND state = 'hold' AND tag = ?
  `)
  const accepted = db.prepare(`
    SELECT message_id AS messageId FROM member_meetup_email_delivery WHERE inbox_hash = ? AND state = 'accepted' AND tag = ?
  `)

  function record(tag, messageId) {
    if (!isMessageId(messageId)) return { state: 'hold', tag }
    accept.run(messageId, inboxHash, tag)
    return { state: 'accepted', tag, ...accepted.get(inboxHash, tag) }
  }

  return {
    async sendNext() {
      const next = nextDraft.get(inbox)
      if (!next) return { state: 'empty' }
      let suppressed
      try { suppressed = await provider.isSuppressed(inbox) }
      catch { return { state: 'unavailable' } }
      if (suppressed === true) return { state: 'suppressed' }
      if (suppressed !== false) return { state: 'unavailable' }

      const identity = [next.meetup_id, next.user_id, next.revision, inbox]
      const tag = randomUUID()
      if (!reserve.run(inboxHash, tag, ...identity).changes) return { state: 'empty' }
      const draft = draftFor.get(...identity)
      if (!draft) return { state: 'hold', tag }
      let messageId
      try { messageId = await provider.send({ ...draft, recipient: inbox, tag }) }
      catch { return { state: 'hold', tag } }
      return record(tag, messageId)
    },
    async reconcileNext(tag) {
      if (tag !== undefined && !tagPattern.test(tag)) throw new Error('Enter a valid receipt tag.')
      const receipt = tag === undefined ? firstHold.get(inboxHash) : holdByTag.get(inboxHash, tag)
      if (!receipt) return { state: 'empty' }
      let messageId
      try { messageId = await provider.reconcile({ inbox, tag: receipt.tag }) }
      catch { return { state: 'hold', tag: receipt.tag } }
      return record(receipt.tag, messageId)
    },
  }
}

async function runCli() {
  const [action, tag, ...extra] = process.argv.slice(2)
  if (!['send', 'reconcile'].includes(action) || extra.length || (action === 'send' && tag !== undefined)
      || (tag !== undefined && !tagPattern.test(tag))) {
    console.error('Usage: node meetup-delivery.mjs send | reconcile [tag]')
    process.exitCode = 2
    return
  }

  const {
    LOTUS_MEMBER_STATE: stateDirectory,
    LOTUS_MEETUP_TEST_INBOX: inbox,
    LOTUS_MEETUP_BREVO_API_KEY: apiKey,
    LOTUS_MEETUP_BREVO_SENDER: sender,
  } = process.env
  let db
  try {
    if (!stateDirectory) throw new Error('Configure the member state directory.')
    const provider = createBrevoMeetupProvider({ apiKey, sender })
    if (!isMailbox(inbox)) throw new Error('Configure exactly one test inbox.')
    const databaseFile = resolve(stateDirectory, 'members.sqlite')
    if (!statSync(databaseFile).isFile()) throw new Error('The member database does not exist.')
    process.umask(0o077)
    db = new DatabaseSync(databaseFile)
    db.exec('PRAGMA busy_timeout = 2500')
    const delivery = createMeetupDelivery(db, { provider, inbox })
    const { state, tag: receiptTag } = await (action === 'send' ? delivery.sendNext() : delivery.reconcileNext(tag))
    console.log(JSON.stringify({ state, ...(receiptTag && { tag: receiptTag }) }))
    if (state === 'unavailable') process.exitCode = 1
  } catch {
    console.error('Meetup delivery could not run. Check the private configuration and database.')
    process.exitCode = 1
  } finally {
    db?.close()
  }
}

if (import.meta.main) await runCli()
