import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createTradeCircles, TradeCircleError } from './trade-circles.mjs'
import { encodeTyped } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const owner = 'account-id-for-owner'
const author = 'account-id-for-author'
const reader = 'account-id-for-reader'
const outsider = 'account-id-for-outsider'
const post = { action: 'post', kind: 'offer', title: 'Sharpen garden tools', details: 'Hand tools only.' }

function seedUsers(db, users = [owner, author, reader, outsider]) {
  db.exec('CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL) STRICT')
  const insert = db.prepare('INSERT INTO user (id, email) VALUES (?, ?)')
  for (const id of users) insert.run(id, `${id}@example.test`)
}

function openStore(t, users) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  seedUsers(db, users)
  return createTradeCircles(db)
}

function createCircle(store, name = 'Neighborhood workshop') {
  return store.change(owner, { action: 'create', name }).at(-1)
}

function joinCircle(store, user, invite) {
  return store.change(user, { action: 'join', invite })
}

function failsWith(status) {
  return error => error instanceof TradeCircleError && error.status === status
}

test('join returns the requested group for a new or existing member when asked', t => {
  const store = openStore(t)
  const first = createCircle(store, 'Garden circle')
  const second = createCircle(store, 'Bike circle')
  const join = invite => store.change(reader, { action: 'join', invite, returnJoinedGroup: true })
  assert.equal(join(first.invite).joinedGroupId, first.id)
  assert.equal(join(second.invite).joinedGroupId, second.id)
  assert.deepEqual(join(first.invite), { groups: store.view(reader), joinedGroupId: first.id })
  assert.deepEqual(joinCircle(store, reader, first.invite), store.view(reader))
})

test('the seller in an offer or wanted listing can share a regtest receiving address only with their buyer', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  for (const user of [author, reader, outsider]) joinCircle(store, user, invite)
  const hash = new Uint8Array(32).fill(41)
  const address = encodeTyped('rxpi', hash, 1)
  for (const kind of ['offer', 'wanted']) {
    const [{ listings: [listing] }] = store.change(author, { ...post, circleId, kind, price: '12.5' })
    const listingId = listing.id
    const respond = (user) => store.change(user, { action: 'respond', circleId, listingId, note: 'See you Saturday.' })
    const [{ listings: [withReply] }] = respond(reader)
    const [{ id: responseId }] = withReply.responses
    respond(outsider)
    const command = { action: 'receiving-address', circleId, listingId, responseId, address }
    const seller = kind === 'offer' ? author : reader
    const buyer = kind === 'offer' ? reader : author
    const replies = (user) => store.view(user)[0].listings.find(({ id }) => id === listingId).responses
    for (const user of [owner, buyer, outsider]) assert.throws(() => store.change(user, command), failsWith(404))
    for (const invalid of [encodeTyped('txpi', hash, 1), encodeTyped('rxpi', hash, 0), 'bad']) {
      assert.throws(() => store.change(seller, { ...command, address: invalid }), failsWith(400))
    }
    store.change(seller, { ...command, address: address.toUpperCase() })
    assert.equal(replies(buyer).find(({ id }) => id === responseId).receivingAddress, address)
    assert.equal(replies(owner).length, 0)
    assert.equal(replies(outsider)[0].receivingAddress, undefined)
    store.change(owner, { action: 'pause', circleId, paused: true })
    assert.equal(replies(buyer).find(({ id }) => id === responseId).receivingAddress, undefined)
    assert.throws(() => store.change(seller, command), failsWith(409))
    store.change(seller, { ...command, address: null })
    store.change(owner, { action: 'pause', circleId, paused: false })
    assert.equal(replies(buyer).find(({ id }) => id === responseId).receivingAddress, undefined)
  }
})

