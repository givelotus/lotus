import { type AuthAction, type BrowserConnectResponse, type RequestedCustomerInfo } from './protocol.ts';
export interface AuthGrant {
    readonly origin: string;
    readonly pubkey: string;
    readonly createdAt: string;
    readonly expiresAt: string;
}
export interface GrantStore {
    get(origin: string): AuthGrant | undefined | Promise<AuthGrant | undefined>;
    put(grant: AuthGrant): void | Promise<void>;
    delete(origin: string): void | Promise<void>;
    list(): readonly AuthGrant[] | Promise<readonly AuthGrant[]>;
}
interface KeyValueStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}
export declare function storageGrantStore(storage: KeyValueStorage, namespace: string): GrantStore;
export declare function memoryGrantStore(): GrantStore;
export interface AuthApproval {
    readonly origin: string;
    readonly domain: string;
    readonly action: AuthAction;
    readonly pubkey: string;
    readonly statement?: string;
    readonly expiresAt: string;
    readonly requestedChains?: readonly string[];
    readonly requestedCustomerInfo?: RequestedCustomerInfo;
}
export interface ApprovalDecision {
    readonly approved: boolean;
    /** Only honoured for identity-only `login` requests. */
    readonly rememberOrigin?: boolean;
}
export interface WalletKeyAccess {
    isUnlocked(): boolean;
    withSeed<T>(use: (seed: Uint8Array) => T): T;
}
export interface AuthWalletOptions {
    readonly grants: GrantStore;
    readonly keys: WalletKeyAccess;
    /** Show the approval UI; resolve boolean or ApprovalDecision. Must honour `signal`. */
    readonly approve: (approval: AuthApproval, signal: AbortSignal) => Promise<boolean | ApprovalDecision>;
    readonly now?: () => number;
    readonly aux?: () => Uint8Array;
}
export interface AuthRequestContext {
    /** Browser- or extension-runtime-attested origin, never page-supplied. */
    readonly verifiedOrigin: string;
    readonly signal?: AbortSignal;
}
/**
 * Handle one `browser-connect/1` `wallet_authenticate` or `wallet_disconnect` request.
 * Always resolves to a response envelope.
 */
export declare function handleAuthRequest(raw: unknown, context: AuthRequestContext, options: AuthWalletOptions): Promise<BrowserConnectResponse>;
export {};
