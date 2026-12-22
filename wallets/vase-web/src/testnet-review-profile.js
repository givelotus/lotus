import canonicalRegistry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import reviewRegistry from '../../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json' with { type: 'json' };
import { checkpointHeight, rpcHashToNative } from './connect-check.js';

export const testnetStatusPath = '/testnet-status.html';

const isChainHash = hash => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && hash !== '0'.repeat(64);

export function testnetStatusEntry(profile, checkpoint) {
  if (!/^[a-f0-9]{64}$/.test(checkpoint ?? '')) throw new Error('Set the pinned block-1 checkpoint.');
  return testnetStatusPath + '?' + new URLSearchParams({ profile, checkpoint });
}

export function selectTestnetReviewProfile(id) {
  const profile = Object.hasOwn(reviewRegistry.profiles, id) ? reviewRegistry.profiles[id] : undefined;
  if (profile?.status !== 'provisional-daemon' || profile.rpc_network !== 'test'
      || !['native', 'reverse-native'].includes(profile.rpc_genesis_byte_order) || profile.native_address_hrp !== 'txpi'
      || profile.owner_approved !== false || profile.release_eligible !== false || profile.extension_signing_enabled !== false
      || ![profile.genesis_rpc_hex, profile.genesis_chronik_hex].every(isChainHash)
      || rpcHashToNative(profile.genesis_rpc_hex, profile) !== profile.genesis_chronik_hex
      || !/^[a-f0-9]{40}$/.test(profile.source_commit ?? '')) {
    throw new Error('Select an exact provisional Lotus testnet profile for this private review.');
  }
  return Object.freeze(profile);
}

// The registry row qualifies the network: its name, address prefix, transaction
// version and signing chain. It does not decide which chain instance a running
// wallet serves; see withChainIdentity.
export function hostedVaseNetworkProfile(registry, id) {
  const profile = Object.hasOwn(registry?.profiles ?? {}, id) ? registry.profiles[id] : undefined;
  if (registry?.schema !== 'lotus-v2/network-profiles/1' || id !== registry.active_profiles?.testnet
      || profile?.status !== 'implemented-testnet'
      || profile.owner_approved !== true || profile.release_eligible !== true
      || profile.rpc_network !== 'test' || profile.native_address_hrp !== 'txpi'
      || profile.native_transaction_version !== 7 || profile.extension_signing_enabled !== true
      || rpcHashToNative(profile.genesis_rpc_hex, profile) !== profile.genesis_chronik_hex
      || ![profile.genesis_rpc_hex, profile.genesis_chronik_hex, profile.signing_chain_id_hex, profile.chronik_index_profile_id,
        profile.block_1_rpc_hex, profile.daemon_sha256].every(isChainHash)
      || ![profile.source_commit, profile.source_tree]
        .every(revision => typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision))
      || profile.caip2 !== `bip122:${profile.genesis_rpc_hex.slice(0, 32)}`) {
    throw new Error('Select the owner-approved, qualified public testnet from the canonical Lotus profile registry.');
  }
  const identityFields = ['caip2', 'genesis_chronik_hex', 'signing_chain_id_hex', 'chronik_index_profile_id', 'block_1_rpc_hex'];
  if (Object.entries(registry.profiles).some(([otherId, other]) => otherId !== id
      && identityFields.some(field => other?.[field] === profile[field]))) {
    throw new Error('The qualified public testnet identity collides with another canonical profile.');
  }
  return Object.freeze({ ...profile });
}

// The registry row with the block-1 checkpoint the registry recorded. Only for
// records that name a registered chain, such as older account backups; a
// running wallet takes its chain identity at runtime instead.
export function qualifiedHostedVaseProfile(registry, id, checkpoint) {
  const profile = hostedVaseNetworkProfile(registry, id);
  if (checkpoint !== profile.block_1_rpc_hex) {
    throw new Error('The hosted Vase checkpoint differs from the canonical public testnet.');
  }
  return profile;
}

// Environment settings select a registry row. They cannot supply a replacement
// profile, and the row does not pin a chain instance.
export function selectVaseTestnetProfile(id, hosted) {
  return hosted ? hostedVaseNetworkProfile(canonicalRegistry, id) : selectTestnetReviewProfile(id);
}

// A testnet reset changes the genesis, block 1 and Chronik index profile while
// the network facts stay the same. The gateway takes these from its runtime
// environment and proves them against its node; the browser takes them from
// its gateway's /node-profile. Neither is compiled into a build.
//
// Mainnet is pinned to its genesis (see checkpointHeight), so its profile
// takes no separate checkpoint and records no block 1.
export function withChainIdentity(profile, { checkpoint, genesisRpc, genesisChronik, indexProfile, rpcGenesisByteOrder } = {}) {
  const byteOrder = rpcGenesisByteOrder ?? profile?.rpc_genesis_byte_order;
  const pinsGenesis = checkpointHeight(profile) === 0;
  if (!['native', 'reverse-native'].includes(byteOrder)
      || ![...(pinsGenesis ? [] : [checkpoint]), genesisRpc, genesisChronik, indexProfile].every(isChainHash)
      || rpcHashToNative(genesisRpc, { rpc_genesis_byte_order: byteOrder }) !== genesisChronik) {
    throw new Error('The chain identity for this testnet is missing or malformed.');
  }
  return Object.freeze({
    ...profile,
    rpc_genesis_byte_order: byteOrder,
    genesis_rpc_hex: genesisRpc,
    genesis_chronik_hex: genesisChronik,
    chronik_index_profile_id: indexProfile,
    ...(!pinsGenesis && { block_1_rpc_hex: checkpoint }),
    caip2: `bip122:${genesisRpc.slice(0, 32)}`,
  });
}

// What the gateway publishes in /node-profile so its browser client can adopt
// the same chain identity the gateway verified.
export function publishedChainIdentity(profile) {
  return {
    genesisRpc: profile.genesis_rpc_hex,
    genesisChronik: profile.genesis_chronik_hex,
    indexProfile: profile.chronik_index_profile_id,
    rpcGenesisByteOrder: profile.rpc_genesis_byte_order,
  };
}

// The browser's view of the chain: bundled network facts plus the identity its
// own gateway reports. The caller still runs profileIdentityFailure on it.
export function gatewayChainProfile(profile, identity) {
  return withChainIdentity(profile, { ...identity?.expectedIdentity, checkpoint: identity?.expectedCheckpoint });
}

// Marks a bundle built with wallet payments enabled so the gateway can warn
// when its runtime flags disagree. It carries no chain identity.
export function hostedPaymentBuildMarker(env) {
  if (env.VITE_VASE_HOSTED_PAYMENTS !== '1') return null;
  if (env.VITE_VASE_HOSTED_TESTNET !== '1') throw new Error('Direct testnet payments require hosted Vase.');
  const id = env.VITE_VASE_TESTNET_REVIEW_PROFILE;
  selectVaseTestnetProfile(id, true);
  return `<meta name="vase-testnet-payments" content="${id}">`;
}

// Account-wide password rotation must preserve older approved testnet wallets,
// even though this wallet release permits payments only on its active profile.
// Use the same canonical qualification checks and exact checkpoint without
// allowing a backend-supplied profile or widening payment eligibility.
export function qualifiedHistoricalBackupProfile(id, checkpoint) {
  return qualifiedHostedVaseProfile({
    ...canonicalRegistry,
    active_profiles: { ...canonicalRegistry.active_profiles, testnet: id },
  }, id, checkpoint);
}
