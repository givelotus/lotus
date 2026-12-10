import { lotusTestnetDescriptor } from '@givelotus/nakamoto/lotus';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { qualifiedHostedVaseProfile } from './testnet-review-profile.js';

export function qualifiedHostedPaymentChain(id, checkpoint, profiles = registry) {
  const profile = qualifiedHostedVaseProfile(profiles, id, checkpoint);
  const chain = lotusTestnetDescriptor(id, profile.signing_chain_id_hex);
  return Object.freeze({ chain, profile });
}
