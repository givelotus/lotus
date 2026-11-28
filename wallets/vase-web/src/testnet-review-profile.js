import registry from '../../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' };

export const testnetStatusPath = '/testnet-status.html';

export function testnetStatusEntry(profile, checkpoint) {
  if (!/^[a-f0-9]{64}$/.test(checkpoint ?? '')) throw new Error('Set the pinned block-1 checkpoint.');
  return testnetStatusPath + '?' + new URLSearchParams({ profile, checkpoint });
}

export function selectTestnetReviewProfile(id) {
  const profile = Object.hasOwn(registry.profiles, id) ? registry.profiles[id] : undefined;
  if (profile?.status !== 'provisional-daemon' || profile.rpc_network !== 'test'
      || profile.rpc_genesis_byte_order !== 'reverse-native' || profile.native_address_hrp !== 'txpi'
      || profile.owner_approved !== false || profile.release_eligible !== false || profile.extension_signing_enabled !== false
      || !/^[a-f0-9]{40}$/.test(profile.source_commit ?? '')) {
    throw new Error('Select an exact provisional Lotus V2 testnet profile for this private review.');
  }
  return Object.freeze(profile);
}
