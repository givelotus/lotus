import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { distributionProfile } from './distribution-address.mjs'
import { pendingFirstFunds } from './first-funds.mjs'

const { LOTUS_MEMBER_STATE, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT } = process.env
if (!LOTUS_MEMBER_STATE) throw new Error('Set LOTUS_MEMBER_STATE to the private member pilot state directory.')
const profile = distributionProfile(LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT)
const db = new DatabaseSync(resolve(LOTUS_MEMBER_STATE, 'members.sqlite'), { readOnly: true })
try {
  console.log(JSON.stringify({ profile, requests: pendingFirstFunds(db, profile) }, null, 2))
} finally {
  db.close()
}
