import { lotusV2TestnetDescriptor } from '@givelotus/nakamoto/lotus-v2';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { qualifiedHostedVaseProfile } from './testnet-review-profile.js';

export function qualifiedHostedPaymentChain(id, checkpoint, profiles = registry) {
  const profile = qualifiedHostedVaseProfile(profiles, id, checkpoint);
  const sdkProtocolId = id.startsWith('lotus-v2-') ? id : id.replace(/^lotus-/, 'lotus-v2-');
  const chain = lotusV2TestnetDescriptor(sdkProtocolId, profile.signing_chain_id_hex);
  return Object.freeze({ chain, profile });
}
