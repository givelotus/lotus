import { LotusWallet, browserLotusWalletStore } from '#frank-lotus-wallet/wallet.ts';
import { admittedRegtestPaymentChain, capturedRegtestPaymentChain, hostedPaymentChain, paymentChainForVerifiedProfile } from './payment-chain.js';
import { regtestProfile } from './connect-check.js';
import { currentNetwork, hostedPayments, networkEndpoint, profileId, regtestCapture, verifiedChainProfile, walletCheckpoint, walletOrigin } from './wallet-profile.js';

const resetChain = regtestCapture && capturedRegtestPaymentChain(regtestCapture);
export const paymentChain = hostedPayments ? hostedPaymentChain(profileId) : resetChain ?? admittedRegtestPaymentChain;

export async function openVaseWallet(seed, onIdentity, { targetNetwork = currentNetwork() } = {}) {
  const checkpoint = await walletCheckpoint({ targetNetwork });
  const chronikUrl = walletOrigin + networkEndpoint('chronik', targetNetwork);
  if (hostedPayments) {
    // Bind signing and index reads to the chain the gateway just verified.
    const verified = verifiedChainProfile(targetNetwork);
    const isMainnet = targetNetwork?.rpcNetwork === 'main' || verified.rpc_network === 'main';
    const activeChain = isMainnet
      ? paymentChainForVerifiedProfile('lotus-mainnet', verified)
      : paymentChain;
    const chainIdentifier = activeChain.protocolId;
    const storeFor = (firstAddress) => {
      onIdentity?.({ network: chainIdentifier, chainId: activeChain.chainId,
        checkpoint: checkpoint.hash, address: firstAddress });
      return browserLotusWalletStore({
        chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
      });
    };
    const factory = isMainnet ? LotusWallet.createForMainnet.bind(LotusWallet) : LotusWallet.createForTestnet.bind(LotusWallet);
    return factory({
      profileId: chainIdentifier, chainId: activeChain.chainId, genesis: verified.genesis_chronik_hex,
      indexProfile: verified.chronik_index_profile_id, blockOne: checkpoint.hash,
      chronikUrl, seed, storeFor,
    });
  }
  const chainIdentifier = paymentChain.protocolId;
  const storeFor = (firstAddress) => {
    onIdentity?.({ network: chainIdentifier, chainId: paymentChain.chainId,
      checkpoint: checkpoint.hash, address: firstAddress });
    return browserLotusWalletStore({
      chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
    });
  };
  const profile = regtestCapture?.profile ?? regtestProfile;
  return LotusWallet.createForPinnedRegtest({
    profile: { ...paymentChain, indexProfile: profile.chronik_index_profile_id,
      rpcOrder: profile.rpc_genesis_byte_order },
    chronikUrl, checkpoint, seed, storeFor,
  });
}
