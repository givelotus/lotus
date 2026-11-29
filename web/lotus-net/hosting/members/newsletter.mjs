import { DatabaseSync } from 'node:sqlite'
import { createHmac } from 'node:crypto'

const consentVersion = 'lotus-updates-pilot/1'
const maxRetryDelay = 60 * 60 * 1000

export function createBrevoNewsletterProvider(env = process.env, fetchRequest = fetch) {
  const apiKey = env.LOTUS_BREVO_API_KEY?.trim()
  const list = env.LOTUS_BREVO_LIST_ID?.trim()
  if (!apiKey && !list) return undefined
  const listId = Number(list)
  if (!apiKey || !/^[1-9]\d*$/.test(list ?? '') || !Number.isSafeInteger(listId)) {
    throw new Error('Set LOTUS_BREVO_API_KEY and a positive LOTUS_BREVO_LIST_ID together.')
  }

  async function request(method, path, body) {
    const response = await fetchRequest('https://api.brevo.com/v3/contacts' + path, {
      method,
      headers: { 'api-key': apiKey, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok && !(response.status === 404 && path && method !== 'POST')) {
      await response.body?.cancel()
      throw new Error('Brevo newsletter request failed with HTTP ' + response.status)
    }
    return response
  }

  function isListIds(value) {
    return Array.isArray(value) && value.every(id => Number.isSafeInteger(id) && id > 0)
  }

  async function readContact(path) {
    const response = await request('GET', path)
    if (response.status === 404) {
      await response.body?.cancel()
      return null
    }
    const contact = await response.json()
    if (typeof contact?.emailBlacklisted !== 'boolean' || !isListIds(contact.listIds)
      || (contact.listUnsubscribed !== undefined && !isListIds(contact.listUnsubscribed))) {
      throw new Error('Brevo returned an invalid contact.')
    }
    return contact
  }

  function isSuppressed(contact) {
    return contact.emailBlacklisted || contact.listUnsubscribed?.includes(listId)
  }

  return {
    scope: createHmac('sha256', apiKey).update('lotus-newsletter-list:' + listId).digest('hex'),
    async setSubscribed(email, subscribed, isCurrent = () => true) {
      const path = '/' + encodeURIComponent(email) + '?identifierType=email_id'
      if (!subscribed) {
        const response = await request('PUT', path, { unlinkListIds: [listId] })
        await response.body?.cancel()
        const contact = await readContact(path)
        if (contact?.listIds.includes(listId)) throw new Error('Brevo still lists the contact in Lotus Updates.')
        return 'applied'
      }

      const contact = await readContact(path)
      if (!isCurrent()) return
      if (contact && isSuppressed(contact)) return 'suppressed'
      if (contact?.listIds.includes(listId)) return 'applied'
      const updated = contact
        ? await request('PUT', path, { listIds: [listId] })
        : await request('POST', '', { email, listIds: [listId] })
      await updated.body?.cancel()

      const readback = await readContact(path)
      if (readback && isSuppressed(readback)) return 'suppressed'
      if (!readback?.listIds.includes(listId)) throw new Error('Brevo has not listed the contact in Lotus Updates.')
      return 'applied'
    },
  }
}

export function createNewsletter(db, {
  provider, now = Date.now, onWorkerError = () => console.error('Lotus newsletter worker failed.'),
} = {}) {
  function inTransaction(operation) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  inTransaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS newsletter_preference (
        user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
        subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
        consent_version TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        consent_email TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS newsletter_sync (
        email TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
        revision INTEGER NOT NULL,
        next_attempt_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        outcome TEXT CHECK (outcome IN ('applied', 'suppressed')),
        outcome_revision INTEGER,
        outcome_scope TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS newsletter_sync_due ON newsletter_sync (next_attempt_at)
        WHERE next_attempt_at IS NOT NULL;
    `)
    const columns = db.prepare('PRAGMA table_info(newsletter_preference)').all()
    if (!columns.some(column => column.name === 'consent_email')) {
      db.exec('ALTER TABLE newsletter_preference ADD COLUMN consent_email TEXT')
    }
    const syncColumns = db.prepare('PRAGMA table_info(newsletter_sync)').all()
    if (!syncColumns.some(column => column.name === 'outcome')) {
      db.exec("ALTER TABLE newsletter_sync ADD COLUMN outcome TEXT CHECK (outcome IN ('applied', 'suppressed'))")
    }
    if (!syncColumns.some(column => column.name === 'outcome_revision')) {
      db.exec('ALTER TABLE newsletter_sync ADD COLUMN outcome_revision INTEGER')
    }
    if (!syncColumns.some(column => column.name === 'outcome_scope')) {
      db.exec('ALTER TABLE newsletter_sync ADD COLUMN outcome_scope TEXT')
    }
  })

  const readAccount = db.prepare('SELECT email, emailVerified FROM user WHERE id = ?')
  const readPreference = db.prepare('SELECT subscribed, consent_email FROM newsletter_preference WHERE user_id = ?')
  const readDelivery = db.prepare(`
    SELECT job.subscribed, job.revision, job.next_attempt_at, job.outcome, job.outcome_revision, job.outcome_scope
    FROM newsletter_sync AS job JOIN user AS account ON account.id = job.user_id
    WHERE job.email = ? AND job.user_id = ? AND account.email = job.email AND account.emailVerified = 1
  `)
  const writePreference = db.prepare(`
    INSERT INTO newsletter_preference (user_id, subscribed, consent_version, changed_at, consent_email)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      subscribed = excluded.subscribed, consent_version = excluded.consent_version,
      changed_at = excluded.changed_at, consent_email = excluded.consent_email
    WHERE subscribed != excluded.subscribed OR consent_version != excluded.consent_version
      OR consent_email IS NOT excluded.consent_email
  `)
  const subscribe = db.prepare(`
    INSERT INTO newsletter_sync (email, user_id, subscribed, revision, next_attempt_at)
    VALUES (?, ?, 1, 1, ?)
    ON CONFLICT (email) DO UPDATE SET
      user_id = excluded.user_id, subscribed = 1, revision = revision + 1,
      next_attempt_at = excluded.next_attempt_at, attempts = 0
    WHERE subscribed = 0 OR user_id != excluded.user_id
  `)
  const unsubscribe = db.prepare(`
    UPDATE newsletter_sync SET
      subscribed = 0, revision = revision + 1, next_attempt_at = ?, attempts = 0
    WHERE email = ? AND user_id = ? AND subscribed = 1
  `)
  const revokeInvalidConsent = db.prepare(`
    UPDATE newsletter_sync AS job SET
      subscribed = 0, revision = revision + 1, next_attempt_at = ?, attempts = 0
    WHERE subscribed = 1 AND NOT EXISTS (
      SELECT 1 FROM user AS account
      JOIN newsletter_preference AS preference ON preference.user_id = account.id
      WHERE account.id = job.user_id AND account.emailVerified = 1 AND account.email = job.email
        AND preference.subscribed = 1 AND preference.consent_email = job.email
    )
  `)
  const nextJob = db.prepare(`
    SELECT email, subscribed, revision, attempts FROM newsletter_sync
    WHERE next_attempt_at <= ?
    ORDER BY subscribed, next_attempt_at, email LIMIT 1
  `)
  const currentOptIn = db.prepare(`
    SELECT 1 FROM newsletter_sync AS job
    JOIN user AS account ON account.id = job.user_id
    JOIN newsletter_preference AS preference ON preference.user_id = account.id
    WHERE job.email = ? AND job.revision = ? AND job.subscribed = 1 AND account.emailVerified = 1
      AND account.email = job.email AND preference.subscribed = 1 AND preference.consent_email = job.email
  `)
  const completeJob = db.prepare(`
    UPDATE newsletter_sync SET next_attempt_at = NULL, attempts = 0, outcome = ?,
      outcome_revision = revision, outcome_scope = ?
    WHERE email = ? AND revision = ?
  `)
  const retryJob = db.prepare(`
    UPDATE newsletter_sync SET next_attempt_at = ?, attempts = attempts + 1
    WHERE email = ? AND revision = ?
  `)

  function isSubscribed(user) {
    const preference = readPreference.get(user.id)
    return preference?.subscribed === 1 && preference.consent_email === user.email
  }

  function deliveryStatus(user) {
    if (!provider) return 'local'
    const job = readDelivery.get(user.email, user.id)
    if (!job) return 'off'
    if (job.next_attempt_at !== null) return 'pending'
    if (job.outcome_revision !== job.revision || job.outcome_scope !== provider.scope) return 'unconfirmed'
    if (job.outcome === 'suppressed') return 'suppressed'
    if (job.outcome === 'applied') return job.subscribed === 1 ? 'subscribed' : 'unsubscribed'
    return 'unconfirmed'
  }

  function savePreference(user, subscribed) {
    inTransaction(() => {
      const account = readAccount.get(user.id)
      if (account?.emailVerified !== 1 || account.email !== user.email) {
        throw new Error('Changing the newsletter preference requires a currently verified email.')
      }
      const previous = readPreference.get(user.id)
      writePreference.run(user.id, Number(subscribed), consentVersion, user.email)
      if (previous?.consent_email && previous.consent_email !== user.email) {
        unsubscribe.run(now(), previous.consent_email, user.id)
      }
      if (subscribed) subscribe.run(user.email, user.id, now())
      else unsubscribe.run(now(), user.email, user.id)
    })
  }

  let draining
  let timer
  async function drainJobs() {
    // A separate SQLite database serializes workers without holding a lock on member writes.
    // Closing the process releases this lock. A pending revision can then be retried.
    const location = db.location()
    const lock = new DatabaseSync(location ? location + '.newsletter-lock' : ':memory:')
    try {
      try {
        lock.exec('BEGIN IMMEDIATE')
      } catch (error) {
        if (error.errcode === 5) return
        throw error
      }
      while (true) {
        const job = inTransaction(() => {
          revokeInvalidConsent.run(now())
          return nextJob.get(now())
        })
        if (!job) return
        let outcome
        try {
          outcome = await provider.setSubscribed(job.email, job.subscribed === 1,
            () => currentOptIn.get(job.email, job.revision) !== undefined)
        } catch {
          const retryDelay = Math.min(1000 * 2 ** Math.min(job.attempts, 12), maxRetryDelay)
          retryJob.run(now() + retryDelay, job.email, job.revision)
          continue
        }
        completeJob.run(outcome ?? null, provider.scope, job.email, job.revision)
      }
    } finally {
      lock.close()
    }
  }

  function flush() {
    if (!provider) return Promise.resolve()
    draining ??= drainJobs().finally(() => { draining = undefined })
    return draining
  }

  function start() {
    if (!provider || timer) return
    const poll = () => { void flush().catch(() => onWorkerError()) }
    timer = setInterval(poll, 1000)
    timer.unref()
    poll()
  }

  function stop() {
    clearInterval(timer)
    timer = undefined
    return draining
  }

  return { isSubscribed, deliveryStatus, savePreference, flush, start, stop }
}
