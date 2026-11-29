import { randomUUID } from 'node:crypto'
import { DistributionAddressError } from './distribution-address.mjs'

export function openFirstFunds(db, distributionAddress) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_first_funds (
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      address_revision TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE,
      requested_at TEXT NOT NULL,
      PRIMARY KEY (user_id, profile_id, checkpoint)
    ) STRICT;
  `)
  const find = db.prepare(`
    SELECT request_id AS id, requested_at AS requestedAt FROM member_first_funds
    WHERE user_id = ? AND profile_id = ? AND checkpoint = ? AND address_revision = ?
  `)
  const save = db.prepare(`
    INSERT INTO member_first_funds (user_id, profile_id, checkpoint, address_revision, request_id, requested_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, profile_id, checkpoint) DO UPDATE SET
      address_revision = excluded.address_revision, request_id = excluded.request_id,
      requested_at = excluded.requested_at
  `)
  const cancel = db.prepare(`
    DELETE FROM member_first_funds
    WHERE user_id = ? AND profile_id = ? AND checkpoint = ? AND request_id = ?
  `)

  function get(user, state) {
    return state.address
      ? find.get(user.id, state.profile.id, state.profile.checkpoint, state.revision) ?? null
      : null
  }

  function update(user, input) {
    if (!input || typeof input !== 'object' || Object.keys(input).length !== 3
      || !Object.hasOwn(input, 'checkpoint') || !Object.hasOwn(input, 'revision')
      || !Object.hasOwn(input, 'requestId')
      || !(input.requestId === null || (typeof input.requestId === 'string' && /^[0-9a-f-]{36}$/.test(input.requestId)))) {
      throw new DistributionAddressError(400, 'Provide the current receiving address and request details.')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const state = distributionAddress.read(user)
      if (!state.address || state.profile.checkpoint !== input.checkpoint || state.revision !== input.revision) {
        throw new DistributionAddressError(409, 'Your receiving address changed. Check it before trying again.')
      }
      const key = [user.id, state.profile.id, state.profile.checkpoint]
      const existing = get(user, state)
      if (input.requestId === null) {
        if (!existing) save.run(...key, state.revision, randomUUID(), new Date().toISOString())
      } else {
        if (existing && existing.id !== input.requestId) {
          throw new DistributionAddressError(409, 'Your request changed. Check its status before trying again.')
        }
        cancel.run(...key, input.requestId)
      }
      const request = get(user, state)
      db.exec('COMMIT')
      return request
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return { get, update }
}

export function pendingFirstFunds(db, profile) {
  return db.prepare(`
    SELECT r.request_id AS id, a.address, r.requested_at AS requestedAt
    FROM member_first_funds r
    JOIN member_distribution_address a ON a.user_id = r.user_id
      AND a.profile_id = r.profile_id AND a.checkpoint = r.checkpoint AND a.revision = r.address_revision
    JOIN user u ON u.id = r.user_id AND u.emailVerified = 1
    WHERE r.profile_id = ? AND r.checkpoint = ? AND a.address IS NOT NULL
    ORDER BY r.requested_at, r.request_id
  `).all(profile.id, profile.checkpoint)
}
