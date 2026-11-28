import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import updates from '../../app/data/updates.json' with { type: 'json' }
import { distributionProfile, distributionWallet } from './distribution-address.mjs'

const MAX_ATOMS = (1n << 63n) - 1n
const usage = 'Usage: distribution-preview.mjs <issue-id> <atoms-per-member>'

function validateIssue(issueId, amountAtoms) {
  const issue = updates.find(update => update.id === issueId)
  if (!issue) throw new Error('Choose an issue ID from the Lotus Updates archive.')
  if (typeof amountAtoms !== 'string' || !/^[1-9][0-9]{0,18}$/.test(amountAtoms) || BigInt(amountAtoms) > MAX_ATOMS) {
    throw new Error('Enter a positive whole number of atoms per member in signed 64-bit range.')
  }
  return issue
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

export async function previewIssueDistribution({ issueId, amountAtoms, stateDir, checkpoint, port }) {
  const issue = validateIssue(issueId, amountAtoms)
  if (!stateDir) throw new Error('Set LOTUS_MEMBER_STATE to the private member state directory.')
  const profile = distributionProfile(checkpoint)
  if (!await distributionWallet(profile.checkpoint, port)()) {
    throw new Error('The live Vase gateway could not verify the selected private regtest checkpoint.')
  }
  const db = new DatabaseSync(resolve(stateDir, 'members.sqlite'), { readOnly: true, timeout: 3000 })
  try {
    return summarize(db, issue, amountAtoms, profile)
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
  if (args.length !== 2) throw new Error(usage)
  const [issueId, amountAtoms] = args
  const { LOTUS_MEMBER_STATE: stateDir, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT: checkpoint,
    LOTUS_MEMBER_DISTRIBUTION_VASE_PORT: port } = process.env
  console.log(JSON.stringify(await previewIssueDistribution({ issueId, amountAtoms, stateDir, checkpoint, port }), null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not read distribution preview.')
    process.exitCode = 1
  }
}