test('buyer references are private and bound to the active shared address and revision', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  for (const user of [author, reader, outsider]) joinCircle(store, user, invite)
  const address = encodeTyped('rxpi', new Uint8Array(32).fill(41), 1)
  const otherAddress = encodeTyped('rxpi', new Uint8Array(32).fill(42), 1)
  const transactionId = 'ab'.repeat(32)
  for (const kind of ['offer', 'wanted']) {
    const [{ listings: [{ id: listingId }] }] = store.change(author, { ...post, circleId, kind, price: '12.5' })
    const respond = user => store.change(user, { action: 'respond', circleId, listingId, note: 'See you Saturday.' })
    const [{ listings: [{ responses: [{ id: responseId }] }] }] = respond(reader)
    if (kind === 'offer') respond(outsider)
    const buyer = kind === 'offer' ? reader : author
    const seller = kind === 'offer' ? author : reader
    const thread = user => store.view(user)[0]?.listings.find(({ id }) => id === listingId)
      .responses.find(({ id }) => id === responseId)
    const reference = { action: 'payment-reference', circleId, listingId, responseId, transactionId }
    const share = { action: 'receiving-address', circleId, listingId, responseId }
    assert.throws(() => store.change(buyer, reference), failsWith(409))
    store.change(seller, { ...share, address })
    const submit = { ...reference, paymentVersion: thread(buyer).paymentVersion }
    assert.match(submit.paymentVersion, /^[0-9A-F]{32}$/)
    for (const user of [seller, owner, outsider]) assert.throws(() => store.change(user, submit), failsWith(404))
    for (const invalid of ['abc', 'g'.repeat(64), 'a'.repeat(65), undefined]) {
      assert.throws(() => store.change(buyer, { ...submit, transactionId: invalid }), failsWith(400))
    }
    store.change(buyer, { ...submit, transactionId: ' ' + transactionId.toUpperCase() + ' ' })
    assert.equal(thread(seller).transactionId, transactionId)
    assert.equal(thread(seller).paymentVersion, undefined)
    assert.equal(thread(buyer).transactionId, transactionId)
    for (const user of [owner, outsider]) assert.equal(thread(user), undefined)
    assert.throws(() => store.change(buyer, { ...submit, transactionId: null }), failsWith(409))
    store.change(seller, { ...share, address })
    assert.equal(thread(seller).transactionId, transactionId)
    const current = { ...submit, paymentVersion: thread(buyer).paymentVersion }
    store.change(owner, { action: 'pause', circleId, paused: true })
    assert.equal(thread(buyer).transactionId, undefined)
    assert.equal(thread(seller).transactionId, transactionId)
    assert.throws(() => store.change(buyer, current), failsWith(409))
    store.change(owner, { action: 'pause', circleId, paused: false })
    store.change(buyer, { ...current, transactionId: null })
    assert.equal(thread(seller).transactionId, undefined)
    store.change(buyer, { ...current, paymentVersion: thread(buyer).paymentVersion })

    const stale = { ...current, paymentVersion: thread(buyer).paymentVersion }
    store.change(seller, { ...share, address: otherAddress })
    store.change(seller, { ...share, address })
    assert.equal(thread(seller).transactionId, undefined)
    assert.throws(() => store.change(buyer, stale), failsWith(409))
    store.change(buyer, { ...current, paymentVersion: thread(buyer).paymentVersion })
    const beforeClose = thread(buyer).paymentVersion
    const close = { action: 'set-listing-closed', circleId, listingId, closed: true }
    store.change(author, close)
    assert.equal(thread(seller).transactionId, undefined)
    store.change(author, { ...close, closed: false })
    assert.equal(thread(buyer).transactionId, undefined)
    assert.throws(() => store.change(buyer, { ...current, paymentVersion: beforeClose }), failsWith(409))
    store.change(seller, { ...share, address })
    assert.throws(() => store.change(buyer, { ...current, paymentVersion: beforeClose }), failsWith(409))
    store.change(buyer, { ...current, paymentVersion: thread(buyer).paymentVersion })
    const memberRef = store.view(owner)[0].members.find(member =>
      member.memberRef === store.view(owner)[0].listings.find(({ id }) => id === listingId).authorRef).memberRef
    store.change(owner, { action: 'set-member-suspended', circleId, memberRef, suspended: true })
    assert.equal(thread(reader).transactionId, undefined)
    store.change(owner, { action: 'set-member-suspended', circleId, memberRef, suspended: false })
    assert.equal(thread(author).transactionId, undefined)
  }
})

