import { LOTUS_REGTEST, LOTUS_RESET_COMMITMENTS, lotusTestnetDescriptor } from '@givelotus/nakamoto/lotus';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { regtestProfile } from './connect-check.js';
import { hostedVaseNetworkProfile, qualifiedHostedVaseProfile } from './testnet-review-profile.js';

// The default Vase loopback gateway and practice fixtures are each pinned to
// the admitted regtest profile. A captured current chain is selected separately.
export const admittedRegtestPaymentChain = Object.freeze({
  ...LOTUS_REGTEST,
  chainId: regtestProfile.signing_chain_id_hex,
  genesisHash: regtestProfile.genesis_chronik_hex,
  caip2: regtestProfile.caip2,
});

export function capturedRegtestPaymentChain(capture) {
  return Object.freeze({
    ...LOTUS_REGTEST,
    chainId: capture.profile.signing_chain_id_hex,
    genesisHash: capture.profile.genesis_chronik_hex,
    caip2: capture.profile.caip2,
    hash: LOTUS_RESET_COMMITMENTS,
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
  const base = lotusTestnetDescriptor(id, profile.signing_chain_id_hex, profile.genesis_chronik_hex);
  const isMainnet = profile.rpc_network === 'main';
  return Object.freeze({
    ...base,
    ...(isMainnet && { network: 'mainnet', addressHrp: 'xpi' }),
    caip2: profile.caip2,
  });
}

export function paymentChainForVerifiedProfile(id, profile) {
  return paymentChainFromProfile(id, profile);
}
