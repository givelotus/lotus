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
  type ContractCallReadSpec,
  type ContractCallTradePreview,
  type FulfillIntentOptions,
  type HandshakeAck,
  type HandshakeInitMessage,
  type PayOptions,
  type PaymentIntentPayload,
  type PredictionAction,
  type PredictionSide,
  type PredictionTradePreview,
  type RequestOptions,
  type SessionAllowanceGrant,
  type SessionAllowanceIntentKind,
  type SessionAllowanceOptions,
  type SessionAllowanceRequest,
  type SessionAllowanceRevokeResult,
  type SessionAllowanceStatus,
  type SwapTradePreview,
  type TradeRouteLabel,
  type WalletAuthenticateOptions,
  type WalletAuthenticateResponse,
  type WalletFulfillIntentRequest,
  type WalletFulfillIntentResponse,
  type WalletFulfillIntentResult,
  type WalletIntentPayload,
  type WalletRequestSessionAllowanceRequest,
  type WalletSignMessageNetwork,
  type WalletSignMessageOptions,
  type WalletSignMessageParams,
  type WalletSignMessageRequest,
  type WalletSignMessageResponse,
  type WalletSignMessageResult,
} from './types.js'
export { buildAuthChallenge, normalizeAuthOrigin, validateAuthNonce } from './challenge.js'
export {
  announceCouponDrop,
  authenticate,
  burn,
  callContract,
  connectWallet,
  createSessionFromTransport,
  fulfillIntent,
  getOriginDropAddress,
  getSessionAllowanceStatus,
  pay,
  requestSessionAllowance,
  revokeSessionAllowance,
  signMessage,
} from './session-client.js'
export * from './origin-attestation.js'
export * from './client-transport.js'
export * from './relay-crypto.js'
export * from './relay-transport.js'
export {
  WalletConnectClientError,
  disconnectWallet,
  requestWalletAuth,
  requestWalletSignMessage,
  type WalletAuthChallengeInput,
  type WalletAuthOptions,
  type WalletConnectTransport,
  type WalletDisconnectOptions,
  type WalletOffer,
  type WalletSignMessageClientOptions,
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
export * from './cross-chain.js'
export * from './coupon-drops.js'
