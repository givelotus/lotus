import { readFile } from 'node:fs/promises';
import { ChronikClient } from 'chronik-client';
import { profileIdentityFailure, regtestIdentityFailure } from '../src/connect-check.js';
import { selectVaseTestnetProfile } from '../src/testnet-review-profile.js';
import { fetchLoopbackNode } from './loopback-node-fetch.mjs';
import { configuredNodeRelay } from './private-node-relay.mjs';

const rpcUrl = new URL(`http://127.0.0.1:${Number(process.env.VASE_RPC_PORT ?? 42457)}/`).href;
export const chronikUrl = new URL(`http://127.0.0.1:${Number(process.env.VASE_CHRONIK_PORT ?? 42458)}`).origin;
export const testnetProfileId = process.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const hostedTestnet = process.env.VITE_VASE_HOSTED_TESTNET === '1';
const fetchNode = hostedTestnet ? fetchLoopbackNode : fetch;
const relayAddress = process.env.VASE_NODE_RELAY_ORIGIN;
if (relayAddress && !hostedTestnet) throw new Error('The private relay requires hosted testnet.');
const relay = relayAddress
  ? await configuredNodeRelay(relayAddress, process.env.VASE_NODE_RELAY_SECRET_FILE)
  : null;
export const hasNodeRelay = Boolean(relay);
export const chronikWsUpstreamUrl = relay ? new URL(relayAddress).origin : chronikUrl;

export function fetchChronik(path, options) {
  return relay ? relay(path, options) : fetchNode(chronikUrl + path, options);
}
const testnetProfile = hostedTestnet || testnetProfileId
  ? selectVaseTestnetProfile(testnetProfileId, hostedTestnet, process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT) : null;
const cookiePath = testnetProfile ? process.env.VASE_TESTNET_COOKIE : process.env.VASE_REGTEST_COOKIE;
export const checkpoint = testnetProfile ? process.env.VASE_TESTNET_CHECKPOINT : process.env.VASE_REGTEST_CHECKPOINT;
if ((!relay && !cookiePath) || !/^[0-9a-f]{64}$/.test(checkpoint ?? '')) {
  throw new Error('Set the isolated node cookie path and expected block-1 hash.');
}
if (hostedTestnet && checkpoint !== testnetProfile.block_1_rpc_hex) {
  throw new Error('The hosted node must use the qualified block-one checkpoint.');
}
const chronik = new ChronikClient([chronikUrl]);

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

async function chronikStatus(path) {
  const response = await fetchChronik(path, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error('Lotus V2 Chronik status is unavailable.');
  return response.json();
}

async function readNativeCheckpoints() {
  const genesis = await chronikStatus('/v2/explorer/v1/blocks/by-height/0');
  if (typeof genesis.snapshot_token !== 'string' || !genesis.snapshot_token.length) {
    throw new Error('Native Chronik did not pin the genesis observation.');
  }
  const query = new URLSearchParams({ snapshot_token: genesis.snapshot_token });
  const checkpoint = await chronikStatus('/v2/explorer/v1/blocks/by-height/1?' + query);
  return [genesis, checkpoint].map(({ api_version, snapshot_token, snapshot, data }) => ({
    version: api_version, token: snapshot_token, snapshot,
    blockId: data?.block_id, height: data?.height, status: data?.status,
  }));
}

export async function checkIdentity(request = rpc) {
  const rpcBefore = await request('getblockchaininfo');
  const [configuration, network, genesis, blockOne] =
    await Promise.all([
      request('getchainconfig'),
      request('getnetworkinfo'),
      request('getblockhash', [0]),
      request('getblockhash', [1]),
    ]);
  // Native index snapshots require a coherent read. Parallel snapshot requests can contend.
  const explorer = await chronikStatus('/v2/explorer/v1/status');
  let indexed;
  if (testnetProfile) {
    indexed = { nativeCheckpoints: await readNativeCheckpoints() };
  } else {
    const [indexedGenesis, indexedBlock] = await Promise.all([chronik.block(0), chronik.block(1)]);
    const snapshot = await chronikStatus('/v2/status');
    indexed = { snapshot, chronikGenesis: indexedGenesis.blockInfo?.hash,
      chronikCheckpoint: indexedBlock.blockInfo?.hash };
  }
  const rpcAfter = await request('getblockchaininfo');
  const tip = ({ chain, blocks, bestblockhash }) => ({ chain, blocks, bestblockhash });
  const identity = {
    configVersion: configuration.version,
    chain: configuration.chain,
    addressHrp: configuration.address?.nativehrp,
    networkActive: network.networkactive,
    peerCount: network.connections,
    ...(testnetProfile && { profileId: testnetProfileId }),
    rpcBefore: tip(rpcBefore),
    rpcAfter: tip(rpcAfter),
    rpcGenesis: genesis,
    checkpoint: { height: 1, hash: blockOne },
    expectedCheckpoint: checkpoint,
    explorer,
    ...indexed,
  };
  const failure = testnetProfile
    ? profileIdentityFailure(identity, testnetProfile, true) : regtestIdentityFailure(identity);
  if (failure) throw new Error(failure.error);
  return identity;
}
