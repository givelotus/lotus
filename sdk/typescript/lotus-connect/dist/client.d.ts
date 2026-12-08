import { type AuthAction, createLotusAuthUri, type LotusConnectErrorCode, type RequestedCustomerInfo, type WalletAuthenticateResult } from './protocol.ts';
export { createLotusAuthUri };
export type VaseTransport = 'extension' | 'web';
export type VaseClientErrorCode = LotusConnectErrorCode | 'unavailable' | 'popup_blocked' | 'window_closed';
export declare class VaseClientError extends Error {
    readonly code: VaseClientErrorCode;
    constructor(code: VaseClientErrorCode, message?: string);
}
export declare const DEFAULT_VASE_WEB_URL = "https://wallet.lotus.net";
export interface VaseAuthChallengeInput {
    readonly nonce: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly action?: AuthAction;
    readonly statement?: string;
}
export interface VaseAuthOptions {
    readonly challenge: VaseAuthChallengeInput;
    /** Default: 'extension' if it answers quickly, otherwise 'web'. */
    readonly transport?: VaseTransport | 'auto';
    /** Web Vase base URL. */
    readonly walletUrl?: string;
    readonly requestedChains?: readonly string[];
    readonly requestedCustomerInfo?: RequestedCustomerInfo;
    readonly signal?: AbortSignal;
}
/**
 * Ask Vase for a `browser-connect/1` `wallet_authenticate` proof.
 * Call within a user gesture (click handler).
 */
export declare function requestVaseAuth(options: VaseAuthOptions): Promise<WalletAuthenticateResult>;
/** Revoke remembered sign-in consent for this origin in Vase. */
export declare function disconnectVase(options?: {
    transport?: VaseTransport | 'auto';
    walletUrl?: string;
    signal?: AbortSignal;
}): Promise<void>;
