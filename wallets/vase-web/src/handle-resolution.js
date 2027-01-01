import {
  fetchOpenHandleRecord,
  normalizeOpenHandle,
  normalizeOpenHandleDomain,
  OpenHandleError,
  resolveOpenHandle,
  validateOpenHandleRecordSchema,
  verifyOpenHandlePin,
  verifyOpenHandleSignature,
} from '@givelotus/open-handle';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import { anySignal } from './any-signal.js';
import { parseLiveRecipient } from './live-payment.js';

export const DEFAULT_VASE_HANDLE_DOMAIN = 'lotus.net';

function domainFromApiUrl(apiUrl) {
  if (typeof apiUrl !== 'string' || !apiUrl.trim()) return undefined;
  try {
    const parsed = new URL(apiUrl.trim());
    return normalizeOpenHandleDomain(parsed.hostname);
  } catch {
    return undefined;
  }
}

export function resolveDefaultHandleDomain({ defaultDomain, apiUrl } = {}) {
  if (typeof defaultDomain === 'string' && defaultDomain.trim()) {
    try {
      return normalizeOpenHandleDomain(defaultDomain);
    } catch {
      throw new Error('Handle lookup is not configured with a valid default domain.');
    }
  }
  return domainFromApiUrl(apiUrl) ?? DEFAULT_VASE_HANDLE_DOMAIN;
}

/**
 * Qualifies bare `@alice` / `alice` inputs to `alice@<defaultDomain>` at the
 * input boundary while preserving full `alice@domain.tld` (`@alice@domain.tld`)
 * and bare-domain (`domain.tld` -> `_@domain.tld`) `open-handle/1` identifiers.
 */
export function qualifyVaseHandle(raw, options = {}) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) throw new Error('Enter a valid handle (user@domain.com).');

  const hasLeadingAt = value.startsWith('@');
  const stripped = hasLeadingAt ? value.slice(1) : value;
  if (!stripped) throw new Error('Enter a valid handle (user@domain.com).');

  let candidate;
  let wasUnqualified = false;
  if (stripped.includes('@')) {
    candidate = stripped;
  } else if (!hasLeadingAt && stripped.includes('.')) {
    candidate = stripped;
  } else {
    const domain = resolveDefaultHandleDomain(options);
    candidate = `${stripped}@${domain}`;
    wasUnqualified = true;
  }

  try {
    const normalized = normalizeOpenHandle(candidate);
    return { ...normalized, wasUnqualified };
  } catch {
    throw new Error('Enter a valid handle (user@domain.com).');
  }
}

export function normalizeVaseHandle(raw, options = {}) {
  return qualifyVaseHandle(raw, options).handle;
}

function parseAddress(raw, chain, parseRecipient) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 512 || Array.from(raw).some((ch) => /\s/u.test(ch) || (ch.codePointAt(0) ?? 0) <= 0x1f || ch.codePointAt(0) === 0x7f)) {
    throw new Error('Invalid payment address.');
  }
  if (parseRecipient) {
    const parsed = parseRecipient(raw);
    const address = typeof parsed === 'string' ? parsed : parsed?.raw;
    if (typeof address === 'string' && address) return address;
  }
  return parseLiveRecipient(raw, chain);
}

function candidatePaymentKeysForChain(chain) {
  const keys = [];
  const addKey = (key) => {
    if (typeof key === 'string' && key && !keys.includes(key)) {
      keys.push(key);
    }
  };

  const pinnedProfile = Object.values(registry.profiles).find(profile =>
    profile.signing_chain_id_hex === chain?.chainId && profile.genesis_chronik_hex === chain?.genesisHash);
  const caip2 = chain?.caip2 ?? pinnedProfile?.caip2;
  if (caip2) {
    addKey(caip2);
  } else if (
    typeof chain?.genesisHash === 'string' &&
    /^[0-9a-f]{64}$/i.test(chain.genesisHash) &&
    !/^0+$/.test(chain.genesisHash)
  ) {
    addKey(`bip122:${chain.genesisHash.slice(0, 32).toLowerCase()}`);
  }
  if (chain?.network === 'regtest') {
    addKey('bip122:lotus-regtest');
    addKey('bip122:xpi-regtest');
  }
  addKey(chain?.protocolId);
  if (typeof chain?.network === 'string' && chain.network) {
    addKey(`lotus-${chain.network}`);
    addKey(`xpi-${chain.network}`);
  }
  addKey('lotus');
  return keys;
}

