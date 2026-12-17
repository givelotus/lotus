import registry from '../../../../docs/lotus/network-profiles/v1.json' with { type: 'json' }
import reviewRegistry from '../../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' }
import { hostedVaseNetworkProfile, qualifiedHostedVaseProfile, withChainIdentity } from '../../../../wallets/vase-web/src/testnet-review-profile.js'
import { decodeTyped, K, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

export function selectMiningProfile(id = registry.active_profiles.regtest, {
  hosted = false, checkpoint, profiles = registry, identity,
} = {}) {
  const activeRegtest = id === registry.active_profiles.regtest
  // A hosted pool beside its node passes the identity that node reports, so a
  // testnet reset needs no new registry row. The registry still names the network.
  const identityOrder = identity?.rpcGenesisByteOrder
    ?? (identity?.genesisRpc && identity?.genesisChronik
      ? (identity.genesisRpc === identity.genesisChronik ? 'native' : 'reverse-native')
      : undefined)
  const selected = hosted
    ? identity
      ? withChainIdentity(hostedVaseNetworkProfile(profiles, id), {
          ...identity,
          checkpoint,
          ...(identityOrder && { rpcGenesisByteOrder: identityOrder }),
        })
      : qualifiedHostedVaseProfile(profiles, id, checkpoint)
    : activeRegtest ? profiles.profiles[id] : reviewRegistry.profiles[id]
  if (!selected || (!hosted && (activeRegtest ? selected.rpc_network !== 'regtest'
    : selected.rpc_network !== 'test' || selected.status !== 'provisional-daemon'))
      || !Object.hasOwn(K, selected.native_address_hrp)) {
    throw new Error('Select the active regtest or a registered provisional Lotus V2 testnet profile.')
  }
  return Object.freeze({
    id,
    network: selected.rpc_network,
    caip2: selected.caip2,
    genesis: selected.genesis_rpc_hex,
    signingChainId: selected.signing_chain_id_hex,
    addressHrp: selected.native_address_hrp,
    chronikGenesis: selected.genesis_chronik_hex,
    chronikProfileId: selected.chronik_index_profile_id,
    rpcHashOrder: selected.rpc_genesis_byte_order,
    coinbaseMaturityBlocks: selected.coinbase_maturity_blocks ?? null,
  })
}

export class InvalidMiningLink extends Error {}

export function createMiningProfileStore(db, profileId, options) {
  const profile = { ...selectMiningProfile(profileId, options) }
  delete profile.chronikGenesis
  delete profile.chronikProfileId
  delete profile.rpcHashOrder
  delete profile.coinbaseMaturityBlocks
  Object.freeze(profile)
  const { id } = profile
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_mining_address (
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL,
      address TEXT NOT NULL,
      PRIMARY KEY (user_id, profile_id)
    ) STRICT
  `)
  const read = db.prepare('SELECT address FROM member_mining_address WHERE user_id = ? AND profile_id = ?')
  const unlink = db.prepare('DELETE FROM member_mining_address WHERE user_id = ? AND profile_id = ?')
  const link = db.prepare(`
    INSERT INTO member_mining_address (user_id, profile_id, address) VALUES (?, ?, ?)
    ON CONFLICT (user_id, profile_id) DO UPDATE SET address = excluded.address
  `)

  return {
    get(userId) {
      return { profile, address: read.get(userId, id)?.address ?? null }
    },
    update(userId, input) {
      if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'address')
          || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'profileId')) {
        throw new InvalidMiningLink('Provide the profile ID and one receiving address choice.')
      }
      if (input.profileId !== id) {
        throw new InvalidMiningLink('The wallet profile changed. Reload this page before saving.')
      }
      if (input.address === null) {
        unlink.run(userId, id)
        return { profile, address: null }
      }
      if (typeof input.address !== 'string') {
        throw new InvalidMiningLink('Enter a valid native Vase receiving address for this profile.')
      }
      const address = input.address.trim()
      try {
        decodeTyped(address, profile.addressHrp)
      } catch (failure) {
        if (!(failure instanceof XpiAddrError)) throw failure
        throw new InvalidMiningLink('Enter a valid native Vase receiving address for this profile.')
      }
      const canonical = address.toLowerCase()
      link.run(userId, id, canonical)
      return { profile, address: canonical }
    },
  }
}
