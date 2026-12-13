import { LotusWallet, browserLotusWalletStore } from '#frank-lotus-wallet/wallet.ts';
import { admittedRegtestPaymentChain, capturedRegtestPaymentChain, hostedPaymentChain } from './payment-chain.js';
import { regtestProfile } from './connect-check.js';
import { hostedPayments, networkEndpoint, profileId, regtestCapture, verifiedChainProfile, walletCheckpoint, walletOrigin } from './wallet-profile.js';

const resetChain = regtestCapture && capturedRegtestPaymentChain(regtestCapture);
export const paymentChain = hostedPayments ? hostedPaymentChain(profileId) : resetChain ?? admittedRegtestPaymentChain;

export async function openVaseWallet(seed, onIdentity) {
  const checkpoint = await walletCheckpoint();
  const chainIdentifier = paymentChain.protocolId;
  const chronikUrl = walletOrigin + networkEndpoint('chronik');
  const storeFor = (firstAddress) => {
    onIdentity?.({ network: chainIdentifier, chainId: paymentChain.chainId,
      checkpoint: checkpoint.hash, address: firstAddress });
    return browserLotusWalletStore({
      chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
    });
  };
  if (hostedPayments) {
    // Bind signing and index reads to the chain the gateway just verified.
    const verified = verifiedChainProfile();
    return LotusWallet.createForTestnet({
      profileId: chainIdentifier, chainId: paymentChain.chainId, genesis: verified.genesis_chronik_hex,
      indexProfile: verified.chronik_index_profile_id, blockOne: checkpoint.hash,
      chronikUrl, seed, storeFor,
    });
  }
  const profile = regtestCapture?.profile ?? regtestProfile;
  return LotusWallet.createForPinnedRegtest({
    profile: { ...paymentChain, indexProfile: profile.chronik_index_profile_id,
      rpcOrder: profile.rpc_genesis_byte_order },
    chronikUrl, checkpoint, seed, storeFor,
  });
}
