import { createHash } from 'node:crypto'
import { constants, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import updates from '../../app/data/updates.json' with { type: 'json' }
import { observeIssueDistribution } from './distribution-observation.mjs'
import { distributionProfile, distributionWallet } from './distribution-address.mjs'

const MAX_ATOMS = (1n << 63n) - 1n
const usage = [
  'Usage: distribution-preview.mjs <issue-id> <atoms-per-member> [--approve <fingerprint>]',
  '       distribution-preview.mjs <issue-id> --approval-status | --prepared-status | --reconcile',
  '       distribution-preview.mjs <issue-id> --prepare <signed-hex-file> <change-address>',
  '       distribution-preview.mjs <issue-id> --submit <prepared-txid>',
].join('\n')

// The archive is the HTML that the account service made of the posts.
const issues = [...updates.html.matchAll(/<article id="([a-z0-9-]+)"[\s\S]*?<h3>([^<]*)<\/h3>/g)].map(([, id, title]) => ({ id, title }))

function findIssue(issueId) {
  const issue = issues.find(issue => issue.id === issueId)
  if (!issue) throw new Error('Choose an issue ID from the Lotus Updates archive.')
  return issue
}

function validateAmount(amountAtoms) {
  if (typeof amountAtoms !== 'string' || !/^[1-9][0-9]{0,18}$/.test(amountAtoms) || BigInt(amountAtoms) > MAX_ATOMS) {
    throw new Error('Enter a positive whole number of atoms per member in signed 64-bit range.')
  }
}

function summarize(db, issue, amountAtoms, profile) {
  // Read all eligibility inputs in one SQLite statement and snapshot.
  const recipients = db.prepare(`
    SELECT link.user_id, link.address, link.revision
    FROM member_distribution_address AS link
    JOIN user AS account ON account.id = link.user_id
    JOIN newsletter_preference AS preference ON preference.user_id = account.id
    WHERE link.profile_id = ? AND link.checkpoint = ? AND link.address IS NOT NULL
      AND account.emailVerified = 1 AND preference.subscribed = 1
      AND preference.consent_email = account.email
    ORDER BY link.user_id
  `).all(profile.id, profile.checkpoint)
  const total = BigInt(amountAtoms) * BigInt(recipients.length)
  if (total > MAX_ATOMS) throw new Error('The distribution total exceeds signed 64-bit range.')

  const summary = {
    issueId: issue.id, title: issue.title, profileId: profile.id, checkpoint: profile.checkpoint,
    amountAtoms: String(amountAtoms), recipientCount: recipients.length, totalAtoms: String(total),
    distinctAddressCount: new Set(recipients.map(recipient => recipient.address)).size,
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([
    'lotus-issue-distribution-preview/1', summary.issueId, summary.profileId, summary.checkpoint, summary.amountAtoms,
    recipients.map(({ user_id, address, revision }) => [user_id, address, revision]),
  ])).digest('hex')
  return { summary: { ...summary, fingerprint }, recipients }
}

async function verifyDistributionWallet(checkpoint, port) {
  if (!await distributionWallet(checkpoint, port)()) {
    throw new Error('The live Vase gateway could not verify the selected private regtest checkpoint.')
  }
}

async function openIssueDistribution({ issueId, amountAtoms, stateDir, checkpoint, port }, readOnly, verifyGateway = true) {
  const issue = findIssue(issueId)
  validateAmount(amountAtoms)
  if (!stateDir) throw new Error('Set LOTUS_MEMBER_STATE to the private member state directory.')
  const profile = distributionProfile(checkpoint)
  if (verifyGateway) await verifyDistributionWallet(profile.checkpoint, port)
  const path = resolve(stateDir, 'members.sqlite')
  if (!readOnly && !statSync(path).isFile()) throw new Error('Use the existing private member database.')
  const db = new DatabaseSync(path, { readOnly, timeout: 3000 })
  return { issue, profile, db, amountAtoms }
}

export async function previewIssueDistribution(options) {
  const { issue, profile, db, amountAtoms } = await openIssueDistribution(options, true)
  try {
    return summarize(db, issue, amountAtoms, profile).summary
  } finally {
    db.close()
  }
}

function readApproval(db, issueId, profile) {
  return db.prepare(`
    SELECT fingerprint, amount_atoms AS amountAtoms, recipient_count AS recipientCount, approved_at AS approvedAt
    FROM member_issue_distribution_approval WHERE issue_id = ? AND profile_id = ? AND checkpoint = ?
  `).get(issueId, profile.id, profile.checkpoint)
}

function issueDistributionStatus({ issueId, stateDir, checkpoint }, table, read) {
  const issue = findIssue(issueId)
  const profile = distributionProfile(checkpoint)
  if (!stateDir) throw new Error('Set LOTUS_MEMBER_STATE to the private member state directory.')
  const db = new DatabaseSync(resolve(stateDir, 'members.sqlite'), { readOnly: true, timeout: 3000 })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'").get(table)) {
      return null
    }
    const record = read(db, issue.id, profile)
    return record ? { issueId, profileId: profile.id, checkpoint: profile.checkpoint, ...record } : null
  } finally {
    db.close()
  }
}

