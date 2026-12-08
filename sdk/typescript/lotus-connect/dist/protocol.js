// browser-connect/1 Core primitive 3: `wallet_authenticate` (`browser-connect-auth/1`)
// (docs/lotus/browser-connect.md).
import { sha256 } from '@noble/hashes/sha256.js';
export const BROWSER_CONNECT_PROTOCOL = 'browser-connect/1';
export const BROWSER_CONNECT_AUTH_SCHEME = 'browser-connect-auth/1';
export const AUTH_METHODS = Object.freeze([
    'wallet_authenticate',
    'wallet_disconnect',
]);
export const AUTH_ACTIONS = Object.freeze(['login', 'signup', 'link']);
export const CUSTOMER_INFO_FIELDS = Object.freeze([
    'name',
    'email',
    'phone',
    'shippingAddress',
]);
export const AUTH_DEFAULT_TTL_MS = 5 * 60 * 1000;
export const AUTH_MAX_LIFETIME_MS = 10 * 60 * 1000;
export const AUTH_FUTURE_SKEW_MS = 60 * 1000;
export const AUTH_STATEMENT_MAX_LENGTH = 280;
export const GRANT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const LOTUS_CONNECT_ERROR_MESSAGES = Object.freeze({
    user_rejected: 'The sign-in request was declined in Vase.',
    expired: 'The sign-in request expired. Please try again.',
    wallet_locked: 'Vase is locked. Unlock Vase and try again.',
    origin_mismatch: 'This sign-in request does not belong to this website.',
    invalid_request: 'Vase could not read this sign-in request.',
    unsupported_method: 'This version of Vase does not support that request.',
    unauthorized: 'This website is not signed in to Vase.',
    disconnected: 'The connection to Vase closed.',
});
export const LOTUS_CONNECT_ERROR_CODES = Object.freeze(Object.keys(LOTUS_CONNECT_ERROR_MESSAGES));
export class LotusConnectError extends Error {
    code;
    constructor(code, message) {
        super(message ?? LOTUS_CONNECT_ERROR_MESSAGES[code]);
        this.name = 'LotusConnectError';
        this.code = code;
    }
    toJSON() {
        return { code: this.code, message: this.message };
    }
}
export function isLotusConnectErrorCode(code) {
    return typeof code === 'string' && LOTUS_CONNECT_ERROR_CODES.includes(code);
}
const invalid = (message) => new LotusConnectError('invalid_request', message);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export function isLoopbackOrigin(origin) {
    try {
        const url = new URL(origin);
        return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
    }
    catch {
        return false;
    }
}
export function normalizeOrigin(input) {
    if (typeof input !== 'string' || input.length === 0 || input.length > 255)
        throw invalid('Invalid origin.');
    let url;
    try {
        url = new URL(input);
    }
    catch {
        throw invalid('Invalid origin.');
    }
    const eligible = url.protocol === 'https:' ||
        (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
    if (!eligible || url.origin === 'null' || url.origin !== input)
        throw invalid('Sign in requires an HTTPS website or a local development address.');
    return url.origin;
}
export function originDomain(origin) {
    return new URL(normalizeOrigin(origin)).host;
}
const NONCE = /^[A-Za-z0-9_-]{16,256}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const FORBIDDEN_STATEMENT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
export function parseTimestamp(value) {
    if (typeof value !== 'string' || !TIMESTAMP.test(value))
        throw invalid('Invalid timestamp.');
    const ms = Date.parse(value);
    if (!Number.isFinite(ms))
        throw invalid('Invalid timestamp.');
    const round = new Date(ms).toISOString();
    if (round !== value && round.replace('.000Z', 'Z') !== value)
        throw invalid('Invalid timestamp.');
    return ms;
}
const encoder = new TextEncoder();
export function taggedHash(tag, message) {
    const tagDigest = sha256(encoder.encode(tag));
    const payload = typeof message === 'string' ? encoder.encode(message) : message;
    const input = new Uint8Array(tagDigest.length * 2 + payload.length);
    input.set(tagDigest, 0);
    input.set(tagDigest, tagDigest.length);
    input.set(payload, tagDigest.length * 2);
    return sha256(input);
}
export function formatAuthChallenge(fields) {
    const origin = normalizeOrigin(fields.origin);
    if (typeof fields.nonce !== 'string' || !NONCE.test(fields.nonce))
        throw invalid('Invalid nonce.');
    const issued = parseTimestamp(fields.issuedAt);
    const expires = parseTimestamp(fields.expiresAt);
    if (expires <= issued)
        throw invalid('Expiration must be after issue time.');
    const action = fields.action ?? 'login';
    if (!AUTH_ACTIONS.includes(action))
        throw invalid('Invalid authentication action.');
    return [
        BROWSER_CONNECT_AUTH_SCHEME,
        `origin:${origin}`,
        `nonce:${fields.nonce}`,
        `issuedAt:${fields.issuedAt}`,
        `expiresAt:${fields.expiresAt}`,
        `action:${action}`,
    ].join('\n');
}
export function authChallengeDigest(fields) {
    return taggedHash(BROWSER_CONNECT_AUTH_SCHEME, formatAuthChallenge(fields));
}
function validateRequestedCustomerInfo(input) {
    if (input === undefined)
        return undefined;
    if (typeof input !== 'object' || input === null || Array.isArray(input))
        throw invalid('Invalid requestedCustomerInfo.');
    const rec = input;
    if (!Array.isArray(rec.fields))
        throw invalid('Invalid requestedCustomerInfo.fields.');
    for (const field of rec.fields) {
        if (typeof field !== 'string' || !CUSTOMER_INFO_FIELDS.includes(field))
            throw invalid('Unsupported customer info field.');
    }
    if (rec.required !== undefined) {
        if (!Array.isArray(rec.required))
            throw invalid('Invalid requestedCustomerInfo.required.');
        for (const field of rec.required) {
            if (typeof field !== 'string' || !rec.fields.includes(field))
                throw invalid('Required customer info field must be requested.');
        }
    }
    return Object.freeze({
        fields: Object.freeze([...rec.fields]),
        ...(rec.required ? { required: Object.freeze([...rec.required]) } : {}),
    });
}
export function validateAuthRequest(input, now = Date.now()) {
    if (typeof input !== 'object' || input === null || Array.isArray(input))
        throw invalid();
    const rec = input;
    if (rec.protocol !== BROWSER_CONNECT_PROTOCOL || typeof rec.id !== 'string' || !REQUEST_ID.test(rec.id))
        throw invalid();
    if (typeof rec.method !== 'string')
        throw invalid();
    if (rec.method === 'wallet_disconnect') {
        return Object.freeze({ protocol: BROWSER_CONNECT_PROTOCOL, id: rec.id, method: 'wallet_disconnect' });
    }
    if (rec.method !== 'wallet_authenticate')
        throw new LotusConnectError('unsupported_method');
    if (typeof rec.nonce !== 'string' || !NONCE.test(rec.nonce))
        throw invalid('Invalid nonce.');
    const issued = parseTimestamp(rec.issuedAt);
    const expires = parseTimestamp(rec.expiresAt);
    if (expires <= issued || expires - issued > AUTH_MAX_LIFETIME_MS)
        throw invalid('Sign-in requests may last at most 10 minutes.');
    if (issued > now + AUTH_FUTURE_SKEW_MS)
        throw invalid('The sign-in request is dated in the future.');
    if (expires <= now)
        throw new LotusConnectError('expired');
    const action = rec.action === undefined ? 'login' : rec.action;
    if (typeof action !== 'string' || !AUTH_ACTIONS.includes(action))
        throw invalid('Invalid authentication action.');
    let statement;
    if (rec.statement !== undefined) {
        if (typeof rec.statement !== 'string' ||
            rec.statement.length === 0 ||
            rec.statement.length > AUTH_STATEMENT_MAX_LENGTH ||
            rec.statement.trim() !== rec.statement ||
            FORBIDDEN_STATEMENT.test(rec.statement))
            throw invalid('Invalid statement.');
        statement = rec.statement;
    }
    let requestedChains;
    if (rec.requestedChains !== undefined) {
        if (!Array.isArray(rec.requestedChains) || !rec.requestedChains.every(c => typeof c === 'string' && c.length > 0))
            throw invalid('Invalid requestedChains.');
        if (rec.requestedChains.length > 0)
            requestedChains = Object.freeze([...rec.requestedChains]);
    }
    const requestedCustomerInfo = validateRequestedCustomerInfo(rec.requestedCustomerInfo);
    return Object.freeze({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: rec.id,
        method: 'wallet_authenticate',
        nonce: rec.nonce,
        issuedAt: rec.issuedAt,
        expiresAt: rec.expiresAt,
        action: action,
        ...(statement === undefined ? {} : { statement }),
        ...(requestedChains === undefined ? {} : { requestedChains }),
        ...(requestedCustomerInfo === undefined ? {} : { requestedCustomerInfo }),
    });
}
export function successResponse(id, result) {
    return Object.freeze({ protocol: BROWSER_CONNECT_PROTOCOL, id, result });
}
export function errorResponse(id, error) {
    const failure = error instanceof LotusConnectError ? error : new LotusConnectError('invalid_request');
    return Object.freeze({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id,
        error: Object.freeze({ code: failure.code, message: failure.message }),
    });
}
function validateCallbackUrl(callback, origin, allowLoopbackHttp) {
    if (typeof callback !== 'string' || callback.length === 0 || callback.length > 1024)
        throw invalid('Invalid callback URL.');
    let url;
    try {
        url = new URL(callback);
    }
    catch {
        throw invalid('Invalid callback URL.');
    }
    const schemeOk = url.protocol === 'https:' || (allowLoopbackHttp && isLoopbackOrigin(url.origin));
    if (!schemeOk || url.origin !== origin)
        throw new LotusConnectError('origin_mismatch', 'The callback URL must match the website origin over HTTPS.');
    return url.href;
}
/** Build a `lotus-auth://auth/v1?...` URI for mobile QR or deep-link auth. */
export function createLotusAuthUri(params) {
    const origin = normalizeOrigin(params.origin);
    const action = params.action ?? 'login';
    formatAuthChallenge({ origin, nonce: params.nonce, issuedAt: params.issuedAt, expiresAt: params.expiresAt, action });
    const callback = validateCallbackUrl(params.callback, origin, isLoopbackOrigin(origin));
    const search = new URLSearchParams();
    search.set('origin', origin);
    search.set('nonce', params.nonce);
    search.set('issuedAt', params.issuedAt);
    search.set('expiresAt', params.expiresAt);
    search.set('action', action);
    search.set('callback', callback);
    if (params.statement !== undefined) {
        if (params.statement.length === 0 ||
            params.statement.length > AUTH_STATEMENT_MAX_LENGTH ||
            params.statement.trim() !== params.statement ||
            FORBIDDEN_STATEMENT.test(params.statement))
            throw invalid('Invalid statement.');
        search.set('statement', params.statement);
    }
    if (params.requestedChains?.length)
        search.set('requestedChains', params.requestedChains.join(','));
    if (params.requestedFields?.length)
        search.set('requestedFields', params.requestedFields.join(','));
    if (params.requiredFields?.length)
        search.set('requiredFields', params.requiredFields.join(','));
    return `lotus-auth://auth/v1?${search.toString()}`;
}
/** Parse and validate a `lotus-auth://auth/v1?...` URI. */
export function parseLotusAuthUri(uri, options = {}) {
    if (typeof uri !== 'string' || uri.length > 4096)
        throw invalid('Invalid lotus-auth URI.');
    let parsed;
    try {
        parsed = new URL(uri);
    }
    catch {
        throw invalid('Invalid lotus-auth URI.');
    }
    if (parsed.protocol !== 'lotus-auth:' || parsed.host !== 'auth' || parsed.pathname !== '/v1')
        throw invalid('Unsupported lotus-auth URI.');
    const origin = normalizeOrigin(parsed.searchParams.get('origin'));
    const allowLoopback = options.allowLoopbackHttp === true && isLoopbackOrigin(origin);
    const callback = validateCallbackUrl(parsed.searchParams.get('callback'), origin, allowLoopback);
    const nonce = parsed.searchParams.get('nonce') ?? '';
    const issuedAt = parsed.searchParams.get('issuedAt') ?? '';
    const expiresAt = parsed.searchParams.get('expiresAt') ?? '';
    const action = (parsed.searchParams.get('action') ?? 'login');
    const statement = parsed.searchParams.get('statement') ?? undefined;
    const chainsRaw = parsed.searchParams.get('requestedChains');
    const requestedChains = chainsRaw ? chainsRaw.split(',').filter(Boolean) : undefined;
    const fieldsRaw = parsed.searchParams.get('requestedFields');
    const requiredRaw = parsed.searchParams.get('requiredFields');
    const requestedFields = fieldsRaw ? fieldsRaw.split(',').filter(Boolean) : undefined;
    const requiredFields = requiredRaw ? requiredRaw.split(',').filter(Boolean) : undefined;
    validateAuthRequest({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'uri',
        method: 'wallet_authenticate',
        nonce,
        issuedAt,
        expiresAt,
        action,
        ...(statement === undefined ? {} : { statement }),
        ...(requestedChains === undefined ? {} : { requestedChains }),
        ...(requestedFields
            ? { requestedCustomerInfo: { fields: requestedFields, ...(requiredFields ? { required: requiredFields } : {}) } }
            : {}),
    }, options.now ?? Date.now());
    return Object.freeze({
        origin,
        nonce,
        issuedAt,
        expiresAt,
        action,
        callback,
        ...(statement === undefined ? {} : { statement }),
        ...(requestedChains === undefined ? {} : { requestedChains: Object.freeze(requestedChains) }),
        ...(requestedFields === undefined ? {} : { requestedFields: Object.freeze(requestedFields) }),
        ...(requiredFields === undefined ? {} : { requiredFields: Object.freeze(requiredFields) }),
    });
}
