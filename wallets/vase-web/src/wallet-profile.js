import { checkpointHash, liveConnectOrigin, pinnedRegtestIdentityFailure, profileIdentityFailure, regtestCapture, resolveRegtestProfile, rpcHashToNative } from './connect-check.js';
import { resolveWalletOrigin, selectWalletAccountRealm } from './account-realm.js';
import { gatewayChainProfile, selectVaseTestnetProfile } from './testnet-review-profile.js';
import { chainBoundBackupChain, networkBackupChain } from './account-backup-network.js';
import { matchWalletChain } from './account-backup-client.js';
import {
  deploymentNetworks, networkIdentityFailure, networkLabel as labelFor, offeredNetworks, openingRetryDelayMs,
  openNetworks, pendingNetworks, recordNetworkOpened, selectNetwork, showNetworkChoice, standaloneNetworks,
  storeNetworkChoice, storedNetworkChoice,
} from './networks.js';
import { getRawExtensionApi } from '../extension/runtime-adapter.js';
import { isTauriOrigin } from './desktop-keyring.js';
import {
  CANONICAL_SIGNING_CHAIN_IDS,
  normalizeProfileEntry,
  resolveRequestedNetwork,
} from './network-routing.js';
import { isSnowstormActiveForIdentity } from './snowstorm-progress.js';
import { linkNetworkId, requestNetworkIds } from './link-network.js';
import { WalletConnectError } from '@givelotus/browser-connect/wallet';

export const NODE_PROFILE_CACHE_PREFIX = 'vase.nodeProfile.v1:';
export const NODE_PROFILE_CACHE_TTL_MS = 60_000;
export const NODE_PROFILE_FETCH_TIMEOUT_MS = 10_000;

function fetchWithTimeout(fetchImpl, url, options, timeoutMs = NODE_PROFILE_FETCH_TIMEOUT_MS) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetchImpl(url, options);
  }
  const controller = new AbortController();
  const externalSignal = options?.signal;
  const onExternalAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new Error('Network verification timed out.'));
  }, timeoutMs);
  return Promise.resolve()
    .then(() => fetchImpl(url, { ...options, signal: controller.signal }))
    .finally(() => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    });
}

export function nodeProfileCacheKey(origin, endpoint) {
  return `${NODE_PROFILE_CACHE_PREFIX}${origin}${endpoint}`;
}

export const isExtensionOrigin = /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
  globalThis.location?.protocol ?? '',
);
export const isDesktopOrigin = isTauriOrigin();
export const isStandaloneOrigin = isExtensionOrigin || isDesktopOrigin;
export const hostedPayments = import.meta.env.VITE_VASE_HOSTED_PAYMENTS === '1';
export const sharedAccountWallet = !isStandaloneOrigin && hostedPayments && import.meta.env.VITE_VASE_SHARED_ACCOUNT === '1';
export const profileId = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
export { regtestCapture };
// Network facts from the bundled registry row. The chain instance (genesis,
// block 1, Chronik index profile) is whatever this wallet's own gateway
// verified against its node, so a testnet reset needs no new build.
const profile = hostedPayments ? selectVaseTestnetProfile(profileId, true) : null;
// The networks this deployment offers, the ones this browser can use now and
// the one in use. A hosted wallet with no usable network opens nothing: every
// network read below refuses.
const offered = hostedPayments
  ? offeredNetworks(deploymentNetworks(undefined, isStandaloneOrigin ? standaloneNetworks : undefined)) : [];
export const networkChoices = openNetworks(offered);
// The CAIP-2 chain this build knows for each network before a node is asked.
const knownCaip2 = Object.freeze({
  testnet: profile?.caip2 ?? null,
  mainnet: offered.find(item => item.id === 'mainnet')?.genesis.hash
    ? `bip122:${offered.find(item => item.id === 'mainnet').genesis.hash.slice(0, 32)}` : null,
});
// A one-time link that names a network is handled by a page on that network.
// This is decided here, before the link is read into memory and stripped from
// the address. It does not change the stored choice.
const linked = offered.find(item => item.id === linkNetworkId(globalThis.location, knownCaip2)) ?? null;
// A site request is answered the same way: by a page on the first network it
// asks for that this browser can use. When it can use none of them the page
// loads as usual and refuses the request.
const requested = requestNetworkIds(globalThis.location, knownCaip2, { extension: isExtensionOrigin })
  .map(id => networkChoices.find(item => item.id === id)).find(Boolean) ?? null;
