import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { CoreProto, LotusProto } from '@givelotus/chronik-client'
import {
  LOTUS_REGTEST, LOTUS_NO_LOCK, decodeLotusAddress, encodeLotusAddress,
  decodeLotusTransaction, encodeLotusTransaction, lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus'
import review from '../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' }
import networkProfiles from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' }
import vectors from '../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json' with { type: 'json' }
import { openDistributionAddress } from '../../../web/lotus-net/hosting/members/distribution-address.mjs'
import { openFirstFunds } from '../../../web/lotus-net/hosting/members/first-funds.mjs'
import { createNewsletter } from '../../../web/lotus-net/hosting/members/newsletter.mjs'
import { parseLiveRecipient } from '../src/live-payment.js'
import { qualifiedHostedPaymentChain } from '../src/payment-chain.js'
import { decodeIssuePayout, hostedPayoutInspector, inspectIssuePayout } from '../scripts/issue-payout-wire.mjs'
import { fixtureIdentity } from './connect-fixture.js'

const address = byte => encodeLotusAddress(LOTUS_REGTEST, 1, new Uint8Array(32).fill(byte))
const alice = address(1)
const bob = address(2)
const change = address(3)
const amount = 1_250_000n
const output = (address, value = amount) => ({
  value, branches: [decodeLotusAddress(LOTUS_REGTEST, address).value.root], paths: [[0]],
})

test('hosted inspection selects the qualified signing domain and native hash order', () => {
  const id = 'lotus-v2-public-testnet-1'
  const proposed = review.profiles[id]
  const checkpoint = 'a1'.repeat(32)
  const profile = { ...proposed, status: 'implemented-testnet', owner_approved: true, release_eligible: true,
    extension_signing_enabled: true,
    source_commit: '11'.repeat(20), source_tree: '22'.repeat(20), daemon_sha256: '33'.repeat(32),
    block_1_rpc_hex: checkpoint }
  const registry = { schema: 'lotus-v2/network-profiles/1', active_profiles: { testnet: id }, profiles: { [id]: profile } }
  assert.throws(() => hostedPayoutInspector(id, checkpoint), /qualified public testnet/)
  assert.throws(() => hostedPayoutInspector(id, checkpoint, review), /qualified public testnet/)
  assert.throws(() => hostedPayoutInspector(id, 'fe'.repeat(32), registry), /checkpoint differs/)
  const inspector = hostedPayoutInspector(id, checkpoint, registry)
  const { chain } = qualifiedHostedPaymentChain(id, checkpoint, registry)
  const addressVectors = vectors.valid.filter(({ hrp }) => hrp === 'txpi')
  assert.ok(addressVectors.length > 0)
  for (const { address } of addressVectors) {
    assert.equal(parseLiveRecipient(address.toUpperCase(), chain), address)
    assert.throws(() => parseLiveRecipient(address), /regtest address/)
  }
  assert.throws(() => parseLiveRecipient(alice, chain), /testnet address/)
  assert.equal(parseLiveRecipient(alice.toUpperCase()), alice)
  assert.equal(chain.chainId, proposed.signing_chain_id_hex)
  assert.ok(Object.isFrozen(chain) && Object.isFrozen(chain.address))
  const recipient = encodeLotusAddress(chain, 1, new Uint8Array(32).fill(1))
  const changeAddress = encodeLotusAddress(chain, 1, new Uint8Array(32).fill(2))
  const destination = decodeLotusAddress(chain, recipient).value.root
  const output = { value: amount, branches: [destination], paths: [[0]] }
  const signedHex = wire([output])
  const transaction = inspector.decodeIssuePayout(signedHex)
  const { txid: expected } = lotusTransactionIdentities(chain, transaction.tx)
  const txid = Buffer.from(expected).toString('hex')
  assert.equal(transaction.txid, txid)
  assert.equal(transaction.rpcTxid, txid)
  assert.notEqual(decodeIssuePayout(signedHex).txid, txid)
  assert.equal(inspector.inspectFirstFundsPayment(signedHex, recipient, amount).txid, txid)
  assert.doesNotThrow(() => inspector.inspectIssuePayout(signedHex, changeAddress).assertRecipients([recipient], amount))
  assert.throws(() => inspector.inspectFirstFundsPayment(signedHex, alice, amount), /testnet receiving address/)
  assert.throws(() => inspector.inspectFirstFundsPayment(signedHex, recipient, amount - 1n), /this address and amount/)
  assert.throws(() => inspector.inspectIssuePayout(signedHex, changeAddress).assertRecipients([recipient, changeAddress], amount),
    /change address must differ/)
})

