import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { distributionProfile } from './distribution-address.mjs'
import { observeIssueDistribution } from './distribution-observation.mjs'
import { openRegtestPayoutNode, readSignedHex } from './distribution-preview.mjs'
import {
  firstFundsReconciliationPage, pendingFirstFunds, pendingFirstFundsRequest, prepareFirstFunds, preparedFirstFunds,
  preparedFirstFundsQueue, reconcileFirstFunds, recordFirstFunds,
} from './first-funds.mjs'

function publicPayment({ id, txid, amountAtoms }) {
  return { requestId: id, txid, amountAtoms }
}

async function openHostedPayoutNode(profile, rpcHashOrder) {
  const env = process.env
  const ports = [env.VASE_RPC_PORT, env.VASE_CHRONIK_PORT]
  if (env.VITE_VASE_HOSTED_TESTNET !== '1'
      || env.VITE_VASE_TESTNET_REVIEW_PROFILE !== profile.id
      || env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT !== profile.checkpoint
      || env.VASE_TESTNET_CHECKPOINT !== profile.checkpoint || !env.VASE_TESTNET_COOKIE
      || ports.some(port => !/^[1-9]\d{3,4}$/.test(port ?? '') || Number(port) > 65535)
      || ports[0] === ports[1]) {
    throw new Error('Configure the qualified testnet loopback RPC and Chronik with the distribution profile and checkpoint.')
  }
  const { checkIdentity, chronikUrl, openRpcSession } = await import('../../../../wallets/vase-web/scripts/lab-node.mjs')
  const { fetchLoopbackNode } = await import('../../../../wallets/vase-web/scripts/loopback-node-fetch.mjs')
  const rpc = await openRpcSession()
  return { rpc, chronikUrl, rpcHashOrder, identity: () => checkIdentity(rpc), fetchChronik: fetchLoopbackNode }
}

async function checkPrepared(db, profile, id, txid, inspect, node, maySubmit) {
  const prepared = preparedFirstFunds(db, profile, id)
  if (!prepared || prepared.txid !== txid) throw new Error('Use the exact prepared transaction ID for this request.')
  const signed = inspect(prepared.signedHex, prepared.address, BigInt(prepared.amountAtoms))
  if (signed.txid !== txid || signed.sha256 !== prepared.sha256) {
    throw new Error('Saved signed bytes differ from the prepared payment.')
  }
  const { observation, previouslyConfirmed } = await reconcileFirstFunds(db, profile, prepared,
    () => observeIssueDistribution(prepared, node))
  if (observation.state === 'wire-mismatch') throw new Error('The node has different bytes for this transaction ID.')
  if (!maySubmit || previouslyConfirmed || observation.state !== 'unseen') {
    return { ...publicPayment(prepared), ...observation }
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    const current = pendingFirstFundsRequest(db, profile, id)
    if (!current || current.address !== prepared.address || current.userId !== prepared.userId) {
      throw new Error('The receiving address or account changed before submission.')
    }
    const saved = preparedFirstFunds(db, profile, id)
    if (!saved || ['txid', 'sha256', 'signedHex', 'address', 'amountAtoms', 'userId']
      .some(field => saved[field] !== prepared[field])) {
      throw new Error('The prepared payout changed before submission.')
    }
    const latest = await observeIssueDistribution(prepared, node)
    if (latest.state === 'wire-mismatch') throw new Error('The node has different bytes for this transaction ID.')
    if (latest.state !== 'unseen') return { ...publicPayment(prepared), ...latest }
    await node.identity()
    try {
      if (await node.rpc('sendrawtransaction', [prepared.signedHex]) !== signed.rpcTxid) {
        throw new Error('Unexpected transaction ID.')
      }
    } catch {
      throw new Error('Submission outcome unknown. Run the same command to reconcile this transaction.')
    }
    return { ...publicPayment(prepared), state: 'submitted' }
  } finally {
    db.exec('ROLLBACK')
  }
}

