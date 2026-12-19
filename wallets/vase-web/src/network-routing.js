import { WalletConnectError } from '@givelotus/browser-connect/wallet';
import canonicalRegistry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

const CHAIN_ID_HEX_RE = /^[0-9a-f]{64}$/i;
const VALID_NETWORK_IDS = Object.freeze(['mainnet', 'testnet', 'regtest']);

/**
 * Prominent approval UI network badge metadata for every Lotus network tier.
 * Mainnet uses emerald/gold ("Real Funds"), testnet uses amber ("Play Money"),
 * and regtest uses local-dev styling so a user can never confuse test coins
 * with real XPI in the approval window.
 */
export const NETWORK_BADGES = Object.freeze({
  mainnet: Object.freeze({
    id: 'mainnet',
    label: 'MAINNET · XPI (Real Funds)',
    shortLabel: 'MAINNET · XPI',
    ticker: 'XPI',
    addressPrefix: 'xpi',
    tone: 'mainnet',
    isRealFunds: true,
  }),
  testnet: Object.freeze({
    id: 'testnet',
    label: 'TESTNET · tXPI (Play Money)',
    shortLabel: 'TESTNET · tXPI',
    ticker: 'tXPI',
    addressPrefix: 'txpi',
    tone: 'testnet',
    isRealFunds: false,
  }),
  regtest: Object.freeze({
    id: 'regtest',
    label: 'REGTEST · rXPI (Local Dev)',
    shortLabel: 'REGTEST · rXPI',
    ticker: 'rXPI',
    addressPrefix: 'rxpi',
    tone: 'regtest',
    isRealFunds: false,
  }),
});

export const CANONICAL_SIGNING_CHAIN_IDS = Object.freeze({
  mainnet: canonicalRegistry.profiles?.[canonicalRegistry.signing_profiles?.mainnet]?.signing_chain_id_hex ?? null,
  testnet: canonicalRegistry.profiles?.[canonicalRegistry.signing_profiles?.testnet]?.signing_chain_id_hex ?? null,
  regtest: canonicalRegistry.profiles?.[canonicalRegistry.signing_profiles?.regtest]?.signing_chain_id_hex ?? null,
});

export function inferNetworkFromRpcName(rpcNetwork) {
  const value = String(rpcNetwork ?? '').trim().toLowerCase();
  if (value === 'main' || value === 'mainnet') return 'mainnet';
  if (value === 'test' || value === 'testnet') return 'testnet';
  if (value === 'regtest') return 'regtest';
  return null;
}

export function inferNetworkFromAddress(address) {
  if (typeof address !== 'string') return null;
  const trimmed = address.trim().toLowerCase();
  if (trimmed.startsWith('xpi1')) return 'mainnet';
  if (trimmed.startsWith('txpi1')) return 'testnet';
  if (trimmed.startsWith('rxpi1')) return 'regtest';
  return null;
}

export function inferNetworkFromWallet(wallet) {
  if (!wallet || typeof wallet !== 'object') return null;
  const byRpc = inferNetworkFromRpcName(wallet.rpcNetwork ?? wallet.network ?? wallet.chain?.network);
  if (byRpc) return byRpc;
  const id = String(wallet.chainIdentifier ?? wallet.protocolId ?? '').toLowerCase();
  if (id.includes('mainnet')) return 'mainnet';
  if (id.includes('testnet')) return 'testnet';
  if (id.includes('regtest')) return 'regtest';
  const addr = wallet.localReceiveAddress?.()?.raw ?? wallet.address ?? '';
  return inferNetworkFromAddress(addr);
}

/**
 * Normalize a heterogeneous profile descriptor (registry row, verified node
 * profile, paymentChain, or knownNetwork entry) into a uniform routing record.
 */
export function normalizeProfileEntry(entry, keyHint = null) {
  if (!entry || typeof entry !== 'object') return null;
  const networkId =
    inferNetworkFromRpcName(entry.networkId) ??
    inferNetworkFromRpcName(entry.id) ??
    inferNetworkFromRpcName(entry.rpc_network ?? entry.rpcNetwork ?? entry.network) ??
    inferNetworkFromRpcName(keyHint);
  if (!networkId) return null;

  const rawCaip2 =
    typeof entry.caip2 === 'string' && entry.caip2.trim()
      ? entry.caip2.trim()
      : typeof entry.genesis_rpc_hex === 'string' && /^[0-9a-f]{64}$/i.test(entry.genesis_rpc_hex)
        ? `bip122:${entry.genesis_rpc_hex.toLowerCase().slice(0, 32)}`
        : typeof entry.genesis?.hash === 'string' && /^[0-9a-f]{64}$/i.test(entry.genesis.hash)
          ? `bip122:${entry.genesis.hash.toLowerCase().slice(0, 32)}`
          : null;

  const rawChainId = entry.signing_chain_id_hex ?? entry.chainId ?? CANONICAL_SIGNING_CHAIN_IDS[networkId] ?? null;
  const chainId =
    typeof rawChainId === 'string' && CHAIN_ID_HEX_RE.test(rawChainId)
      ? rawChainId.toLowerCase()
      : null;

  const addressPrefix =
    entry.native_address_hrp ??
    entry.addressPrefix ??
    entry.addressHrp ??
    NETWORK_BADGES[networkId]?.addressPrefix ??
    null;

  return Object.freeze({
    networkId,
    caip2: rawCaip2,
    chainId,
    addressPrefix,
    badge: NETWORK_BADGES[networkId],
    profile: entry,
  });
}