export const network = selectNetwork(networkChoices,
  requested?.id ?? (networkChoices.includes(linked) ? linked.id : storedNetworkChoice()));
// The network a link on this load is for, when the page could not load on it
// because it is not open yet. The link is left in the address, untouched, so a
// reload once that network is open finds it.
export const linkWaitsFor = linked && linked !== network ? linked : null;
// Shown whenever there is more than one network to see, usable or waiting.
export const networkChoiceVisible = showNetworkChoice(offered);
// A page serves the one network it loaded on: what it shows, what it reads
// and what it signs for cannot come apart. Another network takes a reload.
const activeNetworkState = network;
const verifiedProfiles = new Map();

// Offered networks this browser has not yet seen open.
export function waitingNetworks() {
  return pendingNetworks(offered);
}

// Asks the node of each waiting network whether it is open, now and then
// again at growing intervals, until none is waiting. `onOpen` is called with a
// network once this browser can use it, whether this page verified it or
// another tab did. The page itself stays on the network it loaded on.
export function watchNetworkOpening(onOpen, { check = walletCheckpoint, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let attempt = 0;
  let timer;
  let asking = false;
  let stopped = false;
  async function ask() {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    // An ask already under way reads what is stored when it finishes, so
    // whatever prompted this one is not missed.
    if (asking || stopped) return;
    asking = true;
    try {
      for (const target of waitingNetworks()) {
        try {
          await check({ targetNetwork: target, skipCache: true });
          recordNetworkOpened(offered, target.id);
        } catch { /* not open yet */ }
      }
      const usable = openNetworks(offered);
      const opened = usable.filter(item => !networkChoices.includes(item));
      networkChoices.splice(0, networkChoices.length, ...usable);
      if (!stopped) opened.forEach(item => onOpen(item));
    } finally {
      asking = false;
      if (!stopped && waitingNetworks().length) timer = setTimer(ask, openingRetryDelayMs(attempt++));
    }
  }
  if (offered.length > networkChoices.length) void ask();
  return {
    ask,
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimer(timer);
    },
  };
}

export function currentNetwork() {
  return activeNetworkState;
}

// The network that has just opened, when the next load of this page would
// open on it: the page offers a reload. A page that began from a one-time
// link is left alone, because a reload would throw the link away.
export function networkToReloadFor(opened, { oneTimeLink = false } = {}) {
  return !oneTimeLink && opened.id !== network?.id && storedNetworkChoice() === opened.id ? opened : null;
}

// Choosing a network stores the choice, and loads the page again when the
// page is on another one. Choosing the network the page is already on still
// stores it: that is how a person on a page that was open when mainnet opened
// stays on testnet. Throws, and reloads nothing, when the network cannot be
// chosen or the browser will not store the choice.
export function chooseNetwork(id) {
  if (!networkChoices.some(item => item.id === id)) throw new Error('That network is not available in this wallet.');
  if (storedNetworkChoice() !== id) {
    try { storeNetworkChoice(networkChoices, id); } catch {
      throw new Error('This browser did not let Vase save the network choice. Allow site data for Vase and try again.');
    }
  }
  if (id !== network?.id) location.reload();
}

// Reads the page's network from its node, trying again a few times at short
// intervals. With several gateways behind one address, the first to answer
// after a reload may not have seen the network open yet.
export async function walletCheckpointWithRetry({ check = walletCheckpoint, delaysMs = [500, 1_500, 3_000],
  sleep = ms => new Promise(done => setTimeout(done, ms)) } = {}) {
  for (const delay of [...delaysMs, null]) {
    try {
      return await check({ skipCache: true });
    } catch (failure) {
      if (delay === null) throw failure;
      await sleep(delay);
    }
  }
  throw new Error('Vase could not verify the network.');
}
// A path on the wallet's origin that reaches the node of the network in use.
// A local build has one node, at the paths the wallet has always used.
export function networkEndpoint(name, target = activeNetworkState) {
  return profile ? activeNetwork(target).endpoints[name] : { nodeProfile: '/node-profile', chronik: '/api/v1/chronik' }[name];
}
function activeNetwork(target = activeNetworkState) {
  if (!target) {
    throw new Error('No Lotus network is available in this wallet.');
  }
  if (target.rpcNetwork === 'test' && (target.rpcNetwork !== profile.rpc_network || target.addressPrefix !== profile.native_address_hrp)) {
    throw new Error('No Lotus network is available in this wallet.');
  }
  return target;
}
// The verified chain of the network in use.
let verifiedProfile = null;
const verifiedPoolOrigins = new Map();
const verifiedSnowstormStates = new Map();
// One remembered checkpoint per network, so going offline on one network
// never opens the other network's record.
function verifiedCheckpointKey(target = activeNetworkState) {
  return `vase.verified-checkpoint.${target?.rpcNetwork === 'main' ? target.backupProfile : profileId}`;
}

