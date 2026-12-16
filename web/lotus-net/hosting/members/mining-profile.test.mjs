import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import registry from '../../../../docs/lotus/network-profiles/v1.json' with { type: 'json' }
import typeOneFixtures from '../../../../wallets/node-pwa/test/fixtures/xpiaddr_type1_vectors.json' with { type: 'json' }
import { createMiningProfileStore, InvalidMiningLink, selectMiningProfile } from './mining-profile.mjs'

const { vectors } = typeOneFixtures
const profileId = registry.active_profiles.regtest
const expected = registry.profiles[profileId]
const [first, second] = vectors.filter(vector => vector.hrp === expected.native_address_hrp).map(vector => vector.address)
const wrongNetwork = vectors.find(vector => vector.hrp === 'xpi').address

function initialize(db) {
  db.exec("CREATE TABLE user (id TEXT PRIMARY KEY); INSERT INTO user VALUES ('member-a'), ('member-b');")
  return createMiningProfileStore(db)
}

test('links are private to a member and profile, persist after reopening, and can be unlinked', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lotus-mining-profile-'))
  let db
  let reopened
  try {
    const file = path.join(directory, 'members.sqlite')
    db = new DatabaseSync(file)
    const store = initialize(db)
    const empty = store.get('member-a')
    assert.deepEqual(empty, {
      profile: {
        id: profileId,
        network: expected.rpc_network,
        caip2: expected.caip2,
        genesis: expected.genesis_rpc_hex,
        signingChainId: expected.signing_chain_id_hex,
        addressHrp: expected.native_address_hrp,
      },
      address: null,
    })
    db.prepare('INSERT INTO member_mining_address VALUES (?, ?, ?)').run('member-a', 'retired-regtest-profile', first)
    assert.deepEqual(store.get('member-a'), empty)
    assert.equal(store.update('member-a', { profileId, address: ` ${first.toUpperCase()} ` }).address, first)
    assert.deepEqual(store.get('member-b'), empty)
    store.update('member-b', { profileId, address: first })
    store.update('member-a', { profileId, address: second })

    reopened = new DatabaseSync(file)
    const persisted = createMiningProfileStore(reopened)
    assert.equal(persisted.get('member-a').address, second)
    assert.deepEqual(persisted.update('member-a', { profileId, address: null }), empty)
    assert.deepEqual(store.get('member-a'), empty)
    assert.equal(persisted.get('member-b').address, first)
    assert.equal(reopened.prepare("SELECT address FROM member_mining_address WHERE profile_id = 'retired-regtest-profile'").get().address, first)

    reopened.prepare('DELETE FROM user WHERE id = ?').run('member-b')
    assert.deepEqual(persisted.get('member-b'), empty)
  } finally {
    reopened?.close()
    db?.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('invalid payloads leave the existing address intact', context => {
  const db = new DatabaseSync(':memory:')
  context.after(() => db.close())
  const store = initialize(db)
  store.update('member-a', { profileId, address: first })
  const vector = vectors.find(vector => vector.hrp === expected.native_address_hrp && vector.address.includes('k'))
  const nonAscii = vector.address.toUpperCase().replace('K', 'K')
  assert.throws(() => store.update('member-a', { profileId, address: nonAscii }), InvalidMiningLink)
  const badChecksum = second.slice(0, -1) + (second.endsWith('q') ? 'p' : 'q')
  const replacedHrp = expected.native_address_hrp + wrongNetwork.slice(wrongNetwork.indexOf('1'))
  for (const address of [
    wrongNetwork, badChecksum, replacedHrp, first[0].toUpperCase() + first.slice(1),
    `lotus:${first}`, `${expected.native_address_hrp}1`, '', 42, {},
  ]) {
    assert.throws(() => store.update('member-a', { profileId, address }), InvalidMiningLink)
  }
  for (const input of [
    null, { address: null }, { profileId }, { profileId: 'retired-regtest-profile', address: null },
    { profileId, address: second, walletPassword: 'must never be accepted' },
  ]) {
    assert.throws(() => store.update('member-a', input), InvalidMiningLink)
  }
  assert.equal(store.get('member-a').address, first)
  assert.equal(db.prepare('SELECT count(*) AS rows FROM member_mining_address').get().rows, 1)
})


test('an explicitly selected provisional testnet keeps links separate from regtest', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const regtest = initialize(db)
    const id = 'lotus-v2-testnet-placeholder-5e8fa08f'
    const testnet = createMiningProfileStore(db, id)
    const address = vectors.find(vector => vector.hrp === 'txpi').address
    assert.throws(() => selectMiningProfile('lotus-v2-testnet-placeholder-01ee783e'), /registered provisional/)
    regtest.update('member-a', { profileId, address: first })
    assert.equal(testnet.get('member-a').address, null)
    assert.equal(testnet.get('member-a').profile.network, 'test')
    assert.throws(() => testnet.update('member-a', { profileId: id, address: first }), InvalidMiningLink)
    assert.equal(testnet.update('member-a', { profileId: id, address }).address, address)
    assert.equal(regtest.get('member-a').address, first)
  } finally {
    db.close()
  }
})

test('selectMiningProfile derives rpcHashOrder from profile and hosted runtime identity for both orders', () => {
  const regtest = selectMiningProfile()
  assert.equal(regtest.rpcHashOrder, 'reverse-native')

  const testnetId = registry.active_profiles.testnet
  const testnetRow = registry.profiles[testnetId]
  const nativeHosted = selectMiningProfile(testnetId, { hosted: true, checkpoint: testnetRow.block_1_rpc_hex })
  assert.equal(nativeHosted.rpcHashOrder, testnetRow.rpc_genesis_byte_order)

  const genesisChronik = '01' + '23'.repeat(31)
  const genesisReversed = '23'.repeat(31) + '01'
  const checkpoint = '45' + '67'.repeat(31)
  const indexProfile = '89'.repeat(32)

  const runtimeNative = selectMiningProfile(testnetId, {
    hosted: true,
    checkpoint,
    identity: { genesisRpc: genesisChronik, genesisChronik, indexProfile, rpcGenesisByteOrder: 'native' },
  })
  assert.equal(runtimeNative.rpcHashOrder, 'native')
  assert.equal(runtimeNative.genesis, genesisChronik)
  assert.equal(runtimeNative.chronikGenesis, genesisChronik)

  const runtimeReversed = selectMiningProfile(testnetId, {
    hosted: true,
    checkpoint,
    identity: { genesisRpc: genesisReversed, genesisChronik, indexProfile, rpcGenesisByteOrder: 'reverse-native' },
  })
  assert.equal(runtimeReversed.rpcHashOrder, 'reverse-native')
  assert.equal(runtimeReversed.genesis, genesisReversed)
  assert.equal(runtimeReversed.chronikGenesis, genesisChronik)

  const inferredReversed = selectMiningProfile(testnetId, {
    hosted: true,
    checkpoint,
    identity: { genesisRpc: genesisReversed, genesisChronik, indexProfile },
  })
  assert.equal(inferredReversed.rpcHashOrder, 'reverse-native')

  assert.throws(() => selectMiningProfile(testnetId, {
    hosted: true,
    checkpoint,
    identity: { genesisRpc: genesisChronik, genesisChronik, indexProfile, rpcGenesisByteOrder: 'reverse-native' },
  }), /missing or malformed/)
})