test('only circle members see listings, and only the owner sees the current invite', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  assert.match(invite, /^[A-Za-z0-9_-]{32}$/)
  assert.deepEqual(joinCircle(store, author, invite), [{
    id: circleId, name: 'Neighborhood workshop', role: 'member', paused: false, invite: null, listings: [],
  }])
  assert.equal(joinCircle(store, author, invite).length, 1)

  const [{ listings: [listing] }] = store.change(author, { ...post, circleId, price: '4.200000' })
  const publicFields = {
    id: listing.id,
    kind: post.kind,
    title: post.title,
    details: post.details,
    price: '4.200000',
    closed: false,
    mine: true,
    responses: [],
  }
  assert.deepEqual(listing, publicFields)
  const [ownerView] = store.view(owner)
  assert.deepEqual(ownerView.listings, [{ ...publicFields, mine: false, authorRef: ownerView.members[0].memberRef }])
  assert.deepEqual(store.view(outsider), [])
  assert.throws(() => store.change(outsider, { ...post, circleId }), failsWith(404))
  assert.throws(() => store.change(author, { action: 'rotate', circleId }), failsWith(403))
  const [rotated] = store.change(owner, { action: 'rotate', circleId })
  assert.notEqual(rotated.invite, invite)
  assert.throws(() => joinCircle(store, outsider, invite), failsWith(404))
  assert.equal(joinCircle(store, outsider, rotated.invite)[0].id, circleId)
})

