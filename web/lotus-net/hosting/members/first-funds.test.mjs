import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openDistributionAddress } from './distribution-address.mjs'
import {
  openFirstFunds, pendingFirstFunds, prepareFirstFunds, preparedFirstFundsQueue, reconcileFirstFunds, recordFirstFunds,
} from './first-funds.mjs'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

test('the queue follows the exact receiving address and verified account', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec("CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL, emailVerified INTEGER NOT NULL)")
  const member = { id: 'member', email: 'member@example.test' }
  db.prepare('INSERT INTO user VALUES (?, ?, 1)').run(member.id, member.email)
  const checkpoint = '12'.repeat(32)
  const address = encodeTyped('rxpi', new Uint8Array(32).fill(43), 1)
  const replacement = encodeTyped('rxpi', new Uint8Array(32).fill(44), 1)
  const addresses = openDistributionAddress(db, checkpoint)
  const queue = openFirstFunds(db, addresses)
  const { profile } = addresses.read(member)
  const changeAddress = (newAddress, revision) =>
    addresses.update(member, { profileId: profile.id, checkpoint, revision, address: newAddress })
  assert.throws(() => queue.update(member, { checkpoint, revision: null, requestId: null }), { status: 409 })
  const { revision } = changeAddress(address, null)
  const intent = { checkpoint, revision, requestId: null }
  const first = queue.update(member, intent)
  assert.deepEqual(queue.update(member, intent), first)
  assert.equal(pendingFirstFunds(db, profile).length, 1)
  assert.equal(pendingFirstFunds(db, profile)[0].address, address)
  assert.equal(pendingFirstFunds(db, { ...profile, checkpoint: '34'.repeat(32) }).length, 0)
  assert.equal(queue.update(member, { ...intent, requestId: first.id }), null)
  const second = queue.update(member, intent)
  assert.throws(() => queue.update(member, { ...intent, requestId: first.id }), { status: 409 })
  assert.notEqual(second.id, first.id)
  const changed = changeAddress(replacement, revision)
  assert.equal(queue.get(member, changed), null)
  assert.equal(pendingFirstFunds(db, profile).length, 0)
  assert.throws(() => queue.update(member, intent), { status: 409 })
  queue.update(member, { ...intent, revision: changed.revision })
  assert.equal(pendingFirstFunds(db, profile)[0].address, replacement)
  const pending = pendingFirstFunds(db, profile)[0]
  const payment = { txid: '56'.repeat(32), amountAtoms: '1250000', height: 102, blockId: '78'.repeat(32) }
  assert.throws(() => recordFirstFunds(db, profile, { ...pending, address }, payment), /address changed/)
  const prepared = { ...payment, sha256: '67'.repeat(32), signedHex: 'aa' }
  assert.throws(() => prepareFirstFunds(db, profile, { ...pending, address }, prepared), /address changed/)
  const saved = prepareFirstFunds(db, profile, pending, prepared)
  assert.deepEqual(prepareFirstFunds(db, profile, pending, prepared), saved)
  assert.throws(() => prepareFirstFunds(db, profile, pending, { ...prepared, sha256: 'ab'.repeat(32) }), /different signed bytes/i)
  assert.deepEqual(queue.get(member, changed), { id: pending.id, status: 'prepared' })
  assert.equal(pendingFirstFunds(db, profile).length, 0)
  assert.deepEqual({ ...preparedFirstFundsQueue(db, profile)[0] },
    { id: pending.id, txid: prepared.txid, amountAtoms: prepared.amountAtoms, sha256: prepared.sha256 })
  assert.throws(() => queue.update(member, { ...intent, revision: changed.revision, requestId: pending.id }), { status: 409 })
  assert.throws(() => addresses.update(member, { profileId: profile.id, checkpoint, revision: changed.revision, address: null },
    queue.checkAddressChange), { status: 409 })
  assert.throws(() => recordFirstFunds(db, profile, pending, payment), /Use --reconcile/)
  await reconcileFirstFunds(db, profile, saved, () => ({ state: 'confirmed', height: payment.height, blockId: payment.blockId }))
  assert.deepEqual(queue.get(member, changed), { id: pending.id, ...payment, status: 'confirmed' })
  assert.equal(pendingFirstFunds(db, profile).length, 0)
  assert.equal(preparedFirstFundsQueue(db, profile).length, 0)
  assert.throws(() => queue.update(member, { ...intent, revision: changed.revision, requestId: pending.id }), { status: 409 })
  await assert.rejects(reconcileFirstFunds(db, profile, { ...saved, txid: '89'.repeat(32) },
    () => ({ state: 'confirmed', height: payment.height, blockId: payment.blockId })), /different payment/)
  await assert.rejects(reconcileFirstFunds(db, profile, saved, () => { throw new Error('Index unavailable.') }),
    /Index unavailable/)
  assert.equal(queue.get(member, changed).status, 'confirmed')
  const unseen = await reconcileFirstFunds(db, profile, saved, () => ({ state: 'unseen' }))
  assert.equal(unseen.previouslyConfirmed, true)
  assert.deepEqual(queue.get(member, changed), { id: pending.id, status: 'unseen', txid: payment.txid })
  assert.equal(pendingFirstFunds(db, profile).length, 0)
  assert.equal(preparedFirstFundsQueue(db, profile).length, 1)
  assert.throws(() => queue.update(member, { ...intent, revision: changed.revision }), { status: 409 })
  const replacementBlock = { height: 103, blockId: '89'.repeat(32) }
  await reconcileFirstFunds(db, profile, saved, () => ({ state: 'confirmed', ...replacementBlock }))
  assert.deepEqual(queue.get(member, changed), { id: pending.id, ...payment, ...replacementBlock, status: 'confirmed' })
  assert.equal(preparedFirstFundsQueue(db, profile).length, 0)
  db.prepare('UPDATE user SET emailVerified = 0 WHERE id = ?').run(member.id)
  assert.equal(pendingFirstFunds(db, profile).length, 0)
  assert.throws(() => queue.update(member, { ...intent, revision: changed.revision }), { status: 401 })
})
