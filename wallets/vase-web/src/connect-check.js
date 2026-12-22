import { coreHashHex, fromHex } from '@givelotus/chronik-client';
import profiles from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

const livePort = import.meta.env ? import.meta.env.VITE_VASE_LIVE_PORT : process.env.VITE_VASE_LIVE_PORT;
export const liveConnectOrigin = `http://127.0.0.1:${Number(livePort ?? 4181)}`;
export const liveConnectUrl = `${liveConnectOrigin}/connect.html`;
export const regtestProfile = Object.freeze(profiles.profiles[profiles.active_profiles.regtest]);
export const signingRegtestProfile = profiles.signing_profiles?.regtest
  ? Object.freeze({
      rpc_chain_kind: 'lotus',
      ...profiles.profiles[profiles.signing_profiles.regtest],
    })
  : null;
export const regtestCapture = typeof __VASE_REGTEST_CAPTURE__ === 'undefined' ? null : __VASE_REGTEST_CAPTURE__;

const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const commissionedChainKind = 'lotus' + '-v2';
const unavailable = {
  code: 'CHECKPOINT_UNAVAILABLE',
  error: 'The pinned loopback wallet and Chronik identity could not be verified.',
};
const mismatch = {
  code: 'CHAIN_IDENTITY_MISMATCH',
  error: 'The loopback node and Chronik do not match the pinned Lotus regtest profile.',
};

export function rpcHashToNative(hash, profile) {
  if (!isHash(hash)) return undefined;
  if (profile.rpc_genesis_byte_order === 'native') return hash;
  if (profile.rpc_genesis_byte_order === 'reverse-native') return coreHashHex(fromHex(hash), 'reverse-native');
  return undefined;
}

export function configuredRegtestCapture(env) {
  const value = env.VASE_REGTEST_PROFILE;
  if (value === undefined) return null;
  if (env.VITE_VASE_HOSTED_TESTNET === '1' || env.VITE_VASE_HOSTED_PAYMENTS === '1'
      || env.VITE_VASE_SHARED_ACCOUNT === '1' || env.VITE_VASE_TESTNET_REVIEW_PROFILE
      || (env.VASE_BIND_HOST !== undefined && env.VASE_BIND_HOST !== '127.0.0.1')
      || env.VASE_CHRONIK_ORIGIN || env.VASE_NODE_RELAY_ORIGIN) {
    throw new Error('VASE_REGTEST_PROFILE requires a local Vase Web gateway and node.');
  }
  const invalid = new Error('VASE_REGTEST_PROFILE requires the captured regtest profile and block 1.');
  let capture;
  try { capture = JSON.parse(value); } catch { throw invalid; }
  const pins = capture?.profile_pins;
  const block = capture?.block_one;
  const checkpoint = { height: block?.height, hash: block?.rpc_block_id_hex };
  if (pins?.rpc_chain_kind !== 'lotus' || pins.rpc_network !== 'regtest'
      || pins.native_address_hrp !== 'rxpi' || pins.native_transaction_version !== 7
      || !['native', 'reverse-native'].includes(pins.rpc_genesis_byte_order)
      || ![pins.genesis_rpc_hex, pins.genesis_chronik_hex, pins.signing_chain_id_hex,
        pins.chronik_index_profile_id, checkpoint.hash, block?.block_id_hex]
        .every(hash => isHash(hash) && hash !== '0'.repeat(64))
      || pins.caip2 !== `bip122:${pins.genesis_rpc_hex.slice(0, 32)}`
      || rpcHashToNative(pins.genesis_rpc_hex, pins) !== pins.genesis_chronik_hex
      || checkpoint.height !== 1 || rpcHashToNative(checkpoint.hash, pins) !== block.block_id_hex
      || (env.VASE_REGTEST_CHECKPOINT !== undefined && env.VASE_REGTEST_CHECKPOINT !== checkpoint.hash)) {
    throw invalid;
  }
  return {
    profile: {
      rpc_chain_kind: pins.rpc_chain_kind,
      rpc_network: pins.rpc_network,
      native_address_hrp: pins.native_address_hrp,
      rpc_genesis_byte_order: pins.rpc_genesis_byte_order,
      genesis_rpc_hex: pins.genesis_rpc_hex,
      genesis_chronik_hex: pins.genesis_chronik_hex,
      caip2: pins.caip2,
      signing_chain_id_hex: pins.signing_chain_id_hex,
      chronik_index_profile_id: pins.chronik_index_profile_id,
    },
    checkpoint,
  };
}

