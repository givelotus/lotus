import { LOTUS_V2_REGTEST } from '@frank/nakamoto/lotus-v2';
import { chronikLotusV2Indexer } from '#frank-lotus-wallet/chronik.ts';
import { LotusV2Wallet, browserLotusV2WalletStore } from '#frank-lotus-wallet/wallet.ts';
import { qualifiedHostedPaymentChain } from './payment-chain.js';
import { liveConnectOrigin, profileIdentityFailure, regtestIdentityFailure, regtestProfile } from './connect-check.js';

export const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
const profileId = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const expectedCheckpoint = import.meta.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
const selected = hostedPayments ? qualifiedHostedPaymentChain(profileId, expectedCheckpoint) : null;
export const paymentChain = selected?.chain ?? LOTUS_V2_REGTEST;
export const walletOrigin = hostedPayments ? 'https://wallet.lotus.net' : liveConnectOrigin;
export const explorerOrigin = hostedPayments ? 'https://explorer.lotus.net'
  : `http://127.0.0.1:${Number(import.meta.env.VITE_VASE_EXPLORER_PORT ?? 4182)}`;
export const networkName = selected ? 'Lotus testnet' : 'Private Lotus V2 regtest';
export const networkLabel = networkName + ' · Test funds only';
export async function walletCheckpoint() {
  if (location.origin !== walletOrigin || (!hostedPayments && LOTUS_V2_REGTEST.chainId !== regtestProfile.signing_chain_id_hex)) {
    throw new Error('Open Vase at its configured address.');
  }

  const response = await fetch('/node-profile', { cache: 'no-store' });
  if (!response.ok) throw new Error('Vase could not verify the network.');
  const identity = await response.json();
  if (selected ? identity.walletPayments !== true || identity.profileId !== profileId
      || identity.expectedCheckpoint !== expectedCheckpoint || profileIdentityFailure(identity, selected.profile, true)
    : regtestIdentityFailure(identity)) {
    throw new Error('The node does not match this wallet’s network and checkpoint.');
  }

  return identity.checkpoint;
}

export async function openVaseWallet(seed) {
  const checkpoint = await walletCheckpoint();
  const chainIdentifier = paymentChain.protocolId;
  const chronikUrl = `${walletOrigin}/chronik`;
  const storeFor = (firstAddress) => browserLotusV2WalletStore({
    chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
  });
  if (selected) {
    return LotusV2Wallet.createForTestnet({
      profileId: chainIdentifier, chainId: paymentChain.chainId, genesis: selected.profile.genesis_chronik_hex,
      indexProfile: selected.profile.chronik_index_profile_id, blockOne: checkpoint.hash,
      chronikUrl, seed, storeFor,
    });
  }
  const indexer = chronikLotusV2Indexer({ url: chronikUrl, nativeRead: {
    chainId: regtestProfile.signing_chain_id_hex,
    genesis: regtestProfile.genesis_chronik_hex,
    indexProfile: regtestProfile.chronik_index_profile_id,
    rpcOrder: regtestProfile.rpc_genesis_byte_order,
  } });
  return LotusV2Wallet.create({
    chainIdentifier, seed, checkpoint, indexer, storeFor,
  });
}
