import { regtestProfile, rpcChainDescription, rpcHashToNative } from '../src/connect-check.js';

// Synthetic observations shape for policy and browser-route tests, with no node or wallet.
export function fixtureIdentity(capture = null) {
  const profile = capture?.profile ?? regtestProfile;
  const {
    genesis_rpc_hex: genesis, genesis_chronik_hex: wireGenesis, signing_chain_id_hex: chainId,
    chronik_index_profile_id: profileId, native_address_hrp: nativeHrp,
  } = profile;
  const checkpoint = capture?.checkpoint.hash ?? '1e'.repeat(31) + '6c';
  const wireTip = '37'.repeat(31) + 'a8';
  const tip = rpcHashToNative(wireTip, profile);
  const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex');
  const rpcTip = { chain: 'regtest', blocks: 2, bestblockhash: tip };
  const anchor = { height: '2', block_id: wireTip };
  return {
    configVersion: 1,
    chain: { family: 'bitcoin', ...rpcChainDescription(profile, genesis), genesis, chainid: chainId },
    addressHrp: nativeHrp,
    networkActive: false,
    rpcBefore: { ...rpcTip },
    rpcAfter: { ...rpcTip },
    rpcGenesis: genesis,
    checkpoint: { height: 1, hash: checkpoint },
    expectedCheckpoint: checkpoint,
    chronikGenesis: wireGenesis,
    chronikCheckpoint: rpcHashToNative(checkpoint, profile),
    snapshot: { ready: true, version: 2, snapshot: { chain_id: chainId, profile_id: profileId, height: '2', tip: wireTip } },
    explorer: { ready: true, api_version: '1', binding: { chain_id: chainId, genesis: wireGenesis, profile_id: profileId },
      indexed_anchor: { ...anchor }, authoritative_anchor: { ...anchor } },
  };
}

// What a hosted gateway reports for one instance of the public testnet when it
// reads Chronik directly. `chain` names the instance the gateway was configured
// for at runtime; `observed` overrides what its node actually showed.
export function hostedGatewayIdentity(profile, profileId, chain, observed = {}) {
  const { genesis, indexProfile, checkpoint } = { ...chain, ...observed };
  const { kind } = fixtureIdentity().chain;
  const wire = hash => profile.rpc_genesis_byte_order === 'reverse-native'
    ? Buffer.from(hash, 'hex').reverse().toString('hex') : hash;
  const rpcHash = '5d'.repeat(31) + 'f1';
  const tip = wire(rpcHash);
  const genesisWire = wire(genesis);
  const anchor = { height: '7', block_id: tip };
  const rpcTip = { chain: profile.rpc_network, blocks: 7, bestblockhash: rpcHash };
  const explorer = {
    api_version: '1', ready: true, service_epoch: 'epoch', generation: '3',
    binding: { chain_id: profile.signing_chain_id_hex, genesis: genesisWire, profile_id: indexProfile },
    indexed_anchor: { ...anchor }, authoritative_anchor: { ...anchor },
  };
  return {
    configVersion: 1,
    chain: { family: 'bitcoin', kind, network: profile.rpc_network,
      identifier: `${kind}-${profile.rpc_network}:${genesis}`, genesis, chainid: profile.signing_chain_id_hex },
    addressHrp: profile.native_address_hrp,
    networkActive: true,
    peerCount: 1,
    profileId,
    rpcBefore: { ...rpcTip },
    rpcAfter: { ...rpcTip },
    rpcGenesis: genesis,
    checkpoint: { height: 1, hash: checkpoint },
    expectedCheckpoint: chain.checkpoint,
    expectedIdentity: {
      genesisRpc: chain.genesis, genesisChronik: wire(chain.genesis), indexProfile: chain.indexProfile,
      rpcGenesisByteOrder: profile.rpc_genesis_byte_order,
    },
    explorer,
    nativeCheckpoints: [genesisWire, wire(checkpoint)].map((blockId, height) => ({
      version: '1', token: 'snapshot', status: 'confirmed', height: String(height), blockId,
      snapshot: { tip, height: '7', service_epoch: 'epoch', generation: '3',
        chain_id: profile.signing_chain_id_hex, profile_id: indexProfile, genesis: genesisWire },
    })),
    walletPayments: true,
  };
}
