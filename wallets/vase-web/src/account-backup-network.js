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
import { knownNetworks, networkForRpcName } from './networks.js';

export const anyChain = '0'.repeat(64);
const digest = /^[0-9a-f]{64}$/;

export function networkBound(scope) {
  return scope?.Genesis === anyChain && scope?.Checkpoint === anyChain;
}

// `profile` is the wallet's verified network profile. Only its network name
// and signing domain are used.
export function networkBackupChain(profile) {
  const network = networkForRpcName(profile?.rpc_network);
  const id = network?.features.accountBackups ? network.backupProfile : undefined;
  if (!id || !digest.test(profile.signing_chain_id_hex ?? '') || profile.signing_chain_id_hex === anyChain) {
    throw new Error('Account backups are not available on this network.');
  }
  return Object.freeze({ ProfileID: id, ChainID: profile.signing_chain_id_hex, Genesis: anyChain, Checkpoint: anyChain });
}

// Another network-bound backup under the same account is trusted only when
// its profile is a known network's and it shares this wallet's signing domain.
// The caller refuses a scope that differs from the result.
export function knownNetworkBackupChain(scope, chain) {
  const network = Object.values(knownNetworks).find(item => item.backupProfile === scope?.ProfileID);
  if (!network || !network.features.accountBackups) throw new Error('An account wallet backup does not belong to a trusted network.');
  return Object.freeze({ ProfileID: network.backupProfile, ChainID: chain.ChainID, Genesis: anyChain, Checkpoint: anyChain });
}

// Backups made before profiles were per network named one chain instance.
// They stay readable for as long as that chain is the one being served.
export function chainBoundBackupChain(profileId, profile) {
  return Object.freeze({ ProfileID: profileId, ChainID: profile.signing_chain_id_hex,
    Genesis: profile.genesis_chronik_hex, Checkpoint: profile.block_1_rpc_hex });
}
