import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOTUS_REGTEST } from '../src/lotus.js'

interface CommissionedProfile {
  readonly source_commit?: string
  readonly signing_chain_id_hex: string
  readonly genesis_chronik_hex: string
}

const registry = JSON.parse(
  readFileSync(
    join(__dirname, '../../../../docs/lotus/network-profiles/v1.json'),
    'utf8',
  ),
) as { profiles: Record<string, CommissionedProfile> }
const profile = Object.values(registry.profiles).find(
  entry => entry.source_commit === '0464de78596d78db30c769b09f7241ad15a99eb5',
)
if (!profile)
  throw new Error('The commissioned regtest vector profile is missing')

/** Historical domain for published, byte-exact vectors from the commissioned node. */
export const commissionedRegtest = {
  ...LOTUS_REGTEST,
  chainId: profile.signing_chain_id_hex,
  genesisHash: profile.genesis_chronik_hex,
  hash: { kind: 'blake3-tagged' as const, tagPrefix: 'Lotus/v2/' },
}
