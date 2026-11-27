import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

export const liveConnectOrigin = 'http://127.0.0.1:4181';
export const liveConnectUrl = `${liveConnectOrigin}/connect.html`;
// Full canonical genesis from the Browser Connect development profile.
export const candidateConnectGenesis = 'b585aa892e1c53863bcb5810074a187fc8dc3b0c12e81e015b4b73a7f88c8e15';

export function checkConnectIdentity(identity) {
  if (identity?.genesis !== profile.genesis_rpc_hex || identity?.checkpoint?.height !== 1
      || !/^[0-9a-f]{64}$/.test(identity.checkpoint.hash)
      || identity?.signingChainId !== profile.signing_chain_id_hex) {
    return { code: 'CHECKPOINT_UNAVAILABLE', error: 'The pinned loopback wallet and Chronik identity could not be verified.' };
  }

  // The pinned node prints block IDs in reverse order on its JSON-RPC boundary.
  const wireGenesis = bytesToHex(hexToBytes(identity.genesis).reverse());
  if (wireGenesis !== candidateConnectGenesis) {
    return {
      code: 'CHAIN_IDENTITY_MISMATCH',
      error: 'The pinned node is on a different regtest genesis than the Browser Connect candidate.',
      candidateGenesis: candidateConnectGenesis,
      observedGenesisRpc: identity.genesis,
      observedGenesisWire: wireGenesis,
    };
  }
  return { code: 'NATIVE_INTENT_UNAVAILABLE', error: 'This preview has no native intent capability.' };
}
