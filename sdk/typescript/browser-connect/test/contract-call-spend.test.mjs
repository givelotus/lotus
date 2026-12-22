import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  LOTUS_REGTEST_CAIP2,
  WalletConnectError,
  checkSessionAllowanceScope,
  validateContractCallIntent,
} from '../dist/index.js'

function artifact(contract, root, methods) {
  return {
    schema: 'lotus/contract-artifact/2',
    contract,
    constructor: [],
    methods: methods.map((name) => ({ name })),
    policy: { root: root.repeat(32) },
  }
}

const CONTROLLER = artifact('AmmController', 'c1', ['swap'])
const RESERVE = artifact('AmmReserve', 'e1', ['release', 'absorb'])
const AUTHORITY = artifact('ReserveAuthority', 'a1', ['approve'])
const ORDER = artifact('LimitOrder', 'd1', ['fill'])

const coin = (root) => ({ value: '10000', branches: [root.repeat(32)], paths: [[0]] })

function ammCall() {
  return {
    kind: 'contractCall',
    artifact: CONTROLLER,
    method: 'swap',
    contractInputs: [
      {
        prevTxid: '01'.repeat(32),
        prevIndex: 0,
        spend: { path: [0], witnesses: [{ artifact: CONTROLLER, method: 'swap', args: { amountIn: 500n } }] },
      },
      {
        prevTxid: '02'.repeat(32),
        prevIndex: 0,
        coin: { value: '90000', branches: ['e1'.repeat(32), 'a1'.repeat(32)], paths: [[0, 1]] },
        spend: {
          path: [0, 1],
          witnesses: [
            { artifact: RESERVE, method: 'release', args: { amount: 480n } },
            { artifact: AUTHORITY, method: 'approve', args: { signature: null } },
          ],
        },
      },
      {
        prevTxid: '03'.repeat(32),
        prevIndex: 1,
        spend: { path: [0], witnesses: [{ artifact: RESERVE, method: 'absorb' }] },
      },
    ],
    outputs: [{ value: 480n, recipient: 'rxpi1qtaker' }],
  }
}

