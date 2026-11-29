import { LOTUS_V2_REGTEST, encodeLotusV2KeyhashAddress, lotusV2Keyhash } from '@frank/nakamoto/lotus-v2';
import { hexToBytes } from '@noble/hashes/utils';
import { chronikLotusV2Indexer } from '#frank-lotus-wallet/chronik.ts';
import { LotusV2Wallet, browserLotusV2WalletStore } from '#frank-lotus-wallet/wallet.ts';
import { liveConnectOrigin, regtestIdentityFailure, regtestProfile } from './connect-check.js';

export const labOrigin = liveConnectOrigin;
export const explorerOrigin = `http://127.0.0.1:${Number(import.meta.env.VITE_VASE_EXPLORER_PORT ?? 4182)}`;
export const labAmount = 1_000_000n;
// The recipient's x-only public key comes from the shared disposable scalar-1 vector.
const recipientKey = hexToBytes('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
export const labRecipient = encodeLotusV2KeyhashAddress(LOTUS_V2_REGTEST, lotusV2Keyhash(recipientKey));

export async function walletCheckpoint() {
  if (location.origin !== labOrigin || LOTUS_V2_REGTEST.chainId !== regtestProfile.signing_chain_id_hex) {
    throw new Error('Open the live wallet on its dedicated loopback origin.');
  }

  const response = await fetch('/node-profile');
  if (!response.ok) throw new Error('The isolated regtest node is unavailable.');
  const identity = await response.json();
  if (regtestIdentityFailure(identity)) {
    throw new Error('The regtest checkpoint does not match the lab profile.');
  }

  return identity.checkpoint;
}

export async function openLabWallet(seed) {
  const checkpoint = await walletCheckpoint();
  const chainIdentifier = LOTUS_V2_REGTEST.protocolId;
  const indexer = chronikLotusV2Indexer({ url: `${labOrigin}/chronik`, nativeRead: {
    chainId: regtestProfile.signing_chain_id_hex,
    genesis: regtestProfile.genesis_chronik_hex,
    indexProfile: regtestProfile.chronik_index_profile_id,
    rpcOrder: regtestProfile.rpc_genesis_byte_order,
  } });
  return LotusV2Wallet.create({
    chainIdentifier, seed, checkpoint, indexer,
    storeFor: (firstAddress) => browserLotusV2WalletStore({
      chainIdentifier, checkpointHash: checkpoint.hash, firstAddress,
    }),
  });
}
