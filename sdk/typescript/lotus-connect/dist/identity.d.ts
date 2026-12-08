import { type AuthAction, type WalletAuthenticateResult } from './protocol.ts';
export interface Slip13PathInfo {
    readonly origin: string;
    readonly index: number;
    readonly indices: readonly [13, number, number, number, number];
    readonly path: string;
}
/**
 * Deterministic SLIP-0013 hardened derivation path for `(origin, index)`:
 *   digest = SHA256(u32_le(index) || UTF8(origin))
 *   m / 13' / a' / b' / c' / d'
 */
export declare function slip13DerivationPath(origin: string, index?: number): Slip13PathInfo;
export interface Slip13IdentityKey {
    readonly origin: string;
    readonly index: number;
    readonly path: string;
    /** 32-byte BIP-340 x-only public key (64 lowercase hex chars). */
    readonly pubkey: string;
    /** Private copy of the 32-byte secret scalar. Call `dispose()` when done. */
    readonly secret: Uint8Array;
    dispose(): void;
}
/** Derive the per-origin SLIP-0013 BIP-340 keypair from a 16..64-byte master seed. */
export declare function deriveSlip13Identity(seed: Uint8Array, origin: string, index?: number): Slip13IdentityKey;
export interface SignAuthChallengeInput {
    readonly seed: Uint8Array;
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action?: AuthAction;
    readonly index?: number;
    /** Optional 32-byte BIP-340 auxiliary randomness (deterministic tests use 32 zero bytes). */
    readonly aux?: Uint8Array;
}
/** Sign a `browser-connect-auth/1` challenge with the origin's SLIP-0013 BIP-340 key. */
export declare function signAuthChallenge(input: SignAuthChallengeInput): WalletAuthenticateResult;
/** Verify a `browser-connect-auth/1` BIP-340 Schnorr signature. */
export declare function verifyAuthSignature(result: {
    readonly pubkey: string;
    readonly signature: string;
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action?: AuthAction;
}): boolean;