test('only a host can suspend a group member, with closed listings and retired payment addresses', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  const other = createCircle(store, 'Other group')
  for (const user of [author, reader, outsider]) joinCircle(store, user, invite)
  joinCircle(store, author, other.invite)
  const [{ memberRef }, { memberRef: readerRef }] = store.view(owner)[0].members
  assert.notEqual(memberRef, store.view(owner)[1].members[0].memberRef)
  const address = encodeTyped('rxpi', new Uint8Array(32).fill(41), 1)
  const command = { action: 'set-member-suspended', circleId, memberRef, suspended: true }
  const listingFor = (user, id) => store.view(user)[0].listings.find(item => item.id === id)
  const addListing = (user, kind) => store.change(user, { ...post, kind, circleId, price: '12.5' })[0].listings[0].id
  const addResponse = (user, listingId) => {
    store.change(user, { action: 'respond', circleId, listingId, note: 'Keep this message.' })
    return listingFor(user, listingId).responses[0].id
  }
  const hostOffer = addListing(owner, 'offer')
  const authorOffer = addListing(author, 'offer')
  const readerWanted = addListing(reader, 'wanted')
  const authorBuy = addResponse(author, hostOffer)
  const readerBuy = addResponse(reader, authorOffer)
  const authorSell = addResponse(author, readerWanted)
  const outsiderBuy = addResponse(outsider, hostOffer)
  const payment = (listingId, responseId) => ({ action: 'receiving-address', circleId, listingId, responseId, address })
  store.change(owner, payment(hostOffer, authorBuy))
  store.change(owner, payment(hostOffer, outsiderBuy))
  store.change(author, payment(authorOffer, readerBuy))
  store.change(author, payment(readerWanted, authorSell))
  const reply = { action: 'reply', circleId, listingId: hostOffer, responseId: authorBuy, note: 'You can keep this reply.' }
  store.change(owner, reply)
  assert.throws(() => store.change(reader, command), failsWith(403))
  assert.throws(() => store.change(owner, { ...command, memberRef: { toString: null } }), failsWith(400))
  assert.throws(() => store.change(owner, { ...command, circleId: other.id, memberRef: readerRef }), failsWith(404))
  store.change(owner, command)
  store.change(owner, command)
  assert.deepEqual(store.view(author).map(circle => circle.id), [other.id])
  assert.throws(() => joinCircle(store, author, invite), failsWith(403))
  const { invite: rotated } = store.change(owner, { action: 'rotate', circleId })[0]
  assert.throws(() => joinCircle(store, author, rotated), failsWith(403))
  assert.throws(() => store.change(author, { ...post, circleId }), failsWith(404))
  assert.throws(() => store.change(owner, reply), failsWith(409))
  assert.throws(() => store.change(owner, payment(hostOffer, authorBuy)), failsWith(409))
  assert.equal(listingFor(reader, authorOffer).closed, true)
  assert.equal(listingFor(reader, authorOffer).responses[0].note, 'Keep this message.')
  assert.equal(listingFor(reader, readerWanted).responses[0].receivingAddress, undefined)
  assert.equal(listingFor(outsider, hostOffer).responses[0].receivingAddress, address)
  assert.equal(listingFor(owner, hostOffer).responses.find(item => item.id === authorBuy).suspended, true)
  store.change(owner, { ...command, suspended: false })
  assert.equal(listingFor(author, authorOffer).closed, true)
  const original = listingFor(author, hostOffer).responses[0]
  assert.equal(original.receivingAddress, undefined)
  assert.equal(original.reply, reply.note)
  assert.equal(listingFor(reader, readerWanted).responses[0].receivingAddress, undefined)
  assert.equal(store.view(reader)[0].members, undefined)
  for (const [seller, listingId, responseId] of [[owner, hostOffer, authorBuy], [author, readerWanted, authorSell]]) {
    const stale = payment(listingId, responseId)
    assert.throws(() => store.change(seller, stale), failsWith(409))
    const { addressEpoch } = listingFor(seller, listingId).responses.find(item => item.id === responseId)
    store.change(seller, { ...stale, addressEpoch })
    assert.equal(listingFor(seller, listingId).responses.find(item => item.id === responseId).receivingAddress, address)
    assert.throws(() => store.change(seller, { ...stale, address: null }), failsWith(409))
  }
})

test('a suspended membership frees an active group place but restoring it respects the limit', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  joinCircle(store, author, invite)
  const { memberRef } = store.view(owner)[0].members[0]
  const suspend = { action: 'set-member-suspended', circleId, memberRef, suspended: true }
  store.change(owner, suspend)
  for (let i = 0; i < 10; i++) store.change(author, { action: 'create', name: 'Active group ' + (i + 1) })
  assert.throws(() => store.change(owner, { ...suspend, suspended: false }),
    { status: 409, message: 'This member already belongs to 10 active trade groups.' })
  assert.equal(store.view(owner)[0].members[0].suspended, true)
  assert.equal(store.view(author).length, 10)
})

test('only the author can close a listing, retaining replies and retiring its payment addresses', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  joinCircle(store, author, invite)
  joinCircle(store, reader, invite)
  const listing = store.change(author, { ...post, circleId, price: '2' })[0].listings[0]
  const ref = { circleId, listingId: listing.id }
  const interest = { ...ref, action: 'respond', note: 'Can we meet on Saturday?' }
  const response = store.change(reader, interest)[0].listings[0].responses[0]
  const address = encodeTyped('rxpi', new Uint8Array(32).fill(11), 1)
  const share = { ...ref, action: 'receiving-address', responseId: response.id, address }
  const close = { ...ref, action: 'set-listing-closed', closed: true }
  const get = user => store.view(user)[0].listings[0]
  store.change(author, share)
  assert.throws(() => store.change(owner, close), failsWith(403))
  assert.throws(() => store.change(outsider, close), failsWith(404))
  assert.equal(get(reader).responses[0].receivingAddress, address)
  store.change(author, close)
  store.change(author, close)
  assert.equal(get(reader).closed, true)
  assert.equal(get(reader).responses[0].note, interest.note)
  assert.equal(get(reader).responses[0].receivingAddress, undefined)
  assert.equal(get(author).responses[0].receivingAddress, undefined)
  assert.throws(() => store.change(author, share), failsWith(409))
  assert.throws(() => store.change(reader, interest), failsWith(409))
  assert.throws(() => store.change(author, { ...ref, action: 'reply', responseId: response.id, note: 'Yes' }), failsWith(409))

  store.change(owner, { action: 'pause', circleId, paused: true })
  assert.throws(() => store.change(author, { ...close, closed: false }), failsWith(409))
  store.change(owner, { action: 'pause', circleId, paused: false })
  store.change(author, { ...close, closed: false })
  assert.equal(get(reader).closed, false)
  assert.equal(get(reader).responses[0].receivingAddress, undefined)
  store.change(author, share)
  assert.equal(get(reader).responses[0].receivingAddress, address)
})