// The selected profile pins the naming used by getchainconfig.
export function rpcChainDescription(profile, genesis) {
  const pinnedKind = profile?.rpc_chain_kind;
  if (pinnedKind !== undefined && pinnedKind !== 'lotus') return undefined;
  const kind = pinnedKind ?? commissionedChainKind;
  const network = profile?.rpc_network ?? 'test';
  return { kind, network, identifier: `${kind}-${network}:${genesis}` };
}

// The height of the block a network's wallets are pinned to and file their
// state under. Mainnet's genesis is fixed by the registry and already names
// the chain, so mainnet pins its genesis: a replaced block 1 there is an
// ordinary reorganisation. Every other network pins block 1.
export function checkpointHeight(profile) {
  return profile?.rpc_network === 'main' ? 0 : 1;
}

// That block's hash for a verified chain profile, in RPC display order.
export function checkpointHash(profile) {
  return checkpointHeight(profile) === 0 ? profile.genesis_rpc_hex : profile.block_1_rpc_hex;
}

// `pinned` lists the blocks read under one snapshot, by height from genesis.
function nativeCheckpointsMatch(blocks, explorer, tip, height, pinned) {
  if (!Array.isArray(blocks) || blocks.length !== pinned.length) return false;
  const token = blocks[0]?.token;
  if (typeof token !== 'string' || token.length === 0
      || typeof explorer.service_epoch !== 'string' || explorer.service_epoch.length === 0
      || typeof explorer.generation !== 'string' || !/^[0-9]+$/.test(explorer.generation)) return false;
  return pinned.every((id, position) => {
    const entry = blocks[position];
    const view = entry?.snapshot;
    return entry?.version === '1' && entry.token === token && entry.status === 'confirmed'
      && entry.height === String(position) && entry.blockId === id
      && view?.tip === tip && view.height === height
      && view.service_epoch === explorer.service_epoch && view.generation === explorer.generation
      && view.chain_id === explorer.binding.chain_id && view.profile_id === explorer.binding.profile_id
      && view.genesis === explorer.binding.genesis;
  });
}

