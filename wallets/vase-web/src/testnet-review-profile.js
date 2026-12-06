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

export function qualifiedHostedVaseProfile(registry, id, checkpoint) {
  const profile = Object.hasOwn(registry?.profiles ?? {}, id) ? registry.profiles[id] : undefined;
  if (registry?.schema !== 'lotus-v2/network-profiles/1' || id !== registry.active_profiles?.testnet
      || profile?.status !== 'implemented-testnet'
      || profile.owner_approved !== true || profile.release_eligible !== true
      || profile.rpc_network !== 'test' || profile.native_address_hrp !== 'txpi'
      || profile.native_transaction_version !== 7 || profile.extension_signing_enabled !== false
      || profile.rpc_genesis_byte_order !== 'native' || profile.genesis_rpc_hex !== profile.genesis_chronik_hex
      || ![profile.genesis_rpc_hex, profile.signing_chain_id_hex, profile.chronik_index_profile_id,
        profile.block_1_rpc_hex, profile.daemon_sha256]
        .every(hash => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && hash !== '0'.repeat(64))
      || ![profile.source_commit, profile.source_tree]
        .every(revision => typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision))
      || profile.caip2 !== `bip122:${profile.genesis_rpc_hex.slice(0, 32)}`) {
    throw new Error('Select the owner-approved, qualified public testnet from the canonical Lotus profile registry.');
  }
  if (checkpoint !== profile.block_1_rpc_hex) {
    throw new Error('The hosted Vase checkpoint differs from the canonical public testnet.');
  }
  const identityFields = ['caip2', 'genesis_chronik_hex', 'signing_chain_id_hex', 'chronik_index_profile_id', 'block_1_rpc_hex'];
  if (Object.entries(registry.profiles).some(([otherId, other]) => otherId !== id
      && identityFields.some(field => other?.[field] === profile[field]))) {
    throw new Error('The qualified public testnet identity collides with another canonical profile.');
  }
  return Object.freeze({ ...profile });
}

// The build and gateway use the committed registry. Environment settings select
// a row and instance checkpoint, but cannot supply a replacement profile.
export function selectVaseTestnetProfile(id, hosted, checkpoint) {
  return hosted ? qualifiedHostedVaseProfile(canonicalRegistry, id, checkpoint) : selectTestnetReviewProfile(id);
}

export function hostedPaymentBuildMarker(env) {
  if (env.VITE_VASE_HOSTED_PAYMENTS !== '1') return null;
  if (env.VITE_VASE_HOSTED_TESTNET !== '1') throw new Error('Direct testnet payments require hosted Vase.');
  const id = env.VITE_VASE_TESTNET_REVIEW_PROFILE;
  const checkpoint = env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
  selectVaseTestnetProfile(id, true, checkpoint);
  return `<meta name="vase-testnet-payments" content="${id}:${checkpoint}">`;
}

// Account-wide password rotation must preserve older approved testnet wallets,
// even though this wallet release permits payments only on its active profile.
// Use the same canonical qualification checks and exact checkpoint without
// allowing a backend-supplied profile or widening payment eligibility.
export function qualifiedHistoricalBackupProfile(id, checkpoint) {
  return qualifiedHostedVaseProfile({
    ...canonicalRegistry,
    active_profiles: { ...canonicalRegistry.active_profiles, testnet: id },
  }, id, checkpoint);
}
