import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openDistributionAddress } from './distribution-address.mjs'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const checkpoint = '12'.repeat(32)
const member = { id: 'member', email: 'member@example.test' }
const outsider = { id: 'other', email: 'other@example.test' }
const address = encodeTyped('rxpi', new Uint8Array(32).fill(90), 1)
const another = encodeTyped('rxpi', new Uint8Array(32).fill(91), 1)

test('link, replace and removal are private to the verified account and exact chain instance', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-distribution-'))
  const file = join(dir, 'member.sqlite')
  let db = new DatabaseSync(file)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec('CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL, emailVerified INTEGER NOT NULL) STRICT')
  const insert = db.prepare('INSERT INTO user VALUES (?, ?, 1)')
  for (const person of [member, outsider]) insert.run(person.id, person.email)
  assert.equal(openDistributionAddress(db), null)
  assert.throws(() => openDistributionAddress(db, 'not-a-block'))
  let feature = openDistributionAddress(db, checkpoint)
  const fresh = feature.read(member)
  const request = { profileId: fresh.profile.id, checkpoint, revision: fresh.revision, address }
  assert.equal(fresh.address, null)
  assert.throws(() => feature.update(member, { ...request, checkpoint: '22'.repeat(32) }), { status: 409 })
  for (const invalid of ['ab', encodeTyped('txpi', new Uint8Array(32), 1), encodeTyped('rxpi', new Uint8Array(32).fill(1), 0)]) {
    assert.throws(() => feature.update(member, { ...request, address: invalid }), { status: 400 })
  }
  const saved = feature.update(member, { ...request, address: address.toUpperCase() })
  assert.equal(saved.address, address)
  assert.equal(feature.read(outsider).address, null)
  assert.equal(openDistributionAddress(db, '22'.repeat(32)).read(member).address, null)
  assert.throws(() => feature.update(member, { ...request, address: another }), { status: 409 })
  db.close()
  db = new DatabaseSync(file)
  feature = openDistributionAddress(db, checkpoint)
  assert.deepEqual(feature.read(member), saved)
  const replacement = feature.update(member, { ...request, address: another, revision: saved.revision })
  assert.equal(replacement.address, another)
  assert.throws(() => feature.update(member, { ...request, address: null, revision: saved.revision }), { status: 409 })
  const removed = feature.update(member, { ...request, address: null, revision: replacement.revision })
  assert.equal(removed.address, null)
  assert.throws(() => feature.update(member, request), { status: 409 })

  feature.update(member, { ...request, revision: removed.revision })
  db.prepare('UPDATE user SET emailVerified = 0 WHERE id = ?').run(member.id)
  assert.throws(() => feature.read(member), { status: 401 })
  db.prepare('UPDATE user SET emailVerified = 1 WHERE id = ?').run(member.id)
  assert.equal(feature.read(member).address, null)
  assert.throws(() => feature.update(member, request), { status: 409 })
  feature.update(member, { ...request, revision: feature.read(member).revision })
  db.prepare('UPDATE user SET email = ? WHERE id = ?').run('new@example.test', member.id)
  db.prepare('UPDATE user SET email = ? WHERE id = ?').run(member.email, member.id)
  assert.equal(feature.read(member).address, null)
})
