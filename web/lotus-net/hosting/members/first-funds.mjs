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
    CREATE TABLE IF NOT EXISTS member_first_funds_receipt (
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE,
      txid TEXT NOT NULL,
      amount_atoms TEXT NOT NULL,
      height INTEGER NOT NULL,
      block_id TEXT NOT NULL,
      PRIMARY KEY (user_id, profile_id, checkpoint),
      UNIQUE (profile_id, checkpoint, txid)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_first_funds_prepared (
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE,
      address TEXT NOT NULL,
      amount_atoms TEXT NOT NULL,
      txid TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      signed_hex TEXT NOT NULL,
      PRIMARY KEY (user_id, profile_id, checkpoint),
      UNIQUE (profile_id, checkpoint, txid)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_first_funds_chain_state (
      request_id TEXT PRIMARY KEY REFERENCES member_first_funds_receipt(request_id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK (state IN ('pending', 'unseen'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_first_funds_mempool (
      request_id TEXT PRIMARY KEY REFERENCES member_first_funds_prepared(request_id) ON DELETE CASCADE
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
  const receipt = db.prepare(`
    SELECT p.request_id AS id, p.txid, p.amount_atoms AS amountAtoms, p.height, p.block_id AS blockId,
      COALESCE(s.state, 'confirmed') AS status
    FROM member_first_funds_receipt p
    LEFT JOIN member_first_funds_chain_state s ON s.request_id = p.request_id
    WHERE p.user_id = ? AND p.profile_id = ? AND p.checkpoint = ?
  `)
  const preparedForMember = db.prepare(`
    SELECT p.request_id AS id, p.txid, m.request_id IS NOT NULL AS observed
    FROM member_first_funds_prepared p
    LEFT JOIN member_first_funds_mempool m ON m.request_id = p.request_id
    WHERE p.user_id = ? AND p.profile_id = ? AND p.checkpoint = ?
  `)

  function get(user, state) {
    const confirmed = receipt.get(user.id, state.profile.id, state.profile.checkpoint)
    if (confirmed?.status === 'confirmed') return { ...confirmed }
    if (confirmed) return { id: confirmed.id, status: confirmed.status, txid: confirmed.txid }
    const prepared = preparedForMember.get(user.id, state.profile.id, state.profile.checkpoint)
    if (prepared) return prepared.observed
      ? { id: prepared.id, txid: prepared.txid, status: 'submitted' }
      : { id: prepared.id, status: 'prepared' }
    return state.address
      ? find.get(user.id, state.profile.id, state.profile.checkpoint, state.revision) ?? null
      : null
  }

  function checkAddressChange(user, state) {
    if (['prepared', 'submitted'].includes(get(user, state)?.status)) {
      throw new DistributionAddressError(409, 'A test payment is in progress. Wait for its status before changing this address.')
    }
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
      if (existing?.txid) {
        throw new DistributionAddressError(409, 'This request already has a recorded payment.')
      }
      checkAddressChange(user, state)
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

  return { get, update, checkAddressChange }
}

const activeRequests = `
  FROM member_first_funds r
  JOIN member_distribution_address a ON a.user_id = r.user_id
    AND a.profile_id = r.profile_id AND a.checkpoint = r.checkpoint AND a.revision = r.address_revision
  JOIN user u ON u.id = r.user_id AND u.emailVerified = 1
  WHERE r.profile_id = ? AND r.checkpoint = ? AND a.address IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM member_first_funds_receipt p
      WHERE p.user_id = r.user_id AND p.profile_id = r.profile_id AND p.checkpoint = r.checkpoint
    )
`

export function pendingFirstFunds(db, profile) {
  return db.prepare(`
    SELECT r.request_id AS id, a.address, r.requested_at AS requestedAt
    ${activeRequests}
    AND NOT EXISTS (SELECT 1 FROM member_first_funds_prepared p WHERE p.request_id = r.request_id)
    ORDER BY r.requested_at, r.request_id
  `).all(profile.id, profile.checkpoint)
}

export function pendingFirstFundsRequest(db, profile, requestId) {
  return db.prepare(`
    SELECT r.request_id AS id, r.user_id AS userId, a.address ${activeRequests} AND r.request_id = ?
  `).get(profile.id, profile.checkpoint, requestId)
}

export function preparedFirstFunds(db, profile, id) {
  return db.prepare(`
    SELECT request_id AS id, user_id AS userId, address, amount_atoms AS amountAtoms,
      txid, sha256, signed_hex AS signedHex
    FROM member_first_funds_prepared WHERE profile_id = ? AND checkpoint = ? AND request_id = ?
  `).get(profile.id, profile.checkpoint, id)
}

export function preparedFirstFundsQueue(db, profile) {
  return db.prepare(`
    SELECT p.request_id AS id, p.txid, p.amount_atoms AS amountAtoms, p.sha256
    FROM member_first_funds_prepared p
    LEFT JOIN member_first_funds_receipt r ON r.request_id = p.request_id
    LEFT JOIN member_first_funds_chain_state s ON s.request_id = p.request_id
    WHERE p.profile_id = ? AND p.checkpoint = ? AND (r.request_id IS NULL OR s.request_id IS NOT NULL)
    ORDER BY p.request_id
  `).all(profile.id, profile.checkpoint)
}

export function firstFundsReconciliationPage(db, profile, after) {
  const pageSize = 8
  // Revisit confirmed prepared payments too. A reorganization can remove their receipts.
  const payments = db.prepare(`
    SELECT request_id AS id, txid, amount_atoms AS amountAtoms FROM member_first_funds_prepared
    WHERE profile_id = ? AND checkpoint = ? AND request_id > ?
    ORDER BY request_id LIMIT ?
  `).all(profile.id, profile.checkpoint, after, pageSize + 1)
  const next = payments.length > pageSize ? payments[pageSize - 1].id : null
  return { payments: payments.slice(0, pageSize), next }
}

export function prepareFirstFunds(db, profile, request, payment) {
  db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
  try {
    const current = pendingFirstFundsRequest(db, profile, request.id)
    if (!current || current.address !== request.address) throw new Error('The request or its receiving address changed.')
    db.prepare(`
      INSERT INTO member_first_funds_prepared
        (user_id, profile_id, checkpoint, request_id, address, amount_atoms, txid, sha256, signed_hex)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (request_id) DO NOTHING
    `).run(current.userId, profile.id, profile.checkpoint, request.id, request.address,
      payment.amountAtoms, payment.txid, payment.sha256, payment.signedHex)
    const saved = preparedFirstFunds(db, profile, request.id)
    if (saved.txid !== payment.txid || saved.sha256 !== payment.sha256 || saved.amountAtoms !== payment.amountAtoms) {
      throw new Error('Different signed bytes are already prepared for this request.')
    }
    db.exec('COMMIT')
    return saved
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function recordedPayment(db, profile, id) {
  return db.prepare(`
    SELECT txid, amount_atoms AS amountAtoms FROM member_first_funds_receipt
    WHERE profile_id = ? AND checkpoint = ? AND request_id = ?
  `).get(profile.id, profile.checkpoint, id)
}

function writeReceipt(db, profile, request, payment) {
  const { id, address } = request
  const { txid, amountAtoms, height, blockId } = payment
  const existing = recordedPayment(db, profile, id)
  const prepared = preparedFirstFunds(db, profile, id)
  if (existing && (existing.txid !== txid || existing.amountAtoms !== amountAtoms)) {
    throw new Error('That request already has a different payment.')
  }
  if (prepared && (prepared.txid !== txid || prepared.sha256 !== payment.sha256 || prepared.amountAtoms !== amountAtoms)) {
    throw new Error('The confirmed payment differs from the prepared payment.')
  }
  if (existing) {
    if (prepared) {
      db.prepare('UPDATE member_first_funds_receipt SET height = ?, block_id = ? WHERE request_id = ?')
        .run(height, blockId, id)
      db.prepare('DELETE FROM member_first_funds_chain_state WHERE request_id = ?').run(id)
    }
    return
  }
  const current = pendingFirstFundsRequest(db, profile, id)
  if (!prepared && (!current || current.address !== address)) {
    throw new Error('The request or its receiving address changed.')
  }
  db.prepare(`
    INSERT INTO member_first_funds_receipt
      (user_id, profile_id, checkpoint, request_id, txid, amount_atoms, height, block_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run((prepared ?? current).userId, profile.id, profile.checkpoint, id, txid, amountAtoms, height, blockId)
}

export function recordFirstFunds(db, profile, request, payment) {
  db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
  try {
    if (preparedFirstFunds(db, profile, request.id)) {
      throw new Error('Use --reconcile to check a prepared payment.')
    }
    writeReceipt(db, profile, request, payment)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export async function reconcileFirstFunds(db, profile, prepared, observe) {
  db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
  try {
    // Serialize the checked node snapshot and its receipt update with other operators.
    const observation = await observe()
    const previouslyConfirmed = !!recordedPayment(db, profile, prepared.id)
    if (observation.state === 'pending' && !previouslyConfirmed) {
      const saved = preparedFirstFunds(db, profile, prepared.id)
      if (!saved || saved.txid !== prepared.txid || saved.sha256 !== prepared.sha256) {
        throw new Error('The observed payment differs from the prepared payment.')
      }
      db.prepare('INSERT OR IGNORE INTO member_first_funds_mempool (request_id) VALUES (?)').run(prepared.id)
    } else if (['confirmed', 'unseen', 'wire-mismatch'].includes(observation.state)) {
      db.prepare('DELETE FROM member_first_funds_mempool WHERE request_id = ?').run(prepared.id)
    }
    if (observation.state === 'confirmed') {
      writeReceipt(db, profile, prepared, { ...prepared, ...observation })
    } else if (['pending', 'unseen'].includes(observation.state) && previouslyConfirmed) {
      db.prepare(`
        INSERT INTO member_first_funds_chain_state (request_id, state) VALUES (?, ?)
        ON CONFLICT (request_id) DO UPDATE SET state = excluded.state
      `).run(prepared.id, observation.state)
    }
    db.exec('COMMIT')
    return { observation, previouslyConfirmed }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
