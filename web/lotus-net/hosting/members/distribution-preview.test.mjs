import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'
import { fixtureIdentity } from '../../../../wallets/vase-web/tests/connect-fixture.js'
import { openDistributionAddress } from './distribution-address.mjs'
import { approveIssueDistribution, issueDistributionApprovalStatus, previewIssueDistribution } from './distribution-preview.mjs'
import { createNewsletter } from './newsletter.mjs'

const checkpoint = 'ab'.repeat(32)
const alternate = 'cd'.repeat(32)
const issueId = 'a-gameplan-for-the-first-meetup'
const address = encodeTyped('rxpi', new Uint8Array(32).fill(4), 1)
const otherAddress = encodeTyped('rxpi', new Uint8Array(32).fill(5), 1)

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'lotus-issue-preview-'))
  const filename = join(directory, 'members.sqlite')
  const db = new DatabaseSync(filename)
  t.after(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL, emailVerified INTEGER NOT NULL)')
  const newsletter = createNewsletter(db)
  const link = openDistributionAddress(db, checkpoint)
  const linkAlternate = openDistributionAddress(db, alternate)
  function add(id, { subscribed = true, receiving = address, store = link } = {}) {
    const user = { id, email: id + '@example.test' }
    db.prepare('INSERT INTO user VALUES (?, ?, 1)').run(id, user.email)
    if (subscribed) newsletter.savePreference(user, true)
    if (receiving) save(user, receiving, store)
    return user
  }
  function save(user, receiving, store = link) {
    const { profile, revision } = store.read(user)
    store.update(user, { profileId: profile.id, checkpoint: profile.checkpoint, revision, address: receiving })
  }
  let served = checkpoint
  const gateway = createServer((_req, res) => {
    const identity = fixtureIdentity()
    identity.checkpoint.hash = identity.expectedCheckpoint = identity.chronikCheckpoint = served
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(identity))
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  t.after(async () => {
    gateway.closeAllConnections()
    await new Promise(resolve => gateway.close(resolve))
  })
  const port = String(gateway.address().port)
  const options = { issueId, checkpoint, amountAtoms: '1250000', stateDir: directory, port }
  const preview = overrides => previewIssueDistribution({ ...options, ...overrides })
  const approve = (fingerprint, overrides) => approveIssueDistribution({ ...options, ...overrides }, fingerprint)
  return { db, newsletter, linkAlternate, add, save, preview, approve, options, setGateway: value => { served = value } }
}

test('an issue preview requires both current choices on the exact checkpoint and prints only aggregates', async (t) => {
  const { db, newsletter, linkAlternate, add, save, preview, setGateway } = await fixture(t)
  const recipient = add('recipient')
  add('wallet-only', { subscribed: false })
  add('email-only', { receiving: null })
  add('other-chain', { store: linkAlternate })
  add('revoked')
  db.prepare("UPDATE user SET emailVerified = 0 WHERE id = 'revoked'").run()
  const changed = add('changed-email')
  const current = { ...changed, email: 'new-address@example.test' }
  db.prepare('UPDATE user SET email = ? WHERE id = ?').run(current.email, current.id)
  save(current, address)
  const result = await preview()
  assert.equal(result.recipientCount, 1)
  assert.equal(result.distinctAddressCount, 1)
  assert.equal(result.totalAtoms, '1250000')
  assert.deepEqual(result, await preview())
  assert.deepEqual(Object.keys(result).sort(), ['amountAtoms', 'checkpoint', 'distinctAddressCount', 'fingerprint',
    'issueId', 'profileId', 'recipientCount', 'title', 'totalAtoms'])
  assert.notEqual(result.fingerprint, (await preview({ amountAtoms: '1250001' })).fingerprint)
  await assert.rejects(preview({ checkpoint: alternate }), /gateway could not verify/)
  setGateway(alternate)
  const otherChain = await preview({ checkpoint: alternate })
  assert.equal(otherChain.recipientCount, 1)
  assert.notEqual(result.fingerprint, otherChain.fingerprint)
  setGateway(checkpoint)
  assert.equal(JSON.stringify(result).includes(recipient.email), false)
  assert.equal(JSON.stringify(result).includes(address), false)

  save(recipient, otherAddress)
  const revised = await preview()
  assert.equal(revised.totalAtoms, result.totalAtoms)
  assert.notEqual(revised.fingerprint, result.fingerprint)
  newsletter.savePreference(recipient, false)
  assert.equal((await preview()).recipientCount, 0)
  assert.notEqual((await preview()).fingerprint, revised.fingerprint)
  newsletter.savePreference(recipient, true)
  save(recipient, null)
  assert.equal((await preview()).totalAtoms, '0')
})

