import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { distributionProfile } from './distribution-address.mjs'
import { observeIssueDistribution } from './distribution-observation.mjs'
import { openRegtestPayoutNode, readSignedHex } from './distribution-preview.mjs'
import {
  pendingFirstFunds, pendingFirstFundsRequest, prepareFirstFunds, preparedFirstFunds,
  preparedFirstFundsQueue, reconcileFirstFunds, recordFirstFunds,
} from './first-funds.mjs'

function publicPayment({ id, txid, amountAtoms }) {
  return { requestId: id, txid, amountAtoms }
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
  const { LOTUS_MEMBER_STATE, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT } = process.env
  if (!LOTUS_MEMBER_STATE) throw new Error('Set LOTUS_MEMBER_STATE to the private member pilot state directory.')
  const profile = distributionProfile(LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT)
  const args = process.argv.slice(2)
  const [action, id, value, signedFile, changeAddress] = args
  const listing = args.length === 0
  const validId = /^[0-9a-f-]{36}$/.test(id ?? '')
  const preparing = action === '--prepare'
  const recording = action === '--record-confirmed'
  const status = action === '--prepared-status' && validId && args.length === 2
  const checking = ['--submit', '--reconcile'].includes(action)
    && validId && /^[0-9a-f]{64}$/.test(value ?? '') && args.length === 3
  const signedInput = (preparing ? args.length === 5 : recording && args.length === 4) && validId
    && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= (1n << 63n) - 1n && signedFile
  if (!listing && !status && !checking && !signedInput) throw new Error([
    'Usage: first-funds-queue.mjs',
    '       first-funds-queue.mjs --prepare <request-id> <amount-atoms> <signed-hex-file> <change-address>',
    '       first-funds-queue.mjs --record-confirmed <request-id> <amount-atoms> <signed-hex-file>',
    '       first-funds-queue.mjs --prepared-status <request-id>',
    '       first-funds-queue.mjs --submit <request-id> <prepared-txid>',
    '       first-funds-queue.mjs --reconcile <request-id> <prepared-txid>',
  ].join('\n'))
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
    const { inspectFirstFundsPayment, inspectIssuePayout } = await import('../../../../wallets/vase-web/scripts/issue-payout-wire.mjs')
    const node = await openRegtestPayoutNode(profile.checkpoint)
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
        throw new Error('The isolated node rejected this signed payment.')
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
