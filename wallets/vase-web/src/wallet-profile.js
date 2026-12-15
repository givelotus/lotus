import { liveConnectOrigin, pinnedRegtestIdentityFailure, profileIdentityFailure, regtestCapture, regtestIdentityFailure, regtestProfile } from './connect-check.js';
import { resolveWalletOrigin, selectWalletAccountRealm } from './account-realm.js';
import { gatewayChainProfile, selectVaseTestnetProfile } from './testnet-review-profile.js';
import { chainBoundBackupChain, networkBackupChain } from './account-backup-network.js';
import { matchWalletChain } from './account-backup-client.js';
import {
  deploymentNetworks, networkIdentityFailure, networkLabel as labelFor, offeredNetworks, selectNetwork,
  showNetworkChoice, storeNetworkChoice, storedNetworkChoice,
} from './networks.js';

export const isExtensionOrigin = /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
  globalThis.location?.protocol ?? '',
);
export const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
export const sharedAccountWallet = !isExtensionOrigin && hostedPayments && import.meta.env.VITE_VASE_SHARED_ACCOUNT === '1';
export const profileId = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
export { regtestCapture };
// Network facts from the bundled registry row. The chain instance (genesis,
// block 1, Chronik index profile) is whatever this wallet's own gateway
// verified against its node, so a testnet reset needs no new build.
const profile = hostedPayments ? selectVaseTestnetProfile(profileId, true) : null;
// The networks this deployment offers and the one in use. A hosted wallet
// with no network on offer opens nothing: every network read below refuses.
export const networkChoices = hostedPayments ? offeredNetworks(deploymentNetworks()) : [];
export const network = selectNetwork(networkChoices, storedNetworkChoice());
export const networkChoiceVisible = showNetworkChoice(networkChoices);
// The page binds to one network when it loads, so choosing another reloads it.
export function chooseNetwork(id) {
  storeNetworkChoice(networkChoices, id);
  location.reload();
}
// A path on the wallet's origin that reaches the node of the network in use.
// A local build has one node, at the paths the wallet has always used.
export function networkEndpoint(name) {
  return profile ? activeNetwork().endpoints[name] : { nodeProfile: '/node-profile', chronik: '/api/v1/chronik' }[name];
}
function activeNetwork() {
  // The bundled profile carries the network facts for the network in use.
  if (!network || network.rpcNetwork !== profile.rpc_network || network.addressPrefix !== profile.native_address_hrp) {
    throw new Error('No Lotus network is available in this wallet.');
  }
  return network;
}
let verifiedProfile = null;
let verifiedPoolOrigin = '';
const verifiedCheckpointKey = `vase.verified-checkpoint.${profileId}`;

// The chain identity the gateway last verified in this page. Signing and
// index reads bind to it.
export function verifiedChainProfile() {
  if (!verifiedProfile) throw new Error('Vase has not verified the network.');
  return verifiedProfile;
}

export function miningPoolOrigin() {
  return verifiedPoolOrigin || String(import.meta.env.VITE_VASE_MINING_POOL_URL ?? '').trim();
}

// The checkpoint this browser last saw its gateway verify, for opening an
// existing wallet record while offline.
export function lastVerifiedCheckpoint() {
  if (regtestCapture) return null;
  try {
    const stored = localStorage.getItem(verifiedCheckpointKey);
    return /^[0-9a-f]{64}$/.test(stored ?? '') ? stored : null;
  } catch { return null; }
}

export const walletOrigin = isExtensionOrigin
  ? (hostedPayments ? (import.meta.env.VITE_VASE_WALLET_ORIGIN || 'https://wallet.lotus.net') : liveConnectOrigin)
  : resolveWalletOrigin({
    hosted: hostedPayments,
    sharedAccounts: sharedAccountWallet,
    realmConfig: import.meta.env.VITE_LOTUS_ACCOUNT_REALMS,
    currentOrigin: globalThis.location?.origin,
    legacyHostedOrigin: import.meta.env.VITE_VASE_WALLET_ORIGIN,
    localOrigin: liveConnectOrigin,
  });
export const explorerOrigin = hostedPayments
  ? (import.meta.env.VITE_VASE_EXPLORER_ORIGIN || 'https://explorer.lotus.net')
  : `http://127.0.0.1:${Number(import.meta.env.VITE_VASE_EXPLORER_PORT ?? 4182)}`;
export const networkName = profile ? (network?.name ?? 'Lotus') : 'Local Lotus network';
export const networkLabel = profile ? (network ? labelFor(network) : 'No network available') : networkName + ' · Test funds only';

export async function walletCheckpoint({ signal } = {}) {
  if (isExtensionOrigin) {
    if (regtestCapture && location.protocol !== 'chrome-extension:') {
      throw new Error('Open Vase at its configured address.');
    }
    // The extension page has its own origin. Ask its wallet gateway for the
    // verified checkpoint before opening the wallet or its vault.
    return verifiedCheckpoint(await fetch(`${walletOrigin}${networkEndpoint('nodeProfile')}`, {
      cache: 'no-store',
      signal,
      ...(!profile && { redirect: 'error' }),
    }));
  }
  if (!walletOrigin || location.origin !== walletOrigin) {
    throw new Error('Open Vase at its configured address.');
  }
  return verifiedCheckpoint(await fetch(networkEndpoint('nodeProfile'), {
    cache: 'no-store',
    signal,
    ...(regtestCapture && { redirect: 'error' }),
  }));
}

async function verifiedCheckpoint(response) {
  if (!response.ok) throw new Error('Vase could not verify the network.');
  const identity = await response.json();
  const mismatch = new Error('The node does not match this wallet’s network and checkpoint.');
  if (!profile) {
    const failure = regtestCapture ? pinnedRegtestIdentityFailure(identity, regtestCapture) : regtestIdentityFailure(identity);
    if (failure) throw mismatch;
    return identity.checkpoint;
  }
  let chainProfile;
  try { chainProfile = gatewayChainProfile(profile, identity); } catch { throw mismatch; }
  if (identity.walletPayments !== true || identity.profileId !== profileId
      || networkIdentityFailure(activeNetwork(), identity)
      || profileIdentityFailure(identity, chainProfile, true)) throw mismatch;
  verifiedProfile = chainProfile;
  verifiedPoolOrigin = typeof identity.miningPoolUrl === 'string' ? identity.miningPoolUrl.trim() : '';
  try { localStorage.setItem(verifiedCheckpointKey, identity.checkpoint.hash); } catch { /* storage is optional here */ }
  return identity.checkpoint;
}

// Account wallet operations require the same verified network as hosted
// payments. The backup stays bound to that network's signing domain, even
// when its genesis or checkpoint changes.
//
// A wallet that this browser connected to an account before backups became
// per network carries the identity of the chain it was made on. While that
// chain is still the one being served it keeps opening under that identity.
export function qualifiedAccountWalletChain(checkpoint, record = null) {
  if (!sharedAccountWallet || !verifiedProfile || !network?.features.accountBackups || checkpoint !== verifiedProfile.block_1_rpc_hex
      || !walletOrigin || location.origin !== walletOrigin
      || !selectWalletAccountRealm(import.meta.env.VITE_LOTUS_ACCOUNT_REALMS, location.origin)) {
    throw new Error('This wallet network is not qualified for shared account backups.');
  }
  const chainBound = chainBoundBackupChain(profileId, verifiedProfile);
  return record && matchWalletChain(record.scope, chainBound) ? chainBound : networkBackupChain(verifiedProfile);
}
