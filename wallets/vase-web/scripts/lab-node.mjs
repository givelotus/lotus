import { readFile } from 'node:fs/promises';
import { ChronikClient } from 'chronik-client';
import { regtestIdentityFailure } from '../src/connect-check.js';

const rpcUrl = 'http://127.0.0.1:42457/';
export const chronikUrl = 'http://127.0.0.1:42458';
const cookiePath = process.env.VASE_REGTEST_COOKIE;
export const checkpoint = process.env.VASE_REGTEST_CHECKPOINT;
if (!cookiePath || !/^[0-9a-f]{64}$/.test(checkpoint ?? '')) {
  throw new Error('Set the isolated node cookie path and expected block-1 hash.');
}
const chronik = new ChronikClient([chronikUrl]);

export async function rpc(method, params = []) {
  const authorization = `Basic ${Buffer.from((await readFile(cookiePath, 'utf8')).trim()).toString('base64')}`;
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'vase-lab', method, params }),
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  const { error, result } = await response.json();
  if (!response.ok || error) throw new Error(`The isolated node failed ${method}.`);
  return result;
}

async function chronikStatus(path) {
  const response = await fetch(`${chronikUrl}${path}`, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error('Lotus V2 Chronik status is unavailable.');
  return response.json();
}

export async function checkIdentity() {
  const rpcBefore = await rpc('getblockchaininfo');
  const [configuration, network, genesis, blockOne, indexedGenesis, indexedBlock, snapshot, explorer] =
    await Promise.all([
      rpc('getchainconfig'),
      rpc('getnetworkinfo'),
      rpc('getblockhash', [0]),
      rpc('getblockhash', [1]),
      chronik.block(0),
      chronik.block(1),
      chronikStatus('/v2/status'),
      chronikStatus('/v2/explorer/v1/status'),
    ]);
  const rpcAfter = await rpc('getblockchaininfo');
  const tip = ({ chain, blocks, bestblockhash }) => ({ chain, blocks, bestblockhash });
  const identity = {
    configVersion: configuration.version,
    chain: configuration.chain,
    addressHrp: configuration.address?.nativehrp,
    networkActive: network.networkactive,
    rpcBefore: tip(rpcBefore),
    rpcAfter: tip(rpcAfter),
    rpcGenesis: genesis,
    checkpoint: { height: 1, hash: blockOne },
    expectedCheckpoint: checkpoint,
    chronikGenesis: indexedGenesis.blockInfo?.hash,
    chronikCheckpoint: indexedBlock.blockInfo?.hash,
    snapshot,
    explorer,
  };
  const failure = regtestIdentityFailure(identity);
  if (failure) throw new Error(failure.error);
  return identity;
}