async function main() {
  const { LOTUS_MEMBER_STATE, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT, LOTUS_MEMBER_DISTRIBUTION_PROFILE } = process.env
  if (!LOTUS_MEMBER_STATE) throw new Error('Set LOTUS_MEMBER_STATE to the private member pilot state directory.')
  const profile = distributionProfile(LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT,
    { profileId: LOTUS_MEMBER_DISTRIBUTION_PROFILE })
  const hosted = profile.network === 'test'
  const args = process.argv.slice(2)
  const [action, id, value, signedFile, changeAddress] = args
  const listing = args.length === 0
  const validId = /^[0-9a-f-]{36}$/.test(id ?? '')
  const preparing = action === '--prepare'
  const recording = action === '--record-confirmed'
  const status = action === '--prepared-status' && validId && args.length === 2
  const reconcilePage = action === '--reconcile-page' && (args.length === 1 || (args.length === 2 && validId))
  const checking = ['--submit', '--reconcile'].includes(action)
    && validId && /^[0-9a-f]{64}$/.test(value ?? '') && args.length === 3
  const signedInput = (preparing ? args.length === 5 : recording && args.length === 4) && validId
    && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= (1n << 63n) - 1n && signedFile
  if (!listing && !status && !checking && !signedInput && !reconcilePage) throw new Error([
    'Usage: first-funds-queue.mjs',
    '       first-funds-queue.mjs --prepare <request-id> <amount-atoms> <signed-hex-file> <change-address>',
    '       first-funds-queue.mjs --record-confirmed <request-id> <amount-atoms> <signed-hex-file>',
    '       first-funds-queue.mjs --prepared-status <request-id>',
    '       first-funds-queue.mjs --submit <request-id> <prepared-txid>',
    '       first-funds-queue.mjs --reconcile <request-id> <prepared-txid>',
    '       first-funds-queue.mjs --reconcile-page [after-request-id]',
  ].join('\n'))
  if (hosted && recording) throw new Error('Prepare and reconcile the exact hosted payout instead of importing a receipt.')
  if (hosted && !listing && !status && process.env.LOTUS_MEMBER_FIRST_FUNDS !== '1') {
    throw new Error('Hosted first funds must be explicitly enabled before operating the queue.')
  }
  const path = resolve(LOTUS_MEMBER_STATE, 'members.sqlite')
  if (!statSync(path).isFile()) throw new Error('Use the existing private member database.')
  const db = new DatabaseSync(path, { readOnly: listing || status, timeout: 3000 })
  try {
    if (listing) return {
      profile, requests: pendingFirstFunds(db, profile),
      prepared: preparedFirstFundsQueue(db, profile).map(row => ({ ...publicPayment(row), sha256: row.sha256 })),
    }
    if (status) {
      const prepared = preparedFirstFunds(db, profile, id)
      return prepared ? { ...publicPayment(prepared), sha256: prepared.sha256 } : null
    }
    const { hostedPayoutInspector } = await import('../../../../wallets/vase-web/scripts/issue-payout-wire.mjs')
    const hostedInspector = hosted ? hostedPayoutInspector(profile.id, profile.checkpoint) : null
    const node = hosted ? await openHostedPayoutNode(profile, hostedInspector.rpcHashOrder) : await openRegtestPayoutNode(profile.checkpoint)
    const { inspectFirstFundsPayment, inspectIssuePayout } = hostedInspector ?? node.inspector
    if (reconcilePage) {
      const { payments, next } = firstFundsReconciliationPage(db, profile, id ?? '')
      const results = []
      for (const payment of payments) {
        try {
          results.push(await checkPrepared(db, profile, payment.id, payment.txid, inspectFirstFundsPayment, node, false))
        } catch {
          // Node faults must not skip later payments or put request details in logs.
          results.push({ ...publicPayment(payment), state: 'check-failed' })
          process.exitCode = 1
        }
      }
      return { results, next }
    }
    if (checking) return await checkPrepared(db, profile, id, value, inspectFirstFundsPayment, node, action === '--submit')
    const request = pendingFirstFundsRequest(db, profile, id)
    if (!request) throw new Error('That request is not pending on this network.')
    const signedHex = await readSignedHex(signedFile)
    const payment = inspectFirstFundsPayment(signedHex, request.address, BigInt(value))
    if (preparing) {
      inspectIssuePayout(signedHex, changeAddress).assertRecipients([request.address], BigInt(value))
      await node.identity()
      const [verdict] = await node.rpc('testmempoolaccept', [[signedHex]])
      if (verdict?.allowed !== true || verdict.txid !== payment.rpcTxid || await node.rpc('getblockhash', [1]) !== profile.checkpoint) {
        throw new Error(hosted ? 'The qualified testnet rejected this signed payment.' : 'The isolated node rejected this signed payment.')
      }
      const saved = prepareFirstFunds(db, profile, request, { ...payment, amountAtoms: value, signedHex })
      return { ...publicPayment(saved), sha256: saved.sha256 }
    }
    const observed = await observeIssueDistribution(payment, node)
    if (observed.state !== 'confirmed') throw new Error('The exact payment is not confirmed on this network.')
    const receipt = { txid: payment.txid, amountAtoms: value, height: observed.height, blockId: observed.blockId }
    recordFirstFunds(db, profile, request, { ...receipt, sha256: payment.sha256 })
    return { requestId: id, ...receipt }
  } finally {
    db.close()
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not check first test funds.')
  process.exitCode = 1
}
