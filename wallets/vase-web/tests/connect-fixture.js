import { regtestProfile } from '../src/connect-check.js';

// Synthetic observations shape for policy and browser-route tests, with no node or wallet.
export function fixtureIdentity() {
  const {
    genesis_rpc_hex: genesis, genesis_chronik_hex: wireGenesis, signing_chain_id_hex: chainId,
    chronik_index_profile_id: profileId, native_address_hrp: nativeHrp,
  } = regtestProfile;
  const checkpoint = '1e'.repeat(31) + '6c';
  const tip = 'a8' + '37'.repeat(31);
  const wireTip = '37'.repeat(31) + 'a8';
  const rpcTip = { chain: 'regtest', blocks: 2, bestblockhash: tip };
  const anchor = { height: '2', block_id: wireTip };
  return {
    configVersion: 1,
    chain: { family: 'bitcoin', kind: 'lotus-v2', network: 'regtest',
      identifier: `lotus-v2-regtest:${genesis}`, genesis, chainid: chainId },
    addressHrp: nativeHrp,
    networkActive: false,
    rpcBefore: { ...rpcTip },
    rpcAfter: { ...rpcTip },
    rpcGenesis: genesis,
    checkpoint: { height: 1, hash: checkpoint },
    expectedCheckpoint: checkpoint,
    chronikGenesis: genesis,
    chronikCheckpoint: checkpoint,
    snapshot: { ready: true, version: 2, snapshot: { chain_id: chainId, profile_id: profileId, height: '2', tip: wireTip } },
    explorer: { ready: true, api_version: '1', binding: { chain_id: chainId, genesis: wireGenesis, profile_id: profileId },
      indexed_anchor: { ...anchor }, authoritative_anchor: { ...anchor } },
  };
}
