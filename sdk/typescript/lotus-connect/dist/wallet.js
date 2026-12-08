// Wallet-side `browser-connect/1` `wallet_authenticate` engine.
//
// Enforces:
// - browser-attested origin only
// - SLIP-0013 per-origin BIP-340 signing (zero address/balance disclosure)
// - opt-in remembered-origin guardrails: permitted ONLY for identity-only
//   `action: "login"`, NEVER for `signup`, `link`, or expanded scope
// - lock state enforced before and during approval
import { deriveSlip13Identity, signAuthChallenge } from "./identity.js";
import { errorResponse, GRANT_LIFETIME_MS, LotusConnectError, normalizeOrigin, originDomain, parseTimestamp, successResponse, validateAuthRequest, } from "./protocol.js";
function isGrant(value) {
    const g = value;
    return (typeof g === 'object' && g !== null &&
        typeof g.origin === 'string' && typeof g.pubkey === 'string' &&
        typeof g.createdAt === 'string' && typeof g.expiresAt === 'string');
}
export function storageGrantStore(storage, namespace) {
    const key = `browser-connect:auth-grants:1:${namespace}`;
    const read = () => {
        try {
            const parsed = JSON.parse(storage.getItem(key) ?? '[]');
            return Array.isArray(parsed) ? parsed.filter(isGrant) : [];
        }
        catch {
            return [];
        }
    };
    const write = (grants) => {
        if (grants.length === 0)
            storage.removeItem(key);
        else
            storage.setItem(key, JSON.stringify(grants));
    };
    return {
        get: origin => read().find(g => g.origin === origin),
        put: grant => write([...read().filter(g => g.origin !== grant.origin), grant]),
        delete: origin => write(read().filter(g => g.origin !== origin)),
        list: () => read(),
    };
}
export function memoryGrantStore() {
    const map = new Map();
    return storageGrantStore({ getItem: k => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: k => void map.delete(k) }, 'memory');
}
async function activeGrant(options, origin, pubkey, now) {
    const grant = await options.grants.get(origin);
    if (!grant)
        return undefined;
    let expires;
    try {
        expires = parseTimestamp(grant.expiresAt);
    }
    catch {
        expires = 0;
    }
    if (expires <= now || grant.pubkey !== pubkey) {
        await options.grants.delete(origin);
        return undefined;
    }
    return grant;
}
async function approveBefore(options, approval, outer) {
    const now = options.now?.() ?? Date.now();
    const controller = new AbortController();
    const remaining = parseTimestamp(approval.expiresAt) - now;
    let expired = false;
    const timer = setTimeout(() => {
        expired = true;
        controller.abort();
    }, Math.max(0, remaining));
    const onAbort = () => controller.abort();
    outer?.addEventListener('abort', onAbort, { once: true });
    try {
        if (outer?.aborted)
            throw new LotusConnectError('disconnected');
        const cancelled = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new LotusConnectError(expired ? 'expired' : 'disconnected')), { once: true }));
        const rawDecision = await Promise.race([options.approve(approval, controller.signal), cancelled]);
        const decision = typeof rawDecision === 'boolean' ? { approved: rawDecision } : rawDecision;
        if (!decision.approved)
            throw new LotusConnectError('user_rejected');
        return decision;
    }
    finally {
        clearTimeout(timer);
        outer?.removeEventListener('abort', onAbort);
        controller.abort();
    }
}
/**
 * Handle one `browser-connect/1` `wallet_authenticate` or `wallet_disconnect` request.
 * Always resolves to a response envelope.
 */
export async function handleAuthRequest(raw, context, options) {
    const id = typeof raw?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.id)
        ? raw.id
        : '';
    try {
        const origin = normalizeOrigin(context.verifiedOrigin);
        const now = options.now?.() ?? Date.now();
        const request = validateAuthRequest(raw, now);
        if (request.method === 'wallet_disconnect') {
            await options.grants.delete(origin);
            return successResponse(id, { disconnected: true });
        }
        if (!options.keys.isUnlocked())
            throw new LotusConnectError('wallet_locked');
        const identity = options.keys.withSeed(seed => deriveSlip13Identity(seed, origin, 0));
        const pubkey = identity.pubkey;
        identity.dispose();
        const hasScopeExpansion = Boolean((request.requestedChains && request.requestedChains.length > 0) ||
            (request.requestedCustomerInfo && request.requestedCustomerInfo.fields.length > 0));
        // Spec §Reconnection and session resumption: remembered-origin auto-approval
        // is permitted ONLY for identity-only `action: "login"` requests.
        const canAutoApprove = request.action === 'login' && !hasScopeExpansion;
        const existing = canAutoApprove ? await activeGrant(options, origin, pubkey, now) : undefined;
        let rememberOrigin = false;
        if (!existing) {
            const decision = await approveBefore(options, Object.freeze({
                origin,
                domain: originDomain(origin),
                action: request.action,
                pubkey,
                ...(request.statement === undefined ? {} : { statement: request.statement }),
                expiresAt: request.expiresAt,
                ...(request.requestedChains ? { requestedChains: request.requestedChains } : {}),
                ...(request.requestedCustomerInfo ? { requestedCustomerInfo: request.requestedCustomerInfo } : {}),
            }), context.signal);
            rememberOrigin = Boolean(decision.rememberOrigin && canAutoApprove);
        }
        else if (context.signal?.aborted) {
            throw new LotusConnectError('disconnected');
        }
        const signNow = options.now?.() ?? Date.now();
        if (parseTimestamp(request.expiresAt) <= signNow)
            throw new LotusConnectError('expired');
        if (!options.keys.isUnlocked())
            throw new LotusConnectError('wallet_locked');
        const result = options.keys.withSeed(seed => signAuthChallenge({
            seed,
            origin,
            nonce: request.nonce,
            issuedAt: request.issuedAt,
            expiresAt: request.expiresAt,
            action: request.action,
            ...(options.aux ? { aux: options.aux() } : {}),
        }));
        if (rememberOrigin && !existing) {
            await options.grants.put({
                origin,
                pubkey,
                createdAt: new Date(signNow).toISOString(),
                expiresAt: new Date(signNow + GRANT_LIFETIME_MS).toISOString(),
            });
        }
        return successResponse(id, result);
    }
    catch (error) {
        return errorResponse(id, error);
    }
}