export function verifyHandleRecord(record, requestedHandle, chain, parseRecipient, options = {}) {
  const qualified = qualifyVaseHandle(requestedHandle, options);
  let validated;
  try {
    validated = validateOpenHandleRecordSchema(record, qualified.handle);
  } catch (error) {
    if (error instanceof OpenHandleError) {
      if (error.code === 'HANDLE_MISMATCH') {
        throw new Error('The directory returned a different handle.', { cause: error });
      }
      if (error.code === 'UNSUPPORTED_ALGORITHM') {
        throw new Error('The handle directory returned an unsupported signature algorithm.', { cause: error });
      }
      if (error.code === 'INVALID_SIGNATURE') {
        throw new Error('Handle record has an invalid signature.', { cause: error });
      }
    }
    throw new Error('The handle directory returned an invalid handle record.', { cause: error });
  }

  let validSignature;
  try {
    validSignature = verifyOpenHandleSignature(validated);
  } catch (error) {
    if (error instanceof OpenHandleError && error.code === 'UNSUPPORTED_ALGORITHM') {
      throw new Error('The handle directory returned an unsupported signature algorithm.', { cause: error });
    }
    validSignature = false;
  }
  if (!validSignature) {
    throw new Error('Handle signature verification failed.');
  }

  if (validated.status === 'revoked') {
    throw new Error(`@${qualified.handle} has been revoked.`);
  }

  const payments = validated.payments;
  let address;
  let sawLegacyBip47 = false;
  if (payments && typeof payments === 'object' && !Array.isArray(payments)) {
    const keys = candidatePaymentKeysForChain(chain);
    for (const key of keys) {
      const entry = payments[key];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      for (const candidate of [entry.stealth_pubkey, entry.silent_payment, entry.address]) {
        if (typeof candidate !== 'string' || !candidate) continue;
        if (/^PM8T/i.test(candidate)) sawLegacyBip47 = true;
        try {
          address = parseAddress(candidate, chain, parseRecipient);
          break;
        } catch {
          // Continue scanning privacy-preferred and network-matching payment methods.
        }
      }
      if (address) break;
    }
  }

  if (!address) {
    throw new Error(
      sawLegacyBip47
        ? 'This handle uses a reusable payment code that Vase Web cannot pay yet. Its owner needs to add a Lotus payment address.'
        : 'This handle does not contain a valid Lotus payment address for this network.',
    );
  }

  return {
    handle: qualified.handle,
    local: qualified.local,
    domain: qualified.domain,
    address,
    version: validated.version,
    seq: validated.seq,
    updatedAt: validated.updated_at,
    identity: validated.identity,
    record: validated,
  };
}

function validateConfiguredDirectoryOrigin(apiUrl, allowLocalDev) {
  let base;
  try {
    base = new URL(apiUrl);
  } catch {
    throw new Error('Handle lookup is not configured with a valid API URL.');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname.toLowerCase());
  const allowHttp = allowLocalDev || isLoopback;
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.pathname !== '/' && base.pathname !== '')
  ) {
    throw new Error('Handle lookup is not configured with a valid API URL.');
  }
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && allowHttp)) {
    throw new Error('Handle lookup requires an HTTPS API URL.');
  }
  return { origin: base.origin, isLoopback };
}

function createAbortAwareFetch(fetchImpl, outerSignal) {
  return async (input, init = {}) => {
    outerSignal?.throwIfAborted?.();
    const combinedSignal =
      outerSignal && init?.signal
        ? anySignal([outerSignal, init.signal])
        : outerSignal ?? init?.signal;
    return fetchImpl(input, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      ...(combinedSignal ? { signal: combinedSignal } : {}),
    });
  };
}

