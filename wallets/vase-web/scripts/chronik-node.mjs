// Network identity read from a node's Chronik alone, and the second node a
// gateway serves when its deployment turns mainnet on.
import { ChronikClient, coreHashHex, fromHex } from '@givelotus/chronik-client';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { profileIdentityFailure, rpcChainDescription } from '../src/connect-check.js';
import { knownNetworks } from '../src/networks.js';
import { publishedChainIdentity, withChainIdentity } from '../src/testnet-review-profile.js';

export function toExplorerStatusView(status) {
  return {
    api_version: '1',
    ready: status.ready,
    reason: status.reason,
    service_epoch: status.serviceEpoch,
    generation: status.generation !== undefined ? String(status.generation) : undefined,
    binding: status.binding && {
      chain_id: status.binding.chainId,
      genesis: status.binding.genesis,
      profile_id: status.binding.profileId,
    },
    indexed_anchor: status.indexedAnchor && {
      block_id: status.indexedAnchor.blockId,
      height: String(status.indexedAnchor.height),
    },
    authoritative_anchor: status.authoritativeAnchor && {
      block_id: status.authoritativeAnchor.blockId,
      height: String(status.authoritativeAnchor.height),
    },
  };
}

function toSnapshotView(snapshot) {
  return snapshot && {
    chain_id: snapshot.chainId,
    genesis: snapshot.genesis,
    profile_id: snapshot.profileId,
    tip: snapshot.tip,
    height: String(snapshot.height),
    service_epoch: snapshot.serviceEpoch,
    generation: String(snapshot.generation),
  };
}

// Genesis and block 1 as the index holds them, read under one snapshot.
export async function readNativeCheckpoints(chronik) {
  const signal = AbortSignal.timeout(5_000);
  const genesis = await chronik.explorerBlockByHeight(0, { signal });
  if (typeof genesis.snapshotToken !== 'string' || !genesis.snapshotToken.length) {
    throw new Error('Native Chronik did not pin the genesis observation.');
  }
  const checkpoint = await chronik.explorerBlockByHeight(1, {
    snapshotToken: genesis.snapshotToken,
    signal,
  });
  return [genesis, checkpoint].map((entry) => ({
    version: '1',
    token: entry.snapshotToken,
    snapshot: toSnapshotView(entry.snapshot),
    blockId: entry.block?.summary?.blockId,
    height: entry.block?.summary ? String(entry.block.summary.height) : undefined,
    status: entry.block?.summary?.status,
  }));
}

// The report a gateway publishes when Chronik is its only upstream.
// `profile` carries what is fixed for the network; the genesis, block 1 and
// tip are the ones Chronik holds. `chainProfile` turns the report into the
// chain the node must prove before anything is served; when it returns
// nothing the report is returned unchecked.
export async function chronikIdentity(chronik, { profile, profileId, expectedCheckpoint, chainProfile = () => profile } = {}) {
  const status = await chronik.status({ signal: AbortSignal.timeout(5_000) });
  const explorer = toExplorerStatusView(status);
  if (!status.ready || !status.binding || !status.indexedAnchor) {
    throw new Error('Chronik is not ready.');
  }
  const nativeCheckpoints = await readNativeCheckpoints(chronik);
  const genesisId = nativeCheckpoints[0]?.blockId ?? status.binding.genesis;
  const blockOneId = nativeCheckpoints[1]?.blockId;
  if (!blockOneId) {
    throw new Error('Chronik block-1 checkpoint unavailable.');
  }
  const rpcByteOrder = profile?.rpc_genesis_byte_order ?? 'reverse-native';
  const formatRpc = digest => coreHashHex(fromHex(digest), rpcByteOrder);
  const rpcGenesis = formatRpc(genesisId);
  const rpcBlockOne = formatRpc(blockOneId);
  const chainDescription = rpcChainDescription(profile, rpcGenesis);
  if (!chainDescription) throw new Error('The pinned profile has an unsupported RPC chain kind.');
  const tip = {
    chain: chainDescription.network,
    blocks: Number(status.indexedAnchor.height),
    bestblockhash: formatRpc(status.indexedAnchor.blockId),
  };
  const identity = {
    configVersion: 1,
    chain: {
      family: 'bitcoin',
      ...chainDescription,
      genesis: rpcGenesis,
      chainid: status.binding.chainId,
    },
    addressHrp: profile?.native_address_hrp ?? 'txpi',
    networkActive: true,
    peerCount: 1,
    ...(profileId && { profileId }),
    rpcBefore: tip,
    rpcAfter: tip,
    rpcGenesis,
    checkpoint: { height: 1, hash: rpcBlockOne },
    expectedCheckpoint: expectedCheckpoint || rpcBlockOne,
    explorer,
    nativeCheckpoints,
  };
  // Chronik is the only upstream here, so it must itself prove the genesis,
  // block 1 and index profile before anything is served.
  const proven = chainProfile(identity);
  if (proven) {
    identity.expectedIdentity = publishedChainIdentity(proven);
    const failure = profileIdentityFailure(identity, proven, true);
    if (failure) throw new Error(failure.error);
  }
  return identity;
}

