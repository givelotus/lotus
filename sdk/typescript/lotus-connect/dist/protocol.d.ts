export declare const BROWSER_CONNECT_PROTOCOL = "browser-connect/1";
export declare const BROWSER_CONNECT_AUTH_SCHEME = "browser-connect-auth/1";
export declare const AUTH_METHODS: readonly ["wallet_authenticate", "wallet_disconnect"];
export type AuthMethod = (typeof AUTH_METHODS)[number];
export declare const AUTH_ACTIONS: readonly ["login", "signup", "link"];
export type AuthAction = (typeof AUTH_ACTIONS)[number];
export declare const CUSTOMER_INFO_FIELDS: readonly ["name", "email", "phone", "shippingAddress"];
export type CustomerInfoField = (typeof CUSTOMER_INFO_FIELDS)[number];
export declare const AUTH_DEFAULT_TTL_MS: number;
export declare const AUTH_MAX_LIFETIME_MS: number;
export declare const AUTH_FUTURE_SKEW_MS: number;
export declare const AUTH_STATEMENT_MAX_LENGTH = 280;
export declare const GRANT_LIFETIME_MS: number;
export type LotusConnectErrorCode = 'user_rejected' | 'expired' | 'wallet_locked' | 'origin_mismatch' | 'invalid_request' | 'unsupported_method' | 'unauthorized' | 'disconnected';
export declare const LOTUS_CONNECT_ERROR_MESSAGES: Readonly<Record<LotusConnectErrorCode, string>>;
export declare const LOTUS_CONNECT_ERROR_CODES: readonly LotusConnectErrorCode[];
export declare class LotusConnectError extends Error {
    readonly code: LotusConnectErrorCode;
    constructor(code: LotusConnectErrorCode, message?: string);
    toJSON(): {
        code: LotusConnectErrorCode;
        message: string;
    };
}
export declare function isLotusConnectErrorCode(code: unknown): code is LotusConnectErrorCode;
export declare function isLoopbackOrigin(origin: string): boolean;
export declare function normalizeOrigin(input: unknown): string;
export declare function originDomain(origin: string): string;
export declare function parseTimestamp(value: unknown): number;
export interface RequestedCustomerInfo {
    readonly fields: readonly CustomerInfoField[];
    readonly required?: readonly CustomerInfoField[];
}
export interface AuthChallengeFields {
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action?: AuthAction;
}
export interface WalletAuthenticateRequest {
    readonly protocol: typeof BROWSER_CONNECT_PROTOCOL;
    readonly id: string;
    readonly method: 'wallet_authenticate';
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action: AuthAction;
    readonly statement?: string;
    readonly requestedChains?: readonly string[];
    readonly requestedCustomerInfo?: RequestedCustomerInfo;
}
export interface WalletDisconnectRequest {
    readonly protocol: typeof BROWSER_CONNECT_PROTOCOL;
    readonly id: string;
    readonly method: 'wallet_disconnect';
}
export type BrowserConnectAuthRequest = WalletAuthenticateRequest | WalletDisconnectRequest;
export interface WalletAuthenticateResult {
    readonly scheme: typeof BROWSER_CONNECT_AUTH_SCHEME;
    readonly pubkey: string;
    readonly signature: string;
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action: AuthAction;
    readonly chainAddresses?: Readonly<Record<string, string>>;
    readonly customerInfo?: Readonly<Record<string, unknown>>;
}
export type BrowserConnectResponse<R = unknown> = {
    readonly protocol: typeof BROWSER_CONNECT_PROTOCOL;
    readonly id: string;
    readonly result: R;
} | {
    readonly protocol: typeof BROWSER_CONNECT_PROTOCOL;
    readonly id: string;
    readonly error: {
        readonly code: LotusConnectErrorCode;
        readonly message: string;
    };
};
export declare function taggedHash(tag: string, message: string | Uint8Array): Uint8Array;
export declare function formatAuthChallenge(fields: AuthChallengeFields): string;
export declare function authChallengeDigest(fields: AuthChallengeFields): Uint8Array;
export declare function validateAuthRequest(input: unknown, now?: number): BrowserConnectAuthRequest;
export declare function successResponse<R>(id: string, result: R): BrowserConnectResponse<R>;
export declare function errorResponse(id: string, error: unknown): BrowserConnectResponse<never>;
export interface LotusAuthUriParams {
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action?: AuthAction;
    readonly callback: string;
    readonly statement?: string;
    readonly requestedChains?: readonly string[];
    readonly requestedFields?: readonly CustomerInfoField[];
    readonly requiredFields?: readonly CustomerInfoField[];
}
/** Build a `lotus-auth://auth/v1?...` URI for mobile QR or deep-link auth. */
export declare function createLotusAuthUri(params: LotusAuthUriParams): string;
export interface ParsedLotusAuthUri {
    readonly origin: string;
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action: AuthAction;
    readonly callback: string;
    readonly statement?: string;
    readonly requestedChains?: readonly string[];
    readonly requestedFields?: readonly CustomerInfoField[];
    readonly requiredFields?: readonly CustomerInfoField[];
}
/** Parse and validate a `lotus-auth://auth/v1?...` URI. */
export declare function parseLotusAuthUri(uri: unknown, options?: {
    readonly allowLoopbackHttp?: boolean;
    readonly now?: number;
}): ParsedLotusAuthUri;