test('existing listings and payment addresses migrate, and the new reference survives reopen', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-member-trade-migration-'))
  const file = join(dir, 'members.sqlite')
  let db = new DatabaseSync(file)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  seedUsers(db)
  const original = createTradeCircles(db)
  const { id: circleId, invite } = createCircle(original)
  joinCircle(original, reader, invite)
  const [{ listings: [{ id: listingId }] }] = original.change(owner, { ...post, circleId, price: '12.5' })
  const [{ listings: [{ responses: [{ id: responseId }] }] }] =
    original.change(reader, { action: 'respond', circleId, listingId, note: 'See you Saturday.' })
  const address = encodeTyped('rxpi', new Uint8Array(32).fill(41), 1)
  original.change(owner, { action: 'receiving-address', circleId, listingId, responseId, address })
  db.exec(`
    DROP TRIGGER member_trade_payment_version_on_insert;
    DROP TRIGGER member_trade_payment_version_on_address_change;
    ALTER TABLE member_trade_payment_address DROP COLUMN version;
    ALTER TABLE member_trade_payment_address DROP COLUMN transaction_id;
    DROP TRIGGER member_trade_access_on_join;
    DROP TABLE member_trade_access;
    ALTER TABLE member_trade_listing DROP COLUMN closed;
    ALTER TABLE member_trade_response DROP COLUMN address_epoch;
  `)
  const reopened = createTradeCircles(db)
  assert.equal(reopened.view(owner)[0].listings[0].closed, false)
  assert.equal(reopened.view(owner)[0].listings[0].title, post.title)
  assert.equal(reopened.view(reader)[0].id, circleId)
  assert.match(reopened.view(owner)[0].members[0].memberRef, /^[A-F0-9]{12}$/)
  const [thread] = reopened.view(reader)[0].listings[0].responses
  assert.equal(thread.receivingAddress, address)
  assert.match(thread.paymentVersion, /^[A-F0-9]{32}$/)
  const transactionId = 'cd'.repeat(32)
  reopened.change(reader, { action: 'payment-reference', circleId, listingId, responseId,
    paymentVersion: thread.paymentVersion, transactionId })
  db.close()
  db = new DatabaseSync(file)
  const restored = createTradeCircles(db)
  assert.equal(restored.view(owner)[0].listings[0].responses[0].transactionId, transactionId)
  const legacyWrite = db.prepare(`
    INSERT INTO member_trade_payment_address (response_id, profile_id, address)
    SELECT ?, profile_id, ? FROM member_trade_payment_address WHERE response_id = ?
    ON CONFLICT (response_id) DO UPDATE SET profile_id = excluded.profile_id, address = excluded.address
  `)
  legacyWrite.run(responseId, encodeTyped('rxpi', new Uint8Array(32).fill(42), 1), responseId)
  const [replaced] = restored.view(reader)[0].listings[0].responses
  assert.equal(replaced.transactionId, undefined)
  assert.notEqual(replaced.paymentVersion, thread.paymentVersion)
})

