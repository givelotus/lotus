import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { distributionProfile } from './distribution-address.mjs'
import { observeIssueDistribution } from './distribution-observation.mjs'
import { openRegtestPayoutNode, readSignedHex } from './distribution-preview.mjs'
import { pendingFirstFunds, pendingFirstFundsRequest, recordFirstFunds } from './first-funds.mjs'

async function main() {
  const { LOTUS_MEMBER_STATE, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT } = process.env
  if (!LOTUS_MEMBER_STATE) throw new Error('Set LOTUS_MEMBER_STATE to the private member pilot state directory.')
  const profile = distributionProfile(LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT)
  const [action, id, amountAtoms, signedFile, ...extra] = process.argv.slice(2)
  const listing = process.argv.length === 2
  const recording = action === '--record-confirmed' && /^[0-9a-f-]{36}$/.test(id ?? '')
    && /^[1-9][0-9]{0,18}$/.test(amountAtoms ?? '') && BigInt(amountAtoms) <= (1n << 63n) - 1n
    && signedFile && !extra.length
  if (!listing && !recording) {
    throw new Error('Usage: first-funds-queue.mjs [--record-confirmed <request-id> <amount-atoms> <signed-hex-file>]')
  }
  const path = resolve(LOTUS_MEMBER_STATE, 'members.sqlite')
  if (!statSync(path).isFile()) throw new Error('Use the existing private member database.')
  const db = new DatabaseSync(path, { readOnly: listing, timeout: 3000 })
  try {
    if (listing) return { profile, requests: pendingFirstFunds(db, profile) }
    const request = pendingFirstFundsRequest(db, profile, id)
    if (!request) throw new Error('That request is not pending on this network.')
    const { inspectFirstFundsPayment } = await import('../../../../wallets/vase-web/scripts/issue-payout-wire.mjs')
    const payment = inspectFirstFundsPayment(await readSignedHex(signedFile), request.address, BigInt(amountAtoms))
    const observed = await observeIssueDistribution(payment, await openRegtestPayoutNode(profile.checkpoint))
    if (observed.state !== 'confirmed') throw new Error('The exact payment is not confirmed on this network.')
    const receipt = { txid: payment.txid, amountAtoms, height: observed.height, blockId: observed.blockId }
    recordFirstFunds(db, profile, request, receipt)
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
