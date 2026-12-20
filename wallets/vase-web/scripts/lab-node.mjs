import { readFile } from 'node:fs/promises';
import { ChronikClient, coreHashHex, fromHex } from '@givelotus/chronik-client';
import { configuredRegtestCapture, pinnedRegtestIdentityFailure, profileIdentityFailure, regtestIdentityFailure, rpcChainDescription } from '../src/connect-check.js';
import { publishedChainIdentity, selectVaseTestnetProfile, withChainIdentity } from '../src/testnet-review-profile.js';
import { fetchLoopbackNode } from './loopback-node-fetch.mjs';
import { configuredNodeRelay } from './private-node-relay.mjs';

const rpcUrl = new URL(`http://127.0.0.1:${Number(process.env.VASE_RPC_PORT ?? 42457)}/`).href;
export const chronikUrl = new URL(`http://127.0.0.1:${Number(process.env.VASE_CHRONIK_PORT ?? 42458)}`).origin;
export const testnetProfileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
export const regtestCapture = configuredRegtestCapture(process.env);
const hostedTestnet = process.env.VITE_VASE_HOSTED_TESTNET === '1';
const fetchNode = hostedTestnet || regtestCapture ? fetchLoopbackNode : fetch;
const directChronikOrigin = process.env.VASE_CHRONIK_ORIGIN
  ? new URL(process.env.VASE_CHRONIK_ORIGIN).origin
  : null;
const relayAddress = directChronikOrigin ? null : process.env.VASE_NODE_RELAY_ORIGIN;
if (relayAddress && !hostedTestnet) throw new Error('The private relay requires hosted testnet.');
const relay = relayAddress
  ? await configuredNodeRelay(relayAddress, process.env.VASE_NODE_RELAY_SECRET_FILE)
  : null;
export const hasNodeRelay = Boolean(directChronikOrigin || relay);
export const chronikWsUpstreamUrl = directChronikOrigin ?? (relay ? new URL(relayAddress).origin : chronikUrl);

export function fetchChronik(path, options) {
  if (directChronikOrigin) {
    return fetch(directChronikOrigin + path, { ...options, redirect: 'error' });
  }
  return relay ? relay(path, options) : fetchNode(chronikUrl + path, options);
}
const baseTestnetProfile = hostedTestnet || testnetProfileId
  ? selectVaseTestnetProfile(testnetProfileId, hostedTestnet) : null;
const cookiePath = baseTestnetProfile ? process.env.VASE_TESTNET_COOKIE : process.env.VASE_REGTEST_COOKIE;
export const checkpoint = baseTestnetProfile ? process.env.VASE_TESTNET_CHECKPOINT
  : regtestCapture?.checkpoint.hash ?? process.env.VASE_REGTEST_CHECKPOINT;
if (!/^[0-9a-f]{64}$/.test(checkpoint ?? '') && (baseTestnetProfile || !directChronikOrigin)) {
  throw new Error('Set the expected block-1 hash.');
}
if (!directChronikOrigin && !relay && !cookiePath) {
  throw new Error('Set the isolated node cookie path and expected block-1 hash.');
}
// The chain this gateway serves is named by its runtime environment. Values
// left unset fall back to the registry row; nothing here comes from the build.
function configuredTestnetProfile() {
  const genesisChronik = process.env.VASE_GENESIS_CHRONIK || baseTestnetProfile.genesis_chronik_hex;
  const envOrder = process.env.VASE_RPC_GENESIS_BYTE_ORDER;
  let byteOrder = envOrder;
  if (!byteOrder) {
    if (process.env.VASE_GENESIS_RPC && /^[0-9a-f]{64}$/.test(genesisChronik)) {
      if (process.env.VASE_GENESIS_RPC === genesisChronik) byteOrder = 'native';
      else if (process.env.VASE_GENESIS_RPC === coreHashHex(fromHex(genesisChronik), 'reverse-native')) byteOrder = 'reverse-native';
      else byteOrder = baseTestnetProfile.rpc_genesis_byte_order;
    } else {
      byteOrder = baseTestnetProfile.rpc_genesis_byte_order;
    }
  }
  const genesisRpc = process.env.VASE_GENESIS_RPC
    || ((process.env.VASE_GENESIS_CHRONIK || envOrder) && /^[0-9a-f]{64}$/.test(genesisChronik) && ['native', 'reverse-native'].includes(byteOrder)
      ? coreHashHex(fromHex(genesisChronik), byteOrder)
      : baseTestnetProfile.genesis_rpc_hex);
  return withChainIdentity(baseTestnetProfile, {
    checkpoint,
    genesisChronik,
    genesisRpc,
    indexProfile: process.env.VASE_INDEX_PROFILE || baseTestnetProfile.chronik_index_profile_id,
    rpcGenesisByteOrder: byteOrder,
  });
}
const testnetProfile = baseTestnetProfile ? configuredTestnetProfile() : null;
// lab-node reads binary block(0)/block(1) as digest-order identity hashes (chronikGenesis/chronikCheckpoint).
const chronik = new ChronikClient({
  baseUrl: chronikUrl,
  coreHashOrder: 'native',
  fetch: (url, init) => fetchChronik(String(url).slice(chronikUrl.length), init),
});

async function readAuthorization() {
  if (relay) return undefined;
  return `Basic ${Buffer.from((await readFile(cookiePath, 'utf8')).trim()).toString('base64')}`;
}

export async function rpc(method, params = []) {
  return requestRpc(await readAuthorization(), method, params);
}

export async function openRpcSession() {
  const authorization = await readAuthorization();
  return (method, params) => requestRpc(authorization, method, params);
}

