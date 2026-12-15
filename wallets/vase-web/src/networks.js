// The networks this wallet knows, and which of them a deployment offers.
//
// Each network has its own node endpoints, address prefix, account backup
// profile and features. A deployment turns networks on by name; the wallet
// offers only those, and only when the network can actually be verified.
// Nothing about a network that is off is reachable: it is never selected, so
// its endpoints are never requested and its state is never opened.
//
// Chain identity is not written here. It comes from the network's own node:
// a testnet is reset from time to time, so the wallet accepts the genesis the
// node reports. Mainnet's genesis is a constant that the node must match.
// Mainnet has not launched, so there is no constant yet and it cannot be
// offered, whatever a deployment asks for.
const hash = /^[0-9a-f]{64}$/;
const isHash = value => typeof value === 'string' && hash.test(value) && value !== '0'.repeat(64);

export const knownNetworks = Object.freeze({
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
  mainnet: Object.freeze({
    id: 'mainnet',
    name: 'Lotus',
    notice: '',
    rpcNetwork: 'main',
    addressPrefix: 'xpi',
    endpoints: Object.freeze({ nodeProfile: '/mainnet/node-profile', chronik: '/mainnet/api/v1/chronik' }),
    poolOrigin: 'https://mainnet.lotus.net',
    // The node must report exactly this genesis. None exists until launch.
    genesis: Object.freeze({ from: 'constant', hash: null }),
    backupProfile: 'lotus-mainnet',
    features: Object.freeze({ payments: true, accountBackups: true, mining: false, testFunds: false }),
  }),
});

// What a deployment offers when it says nothing: the behaviour before
// networks could be configured.
export const defaultNetworks = 'testnet';
export const networksMetaName = 'vase-networks';
export const networkChoiceKey = 'vase.network';

// A network can be offered only if its chain can be verified.
export function networkAvailable(network) {
  return network?.genesis?.from === 'node' || (network?.genesis?.from === 'constant' && isHash(network.genesis.hash));
}

// The deployment setting is a comma-separated list of network names, such as
// "testnet". Names this build does not know are not offered.
export function enabledNetworks(setting = defaultNetworks, known = knownNetworks) {
  const names = String(setting ?? '').split(',').map(name => name.trim()).filter(Boolean);
  const seen = new Set();
  return (names.length ? names : defaultNetworks.split(','))
    .filter(name => Object.hasOwn(known, name) && !seen.has(name) && seen.add(name))
    .map(name => known[name]);
}

// The networks the wallet shows: turned on by the deployment and verifiable.
export function offeredNetworks(setting, known = knownNetworks) {
  return enabledNetworks(setting, known).filter(networkAvailable);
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
export function deploymentNetworks(root = globalThis.document) {
  try {
    return root?.querySelector?.(`meta[name="${networksMetaName}"]`)?.getAttribute('content') || defaultNetworks;
  } catch { return defaultNetworks; }
}

export function storedNetworkChoice(storage = globalThis.localStorage) {
  try { return storage?.getItem(networkChoiceKey) ?? null; } catch { return null; }
}

// Only a network that is offered can be chosen.
export function storeNetworkChoice(offered, id, storage = globalThis.localStorage) {
  if (!offered.some(network => network.id === id)) throw new Error('That network is not available in this wallet.');
  storage.setItem(networkChoiceKey, id);
}