test('a shared destination shows two members but one destination and total uses exact integer arithmetic', async (t) => {
  const { add, preview } = await fixture(t)
  add('first')
  add('second')
  const amountAtoms = '9007199254740993'
  const result = await preview({ amountAtoms })
  assert.equal(result.recipientCount, 2)
  assert.equal(result.distinctAddressCount, 1)
  assert.equal(result.totalAtoms, '18014398509481986')
  await assert.rejects(preview({ issueId: 'unknown' }), /issue ID/)
  await assert.rejects(preview({ checkpoint: 'different' }), /block-one checkpoint/)
  for (const amountAtoms of [0, '0', '-1', '1.25', '01', '9223372036854775808']) {
    await assert.rejects(preview({ amountAtoms }), /whole number/)
  }
  await assert.rejects(preview({ amountAtoms: '9223372036854775807' }), /total exceeds/)
})

test('approval rechecks consent, survives reopening and accepts only the approved issue fingerprint', async (t) => {
  const { db, newsletter, add, save, preview, approve, options, setGateway } = await fixture(t)
  assert.equal(issueDistributionApprovalStatus(options), null)
  const blank = await preview()
  await assert.rejects(approve(blank.fingerprint), /no eligible recipients/)
  const user = add('approver-recipient')
  const stale = await preview()
  save(user, otherAddress)
  await assert.rejects(approve(stale.fingerprint), /preview changed/)
  await assert.rejects(approve(stale.fingerprint, { checkpoint: alternate }), /gateway could not verify/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'member_issue_distribution_approval'").get().n, 0)

  const selected = await preview()
  const [first, repeat] = await Promise.all([approve(selected.fingerprint), approve(selected.fingerprint)])
  assert.deepEqual(first, repeat)
  assert.deepEqual(await approve(selected.fingerprint), first)
  assert.equal(first.totalAtoms, '1250000')
  assert.match(first.approvedAt, /^\d{4}-\d\d-\d\d /)
  const rows = db.prepare('SELECT * FROM member_issue_distribution_approval').all()
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]), [
    'issue_id', 'profile_id', 'checkpoint', 'fingerprint', 'amount_atoms', 'recipient_count', 'approved_at',
  ])
  assert.equal(rows[0].amount_atoms, '1250000')
  assert.equal(rows[0].recipient_count, 1)
  const changedAmount = await preview({ amountAtoms: '2500000' })
  await assert.rejects(approve(changedAmount.fingerprint, { amountAtoms: '2500000' }), /different preview is already approved/)
  newsletter.savePreference(user, false)
  await assert.rejects(approve(selected.fingerprint), /preview changed/)
  setGateway(alternate)
  assert.deepEqual(issueDistributionApprovalStatus(options), {
    issueId, profileId: selected.profileId, checkpoint, fingerprint: selected.fingerprint,
    amountAtoms: '1250000', recipientCount: 1, approvedAt: first.approvedAt,
  })
})

test('the validated amount stays fixed while the gateway check is in flight', async (t) => {
  const { add, options } = await fixture(t)
  add('recipient')
  const request = { ...options }
  const pending = previewIssueDistribution(request)
  request.amountAtoms = '-1'
  const selected = await pending
  assert.equal(selected.amountAtoms, options.amountAtoms)
  const approvalRequest = { ...options }
  const pendingApproval = approveIssueDistribution(approvalRequest, selected.fingerprint)
  approvalRequest.amountAtoms = '0'
  assert.equal((await pendingApproval).amountAtoms, options.amountAtoms)
})