function identityRpcPath(method, params) {
  if (method === 'getblockhash' && params.length === 1) {
    if (params[0] === 0) return '/rpc/genesis';
    if (params[0] === 1) return '/rpc/block-one';
  }
  if (!params.length) {
    if (method === 'getblockchaininfo') return '/rpc/chain';
    if (method === 'getchainconfig') return '/rpc/config';
    if (method === 'getnetworkinfo') return '/rpc/network';
  }
  throw new Error('The testnet relay serves only network identity reads.');
}

async function requestRpc(authorization, method, params = []) {
  const signal = AbortSignal.timeout(5_000);
  const response = relay
    ? await relay(identityRpcPath(method, params), { signal })
    : await fetchNode(rpcUrl, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: 'vase-lab', method, params }),
      redirect: 'error',
      signal,
    });
  const { error, result } = await response.json();
  if (!response.ok || error) throw new Error(`The isolated node failed ${method}.`);
  return result;
}

function toExplorerStatusView(status) {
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

async function readNativeCheckpoints() {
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

export async function checkIdentity(request = rpc, options) {
  if (directChronikOrigin) {
    const status = await chronik.status({ signal: AbortSignal.timeout(5_000) });
    const explorer = toExplorerStatusView(status);
    if (!status.ready || !status.binding || !status.indexedAnchor) {
      throw new Error('Chronik is not ready.');
    }
    const nativeCheckpoints = await readNativeCheckpoints();
    const genesisId = nativeCheckpoints[0]?.blockId ?? status.binding.genesis;
    const blockOneId = nativeCheckpoints[1]?.blockId;
    if (!blockOneId) {
      throw new Error('Chronik block-1 checkpoint unavailable.');
    }
    const rpcByteOrder = testnetProfile?.rpc_genesis_byte_order ?? 'reverse-native';
    const formatRpc = digest => coreHashHex(fromHex(digest), rpcByteOrder);
    const rpcGenesis = formatRpc(genesisId);
    const rpcBlockOne = formatRpc(blockOneId);
    const chainDescription = rpcChainDescription(testnetProfile, rpcGenesis);
    if (!chainDescription) throw new Error('The pinned profile has an unsupported RPC chain kind.');
    const height = Number(status.indexedAnchor.height);
    const tip = {
      chain: chainDescription.network,
      blocks: height,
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
      addressHrp: testnetProfile?.native_address_hrp ?? 'txpi',
      networkActive: true,
      peerCount: 1,
      ...(testnetProfile && { profileId: testnetProfileId }),
      rpcBefore: tip,
      rpcAfter: tip,
      rpcGenesis,
      checkpoint: { height: 1, hash: rpcBlockOne },
      expectedCheckpoint: checkpoint || rpcBlockOne,
      ...(testnetProfile && { expectedIdentity: publishedChainIdentity(testnetProfile) }),
      explorer,
      nativeCheckpoints,
    };
    // Chronik is the only upstream here, so it must itself prove the
    // configured genesis, block 1 and index profile before anything is served.
    const failure = testnetProfile && profileIdentityFailure(identity, testnetProfile, true);
    if (failure) throw new Error(failure.error);
    return identity;
  }
  const rpcBefore = await request('getblockchaininfo');
  const [configuration, network, genesis, blockOne, snowstormInfo] =
    await Promise.all([
      request('getchainconfig'),
      request('getnetworkinfo'),
      request('getblockhash', [0]),
      request('getblockhash', [1]),
      request('getsnowstorminfo').catch(() => null),
    ]);
  // Native index snapshots require a coherent read. Parallel snapshot requests can contend.
  const status = await chronik.status({ signal: AbortSignal.timeout(5_000) });
  const explorer = toExplorerStatusView(status);
  let indexed;
  if (testnetProfile) {
    indexed = { nativeCheckpoints: await readNativeCheckpoints() };
  } else {
    const [indexedGenesis, indexedBlock] = await Promise.all([chronik.block(0), chronik.block(1)]);
    const snapshot = {
      version: 2,
      ready: status.ready,
      snapshot: status.binding && status.indexedAnchor && {
        chain_id: status.binding.chainId,
        genesis: status.binding.genesis,
        profile_id: status.binding.profileId,
        tip: status.indexedAnchor.blockId,
        height: String(status.indexedAnchor.height),
      },
    };
    indexed = { snapshot, chronikGenesis: indexedGenesis.blockInfo?.hash,
      chronikCheckpoint: indexedBlock.blockInfo?.hash,
      ...(options?.pinNativeCheckpoints && { nativeCheckpoints: await readNativeCheckpoints() }) };
  }
  const rpcAfter = await request('getblockchaininfo');
  const tip = ({ chain, blocks, bestblockhash }) => ({ chain, blocks, bestblockhash });
  const identity = {
    configVersion: configuration.version,
    chain: configuration.chain,
    addressHrp: configuration.address?.nativehrp,
    networkActive: network.networkactive,
    peerCount: network.connections,
    ...(snowstormInfo && typeof snowstormInfo === 'object' && typeof snowstormInfo.enabled === 'boolean'
      && { snowstorm: { enabled: snowstormInfo.enabled } }),
    ...(testnetProfile && { profileId: testnetProfileId }),
    rpcBefore: tip(rpcBefore),
    rpcAfter: tip(rpcAfter),
    rpcGenesis: genesis,
    checkpoint: { height: 1, hash: blockOne },
    expectedCheckpoint: checkpoint,
    ...(testnetProfile && { expectedIdentity: publishedChainIdentity(testnetProfile) }),
    explorer,
    ...indexed,
  };
  const failure = testnetProfile ? profileIdentityFailure(identity, testnetProfile, true)
    : regtestCapture ? pinnedRegtestIdentityFailure(identity, regtestCapture, options)
      : regtestIdentityFailure(identity, options);
  if (failure) throw new Error(failure.error);
  return identity;
}