// The chain identity the gateway last verified in this page. Signing and
// index reads bind to it. Never fall back to a different network's verified
// profile when a specific target network is requested.
export function verifiedChainProfile(target = activeNetworkState) {
  if (target?.id) {
    const byId = verifiedProfiles.get(target.id);
    if (byId) return byId;
    if (target.id !== activeNetworkState?.id) {
      throw new Error('Vase has not verified the network.');
    }
  }
  const found = (target && verifiedProfiles.get(target.id)) || verifiedProfile;
  if (!found) throw new Error('Vase has not verified the network.');
  return found;
}

/**
 * Collect normalized routing profiles for every network offered by this Vase
 * instance (using live verified node profiles where available and falling back
 * to canonical network metadata for unverified offered networks).
 */
export function availableRoutingProfiles() {
  if (!hostedPayments) {
    const local = verifiedProfile ?? regtestCapture?.profile ?? null;
    if (local) {
      const normalized = normalizeProfileEntry(local, 'regtest');
      return normalized ? [normalized] : [];
    }
    return [];
  }
  // One network: the one this page loaded on. A request for another network
  // is never answered from here, whether or not that network is open.
  const choice = activeNetworkState;
  if (!choice) return [];
  const verified = verifiedProfiles.get(choice.id);
  const entry = verified ? { ...choice, ...verified, id: choice.id } : {
    ...choice,
    ...(CANONICAL_SIGNING_CHAIN_IDS[choice.id] && { signing_chain_id_hex: CANONICAL_SIGNING_CHAIN_IDS[choice.id] }),
    ...(knownCaip2[choice.id] && { caip2: knownCaip2[choice.id] }),
  };
  const normalized = normalizeProfileEntry(entry, choice.id);
  return normalized ? [normalized] : [];
}

/**
 * Check a site request (`caip2`, `chainId`, `network`, `address` or
 * `requestedChains`) against the network this page loaded on. Returns that
 * network when the request names it, null when the request names none, and
 * throws "Unsupported network" when it names any other.
 */
export async function resolveTargetNetworkForRequest(request) {
  const resolve = () => {
    const profiles = availableRoutingProfiles();
    const resolved = profiles.length ? resolveRequestedNetwork(request, profiles) : null;
    return resolved ? { targetNetwork: activeNetworkState, resolved } : null;
  };
  try {
    return resolve();
  } catch (failure) {
    // A reset testnet has a new CAIP-2: read it from the node once, then decide.
    if (!hostedPayments || !activeNetworkState || verifiedProfiles.has(activeNetworkState.id)) throw failure;
    await walletCheckpoint().catch(() => {});
    return resolve();
  }
}

const nameWithKind = item => (item.id === 'mainnet' ? 'Lotus mainnet' : item.name);
// A sign-in that asks for an address on networks this wallet offers, none of
// them the one this page is on, is refused before the person is asked: the
// site would otherwise be signed in with no address.
export function refuseSignInForAnotherNetwork(requestedChains) {
  const chains = Array.isArray(requestedChains) ? requestedChains : [];
  const asked = offered.filter(item => knownCaip2[item.id] && chains.includes(knownCaip2[item.id]));
  if (asked.length === 0 || asked.includes(activeNetworkState)) return;
  throw new WalletConnectError('invalid_request',
    `Unsupported network: this site asks for ${asked.map(nameWithKind).join(' or ')}, and this wallet is on ${activeNetworkState ? nameWithKind(activeNetworkState) : 'no network'}.`);
}

