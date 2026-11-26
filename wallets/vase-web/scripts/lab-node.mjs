import { readFile } from 'node:fs/promises';
import { ChronikClient } from 'chronik-client';
import profile from '../../../sdk/fixtures/vase-v2-regtest/1.json' with { type: 'json' };

const rpcUrl = 'http://127.0.0.1:42457/';
export const chronikUrl = 'http://127.0.0.1:42458';
const cookiePath = process.env.VASE_REGTEST_COOKIE;
export const checkpoint = process.env.VASE_REGTEST_CHECKPOINT;
if (!cookiePath || !/^[0-9a-f]{64}$/.test(checkpoint ?? '')) {
  throw new Error('Set the isolated node cookie path and expected block-1 hash.');
}
const authorization = `Basic ${Buffer.from((await readFile(cookiePath, 'utf8')).trim()).toString('base64')}`;
const chronik = new ChronikClient([chronikUrl]);

export async function rpc(method, params = []) {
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

export async function checkIdentity() {
  const [chain, network, genesis, blockOne, indexedGenesis, indexedBlock, status] = await Promise.all([
    rpc('getblockchaininfo'),
    rpc('getnetworkinfo'),
    rpc('getblockhash', [0]),
    rpc('getblockhash', [1]),
    chronik.block(0),
    chronik.block(1),
    fetch(`${chronikUrl}/v2/status`, {
      redirect: 'error', signal: AbortSignal.timeout(5_000),
    }).then(async (response) => {
      if (!response.ok) throw new Error('Lotus V2 Chronik status is unavailable.');
      return response.json();
    }),
  ]);
  if (chain.chain !== 'regtest' || network.networkactive !== false
      || genesis !== profile.genesis_rpc_hex || blockOne !== checkpoint
      || indexedGenesis.blockInfo.hash !== genesis || indexedBlock.blockInfo.hash !== checkpoint
      || status.snapshot?.chain_id !== profile.signing_chain_id_hex) {
    throw new Error('The RPC node and Chronik must match the isolated regtest profile and block-1 checkpoint.');
  }
}
