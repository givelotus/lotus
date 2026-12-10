import { liveConnectOrigin, profileIdentityFailure, regtestIdentityFailure, regtestProfile } from './connect-check.js';
import { resolveWalletOrigin, selectWalletAccountRealm } from './account-realm.js';
import { selectVaseTestnetProfile } from './testnet-review-profile.js';

export const isExtensionOrigin = /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
  globalThis.location?.protocol ?? '',
);
export const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
export const sharedAccountWallet = !isExtensionOrigin && hostedPayments && import.meta.env.VITE_VASE_SHARED_ACCOUNT === '1';
export const profileId = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
export const expectedCheckpoint = import.meta.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
const profile = hostedPayments ? selectVaseTestnetProfile(profileId, true, expectedCheckpoint) : null;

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
export const networkName = profile ? 'Lotus testnet' : 'Local Lotus network';
export const networkLabel = networkName + ' · Test funds only';

export async function walletCheckpoint() {
  if (isExtensionOrigin) {
    // On extension protocols (chrome-extension: / moz-extension: / safari-web-extension:),
    // bypass location.origin !== walletOrigin and /node-profile, returning the pinned 64-hex checkpoint.
    return { hash: expectedCheckpoint || regtestProfile.genesis_rpc_hex };
  }
  if (!walletOrigin || location.origin !== walletOrigin) {
    throw new Error('Open Vase at its configured address.');
  }
  const response = await fetch('/node-profile', { cache: 'no-store' });
  if (!response.ok) throw new Error('Vase could not verify the network.');
  const identity = await response.json();
  if (profile ? identity.walletPayments !== true || identity.profileId !== profileId
      || identity.expectedCheckpoint !== expectedCheckpoint || profileIdentityFailure(identity, profile, true)
    : regtestIdentityFailure(identity)) {
    throw new Error('The node does not match this wallet’s network and checkpoint.');
  }
  return identity.checkpoint;
}

// Account wallet operations require the same qualified network identity as
// actual hosted payments. A local record may still be opened by a compatible
// account-capable release when network availability changes.
export function qualifiedAccountWalletChain(checkpoint) {
  if (!sharedAccountWallet || !profile || checkpoint !== expectedCheckpoint
      || !walletOrigin || location.origin !== walletOrigin
      || !selectWalletAccountRealm(import.meta.env.VITE_LOTUS_ACCOUNT_REALMS, location.origin)) {
    throw new Error('This wallet network is not qualified for shared account backups.');
  }
  return {
    ProfileID: profileId,
    ChainID: profile.signing_chain_id_hex,
    Genesis: profile.genesis_chronik_hex,
    Checkpoint: checkpoint,
  };
}
