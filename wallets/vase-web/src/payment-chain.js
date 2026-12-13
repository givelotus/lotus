import { LOTUS_REGTEST, lotusTestnetDescriptor } from '@givelotus/nakamoto/lotus';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { hostedVaseNetworkProfile, qualifiedHostedVaseProfile } from './testnet-review-profile.js';

export function capturedRegtestPaymentChain(capture) {
  return Object.freeze({
    ...LOTUS_REGTEST,
    chainId: capture.profile.signing_chain_id_hex,
    genesisHash: capture.profile.genesis_chronik_hex,
    caip2: capture.profile.caip2,
    hash: Object.freeze({ kind: 'blake3-tagged', tagPrefix: 'Lotus/' }),
  });
}

// The signing chain for a hosted wallet. The registry row fixes the signing
// chain id; the chain instance is bound when the wallet opens.
export function hostedPaymentChain(id, profiles = registry) {
  const profile = hostedVaseNetworkProfile(profiles, id);
  return paymentChainFromProfile(id, profile);
}

export function qualifiedHostedPaymentChain(id, checkpoint, profiles = registry) {
  const profile = qualifiedHostedVaseProfile(profiles, id, checkpoint);
  const chain = paymentChainFromProfile(id, profile);
  return Object.freeze({ chain, profile });
}

function paymentChainFromProfile(id, profile) {
  return Object.freeze({
    ...lotusTestnetDescriptor(id, profile.signing_chain_id_hex, profile.genesis_chronik_hex),
    caip2: profile.caip2,
  });
}
