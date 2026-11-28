import profiles from '../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' };

const livePort = import.meta.env ? import.meta.env.VITE_VASE_LIVE_PORT : process.env.VITE_VASE_LIVE_PORT;
export const liveConnectOrigin = `http://127.0.0.1:${Number(livePort ?? 4181)}`;
export const liveConnectUrl = `${liveConnectOrigin}/connect.html`;
export const regtestProfile = Object.freeze(profiles.profiles[profiles.active_profiles.regtest]);

const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const unavailable = {
  code: 'CHECKPOINT_UNAVAILABLE',
  error: 'The pinned loopback wallet and Chronik identity could not be verified.',
};
const mismatch = {
  code: 'CHAIN_IDENTITY_MISMATCH',
  error: 'The loopback node and Chronik do not match the pinned Lotus V2 regtest profile.',
};

function reverseHash(hash) {
  return isHash(hash) ? hash.match(/../g).reverse().join('') : undefined;
}

// The gateway projects public identity fields from its fixed RPC and Chronik routes.
// Readiness and stable anchors are instance checks, separate from the network constants.
export function profileIdentityFailure(identity, profile, peerEnabled) {
  const { chain, rpcBefore, rpcAfter, snapshot, explorer, checkpoint } = identity ?? {};
  if (!chain || !rpcBefore || !rpcAfter || !checkpoint || !isHash(identity.expectedCheckpoint)
      || snapshot?.ready !== true || explorer?.ready !== true
      || !snapshot.snapshot || !explorer.binding || !explorer.indexed_anchor || !explorer.authoritative_anchor
      || !Number.isSafeInteger(rpcBefore.blocks) || rpcBefore.blocks < 1
      || !isHash(rpcBefore.bestblockhash) || rpcAfter.blocks !== rpcBefore.blocks
      || rpcBefore.bestblockhash !== rpcAfter.bestblockhash) {
    return unavailable;
  }
  const binding = explorer.binding;
  const view = snapshot.snapshot;
  if (identity.configVersion !== 1 || chain.family !== 'bitcoin' || chain.kind !== 'lotus-v2'
      || chain.network !== profile.rpc_network || rpcBefore.chain !== profile.rpc_network
      || rpcAfter.chain !== profile.rpc_network || identity.networkActive !== peerEnabled
      || (peerEnabled && (!Number.isSafeInteger(identity.peerCount) || identity.peerCount < 1))
      || chain.identifier !== `lotus-v2-${profile.rpc_network}:${profile.genesis_rpc_hex}`
      || chain.genesis !== profile.genesis_rpc_hex || identity.rpcGenesis !== profile.genesis_rpc_hex
      || identity.chronikGenesis !== profile.genesis_rpc_hex
      || profile.caip2 !== `bip122:${identity.rpcGenesis.slice(0, 32)}`
      || identity.addressHrp !== profile.native_address_hrp || snapshot.version !== 2 || explorer.api_version !== '1'
      || chain.chainid !== profile.signing_chain_id_hex || view.chain_id !== profile.signing_chain_id_hex
      || binding.chain_id !== profile.signing_chain_id_hex || binding.genesis !== profile.genesis_chronik_hex
      || view.profile_id !== profile.chronik_index_profile_id || binding.profile_id !== profile.chronik_index_profile_id
      || checkpoint.height !== 1 || checkpoint.hash !== identity.expectedCheckpoint
      || identity.chronikCheckpoint !== identity.expectedCheckpoint) {
    return {
      ...mismatch,
      ...(peerEnabled ? { error: 'The connected node and Chronik do not match the pinned Lotus V2 testnet.' } : {}),
      candidateGenesis: profile.genesis_chronik_hex,
      observedGenesisWire: reverseHash(identity.rpcGenesis),
    };
  }
  const height = String(rpcBefore.blocks);
  const tip = reverseHash(rpcBefore.bestblockhash);
  if (view.height !== height || view.tip !== tip
      || [explorer.indexed_anchor, explorer.authoritative_anchor]
        .some(anchor => anchor.height !== height || anchor.block_id !== tip)) {
    return unavailable;
  }
  return undefined;
}

export function regtestIdentityFailure(identity) {
  return profileIdentityFailure(identity, regtestProfile, false);
}

export function checkConnectIdentity(identity) {
  return regtestIdentityFailure(identity) ?? {
    code: 'NATIVE_INTENT_UNAVAILABLE',
    error: 'This preview has no native intent capability.',
  };
}