function wire(outputs) {
  return Buffer.from(encodeLotusTransaction(LOTUS_REGTEST, {
    lock: LOTUS_NO_LOCK,
    inputs: [{ kind: 'spend', prevTxid: new Uint8Array(32).fill(8), prevIndex: 0, sequence: 0xffffffff,
      pathIndex: 0, witnesses: [{ script: Uint8Array.of(0x51), siblings: [], arguments: [] }] }],
    outputs,
  })).toString('hex')
}

test('the wire matcher requires every output to be an exact recipient or the single approved change', () => {
  const payment = inspectIssuePayout(wire([output(bob), output(change, 20_000n), output(alice)]), change)
  assert.doesNotThrow(() => payment.assertRecipients([alice, bob], amount))
  assert.equal(payment.rpcTxid, Buffer.from(payment.txid, 'hex').reverse().toString('hex'))
  assert.throws(() => payment.assertRecipients([alice], amount), /outputs differ/)
  assert.throws(() => payment.assertRecipients([alice, bob], amount + 1n), /outputs differ/)
  assert.throws(() => payment.assertRecipients([alice, bob, change], amount), /change address must differ/)
  const excessChange = inspectIssuePayout(wire([output(alice), output(change), output(change)]), change)
  assert.throws(() => excessChange.assertRecipients([alice], amount), /outputs differ/)
  const shared = inspectIssuePayout(wire([output(alice), output(alice)]), change)
  assert.doesNotThrow(() => shared.assertRecipients([alice, alice], amount))
  assert.throws(() => shared.assertRecipients([alice], amount), /outputs differ/)
  const conditional = { ...output(alice), stateRoot: new Uint8Array(32).fill(9) }
  assert.throws(() => inspectIssuePayout(wire([conditional, output(bob)]), change), /plain native address/)
})

test('qualifiedHostedPaymentChain keeps the active testnet profile id as protocolId', () => {
  const id = networkProfiles.active_profiles.testnet
  const expectedProfile = networkProfiles.profiles[id]
  assert.ok(expectedProfile, 'Expected the active testnet profile in docs/lotus/network-profiles/v1.json')
  const { chain, profile } = qualifiedHostedPaymentChain(id, expectedProfile.block_1_rpc_hex, networkProfiles)
  assert.equal(profile.signing_chain_id_hex, expectedProfile.signing_chain_id_hex)
  assert.equal(chain.protocolId, id)
  assert.equal(chain.chainId, expectedProfile.signing_chain_id_hex)
  assert.equal(chain.genesisHash, expectedProfile.genesis_chronik_hex)
  assert.equal(chain.caip2, expectedProfile.caip2)
  assert.equal(chain.address.hrp, 'txpi')
  assert.ok(Object.isFrozen(chain))
  // The testnet it replaced stays registered but is no longer served.
  const retired = 'lotus-public-testnet-2'
  assert.notEqual(retired, id)
  assert.throws(() => qualifiedHostedPaymentChain(retired,
    networkProfiles.profiles[retired].block_1_rpc_hex, networkProfiles), /owner-approved/)
})

const run = promisify(execFile)
const bytes = hash => Buffer.from(hash, 'hex')
const reverse = hash => bytes(hash).reverse().toString('hex')
const issueId = 'a-gameplan-for-the-first-meetup'
const operatorScript = name => fileURLToPath(new URL('../../../web/lotus-net/hosting/members/' + name, import.meta.url))

