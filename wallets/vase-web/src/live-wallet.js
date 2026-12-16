import { LotusWallet, browserLotusWalletStore } from '#frank-lotus-wallet/wallet.ts';
import { admittedRegtestPaymentChain, capturedRegtestPaymentChain, hostedPaymentChain, paymentChainForVerifiedProfile } from './payment-chain.js';
import { regtestProfile, signingRegtestProfile } from './connect-check.js';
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
      rpcOrder: verified.rpc_genesis_byte_order,
      chronikUrl, seed, storeFor,
    });
  }
  let activeRegtestProfile = regtestCapture?.profile ?? regtestProfile;
  let activePaymentChain = paymentChain;
  if (!regtestCapture) {
    try {
      const detected = verifiedChainProfile(targetNetwork);
      if (detected && detected.genesis_chronik_hex !== regtestProfile.genesis_chronik_hex) {
        activeRegtestProfile = detected;
        activePaymentChain =
          detected.rpc_chain_kind === 'lotus'
            ? capturedRegtestPaymentChain({ profile: detected })
            : Object.freeze({
                ...admittedRegtestPaymentChain,
                chainId: detected.signing_chain_id_hex,
                genesisHash: detected.genesis_chronik_hex,
                caip2: detected.caip2,
                hash: Object.freeze({ kind: 'blake3-tagged', tagPrefix: 'Lotus/v2/' }),
              });
      }
    } catch {
      // Fall back to default regtestProfile if verifiedChainProfile not yet populated
    }
  }
  const chainIdentifier = activePaymentChain.protocolId;
  const storeFor = (firstAddress) => {
    onIdentity?.({ network: chainIdentifier, chainId: activePaymentChain.chainId,
      checkpoint: checkpoint.hash, address: firstAddress });
    return browserLotusWalletStore({
      chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
    });
  };
  return LotusWallet.createForPinnedRegtest({
    profile: { ...activePaymentChain, indexProfile: activeRegtestProfile.chronik_index_profile_id,
      rpcOrder: activeRegtestProfile.rpc_genesis_byte_order },
    chronikUrl, checkpoint, seed, storeFor,
  });
}
