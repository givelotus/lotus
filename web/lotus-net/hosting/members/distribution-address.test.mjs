import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { distributionProfile, hostedDistributionWallet, openDistributionAddress, readHostedWalletIdentity } from './distribution-address.mjs'
import review from '../../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' }
import typeOneFixtures from '../../../../wallets/node-pwa/test/fixtures/xpiaddr_type1_vectors.json' with { type: 'json' }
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

test('a hosted receiving address is scoped to the active qualified testnet instance', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL, emailVerified INTEGER NOT NULL) STRICT')
  db.prepare('INSERT INTO user VALUES (?, ?, 1)').run(member.id, member.email)
  const id = 'lotus-v2-public-testnet-1'
  const proposed = review.profiles[id]
  const hostedProfile = { ...proposed, status: 'implemented-testnet', owner_approved: true, release_eligible: true,
    extension_signing_enabled: true,
    source_commit: '11'.repeat(20), source_tree: '22'.repeat(20), daemon_sha256: '33'.repeat(32),
    block_1_rpc_hex: '44'.repeat(32) }
  const hostedCheckpoint = hostedProfile.block_1_rpc_hex
  const profiles = { schema: 'lotus-v2/network-profiles/1', active_profiles: { testnet: id }, profiles: { [id]: hostedProfile } }
  const options = { profileId: id, profiles }
  assert.throws(() => distributionProfile(hostedCheckpoint, { profileId: id }), /qualified public testnet/)
  assert.throws(() => distributionProfile(checkpoint, options), /checkpoint differs/)
  assert.throws(() => distributionProfile(hostedCheckpoint, { profileId: id, profiles: review }), /qualified public testnet/)

  const regtest = openDistributionAddress(db, checkpoint)
  const local = regtest.read(member)
  regtest.update(member, { profileId: local.profile.id, checkpoint, address, revision: null })
  const feature = openDistributionAddress(db, hostedCheckpoint, options)
  const state = feature.read(member)
  assert.deepEqual(state.profile, { id, checkpoint: hostedCheckpoint, addressHrp: 'txpi', network: 'test' })
  assert.equal(state.address, null)
  const request = { profileId: id, checkpoint: hostedCheckpoint, revision: null, address }
  assert.throws(() => feature.update(member, request), { status: 400 })
  const vector = typeOneFixtures.vectors.find(vector => vector.hrp === state.profile.addressHrp && vector.address.includes('k'))
  const testAddress = vector.address
  const uppercase = testAddress.toUpperCase()
  assert.throws(() => feature.update(member, { ...request, address: uppercase.replace('K', 'K') }), { status: 400 })
  assert.equal(feature.update(member, { ...request, address: ` ${uppercase} ` }).address, testAddress)
  assert.equal(regtest.read(member).address, address)

  const { genesis_rpc_hex: genesis, signing_chain_id_hex: chain_id, chronik_index_profile_id: profile_id } = hostedProfile
  const anchor = { height: '2', block_id: '55'.repeat(32) }
  const binding = { chain_id, genesis, profile_id }
  const rpc = { chain: 'test', blocks: 2, bestblockhash: anchor.block_id }
  const snapshot = { ...binding, height: '2', tip: anchor.block_id, generation: '2', service_epoch: 'fixture-process' }
  const identity = {
    configVersion: 1, profileId: id, expectedCheckpoint: hostedCheckpoint, rpcGenesis: genesis, addressHrp: 'txpi',
    checkpoint: { height: 1, hash: hostedCheckpoint }, rpcBefore: rpc, rpcAfter: rpc, networkActive: true, peerCount: 1,
    chain: { family: 'bitcoin', kind: 'lotus-v2', genesis, chainid: chain_id, network: 'test', identifier: 'lotus-v2-test:' + genesis },
    explorer: { api_version: '1', ready: true, binding, indexed_anchor: anchor, authoritative_anchor: anchor,
      generation: snapshot.generation, service_epoch: snapshot.service_epoch },
    nativeCheckpoints: [genesis, hostedCheckpoint].map((blockId, height) => ({
      blockId, height: String(height), status: 'confirmed', version: '1', token: 'fixture-token', snapshot,
    })),
  }
  const ready = { ...identity, walletPayments: true }
  assert.equal(hostedDistributionWallet(identity, hostedProfile, id, hostedCheckpoint), null)
  assert.equal(hostedDistributionWallet(ready, hostedProfile, id, hostedCheckpoint), 'https://wallet.lotus.net/live.html')
  for (const change of [{ profileId: 'retired' }, { peerCount: 0 }, { expectedCheckpoint: checkpoint },
    { nativeCheckpoints: [] }]) {
    assert.equal(hostedDistributionWallet({ ...ready, ...change }, hostedProfile, id, hostedCheckpoint), null)
  }
})

test('the loopback request preserves the wallet Host and only reads a bounded identity response', async t => {
  const requests = []
  let status = 200
  let body = '{"observed":true}'
  const server = createServer((req, res) => {
    requests.push({ path: req.url, host: req.headers.host })
    res.writeHead(status, { 'content-type': 'application/json', location: '/other' })
    res.end(body)
  }).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const { port } = server.address()
  assert.deepEqual(await readHostedWalletIdentity(port), { observed: true })
  status = 302
  assert.equal(await readHostedWalletIdentity(port), null)
  status = 200
  body = JSON.stringify('x'.repeat(33_000))
  assert.equal(await readHostedWalletIdentity(port), null)
  assert.deepEqual(requests, Array(3).fill({ path: '/node-profile', host: 'wallet.lotus.net' }))
})