export function miningPoolOrigin(target = activeNetworkState) {
  const verified = target?.id ? verifiedPoolOrigins.get(target.id) : '';
  if (verified) return verified;
  const envOrigin = String(import.meta.env.VITE_VASE_MINING_POOL_URL ?? '').trim();
  if (envOrigin) return envOrigin;
  return hostedPayments ? String(target?.poolOrigin ?? '').trim() : '';
}

export function snowstormActive(target = activeNetworkState) {
  const key = typeof target === 'string' ? target : (target?.id ?? 'regtest');
  return verifiedSnowstormStates.get(key) === true;
}

// The checkpoint this browser last saw its gateway verify, for opening an
// existing wallet record while offline.
export function lastVerifiedCheckpoint() {
  if (regtestCapture) return null;
  try {
    const stored = localStorage.getItem(verifiedCheckpointKey());
    return /^[0-9a-f]{64}$/.test(stored ?? '') ? stored : null;
  } catch { return null; }
}

export const walletOrigin = isStandaloneOrigin
  ? (hostedPayments
    ? (import.meta.env.VITE_VASE_WALLET_ORIGIN || 'https://wallet.lotus.net')
    : (import.meta.env.VITE_VASE_WALLET_ORIGIN || liveConnectOrigin))
  : resolveWalletOrigin({
    hosted: hostedPayments,
    sharedAccounts: sharedAccountWallet,
    realmConfig: import.meta.env.VITE_LOTUS_ACCOUNT_REALMS,
    currentOrigin: globalThis.location?.origin,
    legacyHostedOrigin: import.meta.env.VITE_VASE_WALLET_ORIGIN,
    localOrigin: liveConnectOrigin,
  });
export const explorerOrigin = hostedPayments
  ? (import.meta.env.VITE_VASE_EXPLORER_ORIGIN || 'https://explorer.lotus.net')
  : `http://127.0.0.1:${Number(import.meta.env.VITE_VASE_EXPLORER_PORT ?? 4182)}`;
export const networkName = profile ? (network?.name ?? 'Lotus') : 'Local Lotus regtest';
export const networkLabel = profile ? (network ? labelFor(network) : 'No network available') : networkName + ' · Regtest funds only';

export async function walletCheckpoint({
  signal,
  targetNetwork = activeNetworkState,
  fetchImpl = globalThis.fetch,
  extensionApi,
  now = Date.now,
  skipCache = false,
  timeoutMs = NODE_PROFILE_FETCH_TIMEOUT_MS,
} = {}) {
  const endpoint = networkEndpoint('nodeProfile', targetNetwork);
  if (isStandaloneOrigin) {
    if (isExtensionOrigin && regtestCapture && location.protocol !== 'chrome-extension:') {
      throw new Error('Open Vase at its configured address.');
    }
    const api = isExtensionOrigin ? (extensionApi ?? getRawExtensionApi()) : null;
    const url = `${walletOrigin}${endpoint}`;
    const cacheKey = nodeProfileCacheKey(walletOrigin, endpoint);
    const fetchLive = async (fetchSignal) => {
      const response = await fetchWithTimeout(
        fetchImpl,
        url,
        {
          cache: 'no-store',
          signal: fetchSignal,
          ...(!profile && { redirect: 'error' }),
        },
        timeoutMs,
      );
      if (!response.ok) {
        const err = new Error('Vase could not verify the network.');
        err.httpStatus = response.status;
        throw err;
      }
      const identity = await response.json();
      const checkpoint = await verifiedCheckpoint(
        new Response(JSON.stringify(identity), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
        targetNetwork,
      );
      if (api?.storage?.session?.set) {
        try {
          await api.storage.session.set({
            [cacheKey]: { identity, cachedAt: now() },
          });
        } catch {
          // Best-effort session cache write.
        }
      }
      return checkpoint;
    };

    if (!skipCache && api?.storage?.session?.get) {
      try {
        const stored = await api.storage.session.get(cacheKey);
        const cached = stored?.[cacheKey];
        const ageMs = typeof cached?.cachedAt === 'number' ? now() - cached.cachedAt : NaN;
        if (
          cached?.identity &&
          typeof cached.identity === 'object' &&
          ageMs >= 0 &&
          ageMs < NODE_PROFILE_CACHE_TTL_MS
        ) {
          const checkpoint = await verifiedCheckpoint(
            new Response(JSON.stringify(cached.identity), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
            targetNetwork,
          );
          // Silently revalidate in the background to keep the session cache fresh.
          void fetchLive(undefined).catch(() => {});
          return checkpoint;
        }
      } catch {
        // Cache miss, stale/corrupted payload, or validation mismatch: fall back to live fetch.
      }
    }

    // The extension page has its own origin. Ask its wallet gateway for the
    // verified checkpoint before opening the wallet or its vault.
    return fetchLive(signal);
  }
  if (!walletOrigin || location.origin !== walletOrigin) {
    throw new Error('Open Vase at its configured address.');
  }
  return verifiedCheckpoint(
    await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        cache: 'no-store',
        signal,
        ...(regtestCapture && { redirect: 'error' }),
      },
      timeoutMs,
    ),
    targetNetwork,
  );
}

