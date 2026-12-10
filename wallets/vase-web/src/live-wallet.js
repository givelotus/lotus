import { LOTUS_REGTEST } from '@givelotus/nakamoto/lotus';
import { chronikLotusIndexer } from '#frank-lotus-wallet/chronik.ts';
import { LotusWallet, browserLotusWalletStore } from '#frank-lotus-wallet/wallet.ts';
import { qualifiedHostedPaymentChain } from './payment-chain.js';
import { regtestProfile } from './connect-check.js';
import { hostedPayments, profileId, expectedCheckpoint, walletCheckpoint, walletOrigin } from './wallet-profile.js';

const selected = hostedPayments ? qualifiedHostedPaymentChain(profileId, expectedCheckpoint) : null;
export const paymentChain = selected?.chain ?? LOTUS_REGTEST;

export async function openVaseWallet(seed, onIdentity) {
  if (!hostedPayments && LOTUS_REGTEST.chainId !== regtestProfile.signing_chain_id_hex) {
    throw new Error('Open Vase at its configured address.');
  }
  const checkpoint = await walletCheckpoint();
  const chainIdentifier = paymentChain.protocolId;
  const chronikUrl = `${walletOrigin}/api/v1/chronik`;
  const storeFor = (firstAddress) => {
    onIdentity?.({ network: chainIdentifier, chainId: paymentChain.chainId,
      checkpoint: checkpoint.hash, address: firstAddress });
    return browserLotusWalletStore({
      chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
    });
  };
  if (selected) {
    return LotusWallet.createForTestnet({
      profileId: chainIdentifier, chainId: paymentChain.chainId, genesis: selected.profile.genesis_chronik_hex,
      indexProfile: selected.profile.chronik_index_profile_id, blockOne: checkpoint.hash,
      chronikUrl, seed, storeFor,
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
