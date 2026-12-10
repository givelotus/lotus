import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LOTUS_V2_REGTEST, LOTUS_V2_NO_LOCK, decodeLotusV2Address, encodeLotusV2Address,
  encodeLotusV2Transaction, lotusV2TransactionIdentities,
} from '@givelotus/nakamoto/lotus-v2'
import review from '../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' }
import networkProfiles from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' }
import vectors from '../../../sdk/fixtures/vase-v2-regtest/lotus_v2_address.json' with { type: 'json' }
import { parseLiveRecipient } from '../src/live-payment.js'
import { qualifiedHostedPaymentChain } from '../src/payment-chain.js'
import { decodeIssuePayout, hostedPayoutInspector, inspectIssuePayout } from '../scripts/issue-payout-wire.mjs'

const address = byte => encodeLotusV2Address(LOTUS_V2_REGTEST, 1, new Uint8Array(32).fill(byte))
const alice = address(1)
const bob = address(2)
const change = address(3)
const amount = 1_250_000n
const output = (address, value = amount) => ({
  value, branches: [decodeLotusV2Address(LOTUS_V2_REGTEST, address).value.root], paths: [[0]],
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
  const recipient = encodeLotusV2Address(chain, 1, new Uint8Array(32).fill(1))
  const changeAddress = encodeLotusV2Address(chain, 1, new Uint8Array(32).fill(2))
  const destination = decodeLotusV2Address(chain, recipient).value.root
  const output = { value: amount, branches: [destination], paths: [[0]] }
  const signedHex = wire([output])
  const transaction = inspector.decodeIssuePayout(signedHex)
  const { txid: expected } = lotusV2TransactionIdentities(chain, transaction.tx)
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
  return Buffer.from(encodeLotusV2Transaction(LOTUS_V2_REGTEST, {
    lock: LOTUS_V2_NO_LOCK,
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

test('qualifiedHostedPaymentChain maps canonical lotus-public-testnet-2 to the frozen SDK protocolId', () => {
  const id = 'lotus-public-testnet-2'
  const expectedProfile = networkProfiles.profiles[id]
  assert.ok(expectedProfile, 'Expected lotus-public-testnet-2 in docs/lotus/network-profiles/v1.json')
  const { chain, profile } = qualifiedHostedPaymentChain(id, expectedProfile.block_1_rpc_hex, networkProfiles)
  assert.equal(profile.signing_chain_id_hex, expectedProfile.signing_chain_id_hex)
  assert.equal(chain.protocolId, 'lotus-v2-public-testnet-2')
  assert.equal(chain.chainId, expectedProfile.signing_chain_id_hex)
  assert.equal(chain.address.hrp, 'txpi')
  assert.ok(Object.isFrozen(chain))
})