export function issueDistributionApprovalStatus(options) {
  return issueDistributionStatus(options, 'member_issue_distribution_approval', readApproval)
}

function readPrepared(db, issueId, profile) {
  return db.prepare(`
    SELECT fingerprint, txid, sha256 FROM member_issue_distribution_payment
    WHERE issue_id = ? AND profile_id = ? AND checkpoint = ?
  `).get(issueId, profile.id, profile.checkpoint)
}

export async function approveIssueDistribution(options, fingerprint) {
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new Error('Provide the exact fingerprint shown by the issue preview.')
  }
  const { issue, profile, db, amountAtoms } = await openIssueDistribution(options, false)
  try {
    db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
    try {
      const { summary } = summarize(db, issue, amountAtoms, profile)
      if (summary.fingerprint !== fingerprint) throw new Error('The issue preview changed. Review the current preview.')
      if (!summary.recipientCount) throw new Error('The issue preview has no eligible recipients.')
      db.exec(`
        CREATE TABLE IF NOT EXISTS member_issue_distribution_approval (
          issue_id TEXT NOT NULL,
          profile_id TEXT NOT NULL,
          checkpoint TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          amount_atoms TEXT NOT NULL,
          recipient_count INTEGER NOT NULL CHECK (recipient_count > 0),
          approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (issue_id, profile_id, checkpoint)
        ) STRICT
      `)
      db.prepare(`
        INSERT INTO member_issue_distribution_approval
          (issue_id, profile_id, checkpoint, fingerprint, amount_atoms, recipient_count)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (issue_id, profile_id, checkpoint) DO NOTHING
      `).run(issue.id, profile.id, profile.checkpoint, fingerprint, summary.amountAtoms, summary.recipientCount)
      const approval = readApproval(db, issue.id, profile)
      if (approval.fingerprint !== fingerprint || approval.amountAtoms !== summary.amountAtoms
          || approval.recipientCount !== summary.recipientCount) {
        throw new Error('A different preview is already approved for this issue and checkpoint.')
      }
      db.exec('COMMIT')
      return { ...summary, approvedAt: approval.approvedAt }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}

export async function readSignedHex(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 200002) throw new Error('Use a small private signed-hex file.')
    const buffer = Buffer.alloc(200003)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length === buffer.length) throw new Error('Use a small private signed-hex file.')
    return buffer.toString('utf8', 0, length).trim()
  } finally {
    await file.close()
  }
}

