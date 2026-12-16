// @givelotus/nakamoto/lotus: Lotus native (version 7) chain objects.
// Descriptors, typed addresses, spending templates, message signing,
// payment codes, BIP-21 payment URIs, the P01 transaction grammar and
// identities, P02 commitments, and BIP340 signature messages.

export {
  LOTUS_CHAINS,
  LOTUS_REGTEST,
  LOTUS_RESET_COMMITMENTS,
  LOTUS_TESTNET,
  lotusPublicTestnetDescriptor,
  lotusTestnetDescriptor,
} from './chain/lotus.js'
export {
  LOTUS_SIGNING_PROFILES,
  type LotusRpcGenesisByteOrder,
} from './chain/lotus-signing.generated.js'
export type {
  AnyChainDescriptor,
  ChainFormat,
  ChainIdentity,
  LotusChainDescriptor,
} from './chain/types.js'
export {
  blake3Hash,
  lengthPrefixed,
  lotusBranchLeaf,
  lotusBranchNode,
  lotusBranchProofRoot,
  lotusChainIdFromName,
  lotusIndexedTreeRoot,
  lotusTaggedHash,
} from './lotus/hash.js'
export type { LotusHashName } from './lotus/hash.js'
export {
  LOTUS_ADDRESS_PREFIXES,
  LOTUS_HRP_BY_NETWORK,
  decodeLotusPaymentCodeByHrp,
  decodeLotusAddress,
  decodeLotusRawAddress,
  encodeLotusPaymentCodeByHrp,
  encodeLotusAddress,
  encodeLotusKeyhashAddress,
  encodeLotusRawAddress,
  encodeLotusRawKeyhashAddress,
  isLotusAddressHrp,
  looksLikeLotusAddress,
  lotusAddressReason,
} from './lotus/address.js'
export type {
  LotusAddressError,
  LotusAddressErrorCode,
  LotusAddressHrp,
  LotusAddressResult,
  LotusDecodedPaymentCode,
  LotusDecodedRawAddress,
  LotusDestination,
} from './lotus/address.js'
export {
  lotusKeyhash,
  lotusKeyhashProgram,
  lotusKeyhashTemplate,
  lotusPublicKeyProgram,
  lotusPublicKeyTemplate,
} from './lotus/template.js'
export type { LotusSignatureTemplate } from './lotus/template.js'
export {
  LOTUS_MESSAGE_SIGNING_SCHEME,
  lotusKeyhashAddressOfSecret,
  lotusMessageBytes,
  lotusMessageDigest,
  lotusMessagePreimage,
  lotusXOnlyPublicKey,
  recoverLotusMessageKeyhash,
  signLotusMessage,
  verifyLotusMessage,
} from './lotus/message.js'
export type {
  LotusMessageSignature,
  LotusMessageVerifyCode,
  LotusMessageVerifyResult,
} from './lotus/message.js'
export {
  normalizeLotusCoinStatus,
  spendableLotusBranchItems,
} from './lotus/branch-coins.js'
export type {
  LotusBranchSpendRecord,
  LotusCoinStatus,
} from './lotus/branch-coins.js'
export {
  LOTUS_PAYMENT_CODE_ROOT_PATH,
  createLotusPaymentCodeOutputs,
  createLotusPaymentCodePayment,
  decodeLotusPaymentCodeAddress,
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  fetchLotusPaymentCodeRecovery,
  fetchLotusPaymentNotifications,
  lotusPaymentCodeNotificationTag,
  lotusPaymentCodePublicKeys,
  recoverLotusPaymentCodeKey,
  recoverLotusPaymentCodeSpendKey,
  recoverLotusPaymentCodeTarget,
} from './lotus/payment-code.js'
export type {
  PaymentCodeFetch,
  PaymentCodeFetchResponse,
  LotusPaymentCodeDiscoveredTarget,
  LotusPaymentCodeOutputs,
  LotusPaymentCodeRecoveryOptions,
  LotusPaymentCodeRecoveryTarget,
  LotusPaymentCode,
  LotusPaymentCodeKeys,
  LotusPaymentCodeNetworkBinding,
} from './lotus/payment-code.js'
export {
  LOTUS_INPUT_FLAGS,
  LOTUS_MAX_COINBASE_DATA,
  LOTUS_MAX_INPUTS,
  LOTUS_MAX_OUTPUTS,
  LOTUS_MAX_OUTPUT_BRANCHES,
  LOTUS_MAX_OUTPUT_PATHS,
  LOTUS_MAX_TRANSACTION_BYTES,
  LOTUS_MAX_MONEY,
  LOTUS_NO_LOCK,
  LOTUS_READ_INPUT_BYTES,
  LOTUS_SEQUENCE_FINAL,
  LotusFormatError,
  decodeLotusOutput,
  decodeLotusTransaction,
  decodeLotusTransactionWithRanges,
  encodeLotusInput,
  encodeLotusOutput,
  encodeLotusOutputForChain,
  encodeLotusRead,
  encodeLotusTransaction,
  lotusMoneyRange,
  lotusOutputFlags,
  lotusOutputLeaf,
  lotusReadsRoot,
  lotusTransactionIdentities,
  lotusTransactionLimits,
  validateLotusOutput,
} from './lotus/transaction.js'
export type {
  LotusBranchWitness,
  LotusIdentities,
  LotusInput,
  LotusInputWireRanges,
  LotusLock,
  LotusOutput,
  LotusRead,
  LotusTransaction,
  LotusWireRange,
  LotusWitnessWireRanges,
} from './lotus/transaction.js'
export {
  LotusScriptError,
  LotusUnsupportedError,
  lotusCoinsRoot,
  lotusOwnInputHash,
  lotusMintDelta,
  lotusSignatureMessage,
  lotusSignatureOperand,
  lotusTemplatePaymentSize,
  signLotusTransaction,
  verifyLotusLegacyP2pkh,
  verifyLotusSignature,
} from './lotus/sign.js'
export {
  LOTUS_MAX_LEGACY_SCRIPT_BYTES,
  decodeLotusCoinOutput,
  encodeLotusCoinOutput,
  isLotusLegacyCoin,
  lotusLegacyBridgeLeaf,
  lotusLegacyBridgeWitness,
  lotusLegacyP2pkhKey,
  lotusLegacyTemplate,
} from './lotus/legacy.js'
export type {
  LotusCoin,
  LotusLegacyCoin,
  LotusLegacyTemplate,
} from './lotus/legacy.js'
export type {
  LotusResolvedCoins,
  LotusSignatureTarget,
  LotusSignedTransaction,
  LotusSigningMode,
  LotusLegacyP2pkhSpend,
  LotusSpend,
  LotusTemplateSpend,
} from './lotus/sign.js'
export {
  LOTUS_PAYMENT_URI_MAX_BYTES,
  LOTUS_PAYMENT_URI_SCHEMES,
  LOTUS_ATOMS_PER_XPI,
  LOTUS_DECIMALS,
  LotusPaymentUriError,
  decodeLotusPaymentUri,
  formatLotusAtomsToXpi,
  formatLotusPaymentUri,
  hasLotusPaymentUriScheme,
  parseLotusPaymentUri,
  parseLotusXpiToAtoms,
} from './lotus/payment-uri.js'
export type {
  FormatLotusPaymentUriOptions,
  LotusPaymentRecipientKind,
  LotusPaymentUri,
  LotusPaymentUriErrorCode,
  LotusPaymentUriFailure,
  LotusPaymentUriInput,
  LotusPaymentUriOptions,
  LotusPaymentUriRawScheme,
  LotusPaymentUriResult,
  LotusPaymentUriScheme,
} from './lotus/payment-uri.js'
export { decodeLotusBlock, decodeLotusBlockHeader } from './lotus/block.js'
export type {
  LotusBlock,
  LotusBlockHeader,
  LotusBlockTransaction,
} from './lotus/block.js'