const READ_TTL_MS = 5_000;
// Mainnet is open once this many blocks stand on top of block 1. Anyone can
// mine block 1 ahead of time and hold it back, so several may compete in the
// first minutes, and a wallet files its state under the block 1 it is given.
export const MAINNET_BLOCK_ONE_BURIAL = 6;

// The mainnet node of a gateway whose deployment turns mainnet on, or null.
//
// The registry fixes mainnet's genesis, signing chain and address prefix, and
// the node must match them. Block 1 and the Chronik index profile are not
// written anywhere: they are read from the node, so the gateway needs no new
// setting when mainnet starts. Until the node shows block 1 buried under
// MAINNET_BLOCK_ONE_BURIAL blocks `readIdentity` fails, the gateway refuses
// every mainnet route and the wallet shows the network as not open yet. The
// block 1 first served is the only one this process ever serves: if the node
// later shows another, mainnet is not open again. That memory is this
// process's own; see the README for restarts and replicas.
// The exact origin a setting names, without one trailing slash, or null.
export function chronikOrigin(setting) {
  try {
    const url = new URL(setting);
    const named = String(setting).replace(/\/$/, '');
    return ['http:', 'https:'].includes(url.protocol) && url.origin === named ? url.origin : null;
  } catch { return null; }
}

export function mainnetNode(env, {
  networks = '',
  network = knownNetworks.mainnet,
  row = registry.profiles?.[registry.signing_profiles?.mainnet],
  client = (baseUrl, fetchChronik) => new ChronikClient({
    baseUrl,
    coreHashOrder: 'native',
    fetch: (url, init) => fetchChronik(String(url).slice(baseUrl.length), init),
  }),
  now = Date.now,
  log = console.error,
} = {}) {
  if (!String(networks).split(',').includes('mainnet')) return null;
  if (!env.VASE_MAINNET_CHRONIK_ORIGIN || !network.genesis.hash) return null;
  // A wrong value must not stop the gateway: testnet is served either way.
  const origin = chronikOrigin(env.VASE_MAINNET_CHRONIK_ORIGIN);
  if (!origin) {
    log('[vase] VASE_MAINNET_CHRONIK_ORIGIN must be an origin such as http://10.0.0.1:19445; it is ignored, and mainnet has no node and is not open');
    return null;
  }
  const profile = Object.freeze({
    rpc_network: network.rpcNetwork,
    native_address_hrp: network.addressPrefix,
    rpc_genesis_byte_order: row.rpc_genesis_byte_order,
    signing_chain_id_hex: row.signing_chain_id_hex,
  });
  const fetchChronik = (path, options) => fetch(origin + path, { ...options, redirect: 'error' });
  const chronik = client(origin, fetchChronik);
  let servedBlockOne;
  async function checkIdentity() {
    const identity = await chronikIdentity(chronik, {
      profile,
      chainProfile: report => withChainIdentity(profile, {
        checkpoint: report.checkpoint.hash,
        genesisRpc: network.genesis.hash,
        genesisChronik: coreHashHex(fromHex(network.genesis.hash), profile.rpc_genesis_byte_order),
        indexProfile: report.explorer.binding?.profile_id,
      }),
    });
    if (identity.rpcBefore.blocks < 1 + MAINNET_BLOCK_ONE_BURIAL) {
      throw new Error('Lotus mainnet block 1 is not buried yet.');
    }
    servedBlockOne ??= identity.checkpoint.hash;
    if (identity.checkpoint.hash !== servedBlockOne) {
      log(`[vase] the mainnet node now shows block 1 ${identity.checkpoint.hash}; this gateway served ${servedBlockOne} and will not serve another`);
      throw new Error('Lotus mainnet block 1 changed.');
    }
    return identity;
  }
  // Every mainnet request asks whether mainnet is open, and every open wallet
  // asks while it waits. Concurrent asks share one read, and its answer,
  // open or not, is reused for a few seconds.
  let reading;
  let last;
  function readIdentity() {
    if (last && now() - last.at < READ_TTL_MS) {
      return last.identity ? Promise.resolve(last.identity) : Promise.reject(new Error('Lotus mainnet is not open yet.'));
    }
    reading ??= checkIdentity()
      .then((identity) => { last = { at: now(), identity }; return identity; },
        (failure) => { last = { at: now() }; throw failure; })
      .finally(() => { reading = undefined; });
    return reading;
  }
  return { readIdentity, checkIdentity, fetchChronik, wsUpstreamUrl: origin };
}
