export const BROWSER_CONNECT_PROTOCOL = 'browser-connect/1' as const;
export const BROWSER_CONNECT_AUTH_TAG = 'browser-connect-auth/1' as const;

export const ALLOWED_AUTH_ACTIONS = ['login', 'signup', 'link'] as const;
export type WalletAuthenticateAction = (typeof ALLOWED_AUTH_ACTIONS)[number];

export const CAIP2_CHAINS = {
  LOTUS_MAINNET: 'bip122:000000000abc0cde58ee7e919d3d4de1',
  LOTUS_TESTNET: 'bip122:00000000080a6c9633aae9d24b9acda1',
  LOTUS_REGTEST: 'bip122:b585aa892e1c53863bcb5810074a187f',
  BITCOIN_MAINNET: 'bip122:000000000019d6689c085ae165831e93',
  ETHEREUM_MAINNET: 'eip155:1',
  SOLANA_MAINNET: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
} as const;

export type BrowserConnectErrorCode =
  | 'UNSUPPORTED_ENVIRONMENT'
  | 'HANDSHAKE_TIMEOUT'
  | 'HANDSHAKE_REJECTED'
  | 'REQUEST_TIMEOUT'
  | 'CONNECTION_CLOSED'
  | 'WALLET_ERROR'
  | 'INVALID_REQUEST'
  | 'INVALID_RESPONSE';

export class BrowserConnectError extends Error {
  readonly code: BrowserConnectErrorCode;
  readonly details?: unknown;

  constructor(code: BrowserConnectErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'BrowserConnectError';
    this.code = code;
    this.details = details;
  }
}

export type CustomerInfoField = 'name' | 'email' | 'phone' | 'shippingAddress';

export interface CustomerShippingAddress {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode: string;
  country: string;
}

export interface CustomerInfoPayload {
  name?: string;
  email?: string;
  phone?: string;
  shippingAddress?: CustomerShippingAddress;
}

export interface RequestedCustomerInfo {
  fields: CustomerInfoField[];
  required?: CustomerInfoField[];
}

export interface HandshakeInitMessage {
  protocol: typeof BROWSER_CONNECT_PROTOCOL;
  type: 'handshake-init';
  requestedChains: string[];
}

export interface HandshakeAck {
  protocol: typeof BROWSER_CONNECT_PROTOCOL;
  type: 'handshake-ack';
  supportedChains?: string[];
  profile?: string;
  [key: string]: unknown;
}

export interface AuthChallengeParams {
  origin: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  action?: WalletAuthenticateAction;
}

export interface WalletAuthenticateOptions {
  nonce: string;
  issuedAt?: string;
  expiresAt?: string;
  action?: WalletAuthenticateAction;
  statement?: string;
  requestedChains?: string[];
  requestedCustomerInfo?: RequestedCustomerInfo;
  timeoutMs?: number;
}

export interface WalletAuthenticateRequest {
  protocol: typeof BROWSER_CONNECT_PROTOCOL;
  id: string;
  method: 'wallet_authenticate';
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  action: WalletAuthenticateAction;
  statement?: string;
  requestedChains?: string[];
  requestedCustomerInfo?: RequestedCustomerInfo;
}

export interface WalletAuthenticateResult {
  scheme: typeof BROWSER_CONNECT_AUTH_TAG;
  pubkey: string;
  signature: string;
  origin: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  action: WalletAuthenticateAction;
  chainAddresses?: Record<string, string>;
  customerInfo?: CustomerInfoPayload;
}

export interface WalletAuthenticateResponse {
  protocol: typeof BROWSER_CONNECT_PROTOCOL;
  id: string;
  result: WalletAuthenticateResult;
}

export interface PaymentIntentPayload {
  kind: 'payment';
  recipient: string;
  amountAtoms: bigint;
  asset?: string;
  memo?: string;
  orderId?: string;
  expiresAt?: number;
}

export type WalletIntentPayload = PaymentIntentPayload | Record<string, unknown>;

export interface PayOptions {
  caip2: string;
  /** Destination address (alias for `recipient`). */
  to?: string;
  /** Destination address (spec field name). */
  recipient?: string;
  /** Amount in chain base units / atoms (alias for `amountAtoms`). */
  amount?: bigint | string | number;
  /** Amount in chain base units / atoms (spec field name). */
  amountAtoms?: bigint | string | number;
  /** Optional CAIP-19 asset or token ID; omit for native currency. */
  asset?: string;
  /** Optional off-chain order summary (max 140 chars). */
  memo?: string;
  /** Optional off-chain merchant order reference. */
  orderId?: string;
  /** Optional unix ms quote expiry deadline. */
  expiresAt?: number;
  /** Whether the wallet broadcasts the finalized transaction (default `true`). */
  broadcast?: boolean;
  /** Optional off-chain customer profile fields requested at checkout. */
  requestedCustomerInfo?: RequestedCustomerInfo;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
}

export interface FulfillIntentOptions {
  caip2: string;
  intent: WalletIntentPayload;
  broadcast?: boolean;
  requestedCustomerInfo?: RequestedCustomerInfo;
  timeoutMs?: number;
}

export interface WalletFulfillIntentRequest {
  protocol: typeof BROWSER_CONNECT_PROTOCOL;
  id: string;
  method: 'wallet_fulfillIntent';
  caip2: string;
  broadcast?: boolean;
  requestedCustomerInfo?: RequestedCustomerInfo;
  intent: WalletIntentPayload;
}

export interface WalletFulfillIntentResult {
  txid?: string;
  txhash?: string;
  rawTx?: Uint8Array | string;
  broadcast?: boolean;
  customerInfo?: CustomerInfoPayload;
}

export interface WalletFulfillIntentResponse {
  protocol: typeof BROWSER_CONNECT_PROTOCOL;
  id: string;
  result: WalletFulfillIntentResult;
}

export interface BrowserConnectWindowTarget {
  location: { origin: string };
  postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void;
}

export interface ConnectWalletOptions {
  /** Handshake timeout in milliseconds (default `3000`). */
  timeoutMs?: number;
  /** Default per-request timeout in milliseconds (default `90000`). */
  requestTimeoutMs?: number;
  /** Target origin for `window.postMessage` (defaults to `window.location.origin`). */
  origin?: string;
  /** Optional CAIP-2 chains advertised during `handshake-init`. */
  requestedChains?: string[];
  /** Optional window override for testing or custom frames. */
  targetWindow?: BrowserConnectWindowTarget;
  /** Optional `MessageChannel` factory override for testing. */
  createMessageChannel?: () => MessageChannel;
}

export interface RequestOptions {
  timeoutMs?: number;
}

export interface BrowserConnectSession {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL;
  readonly metadata: HandshakeAck;
  readonly closed: boolean;
  request<TResult = unknown>(
    payload: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<TResult>;
  authenticate(options: WalletAuthenticateOptions): Promise<WalletAuthenticateResult>;
  pay(options: PayOptions): Promise<WalletFulfillIntentResult>;
  fulfillIntent(options: FulfillIntentOptions): Promise<WalletFulfillIntentResult>;
  close(): void;
  onClose(callback: (reason?: string) => void): () => void;
}