test('the owner can pause and moderate, while members can hide their own listings', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  joinCircle(store, author, invite)
  joinCircle(store, reader, invite)
  const [{ listings: [listing] }] = store.change(author, { ...post, circleId })
  const hide = { action: 'hide', circleId, listingId: listing.id }
  assert.throws(() => store.change(reader, hide), failsWith(403))
  assert.throws(() => store.change(author, { action: 'pause', circleId, paused: true }), failsWith(403))
  store.change(owner, { action: 'pause', circleId, paused: true })
  assert.equal(store.view(author)[0].paused, true)
  assert.equal(store.view(author)[0].listings.length, 1)
  assert.throws(() => joinCircle(store, outsider, invite), failsWith(409))
  assert.throws(() => store.change(author, { ...post, circleId }), failsWith(409))
  assert.throws(() => store.change(reader, {
    action: 'respond', circleId, listingId: listing.id, note: 'Available Friday?',
  }), failsWith(409))
  assert.deepEqual(store.change(owner, hide)[0].listings, [])

  store.change(owner, { action: 'pause', circleId, paused: false })
  const [{ listings: [wanted] }] = store.change(author, { ...post, circleId, kind: 'wanted' })
  assert.deepEqual(store.change(author, { ...hide, listingId: wanted.id })[0].listings, [])
})

test('only the author and individual responder can read a note and reply', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  for (const user of [author, reader, outsider]) joinCircle(store, user, invite)
  const [{ listings: [listing] }] = store.change(author, { ...post, circleId })
  const compose = { action: 'respond', circleId, listingId: listing.id, note: 'I have two sickles.' }
  const [{ listings: [readerListing] }] = store.change(reader, compose)
  const [response] = readerListing.responses
  assert.deepEqual(response, { id: response.id, note: compose.note, reply: null, mine: true })
  assert.throws(() => store.change(reader, compose), failsWith(409))
  assert.throws(() => store.change(author, compose), failsWith(403))
  const [otherCircle] = store.change(outsider, { ...compose, note: 'Available Friday?' })
  assert.deepEqual(otherCircle.listings[0].responses.map(item => item.note), ['Available Friday?'])
  assert.deepEqual(store.view(reader)[0].listings[0].responses, [response])
  assert.deepEqual(store.view(owner)[0].listings[0].responses, [])
  assert.equal(store.view(author)[0].listings[0].responses.length, 2)

  const reply = {
    action: 'reply', circleId, listingId: listing.id, responseId: response.id, note: 'Bring them Saturday.',
  }
  for (const user of [owner, reader, outsider]) {
    assert.throws(() => store.change(user, reply), failsWith(403))
  }
  const [{ listings: [otherListing] }] = store.change(author, { ...post, circleId })
  assert.throws(() => store.change(author, { ...reply, listingId: otherListing.id }), failsWith(404))
  store.change(author, reply)
  const updated = 'Bring them on Sunday instead.'
  store.change(author, { ...reply, note: updated })
  const responses = user => store.view(user)[0].listings.find(item => item.id === listing.id).responses
  assert.deepEqual(responses(reader), [{ ...response, reply: updated }])
  assert.deepEqual(responses(author)[0], { ...response, reply: updated, mine: false })
  assert.equal(responses(outsider)[0].reply, null)
  assert.deepEqual(responses(owner), [])
  store.change(owner, { action: 'pause', circleId, paused: true })
  assert.throws(() => store.change(author, reply), failsWith(409))
  store.change(owner, { action: 'hide', circleId, listingId: listing.id })
  assert.throws(() => store.change(reader, compose), failsWith(404))
})