export async function openRegtestPayoutNode(checkpoint) {
  const env = process.env
  if (!env.VASE_RPC_PORT || !env.VASE_CHRONIK_PORT || env.VITE_VASE_TESTNET_REVIEW_PROFILE
      || env.VITE_VASE_HOSTED_TESTNET === '1' || env.VASE_CHRONIK_ORIGIN || env.VASE_NODE_RELAY_ORIGIN
      || env.VASE_REGTEST_CHECKPOINT !== checkpoint) {
    throw new Error('Configure the isolated regtest RPC and Chronik with the same checkpoint.')
  }
  const { checkIdentity, openRpcSession, chronikUrl, regtestCapture } = await import('../../../../wallets/vase-web/scripts/lab-node.mjs')
  const { fetchLoopbackNode } = await import('../../../../wallets/vase-web/scripts/loopback-node-fetch.mjs')
  const { regtestPayoutInspector } = await import('../../../../wallets/vase-web/scripts/issue-payout-wire.mjs')
  const rpc = await openRpcSession()
  const inspector = regtestPayoutInspector(regtestCapture)
  async function identity(options) {
    const status = await checkIdentity(rpc, options)
    if (status.peerCount !== 0 || status.checkpoint.hash !== checkpoint) throw new Error('Use the isolated payout node.')
    return status
  }
  return { identity, rpc, chronikUrl, fetchChronik: fetchLoopbackNode,
    rpcHashOrder: inspector.rpcHashOrder, inspector }
}

async function reconcileIssueDistribution(options) {
  const record = issueDistributionStatus(options, 'member_issue_distribution_payment', readPrepared)
  if (!record) throw new Error('Prepare a payment for this issue and checkpoint first.')
  const node = await openRegtestPayoutNode(record.checkpoint)
  return { ...record, ...await observeIssueDistribution(record, node) }
}

