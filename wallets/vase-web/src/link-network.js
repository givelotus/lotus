// The network a one-time link names, read from the address the wallet was
// opened at before anything strips it. A link names a network by a Lotus
// address, a signing chain, a CAIP-2 chain or, for a gift link, by name.
// Null when it names none, or names two that disagree: the wallet then
// handles the link on the network it would have loaded on anyway.
import { CANONICAL_SIGNING_CHAIN_IDS, inferNetworkFromAddress } from './network-routing.js';

const names = ['mainnet', 'testnet', 'regtest'];

// `caip2` maps a network name to the CAIP-2 chain this build knows for it.
export function linkNetworkId(locationLike, caip2 = {}) {
  const path = String(locationLike?.pathname ?? '');
  const search = new URLSearchParams(String(locationLike?.search ?? ''));
  const named = new Set();
  const chain = (value) => {
    const text = String(value ?? '').trim().toLowerCase();
    if (!text) return;
    const found = names.find(name => CANONICAL_SIGNING_CHAIN_IDS[name] === text || caip2[name] === text);
    if (found) named.add(found);
  };
  if (path === '/send') {
    for (const key of ['to', 'address']) {
      const network = inferNetworkFromAddress(search.get(key));
      if (network) named.add(network);
    }
    chain(search.get('chainId'));
  } else if (path === '/auth') {
    chain(search.get('chainId'));
    // The site lists the chains it accepts in order of preference.
    const first = String(search.get('requestedChains') ?? '').split(',')
      .map(item => item.trim().toLowerCase()).find(item => names.some(name => caip2[name] === item));
    if (first && named.size === 0) chain(first);
  } else if (/^\/(?:c|claim)\/?$/.test(path)) {
    const network = new URLSearchParams(String(locationLike?.hash ?? '').replace(/^#/, '')).get('n');
    if (names.includes(network)) named.add(network);
  }
  return named.size === 1 ? [...named][0] : null;
}

// A site request (the `/connect` popup, or an extension request page) names
// the chains it is for in the address too: `#chains=` followed by CAIP-2
// chains or signing chains, comma separated, in the site's order of
// preference. This returns the networks they name, in that order; the page
// loads on the first one this browser can use. Nothing is stored.
export function requestNetworkIds(locationLike, caip2 = {}, { extension = false } = {}) {
  const requestPage = /^\/connect(?:\.html)?\/?$/.test(String(locationLike?.pathname ?? ''))
    || (extension && new URLSearchParams(String(locationLike?.search ?? '')).has('extMode'));
  if (!requestPage) return [];
  const chains = new URLSearchParams(String(locationLike?.hash ?? '').replace(/^#/, '')).get('chains') ?? '';
  const found = chains.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
    .map(item => names.find(name => CANONICAL_SIGNING_CHAIN_IDS[name] === item || caip2[name] === item));
  return [...new Set(found.filter(Boolean))];
}

// The same, written by the extension for the page that will answer `request`:
// the chains a sign-in asks for, or the one chain any other request names.
export function requestChainsHash(request) {
  const asked = Array.isArray(request?.requestedChains) ? request.requestedChains : [];
  const one = request?.caip2 ?? request?.sessionAllowance?.caip2 ?? request?.intent?.chainId
    ?? CANONICAL_SIGNING_CHAIN_IDS[String(request?.params?.network ?? '').toLowerCase()]
    ?? CANONICAL_SIGNING_CHAIN_IDS[inferNetworkFromAddress(request?.params?.address ?? request?.intent?.recipient)];
  const chains = (asked.length ? asked : [one]).filter(item => typeof item === 'string' && item);
  return chains.length ? `#chains=${chains.map(encodeURIComponent).join(',')}` : '';
}
