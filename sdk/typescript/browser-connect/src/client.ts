// Relying-party browser entry point (`@givelotus/browser-connect/client`).

export {
  WalletConnectClientError,
  createLotusAuthUri,
  createWalletConnectMessages,
  disconnectWallet,
  requestWalletAuth,
  type WalletAuthChallengeInput,
  type WalletAuthOptions,
  type WalletConnectErrorCode,
  type WalletConnectTransport,
  type WalletDisconnectOptions,
  type WalletOffer,
} from './auth-client.js'

export { authenticate, connectWallet, fulfillIntent, pay } from './session-client.js'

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

export {
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_AUTH_TAG,
  BROWSER_CONNECT_PROTOCOL,
  CAIP2_CHAINS,
  CUSTOMER_INFO_FIELDS,
  LOTUS_MAINNET_CAIP2,
  LOTUS_REGTEST_CAIP2,
  LOTUS_TESTNET_CAIP2,
  type AuthAction,
  type CustomerInfoField,
  type CustomerInfoPayload,
  type CustomerShippingAddress,
  type RequestedCustomerInfo,
  type WalletAuthenticateAction,
  type WalletAuthenticateResult,
} from './protocol.js'

export {
  ALLOWED_AUTH_ACTIONS,
  BrowserConnectError,
  type BrowserConnectErrorCode,
  type BrowserConnectSession,
  type BrowserConnectWindowTarget,
  type ConnectWalletOptions,
  type FulfillIntentOptions,
  type HandshakeAck,
  type HandshakeInitMessage,
  type PayOptions,
  type PaymentIntentPayload,
  type RequestOptions,
  type WalletAuthenticateOptions,
  type WalletAuthenticateRequest,
  type WalletAuthenticateResponse,
  type WalletFulfillIntentRequest,
  type WalletFulfillIntentResponse,
  type WalletFulfillIntentResult,
  type WalletIntentPayload,
} from './types.js'