// The gateway projects public identity fields from its fixed RPC and Chronik routes.
// Readiness and stable anchors are instance checks, separate from the network constants.
export function profileIdentityFailure(identity, profile, peerEnabled, { pinNativeCheckpoints = false } = {}) {
  const { chain, rpcBefore, rpcAfter, snapshot, explorer, checkpoint } = identity ?? {};
  if (!chain || !rpcBefore || !rpcAfter || !checkpoint || !isHash(identity.expectedCheckpoint)
      || (!peerEnabled && (snapshot?.ready !== true || !snapshot.snapshot)) || explorer?.ready !== true
      || !explorer.binding || !explorer.indexed_anchor || !explorer.authoritative_anchor
      || !Number.isSafeInteger(rpcBefore.blocks) || rpcBefore.blocks < checkpointHeight(profile)
      || !isHash(rpcBefore.bestblockhash) || rpcAfter.blocks !== rpcBefore.blocks
      || rpcBefore.bestblockhash !== rpcAfter.bestblockhash) {
    return unavailable;
  }
  const binding = explorer.binding;
  const pinnedHeight = checkpointHeight(profile);
  const nativeGenesis = rpcHashToNative(identity.rpcGenesis, profile);
  const nativeCheckpoint = rpcHashToNative(checkpoint.hash, profile);
  const expectedChain = rpcChainDescription(profile, profile.genesis_rpc_hex);
  if (!expectedChain || identity.configVersion !== 1 || chain.family !== 'bitcoin' || chain.kind !== expectedChain.kind
      || chain.network !== profile.rpc_network || rpcBefore.chain !== profile.rpc_network
      || rpcAfter.chain !== profile.rpc_network || identity.networkActive !== peerEnabled
      || (peerEnabled && (!Number.isSafeInteger(identity.peerCount) || identity.peerCount < 1))
      || chain.identifier !== expectedChain.identifier
      || chain.genesis !== profile.genesis_rpc_hex || identity.rpcGenesis !== profile.genesis_rpc_hex
      || !nativeGenesis || nativeGenesis !== profile.genesis_chronik_hex
      || profile.caip2 !== `bip122:${identity.rpcGenesis.slice(0, 32)}`
      || identity.addressHrp !== profile.native_address_hrp || explorer.api_version !== '1'
      || chain.chainid !== profile.signing_chain_id_hex
      || binding.chain_id !== profile.signing_chain_id_hex || binding.genesis !== profile.genesis_chronik_hex
      || binding.profile_id !== profile.chronik_index_profile_id
      || checkpoint.height !== pinnedHeight || checkpoint.hash !== identity.expectedCheckpoint
      || !nativeCheckpoint || (pinnedHeight === 0 && checkpoint.hash !== profile.genesis_rpc_hex)
      || (!peerEnabled && (snapshot.version !== 2 || snapshot.snapshot.chain_id !== profile.signing_chain_id_hex
        || snapshot.snapshot.profile_id !== profile.chronik_index_profile_id
        || identity.chronikGenesis !== nativeGenesis
        || identity.chronikCheckpoint !== nativeCheckpoint))) {
    return {
      ...mismatch,
      ...(peerEnabled ? { error: 'The connected node and Chronik do not match the pinned Lotus testnet.' } : {}),
      candidateGenesis: profile.genesis_chronik_hex,
      observedGenesisWire: nativeGenesis,
    };
  }
  const height = String(rpcBefore.blocks);
  const tip = rpcHashToNative(rpcBefore.bestblockhash, profile);
  if ((!peerEnabled && (snapshot.snapshot.height !== height || snapshot.snapshot.tip !== tip))
      || [explorer.indexed_anchor, explorer.authoritative_anchor]
        .some(anchor => anchor.height !== height || anchor.block_id !== tip)) {
    return unavailable;
  }
  if ((peerEnabled || pinNativeCheckpoints) && !nativeCheckpointsMatch(identity.nativeCheckpoints, explorer, tip, height,
    pinnedHeight === 0 ? [nativeGenesis] : [nativeGenesis, nativeCheckpoint])) return unavailable;
  return undefined;
}

export function resolveRegtestProfile(identity, options) {
  if (!profileIdentityFailure(identity, regtestProfile, false, options)) {
    return regtestProfile;
  }
  if (signingRegtestProfile && !profileIdentityFailure(identity, signingRegtestProfile, false, options)) {
    return signingRegtestProfile;
  }
  return null;
}

export function regtestIdentityFailure(identity, options) {
  const historicalFailure = profileIdentityFailure(identity, regtestProfile, false, options);
  if (!historicalFailure) return undefined;
  if (signingRegtestProfile && !profileIdentityFailure(identity, signingRegtestProfile, false, options)) {
    return undefined;
  }
  return historicalFailure;
}

export function pinnedRegtestIdentityFailure(identity, capture, options) {
  if (identity?.expectedCheckpoint !== capture.checkpoint.hash) return mismatch;
  return profileIdentityFailure(identity, capture.profile, false, options);
}

export function checkConnectIdentity(identity, capture = regtestCapture) {
  if (!isHash(identity?.expectedCheckpoint)) return unavailable;
  const failure = capture ? pinnedRegtestIdentityFailure(identity, capture) : regtestIdentityFailure(identity);
  if (capture && failure?.code === mismatch.code && !failure.candidateGenesis) {
    return {
      ...failure,
      candidateGenesis: capture.profile.genesis_chronik_hex,
      observedGenesisWire: rpcHashToNative(identity.rpcGenesis, capture.profile),
    };
  }
  return failure ?? {
    code: 'NATIVE_INTENT_UNAVAILABLE',
    error: 'This preview has no native intent capability.',
  };
}
