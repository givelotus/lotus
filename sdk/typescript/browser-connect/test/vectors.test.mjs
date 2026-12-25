import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  collectExecutedSpentContractRoots,
  isContractContinuationOutput,
  reverseTxidHex,
  rpcTxidToWireHex,
  wireTxidToRpcHex,
} from '../dist/index.js'

const continuationVectors = JSON.parse(
  fs.readFileSync(new URL('../vectors/contract-continuation.json', import.meta.url), 'utf8'),
)
const txidByteOrderVectors = JSON.parse(
  fs.readFileSync(new URL('../vectors/txid-byte-order.json', import.meta.url), 'utf8'),
)

test('shared contract-continuation vectors (F1/F5)', () => {
  assert.ok(Array.isArray(continuationVectors.cases) && continuationVectors.cases.length > 0)
  for (const tc of continuationVectors.cases) {
    const actual = isContractContinuationOutput(
      tc.output,
      tc.spentContractRoots,
      tc.excludedRoots,
    )
    assert.equal(
      actual,
      tc.expectedContinuation,
      `continuation vector "${tc.name}" failed: ${tc.description}`,
    )
  }
})

test('shared executed-branch spent-contract-roots vectors (F5)', () => {
  assert.ok(
    Array.isArray(continuationVectors.spentRootCases) &&
      continuationVectors.spentRootCases.length > 0,
  )
  for (const tc of continuationVectors.spentRootCases) {
    const actual = [...collectExecutedSpentContractRoots(tc.spentInputs, tc.excludedRoots)].sort()
    const expected = [...tc.expectedSpentContractRoots].map((r) => r.toLowerCase()).sort()
    assert.deepEqual(
      actual,
      expected,
      `spent-root vector "${tc.name}" failed: ${tc.description}`,
    )
  }
})

test('shared real regtest txid byte-order vectors (S3)', () => {
  assert.ok(Array.isArray(txidByteOrderVectors.vectors) && txidByteOrderVectors.vectors.length > 0)
  for (const v of txidByteOrderVectors.vectors) {
    assert.notEqual(v.rpcTxid, v.wireTxid, `${v.name}: real txid must not be a palindrome`)
    assert.equal(rpcTxidToWireHex(v.rpcTxid), v.wireTxid, `${v.name}: rpcTxidToWireHex`)
    assert.equal(wireTxidToRpcHex(v.wireTxid), v.rpcTxid, `${v.name}: wireTxidToRpcHex`)
    assert.equal(reverseTxidHex(v.rpcTxid.toUpperCase()), v.wireTxid, `${v.name}: uppercase input`)
    assert.equal(rpcTxidToWireHex(v.rpcTxhash), v.wireTxhash, `${v.name}: rpcTxhash -> wireTxhash`)
    assert.equal(wireTxidToRpcHex(v.wireTxhash), v.rpcTxhash, `${v.name}: wireTxhash -> rpcTxhash`)
  }
  assert.throws(() => reverseTxidHex('not-a-txid'))
  assert.throws(() => reverseTxidHex('00'.repeat(31)))
})
