import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import updates from '../../app/data/updates.json' with { type: 'json' }
import { distributionProfile, distributionWallet } from './distribution-address.mjs'

const MAX_ATOMS = (1n << 63n) - 1n
const usage = [
  'Usage: distribution-preview.mjs <issue-id> <atoms-per-member> [--approve <fingerprint>]',
  '       distribution-preview.mjs <issue-id> --approval-status',
].join('\n')

function findIssue(issueId) {
  const issue = updates.find(update => update.id === issueId)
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
  return { ...summary, fingerprint }
}

async function openIssueDistribution({ issueId, amountAtoms, stateDir, checkpoint, port }, readOnly) {
  const issue = findIssue(issueId)
  validateAmount(amountAtoms)
  if (!stateDir) throw new Error('Set LOTUS_MEMBER_STATE to the private member state directory.')
  const profile = distributionProfile(checkpoint)
  if (!await distributionWallet(profile.checkpoint, port)()) {
    throw new Error('The live Vase gateway could not verify the selected private regtest checkpoint.')
  }
  const path = resolve(stateDir, 'members.sqlite')
  if (!readOnly && !statSync(path).isFile()) throw new Error('Use the existing private member database.')
  const db = new DatabaseSync(path, { readOnly, timeout: 3000 })
  return { issue, profile, db, amountAtoms }
}

export async function previewIssueDistribution(options) {
  const { issue, profile, db, amountAtoms } = await openIssueDistribution(options, true)
  try {
    return summarize(db, issue, amountAtoms, profile)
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

export function issueDistributionApprovalStatus({ issueId, stateDir, checkpoint }) {
  const issue = findIssue(issueId)
  const profile = distributionProfile(checkpoint)
  if (!stateDir) throw new Error('Set LOTUS_MEMBER_STATE to the private member state directory.')
  const db = new DatabaseSync(resolve(stateDir, 'members.sqlite'), { readOnly: true, timeout: 3000 })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'member_issue_distribution_approval' AND type = 'table'").get()) {
      return null
    }
    const approval = readApproval(db, issue.id, profile)
    return approval ? { issueId, profileId: profile.id, checkpoint: profile.checkpoint, ...approval } : null
  } finally {
    db.close()
  }
}

export async function approveIssueDistribution(options, fingerprint) {
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new Error('Provide the exact fingerprint shown by the issue preview.')
  }
  const { issue, profile, db, amountAtoms } = await openIssueDistribution(options, false)
  try {
    db.exec('PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
    try {
      const summary = summarize(db, issue, amountAtoms, profile)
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

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage)
    return
  }
  if (args.length !== 2 && !(args.length === 4 && args[2] === '--approve')) throw new Error(usage)
  const [issueId, amountAtoms, flag, fingerprint] = args
  const { LOTUS_MEMBER_STATE: stateDir, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_DISTRIBUTION_VASE_PORT: port } = process.env
  const options = { issueId, amountAtoms, stateDir, checkpoint, port }
  const result = amountAtoms === '--approval-status' && args.length === 2
    ? issueDistributionApprovalStatus(options)
    : flag ? await approveIssueDistribution(options, fingerprint) : await previewIssueDistribution(options)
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