function normalizeProfilesList(availableProfiles) {
  if (!availableProfiles) return [];
  const entries = [];
  if (availableProfiles instanceof Map) {
    for (const [k, v] of availableProfiles.entries()) {
      const normalized = normalizeProfileEntry(v, k);
      if (normalized) entries.push(normalized);
    }
  } else if (Array.isArray(availableProfiles)) {
    for (const item of availableProfiles) {
      const normalized = normalizeProfileEntry(item);
      if (normalized) entries.push(normalized);
    }
  } else if (typeof availableProfiles === 'object') {
    for (const [k, v] of Object.entries(availableProfiles)) {
      const normalized = normalizeProfileEntry(v, k);
      if (normalized) entries.push(normalized);
    }
  }
  return entries;
}

/**
 * Return the prominent UI badge descriptor for a network name, profile object,
 * or CAIP-2 string.
 */
export function getNetworkBadge(networkOrCaip2, availableProfiles = null) {
  if (!networkOrCaip2) return null;
  if (typeof networkOrCaip2 === 'object') {
    const id =
      inferNetworkFromRpcName(networkOrCaip2.networkId ?? networkOrCaip2.id ?? networkOrCaip2.network ?? networkOrCaip2.rpcNetwork ?? networkOrCaip2.rpc_network);
    if (id) return NETWORK_BADGES[id];
    if (typeof networkOrCaip2.caip2 === 'string') {
      return getNetworkBadge(networkOrCaip2.caip2, availableProfiles);
    }
    return null;
  }
  const direct = inferNetworkFromRpcName(networkOrCaip2);
  if (direct) return NETWORK_BADGES[direct];
  const fromAddr = inferNetworkFromAddress(networkOrCaip2);
  if (fromAddr) return NETWORK_BADGES[fromAddr];
  if (typeof networkOrCaip2 === 'string' && networkOrCaip2.includes(':')) {
    const profiles = normalizeProfilesList(availableProfiles);
    const match = profiles.find((p) => p.caip2 === networkOrCaip2);
    if (match) return match.badge;
    // Fallback to canonical registry CAIP-2 lookup.
    for (const row of Object.values(canonicalRegistry.profiles ?? {})) {
      if (row?.caip2 === networkOrCaip2) {
        const id = inferNetworkFromRpcName(row.rpc_network);
        if (id) return NETWORK_BADGES[id];
      }
    }
  }
  return null;
}

function extractHints(request) {
  if (!request || typeof request !== 'object') return {};
  const caip2 =
    typeof request.caip2 === 'string' && request.caip2.trim()
      ? request.caip2.trim()
      : typeof request.sessionAllowance?.caip2 === 'string' && request.sessionAllowance.caip2.trim()
        ? request.sessionAllowance.caip2.trim()
        : null;

  const secondaryCaip2 =
    typeof request.sessionAllowance?.caip2 === 'string' && request.sessionAllowance.caip2.trim()
      ? request.sessionAllowance.caip2.trim()
      : null;

  const rawChainId =
    typeof request.intent?.chainId === 'string'
      ? request.intent.chainId.trim()
      : typeof request.chainId === 'string'
        ? request.chainId.trim()
        : null;

  const rawNetwork =
    typeof request.params?.network === 'string'
      ? request.params.network.trim().toLowerCase()
      : typeof request.network === 'string'
        ? request.network.trim().toLowerCase()
        : null;

  const rawAddress =
    typeof request.params?.address === 'string'
      ? request.params.address.trim()
      : typeof request.intent?.recipient === 'string'
        ? request.intent.recipient.trim()
        : typeof request.address === 'string'
          ? request.address.trim()
          : null;

  const requestedChains = Array.isArray(request.requestedChains)
    ? request.requestedChains.filter((c) => typeof c === 'string' && c.trim().length > 0)
    : [];

  return {
    caip2,
    secondaryCaip2,
    chainId: rawChainId,
    network: rawNetwork,
    address: rawAddress,
    requestedChains,
  };
}

/**
 * Resolve the target Lotus network profile from a dApp request (`caip2`,
 * `intent.chainId`, `params.network`, `address` / `recipient`, or
 * `requestedChains`) against `availableProfiles`.
 *
 * Enforces strict cryptographic chain binding:
 * - Rejects unknown/unavailable networks with `invalid_request` ("Unsupported network.").
 * - Rejects any disagreement between `caip2`, `intent.chainId`, `network`,
 *   `sessionAllowance.caip2`, and Lotus address HRP (`xpi1` vs `txpi1` vs `rxpi1`).
 * - Returns `null` only when the request carries no network hints at all
 *   (e.g. identity-only `wallet_authenticate`).
 */
