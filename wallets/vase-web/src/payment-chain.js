import { LOTUS_REGTEST, LOTUS_RESET_COMMITMENTS, lotusTestnetDescriptor } from '@givelotus/nakamoto/lotus';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { regtestProfile } from './connect-check.js';
import { lotusMainnetDescriptor } from './lotus-wallet/mainnet-chain.js';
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
  const descriptor = profile.rpc_network === 'main' ? lotusMainnetDescriptor : lotusTestnetDescriptor;
  return Object.freeze({
    ...descriptor(id, profile.signing_chain_id_hex, profile.genesis_chronik_hex),
    caip2: profile.caip2,
  });
}

// The signing chain of mainnet. All of it is fixed by the registry row.
export function mainnetPaymentChain(profiles = registry) {
  const id = profiles.signing_profiles?.mainnet;
  const profile = Object.hasOwn(profiles.profiles ?? {}, id) ? profiles.profiles[id] : undefined;
  const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (profile?.rpc_network !== 'main' || profile.native_address_hrp !== 'xpi'
      || !hash(profile.genesis_chronik_hex) || !hash(profile.signing_chain_id_hex) || typeof profile.caip2 !== 'string') {
    throw new Error('Lotus mainnet is not in the network registry.');
  }
  return paymentChainFromProfile(id, profile);
}
