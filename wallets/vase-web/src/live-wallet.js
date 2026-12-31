import { LotusWallet, browserLotusWalletStore } from '#frank-lotus-wallet/wallet.ts';
import { admittedRegtestPaymentChain, capturedRegtestPaymentChain, hostedPaymentChain, mainnetPaymentChain } from './payment-chain.js';
import { regtestProfile } from './connect-check.js';
import { currentNetwork, hostedPayments, keepNetworkForWallet, networkEndpoint, profileId, regtestCapture, verifiedChainProfile, walletCheckpoint, walletOrigin } from './wallet-profile.js';

const resetChain = regtestCapture && capturedRegtestPaymentChain(regtestCapture);
// The chain of the network this page loaded on. It is the page's only chain:
// the wallet it opens, the addresses it accepts and every feature use it.
export const paymentChain = !hostedPayments ? resetChain ?? admittedRegtestPaymentChain
  : currentNetwork()?.rpcNetwork === 'main' ? mainnetPaymentChain() : hostedPaymentChain(profileId);

/** `doFetch`: how the wallet asks its server, when that is not the plain `fetch` of the page. */
export async function openVaseWallet(seed, onIdentity, { fetch: doFetch } = {}) {
  const targetNetwork = currentNetwork();
  const checkpoint = await walletCheckpoint({ targetNetwork });
  const chronikUrl = walletOrigin + networkEndpoint('chronik', targetNetwork);
  if (hostedPayments) {
    // Bind signing and index reads to the chain the gateway just verified.
    const verified = verifiedChainProfile(targetNetwork);
    const isMainnet = paymentChain.network === 'mainnet';
    if (isMainnet !== (verified.rpc_network === 'main')
        || (isMainnet && (verified.signing_chain_id_hex !== paymentChain.chainId || verified.genesis_chronik_hex !== paymentChain.genesisHash))) {
      throw new Error('Vase has not verified the network.');
    }
    keepNetworkForWallet();
    const activeChain = paymentChain;
    const chainIdentifier = activeChain.protocolId;
    const storeFor = (firstAddress) => {
      onIdentity?.({ network: chainIdentifier, chainId: activeChain.chainId,
        checkpoint: checkpoint.hash, address: firstAddress });
      return browserLotusWalletStore({
        chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
      });
    };
    const pins = {
      profileId: chainIdentifier, chainId: activeChain.chainId, genesis: verified.genesis_chronik_hex,
      indexProfile: verified.chronik_index_profile_id,
      rpcOrder: verified.rpc_genesis_byte_order,
      chronikUrl, seed, storeFor, fetch: doFetch,
    };
    // Mainnet is pinned to its genesis block, testnet to its block 1.
    return isMainnet ? LotusWallet.createForMainnet({ ...pins, genesisRpc: checkpoint.hash })
      : LotusWallet.createForTestnet({ ...pins, blockOne: checkpoint.hash });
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
    chronikUrl, checkpoint, seed, storeFor, fetch: doFetch,
  });
}
