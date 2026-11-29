import { LOTUS_V2_ADDRESS_PREFIXES, LOTUS_V2_REGTEST } from '@frank/nakamoto/lotus-v2';
import registry from '../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' };
import { qualifiedHostedVaseProfile } from './testnet-review-profile.js';

export function qualifiedHostedPaymentChain(id, checkpoint, profiles = registry) {
  const profile = qualifiedHostedVaseProfile(profiles, id, checkpoint);
  const hrp = profile.native_address_hrp;
  const { network, checksumConstant } = LOTUS_V2_ADDRESS_PREFIXES[hrp];
  const chain = Object.freeze({
    ...LOTUS_V2_REGTEST,
    protocolId: id,
    network,
    chainId: profile.signing_chain_id_hex,
    transactionVersion: profile.native_transaction_version,
    address: Object.freeze({ ...LOTUS_V2_REGTEST.address, hrp, checksumConstant }),
    sources: Object.freeze(['docs/lotus-v2/network-profiles/v1.json']),
  });
  return Object.freeze({ chain, profile });
}