describe('contractCall spend: one artifact, method, args and path per contract input', () => {
  it('validates a 3-contract-input AMM-shaped call', () => {
    const v = validateContractCallIntent(ammCall(), LOTUS_REGTEST_CAIP2)
    assert.equal(v.contractInputs.length, 3)
    assert.deepEqual(v.contractInputs[0].spend.path, [0])
    assert.equal(v.contractInputs[0].spend.witnesses[0].artifact.contract, 'AmmController')
    assert.equal(v.contractInputs[0].spend.witnesses[0].args.amountIn, 500n)
    assert.deepEqual(v.contractInputs[1].spend.path, [0, 1])
    assert.deepEqual(
      v.contractInputs[1].spend.witnesses.map((w) => [w.artifact.contract, w.method]),
      [['AmmReserve', 'release'], ['ReserveAuthority', 'approve']],
    )
    assert.equal(v.contractInputs[1].spend.witnesses[1].args.signature, null)
    assert.deepEqual(v.contractInputs[2].spend.witnesses[0].args, {})
  })

  it('validates a 2-order sweep', () => {
    const fill = (txid, amount) => ({
      prevTxid: txid,
      prevIndex: 0,
      coin: coin('d1'),
      spend: { path: [0], witnesses: [{ artifact: ORDER, method: 'fill', args: { amount } }] },
    })
    const v = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact: ORDER,
        method: 'fill',
        contractInputs: [fill('0a'.repeat(32), 100n), fill('0b'.repeat(32), 250n)],
        outputs: [{ value: 350n, recipient: 'rxpi1qtaker' }],
      },
      LOTUS_REGTEST_CAIP2,
    )
    assert.deepEqual(
      v.contractInputs.map((i) => i.spend.witnesses[0].args.amount),
      [100n, 250n],
    )
  })

  it('rejects a witness count that differs from the path length', () => {
    const fewer = ammCall()
    fewer.contractInputs[1].spend.witnesses.pop()
    assert.throws(
      () => validateContractCallIntent(fewer),
      (err) =>
        err instanceof WalletConnectError &&
        /contractInputs\[1\]\.spend has 1 witnesses for a path of 2 branches/.test(err.message),
    )
    const more = ammCall()
    more.contractInputs[0].spend.witnesses.push({ artifact: RESERVE, method: 'absorb' })
    assert.throws(() => validateContractCallIntent(more), /2 witnesses for a path of 1 branches/)
  })

  it('rejects malformed paths and witnesses', () => {
    const withSpend = (spend) => {
      const call = ammCall()
      call.contractInputs[0].spend = spend
      return call
    }
    const w = { artifact: CONTROLLER, method: 'swap' }
    for (const path of [[], [1, 0], [0, 0], [4], [0, 1, 2, 3, 3], [-1], [0.5], 'bad']) {
      assert.throws(() => validateContractCallIntent(withSpend({ path, witnesses: [w] })), WalletConnectError)
    }
    assert.throws(() => validateContractCallIntent(withSpend({ path: [0], witnesses: 'bad' })), WalletConnectError)
    assert.throws(() => validateContractCallIntent(withSpend({ path: [0], witnesses: [null] })), WalletConnectError)
    assert.throws(
      () => validateContractCallIntent(withSpend({ path: [0], witnesses: [{ artifact: { ...CONTROLLER, schema: 'x' }, method: 'swap' }] })),
      /witnesses\[0\] artifact must have schema/,
    )
    assert.throws(
      () => validateContractCallIntent(withSpend({ path: [0], witnesses: [{ artifact: CONTROLLER, method: 'bad-name!' }] })),
      /witnesses\[0\] method must be a valid identifier/,
    )
    assert.throws(
      () => validateContractCallIntent(withSpend({ path: [0], witnesses: [{ artifact: CONTROLLER, method: 'swap', args: { x: 1.5 } }] })),
      /Unsupported contractInputs\[0\]\.spend\.witnesses\[0\] argument value/,
    )
  })

  it('still validates a 0.2.0-shaped single-input call', () => {
    const v = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact: ORDER,
        method: 'fill',
        args: { amount: 100n, signature: null },
        contractInputs: [{ prevTxid: '0a'.repeat(32), prevIndex: 0, coin: coin('d1') }],
        outputs: [{ value: 100n, recipient: 'rxpi1qtaker' }],
      },
      LOTUS_REGTEST_CAIP2,
    )
    assert.equal(v.contractInputs.length, 1)
    assert.equal(v.contractInputs[0].spend, undefined)
    assert.equal(v.method, 'fill')
    assert.equal(v.args.amount, 100n)
  })

  it('scopes a session allowance to every witness, not only the top-level artifact', () => {
    const grant = {
      expiresAt: Date.now() + 60_000,
      allowedKinds: ['contractCall'],
      allowedContractRoots: ['c1'.repeat(32), 'e1'.repeat(32)],
      allowedMethods: ['swap', 'release', 'absorb'],
      maxPerTxAtoms: 10_000n,
      maxTotalAtoms: 10_000n,
      spentAtoms: 0n,
    }
    const denied = checkSessionAllowanceScope(grant, ammCall())
    assert.equal(denied.allowed, false)
    assert.match(denied.reason, /(a1){32}" is not in allowedContractRoots/)

    const widened = {
      ...grant,
      allowedContractRoots: [...grant.allowedContractRoots, 'a1'.repeat(32)],
    }
    const methodDenied = checkSessionAllowanceScope(widened, ammCall())
    assert.equal(methodDenied.allowed, false)
    assert.match(methodDenied.reason, /"approve" is not in allowedMethods/)

    const allowed = checkSessionAllowanceScope(
      { ...widened, allowedMethods: [...grant.allowedMethods, 'approve'] },
      ammCall(),
    )
    assert.equal(allowed.allowed, true, allowed.reason)

    const malformed = ammCall()
    malformed.contractInputs[0].spend = { path: [0], witnesses: 'x' }
    assert.equal(checkSessionAllowanceScope(widened, malformed).allowed, false)
  })
})
