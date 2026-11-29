import { lotusV2TestnetDescriptor } from '@frank/nakamoto/lotus-v2';
import registry from '../../../docs/lotus-v2/network-profiles/v1.json' with { type: 'json' };
import { qualifiedHostedVaseProfile } from './testnet-review-profile.js';

export function qualifiedHostedPaymentChain(id, checkpoint, profiles = registry) {
  const profile = qualifiedHostedVaseProfile(profiles, id, checkpoint);
  const chain = lotusV2TestnetDescriptor(id, profile.signing_chain_id_hex);
  return Object.freeze({ chain, profile });
}
