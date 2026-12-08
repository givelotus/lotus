import { type AuthAction } from './protocol.ts';
export interface AuthChallenge {
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action: AuthAction;
    readonly statement?: string;
}
export interface CreateAuthChallengeOptions {
    readonly origin: string;
    readonly action?: AuthAction;
    /** Lifetime in ms; default 5 minutes, at most 10 minutes. */
    readonly ttlMs?: number;
    readonly statement?: string;
    readonly now?: number;
}
/** Issue a fresh single-use 256-bit challenge. Persist in `ChallengeStore` before sending. */
export declare function createAuthChallenge(options: CreateAuthChallengeOptions): AuthChallenge;
export interface ChallengeStore {
    put(key: string, challenge: AuthChallenge): void | Promise<void>;
    take(key: string): AuthChallenge | undefined | Promise<AuthChallenge | undefined>;
}
export declare class MemoryChallengeStore implements ChallengeStore {
    #private;
    put(key: string, challenge: AuthChallenge): void;
    take(key: string): AuthChallenge | undefined;
    get size(): number;
}
export type AuthFailureCode = 'payload_invalid' | 'origin_mismatch' | 'challenge_unknown' | 'challenge_mismatch' | 'expired' | 'unauthenticated_link' | 'signature_invalid';
export declare class AuthVerificationError extends Error {
    readonly code: AuthFailureCode;
    constructor(code: AuthFailureCode, message: string);
}
export interface VerifyAuthInput {
    readonly result: unknown;
    /** Already atomically consumed from the server's store. */
    readonly challenge: AuthChallenge | undefined;
    /** Relying party's own canonical origin from server configuration. */
    readonly origin: string;
    /** Must be true when `action === 'link'` (spec §Authentication session lifecycle). */
    readonly authenticatedSession?: boolean;
    readonly now?: number;
}
export interface VerifiedAuth {
    /** Canonical RP subject tuple `(origin, pubkey)`. */
    readonly subject: {
        readonly origin: string;
        readonly pubkey: string;
    };
    readonly origin: string;
    readonly pubkey: string;
    readonly action: AuthAction;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
}
/**
 * Verify a `wallet_authenticate` result against an already-consumed challenge.
 * Enforces origin, challenge equality, expiry, `link` session requirement,
 * and BIP-340 Schnorr signature verification.
 */
export declare function verifyAuth(input: VerifyAuthInput): VerifiedAuth;
/**
 * Atomically consume the challenge from `store` BEFORE evaluating the BIP-340
 * signature (per `docs/lotus/browser-connect.md:697-701`).
 */
export declare function verifyAuthWithStore(input: Omit<VerifyAuthInput, 'challenge'> & {
    readonly store: ChallengeStore;
    readonly key: (nonce: string) => string;
}): Promise<VerifiedAuth>;