async function payoutOperator(t, { captured, order, finalized }) {
  const directory = await mkdtemp(fileURLToPath(new URL('./.private-payout-', import.meta.url)))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rpcHash = order === 'native' ? hash => hash : reverse
  const blockOne = 'ab' + '90'.repeat(31)
  const checkpoint = rpcHash(blockOne)
  const identity = fixtureIdentity()
  if (captured) {
    // Known renamed regtest domain, with a synthetic block-one and index binding.
    const pins = networkProfiles.profiles['lotus-regtest-40c4d549']
    const genesis = rpcHash(pins.genesis_chronik_hex)
    identity.chain = { ...identity.chain, kind: 'lotus', identifier: 'lotus-regtest:' + genesis,
      genesis, chainid: pins.signing_chain_id_hex }
    identity.rpcGenesis = genesis
    Object.assign(identity.explorer.binding, { genesis: pins.genesis_chronik_hex, chain_id: pins.signing_chain_id_hex })
  }
  const { chain_id, genesis, profile_id } = identity.explorer.binding
  const declaredCapture = captured ? JSON.stringify({
    profile_pins: { rpc_chain_kind: 'lotus', rpc_network: 'regtest', native_address_hrp: 'rxpi',
      native_transaction_version: 7, signing_chain_id_hex: chain_id, chronik_index_profile_id: profile_id,
      caip2: 'bip122:' + identity.rpcGenesis.slice(0, 32), rpc_genesis_byte_order: order,
      genesis_rpc_hex: identity.rpcGenesis, genesis_chronik_hex: genesis },
    block_one: { height: 1, block_id_hex: blockOne, rpc_block_id_hex: checkpoint },
  }) : undefined
  identity.expectedCheckpoint = checkpoint
  identity.checkpoint.hash = checkpoint
  identity.chronikCheckpoint = blockOne
  identity.chronikGenesis = genesis
  const serviceEpoch = Buffer.alloc(16, 1)
  const tokenBase = serviceEpoch.toString('hex') + '0000000000000001' + chain_id + genesis + profile_id
    + blockOne + '0000000000000001'
  const finality = finalized ? '010000000000000001' : '000000000000000000'
  const token = captured ? '02' + tokenBase + finality : '01' + tokenBase
  const binding = { chainId: bytes(chain_id), genesis: bytes(genesis), profileId: bytes(profile_id) }
  const anchor = { height: 1n, blockId: bytes(blockOne) }
  const protoView = { ...binding, tip: anchor.blockId, height: 1n, serviceEpoch, generation: 1n }
  const jsonView = Object.fromEntries(Object.entries({
    chain_id: binding.chainId, genesis: bytes(rpcHash(genesis)), profile_id: binding.profileId,
    height: '1', tip: bytes(rpcHash(blockOne)), service_epoch: serviceEpoch, generation: '1',
  }).map(([key, value]) => [key, Buffer.isBuffer(value) ? value.toString('base64') : value]))
  const coverage = { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' }
  const tip = { chain: 'regtest', blocks: 1, bestblockhash: checkpoint }
  const anchorView = { block_id: blockOne, height: '1' }
  Object.assign(identity, { rpcBefore: tip, rpcAfter: tip, peerCount: 0 })
  Object.assign(identity.explorer, { indexed_anchor: anchorView, authoritative_anchor: anchorView })
  Object.assign(identity.snapshot.snapshot, { chain_id, height: '1', tip: blockOne })
  const chain = captured ? { ...LOTUS_REGTEST, chainId: chain_id, hash: { kind: 'blake3-tagged', tagPrefix: 'Lotus/' } } : LOTUS_REGTEST
  const makePayment = paymentAmount => {
    const signed = wire([{ ...output(alice, paymentAmount), branches: [decodeLotusAddress(chain, alice).value.root] }])
    const tx = decodeLotusTransaction(chain, Uint8Array.from(bytes(signed)))
    const id = Buffer.from(lotusTransactionIdentities(chain, tx).txid).toString('hex')
    assert.notEqual(id, reverse(id))
    return { signed, id, rpcID: rpcHash(id) }
  }
  const issue = makePayment(amount)
  const funds = makePayment(amount + 1n)
  const payments = [issue, funds]
  const submitted = new Set()
  const calls = []
  const faults = { wrongOrder: false, wrongTypedCheckpoint: false, confirmed: false }
  const node = createServer(async (req, res) => {
    const route = new URL(req.url, 'http://127.0.0.1')
    const json = (value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    const proto = (type, value) => res.writeHead(200, { 'content-type': 'application/x-protobuf' }).end(type.encode(value).finish())
    calls.push(req.url)
    if (route.pathname === '/node-profile') return json(identity)
    if (route.pathname === '/') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { method, params } = JSON.parse(Buffer.concat(chunks).toString())
      calls.push([method, params])
      const byWire = signed => payments.find(payment => payment.signed === signed)
      const byRpcID = id => payments.find(payment => payment.rpcID === id)
      const handlers = {
        getblockchaininfo: () => tip,
        getchainconfig: () => ({ version: 1, chain: identity.chain, address: { nativehrp: 'rxpi' } }),
        getnetworkinfo: () => ({ networkactive: false, connections: 0 }),
        getblockhash: () => params[0] === 0 ? identity.rpcGenesis : checkpoint,
        testmempoolaccept: () => {
          const payment = byWire(params[0][0])
          return [{ allowed: !!payment, txid: faults.wrongOrder ? reverse(payment.rpcID) : payment.rpcID }]
        },
        sendrawtransaction: () => {
          const { rpcID } = byWire(params[0])
          submitted.add(rpcID)
          return rpcID
        },
        getrawmempool: () => [...submitted],
        getrawtransaction: () => byRpcID(params[0])?.signed,
      }
      return json({ result: handlers[method]?.(), error: null })
    }
    if (route.pathname === '/status') return proto(LotusProto.LotusStatusResponse, {
      ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
      ready: true, binding, indexedAnchor: anchor, authoritativeAnchor: anchor, serviceEpoch, generation: 1n,
    })
    if (/^\/block\/[01]$/.test(route.pathname)) {
      const height = Number(route.pathname.at(-1))
      return proto(CoreProto.Block, { blockInfo: { ...CoreProto.BlockInfo.decode(new Uint8Array()), height,
        hash: height ? anchor.blockId : binding.genesis, sumInputSats: '0', sumCoinbaseOutputSats: '0',
        sumNormalOutputSats: '0', sumBurnedSats: '0' } })
    }
    if (/^\/explorer\/blocks\/by-height\/[01]$/.test(route.pathname)) {
      const height = Number(route.pathname.at(-1))
      if (height && route.searchParams.get('snapshot_token') !== token) return json({}, 409)
      const blockId = height ? (faults.wrongTypedCheckpoint ? bytes(reverse(blockOne)) : anchor.blockId) : binding.genesis
      return proto(LotusProto.LotusBlockResponse, { snapshot: protoView, snapshotToken: token, coverage,
        block: { headerWire: new Uint8Array(), finality: finalized ? 'finalized' : 'unknown', bodyAvailability: 'complete',
          summary: { blockId, prevId: bytes('00'.repeat(32)), height: BigInt(height), time: 1n, size: 134n,
            txCount: 1, confirmations: 1n, status: 'confirmed' } } })
    }
    const payment = payments.find(({ rpcID }) => route.pathname === '/explorer/transactions/by-id/' + rpcID)
    if (!payment || route.searchParams.get('snapshot_token') !== token) return json({}, 409)
    const envelope = { snapshot: jsonView,
      coverage: { from_height: '0', through_height: '1', scope: 'canonical_confirmed', complete: true } }
    if (!faults.confirmed) return json({ ...envelope, code: 'not_in_covered_chain' }, 404)
    return json({ ...envelope, snapshot_token: token, tx: { summary: { txid: bytes(payment.rpcID).toString('base64'),
      status: 'confirmed', location: { block_id: bytes(rpcHash(blockOne)).toString('base64'), height: '1', tx_index: 1 } } } })
  })
  node.listen(0, '127.0.0.1')
  await once(node, 'listening')
  t.after(async () => { node.closeAllConnections(); await new Promise(resolve => node.close(resolve)) })
  const port = String(node.address().port)
  const cookie = join(directory, 'fixture-cookie')
  await writeFile(cookie, 'fixture:local-test-only', { mode: 0o600 })
  for (const [name, payment] of [['issue', issue], ['funds', funds]]) await writeFile(join(directory, name + '.hex'), payment.signed)
  const db = new DatabaseSync(join(directory, 'members.sqlite'))
  db.exec('CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT NOT NULL, emailVerified INTEGER NOT NULL)')
  const member = { id: 'member', email: 'member@example.test' }
  db.prepare('INSERT INTO user VALUES (?, ?, 1)').run(member.id, member.email)
  const addresses = openDistributionAddress(db, checkpoint)
  const { profile, revision } = addresses.read(member)
  const link = addresses.update(member, { profileId: profile.id, checkpoint, revision, address: alice })
  createNewsletter(db).savePreference(member, true)
  const request = openFirstFunds(db, addresses).update(member, { checkpoint, revision: link.revision, requestId: null })
  db.close()
  const env = { PATH: process.env.PATH, LOTUS_MEMBER_STATE: directory, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_DISTRIBUTION_VASE_PORT: port, VASE_RPC_PORT: port, VASE_CHRONIK_PORT: port,
    VASE_REGTEST_COOKIE: cookie, VASE_REGTEST_CHECKPOINT: checkpoint, VASE_REGTEST_PROFILE: declaredCapture }
  async function command(script, args, extra = {}) {
    const { stdout } = await run(process.execPath, [operatorScript(script), ...args], { env: { ...env, ...extra } })
    return JSON.parse(stdout)
  }
  return { issue, funds, checkpoint, calls, faults, token, requestId: request.id,
    issueCmd: (...args) => command('distribution-preview.mjs', [issueId, ...args]),
    fundsCmd: (...args) => command('first-funds-queue.mjs', args), signedPath: name => join(directory, name + '.hex') }
}

for (const profile of [
  { captured: false, order: 'reverse-native' },
  { captured: true, order: 'reverse-native' },
  { captured: true, order: 'native', finalized: true },
]) {
  test(`private payout operators pin ${profile.captured ? 'v2' : 'v1'} snapshots with ${profile.order} RPC`, async t => {
    const { issue, funds, checkpoint, calls, faults, token, requestId, issueCmd, fundsCmd, signedPath } = await payoutOperator(t, profile)
    const { fingerprint } = await issueCmd(String(amount))
    await issueCmd(String(amount), '--approve', fingerprint)
    faults.wrongOrder = true
    await assert.rejects(issueCmd('--prepare', signedPath('issue'), change), /did not accept this exact signed transaction/)
    faults.wrongOrder = false
    const prepared = await issueCmd('--prepare', signedPath('issue'), change)
    assert.equal(prepared.txid, issue.id)
    assert.equal(prepared.sha256, createHash('sha256').update(bytes(issue.signed)).digest('hex'))
    assert.equal((await fundsCmd('--prepare', requestId, String(amount + 1n), signedPath('funds'), change)).txid, funds.id)
    faults.wrongTypedCheckpoint = true
    await assert.rejects(issueCmd('--submit', issue.id), /identity could not be verified/)
    assert.ok(!calls.some(call => Array.isArray(call) && ['getrawmempool', 'sendrawtransaction'].includes(call[0])))
    faults.wrongTypedCheckpoint = false
    assert.equal((await issueCmd('--reconcile')).state, 'unseen')
    assert.equal((await issueCmd('--submit', issue.id)).state, 'submitted')
    assert.equal((await issueCmd('--submit', issue.id)).state, 'pending')
    assert.equal((await fundsCmd('--submit', requestId, funds.id)).state, 'submitted')
    assert.equal((await fundsCmd('--reconcile', requestId, funds.id)).state, 'pending')
    faults.confirmed = true
    assert.equal((await issueCmd('--reconcile')).state, 'confirmed')
    assert.equal((await fundsCmd('--reconcile', requestId, funds.id)).state, 'confirmed')
    assert.ok(calls.includes('/explorer/blocks/by-height/1?snapshot_token=' + token))
    for (const payment of [issue, funds]) {
      assert.ok(calls.includes('/explorer/transactions/by-id/' + payment.rpcID + '?snapshot_token=' + token))
      assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'getrawtransaction'
        && call[1][0] === payment.rpcID && call[1][1] === false && call[1][2] === checkpoint))
    }
    assert.deepEqual(calls.filter(call => Array.isArray(call) && call[0] === 'sendrawtransaction'),
      [['sendrawtransaction', [issue.signed]], ['sendrawtransaction', [funds.signed]]])
  })
}
