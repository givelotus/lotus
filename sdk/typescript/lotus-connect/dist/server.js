// Server-side `browser-connect-auth/1` (`wallet_authenticate`) challenge
// issuance and verification (docs/lotus/browser-connect.md:686-722).
//
// Normative order: atomically consume the single-use challenge BEFORE
// evaluating the BIP-340 Schnorr signature so replays, races, and oracle
// retries against a single nonce are impossible.
import { verifyAuthSignature } from "./identity.js";
import { AUTH_ACTIONS, AUTH_DEFAULT_TTL_MS, AUTH_MAX_LIFETIME_MS, AUTH_STATEMENT_MAX_LENGTH, BROWSER_CONNECT_AUTH_SCHEME, normalizeOrigin, parseTimestamp, } from "./protocol.js";
function randomNonce() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let binary = '';
    for (const b of bytes)
        binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** Issue a fresh single-use 256-bit challenge. Persist in `ChallengeStore` before sending. */
export function createAuthChallenge(options) {
    const now = options.now ?? Date.now();
    const ttl = options.ttlMs ?? AUTH_DEFAULT_TTL_MS;
    if (!Number.isInteger(ttl) || ttl <= 0 || ttl > AUTH_MAX_LIFETIME_MS)
        throw new RangeError('ttlMs must be between 1 ms and 10 minutes');
    const action = options.action ?? 'login';
    if (!AUTH_ACTIONS.includes(action))
        throw new RangeError(`Unsupported action: ${String(action)}`);
    if (options.statement !== undefined &&
        (typeof options.statement !== 'string' ||
            options.statement.length === 0 ||
            options.statement.length > AUTH_STATEMENT_MAX_LENGTH)) {
        throw new RangeError('Invalid statement');
    }
    return Object.freeze({
        origin: normalizeOrigin(options.origin),
        nonce: randomNonce(),
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + ttl).toISOString(),
        action,
        ...(options.statement === undefined ? {} : { statement: options.statement }),
    });
}
export class MemoryChallengeStore {
    #entries = new Map();
    put(key, challenge) {
        this.#prune();
        this.#entries.set(key, challenge);
    }
    take(key) {
        this.#prune();
        const challenge = this.#entries.get(key);
        this.#entries.delete(key);
        return challenge;
    }
    get size() {
        return this.#entries.size;
    }
    #prune() {
        const now = Date.now();
        for (const [key, challenge] of this.#entries)
            if (parseTimestamp(challenge.expiresAt) <= now)
                this.#entries.delete(key);
    }
}
export class AuthVerificationError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'AuthVerificationError';
        this.code = code;
    }
}
const fail = (code, message) => {
    throw new AuthVerificationError(code, message);
};
function parseResultPayload(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input))
        fail('payload_invalid', 'Missing sign-in proof.');
    const rec = input;
    if (rec.scheme !== BROWSER_CONNECT_AUTH_SCHEME)
        fail('payload_invalid', 'Unsupported authentication scheme.');
    if (typeof rec.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(rec.pubkey))
        fail('payload_invalid', 'Invalid public key.');
    if (typeof rec.signature !== 'string' || !/^[0-9a-f]{128}$/.test(rec.signature))
        fail('payload_invalid', 'Invalid signature encoding.');
    if (typeof rec.nonce !== 'string' || rec.nonce.length < 16 || rec.nonce.length > 256)
        fail('payload_invalid', 'Invalid nonce.');
    if (typeof rec.origin !== 'string' || typeof rec.issuedAt !== 'string' || typeof rec.expiresAt !== 'string')
        fail('payload_invalid', 'Missing challenge fields.');
    const action = rec.action ?? 'login';
    if (typeof action !== 'string' || !AUTH_ACTIONS.includes(action))
        fail('payload_invalid', 'Invalid action.');
    let normalizedOrigin;
    try {
        normalizedOrigin = normalizeOrigin(rec.origin);
        parseTimestamp(rec.issuedAt);
        parseTimestamp(rec.expiresAt);
    }
    catch {
        return fail('payload_invalid', 'Malformed challenge fields.');
    }
    return {
        pubkey: rec.pubkey,
        signature: rec.signature,
        origin: normalizedOrigin,
        nonce: rec.nonce,
        issuedAt: rec.issuedAt,
        expiresAt: rec.expiresAt,
        action: action,
    };
}
/**
 * Verify a `wallet_authenticate` result against an already-consumed challenge.
 * Enforces origin, challenge equality, expiry, `link` session requirement,
 * and BIP-340 Schnorr signature verification.
 */
export function verifyAuth(input) {
    const now = input.now ?? Date.now();
    const expectedOrigin = normalizeOrigin(input.origin);
    const payload = parseResultPayload(input.result);
    if (payload.origin !== expectedOrigin)
        fail('origin_mismatch', 'The sign-in proof was made for another website.');
    const challenge = input.challenge;
    if (challenge === undefined)
        return fail('challenge_unknown', 'This sign-in request is unknown or was already used.');
    if (challenge.origin !== expectedOrigin ||
        challenge.nonce !== payload.nonce ||
        challenge.issuedAt !== payload.issuedAt ||
        challenge.expiresAt !== payload.expiresAt ||
        challenge.action !== payload.action) {
        fail('challenge_mismatch', 'The proof does not match the issued challenge.');
    }
    if (parseTimestamp(payload.expiresAt) <= now)
        fail('expired', 'The sign-in request expired.');
    if (payload.action === 'link' && !input.authenticatedSession)
        fail('unauthenticated_link', 'Linking a wallet requires an active signed-in session.');
    if (!verifyAuthSignature(payload))
        fail('signature_invalid', 'The sign-in signature did not verify.');
    return Object.freeze({
        subject: Object.freeze({ origin: expectedOrigin, pubkey: payload.pubkey }),
        origin: expectedOrigin,
        pubkey: payload.pubkey,
        action: payload.action,
        nonce: payload.nonce,
        issuedAt: payload.issuedAt,
        expiresAt: payload.expiresAt,
    });
}
/**
 * Atomically consume the challenge from `store` BEFORE evaluating the BIP-340
 * signature (per `docs/lotus/browser-connect.md:697-701`).
 */
export async function verifyAuthWithStore(input) {
    const payload = parseResultPayload(input.result);
    const expectedOrigin = normalizeOrigin(input.origin);
    if (payload.origin !== expectedOrigin)
        fail('origin_mismatch', 'The sign-in proof was made for another website.');
    const challenge = await input.store.take(input.key(payload.nonce));
    return verifyAuth({ ...input, challenge });
}