function mainnetChainProfileFromIdentity(identity) {
  const expected = identity?.expectedIdentity ?? {};
  const chainId = identity?.chain?.chainid;
  const genesisChronik = expected.genesisChronik ?? identity?.explorer?.binding?.genesis ?? identity?.chain?.genesis;
  const genesisRpc = expected.genesisRpc ?? identity?.rpcGenesis ?? identity?.chain?.genesis;
  const indexProfile = expected.indexProfile ?? identity?.explorer?.binding?.profile_id;
  if (![chainId, genesisChronik, genesisRpc, indexProfile].every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))) {
    throw new Error('Incomplete mainnet identity from node.');
  }
  const reversedRpc = genesisRpc.match(/../g)?.reverse().join('') ?? '';
  let byteOrder = expected.rpcGenesisByteOrder;
  if (byteOrder === undefined) {
    if (genesisChronik === genesisRpc) byteOrder = 'native';
    else if (genesisChronik === reversedRpc) byteOrder = 'reverse-native';
  }
  if (!['native', 'reverse-native'].includes(byteOrder)
      || rpcHashToNative(genesisRpc, { rpc_genesis_byte_order: byteOrder }) !== genesisChronik) {
    throw new Error('Inconsistent mainnet genesis byte order from node.');
  }
  return Object.freeze({
    rpc_network: 'main',
    native_address_hrp: 'xpi',
    native_transaction_version: 7,
    rpc_genesis_byte_order: byteOrder,
    signing_chain_id_hex: chainId,
    genesis_chronik_hex: genesisChronik,
    genesis_rpc_hex: genesisRpc,
    chronik_index_profile_id: indexProfile,
    caip2: `bip122:${genesisRpc.slice(0, 32)}`,
  });
}

function localRegtestProfileFromIdentity(identity) {
  const chain = identity?.chain;
  const explorer = identity?.explorer;
  const binding = explorer?.binding;
  const rpcGenesis = identity?.rpcGenesis;
  const chronikGenesis = binding?.genesis;
  if (
    !chain ||
    !explorer ||
    !binding ||
    chain.network !== 'regtest' ||
    identity?.addressHrp !== 'rxpi' ||
    identity?.networkActive !== false ||
    ![rpcGenesis, chronikGenesis, chain.chainid, binding.profile_id].every(
      v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v),
    )
  ) {
    return null;
  }
  const reversedGenesis = rpcGenesis.match(/../g)?.reverse().join('') ?? '';
  let byteOrder = null;
  if (chronikGenesis === rpcGenesis) byteOrder = 'native';
  else if (chronikGenesis === reversedGenesis) byteOrder = 'reverse-native';
  if (!byteOrder) return null;
  const candidate = Object.freeze({
    ...(chain.kind === 'lotus' ? { rpc_chain_kind: 'lotus' } : {}),
    rpc_network: 'regtest',
    native_address_hrp: 'rxpi',
    native_transaction_version: 7,
    rpc_genesis_byte_order: byteOrder,
    signing_chain_id_hex: chain.chainid,
    genesis_rpc_hex: rpcGenesis,
    genesis_chronik_hex: chronikGenesis,
    chronik_index_profile_id: binding.profile_id,
    caip2: `bip122:${rpcGenesis.slice(0, 32)}`,
  });
  return profileIdentityFailure(identity, candidate, false) ? null : candidate;
}