test('validates plain text and exact XPI prices without reflecting rejected input', t => {
  const store = openStore(t)
  for (const name of ['', 'a'.repeat(81), 'wrong\nline', 'a@example.test']) {
    assert.throws(() => createCircle(store, name), failsWith(400))
  }
  const { id: circleId, invite } = createCircle(store, ' Workshop ')
  assert.equal(store.view(owner)[0].name, 'Workshop')
  joinCircle(store, author, invite)
  const send = input => store.change(owner, { ...post, circleId, ...input })
  for (const price of [null, 1, '-1.000000', '1.0000000', '1e6', '00.000000', '1.000000\n', '1234567890123456.000000']) {
    assert.throws(() => send({ price }), failsWith(400))
  }
  for (const input of [
    { kind: 'cash' }, { title: 'a'.repeat(121) }, { details: 'a'.repeat(1001) },
    { details: 'please contact person@example.test' }, { details: 'embedded\0nul' },
  ]) {
    assert.throws(() => send(input), failsWith(400))
  }
  const details = '<b>Text</b>\r\nSecond line'
  const [{ listings: [listing] }] = send({ price: '0.000000', details })
  assert.equal(listing.details, '<b>Text</b>\nSecond line')
  assert.equal(listing.price, '0.000000')
  assert.equal(send({ price: '12.5' })[0].listings[0].price, '12.500000')
  assert.equal(send({ price: '12' })[0].listings[0].price, '12.000000')
  assert.equal(send({ price: '' })[0].listings[0].price, '')
  for (const note of ['', 'a'.repeat(501), 'person@example.test']) {
    assert.throws(() => store.change(author, { action: 'respond', circleId, listingId: listing.id, note }), failsWith(400))
  }
  assert.throws(() => store.change(owner, { action: ['create'], name: 'another' }), failsWith(400))
  assert.equal(store.view(owner)[0].listings.length, 4)
})

test('circle membership and listing limits hold and hiding frees a listing slot', t => {
  const users = [owner, ...Array.from({ length: 25 }, (_, index) => `user-${index}`)]
  const store = openStore(t, users)
  const { id: circleId, invite } = createCircle(store)
  for (const user of users.slice(1, -1)) joinCircle(store, user, invite)
  assert.throws(() => joinCircle(store, users.at(-1), invite), failsWith(409))
  for (let i = 0; i < 9; i++) createCircle(store, `Circle ${i}`)
  assert.throws(() => createCircle(store, 'Another circle'), failsWith(409))
  for (let i = 0; i < 50; i++) store.change(owner, { ...post, circleId })
  assert.throws(() => store.change(owner, { ...post, circleId }), failsWith(409))
  const [{ listings: [listing] }] = store.view(owner)
  store.change(owner, { action: 'hide', circleId, listingId: listing.id })
  assert.equal(store.change(owner, { ...post, circleId })[0].listings.length, 50)
})

test('memberships, listings, private responses, and settings survive reopening the database', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-member-trade-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'members.sqlite')
  const db = new DatabaseSync(file)
  seedUsers(db)
  const store = createTradeCircles(db)
  const { id: circleId, invite } = createCircle(store)
  joinCircle(store, author, invite)
  const [{ listings: [listing] }] = store.change(author, { ...post, circleId })
  store.change(owner, { action: 'respond', circleId, listingId: listing.id, note: 'Two spades.' })
  const { memberRef } = store.change(owner, { action: 'pause', circleId, paused: true })[0].members[0]
  const suspend = { action: 'set-member-suspended', circleId, memberRef, suspended: true }
  const expected = store.change(owner, suspend)
  db.close()

  const reopened = new DatabaseSync(file)
  try {
    const restored = createTradeCircles(reopened)
    assert.deepEqual(restored.view(owner), expected)
    assert.deepEqual(restored.view(outsider), [])
    assert.deepEqual(restored.view(author), [])
    assert.throws(() => joinCircle(restored, author, invite), failsWith(403))
    restored.change(owner, { ...suspend, suspended: false })
    assert.equal(restored.view(author)[0].listings[0].responses[0].note, 'Two spades.')
  } finally {
    reopened.close()
  }
})

