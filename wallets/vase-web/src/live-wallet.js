import { LOTUS_REGTEST } from '@givelotus/nakamoto/lotus';
import { chronikLotusIndexer } from '#frank-lotus-wallet/chronik.ts';
import { LotusWallet, browserLotusWalletStore } from '#frank-lotus-wallet/wallet.ts';
import { hostedPaymentChain } from './payment-chain.js';
import { regtestProfile } from './connect-check.js';
import { hostedPayments, networkEndpoint, profileId, regtestCapture, verifiedChainProfile, walletCheckpoint, walletOrigin } from './wallet-profile.js';

const resetChain = regtestCapture && Object.freeze({
  ...LOTUS_REGTEST,
  chainId: regtestCapture.profile.signing_chain_id_hex,
  genesisHash: regtestCapture.profile.genesis_chronik_hex,
  hash: Object.freeze({ kind: 'blake3-tagged', tagPrefix: 'Lotus/' }),
});
export const paymentChain = hostedPayments ? hostedPaymentChain(profileId) : resetChain ?? LOTUS_REGTEST;

export async function openVaseWallet(seed, onIdentity) {
  if (!hostedPayments && !resetChain && LOTUS_REGTEST.chainId !== regtestProfile.signing_chain_id_hex) {
    throw new Error('Open Vase at its configured address.');
  }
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
  if (resetChain) {
    return LotusWallet.createForPinnedRegtest({
      profile: { ...resetChain, indexProfile: regtestCapture.profile.chronik_index_profile_id,
        rpcOrder: regtestCapture.profile.rpc_genesis_byte_order },
      chronikUrl, checkpoint, seed, storeFor,
    });
  }
  const indexer = chronikLotusIndexer({ url: chronikUrl, nativeRead: {
    chainId: regtestProfile.signing_chain_id_hex,
    genesis: regtestProfile.genesis_chronik_hex,
    indexProfile: regtestProfile.chronik_index_profile_id,
    rpcOrder: regtestProfile.rpc_genesis_byte_order,
  } });
  return LotusWallet.create({
    chainIdentifier, seed, checkpoint, indexer, storeFor,
  });
}
