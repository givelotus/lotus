// The networks this wallet knows, and which of them a deployment offers.
//
// Each network has its own node endpoints, address prefix, account backup
// profile and features. A deployment turns networks on by name; the wallet
// offers only those, and only when the network can actually be verified.
// Nothing about a network that is off is reachable: it is never selected, so
// its endpoints are never requested and its state is never opened.
//
// A testnet is reset from time to time, so the wallet accepts the genesis its
// node reports. Mainnet's genesis is fixed: it is read from the network
// registry, the one place it is written, and the node must match it. Until
// the registry records it, mainnet cannot be offered.
//
// Mainnet is the default. A network is chosen only by the person; the one a
// browser starts on never depends on whether its node answers.
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

const hash = /^[0-9a-f]{64}$/;
const isHash = value => typeof value === 'string' && hash.test(value) && value !== '0'.repeat(64);

// In the order they are listed. The first one offered is the default.
export const knownNetworks = Object.freeze({
  mainnet: Object.freeze({
    id: 'mainnet',
    name: 'Lotus',
    notice: '',
    rpcNetwork: 'main',
    addressPrefix: 'xpi',
    endpoints: Object.freeze({ nodeProfile: '/mainnet/node-profile', chronik: '/mainnet/api/v1/chronik' }),
    poolOrigin: 'https://mainnet.lotus.net',
    // The node must report exactly this genesis.
    genesis: Object.freeze({ from: 'constant',
      hash: registry.profiles?.[registry.signing_profiles?.mainnet]?.genesis_rpc_hex ?? null }),
    backupProfile: 'lotus-mainnet',
    features: Object.freeze({ payments: true, accountBackups: true, mining: true, testFunds: false }),
  }),
  testnet: Object.freeze({
    id: 'testnet',
    name: 'Lotus testnet',
    notice: 'Test funds only',
    rpcNetwork: 'test',
    addressPrefix: 'txpi',
    // Paths on the wallet's own origin that reach this network's node.
    endpoints: Object.freeze({ nodeProfile: '/node-profile', chronik: '/api/v1/chronik' }),
    // Canonical public node origin for direct browser mining pool requests.
    poolOrigin: 'https://testnet.lotus.net',
    // Accept the genesis the node reports.
    genesis: Object.freeze({ from: 'node' }),
    backupProfile: 'lotus-testnet',
    features: Object.freeze({ payments: true, accountBackups: true, mining: true, testFunds: true }),
  }),
});

// What a deployment offers when it says nothing: the behaviour before
// networks could be configured.
export const defaultNetworks = 'testnet';
export const networksMetaName = 'vase-networks';
export const networkChoiceKey = 'vase.network';
// Written by releases from before mainnet was the default, when they made
// mainnet the stored choice by themselves.
export const automaticChoiceKey = 'vase.network.opened';
// What a wallet that carries its own page (the extension and the desktop app)
// offers.
export const standaloneNetworks = 'mainnet,testnet';

// A network can be offered only if its chain can be verified.
export function networkAvailable(network) {
  return network?.genesis?.from === 'node' || (network?.genesis?.from === 'constant' && isHash(network.genesis.hash));
}

// The deployment setting is a comma-separated list of network names, such as
// "testnet". Names this build does not know are not offered, and the order of
// the names does not matter.
export function enabledNetworks(setting = defaultNetworks, known = knownNetworks) {
  const names = String(setting ?? '').split(',').map(name => name.trim()).filter(Boolean);
  const wanted = names.length ? names : defaultNetworks.split(',');
  return Object.values(known).filter(network => wanted.includes(network.id));
}

// The networks the wallet shows: turned on by the deployment and verifiable.
export function offeredNetworks(setting, known = knownNetworks) {
  return enabledNetworks(setting, known).filter(networkAvailable);
}

// Keeps a person with a testnet wallet on testnet. Until mainnet was the
// default, a wallet was made on testnet with no choice stored, and the first
// sight of mainnet then stored mainnet as the choice without asking. A wallet
// in a browser that has never worked on mainnet is therefore a testnet
// wallet, and testnet becomes its stored choice. Returns the stored choice.
export function settleNetworkChoice(offered, { hasWallet, usedMainnet }, storage = globalThis.localStorage) {
  let choice = storedNetworkChoice(storage);
  if (!['mainnet', 'testnet'].every(id => offered.some(network => network.id === id))) return choice;
  try {
    const automatic = choice === 'mainnet' && storage.getItem(automaticChoiceKey) !== null;
    if ((choice === null || automatic) && hasWallet && !usedMainnet) {
      choice = 'testnet';
      storage.setItem(networkChoiceKey, choice);
    }
    storage.removeItem(automaticChoiceKey);
  } catch { /* the page still loads on the network decided here */ }
  return choice;
}

// The network in use: the person's earlier choice if it is still offered,
// otherwise the first one offered. Null when nothing is offered.
export function selectNetwork(offered, choice) {
  return offered.find(network => network.id === choice) ?? offered[0] ?? null;
}

// With one network there is nothing to choose, so no selector is shown and
// the network's name stays a fixed label.
export function showNetworkChoice(offered) {
  return offered.length > 1;
}

export function networkLabel(network) {
  return network.notice ? network.name + ' · ' + network.notice : network.name;
}

// Why a node's report does not belong to this network, or null. The caller
// still checks the full chain identity; this decides only what the network
// itself fixes: its name, address prefix and, for mainnet, its genesis.
export function networkIdentityFailure(network, identity) {
  if (!networkAvailable(network)) return 'This network is not available.';
  if (identity?.chain?.network !== network.rpcNetwork || identity.addressHrp !== network.addressPrefix) {
    return 'The node is on a different network.';
  }
  if (!isHash(identity.rpcGenesis)) return 'The node did not report its chain.';
  if (network.genesis.from === 'constant' && identity.rpcGenesis !== network.genesis.hash) {
    return 'The node is not on the Lotus main network.';
  }
  return null;
}

export function networkForRpcName(rpcNetwork, known = knownNetworks) {
  return Object.values(known).find(network => network.rpcNetwork === rpcNetwork) ?? null;
}

// The deployment publishes its setting in the page it serves.
export function networksMeta(setting = defaultNetworks) {
  if (!/^[a-z]+(?:,[a-z]+)*$/.test(setting)) throw new Error('Set VASE_NETWORKS to network names separated by commas, such as "testnet".');
  return `<meta name="${networksMetaName}" content="${setting}">`;
}

export function withNetworksMeta(html, setting) {
  const text = String(html);
  if (text.includes(`name="${networksMetaName}"`) || !text.includes('</head>')) return text;
  return text.replace('</head>', networksMeta(setting) + '</head>');
}

// Read in the browser. A page without the setting offers the default.
export function deploymentNetworks(root = globalThis.document, unset = defaultNetworks) {
  try {
    return root?.querySelector?.(`meta[name="${networksMetaName}"]`)?.getAttribute('content') || unset;
  } catch { return unset; }
}

export function storedNetworkChoice(storage = globalThis.localStorage) {
  try { return storage?.getItem(networkChoiceKey) ?? null; } catch { return null; }
}

// Only a network that is offered can be chosen.
export function storeNetworkChoice(offered, id, storage = globalThis.localStorage) {
  if (!offered.some(network => network.id === id)) throw new Error('That network is not available in this wallet.');
  storage.setItem(networkChoiceKey, id);
}
