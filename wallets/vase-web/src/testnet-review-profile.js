import canonicalRegistry from '../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' };
import reviewRegistry from '../../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' };

export const testnetStatusPath = '/testnet-status.html';

export function testnetStatusEntry(profile, checkpoint) {
  if (!/^[a-f0-9]{64}$/.test(checkpoint ?? '')) throw new Error('Set the pinned block-1 checkpoint.');
  return testnetStatusPath + '?' + new URLSearchParams({ profile, checkpoint });
}

export function selectTestnetReviewProfile(id) {
  const profile = Object.hasOwn(reviewRegistry.profiles, id) ? reviewRegistry.profiles[id] : undefined;
  if (profile?.status !== 'provisional-daemon' || profile.rpc_network !== 'test'
      || profile.rpc_genesis_byte_order !== 'reverse-native' || profile.native_address_hrp !== 'txpi'
      || profile.owner_approved !== false || profile.release_eligible !== false || profile.extension_signing_enabled !== false
      || !/^[a-f0-9]{40}$/.test(profile.source_commit ?? '')) {
    throw new Error('Select an exact provisional Lotus V2 testnet profile for this private review.');
  }
  return Object.freeze(profile);
}

export function qualifiedHostedVaseProfile(registry, id) {
  const profile = Object.hasOwn(registry?.profiles ?? {}, id) ? registry.profiles[id] : undefined;
  if (registry?.schema !== 'lotus-v2/network-profiles/1' || id !== registry.active_profiles?.testnet
      || profile?.owner_approved !== true || profile.release_eligible !== true
      || profile.rpc_network !== 'test' || profile.native_address_hrp !== 'txpi'
      || profile.native_transaction_version !== 7 || profile.extension_signing_enabled !== false
      || profile.rpc_genesis_byte_order !== 'native' || profile.genesis_rpc_hex !== profile.genesis_chronik_hex
      || ![profile.genesis_rpc_hex, profile.signing_chain_id_hex, profile.chronik_index_profile_id]
        .every(hash => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && hash !== '0'.repeat(64))
      || ![profile.source_commit, profile.source_tree]
        .every(revision => typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision))
      || profile.caip2 !== `bip122:${profile.genesis_rpc_hex.slice(0, 32)}`) {
    throw new Error('Select the owner-approved, qualified public testnet from the canonical Lotus profile registry.');
  }
  const identityFields = ['caip2', 'genesis_chronik_hex', 'signing_chain_id_hex', 'chronik_index_profile_id'];
  if (Object.entries(registry.profiles).some(([otherId, other]) => otherId !== id
      && identityFields.some(field => other?.[field] === profile[field]))) {
    throw new Error('The qualified public testnet identity collides with another canonical profile.');
  }
  return Object.freeze({ ...profile });
}

// The build and gateway use the committed registry. Environment settings select
// a row and instance checkpoint, but cannot supply a replacement profile.
export function selectVaseTestnetProfile(id, hosted) {
  return hosted ? qualifiedHostedVaseProfile(canonicalRegistry, id) : selectTestnetReviewProfile(id);
}