export function resolveRequestedNetwork(request, availableProfiles) {
  const profiles = normalizeProfilesList(availableProfiles);
  const hints = extractHints(request);

  if (hints.caip2 && hints.secondaryCaip2 && hints.caip2 !== hints.secondaryCaip2) {
    throw new WalletConnectError(
      'invalid_request',
      `Mismatched network: sessionAllowance caip2 "${hints.secondaryCaip2}" does not match request caip2 "${hints.caip2}".`,
    );
  }

  let resolved = null;

  if (hints.caip2) {
    const match = profiles.find((p) => p.caip2 === hints.caip2);
    if (!match) {
      throw new WalletConnectError('invalid_request', `Unsupported network: ${hints.caip2}.`);
    }
    resolved = match;
  }

  if (hints.network) {
    if (!VALID_NETWORK_IDS.includes(hints.network)) {
      throw new WalletConnectError('invalid_request', `Unsupported network: ${hints.network}.`);
    }
    const match = profiles.find((p) => p.networkId === hints.network);
    if (!match) {
      throw new WalletConnectError('invalid_request', `Unsupported network: ${hints.network}.`);
    }
    if (resolved && resolved.networkId !== match.networkId) {
      throw new WalletConnectError(
        'invalid_request',
        `Mismatched network: requested network "${hints.network}" does not match CAIP-2 "${hints.caip2}".`,
      );
    }
    resolved = match;
  }

  if (hints.chainId !== null) {
    if (!CHAIN_ID_HEX_RE.test(hints.chainId)) {
      throw new WalletConnectError('invalid_request', 'Invalid intent.chainId format.');
    }
    const normalizedChainId = hints.chainId.toLowerCase();
    if (resolved) {
      if (!resolved.chainId || resolved.chainId !== normalizedChainId) {
        throw new WalletConnectError(
          'invalid_request',
          `Unsupported network: intent.chainId does not match ${resolved.networkId} (${resolved.caip2 ?? resolved.networkId}).`,
        );
      }
    } else {
      const match = profiles.find((p) => p.chainId === normalizedChainId);
      if (!match) {
        throw new WalletConnectError('invalid_request', 'Unsupported network.');
      }
      resolved = match;
    }
  }

  if (!resolved && hints.requestedChains.length > 0) {
    for (const chain of hints.requestedChains) {
      const match = profiles.find((p) => p.caip2 === chain);
      if (match) {
        resolved = match;
        break;
      }
    }
  }

  if (hints.address) {
    const addrNet = inferNetworkFromAddress(hints.address);
    if (addrNet) {
      if (resolved && resolved.networkId !== addrNet) {
        throw new WalletConnectError(
          'invalid_request',
          `Address prefix (${addrNet}) does not match requested network (${resolved.networkId}).`,
        );
      }
      if (!resolved) {
        const match = profiles.find((p) => p.networkId === addrNet);
        if (!match) {
          throw new WalletConnectError('invalid_request', `Unsupported network: ${addrNet}.`);
        }
        resolved = match;
      }
    }
  }

  return resolved;
}

/**
 * Strict cryptographic chain binding guard executed immediately before signing.
 * Ensures the opened wallet's chainId, CAIP-2, network tier, and address prefix
 * match the resolved site-requested network. Never allows cross-signing or
 * silent downgrade between mainnet, testnet, and regtest.
 */
export function assertWalletMatchesNetwork(wallet, resolvedNetwork) {
  if (!wallet || !resolvedNetwork) return;

  const walletNet = inferNetworkFromWallet(wallet);
  if (walletNet && resolvedNetwork.networkId && walletNet !== resolvedNetwork.networkId) {
    throw new WalletConnectError(
      'invalid_request',
      `Refusing to cross-sign: wallet is on ${walletNet} but request targets ${resolvedNetwork.networkId}.`,
    );
  }

  if (
    resolvedNetwork.chainId &&
    typeof wallet.chainId === 'string' &&
    CHAIN_ID_HEX_RE.test(wallet.chainId) &&
    wallet.chainId.toLowerCase() !== resolvedNetwork.chainId.toLowerCase()
  ) {
    throw new WalletConnectError(
      'invalid_request',
      `Refusing to cross-sign: wallet chainId does not match ${resolvedNetwork.networkId}.`,
    );
  }

  const walletCaip2 = wallet.caip2 ?? wallet.chain?.caip2 ?? null;
  if (resolvedNetwork.caip2 && walletCaip2 && walletCaip2 !== resolvedNetwork.caip2) {
    throw new WalletConnectError(
      'invalid_request',
      `Refusing to cross-sign: wallet CAIP-2 "${walletCaip2}" does not match "${resolvedNetwork.caip2}".`,
    );
  }

  const walletAddr = wallet.localReceiveAddress?.()?.raw ?? '';
  if (resolvedNetwork.addressPrefix && walletAddr) {
    const expectedPrefix = `${resolvedNetwork.addressPrefix.toLowerCase()}1`;
    if (!walletAddr.toLowerCase().startsWith(expectedPrefix)) {
      throw new WalletConnectError(
        'invalid_request',
        `Refusing to cross-sign: wallet address does not use ${expectedPrefix}... prefix.`,
      );
    }
  }
}
