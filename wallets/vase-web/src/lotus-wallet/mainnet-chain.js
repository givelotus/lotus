// The chain descriptor of Lotus mainnet for a given signing chain and
// genesis. Mainnet differs from a testnet descriptor in its name and in its
// addresses: prefix `xpi` with that prefix's checksum constant. Every mainnet
// descriptor in the wallet is made here, so none can keep testnet addresses.
import { LOTUS_ADDRESS_PREFIXES, lotusTestnetDescriptor } from '@givelotus/nakamoto/lotus';

export function lotusMainnetDescriptor(id, chainId, genesisHash) {
  const base = lotusTestnetDescriptor(id, chainId, genesisHash);
  return Object.freeze({
    ...base,
    network: 'mainnet',
    address: Object.freeze({ ...base.address, hrp: 'xpi', checksumConstant: LOTUS_ADDRESS_PREFIXES.xpi.checksumConstant }),
    sources: Object.freeze([base.sources[0], 'Host-selected Lotus mainnet profile']),
  });
}
