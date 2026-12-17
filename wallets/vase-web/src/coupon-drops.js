/**
 * Per-Origin Coupon Drops store, SLIP-0013 drop-address derivation, and
 * passive `browser-connect/1` RPC handlers (`origin_drop_address`,
 * `announce_coupon_drop`) for Vase.
 */
import {
  ANNOUNCE_COUPON_DROP_METHOD,
  COUPON_DROP_MAX_ROTATION_INDEX,
  ORIGIN_DROP_ADDRESS_METHOD,
  WalletConnectError,
  deriveSlip13OriginDropKey,
  errorResponse,
  normalizeOrigin,
  originDomain,
  successResponse,
  verifyCouponBundleForOrigin,
} from '@givelotus/browser-connect/wallet';
import {
  LOTUS_TESTNET,
  encodeLotusKeyhashAddress,
  lotusKeyhash,
} from '@givelotus/nakamoto/lotus';

export const COUPON_DROP_STORAGE_KEY = 'vase.couponDrops.v1';

export const COUPON_DROP_RPC_METHODS = Object.freeze([
  ORIGIN_DROP_ADDRESS_METHOD,
  ANNOUNCE_COUPON_DROP_METHOD,
]);

const COUPON_DROP_METHOD_SET = new Set(COUPON_DROP_RPC_METHODS);
const HEX_32_RE = /^[0-9a-f]{64}$/;

export function isCouponDropRpcMethod(method) {
  return typeof method === 'string' && COUPON_DROP_METHOD_SET.has(method);
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function extractRequestId(request) {
  return typeof request?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)
    ? request.id
    : '';
}

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Deterministically derive an unlinkable per-origin Lotus Bech32m receive
 * address (`xpi1...` / `txpi1...` / `rxpi1...`) via SLIP-0013.
 */
export function deriveOriginDropAddress({
  seed,
  origin,
  rotationIndex = 0,
  chain = LOTUS_TESTNET,
}) {
  const key = deriveSlip13OriginDropKey(seed, origin, rotationIndex);
  try {
    const pubkeyBytes = hexToBytes(key.pubkey);
    const address = encodeLotusKeyhashAddress(chain, lotusKeyhash(pubkeyBytes));
    return Object.freeze({
      origin: key.origin,
      address,
      pubkey: key.pubkey,
      rotationIndex: key.index,
      path: key.path,
    });
  } finally {
    key.dispose();
  }
}

function defaultState() {
  return {
    version: 1,
    enabled: false,
    origins: {},
    passes: [],
  };
}

function sanitizeOriginState(raw) {
  const rotationIndex =
    typeof raw?.rotationIndex === 'number' &&
    Number.isSafeInteger(raw.rotationIndex) &&
    raw.rotationIndex >= 0 &&
    raw.rotationIndex <= COUPON_DROP_MAX_ROTATION_INDEX
      ? raw.rotationIndex
      : 0;
  return {
    rotationIndex,
    revoked: Boolean(raw?.revoked),
  };
}

function sanitizePassRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.origin !== 'string' || typeof raw.tokenId !== 'string') return null;
  if (!HEX_32_RE.test(raw.tokenId.toLowerCase())) return null;
  if (typeof raw.metadataHash !== 'string' || !HEX_32_RE.test(raw.metadataHash.toLowerCase())) {
    return null;
  }
  if (!raw.metadata || typeof raw.metadata !== 'object' || typeof raw.metadata.name !== 'string') {
    return null;
  }
  return {
    origin: raw.origin,
    domain: typeof raw.domain === 'string' && raw.domain ? raw.domain : originDomain(raw.origin),
    tokenId: raw.tokenId.toLowerCase(),
    metadataHash: raw.metadataHash.toLowerCase(),
    metadata: raw.metadata,
    ...(typeof raw.discountLabel === 'string' && raw.discountLabel
      ? { discountLabel: raw.discountLabel }
      : {}),
    ...(typeof raw.expiresAt === 'number' && Number.isSafeInteger(raw.expiresAt) && raw.expiresAt > 0
      ? { expiresAt: raw.expiresAt }
      : {}),
    ...(typeof raw.dropAddress === 'string' && raw.dropAddress
      ? { dropAddress: raw.dropAddress }
      : {}),
    receivedAt:
      typeof raw.receivedAt === 'number' && Number.isSafeInteger(raw.receivedAt)
        ? raw.receivedAt
        : Date.now(),
  };
}

/**
 * Create a persisted opt-in store for per-origin coupon drop preferences,
 * rotation indices, revoked origins, and verified merchant passes.
 */