async function verifiedCheckpoint(response, targetNetwork = activeNetworkState) {
  if (!response.ok) {
    const err = new Error('Vase could not verify the network.');
    err.httpStatus = response.status;
    throw err;
  }
  const identity = await response.json();
  const mismatch = new Error('The node does not match this wallet’s network and checkpoint.');
  if (!profile) {
    if (regtestCapture) {
      const failure = pinnedRegtestIdentityFailure(identity, regtestCapture);
      if (failure) throw mismatch;
      verifiedSnowstormStates.set('regtest', isSnowstormActiveForIdentity(identity));
      return identity.checkpoint;
    }
    const matched = resolveRegtestProfile(identity) ?? localRegtestProfileFromIdentity(identity);
    if (!matched) throw mismatch;
    verifiedProfile = matched;
    verifiedSnowstormStates.set('regtest', isSnowstormActiveForIdentity(identity));
    return identity.checkpoint;
  }
  const active = activeNetwork(targetNetwork);
  let chainProfile;
  if (active.rpcNetwork === 'main') {
    try { chainProfile = mainnetChainProfileFromIdentity(identity); } catch { throw mismatch; }
    // The genesis and the signing chain are fixed by the registry this build
    // carries, and the genesis is also the checkpoint this wallet is pinned
    // to. The index profile is the one the gateway read from its node.
    if (identity.walletPayments !== true || networkIdentityFailure(active, identity)
        || chainProfile.signing_chain_id_hex !== CANONICAL_SIGNING_CHAIN_IDS.mainnet
        || profileIdentityFailure(identity, chainProfile, true)) throw mismatch;
  } else {
    try { chainProfile = gatewayChainProfile(profile, identity); } catch { throw mismatch; }
    if (identity.walletPayments !== true || identity.profileId !== profileId
        || networkIdentityFailure(active, identity)
        || profileIdentityFailure(identity, chainProfile, true)) throw mismatch;
  }
  verifiedProfiles.set(active.id, chainProfile);
  verifiedSnowstormStates.set(active.id, isSnowstormActiveForIdentity(identity));
  if (active.id === activeNetworkState?.id) {
    verifiedProfile = chainProfile;
  }
  const reportedPoolOrigin = typeof identity.miningPoolUrl === 'string' ? identity.miningPoolUrl.trim() : '';
  if (reportedPoolOrigin) {
    verifiedPoolOrigins.set(active.id, reportedPoolOrigin);
  } else {
    verifiedPoolOrigins.delete(active.id);
  }
  if (active.id === activeNetworkState?.id) {
    try { localStorage.setItem(verifiedCheckpointKey(active), identity.checkpoint.hash); } catch { /* storage is optional here */ }
  }
  return identity.checkpoint;
}

// Account wallet operations require the same verified network as hosted
// payments. The backup stays bound to that network's signing domain, even
// when its genesis or checkpoint changes.
//
// A wallet that this browser connected to an account before backups became
// per network carries the identity of the chain it was made on. While that
// chain is still the one being served it keeps opening under that identity.
export function qualifiedAccountWalletChain(checkpoint, record = null) {
  if (!sharedAccountWallet || !verifiedProfile || !activeNetworkState?.features.accountBackups || checkpoint !== checkpointHash(verifiedProfile)
      || !walletOrigin || location.origin !== walletOrigin
      || !selectWalletAccountRealm(import.meta.env.VITE_LOTUS_ACCOUNT_REALMS, location.origin)) {
    throw new Error('This wallet network is not qualified for shared account backups.');
  }
  const chainBound = chainBoundBackupChain(profileId, verifiedProfile);
  return record && matchWalletChain(record.scope, chainBound) ? chainBound : networkBackupChain(verifiedProfile);
}

export function extensionAccountWalletChain(checkpoint, record = null) {
  if (!isExtensionOrigin || !hostedPayments || import.meta.env.VITE_VASE_SHARED_ACCOUNT !== '1'
      || !verifiedProfile || !activeNetworkState?.features.accountBackups || checkpoint !== checkpointHash(verifiedProfile)
      || !walletOrigin) {
    throw new Error('This wallet network is not qualified for extension account backups.');
  }
  const chainBound = chainBoundBackupChain(profileId, verifiedProfile);
  return record && matchWalletChain(record.scope, chainBound) ? chainBound : networkBackupChain(verifiedProfile);
}
