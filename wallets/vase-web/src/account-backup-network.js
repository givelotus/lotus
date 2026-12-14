// Which backup profile an account wallet belongs to.
//
// A backup holds the wallet's encrypted seed and its unlock wrappers, nothing
// that depends on a particular chain. So it is bound to the network (testnet,
// later mainnet) and its signing domain, not to one chain instance: when a
// testnet is reset the same backup restores the same wallet, which then
// rescans the new chain.
//
// The backup record format has six fixed fields, two of which name a chain
// instance (genesis and block 1). A network-bound backup carries `anyChain`
// in both. No real block hash is all zeros, so it cannot be mistaken for one.
export const anyChain = '0'.repeat(64);
const digest = /^[0-9a-f]{64}$/;
const networkProfileIds = Object.freeze({ test: 'lotus-testnet' });

export function networkBound(scope) {
  return scope?.Genesis === anyChain && scope?.Checkpoint === anyChain;
}

// `profile` is the wallet's verified network profile. Only its network name
// and signing domain are used.
export function networkBackupChain(profile) {
  const id = Object.hasOwn(networkProfileIds, profile?.rpc_network) ? networkProfileIds[profile.rpc_network] : undefined;
  if (!id || !digest.test(profile.signing_chain_id_hex ?? '') || profile.signing_chain_id_hex === anyChain) {
    throw new Error('Account backups are not available on this network.');
  }
  return Object.freeze({ ProfileID: id, ChainID: profile.signing_chain_id_hex, Genesis: anyChain, Checkpoint: anyChain });
}

// Backups made before profiles were per network named one chain instance.
// They stay readable for as long as that chain is the one being served.
export function chainBoundBackupChain(profileId, profile) {
  return Object.freeze({ ProfileID: profileId, ChainID: profile.signing_chain_id_hex,
    Genesis: profile.genesis_chronik_hex, Checkpoint: profile.block_1_rpc_hex });
}
