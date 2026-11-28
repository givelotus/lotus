import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LOTUS_V2_REGTEST, LOTUS_V2_NO_LOCK, decodeLotusV2Address, encodeLotusV2Address, encodeLotusV2Transaction,
} from '@frank/nakamoto/lotus-v2'
import { inspectIssuePayout } from '../scripts/issue-payout-wire.mjs'

const address = byte => encodeLotusV2Address(LOTUS_V2_REGTEST, 1, new Uint8Array(32).fill(byte))
const alice = address(1)
const bob = address(2)
const change = address(3)
const amount = 1_250_000n
const output = (address, value = amount) => ({
  value, branches: [decodeLotusV2Address(LOTUS_V2_REGTEST, address).value.root], paths: [[0]],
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