test('reports are private, idempotent, and resolved by the group host', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  joinCircle(store, author, invite)
  joinCircle(store, reader, invite)
  const [{ listings: [{ id: listingId }] }] = store.change(author, { ...post, circleId })
  const command = { action: 'report', circleId, listingId, reason: 'private-info' }
  assert.throws(() => store.change(outsider, command), failsWith(404))
  assert.throws(() => store.change(author, command), failsWith(403))
  assert.throws(() => store.change(reader, { ...command, reason: 'private free text' }), failsWith(400))
  store.change(reader, command)
  store.change(reader, command)
  store.change(reader, { action: 'respond', circleId, listingId, note: 'A private message to the seller.' })

  const [{ reportsToReview: [queue], listings }] = store.view(owner)
  assert.deepEqual(Object.keys(queue).sort(), ['id', 'listingId', 'reason', 'title'])
  assert.equal(queue.reason, 'private-info')
  assert.deepEqual(listings[0].responses, [])
  assert.equal(store.view(owner)[0].reportsToReview.length, 1)
  assert.equal(store.view(author)[0].reportsToReview, undefined)
  assert.equal(store.view(author)[0].myReports, undefined)

  const decision = { action: 'review-report', circleId, reportId: queue.id, outcome: 'kept' }
  assert.throws(() => store.change(reader, decision), failsWith(403))
  assert.throws(() => store.change(outsider, decision), failsWith(404))
  const other = createCircle(store, 'Other group')
  assert.throws(() => store.change(owner, { ...decision, circleId: other.id }), failsWith(404))
  store.change(owner, decision)
  store.change(owner, decision)
  assert.equal(store.view(reader)[0].myReports[0].status, 'kept')
  assert.equal(store.view(reader)[0].listings.length, 1)

  joinCircle(store, outsider, invite)
  store.change(outsider, { ...command, reason: 'misleading' })
  const report = store.view(owner)[0].reportsToReview[0]
  store.change(owner, { ...decision, reportId: report.id, outcome: 'removed' })
  store.change(owner, { ...decision, reportId: report.id, outcome: 'removed' })
  assert.equal(store.view(outsider)[0].myReports[0].status, 'removed')
  assert.equal(store.view(outsider)[0].myReports[0].title, null)
  assert.equal(store.view(reader)[0].myReports[0].status, 'kept')
  assert.deepEqual(store.view(author)[0].listings, [])
})

test('author removal closes pending reports and keeps the listing contents out of receipts', t => {
  const store = openStore(t)
  const { id: circleId, invite } = createCircle(store)
  joinCircle(store, author, invite)
  joinCircle(store, reader, invite)
  const [{ listings: [{ id: listingId }] }] = store.change(author, { ...post, circleId })
  store.change(reader, { action: 'report', circleId, listingId, reason: 'spam' })
  store.change(author, { action: 'hide', circleId, listingId })
  assert.equal(store.view(owner)[0].reportsToReview, undefined)
  const [{ myReports: [receipt] }] = store.view(reader)
  assert.equal(receipt.status, 'removed')
  assert.equal(receipt.title, null)
})

test('deleting a listing author closes pending receipts and allows only the reporter to retry', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  seedUsers(db)
  const store = createTradeCircles(db)
  const { id: circleId, invite } = createCircle(store)
  for (const user of [author, reader, outsider]) joinCircle(store, user, invite)
  const [{ listings: [{ id: listingId }] }] = store.change(author, { ...post, circleId })
  const command = { action: 'report', circleId, listingId, reason: 'spam' }
  const id = store.change(reader, command)[0].myReports[0].id
  db.prepare('DELETE FROM user WHERE id = ?').run(author)
  assert.deepEqual(store.view(owner)[0].listings, [])
  assert.equal(store.view(owner)[0].reportsToReview, undefined)
  const [{ myReports: [receipt] }] = store.change(reader, command)
  assert.equal(receipt.id, id)
  assert.equal(receipt.status, 'removed')
  assert.equal(receipt.title, null)
  assert.throws(() => store.change(outsider, command), failsWith(404))
})