export function createCouponDropStore({
  storage,
  key = COUPON_DROP_STORAGE_KEY,
} = {}) {
  const listeners = new Set();

  function readState() {
    const store = resolveStorage(storage);
    if (!store) return defaultState();
    try {
      const raw = store.getItem(key);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return defaultState();
      }
      const origins = {};
      if (parsed.origins && typeof parsed.origins === 'object' && !Array.isArray(parsed.origins)) {
        for (const [origin, entry] of Object.entries(parsed.origins)) {
          try {
            const canonical = normalizeOrigin(origin);
            origins[canonical] = sanitizeOriginState(entry);
          } catch {
            // Skip invalid stored origins.
          }
        }
      }
      const passes = Array.isArray(parsed.passes)
        ? parsed.passes.map(sanitizePassRecord).filter(Boolean)
        : [];
      return {
        version: 1,
        enabled: Boolean(parsed.enabled),
        origins,
        passes,
      };
    } catch {
      return defaultState();
    }
  }

  function writeState(state) {
    const store = resolveStorage(storage);
    if (store) {
      try {
        store.setItem(key, JSON.stringify(state));
      } catch {
        // Ignore storage quota errors.
      }
    }
    for (const listener of listeners) {
      try {
        listener(state);
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  return {
    isEnabled() {
      return readState().enabled;
    },

    setEnabled(enabled) {
      const state = readState();
      state.enabled = Boolean(enabled);
      writeState(state);
      return state.enabled;
    },

    getOriginState(origin) {
      const canonical = normalizeOrigin(origin);
      const state = readState();
      return sanitizeOriginState(state.origins[canonical]);
    },

    rotateOriginAddress(origin) {
      const canonical = normalizeOrigin(origin);
      const state = readState();
      const current = sanitizeOriginState(state.origins[canonical]);
      const nextIndex = Math.min(current.rotationIndex + 1, COUPON_DROP_MAX_ROTATION_INDEX);
      state.origins[canonical] = {
        ...current,
        rotationIndex: nextIndex,
      };
      writeState(state);
      return nextIndex;
    },

    revokeOrigin(origin) {
      const canonical = normalizeOrigin(origin);
      const state = readState();
      const current = sanitizeOriginState(state.origins[canonical]);
      state.origins[canonical] = {
        ...current,
        revoked: true,
      };
      state.passes = state.passes.filter((pass) => pass.origin !== canonical);
      writeState(state);
    },

    restoreOrigin(origin) {
      const canonical = normalizeOrigin(origin);
      const state = readState();
      const current = sanitizeOriginState(state.origins[canonical]);
      state.origins[canonical] = {
        ...current,
        revoked: false,
      };
      writeState(state);
    },

    listRevokedOrigins() {
      const state = readState();
      return Object.entries(state.origins)
        .filter(([, entry]) => entry.revoked)
        .map(([origin]) => origin)
        .sort();
    },

    listPasses({ includeExpired = false, now = Date.now() } = {}) {
      const state = readState();
      return state.passes
        .filter((pass) => {
          if (state.origins[pass.origin]?.revoked) return false;
          if (!includeExpired && pass.expiresAt !== undefined && pass.expiresAt <= now) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.receivedAt - a.receivedAt);
    },

    saveVerifiedPass(pass) {
      const canonical = normalizeOrigin(pass.origin);
      const state = readState();
      const record = sanitizePassRecord({
        ...pass,
        origin: canonical,
        domain: originDomain(canonical),
      });
      if (!record) throw new Error('Invalid coupon pass record.');
      state.passes = [
        record,
        ...state.passes.filter(
          (existing) => !(existing.origin === canonical && existing.tokenId === record.tokenId),
        ),
      ];
      writeState(state);
      return record;
    },

    removePass(origin, tokenId) {
      const canonical = normalizeOrigin(origin);
      const lower = String(tokenId ?? '').toLowerCase();
      const state = readState();
      state.passes = state.passes.filter(
        (pass) => !(pass.origin === canonical && pass.tokenId === lower),
      );
      writeState(state);
    },

    findMatchingCoupons({ origin, acceptedCouponTokenIds, now = Date.now() } = {}) {
      if (!origin) return [];
      let canonical;
      try {
        canonical = normalizeOrigin(origin);
      } catch {
        return [];
      }
      const allowedSet =
        Array.isArray(acceptedCouponTokenIds) && acceptedCouponTokenIds.length > 0
          ? new Set(acceptedCouponTokenIds.map((id) => String(id).toLowerCase()))
          : null;
      return this.listPasses({ includeExpired: false, now }).filter((pass) => {
        if (pass.origin !== canonical) return false;
        if (allowedSet && !allowedSet.has(pass.tokenId)) return false;
        return true;
      });
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultCouponDropStore = createCouponDropStore();

/**
 * Passive, non-interactive RPC handler for `origin_drop_address` and
 * `announce_coupon_drop` bound strictly to the browser-attested `verifiedOrigin`.
 */
export async function handleCouponDropRpcRequest(
  request,
  { verifiedOrigin, signal } = {},
  {
    store = defaultCouponDropStore,
    getSeed,
    getChain = () => LOTUS_TESTNET,
    assertLive,
    now = () => Date.now(),
    walletName = 'Vase',
  } = {},
) {
  const id = extractRequestId(request);
  try {
    if (signal?.aborted) {
      return errorResponse(id, new WalletConnectError('disconnected'), walletName);
    }

    const origin = normalizeOrigin(verifiedOrigin);
    const originState = store.getOriginState(origin);

    if (request?.method === ORIGIN_DROP_ADDRESS_METHOD) {
      if (
        request.rotationIndex !== undefined &&
        (!Number.isSafeInteger(request.rotationIndex) ||
          request.rotationIndex < 0 ||
          request.rotationIndex > COUPON_DROP_MAX_ROTATION_INDEX)
      ) {
        return errorResponse(
          id,
          new WalletConnectError(
            'invalid_request',
            `rotationIndex must be an integer in 0..${COUPON_DROP_MAX_ROTATION_INDEX}.`,
          ),
          walletName,
        );
      }

      if (!store.isEnabled() || originState.revoked) {
        return successResponse(id, {
          origin,
          address: '',
          rotationIndex: originState.rotationIndex,
          enabled: false,
        });
      }

      await assertLive?.();
      const seed = await getSeed?.();
      if (!(seed instanceof Uint8Array) || seed.length < 16) {
        return successResponse(id, {
          origin,
          address: '',
          rotationIndex: originState.rotationIndex,
          enabled: false,
        });
      }

      const effectiveRotation =
        request.rotationIndex !== undefined
          ? Math.max(originState.rotationIndex, request.rotationIndex)
          : originState.rotationIndex;
      const chain = (await getChain?.()) ?? LOTUS_TESTNET;
      const derived = deriveOriginDropAddress({
        seed,
        origin,
        rotationIndex: effectiveRotation,
        chain,
      });

      return successResponse(id, {
        origin,
        address: derived.address,
        rotationIndex: effectiveRotation,
        enabled: true,
      });
    }

    if (request?.method === ANNOUNCE_COUPON_DROP_METHOD) {
      const rawTokenId =
        typeof request?.bundle?.tokenId === 'string'
          ? request.bundle.tokenId.toLowerCase()
          : '';

      if (!store.isEnabled() || originState.revoked) {
        return successResponse(id, {
          accepted: false,
          origin,
          tokenId: rawTokenId,
          reason: 'Coupon drops are disabled for this site.',
        });
      }

      const verified = verifyCouponBundleForOrigin(request?.bundle, origin, now());
      if (!verified.ok) {
        return successResponse(id, {
          accepted: false,
          origin,
          tokenId: rawTokenId,
          reason: verified.reason,
        });
      }

      let dropAddress;
      try {
        const seed = await getSeed?.();
        if (seed instanceof Uint8Array && seed.length >= 16) {
          const chain = (await getChain?.()) ?? LOTUS_TESTNET;
          dropAddress = deriveOriginDropAddress({
            seed,
            origin,
            rotationIndex: originState.rotationIndex,
            chain,
          }).address;
        }
      } catch {
        // Optional metadata; verification already succeeded.
      }

      store.saveVerifiedPass({
        origin,
        tokenId: verified.tokenId,
        metadataHash: verified.metadataHash,
        metadata: verified.metadata,
        ...(verified.discountLabel !== undefined ? { discountLabel: verified.discountLabel } : {}),
        ...(verified.expiresAt !== undefined ? { expiresAt: verified.expiresAt } : {}),
        ...(dropAddress ? { dropAddress } : {}),
        receivedAt: now(),
      });

      return successResponse(id, {
        accepted: true,
        origin,
        tokenId: verified.tokenId,
      });
    }

    return errorResponse(
      id,
      new WalletConnectError('unsupported_method', `Unsupported method: ${String(request?.method)}`),
      walletName,
    );
  } catch (error) {
    if (error instanceof WalletConnectError) {
      return errorResponse(id, error, walletName);
    }
    return errorResponse(
      id,
      new WalletConnectError(
        'invalid_request',
        error instanceof Error && error.message ? error.message : 'Invalid coupon drop request.',
      ),
      walletName,
    );
  }
}
