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
// Mainnet also has to be open before it can be used: this wallet's gateway
// must answer for a node on that genesis. Until then it is offered but not
// selectable. The first time this browser sees it open, it becomes the
// network in use, once. Wallets on mainnet are pinned to the genesis block.
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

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
    // The node must report exactly this genesis.
    genesis: Object.freeze({ from: 'constant',
      hash: registry.profiles?.[registry.signing_profiles?.mainnet]?.genesis_rpc_hex ?? null }),
    backupProfile: 'lotus-mainnet',
    features: Object.freeze({ payments: true, accountBackups: true, mining: false, testFunds: false }),
  }),
});

// What a deployment offers when it says nothing: the behaviour before
// networks could be configured.
export const defaultNetworks = 'testnet';
export const networksMetaName = 'vase-networks';
export const networkChoiceKey = 'vase.network';
export const networksOpenedKey = 'vase.network.opened';
// What a wallet that carries its own page (the extension and the desktop app)
// offers. A network that is not open yet is harmless to offer.
export const standaloneNetworks = 'testnet,mainnet';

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

// A network with a fixed genesis starts once. It can be used only after this
// browser has verified its node.
export function opensAtLaunch(network) {
  return network?.genesis?.from === 'constant';
}

function storedOpened(storage) {
  try { return (storage?.getItem(networksOpenedKey) ?? '').split(',').filter(Boolean); } catch { return []; }
}

// The offered networks this browser can use now, the launched one first: once
// mainnet is open it is the default.
export function openNetworks(offered, storage = globalThis.localStorage) {
  const opened = storedOpened(storage);
  return [
    ...offered.filter(network => opensAtLaunch(network) && opened.includes(network.id)),
    ...offered.filter(network => !opensAtLaunch(network)),
  ];
}

// The offered networks that are waiting for their node to be verified.
export function pendingNetworks(offered, storage = globalThis.localStorage) {
  const open = openNetworks(offered, storage);
  return offered.filter(network => !open.includes(network));
}

// Called when a waiting network's node has been verified. The first time, the
// network becomes the one in use, replacing an earlier choice; this is the
// only time the wallet changes the network on its own. Returns whether it did.
export function recordNetworkOpened(offered, id, storage = globalThis.localStorage) {
  if (!pendingNetworks(offered, storage).some(network => network.id === id)) return false;
  // The choice is written first: another tab that hears of the opening then
  // already finds the choice that goes with it.
  const opened = [...storedOpened(storage), id].join(',');
  storage.setItem(networkChoiceKey, id);
  storage.setItem(networksOpenedKey, opened);
  return true;
}

// How long to wait before asking a waiting network's node again: half a
// minute at first, then longer, up to five minutes.
export function openingRetryDelayMs(attempt) {
  return Math.min(30_000 * 1.5 ** Math.max(0, attempt), 300_000);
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
