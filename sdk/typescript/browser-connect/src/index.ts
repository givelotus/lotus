// Root entry point (`@givelotus/browser-connect`):
// Protocol primitives, SLIP-0013/BIP-340 identity, strict JSON helpers,
// browser auth/session clients, and Universal Link builders.

export * from './strict-json.js'
export * from './protocol.js'
export * from './identity.js'
export {
  ALLOWED_AUTH_ACTIONS,
  BrowserConnectError,
  type AuthChallengeParams,
  type BrowserConnectErrorCode,
  type BrowserConnectSession,
  type BrowserConnectWindowTarget,
  type BurnIntentPayload,
  type BurnOptions,
  type CallContractOptions,
  type ConnectWalletOptions,
  type ContractCallArgValue,
  type ContractCallInputSpec,
  type ContractCallIntentPayload,
  type ContractCallOutputSpec,
  type FulfillIntentOptions,
  type HandshakeAck,
  type HandshakeInitMessage,
  type PayOptions,
  type PaymentIntentPayload,
  type RequestOptions,
  type WalletAuthenticateOptions,
  type WalletAuthenticateResponse,
  type WalletFulfillIntentRequest,
  type WalletFulfillIntentResponse,
  type WalletFulfillIntentResult,
  type WalletIntentPayload,
} from './types.js'
export { buildAuthChallenge, normalizeAuthOrigin, validateAuthNonce } from './challenge.js'
export { authenticate, burn, callContract, connectWallet, fulfillIntent, pay } from './session-client.js'
export {
  WalletConnectClientError,
  disconnectWallet,
  requestWalletAuth,
  type WalletAuthChallengeInput,
  type WalletAuthOptions,
  type WalletConnectTransport,
  type WalletDisconnectOptions,
  type WalletOffer,
} from './auth-client.js'
export {
  DEFAULT_AUTH_UNIVERSAL_BASE,
  DEFAULT_PAYMENT_UNIVERSAL_BASE,
  DEFAULT_UNIVERSAL_LINK_ORIGIN,
  MAX_UNIVERSAL_LINK_BYTES,
  MAX_UNIVERSAL_TTL_MS,
  buildAuthUniversalLink,
  buildPaymentUniversalLink,
  parseAuthFragmentResponse,
  type BuildAuthUniversalLinkOptions,
  type BuildPaymentUniversalLinkOptions,
  type ParsedAuthFragmentResponse,
  type UniversalAuthAction,
  type UniversalDestinationKind,
  type UniversalResponseMode,
} from './universal-links.js'