function mapOpenHandleFailure(error, handle, outerSignal) {
  if (outerSignal?.aborted || error?.name === 'AbortError') {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    throw abortError;
  }
  if (error instanceof OpenHandleError) {
    switch (error.code) {
      case 'NOT_FOUND':
        return new Error(`@${handle} was not found.`, { cause: error });
      case 'HANDLE_MISMATCH':
        return new Error('The directory returned a different handle.', { cause: error });
      case 'INVALID_SIGNATURE':
        return new Error('Handle signature verification failed.', { cause: error });
      case 'UNSUPPORTED_ALGORITHM':
        return new Error('The handle directory returned an unsupported signature algorithm.', {
          cause: error,
        });
      case 'HANDLE_REVOKED':
        return new Error(`@${handle} has been revoked.`, { cause: error });
      case 'KEY_CHANGED':
        return new Error(`The signing key for @${handle} changed unexpectedly.`, {
          cause: error,
        });
      case 'ERR_SEQ_ROLLBACK':
        return new Error(`The handle directory returned an older record for @${handle}.`, {
          cause: error,
        });
      case 'INVALID_RECORD':
      case 'SIZE_LIMIT_EXCEEDED':
        return new Error('The handle directory returned an invalid response.', { cause: error });
      case 'DISCOVERY_FAILED': {
        const httpMatch = /returned HTTP (\d{3})\b/.exec(error.message);
        if (httpMatch) {
          return new Error(`Handle lookup failed (HTTP ${httpMatch[1]}).`, { cause: error });
        }
        return new Error('Could not reach the handle directory.', { cause: error });
      }
      default:
        return new Error('Could not reach the handle directory.', { cause: error });
    }
  }
  return error instanceof Error ? error : new Error('Could not reach the handle directory.');
}

export async function resolveVaseHandle(
  rawHandle,
  {
    apiUrl,
    defaultDomain,
    fetchImpl = globalThis.fetch,
    dns,
    dohEndpoint,
    pinStore,
    allowLocalDev = false,
    chain,
    parseRecipient,
    signal,
  } = {},
) {
  const qualified = qualifyVaseHandle(rawHandle, { defaultDomain, apiUrl });
  if (typeof fetchImpl !== 'function') {
    throw new Error('Handle lookup is unavailable in this browser.');
  }

  const defaultResolvedDomain = resolveDefaultHandleDomain({ defaultDomain, apiUrl });
  const useConfiguredDirectory =
    Boolean(apiUrl) && (qualified.wasUnqualified || qualified.domain === defaultResolvedDomain);

  let directoryConfig;
  if (useConfiguredDirectory) {
    directoryConfig = validateConfiguredDirectoryOrigin(apiUrl, allowLocalDev);
  }

  const wrappedFetch = createAbortAwareFetch(fetchImpl, signal);
  const effectiveAllowLocalDev = allowLocalDev || Boolean(directoryConfig?.isLoopback);

  let record;
  try {
    if (directoryConfig) {
      const discovery = {
        version: 1,
        domain: qualified.domain,
        source: 'well-known-handle',
        positiveOpenHandle: true,
        directory: directoryConfig.origin,
      };
      record = await fetchOpenHandleRecord(qualified, discovery, {
        fetch: wrappedFetch,
        allowLocalDev: effectiveAllowLocalDev,
      });
      if (pinStore) {
        await verifyOpenHandlePin(record, pinStore);
      } else if (record.status === 'revoked') {
        throw new OpenHandleError(
          'HANDLE_REVOKED',
          `Handle "${qualified.handle}" has been revoked (seq=${record.seq})`,
        );
      }
    } else {
      const resolved = await resolveOpenHandle(qualified.handle, {
        fetch: wrappedFetch,
        dns,
        dohEndpoint,
        pinStore,
        allowLocalDev: effectiveAllowLocalDev,
      });
      record = resolved.record;
    }
  } catch (error) {
    throw mapOpenHandleFailure(error, qualified.handle, signal);
  }

  return verifyHandleRecord(record, qualified.handle, chain, parseRecipient, {
    defaultDomain,
    apiUrl,
  });
}
