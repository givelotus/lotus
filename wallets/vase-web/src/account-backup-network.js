// Which backup profile an account wallet belongs to.
//
// The encrypted seed and unlock wrappers are bound to the network's signing
// domain. A reset that changes only the genesis can reuse this scope. A reset
// that changes the signing domain also changes the wallet's encrypted scope.
//
// The backup record format has six fixed fields, two of which name a chain
// instance (genesis and its pinned checkpoint block). A network-bound backup
// carries `anyChain` in both. No real block hash is all zeros, so it cannot be mistaken for one.
import { checkpointHash } from './connect-check.js';
import { knownNetworks, networkForRpcName } from './networks.js';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

export const anyChain = '0'.repeat(64);
export const resetTestnetBackupMessage = 'The Lotus testnet was reset on December 14, 2026 with a new signing chain ID. This backup belongs to the old testnet and can’t be opened on the new one.';
export const resetTestnetWalletMessage = 'The Lotus testnet was reset on December 14, 2026 with a new signing chain ID. Your previous local testnet wallet in this browser can’t be opened on the new chain — create a new wallet below.';
export const resetTestnetRecoveryCodeMessage = 'The Lotus testnet was reset on December 14, 2026 with a new signing chain ID. This recovery code belongs to the old testnet and can’t be opened on the new one.';
const digest = /^[0-9a-f]{64}$/;

export function networkBound(scope) {
  return scope?.Genesis === anyChain && scope?.Checkpoint === anyChain;
}

function previousTestnetProfiles(chainId) {
  const reset = registry.profiles[registry.signing_profiles?.testnet];
  if (!reset || chainId !== reset.signing_chain_id_hex) return [];
  return Object.entries(registry.profiles).filter(([, profile]) => profile.rpc_network === 'test'
    && profile.owner_approved === true && digest.test(profile.signing_chain_id_hex ?? '')
    && profile.signing_chain_id_hex !== chainId);
}

export function previousTestnetCheckpoints(chainId) {
  return previousTestnetProfiles(chainId)
    .map(([, profile]) => profile.block_1_rpc_hex)
    .filter(checkpoint => digest.test(checkpoint ?? '') && checkpoint !== anyChain);
}

export function isRetiredTestnetCheckpoint(checkpoint) {
  const activeTestnetChainId = registry.profiles[registry.signing_profiles?.testnet]?.signing_chain_id_hex;
  return Boolean(checkpoint && activeTestnetChainId && previousTestnetCheckpoints(activeTestnetChainId).includes(checkpoint));
}

export function hasPreviousTestnetVault(chainId, storage = globalThis.localStorage) {
  if (!chainId || !storage) return false;
  return previousTestnetCheckpoints(chainId).some((oldCheckpoint) =>
    storage.getItem(`vase-vault:1:${oldCheckpoint}`) !== null ||
    storage.getItem(`vase-regtest-disposable-seed:${oldCheckpoint}`) !== null,
  );
}

// Whether this browser holds any wallet, on its own or with an account, that
// is not from a testnet that was reset.
export function hasStoredWallet(storage = globalThis.localStorage) {
  try {
    return Array.from({ length: storage.length }, (_, index) => storage.key(index)).some((key) => {
      const slot = /^vase-(?:vault|account-vault|account-vault-previous|regtest-disposable-seed)(?::1)?:(wallet:1|[0-9a-f]{64})$/.exec(key ?? '')?.[1];
      return slot !== undefined && !isRetiredTestnetCheckpoint(slot);
    });
  } catch { return false; }
}

export function belongsToPreviousTestnet(scope, chain) {
  return previousTestnetProfiles(chain?.ChainID).some(([id, profile]) =>
    scope?.ChainID === profile.signing_chain_id_hex && (
      (scope.ProfileID === knownNetworks.testnet.backupProfile && networkBound(scope))
      || (scope.ProfileID === id && [scope.Genesis, scope.Checkpoint].every(hash => digest.test(hash ?? '') && hash !== anyChain))
    ));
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
    Genesis: profile.genesis_chronik_hex, Checkpoint: checkpointHash(profile) });
}