async function prepareIssueDistribution({ issueId, stateDir, checkpoint, port }, signedHex, changeAddress) {
  const options = { issueId, stateDir, checkpoint }
  const approval = issueDistributionApprovalStatus(options)
  if (!approval) throw new Error('Approve the current issue preview before preparing a payment.')
  const { identity, rpc, inspector } = await openRegtestPayoutNode(checkpoint)
  const payment = inspector.inspectIssuePayout(signedHex, changeAddress)
  const { issue, profile, db, amountAtoms } = await openIssueDistribution({ ...options, port, amountAtoms: approval.amountAtoms }, false)
  function checkRoster() {
    const { summary, recipients } = summarize(db, issue, amountAtoms, profile)
    if (summary.fingerprint !== approval.fingerprint || summary.fingerprint !== readApproval(db, issue.id, profile)?.fingerprint) {
      throw new Error('The authorized issue preview changed. Review the current preview.')
    }
    payment.assertRecipients(recipients.map(({ address }) => address), BigInt(amountAtoms))
    return summary
  }
  try {
    checkRoster()
    await identity()
    const [verdict] = await rpc('testmempoolaccept', [[signedHex]])
    if (verdict?.allowed !== true || verdict.txid !== payment.rpcTxid || await rpc('getblockhash', [1]) !== checkpoint) {
      throw new Error('The isolated node did not accept this exact signed transaction.')
    }
    db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
    try {
      const summary = checkRoster()
      db.exec(`
        CREATE TABLE IF NOT EXISTS member_issue_distribution_payment (
          issue_id TEXT NOT NULL,
          profile_id TEXT NOT NULL,
          checkpoint TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          txid TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          signed_hex TEXT NOT NULL,
          PRIMARY KEY (issue_id, profile_id, checkpoint),
          UNIQUE (profile_id, checkpoint, txid)
        ) STRICT
      `)
      db.prepare(`
        INSERT INTO member_issue_distribution_payment
          (issue_id, profile_id, checkpoint, fingerprint, txid, sha256, signed_hex)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (issue_id, profile_id, checkpoint) DO NOTHING
      `).run(issue.id, profile.id, profile.checkpoint, summary.fingerprint, payment.txid, payment.sha256, signedHex)
      const recorded = readPrepared(db, issue.id, profile)
      if (recorded.fingerprint !== summary.fingerprint || recorded.txid !== payment.txid || recorded.sha256 !== payment.sha256) {
        throw new Error('Different signed bytes are already prepared for this issue.')
      }
      db.exec('COMMIT')
      return { issueId, checkpoint, ...recorded }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}

async function submitIssueDistribution(options, txid) {
  if (typeof txid !== 'string' || !/^[a-f0-9]{64}$/.test(txid)) {
    throw new Error('Enter the exact explorer-order transaction ID shown by prepared status.')
  }
  const record = issueDistributionStatus(options, 'member_issue_distribution_payment', readPrepared)
  if (record?.txid !== txid) throw new Error('That transaction is not prepared for this issue and checkpoint.')
  const node = await openRegtestPayoutNode(record.checkpoint)
  async function observe() {
    const status = await observeIssueDistribution(record, node)
    if (status.state === 'wire-mismatch') throw new Error('The node has this transaction ID with different bytes. Review the payout.')
    return status
  }
  const approval = issueDistributionApprovalStatus(options)
  if (approval?.fingerprint !== record.fingerprint) throw new Error('The prepared payout has no matching approval.')
  // Verify the gateway under the submission lock, after checking for an existing payment.
  const { issue, profile, db, amountAtoms } = await openIssueDistribution({ ...options, amountAtoms: approval.amountAtoms }, false, false)
  try {
    // Serialize submission with roster changes and other operator commands.
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = await observe()
      if (current.state !== 'unseen') return { ...record, ...current }
      await verifyDistributionWallet(profile.checkpoint, options.port)
      const { summary } = summarize(db, issue, amountAtoms, profile)
      if (summary.fingerprint !== record.fingerprint || summary.fingerprint !== readApproval(db, issue.id, profile)?.fingerprint) {
        throw new Error('The authorized issue preview changed. Review the current preview.')
      }
      const signed = db.prepare(`
        SELECT signed_hex FROM member_issue_distribution_payment
        WHERE issue_id = ? AND profile_id = ? AND checkpoint = ? AND txid = ? AND sha256 = ? AND fingerprint = ?
      `).get(issue.id, profile.id, profile.checkpoint, txid, record.sha256, record.fingerprint)?.signed_hex
      const payment = node.inspector.decodeIssuePayout(signed)
      if (payment.txid !== txid || payment.sha256 !== record.sha256) {
        throw new Error('The saved transaction differs from the prepared payout.')
      }
      await node.identity()
      try {
        if (await node.rpc('sendrawtransaction', [signed]) !== payment.rpcTxid) throw new Error('Unexpected transaction ID.')
      } catch {
        throw new Error('Submission outcome is unknown. Reconcile this transaction before trying again.')
      }
      return { ...record, state: 'submitted' }
    } finally {
      // No rows change on submission. The immutable prepared record already holds the recovery data.
      db.exec('ROLLBACK')
    }
  } finally {
    db.close()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage)
    return
  }
  const preparing = args.length === 4 && args[1] === '--prepare'
  const submitting = args.length === 3 && args[1] === '--submit'
  if (!preparing && !submitting && args.length !== 2 && !(args.length === 4 && args[2] === '--approve')) throw new Error(usage)
  const [issueId, amountAtoms, flag, fingerprint] = args
  const { LOTUS_MEMBER_STATE: stateDir, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_DISTRIBUTION_VASE_PORT: port } = process.env
  const options = { issueId, amountAtoms, stateDir, checkpoint, port }
  let result
  if (preparing) {
    result = await prepareIssueDistribution(options, await readSignedHex(flag), fingerprint)
  } else if (submitting) {
    result = await submitIssueDistribution(options, flag)
  } else if (args.length === 2 && amountAtoms === '--approval-status') {
    result = issueDistributionApprovalStatus(options)
  } else if (args.length === 2 && amountAtoms === '--prepared-status') {
    result = issueDistributionStatus(options, 'member_issue_distribution_payment', readPrepared)
  } else if (args.length === 2 && amountAtoms === '--reconcile') {
    result = await reconcileIssueDistribution(options)
  } else {
    result = flag ? await approveIssueDistribution(options, fingerprint) : await previewIssueDistribution(options)
  }
  console.log(JSON.stringify(result, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not read distribution preview.')
    process.exitCode = 1
  }
}
